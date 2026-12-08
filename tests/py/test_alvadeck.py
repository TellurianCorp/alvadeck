"""Unit tests for the AlvaDeck Python backend (security, Steam scanner, Cloud Save, Alvanista client)."""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import threading
import unittest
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
from alvadeck.config import SettingsStore, TokenStore, validate_base_url  # noqa: E402
from alvadeck.http_client import AlvaApiError  # noqa: E402
from alvadeck.steam import (  # noqa: E402
    discover_installed_games,
    parse_screenshot_timestamp,
    read_thumbnail_data_uri,
    scan_local_screenshots,
    validate_screenshot_path,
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
        if method == "POST" and path == "/api/v1/gamers/gamer_1/history/upsert":
            return 200, {"status": "ok"}
        if method == "POST" and path == "/api/v1/gamers/gamer_1/gamelog/games/game_hades/items":
            return 201, {"id": "item_99", "kind": "screenshot"}
        if method == "POST" and path == "/api/v1/gamers/gamer_1/gamelog/items/item_99/share":
            return 201, {"post_id": "post_shared_1"}
        if method == "POST" and path == "/api/v1/uploads/image":
            return 200, {"url": "https://cdn.alvanista.com/content-images/shot.webp"}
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
    def test_settings_url_validation_and_token_invalidation(self) -> None:
        self.assertEqual(validate_base_url("https://api.alvanista.com/", "https://x"), "https://api.alvanista.com")
        self.assertEqual(validate_base_url("http://127.0.0.1:8080/", "https://x"), "http://127.0.0.1:8080")
        with self.assertRaises(ValueError):
            validate_base_url("http://evil.example.com", "https://api.alvanista.com")

        with tempfile.TemporaryDirectory() as tmp:
            plugin = Plugin(settings_dir=tmp)
            plugin.token_store.save("prod_secret_token")
            self.assertEqual(plugin.token_store.load(), "prod_secret_token")

            # Reject insecure remote HTTP URL without clearing token
            bad = asyncio.run(plugin.update_settings({"api_base_url": "http://attacker.example"}))
            self.assertFalse(bad["ok"])
            self.assertEqual(plugin.token_store.load(), "prod_secret_token")

            # Changing API host to another valid URL clears the saved token
            ok = asyncio.run(plugin.update_settings({"api_base_url": "http://127.0.0.1:9999"}))
            self.assertTrue(ok["ok"])
            self.assertIsNone(plugin.token_store.load())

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
                settings.update({"api_base_url": srv.base_url, "steam_userdata_dir": str(root / "userdata")})
                tokens = TokenStore(tmp)
                client = AlvanistaClient(settings, tokens)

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
                )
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
                settings.update({"api_base_url": srv.base_url})
                tokens = TokenStore(tmp)
                tokens.save("tok_test_abc")
                client = AlvanistaClient(settings, tokens)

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


if __name__ == "__main__":
    unittest.main()
