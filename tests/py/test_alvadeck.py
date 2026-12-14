"""Unit tests for the AlvaDeck Python backend (security, Steam scanner, Cloud Save, Alvanista client)."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "py_modules"))

from main import Plugin  # noqa: E402
from alvadeck.client import AlvanistaClient  # noqa: E402
from alvadeck.cloud_saves import (  # noqa: E402
    discover_retroarch_configs,
    rewrite_retroarch_config,
    validate_retroarch_config_path,
)
from alvadeck.config import API_BASE_URL, SettingsStore, TokenStore  # noqa: E402
from alvadeck.http_client import AlvaApiError  # noqa: E402
from alvadeck.session_monitor import GameSessionMonitor  # noqa: E402
from alvadeck.steam import (  # noqa: E402
    detect_running_steam_appid,
    discover_installed_games,
    parse_screenshot_timestamp,
    read_thumbnail_data_uri,
    scan_local_screenshots,
    scan_local_videos,
    validate_screenshot_path,
    validate_video_path,
)


class _RecordedRequest:
    def __init__(self, method: str, path: str, headers: dict[str, str], body: bytes) -> None:
        self.method = method
        self.path = path
        self.headers = headers
        self.body = body


class _MockAlvanistaServer:
    def __init__(self) -> None:
        self.requests: list[_RecordedRequest] = []
        self.last_checkin: dict[str, Any] | None = None
        self.upload_counter = 0
        server_ref = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def _handle(self) -> None:
                length = int(self.headers.get("Content-Length", "0") or 0)
                body = self.rfile.read(length) if length > 0 else b""
                server_ref.requests.append(
                    _RecordedRequest(
                        self.command,
                        self.path,
                        {k.lower(): v for k, v in self.headers.items()},
                        body,
                    )
                )
                status, payload = server_ref.dispatch(self.command, self.path, body)
                if status == 204:
                    self.send_response(204)
                    self.end_headers()
                    return
                encoded = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            do_GET = _handle
            do_POST = _handle
            do_PUT = _handle
            do_DELETE = _handle

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def dispatch(self, method: str, path: str, _body: bytes) -> tuple[int, Any]:
        if method == "POST" and path == "/api/v1/auth/device/start":
            return 200, {
                "device_code": "a" * 32,
                "user_code": "K7MP-4W9R",
                "verification_uri": "https://www.alvanista.com/deck-auth",
                "verification_uri_complete": "https://www.alvanista.com/deck-auth?code=K7MP-4W9R",
                "expires_in": 300,
                "interval": 3,
            }
        if method == "POST" and path == "/api/v1/auth/device/poll":
            return 200, {"status": "approved", "access_token": "tok_test_abc"}
        if method == "GET" and path == "/api/v1/auth/me":
            return 200, {"user_id": "uid_1", "alva_id": "alva_1", "friends_count": 12, "following_count": 5}
        if method == "GET" and path == "/api/v1/users/uid_1/gamer":
            return 200, {"gamer_id": "gamer_1", "gamer_tag": "deckplayer", "avatar_url": "https://cdn/a.webp"}
        if method == "GET" and path.startswith("/api/v1/gamers/gamer_1/synced-games"):
            return 200, {
                "games": [
                    {
                        "platform_game_id": "1145360",
                        "gamekave_game_id": "game_hades",
                        "game_title": "Hades",
                        "cover_url": "https://cdn/hades.webp",
                    }
                ],
                "page": 1,
                "page_size": 200,
            }
        if method == "PUT" and path == "/api/v1/activity/status":
            return 200, {"status": "ok"}
        if method == "DELETE" and path == "/api/v1/activity/status":
            return 204, None
        if method == "POST" and path == "/api/v1/gamers/gamer_1/history/upsert":
            return 200, {"status": "ok"}
        if method == "POST" and path == "/api/v1/gamers/gamer_1/platforms/sync":
            return 202, {"job_id": "job_steam_1", "status": "queued"}
        if method == "POST" and path == "/api/v1/gamers/gamer_1/achievements/sync-steam":
            return 403, {"error": "worker_only"}
        if method == "POST" and path == "/api/v1/comments":
            return 201, {"id": "cmt_1"}
        if method == "POST" and path == "/api/v1/posts/p_1/repost":
            return 201, {"id": "rep_1"}
        if method == "GET" and path.startswith("/api/v1/tips"):
            return 200, {"items": [{"post_id": "tip_1", "content": "Dash through lasers", "author_username": "zagreus"}]}
        if method == "POST" and path == "/api/v1/tips":
            return 201, {"post_id": "tip_new"}
        if method == "GET" and path.startswith("/api/v1/guides"):
            return 200, {"items": [{"post_id": "guide_1", "title": "All Keepsakes", "summary": "Complete guide"}]}
        if method == "GET" and path.startswith("/api/v1/reviews"):
            return 200, {"items": [{"id": "rev_1", "author_name": "alice", "scores": {"overall": 9.5}, "content": {"pt": {"title": "Obra-prima", "body": "Jogabilidade perfeita"}}}]}
        if method == "GET" and path == "/api/v1/gamers/gamer_1/gamelog/games/game_hades/summary":
            return 200, {"counts": {"note": 1, "screenshot": 2, "audio": 0, "video": 0}, "albums": 1}
        if method == "GET" and path.startswith("/api/v1/gamers/gamer_1/gamelog/games/game_hades/items"):
            return 200, {"items": [{"id": "gl_1", "kind": "note", "title": "Build", "body": "Athena dash"}]}
        if method == "GET" and path.startswith("/api/v1/timeline/game/game_hades"):
            return 200, {"items": [{"id": "gp_1", "actor_username": "bob", "summary": "<p>Cleared Heat 16!</p>", "like_count": 42}]}
        if method == "GET" and path == "/mock-github-latest":
            return 200, {
                "tag_name": "v2.0.0",
                "html_url": "https://github.com/TellurianCorp/alvadeck/releases/tag/v2.0.0",
                "assets": [
                    {
                        "name": "AlvaDeck.zip",
                        "browser_download_url": "https://github.com/TellurianCorp/alvadeck/releases/download/v2.0.0/AlvaDeck.zip",
                    }
                ],
            }
        if method == "GET" and path == "/api/v1/gamers/gamer_1/gamelog/games/game_hades/albums":
            return 200, {"albums": [{"id": "alb_1", "title": "Boss Fights", "item_count": 3}]}
        if method == "POST" and path == "/api/v1/gamers/gamer_1/gamelog/games/game_hades/albums":
            body_obj = json.loads(_body.decode("utf-8")) if _body else {}
            return 201, {"id": "alb_new", "title": body_obj.get("title", ""), "visibility": body_obj.get("visibility", "private")}
        if method == "POST" and path == "/api/v1/gamers/gamer_1/gamelog/games/game_hades/items":
            if _body.startswith(b"{"):
                body_obj = json.loads(_body.decode("utf-8"))
                return 201, {"id": "item_note_1", "kind": body_obj.get("kind", "note")}
            if b'name="kind"\r\n\r\naudio' in _body:
                return 201, {"id": "item_audio_1", "kind": "audio"}
            return 201, {"id": "item_99", "kind": "screenshot"}
        if method == "POST" and path == "/api/v1/gamers/gamer_1/gamelog/games/game_hades/uploads":
            return 200, {
                "item_id": "item_vid_1",
                "upload_url": f"{self.base_url}/r2-presigned/vid1.mp4",
                "upload_headers": {"Content-Type": "video/mp4", "X-Test-Sig": "sig123"},
            }
        if method == "PUT" and path == "/r2-presigned/vid1.mp4":
            return 200, {"etag": "etag123"}
        if method == "POST" and path == "/api/v1/gamers/gamer_1/gamelog/items/item_vid_1/complete":
            return 200, {"id": "item_vid_1", "kind": "video"}
        if method == "POST" and path == "/api/v1/gamers/gamer_1/gamelog/items/item_vid_1/share":
            return 201, {"post_id": "post_shared_vid_1"}
        if method == "POST" and path == "/api/v1/gamers/gamer_1/gamelog/items/item_99/share":
            return 201, {"post_id": "post_shared_1"}
        if method == "POST" and path == "/api/v1/uploads/image":
            self.upload_counter += 1
            suffix = "" if self.upload_counter == 1 else f"_{self.upload_counter}"
            return 200, {"url": f"https://cdn.alvanista.com/content-images/shot{suffix}.webp"}
        if method == "GET" and path.startswith("/api/v1/checkins/last"):
            if self.last_checkin is None:
                return 404, {"error": "not found"}
            return 200, self.last_checkin
        if method == "POST" and path == "/api/v1/checkins":
            body_obj = json.loads(_body.decode("utf-8")) if _body else {}
            now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
            self.last_checkin = {
                "id": 100,
                "game_id": body_obj.get("game_id", ""),
                "created_at": now_iso,
                "metadata": {
                    "comment": body_obj.get("comment", ""),
                    "spoiler": bool(body_obj.get("spoiler", False)),
                    "playtime_min": int(body_obj.get("playtime_min") or 0),
                    "platform": body_obj.get("platform", ""),
                    "platform_id": body_obj.get("platform_id"),
                },
            }
            # Mirrors Alvanista's real POST /api/v1/checkins response: an enriched
            # FeedPost carrying `checkin_id` (not `id`).
            return 201, {
                "post_id": "post_chk_100",
                "checkin_id": 100,
                "game_id": body_obj.get("game_id", ""),
                "event_type": "checkin",
                "created_at": now_iso,
            }
        if method == "PUT" and path == "/api/v1/checkins/100":
            body_obj = json.loads(_body.decode("utf-8")) if _body else {}
            if self.last_checkin is not None:
                if "comment" in body_obj:
                    self.last_checkin["metadata"]["comment"] = body_obj.get("comment", "")
                if "spoiler" in body_obj:
                    self.last_checkin["metadata"]["spoiler"] = bool(body_obj.get("spoiler", False))
                if "playtime_min" in body_obj:
                    self.last_checkin["metadata"]["playtime_min"] = int(body_obj["playtime_min"])
            return 200, self.last_checkin or {"id": 100}
        if method == "POST" and path == "/api/v1/timeline":
            return 201, {"post_id": "post_tl_1"}
        if method == "GET" and path.startswith("/api/v1/timeline"):
            return 200, {
                "posts": [
                    {
                        "post_id": "p_1",
                        "username": "alice",
                        "content": "<p>Playing Hades!</p>",
                        "like_count": 999,
                    }
                ],
                "has_more": False,
            }
        if method == "GET" and path.startswith("/api/v1/likes/status"):
            return 200, {"liked": True, "count": 7}
        if method == "GET" and path == "/api/v1/me/save-devices":
            return 200, {
                "devices": [
                    {
                        "id": "dev_1",
                        "label": "Steam Deck (flatpak)",
                        "client_kind": "retroarch",
                        "token_prefix": "alva_sv_",
                    }
                ]
            }
        if method == "POST" and path == "/api/v1/me/save-devices":
            body_obj = json.loads(_body.decode("utf-8")) if _body else {}
            kind = body_obj.get("client_kind", "retroarch")
            dev_id = "dev_deck" if kind == "steamdeck" else "dev_2"
            return 201, {
                "id": dev_id,
                "label": body_obj.get("label", "Steam Deck"),
                "client_kind": kind,
                "token": "alva_sv_secret_device_tok",
                "token_prefix": "asv_sec",
            }
        if method == "DELETE" and path == "/api/v1/saves/device":
            return 204, None
        if method == "DELETE" and path == "/api/v1/me/save-devices/dev_1":
            return 204, None
        if method == "GET" and path == "/api/v1/saves/quota":
            return 200, {"used_bytes": 12_500_000, "limit_bytes": 1_073_741_824, "file_count": 14}
        if method == "POST" and path == "/api/v1/sync/pair/exchange":
            return 200, {
                "token": "alva_sv_from_code",
                "label": "Deck Web Pair",
                "client_kind": "retroarch",
                "username": "alvanista",
            }
        return 404, {"error": f"unhandled {method} {path}"}

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


class TestAlvaDeckBackend(unittest.TestCase):
    def test_settings_ignores_unknown_and_api_url_keys(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            plugin = Plugin(settings_dir=tmp)
            self.assertEqual(plugin.client.api_base_url, API_BASE_URL)
            res = asyncio.run(
                plugin.update_settings(
                    {
                        "api_base_url": "http://attacker.example",
                        "default_visibility": "friends",
                        "auto_checkin": True,
                        "auto_checkin_delay_min": 999,
                    }
                )
            )
            self.assertTrue(res["ok"])
            self.assertNotIn("api_base_url", res["data"])
            self.assertEqual(res["data"]["default_visibility"], "friends")
            self.assertTrue(res["data"]["auto_checkin"])
            self.assertEqual(res["data"]["auto_checkin_delay_min"], 60)
            self.assertEqual(plugin.client.api_base_url, "https://api.alvanista.com")

    def test_steam_scanner_and_path_traversal_containment(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            steamapps = root / "steamapps"
            steamapps.mkdir(parents=True)
            (steamapps / "appmanifest_1145360.acf").write_text(
                '"AppState"\n{\n\t"appid"\t\t"1145360"\n\t"name"\t\t"Hades"\n\t"LastPlayed"\t\t"1700000000"\n}\n',
                encoding="utf-8",
            )

            installed = discover_installed_games([root])
            self.assertIn("1145360", installed)
            self.assertEqual(installed["1145360"].name, "Hades")

            shots_dir = root / "userdata" / "123456" / "760" / "remote" / "1145360" / "screenshots"
            thumbs_dir = shots_dir / "thumbnails"
            thumbs_dir.mkdir(parents=True)
            shot_file = shots_dir / "20261207201530_1.jpg"
            thumb_file = thumbs_dir / "20261207201530_1.jpg"
            shot_file.write_bytes(b"\xff\xd8\xff\xe0fakejpeg")
            thumb_file.write_bytes(b"\xff\xd8\xff\xe0thumb")

            userdata_dir = str(root / "userdata")
            shots = scan_local_screenshots(userdata_override=userdata_dir, steam_roots=[root])
            self.assertEqual(len(shots), 1)
            self.assertEqual(shots[0].game_name, "Hades")
            self.assertEqual(shots[0].taken_at, "2026-12-07T20:15:30Z")

            uri = read_thumbnail_data_uri(shots[0].thumbnail_path, userdata_override=userdata_dir)
            self.assertIsNotNone(uri)
            assert uri is not None
            self.assertTrue(uri.startswith("data:image/jpeg;base64,"))

            # Arbitrary file outside Steam screenshots must be rejected
            outside_file = root / "secret.jpg"
            outside_file.write_bytes(b"\xff\xd8\xff\xe0secret")
            with self.assertRaises(AlvaApiError) as ctx:
                validate_screenshot_path(str(outside_file), userdata_override=userdata_dir)
            self.assertEqual(ctx.exception.code, "path_not_allowed")

            # Non-image file inside screenshots folder must be rejected
            bad_ext = shots_dir / "notes.txt"
            bad_ext.write_text("not an image", encoding="utf-8")
            with self.assertRaises(AlvaApiError) as ctx2:
                validate_screenshot_path(str(bad_ext), userdata_override=userdata_dir)
            self.assertEqual(ctx2.exception.code, "unsupported_format")

            self.assertEqual(
                parse_screenshot_timestamp("20260102030405_1.png", 0.0),
                "2026-01-02T03:04:05Z",
            )

    def test_client_device_auth_history_screenshots_and_likes(self) -> None:
        srv = _MockAlvanistaServer()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                shots_dir = root / "userdata" / "123456" / "760" / "remote" / "1145360" / "screenshots"
                shots_dir.mkdir(parents=True)
                img = shots_dir / "20261207201530_1.jpg"
                img.write_bytes(b"\xff\xd8\xff\xe0fakejpeg")

                settings = SettingsStore(tmp)
                settings.update({"steam_userdata_dir": str(root / "userdata")})
                tokens = TokenStore(tmp)
                client = AlvanistaClient(settings, tokens, api_base_url=srv.base_url)

                # 1. Device auth start + poll stores bearer token
                started = client.device_auth_start("Steam Deck")
                self.assertEqual(started["user_code"], "K7MP-4W9R")
                polled = client.device_auth_poll(started["device_code"])
                self.assertTrue(polled["authenticated"])
                self.assertEqual(tokens.load(), "tok_test_abc")

                # 2. Resolve Steam AppID via synced-games + enrich screenshots
                me = client.get_me(force_refresh=True)
                self.assertEqual(me["username"], "deckplayer")
                resolved = client.resolve_steam_game("1145360", "Hades")
                self.assertIsNotNone(resolved)
                assert resolved is not None
                self.assertEqual(resolved["game_id"], "game_hades")

                enriched = client.enrich_screenshots(
                    [{"steam_appid": "1145360", "game_name": "Steam App 1145360", "game_id": ""}]
                )
                self.assertEqual(enriched[0]["game_name"], "Hades")
                self.assertEqual(enriched[0]["game_id"], "game_hades")

                # 3. History upsert never sends ownership and includes playtime_mode
                client.upsert_history(
                    game_id="game_hades",
                    status="playing",
                    playtime_minutes=95,
                    playtime_mode="replace",
                    source="checkin",
                )
                hist_req = [r for r in srv.requests if r.path.endswith("/history/upsert")][-1]
                hist_body = json.loads(hist_req.body.decode("utf-8"))
                self.assertNotIn("ownership", hist_body)
                self.assertEqual(hist_body["playtime_hours"], 1)
                self.assertEqual(hist_body["playtime_minutes"], 35)
                self.assertEqual(hist_body["playtime_mode"], "replace")

                # 4. Screenshots: Gamelog + share AND direct timeline (validated path)
                gl = client.upload_screenshot_to_gamelog(
                    game_id="game_hades",
                    file_path=str(img),
                    caption="Boss down!",
                    visibility="public",
                    share_to_timeline=True,
                )
                self.assertEqual(gl["item"]["id"], "item_99")
                self.assertEqual(gl["shared_post"]["post_id"], "post_shared_1")

                tl = client.upload_screenshot_to_timeline(
                    file_path=str(img),
                    caption="Quick shot",
                    visibility="friends",
                    game_id="game_hades",
                    group_into_checkin=False,
                )
                self.assertEqual(tl["mode"], "timeline_post")
                self.assertEqual(tl["image_url"], "https://cdn.alvanista.com/content-images/shot.webp")
                self.assertEqual(tl["post"]["post_id"], "post_tl_1")

                # 5. Feed strips legacy like_count and reads /likes/status
                feed = client.get_home_timeline()
                self.assertEqual(len(feed["items"]), 1)
                post = feed["items"][0]
                self.assertNotIn("like_count", post)
                self.assertTrue(post["liked"])
                self.assertEqual(post["likes_count"], 7)
        finally:
            srv.close()

    def test_hybrid_cloud_save_and_retroarch_pairing(self) -> None:
        srv = _MockAlvanistaServer()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                fake_home = Path(tmp) / "home"
                cfg_file = fake_home / ".var/app/org.libretro.RetroArch/config/retroarch/retroarch.cfg"
                cfg_file.parent.mkdir(parents=True)
                cfg_file.write_text(
                    'video_driver = "vulkan"\ncloud_sync_enable = "false"\n',
                    encoding="utf-8",
                )

                # Arbitrary path outside allowlist is rejected
                rogue_cfg = fake_home / "other.cfg"
                rogue_cfg.write_text("foo = bar\n", encoding="utf-8")
                with self.assertRaises(AlvaApiError) as ctx:
                    validate_retroarch_config_path(str(rogue_cfg), home_override=fake_home)
                self.assertEqual(ctx.exception.code, "config_path_not_allowed")

                # Discover Flatpak RetroArch config
                configs = discover_retroarch_configs(home_override=fake_home)
                self.assertEqual(len(configs), 1)
                self.assertEqual(configs[0].kind, "flatpak")
                self.assertFalse(configs[0].alvanista_configured)

                settings = SettingsStore(tmp)
                tokens = TokenStore(tmp)
                tokens.save("tok_test_abc")
                client = AlvanistaClient(settings, tokens, api_base_url=srv.base_url)

                overview = client.get_cloud_save_overview(home_override=fake_home)
                self.assertTrue(overview["entitled"])
                self.assertEqual(len(overview["devices"]), 1)
                self.assertEqual(overview["quota"]["file_count"], 14)

                # Pair by minting a new RetroArch save device
                paired = client.pair_retroarch_new(
                    config_path=str(cfg_file),
                    label="Steam Deck (flatpak)",
                    home_override=fake_home,
                    check_running=False,
                )
                self.assertEqual(paired["device_id"], "dev_2")
                self.assertTrue(Path(paired["backup"]).is_file())

                updated_text = cfg_file.read_text(encoding="utf-8")
                self.assertIn('video_driver = "vulkan"', updated_text)
                self.assertIn('cloud_sync_enable = "true"', updated_text)
                self.assertIn('cloud_sync_driver = "webdav"', updated_text)
                self.assertIn(f'cloud_sync_url = "{srv.base_url}/dav/"', updated_text)
                self.assertIn('cloud_sync_username = "alvanista"', updated_text)
                self.assertIn('cloud_sync_password = "alva_sv_secret_device_tok"', updated_text)

                # Pair using web pairing code
                paired_code = client.pair_retroarch_with_code(
                    config_path=str(cfg_file),
                    pair_code="abc123code",
                    home_override=fake_home,
                    check_running=False,
                )
                self.assertEqual(paired_code["label"], "Deck Web Pair")
                self.assertIn('cloud_sync_password = "alva_sv_from_code"', cfg_file.read_text(encoding="utf-8"))

                # Revoke device
                rev = client.revoke_save_device("dev_1")
                self.assertTrue(rev["revoked"])

                # Register this Steam Deck directly with dedicated `steamdeck` kind
                reg = client.register_deck_save_device("Steam Deck")
                self.assertEqual(reg["id"], "dev_deck")
                self.assertEqual(reg["client_kind"], "steamdeck")
                self.assertEqual(client.save_devices.load_token(), "alva_sv_secret_device_tok")

                # Logout retires the Deck save-device token via DELETE /api/v1/saves/device
                client.logout()
                self.assertIsNone(client.save_devices.load_token())
                self.assertTrue(any(r.method == "DELETE" and r.path == "/api/v1/saves/device" for r in srv.requests))

                # Pure rewrite preserves existing unrelated lines
                rewritten = rewrite_retroarch_config('a = "1"\nb = "2"\n', [("b", "9"), ("c", "3")])
                self.assertEqual(rewritten, 'a = "1"\nb = "9"\nc = "3"\n')
        finally:
            srv.close()

    def test_checkin_grouping_and_full_gamelog_support(self) -> None:
        srv = _MockAlvanistaServer()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                shots_dir = root / "userdata" / "123456" / "760" / "remote" / "1145360" / "screenshots"
                shots_dir.mkdir(parents=True)
                img1 = shots_dir / "20261207201530_1.jpg"
                img2 = shots_dir / "20261207201600_1.jpg"
                img3 = shots_dir / "20261207201700_1.jpg"
                for p in (img1, img2, img3):
                    p.write_bytes(b"\xff\xd8\xff\xe0fakejpeg")

                fake_home = root / "home"
                videos_dir = fake_home / "Videos"
                videos_dir.mkdir(parents=True)
                clip = videos_dir / "hades_boss.mp4"
                clip.write_bytes(b"\x00\x00\x00\x18ftypmp42fakevideo")

                outside_clip = root / "outside.mp4"
                outside_clip.write_bytes(b"fake")
                with self.assertRaises(AlvaApiError) as ctx:
                    validate_video_path(str(outside_clip), home_override=fake_home)
                self.assertEqual(ctx.exception.code, "path_not_allowed")

                scanned_vids = scan_local_videos(limit=10, home_override=fake_home)
                self.assertEqual(len(scanned_vids), 1)
                self.assertEqual(scanned_vids[0].filename, "hades_boss.mp4")

                settings = SettingsStore(tmp)
                settings.update({"steam_userdata_dir": str(root / "userdata")})
                tokens = TokenStore(tmp)
                tokens.save("tok_test_abc")
                client = AlvanistaClient(settings, tokens, api_base_url=srv.base_url)

                # 1. Auto check-in creates once when no recent check-in exists, then deduplicates
                auto1 = client.auto_checkin_game(
                    game_id="game_hades",
                    game_title="Hades",
                    playtime_min=5,
                )
                self.assertTrue(auto1["created"])
                auto2 = client.auto_checkin_game(
                    game_id="game_hades",
                    game_title="Hades",
                    playtime_min=10,
                )
                self.assertFalse(auto2["created"])
                self.assertEqual(auto2["reason"], "recent_checkin_exists")

                # Reset mock check-in to test fresh check-in creation via screenshot batch
                srv.last_checkin = None

                # 2. Multi-screenshot direct post creates a check-in with BOTH images grouped
                created = client.upload_screenshots_to_checkin(
                    file_paths=[str(img1), str(img2)],
                    caption="First batch",
                    game_id="game_hades",
                    game_title="Hades",
                    is_spoiler=False,
                    group_into_checkin=True,
                )
                self.assertEqual(created["mode"], "checkin_created")
                self.assertEqual(len(created["image_urls"]), 2)
                create_req = [r for r in srv.requests if r.method == "POST" and r.path == "/api/v1/checkins"][-1]
                create_body = json.loads(create_req.body.decode("utf-8"))
                self.assertIn("shot.webp", create_body["comment"])
                self.assertIn("shot_2.webp", create_body["comment"])
                self.assertIn("First batch", create_body["comment"])

                # 2. Subsequent screenshot for same game appends into the SAME check-in via PUT
                appended = client.upload_screenshots_to_checkin(
                    file_paths=[str(img3)],
                    caption="More action",
                    game_id="game_hades",
                    game_title="Hades",
                    is_spoiler=True,
                    group_into_checkin=True,
                )
                self.assertEqual(appended["mode"], "checkin_updated")
                put_req = [r for r in srv.requests if r.method == "PUT" and r.path == "/api/v1/checkins/100"][-1]
                put_body = json.loads(put_req.body.decode("utf-8"))
                self.assertIn("shot.webp", put_body["comment"])
                self.assertIn("shot_2.webp", put_body["comment"])
                self.assertIn("shot_3.webp", put_body["comment"])
                self.assertIn("More action", put_body["comment"])
                self.assertTrue(put_body["spoiler"])

                # 2b. Gamelog upload with share_to_timeline=True ALSO groups into active check-in
                gl_grouped = client.upload_screenshot_to_gamelog(
                    game_id="game_hades",
                    file_path=str(img1),
                    caption="From Gamelog",
                    visibility="public",
                    share_to_timeline=True,
                )
                self.assertTrue(gl_grouped["checkin_updated"])
                self.assertIsNone(gl_grouped["shared_post"])
                put_gl = [r for r in srv.requests if r.method == "PUT" and r.path == "/api/v1/checkins/100"][-1]
                put_gl_body = json.loads(put_gl.body.decode("utf-8"))
                self.assertIn("From Gamelog", put_gl_body["comment"])
                self.assertIn("shot_4.webp", put_gl_body["comment"])

                # 3. Gamelog Albums: list + create
                albums = client.list_gamelog_albums("game_hades")
                self.assertEqual(len(albums), 1)
                self.assertEqual(albums[0]["id"], "alb_1")
                new_alb = client.create_gamelog_album(
                    game_id="game_hades",
                    title="Ending Run",
                    visibility="friends",
                )
                self.assertEqual(new_alb["id"], "alb_new")

                # 4. Gamelog Written Note
                note = client.create_gamelog_note(
                    game_id="game_hades",
                    title="Build notes",
                    body="Athena dash + Artemis crit melts bosses.",
                    visibility="private",
                )
                self.assertEqual(note["id"], "item_note_1")
                note_req = [
                    r for r in srv.requests
                    if r.method == "POST" and r.path.endswith("/gamelog/games/game_hades/items")
                ][-1]
                note_payload = json.loads(note_req.body.decode("utf-8"))
                self.assertEqual(note_payload["kind"], "note")
                self.assertEqual(note_payload["title"], "Build notes")

                # 5. Gamelog Audio Log
                audio_file = root / "audiolog.ogg"
                audio_file.write_bytes(b"OggSfakeopusdata")
                audio_res = client.upload_gamelog_audio(
                    game_id="game_hades",
                    file_path=audio_file,
                    title="Voice memo",
                    body="Post-boss thoughts",
                    visibility="friends",
                )
                self.assertEqual(audio_res["id"], "item_audio_1")

                # 6. Gamelog Video (3-step presigned PUT with NO Authorization header + share)
                vid_res = client.upload_gamelog_video(
                    game_id="game_hades",
                    file_path=str(clip),
                    caption="Clean clear",
                    visibility="public",
                    album_id="alb_new",
                    share_to_timeline=True,
                    home_override=fake_home,
                )
                self.assertEqual(vid_res["item"]["id"], "item_vid_1")
                self.assertEqual(vid_res["shared_post"]["post_id"], "post_shared_vid_1")
                put_r2 = [r for r in srv.requests if r.method == "PUT" and r.path == "/r2-presigned/vid1.mp4"][-1]
                self.assertNotIn("authorization", put_r2.headers)
                self.assertEqual(put_r2.headers.get("x-test-sig"), "sig123")
        finally:
            srv.close()

    def test_background_session_monitor_and_proc_detection(self) -> None:
        srv = _MockAlvanistaServer()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                fake_proc = root / "proc"
                (fake_proc / "101").mkdir(parents=True)
                (fake_proc / "101" / "cmdline").write_bytes(b"/usr/bin/python3\x00main.py\x00")
                (fake_proc / "202").mkdir(parents=True)
                (fake_proc / "202" / "cmdline").write_bytes(
                    b"/home/deck/.local/share/Steam/ubuntu12_32/reaper\x00SteamLaunch\x00AppId=1145360\x00--\x00/game\x00"
                )
                self.assertEqual(detect_running_steam_appid(fake_proc), "1145360")

                settings = SettingsStore(tmp)
                settings.update({"auto_checkin": True, "auto_checkin_delay_min": 2})
                tokens = TokenStore(tmp)
                tokens.save("tok_test_abc")
                client = AlvanistaClient(settings, tokens, api_base_url=srv.base_url)

                now = [1000.0]
                proc_state: list[str | None] = ["1145360"]
                monitor = GameSessionMonitor(
                    client,
                    proc_detector=lambda: proc_state[0],
                    clock=lambda: now[0],
                )

                # Tick 1 (t=0s): detects via /proc without any JS call, updates presence + history, no check-in yet
                st1 = monitor.tick()
                self.assertEqual(st1["active_appid"], "1145360")
                self.assertEqual(st1["game_id"], "game_hades")
                self.assertTrue(st1["presence_sent"])
                self.assertTrue(st1["history_sent"])
                self.assertFalse(st1["checkin_done"])
                self.assertEqual(
                    len([r for r in srv.requests if r.method == "POST" and r.path == "/api/v1/checkins"]),
                    0,
                )

                # Tick 2 (t=90s): still below 2-minute threshold -> no check-in yet
                now[0] += 90.0
                st2 = monitor.tick()
                self.assertFalse(st2["checkin_done"])

                # Tick 3 (t=125s): past 2-minute threshold -> auto check-in fires cleanly + toast queued!
                now[0] += 35.0
                st3 = monitor.tick()
                self.assertTrue(st3["checkin_done"])
                checkins = [r for r in srv.requests if r.method == "POST" and r.path == "/api/v1/checkins"]
                self.assertEqual(len(checkins), 1)
                chk_body = json.loads(checkins[0].body.decode("utf-8"))
                self.assertEqual(chk_body["game_id"], "game_hades")
                self.assertEqual(chk_body["platform"], "Steam Deck")
                self.assertEqual(chk_body["platform_id"], 141)
                self.assertEqual(chk_body["status"], "playing")
                self.assertEqual(chk_body["playtime_min"], 2)
                toasts = monitor.drain_toasts()
                self.assertEqual(len(toasts), 1)
                self.assertEqual(toasts[0]["kind"], "auto_checkin")

                # Auto-upload screenshot (STEAM + R1) groups into active check-in and deduplicates
                shots_dir = root / "userdata" / "123456" / "760" / "remote" / "1145360" / "screenshots"
                shots_dir.mkdir(parents=True)
                auto_shot = shots_dir / "20261209200500_1.jpg"
                auto_shot.write_bytes(b"\xff\xd8\xff\xe0autoshots")
                settings.update({"steam_userdata_dir": str(root / "userdata"), "auto_upload_screenshots": True})
                shot_res1 = monitor.handle_new_screenshot("1145360")
                self.assertTrue(shot_res1["uploaded"])
                self.assertTrue(shot_res1["checkin_updated"])
                shot_res2 = monitor.handle_new_screenshot("1145360")
                self.assertFalse(shot_res2["uploaded"])  # deduplicated

                # Periodic heartbeat while still playing (t = 12 min -> updates check-in live!)
                now[0] += 10 * 60.0  # total ~12 min
                monitor.tick()
                mid_puts = [
                    json.loads(r.body.decode("utf-8"))
                    for r in srv.requests
                    if r.method == "PUT" and r.path == "/api/v1/checkins/100" and b"playtime_min" in r.body
                ]
                self.assertEqual(len(mid_puts), 1)
                self.assertEqual(mid_puts[0]["playtime_min"], 12)

                # Unlock an achievement and play for 25 total minutes before exiting
                monitor.record_achievement_unlocked("1145360")
                now[0] += 13 * 60.0  # total ~25 min

                # Tick 4 & 5: game exits (/proc returns None for 2 ticks) -> updates playtime, syncs achievements, clears presence
                proc_state[0] = None
                now[0] += 15.0
                monitor.tick()  # grace tick 1
                self.assertEqual(monitor.status()["active_appid"], "1145360")
                now[0] += 15.0
                st_end = monitor.tick()  # grace tick 2 -> ends session
                self.assertEqual(st_end["active_appid"], "")
                self.assertTrue(
                    any(r.method == "DELETE" and r.path == "/api/v1/activity/status" for r in srv.requests)
                )
                put_playtimes = [
                    json.loads(r.body.decode("utf-8"))
                    for r in srv.requests
                    if r.method == "PUT" and r.path == "/api/v1/checkins/100" and b"playtime_min" in r.body
                ]
                self.assertEqual(len(put_playtimes), 2)
                self.assertGreaterEqual(put_playtimes[-1]["playtime_min"], 25)
                # Ensure history/upsert did not double-add playtime when check-in already synced it
                hist_adds = [
                    json.loads(r.body.decode("utf-8"))
                    for r in srv.requests
                    if r.method == "POST" and r.path.endswith("/history/upsert") and b"playtime_mode" in r.body
                ]
                self.assertEqual(len(hist_adds), 0)
                # Initial history upsert used canonical GameKave PC platform_id=141
                hist_initial = [
                    json.loads(r.body.decode("utf-8"))
                    for r in srv.requests
                    if r.method == "POST" and r.path.endswith("/history/upsert")
                ][0]
                self.assertEqual(hist_initial["platform_id"], 141)
                self.assertEqual(hist_initial["platform_name"], "PC (Microsoft Windows)")
                self.assertTrue(
                    any(r.method == "POST" and r.path.endswith("/platforms/sync") for r in srv.requests)
                )

                # Social comment, repost, and update checker
                cmt = client.create_comment("post", "p_1", "GG!")
                self.assertEqual(cmt["id"], "cmt_1")
                rep = client.repost_post("p_1")
                self.assertEqual(rep["id"], "rep_1")
                upd = client.check_for_update(
                    force=True,
                    current_version="1.1.0",
                    release_api_url=f"{srv.base_url}/mock-github-latest",
                )
                self.assertTrue(upd["update_available"])
                self.assertEqual(upd["latest_version"], "2.0.0")

                # In-Game Companion parallel aggregation & quick tip creation
                comp = client.get_game_companion("game_hades")
                self.assertEqual(comp["game_id"], "game_hades")
                self.assertEqual(len(comp["tips"]), 1)
                self.assertEqual(len(comp["guides"]), 1)
                self.assertEqual(len(comp["reviews"]), 1)
                self.assertEqual(comp["gamelog_summary"]["counts"]["screenshot"], 2)
                self.assertEqual(len(comp["gamelog_items"]), 1)
                self.assertEqual(len(comp["feed"]), 1)
                self.assertNotIn("like_count", comp["feed"][0])
                created_tip = client.create_tip(game_id="game_hades", body="Save Death Defiance for Hades!")
                self.assertEqual(created_tip["post_id"], "tip_new")
        finally:
            srv.close()


class ConsoleCollectionRegistrationTests(unittest.TestCase):
    def test_detect_deck_hardware_models_and_serial_sanitization(self) -> None:
        from alvadeck.hardware import clean_serial, detect_deck_hardware, mask_serial

        self.assertEqual(clean_serial("To be filled by O.E.M."), "")
        self.assertEqual(clean_serial("00000000"), "")
        self.assertEqual(clean_serial("FXAA41201234"), "FXAA41201234")
        self.assertEqual(mask_serial("FXAA41201234"), "FXAA••••1234")

        with tempfile.TemporaryDirectory() as tmp:
            dmi = Path(tmp) / "dmi_oled"
            dmi.mkdir()
            (dmi / "sys_vendor").write_text("Valve\n", encoding="utf-8")
            (dmi / "product_name").write_text("Galileo\n", encoding="utf-8")
            (dmi / "board_name").write_text("Galileo\n", encoding="utf-8")
            (dmi / "product_version").write_text("1\n", encoding="utf-8")
            (dmi / "product_serial").write_text("To be filled by O.E.M.\n", encoding="utf-8")

            hw_oled = detect_deck_hardware(
                serial_hint="FXAA41201234",
                bios_version="F7G0112",
                os_name="SteamOS 3.6",
                dmi_dir=dmi,
            )
            self.assertEqual(hw_oled.name, "Steam Deck OLED")
            self.assertEqual(hw_oled.manufacturer, "Valve")
            self.assertEqual(hw_oled.model_number, "Galileo")
            self.assertEqual(hw_oled.year, 2023)
            self.assertEqual(hw_oled.serial_number, "FXAA41201234")
            self.assertTrue(hw_oled.is_steam_deck)

            # LCD detected via Jupiter DMI + DMI serial fallback when serial_hint is empty
            dmi_lcd = Path(tmp) / "dmi_lcd"
            dmi_lcd.mkdir()
            (dmi_lcd / "sys_vendor").write_text("Valve\n", encoding="utf-8")
            (dmi_lcd / "product_name").write_text("Jupiter\n", encoding="utf-8")
            (dmi_lcd / "product_serial").write_text("FVAA21009999\n", encoding="utf-8")
            hw_lcd = detect_deck_hardware(dmi_dir=dmi_lcd, steam_logs_dir=Path(tmp) / "no_logs")
            self.assertEqual(hw_lcd.name, "Steam Deck")
            self.assertEqual(hw_lcd.model_number, "Jupiter")
            self.assertEqual(hw_lcd.year, 2022)
            self.assertEqual(hw_lcd.serial_number, "FVAA21009999")

            # Fallback to Steam's user-readable steamui_system.txt when DMI product_serial is unreadable (no wheel group)
            dmi_nowheel = Path(tmp) / "dmi_nowheel"
            dmi_nowheel.mkdir()
            (dmi_nowheel / "sys_vendor").write_text("Valve\n", encoding="utf-8")
            (dmi_nowheel / "product_name").write_text("Jupiter\n", encoding="utf-8")
            logs_dir = Path(tmp) / "steam_logs"
            logs_dir.mkdir()
            (logs_dir / "steamui_system.txt").write_text(
                "[2026-12-07 23:26:07] System details: vendor:Valve device:FVAA22914AE5 "
                "codename:holo variant:steamdeck version:3.9.5 build:20261023.100 "
                "bios:F7A0133 hardware:'SteamDeck' cef_debugging:0\n",
                encoding="utf-8",
            )
            hw_from_log = detect_deck_hardware(dmi_dir=dmi_nowheel, steam_logs_dir=logs_dir)
            self.assertEqual(hw_from_log.name, "Steam Deck")
            self.assertEqual(hw_from_log.model_number, "Jupiter")
            self.assertEqual(hw_from_log.serial_number, "FVAA22914AE5")
            self.assertEqual(hw_from_log.bios_version, "F7A0133")

    def test_register_deck_console_idempotent_create_update_and_multi_deck(self) -> None:
        consoles_store: list[dict[str, Any]] = []
        created_payloads: list[dict[str, Any]] = []
        updated_payloads: list[tuple[str, dict[str, Any]]] = []

        class _ConsoleMockServer(_MockAlvanistaServer):
            def dispatch(self, method: str, path: str, body: bytes) -> tuple[int, Any]:
                route = path.split("?", 1)[0]
                if route == "/api/v1/auth/me":
                    return 200, {"user_id": "u_1", "alva_id": "alva_1"}
                if route == "/api/v1/users/u_1/gamer":
                    return 200, {"gamer_id": "g_1", "username": "Toy"}
                if route == "/api/v1/hardware":
                    return 200, {
                        "items": [
                            {
                                "id": "11111111-2222-3333-4444-555555555555",
                                "name": "Steam Deck OLED",
                                "manufacturer": "Valve",
                            }
                        ]
                    }
                if route == "/api/v1/gamers/g_1/collection/consoles" and method == "GET":
                    return 200, {"entries": list(consoles_store), "total": len(consoles_store)}
                if route == "/api/v1/gamers/g_1/collection/consoles" and method == "POST":
                    payload = json.loads(body.decode("utf-8"))
                    created_payloads.append(payload)
                    entry = {"id": f"con_{len(consoles_store) + 1}", **payload}
                    consoles_store.append(entry)
                    return 201, entry
                if route.startswith("/api/v1/gamers/g_1/collection/consoles/") and method == "PUT":
                    entry_id = route.rsplit("/", 1)[-1]
                    payload = json.loads(body.decode("utf-8"))
                    updated_payloads.append((entry_id, payload))
                    for entry in consoles_store:
                        if entry["id"] == entry_id:
                            entry.update(payload)
                            return 200, entry
                    return 404, {"error": "not found"}
                return 404, {"error": f"unhandled {method} {path}"}

        srv = _ConsoleMockServer()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                dmi = root / "dmi"
                dmi.mkdir()
                (dmi / "sys_vendor").write_text("Valve\n", encoding="utf-8")
                (dmi / "product_name").write_text("Galileo\n", encoding="utf-8")

                settings = SettingsStore(root / "cfg")
                tokens = TokenStore(root / "cfg")
                tokens.save("tok_console")
                client = AlvanistaClient(settings, tokens, api_base_url=srv.base_url)

                # 1. Empty collection -> creates Steam Deck OLED with serial + hardware_id
                r1 = client.register_deck_console(
                    serial_number="FXAA41201234",
                    bios_version="F7G0112",
                    dmi_dir=dmi,
                )
                self.assertEqual(r1["status"], "created")
                self.assertEqual(r1["name"], "Steam Deck OLED")
                self.assertEqual(r1["serial_masked"], "FXAA••••1234")
                self.assertEqual(len(created_payloads), 1)
                self.assertEqual(created_payloads[0]["serial_number"], "FXAA41201234")
                self.assertEqual(created_payloads[0]["manufacturer"], "Valve")
                self.assertEqual(created_payloads[0]["model_number"], "Galileo")
                self.assertEqual(created_payloads[0]["year"], 2023)
                self.assertEqual(created_payloads[0]["ownership"], "owned")
                self.assertEqual(created_payloads[0]["hardware_id"], "11111111-2222-3333-4444-555555555555")

                # 2. Force re-run with same serial -> already_registered, zero duplicate POSTs
                r2 = client.register_deck_console(
                    serial_number="fxaa41201234",
                    force=True,
                    dmi_dir=dmi,
                )
                self.assertEqual(r2["status"], "already_registered")
                self.assertEqual(len(created_payloads), 1)

                # 3. Second physical Deck with DIFFERENT serial -> adds second entry
                r3 = client.register_deck_console(
                    serial_number="FVAA99998888",
                    bios_version="F7A0121",
                    force=True,
                    dmi_dir=root / "missing_dmi",
                )
                self.assertEqual(r3["status"], "created")
                self.assertEqual(r3["name"], "Steam Deck")
                self.assertEqual(len(created_payloads), 2)

                # 4. Existing manual Steam Deck entry with NO serial -> backfills serial via PUT
                consoles_store.clear()
                consoles_store.append({"id": "con_manual", "name": "Steam Deck", "serial_number": None})
                client.invalidate_caches()
                r4 = client.register_deck_console(
                    serial_number="FXAA77776666",
                    dmi_dir=dmi,
                )
                self.assertEqual(r4["status"], "updated_serial")
                self.assertEqual(r4["entry_id"], "con_manual")
                self.assertEqual(len(updated_payloads), 1)
                self.assertEqual(updated_payloads[0][1]["serial_number"], "FXAA77776666")

                # 5. Respects auto_register_console=False unless force=True
                settings.update({"auto_register_console": False})
                r5 = client.register_deck_console(serial_number="FXAA00001111", dmi_dir=dmi)
                self.assertEqual(r5["status"], "disabled")
        finally:
            srv.close()

    def test_legacy_pc_platform_id_migration_and_reattach_playtime(self) -> None:
        srv = _MockAlvanistaServer()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                # 1. Legacy settings.json with IGDB PC id=6 (Advanced Pico Beena in GameKave)
                # must auto-migrate to canonical GameKave PC (Microsoft Windows) id=141.
                settings_file = Path(tmp) / "settings.json"
                settings_file.write_text(
                    json.dumps({"pc_platform_id": 6, "auto_checkin": True, "auto_checkin_delay_min": 2}),
                    encoding="utf-8",
                )
                settings = SettingsStore(tmp)
                loaded = settings.load()
                self.assertEqual(loaded["pc_platform_id"], 141)
                persisted = json.loads(settings_file.read_text(encoding="utf-8"))
                self.assertEqual(persisted["pc_platform_id"], 141)

                # Explicit update with legacy 6 is also normalized to 141
                updated = settings.update({"pc_platform_id": 6})
                self.assertEqual(updated["pc_platform_id"], 141)

                # 2. Re-attaching to an existing recent check-in (<12h) with 10m baseline
                # accumulates the new session duration on top of 10m!
                srv.last_checkin = {
                    "id": 100,
                    "game_id": "game_hades",
                    "created_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                    "metadata": {"comment": "", "spoiler": False, "playtime_min": 10, "platform_id": 141},
                }
                tokens = TokenStore(tmp)
                tokens.save("tok_test_abc")
                client = AlvanistaClient(settings, tokens, api_base_url=srv.base_url)

                now = [5000.0]
                proc_state: list[str | None] = ["1145360"]
                monitor = GameSessionMonitor(
                    client,
                    proc_detector=lambda: proc_state[0],
                    clock=lambda: now[0],
                )
                monitor.tick()  # t=0
                now[0] += 125.0  # t=2m05s -> attaches to checkin 100 (base=10m)
                st_attach = monitor.tick()
                self.assertTrue(st_attach["checkin_done"])
                self.assertEqual(len([r for r in srv.requests if r.method == "POST" and r.path == "/api/v1/checkins"]), 0)

                # Play 12 total minutes and exit -> updates checkin 100 to 10 + 12 = 22m
                now[0] += 10 * 60.0
                proc_state[0] = None
                now[0] += 15.0
                monitor.tick()  # grace 1
                now[0] += 15.0
                monitor.tick()  # grace 2 -> finalize

                put_playtimes = [
                    json.loads(r.body.decode("utf-8"))
                    for r in srv.requests
                    if r.method == "PUT" and r.path == "/api/v1/checkins/100" and b"playtime_min" in r.body
                ]
                self.assertEqual(len(put_playtimes), 1)
                self.assertEqual(put_playtimes[0]["playtime_min"], 22)
        finally:
            srv.close()

    def test_background_screenshot_watcher_and_live_achievement_sync(self) -> None:
        srv = _MockAlvanistaServer()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                shots_dir = root / "userdata" / "88486656" / "760" / "remote" / "1145360" / "screenshots"
                shots_dir.mkdir(parents=True)

                # Historical screenshot from yesterday must NEVER be auto-uploaded
                old_shot = shots_dir / "20261201120000_1.jpg"
                old_shot.write_bytes(b"\xff\xd8\xff\xe0old_historical")
                old_mtime = 1_700_000_000.0
                os.utime(old_shot, (old_mtime, old_mtime))

                # Local Steam stats file (simulates ~/.local/share/Steam/appcache/stats)
                stats_dir = root / "steam_root" / "appcache" / "stats"
                stats_dir.mkdir(parents=True)
                stats_bin = stats_dir / "UserGameStats_88486656_1145360.bin"
                stats_bin.write_bytes(b"initial-stats-v1")

                settings = SettingsStore(tmp)
                settings.update(
                    {
                        "auto_checkin": True,
                        "auto_checkin_delay_min": 2,
                        "auto_upload_screenshots": True,
                        "auto_sync_achievements": True,
                        "steam_userdata_dir": str(root / "userdata"),
                    }
                )
                tokens = TokenStore(tmp)
                tokens.save("tok_test_abc")
                client = AlvanistaClient(settings, tokens, api_base_url=srv.base_url)

                from alvadeck.steam import snapshot_user_game_stats

                now = [1000.0]
                wall = [1_797_240_000.0]
                proc_state: list[str | None] = ["1145360"]
                monitor = GameSessionMonitor(
                    client,
                    proc_detector=lambda: proc_state[0],
                    clock=lambda: now[0],
                    wall_clock=lambda: wall[0],
                    stats_snapshotter=lambda aid: snapshot_user_game_stats(aid, steam_roots=[root / "steam_root"]),
                )

                # t=0s: session starts; historical screenshot is snapshotted & ignored
                monitor.tick()
                gamelog_uploads = [r for r in srv.requests if r.method == "POST" and r.path.endswith("/gamelog/games/game_hades/items")]
                self.assertEqual(len(gamelog_uploads), 0)

                # t=60s (before 2m auto check-in): user captures screenshot #1 via STEAM+R1 (no JS hook!)
                now[0] += 60.0
                wall[0] += 60.0
                shot1 = shots_dir / "20261214093800_1.jpg"
                shot1.write_bytes(b"\xff\xd8\xff\xe0shot_one")
                os.utime(shot1, (wall[0] - 5.0, wall[0] - 5.0))
                monitor.tick()
                # Held briefly until check-in posts at 2m so it groups cleanly into the check-in
                gamelog_uploads = [r for r in srv.requests if r.method == "POST" and r.path.endswith("/gamelog/games/game_hades/items")]
                self.assertEqual(len(gamelog_uploads), 0)

                # t=125s: auto check-in fires AND shot #1 immediately auto-uploads and groups into check-in!
                now[0] += 65.0
                wall[0] += 65.0
                monitor.tick()
                gamelog_uploads = [r for r in srv.requests if r.method == "POST" and r.path.endswith("/gamelog/games/game_hades/items")]
                self.assertEqual(len(gamelog_uploads), 1)
                checkin_puts = [r for r in srv.requests if r.method == "PUT" and r.path == "/api/v1/checkins/100" and b"shot" in r.body]
                self.assertEqual(len(checkin_puts), 1)

                # t=150s: user captures screenshot #2 mid-session -> auto-uploads on next tick (no JS hook!)
                now[0] += 25.0
                wall[0] += 25.0
                shot2 = shots_dir / "20261214094000_1.jpg"
                shot2.write_bytes(b"\xff\xd8\xff\xe0shot_two")
                os.utime(shot2, (wall[0] - 3.0, wall[0] - 3.0))
                monitor.tick()
                gamelog_uploads = [r for r in srv.requests if r.method == "POST" and r.path.endswith("/gamelog/games/game_hades/items")]
                self.assertEqual(len(gamelog_uploads), 2)

                # Next tick does NOT duplicate already uploaded screenshots
                now[0] += 15.0
                wall[0] += 15.0
                monitor.tick()
                gamelog_uploads = [r for r in srv.requests if r.method == "POST" and r.path.endswith("/gamelog/games/game_hades/items")]
                self.assertEqual(len(gamelog_uploads), 2)

                # t=180s: Steam unlocks achievement locally by updating UserGameStats_*.bin (no JS hook!)
                now[0] += 15.0
                wall[0] += 15.0
                stats_bin.write_bytes(b"unlocked-first-blood-v2")
                monitor.tick()
                self.assertEqual(monitor.status()["achievements_unlocked"], 1)
                # Not synced immediately (30s settle delay for Steam Web API)
                sync_calls = [r for r in srv.requests if r.method == "POST" and r.path.endswith("/platforms/sync")]
                self.assertEqual(len(sync_calls), 0)

                # t=215s (+35s later, STILL PLAYING): live achievement sync fires automatically!
                now[0] += 35.0
                wall[0] += 35.0
                monitor.tick()
                sync_calls = [r for r in srv.requests if r.method == "POST" and r.path.endswith("/platforms/sync")]
                self.assertEqual(len(sync_calls), 1)
                toasts = monitor.drain_toasts()
                self.assertTrue(any(t["kind"] == "achievements_synced" for t in toasts))
        finally:
            srv.close()


if __name__ == "__main__":
    unittest.main()
