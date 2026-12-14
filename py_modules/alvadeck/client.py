"""High-level Alvanista API v1 client for AlvaDeck.

Design guarantees:
- Play-history separation: automatic play sync writes only to
  POST /api/v1/gamers/:gamer_id/history/upsert with an explicit playtime_mode,
  never modifying collection ownership.
- Authoritative likes: timeline post like counts and states are read from
  GET /api/v1/likes/status instead of legacy post fields.
- Content visibility: supports public, friends (displayed as Gamers), private.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import html
import json
import time
import urllib.parse
from pathlib import Path
from typing import Any

from . import __version__ as ALVADECK_VERSION
from .cloud_saves import (
    DAV_USERNAME,
    apply_retroarch_cloud_sync,
    discover_retroarch_configs,
    is_retroarch_running,
    validate_retroarch_config_path,
)
from .config import (
    API_BASE_URL,
    DEFAULT_PC_PLATFORM_ID,
    LEGACY_IGDB_PC_PLATFORM_ID,
    SaveDeviceStore,
    SettingsStore,
    TokenStore,
)
from .hardware import clean_serial, detect_deck_hardware, mask_serial
from .http_client import AlvaApiError, HttpClient
from .steam import validate_screenshot_path, validate_video_path

VALID_CHECKIN_STATUSES = {"playing", "played", "finished", "replaying", "dropped"}
VALID_HISTORY_STATUSES = {
    "playing",
    "played",
    "finished",
    "completed",
    "abandoned",
    "unplayed",
    "backlog",
    "want_to_play",
}
VALID_PLAYTIME_MODES = {"add", "replace"}
VALID_VISIBILITIES = {"public", "friends", "private"}


class AlvanistaClient:
    """Orchestrates Alvanista API calls, identity caching, Steam matching, and Cloud Save pairing."""

    def __init__(
        self,
        settings: SettingsStore,
        tokens: TokenStore,
        save_devices: SaveDeviceStore | None = None,
        api_base_url: str = API_BASE_URL,
    ) -> None:
        self.settings = settings
        self.tokens = tokens
        self.save_devices = save_devices or SaveDeviceStore(settings.dir)
        self.api_base_url = api_base_url.rstrip("/")
        self._identity_cache: dict[str, Any] | None = None
        self._synced_steam_map: dict[str, dict[str, Any]] | None = None
        self._appid_lookup_cache: dict[str, dict[str, Any] | None] = {}
        self._update_cache: tuple[float, dict[str, Any]] | None = None
        self._console_sync_cache: dict[str, dict[str, Any]] = {}

    def _http(self) -> HttpClient:
        cfg = self.settings.load()
        lang = cfg.get("language", "auto")
        locale = "en" if lang == "auto" else str(lang)
        return HttpClient(base_url=self.api_base_url, locale=locale)

    def _require_token(self) -> str:
        token = self.tokens.load()
        if not token:
            raise AlvaApiError(status=401, code="not_authenticated", message="Not signed in to Alvanista")
        return token

    def invalidate_caches(self) -> None:
        self._identity_cache = None
        self._synced_steam_map = None
        self._appid_lookup_cache.clear()
        self._console_sync_cache.clear()

    # ── Authentication ──────────────────────────────────────────────────

    def is_authenticated(self) -> bool:
        return self.tokens.load() is not None

    def device_auth_start(self, device_name: str = "Steam Deck") -> dict[str, Any]:
        return self._http().request_json(
            "POST",
            "/api/v1/auth/device/start",
            json_body={"device_name": device_name or "Steam Deck"},
        )

    def device_auth_poll(self, device_code: str) -> dict[str, Any]:
        resp = self._http().request_json(
            "POST",
            "/api/v1/auth/device/poll",
            json_body={"device_code": device_code},
        )
        if isinstance(resp, dict) and resp.get("status") == "approved" and resp.get("access_token"):
            self.tokens.save(str(resp["access_token"]))
            self.invalidate_caches()
            return {"status": "approved", "authenticated": True}
        return {"status": resp.get("status", "pending") if isinstance(resp, dict) else "pending"}

    def exchange_handoff_code(self, code: str) -> dict[str, Any]:
        resp = self._http().request_json(
            "POST",
            "/api/v1/auth/desktop-exchange",
            json_body={"code": code.strip()},
        )
        token = resp.get("access_token") if isinstance(resp, dict) else None
        if not token:
            raise AlvaApiError(status=400, code="invalid_code", message="Invalid handoff code")
        self.tokens.save(str(token))
        self.invalidate_caches()
        return {"authenticated": True}

    def login_with_password(self, identifier: str, password: str) -> dict[str, Any]:
        resp = self._http().request_json(
            "POST",
            "/api/v1/auth/login",
            json_body={"identifier": identifier.strip(), "password": password},
        )
        token = resp.get("access_token") if isinstance(resp, dict) else None
        if not token:
            raise AlvaApiError(status=401, code="login_failed", message="Login did not return an access token")
        self.tokens.save(str(token))
        self.invalidate_caches()
        return {"authenticated": True}

    def save_session_token(self, token: str) -> dict[str, Any]:
        self.tokens.save(token)
        self.invalidate_caches()
        try:
            me = self.get_me(force_refresh=True)
            return {"authenticated": True, "me": me}
        except AlvaApiError:
            self.tokens.clear()
            self.invalidate_caches()
            raise

    def logout(self) -> dict[str, Any]:
        # Retire this Deck's own Cloud Save device token cleanly if present.
        device_token = self.save_devices.load_token()
        if device_token:
            try:
                self._http().request_json("DELETE", "/api/v1/saves/device", token=device_token)
            except AlvaApiError:
                pass
            self.save_devices.clear()

        token = self.tokens.load()
        if token:
            try:
                self._http().request_json("POST", "/api/v1/auth/logout", token=token)
            except AlvaApiError:
                pass
        self.tokens.clear()
        self.invalidate_caches()
        return {"authenticated": False}

    # ── Identity ────────────────────────────────────────────────────────

    def get_me(self, force_refresh: bool = False) -> dict[str, Any]:
        if self._identity_cache is not None and not force_refresh:
            return dict(self._identity_cache)

        token = self._require_token()
        http = self._http()
        me = http.request_json("GET", "/api/v1/auth/me", token=token)
        if not isinstance(me, dict):
            raise AlvaApiError(status=502, code="invalid_response", message="Unexpected /auth/me payload")

        user_id = str(me.get("user_id") or "")
        alva_id = str(me.get("alva_id") or "")
        identity: dict[str, Any] = {
            "user_id": user_id,
            "alva_id": alva_id,
            "gamer_id": "",
            "username": "",
            "avatar_url": "",
            "friends_count": me.get("friends_count"),
            "following_count": me.get("following_count"),
        }

        if user_id:
            try:
                gamer = http.request_json(
                    "GET",
                    f"/api/v1/users/{urllib.parse.quote(user_id, safe='')}/gamer",
                    token=token,
                )
                if isinstance(gamer, dict):
                    profile = gamer.get("gamer") if isinstance(gamer.get("gamer"), dict) else gamer
                    identity["gamer_id"] = str(
                        profile.get("gamer_id")
                        or profile.get("id")
                        or gamer.get("gamer_id")
                        or ""
                    )
                    identity["username"] = str(
                        profile.get("username")
                        or profile.get("gamer_tag")
                        or gamer.get("username")
                        or gamer.get("gamer_tag")
                        or ""
                    )
                    identity["avatar_url"] = str(
                        profile.get("avatar_url")
                        or profile.get("avatar")
                        or gamer.get("avatar_url")
                        or ""
                    )
            except AlvaApiError:
                pass

        self._identity_cache = dict(identity)
        return identity

    def _require_gamer_id(self) -> str:
        me = self.get_me()
        gamer_id = me.get("gamer_id") or ""
        if not gamer_id:
            raise AlvaApiError(status=400, code="missing_gamer_id", message="Could not resolve GamerID for account")
        return str(gamer_id)

    # ── Game Resolution (Steam AppID -> Alvanista game_id) ──────────────

    def _load_synced_steam_map(self, force_refresh: bool = False) -> dict[str, dict[str, Any]]:
        if self._synced_steam_map is not None and not force_refresh:
            return self._synced_steam_map

        token = self._require_token()
        gamer_id = self._require_gamer_id()
        mapping: dict[str, dict[str, Any]] = {}
        encoded_gamer = urllib.parse.quote(gamer_id, safe="")
        try:
            for page in range(1, 15):
                resp = self._http().request_json(
                    "GET",
                    f"/api/v1/gamers/{encoded_gamer}/synced-games",
                    token=token,
                    query={"platform": "steam", "page": page, "page_size": 200},
                )
                items = []
                page_size = 200
                if isinstance(resp, dict):
                    items = resp.get("games") or resp.get("items") or resp.get("synced_games") or []
                    if isinstance(resp.get("page_size"), int) and resp["page_size"] > 0:
                        page_size = resp["page_size"]
                elif isinstance(resp, list):
                    items = resp
                if not items:
                    break
                for row in items:
                    if not isinstance(row, dict):
                        continue
                    meta = row.get("platform_metadata") if isinstance(row.get("platform_metadata"), dict) else {}
                    ext_id = str(
                        row.get("platform_game_id")
                        or row.get("external_id")
                        or meta.get("appid")
                        or ""
                    ).strip()
                    game_id = str(
                        row.get("gamekave_game_id")
                        or row.get("matched_game_id")
                        or row.get("game_id")
                        or ""
                    ).strip()
                    title = str(row.get("game_title") or row.get("name") or "").strip()
                    if ext_id and (game_id or title):
                        mapping[ext_id] = {
                            "game_id": game_id,
                            "title": title,
                            "cover_url": str(row.get("cover_url") or row.get("game_cover_url") or ""),
                            "source": "synced_games",
                        }
                if len(items) < page_size:
                    break
        except AlvaApiError:
            pass
        self._synced_steam_map = mapping
        return mapping

    def enrich_screenshots(self, shots: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Populate Alvanista game titles and game_ids on scanned Steam screenshots."""
        if not shots:
            return shots
        synced: dict[str, dict[str, Any]] = {}
        if self.is_authenticated():
            try:
                synced = self._load_synced_steam_map()
            except AlvaApiError:
                synced = {}

        enriched: list[dict[str, Any]] = []
        for raw in shots:
            shot = dict(raw)
            appid = str(shot.get("steam_appid") or "").strip()
            current_name = str(shot.get("game_name") or "").strip()
            is_placeholder = not current_name or current_name == f"Steam App {appid}"

            entry = synced.get(appid)
            if entry:
                if entry.get("title"):
                    shot["game_name"] = entry["title"]
                    is_placeholder = False
                if entry.get("game_id"):
                    shot["game_id"] = entry["game_id"]

            if appid and (is_placeholder or not shot.get("game_id")):
                if appid not in self._appid_lookup_cache:
                    self._appid_lookup_cache[appid] = self.resolve_steam_game(
                        appid,
                        "" if is_placeholder else current_name,
                    )
                resolved = self._appid_lookup_cache[appid]
                if resolved:
                    if resolved.get("title") and (is_placeholder or not shot.get("game_name")):
                        shot["game_name"] = resolved["title"]
                    if resolved.get("game_id") and not shot.get("game_id"):
                        shot["game_id"] = resolved["game_id"]

            enriched.append(shot)
        return enriched

    def search_games(self, query: str, limit: int = 10) -> list[dict[str, Any]]:
        q = query.strip()
        if not q:
            return []
        token = self.tokens.load()
        resp = self._http().request_json(
            "GET",
            "/api/v1/games/search",
            token=token,
            query={"q": q, "limit": limit},
        )
        raw_games: list[Any] = []
        if isinstance(resp, dict):
            raw_games = resp.get("games") or resp.get("items") or resp.get("results") or []
        elif isinstance(resp, list):
            raw_games = resp

        normalized: list[dict[str, Any]] = []
        for g in raw_games:
            if not isinstance(g, dict):
                continue
            gid = str(g.get("id") or g.get("game_id") or "").strip()
            if not gid:
                continue
            meta = g.get("metadata") if isinstance(g.get("metadata"), dict) else {}
            normalized.append(
                {
                    "game_id": gid,
                    "title": str(g.get("title") or g.get("name") or ""),
                    "cover_url": str(g.get("cover_url") or g.get("cover") or ""),
                    "steamdb_id": str(g.get("steamdb_id") or meta.get("steam_appid") or ""),
                    "release_year": g.get("release_year"),
                }
            )
        return normalized

    def resolve_steam_game(self, steam_appid: str, game_name: str = "") -> dict[str, Any] | None:
        appid = str(steam_appid).strip()
        cfg = self.settings.load()

        custom_map = cfg.get("custom_appid_map", {})
        if appid and appid in custom_map:
            return {
                "game_id": str(custom_map[appid]),
                "title": game_name,
                "cover_url": "",
                "source": "custom_map",
            }

        if appid and self.is_authenticated():
            synced = self._load_synced_steam_map()
            if appid in synced and synced[appid].get("game_id"):
                return dict(synced[appid])

        if appid:
            try:
                for candidate in self.search_games(appid, limit=8):
                    if candidate.get("steamdb_id") == appid:
                        return {
                            "game_id": candidate["game_id"],
                            "title": candidate["title"] or game_name,
                            "cover_url": candidate["cover_url"],
                            "source": "steam_appid_search",
                        }
            except AlvaApiError:
                pass

        cleaned_name = game_name.strip()
        if cleaned_name:
            try:
                candidates = self.search_games(cleaned_name, limit=8)
                lower_target = cleaned_name.lower()
                for candidate in candidates:
                    if candidate["title"].strip().lower() == lower_target:
                        return {
                            "game_id": candidate["game_id"],
                            "title": candidate["title"],
                            "cover_url": candidate["cover_url"],
                            "source": "title_exact",
                        }
                if candidates:
                    top = candidates[0]
                    return {
                        "game_id": top["game_id"],
                        "title": top["title"],
                        "cover_url": top["cover_url"],
                        "source": "title_best",
                    }
            except AlvaApiError:
                pass

        return None

    # ── Presence / Live Activity ────────────────────────────────────────

    def get_my_status(self) -> Any:
        token = self._require_token()
        return self._http().request_json("GET", "/api/v1/activity/status", token=token)

    def set_playing_status(
        self,
        *,
        game_id: str = "",
        game_title: str = "",
        custom_message: str = "",
        platform: str = "Steam Deck",
        expires_in_hours: int = 4,
    ) -> Any:
        token = self._require_token()
        return self._http().request_json(
            "PUT",
            "/api/v1/activity/status",
            token=token,
            json_body={
                "game_id": game_id,
                "game_title": game_title,
                "custom_message": custom_message[:140],
                "platform": platform,
                "expires_in_hours": max(0, int(expires_in_hours)),
            },
        )

    def clear_my_status(self) -> Any:
        token = self._require_token()
        return self._http().request_json("DELETE", "/api/v1/activity/status", token=token)

    # ── History & Steam Sync ────────────────────────────────────────────

    def _resolve_pc_platform_id(self, platform_id: int | None = None) -> int:
        if platform_id is not None:
            pid = int(platform_id)
        else:
            cfg = self.settings.load()
            pid = int(cfg.get("pc_platform_id", DEFAULT_PC_PLATFORM_ID))
        if pid == LEGACY_IGDB_PC_PLATFORM_ID or pid <= 0:
            return DEFAULT_PC_PLATFORM_ID
        return pid

    def upsert_history(
        self,
        *,
        game_id: str,
        status: str,
        platform_id: int | None = None,
        platform_name: str = "PC (Microsoft Windows)",
        game_title: str = "",
        game_cover_url: str = "",
        playtime_minutes: int | None = None,
        playtime_mode: str | None = None,
        progress: int | None = None,
        source: str = "manual",
        last_played_at: str | None = None,
    ) -> Any:
        if status not in VALID_HISTORY_STATUSES:
            raise AlvaApiError(status=400, code="invalid_status", message=f"Invalid history status: {status}")

        token = self._require_token()
        gamer_id = self._require_gamer_id()
        pid = self._resolve_pc_platform_id(platform_id)

        payload: dict[str, Any] = {
            "game_id": game_id,
            "platform_id": pid,
            "platform_name": platform_name,
            "status": status,
            "source": source,
        }
        if game_title:
            payload["game_title"] = game_title
        if game_cover_url:
            payload["game_cover_url"] = game_cover_url
        if progress is not None:
            payload["progress"] = max(0, min(100, int(progress)))
        if last_played_at:
            payload["last_played_at"] = last_played_at

        if playtime_minutes is not None:
            mode = playtime_mode or "replace"
            if mode not in VALID_PLAYTIME_MODES:
                raise AlvaApiError(
                    status=400,
                    code="invalid_playtime_mode",
                    message="playtime_mode must be 'add' or 'replace'",
                )
            total_min = max(0, int(playtime_minutes))
            payload["playtime_hours"] = total_min // 60
            payload["playtime_minutes"] = total_min % 60
            payload["playtime_mode"] = mode

        return self._http().request_json(
            "POST",
            f"/api/v1/gamers/{urllib.parse.quote(gamer_id, safe='')}/history/upsert",
            token=token,
            json_body=payload,
        )

    def get_history(self, *, status: str = "", limit: int = 20, offset: int = 0) -> Any:
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        return self._http().request_json(
            "GET",
            f"/api/v1/gamers/{urllib.parse.quote(gamer_id, safe='')}/history",
            token=token,
            query={"status": status or None, "limit": limit, "offset": offset, "sort": "updated_at", "order": "desc"},
        )

    def get_history_stats(self) -> Any:
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        return self._http().request_json(
            "GET",
            f"/api/v1/gamers/{urllib.parse.quote(gamer_id, safe='')}/history/stats",
            token=token,
        )

    def trigger_steam_sync(self) -> dict[str, Any]:
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        http = self._http()
        encoded = urllib.parse.quote(gamer_id, safe="")
        results: dict[str, Any] = {}
        results["platforms_sync"] = http.request_json(
            "POST",
            f"/api/v1/gamers/{encoded}/platforms/sync",
            token=token,
            json_body={"platform": "steam"},
        )
        self._synced_steam_map = None
        return results

    def sync_steam_achievements(self) -> dict[str, Any]:
        """Trigger Alvanista's Steam platform & achievements sync (user-scoped endpoint).

        Calls POST /api/v1/gamers/:gamer_id/platforms/sync which queues GameKave's
        Steam library + achievements fetch and triggers check-in trophy matching.
        Handles server-side 10-minute cooldown (HTTP 429) cleanly so callers can
        reschedule without treating it as a hard failure.
        """
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        encoded = urllib.parse.quote(gamer_id, safe="")
        try:
            resp = self._http().request_json(
                "POST",
                f"/api/v1/gamers/{encoded}/platforms/sync",
                token=token,
                json_body={"platform": "steam"},
            )
            self._synced_steam_map = None
            out: dict[str, Any] = {"synced": True, "cooldown": False}
            if isinstance(resp, dict):
                if resp.get("job_id"):
                    out["job_id"] = resp["job_id"]
                out["response"] = resp
            return out
        except AlvaApiError as exc:
            if exc.status == 429:
                retry_after = 600
                if isinstance(exc.details, dict):
                    raw_retry = exc.details.get("retry_after_seconds")
                    try:
                        if raw_retry is not None:
                            retry_after = max(5, int(raw_retry))
                    except (TypeError, ValueError):
                        pass
                return {
                    "synced": False,
                    "cooldown": True,
                    "retry_after_seconds": retry_after,
                }
            raise

    # ── Hybrid Cloud Save Overview & RetroArch WebDAV Pairing ───────────

    def get_cloud_save_overview(self, *, home_override: Path | None = None) -> dict[str, Any]:
        token = self._require_token()
        http = self._http()

        devices_resp = http.request_json("GET", "/api/v1/me/save-devices", token=token)
        devices = devices_resp.get("devices", []) if isinstance(devices_resp, dict) else []

        quota: Any = None
        quota_entitled = True
        try:
            quota = http.request_json("GET", "/api/v1/saves/quota", token=token)
        except AlvaApiError as exc:
            if exc.status == 402:
                quota_entitled = False
            elif exc.status not in (404, 503):
                raise

        configs = [c.to_dict() for c in discover_retroarch_configs(home_override=home_override)]

        local_meta = self.save_devices.load_meta()
        this_deck_device_id = ""
        if local_meta:
            local_id = local_meta["device_id"]
            if any(isinstance(d, dict) and str(d.get("id")) == local_id for d in devices):
                this_deck_device_id = local_id
            else:
                # Revoked remotely on /sync -> drop stale local credentials.
                self.save_devices.clear()

        return {
            "devices": devices,
            "quota": quota,
            "entitled": quota_entitled,
            "this_deck_device_id": this_deck_device_id,
            "retroarch_configs": configs,
            "retroarch_running": is_retroarch_running(),
        }

    def register_deck_save_device(self, label: str = "Steam Deck") -> dict[str, Any]:
        token = self._require_token()
        clean_label = (label.strip() or "Steam Deck")[:80]
        created = self._http().request_json(
            "POST",
            "/api/v1/me/save-devices",
            token=token,
            json_body={"label": clean_label, "client_kind": "steamdeck"},
        )
        device_token = created.get("token") if isinstance(created, dict) else ""
        device_id = str(created.get("id") or "") if isinstance(created, dict) else ""
        if not device_token or not device_id:
            raise AlvaApiError(status=502, code="save_device_no_token", message="Server did not return a device token")

        self.save_devices.save(
            token=str(device_token),
            device_id=device_id,
            label=str(created.get("label") or clean_label),
            client_kind=str(created.get("client_kind") or "steamdeck"),
        )
        return {
            "id": device_id,
            "label": str(created.get("label") or clean_label),
            "client_kind": str(created.get("client_kind") or "steamdeck"),
            "token_prefix": str(created.get("token_prefix") or ""),
        }

    def revoke_save_device(self, device_id: str) -> dict[str, Any]:
        token = self._require_token()
        clean_id = device_id.strip()
        self._http().request_json(
            "DELETE",
            f"/api/v1/me/save-devices/{urllib.parse.quote(clean_id, safe='')}",
            token=token,
        )
        local_meta = self.save_devices.load_meta()
        if local_meta and local_meta.get("device_id") == clean_id:
            self.save_devices.clear()
        return {"revoked": True}

    def pair_retroarch_new(
        self,
        *,
        config_path: str,
        label: str = "Steam Deck (RetroArch)",
        home_override: Path | None = None,
        check_running: bool = True,
    ) -> dict[str, Any]:
        token = self._require_token()
        # Validate target path and running state BEFORE minting a device token on the server.
        if check_running and is_retroarch_running():
            raise AlvaApiError(
                status=409,
                code="retroarch_running",
                message="Close RetroArch before pairing Cloud Save",
            )
        validated_path = validate_retroarch_config_path(config_path, home_override=home_override)

        clean_label = (label.strip() or "Steam Deck (RetroArch)")[:80]
        created = self._http().request_json(
            "POST",
            "/api/v1/me/save-devices",
            token=token,
            json_body={"label": clean_label, "client_kind": "retroarch"},
        )
        device_token = created.get("token") if isinstance(created, dict) else ""
        if not device_token:
            raise AlvaApiError(status=502, code="save_device_no_token", message="Server did not return a device token")

        dav_url = f"{self.api_base_url}/dav/"
        applied = apply_retroarch_cloud_sync(
            config_path=str(validated_path),
            dav_url=dav_url,
            token=str(device_token),
            username=DAV_USERNAME,
            home_override=home_override,
            check_running=check_running,
        )
        return {
            "device_id": created.get("id", ""),
            "label": created.get("label", clean_label),
            "path": applied["path"],
            "backup": applied["backup"],
        }

    def pair_retroarch_with_code(
        self,
        *,
        config_path: str,
        pair_code: str,
        home_override: Path | None = None,
        check_running: bool = True,
    ) -> dict[str, Any]:
        if check_running and is_retroarch_running():
            raise AlvaApiError(
                status=409,
                code="retroarch_running",
                message="Close RetroArch before pairing Cloud Save",
            )
        validated_path = validate_retroarch_config_path(config_path, home_override=home_override)

        resp = self._http().request_json(
            "POST",
            "/api/v1/sync/pair/exchange",
            json_body={"code": pair_code.strip()},
        )
        device_token = resp.get("token") if isinstance(resp, dict) else ""
        if not device_token:
            raise AlvaApiError(status=404, code="pair_code_invalid", message="Invalid or expired pairing code")

        dav_url = f"{self.api_base_url}/dav/"
        applied = apply_retroarch_cloud_sync(
            config_path=str(validated_path),
            dav_url=dav_url,
            token=str(device_token),
            username=str(resp.get("username") or DAV_USERNAME),
            home_override=home_override,
            check_running=check_running,
        )
        return {
            "label": str(resp.get("label") or "RetroArch"),
            "path": applied["path"],
            "backup": applied["backup"],
        }

    # ── Check-ins & Reviews ─────────────────────────────────────────────

    def create_checkin(
        self,
        *,
        game_id: str,
        status: str,
        comment: str = "",
        playtime_min: int = 0,
        spoiler: bool = False,
        game_title: str = "",
        game_cover_url: str = "",
        platform_id: int | None = None,
    ) -> Any:
        if status not in VALID_CHECKIN_STATUSES:
            raise AlvaApiError(
                status=400,
                code="invalid_status",
                message="status must be playing, played, finished, replaying, or dropped",
            )
        token = self._require_token()
        pid = self._resolve_pc_platform_id(platform_id)

        body: dict[str, Any] = {
            "game_id": game_id,
            "platform": "Steam Deck",
            "platform_id": pid,
            "status": status,
            "spoiler": bool(spoiler),
        }
        if comment.strip():
            body["comment"] = f"<p>{html.escape(comment.strip())}</p>"
        if playtime_min > 0:
            body["playtime_min"] = int(playtime_min)
        if game_title:
            body["game_title"] = game_title
        if game_cover_url:
            body["game_cover_url"] = game_cover_url

        return self._http().request_json("POST", "/api/v1/checkins", token=token, json_body=body)

    def auto_checkin_game(
        self,
        *,
        game_id: str,
        game_title: str = "",
        game_cover_url: str = "",
        playtime_min: int = 0,
        dedup_hours: int = 12,
    ) -> dict[str, Any]:
        """Create an automatic 'playing' check-in for a Steam Deck session if none exists in the last 12h."""
        clean_game_id = game_id.strip()
        if not clean_game_id:
            return {"created": False, "reason": "missing_game_id"}

        recent = self._get_recent_checkin(clean_game_id, max_age_hours=dedup_hours)
        if recent is not None:
            meta = recent.get("metadata") if isinstance(recent.get("metadata"), dict) else {}
            existing_pm = recent.get("playtime_min")
            if existing_pm is None:
                existing_pm = meta.get("playtime_min")
            try:
                base_min = max(0, int(existing_pm or 0))
            except (TypeError, ValueError):
                base_min = 0
            return {
                "created": False,
                "reason": "recent_checkin_exists",
                "checkin_id": recent.get("checkin_id") or recent.get("id"),
                "playtime_min": base_min,
            }

        created = self.create_checkin(
            game_id=clean_game_id,
            status="playing",
            comment="",
            playtime_min=max(0, int(playtime_min)),
            spoiler=False,
            game_title=game_title,
            game_cover_url=game_cover_url,
        )
        checkin_id = None
        if isinstance(created, dict):
            # POST /api/v1/checkins returns an enriched FeedPost whose numeric
            # check-in ID lives in `checkin_id` (raw fallback returns `id`).
            checkin_id = created.get("checkin_id") or created.get("id")
        return {"created": True, "checkin_id": checkin_id, "checkin": created}

    def update_checkin_playtime(self, checkin_id: str | int, playtime_min: int) -> Any:
        token = self._require_token()
        safe_min = max(1, int(playtime_min))
        return self._http().request_json(
            "PUT",
            f"/api/v1/checkins/{urllib.parse.quote(str(checkin_id), safe='')}",
            token=token,
            json_body={"playtime_min": safe_min},
        )

    def create_review(
        self,
        *,
        game_id: str,
        title: str,
        body: str,
        locale: str = "pt",
        scores: dict[str, float] | None = None,
    ) -> Any:
        token = self._require_token()
        lang = locale if locale in ("pt", "en") else "en"
        clean_body = body.strip()
        if not clean_body:
            raise AlvaApiError(status=400, code="empty_body", message="Review text is required")

        payload: dict[str, Any] = {
            "game_id": game_id,
            "content": {
                lang: {
                    "title": title.strip(),
                    "body": f"<p>{html.escape(clean_body)}</p>",
                }
            },
        }
        if scores:
            allowed_keys = {"overall", "gameplay", "story", "music", "graphics", "accessibility"}
            filtered = {k: float(v) for k, v in scores.items() if k in allowed_keys and v is not None}
            if filtered:
                payload["scores"] = filtered

        return self._http().request_json("POST", "/api/v1/reviews", token=token, json_body=payload)

    # ── In-Game Companion (Tips, Guides, Reviews, Gamelog, Game Feed) ───

    def create_tip(self, *, game_id: str, body: str, visibility: str = "public") -> Any:
        if visibility not in VALID_VISIBILITIES:
            raise AlvaApiError(status=400, code="invalid_visibility", message="Invalid visibility")
        clean_body = body.strip()
        if not clean_body:
            raise AlvaApiError(status=400, code="empty_body", message="Tip text is required")
        token = self._require_token()
        return self._http().request_json(
            "POST",
            "/api/v1/tips",
            token=token,
            json_body={
                "game_id": game_id,
                "body": clean_body,
                "visibility": visibility,
            },
        )

    def get_game_companion(self, game_id: str) -> dict[str, Any]:
        """Fetch full companion context for the active game in parallel:
        community tips, guides, reviews, user's Gamelog summary/items, and game feed.
        """
        clean_gid = game_id.strip()
        if not clean_gid:
            raise AlvaApiError(status=400, code="missing_game_id", message="game_id is required")

        token = self._require_token()
        gamer_id = self._require_gamer_id()
        http = self._http()
        encoded_gamer = urllib.parse.quote(gamer_id, safe="")
        encoded_game = urllib.parse.quote(clean_gid, safe="")

        def _fetch_tips() -> list[dict[str, Any]]:
            try:
                resp = http.request_json(
                    "GET",
                    "/api/v1/tips",
                    token=token,
                    query={"game_id": clean_gid, "page": 1, "page_size": 10},
                )
                items = resp.get("items") if isinstance(resp, dict) else []
                return items if isinstance(items, list) else []
            except AlvaApiError:
                return []

        def _fetch_guides() -> list[dict[str, Any]]:
            try:
                resp = http.request_json(
                    "GET",
                    "/api/v1/guides",
                    token=token,
                    query={"game_id": clean_gid, "page": 1, "page_size": 8},
                )
                items = resp.get("items") if isinstance(resp, dict) else []
                return items if isinstance(items, list) else []
            except AlvaApiError:
                return []

        def _fetch_reviews() -> list[dict[str, Any]]:
            try:
                resp = http.request_json(
                    "GET",
                    "/api/v1/reviews",
                    token=token,
                    query={"game_id": clean_gid, "page": 1, "page_size": 8},
                )
                items = resp.get("items") if isinstance(resp, dict) else []
                return items if isinstance(items, list) else []
            except AlvaApiError:
                return []

        def _fetch_gamelog_summary() -> dict[str, Any] | None:
            try:
                resp = http.request_json(
                    "GET",
                    f"/api/v1/gamers/{encoded_gamer}/gamelog/games/{encoded_game}/summary",
                    token=token,
                )
                return resp if isinstance(resp, dict) else None
            except AlvaApiError:
                return None

        def _fetch_gamelog_items() -> list[dict[str, Any]]:
            try:
                resp = http.request_json(
                    "GET",
                    f"/api/v1/gamers/{encoded_gamer}/gamelog/games/{encoded_game}/items",
                    token=token,
                    query={"limit": 15},
                )
                items = resp.get("items") if isinstance(resp, dict) else []
                return items if isinstance(items, list) else []
            except AlvaApiError:
                return []

        def _fetch_game_feed() -> list[dict[str, Any]]:
            try:
                resp = http.request_json(
                    "GET",
                    f"/api/v1/timeline/game/{encoded_game}",
                    token=token,
                    query={"page": 1, "page_size": 10},
                )
                raw = []
                if isinstance(resp, dict):
                    raw = resp.get("items") or resp.get("posts") or []
                cleaned: list[dict[str, Any]] = []
                for p in raw:
                    if isinstance(p, dict):
                        item = dict(p)
                        item.pop("like_count", None)
                        cleaned.append(item)
                return cleaned
            except AlvaApiError:
                return []

        with ThreadPoolExecutor(max_workers=6) as pool:
            f_tips = pool.submit(_fetch_tips)
            f_guides = pool.submit(_fetch_guides)
            f_reviews = pool.submit(_fetch_reviews)
            f_gl_summary = pool.submit(_fetch_gamelog_summary)
            f_gl_items = pool.submit(_fetch_gamelog_items)
            f_feed = pool.submit(_fetch_game_feed)

            return {
                "game_id": clean_gid,
                "tips": f_tips.result(),
                "guides": f_guides.result(),
                "reviews": f_reviews.result(),
                "gamelog_summary": f_gl_summary.result(),
                "gamelog_items": f_gl_items.result(),
                "feed": f_feed.result(),
            }

    # ── Gamelog (Screenshots, Notes, Audio, Videos, Albums) & Check-in Grouping ──

    def list_gamelog_albums(self, game_id: str) -> list[dict[str, Any]]:
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        resp = self._http().request_json(
            "GET",
            f"/api/v1/gamers/{urllib.parse.quote(gamer_id, safe='')}/gamelog/games/{urllib.parse.quote(game_id, safe='')}/albums",
            token=token,
        )
        if isinstance(resp, dict) and isinstance(resp.get("albums"), list):
            return resp["albums"]
        return []

    def create_gamelog_album(
        self,
        *,
        game_id: str,
        title: str,
        description: str = "",
        visibility: str = "private",
        platform_id: int | None = None,
    ) -> Any:
        if visibility not in VALID_VISIBILITIES:
            raise AlvaApiError(status=400, code="invalid_visibility", message="Invalid visibility")
        clean_title = title.strip()
        if not clean_title:
            raise AlvaApiError(status=400, code="empty_title", message="Album title is required")
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        pid = self._resolve_pc_platform_id(platform_id)
        payload: dict[str, Any] = {
            "title": clean_title[:120],
            "platform_id": pid,
            "visibility": visibility,
        }
        if description.strip():
            payload["description"] = description.strip()[:500]
        return self._http().request_json(
            "POST",
            f"/api/v1/gamers/{urllib.parse.quote(gamer_id, safe='')}/gamelog/games/{urllib.parse.quote(game_id, safe='')}/albums",
            token=token,
            json_body=payload,
        )

    def create_gamelog_note(
        self,
        *,
        game_id: str,
        body: str,
        title: str = "",
        visibility: str = "private",
        platform_id: int | None = None,
        taken_at: str = "",
    ) -> Any:
        if visibility not in VALID_VISIBILITIES:
            raise AlvaApiError(status=400, code="invalid_visibility", message="Invalid visibility")
        clean_body = body.strip()
        if not clean_body:
            raise AlvaApiError(status=400, code="empty_body", message="Note text is required")
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        pid = self._resolve_pc_platform_id(platform_id)
        payload: dict[str, Any] = {
            "kind": "note",
            "body": clean_body,
            "platform_id": pid,
            "visibility": visibility,
            "taken_at": taken_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        }
        if title.strip():
            payload["title"] = title.strip()[:120]
        return self._http().request_json(
            "POST",
            f"/api/v1/gamers/{urllib.parse.quote(gamer_id, safe='')}/gamelog/games/{urllib.parse.quote(game_id, safe='')}/items",
            token=token,
            json_body=payload,
        )

    def upload_gamelog_audio(
        self,
        *,
        game_id: str,
        file_path: Path,
        title: str = "",
        body: str = "",
        visibility: str = "private",
        platform_id: int | None = None,
        taken_at: str = "",
    ) -> Any:
        if visibility not in VALID_VISIBILITIES:
            raise AlvaApiError(status=400, code="invalid_visibility", message="Invalid visibility")
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        pid = self._resolve_pc_platform_id(platform_id)
        fields: dict[str, str] = {
            "kind": "audio",
            "visibility": visibility,
            "platform_id": str(pid),
            "taken_at": taken_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        }
        if title.strip():
            fields["title"] = title.strip()[:120]
        if body.strip():
            fields["body"] = body.strip()[:2000]
        encoded_gamer = urllib.parse.quote(gamer_id, safe="")
        encoded_game = urllib.parse.quote(game_id, safe="")
        return self._http().upload_file(
            f"/api/v1/gamers/{encoded_gamer}/gamelog/games/{encoded_game}/items",
            token=token,
            file_path=file_path,
            file_field="file",
            fields=fields,
            timeout=120.0,
        )

    def upload_gamelog_video(
        self,
        *,
        game_id: str,
        file_path: str,
        caption: str = "",
        visibility: str = "private",
        album_id: str = "",
        platform_id: int | None = None,
        taken_at: str = "",
        share_to_timeline: bool = False,
        home_override: Path | None = None,
    ) -> dict[str, Any]:
        if visibility not in VALID_VISIBILITIES:
            raise AlvaApiError(status=400, code="invalid_visibility", message="Invalid visibility")
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        validated = validate_video_path(file_path, home_override=home_override)
        pid = self._resolve_pc_platform_id(platform_id)

        ext = validated.suffix.lower()
        content_type = "video/webm" if ext == ".webm" else ("video/quicktime" if ext == ".mov" else "video/mp4")
        reserve_payload: dict[str, Any] = {
            "kind": "video",
            "size_bytes": validated.stat().st_size,
            "content_type": content_type,
            "platform_id": pid,
            "visibility": visibility,
        }
        if caption.strip():
            reserve_payload["body"] = caption.strip()[:2000]
        if album_id:
            reserve_payload["album_id"] = album_id
        if taken_at:
            reserve_payload["taken_at"] = taken_at

        http = self._http()
        encoded_gamer = urllib.parse.quote(gamer_id, safe="")
        encoded_game = urllib.parse.quote(game_id, safe="")
        reserved = http.request_json(
            "POST",
            f"/api/v1/gamers/{encoded_gamer}/gamelog/games/{encoded_game}/uploads",
            token=token,
            json_body=reserve_payload,
        )
        if not isinstance(reserved, dict) or not reserved.get("item_id") or not reserved.get("upload_url"):
            raise AlvaApiError(status=502, code="reserve_failed", message="Could not reserve video upload")

        item_id = str(reserved["item_id"])
        headers = reserved.get("upload_headers") if isinstance(reserved.get("upload_headers"), dict) else {}
        http.put_raw_url(
            str(reserved["upload_url"]),
            file_path=validated,
            headers={str(k): str(v) for k, v in headers.items()},
        )

        # Complete upload (briefly poll if server responds processing)
        encoded_item = urllib.parse.quote(item_id, safe="")
        item = http.request_json(
            "POST",
            f"/api/v1/gamers/{encoded_gamer}/gamelog/items/{encoded_item}/complete",
            token=token,
            timeout=90.0,
        )
        for _ in range(4):
            if isinstance(item, dict) and item.get("id"):
                break
            time.sleep(2.0)
            item = http.request_json(
                "POST",
                f"/api/v1/gamers/{encoded_gamer}/gamelog/items/{encoded_item}/complete",
                token=token,
                timeout=90.0,
            )

        shared_post = None
        if share_to_timeline and visibility in ("public", "friends"):
            shared_post = http.request_json(
                "POST",
                f"/api/v1/gamers/{encoded_gamer}/gamelog/items/{encoded_item}/share",
                token=token,
                json_body={"text": caption.strip(), "visibility": visibility},
                timeout=90.0,
            )

        return {"item": item, "shared_post": shared_post}

    def upload_screenshot_to_gamelog(
        self,
        *,
        game_id: str,
        file_path: str,
        caption: str = "",
        visibility: str = "public",
        album_id: str = "",
        platform_id: int | None = None,
        taken_at: str = "",
        share_to_timeline: bool = False,
        share_text: str = "",
    ) -> dict[str, Any]:
        if visibility not in VALID_VISIBILITIES:
            raise AlvaApiError(status=400, code="invalid_visibility", message="Invalid visibility")
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        cfg = self.settings.load()
        validated_file = validate_screenshot_path(
            file_path,
            userdata_override=str(cfg.get("steam_userdata_dir") or ""),
        )
        pid = self._resolve_pc_platform_id(platform_id)

        fields: dict[str, str] = {
            "kind": "screenshot",
            "visibility": visibility,
            "platform_id": str(pid),
        }
        if caption.strip():
            fields["body"] = caption.strip()
        if album_id:
            fields["album_id"] = album_id
        if taken_at:
            fields["taken_at"] = taken_at

        http = self._http()
        encoded_gamer = urllib.parse.quote(gamer_id, safe="")
        encoded_game = urllib.parse.quote(game_id, safe="")
        item = http.upload_file(
            f"/api/v1/gamers/{encoded_gamer}/gamelog/games/{encoded_game}/items",
            token=token,
            file_path=validated_file,
            file_field="file",
            fields=fields,
        )

        result: dict[str, Any] = {"item": item, "shared_post": None, "checkin_updated": False}
        if share_to_timeline and visibility in ("public", "friends") and isinstance(item, dict) and item.get("id"):
            # If the user already has an active check-in (<12h) for this game,
            # attach the screenshot inside that check-in instead of creating a duplicate post.
            recent = self._get_recent_checkin(game_id)
            if recent is not None:
                uploaded = http.upload_file(
                    "/api/v1/uploads/image",
                    token=token,
                    file_path=validated_file,
                    file_field="file",
                )
                url = str(uploaded.get("url") or "") if isinstance(uploaded, dict) else ""
                if url:
                    checkin_id = recent["id"]
                    meta = recent.get("metadata") if isinstance(recent.get("metadata"), dict) else {}
                    existing_comment = str(recent.get("comment") or meta.get("comment") or "").strip()
                    existing_spoiler = bool(recent.get("spoiler") or meta.get("spoiler") or False)
                    parts: list[str] = []
                    share_caption = (share_text or caption).strip()
                    if share_caption:
                        parts.append(f"<p>{html.escape(share_caption)}</p>")
                    parts.append(f'<p><img src="{html.escape(url)}" alt="" /></p>')
                    new_html = "".join(parts)
                    combined = f"{existing_comment}{new_html}" if existing_comment else new_html
                    http.request_json(
                        "PUT",
                        f"/api/v1/checkins/{urllib.parse.quote(str(checkin_id), safe='')}",
                        token=token,
                        json_body={
                            "comment": combined,
                            "spoiler": existing_spoiler,
                        },
                    )
                    result["checkin_updated"] = True
                    result["checkin_id"] = checkin_id
                    return result

            item_id = urllib.parse.quote(str(item["id"]), safe="")
            shared = http.request_json(
                "POST",
                f"/api/v1/gamers/{encoded_gamer}/gamelog/items/{item_id}/share",
                token=token,
                json_body={
                    "text": (share_text or caption).strip(),
                    "visibility": visibility,
                },
            )
            result["shared_post"] = shared
        return result

    def _get_recent_checkin(self, game_id: str, max_age_hours: int = 12) -> dict[str, Any] | None:
        token = self._require_token()
        try:
            rec = self._http().request_json(
                "GET",
                "/api/v1/checkins/last",
                token=token,
                query={"game_id": game_id},
            )
        except AlvaApiError as exc:
            if exc.status in (404, 400):
                return None
            raise
        if not isinstance(rec, dict) or not rec.get("id"):
            return None
        created_raw = str(rec.get("created_at") or "").strip()
        if created_raw:
            try:
                parsed = datetime.fromisoformat(created_raw.replace("Z", "+00:00"))
                if datetime.now(timezone.utc) - parsed > timedelta(hours=max_age_hours):
                    return None
            except ValueError:
                pass
        return rec

    def upload_screenshots_to_checkin(
        self,
        *,
        file_paths: list[str],
        caption: str = "",
        visibility: str = "public",
        game_id: str = "",
        game_title: str = "",
        is_spoiler: bool = False,
        group_into_checkin: bool = True,
    ) -> dict[str, Any]:
        """Upload one or more screenshots and group them into the active game check-in post."""
        if visibility not in VALID_VISIBILITIES:
            raise AlvaApiError(status=400, code="invalid_visibility", message="Invalid visibility")
        if not file_paths:
            raise AlvaApiError(status=400, code="empty_selection", message="Select at least one screenshot")

        token = self._require_token()
        cfg = self.settings.load()
        userdata_override = str(cfg.get("steam_userdata_dir") or "")
        validated_files = [
            validate_screenshot_path(p, userdata_override=userdata_override) for p in file_paths
        ]

        http = self._http()
        image_urls: list[str] = []
        for vf in validated_files:
            uploaded = http.upload_file(
                "/api/v1/uploads/image",
                token=token,
                file_path=vf,
                file_field="file",
            )
            url = uploaded.get("url") if isinstance(uploaded, dict) else ""
            if not url:
                raise AlvaApiError(status=502, code="upload_no_url", message="Image upload did not return a URL")
            image_urls.append(str(url))

        parts: list[str] = []
        if caption.strip():
            parts.append(f"<p>{html.escape(caption.strip())}</p>")
        for url in image_urls:
            parts.append(f'<p><img src="{html.escape(url)}" alt="" /></p>')
        new_html = "".join(parts)

        # Group screenshots inside the same check-in post when a game_id is known
        if group_into_checkin and game_id:
            recent = self._get_recent_checkin(game_id)
            if recent is not None:
                checkin_id = recent["id"]
                meta = recent.get("metadata") if isinstance(recent.get("metadata"), dict) else {}
                existing_comment = str(recent.get("comment") or meta.get("comment") or "").strip()
                existing_spoiler = bool(recent.get("spoiler") or meta.get("spoiler") or False)
                combined_comment = f"{existing_comment}{new_html}" if existing_comment else new_html
                updated = http.request_json(
                    "PUT",
                    f"/api/v1/checkins/{urllib.parse.quote(str(checkin_id), safe='')}",
                    token=token,
                    json_body={
                        "comment": combined_comment,
                        "spoiler": existing_spoiler or bool(is_spoiler),
                    },
                )
                return {
                    "mode": "checkin_updated",
                    "checkin_id": checkin_id,
                    "checkin": updated,
                    "image_urls": image_urls,
                    "image_url": image_urls[0],
                }

            pid = self._resolve_pc_platform_id()
            create_body: dict[str, Any] = {
                "game_id": game_id,
                "platform": "Steam Deck",
                "platform_id": pid,
                "status": "playing",
                "comment": new_html,
                "spoiler": bool(is_spoiler),
            }
            if game_title:
                create_body["game_title"] = game_title
            created = http.request_json("POST", "/api/v1/checkins", token=token, json_body=create_body)
            return {
                "mode": "checkin_created",
                "checkin": created,
                "image_urls": image_urls,
                "image_url": image_urls[0],
            }

        payload: dict[str, Any] = {
            "content": new_html,
            "visibility": visibility,
            "is_spoiler": bool(is_spoiler),
        }
        if game_id:
            payload["game_id"] = game_id
        post = http.request_json("POST", "/api/v1/timeline", token=token, json_body=payload)
        return {
            "mode": "timeline_post",
            "image_urls": image_urls,
            "image_url": image_urls[0],
            "post": post,
        }

    def upload_screenshot_to_timeline(
        self,
        *,
        file_path: str,
        caption: str = "",
        visibility: str = "public",
        game_id: str = "",
        game_title: str = "",
        is_spoiler: bool = False,
        group_into_checkin: bool = True,
    ) -> dict[str, Any]:
        return self.upload_screenshots_to_checkin(
            file_paths=[file_path],
            caption=caption,
            visibility=visibility,
            game_id=game_id,
            game_title=game_title,
            is_spoiler=is_spoiler,
            group_into_checkin=group_into_checkin,
        )

    # ── Social: Feed, Likes (/likes/status), Gamers, Notifications ──────

    def get_home_timeline(self, *, page: int = 1, page_size: int = 12, scope: str = "") -> dict[str, Any]:
        token = self._require_token()
        http = self._http()
        resp = http.request_json(
            "GET",
            "/api/v1/timeline",
            token=token,
            query={"page": page, "page_size": page_size, "scope": scope or None},
        )
        posts: list[Any] = []
        if isinstance(resp, dict):
            posts = resp.get("posts") or resp.get("items") or []
        elif isinstance(resp, list):
            posts = resp

        # Fetch authoritative like state/count in parallel via GET /api/v1/likes/status
        normalized_posts: list[dict[str, Any]] = []
        for raw_post in posts:
            if not isinstance(raw_post, dict):
                continue
            post = dict(raw_post)
            post.pop("like_count", None)
            normalized_posts.append(post)

        def _fetch_like(post_id: str) -> tuple[str, dict[str, Any] | None]:
            try:
                res = http.request_json(
                    "GET",
                    "/api/v1/likes/status",
                    token=token,
                    query={"target_type": "post", "target_id": post_id},
                )
                return post_id, res if isinstance(res, dict) else None
            except AlvaApiError:
                return post_id, None

        post_ids = [
            str(p.get("post_id") or p.get("id") or "")
            for p in normalized_posts
            if str(p.get("post_id") or p.get("id") or "")
        ]
        like_map: dict[str, dict[str, Any]] = {}
        if post_ids:
            with ThreadPoolExecutor(max_workers=min(6, len(post_ids))) as pool:
                for pid, status_data in pool.map(_fetch_like, post_ids):
                    if status_data is not None:
                        like_map[pid] = status_data

        enriched: list[dict[str, Any]] = []
        for post in normalized_posts:
            pid = str(post.get("post_id") or post.get("id") or "")
            like_status = like_map.get(pid)
            if like_status is not None:
                post["liked"] = bool(like_status.get("liked", False))
                if "count" in like_status and like_status["count"] is not None:
                    post["likes_count"] = int(like_status["count"])
            enriched.append(post)

        return {
            "items": enriched,
            "page": page,
            "page_size": page_size,
            "has_more": bool(resp.get("has_more")) if isinstance(resp, dict) else len(enriched) >= page_size,
        }

    def toggle_like(self, target_type: str, target_id: str) -> Any:
        token = self._require_token()
        return self._http().request_json(
            "POST",
            "/api/v1/likes",
            token=token,
            json_body={"target_type": target_type, "target_id": target_id},
        )

    def create_comment(self, target_type: str, target_id: str, body: str) -> Any:
        clean_body = body.strip()
        if not clean_body:
            raise AlvaApiError(status=400, code="empty_body", message="Comment text is required")
        token = self._require_token()
        return self._http().request_json(
            "POST",
            "/api/v1/comments",
            token=token,
            json_body={
                "target_type": target_type,
                "target_id": target_id,
                "body": clean_body,
            },
        )

    def repost_post(self, post_id: str) -> Any:
        clean_id = post_id.strip()
        if not clean_id:
            raise AlvaApiError(status=400, code="invalid_post_id", message="Post ID is required")
        token = self._require_token()
        return self._http().request_json(
            "POST",
            f"/api/v1/posts/{urllib.parse.quote(clean_id, safe='')}/repost",
            token=token,
            json_body={"type": "repost"},
        )

    def check_for_update(
        self,
        *,
        force: bool = False,
        current_version: str = ALVADECK_VERSION,
        release_api_url: str = "https://api.github.com/repos/TellurianCorp/alvadeck/releases/latest",
    ) -> dict[str, Any]:
        """Check GitHub Releases for a newer AlvaDeck version (cached for 6 hours)."""
        now = time.monotonic()
        if not force and self._update_cache is not None and (now - self._update_cache[0]) < 6 * 3600:
            return dict(self._update_cache[1])

        import urllib.request
        from .http_client import USER_AGENT, build_ssl_context

        req = urllib.request.Request(
            release_api_url,
            headers={
                "Accept": "application/vnd.github+json",
                "User-Agent": USER_AGENT,
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=10.0, context=build_ssl_context()) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
        except Exception as exc:
            raise AlvaApiError(status=0, code="update_check_failed", message=f"Update check failed: {exc}") from exc

        tag = str(data.get("tag_name") or "").strip()
        latest = tag.lstrip("vV")
        release_url = str(data.get("html_url") or "https://github.com/TellurianCorp/alvadeck/releases/latest")
        download_url = "https://github.com/TellurianCorp/alvadeck/releases/latest/download/AlvaDeck.zip"
        for asset in data.get("assets") or []:
            if isinstance(asset, dict) and str(asset.get("name") or "").endswith(".zip"):
                dl = str(asset.get("browser_download_url") or "").strip()
                if dl.startswith("https://"):
                    download_url = dl
                    break

        def _parse_ver(v: str) -> tuple[int, ...]:
            parts: list[int] = []
            for p in v.lstrip("vV").split("."):
                digits = "".join(ch for ch in p if ch.isdigit())
                parts.append(int(digits) if digits else 0)
            return tuple(parts)

        update_available = bool(latest) and _parse_ver(latest) > _parse_ver(current_version)
        info = {
            "current_version": current_version,
            "latest_version": latest or current_version,
            "update_available": update_available,
            "release_url": release_url,
            "download_url": download_url,
        }
        self._update_cache = (now, info)
        return dict(info)

    def list_gamers(self, *, online_only: bool = False, page: int = 1, page_size: int = 30) -> Any:
        token = self._require_token()
        path = "/api/v1/friends/online" if online_only else "/api/v1/friends"
        return self._http().request_json(
            "GET",
            path,
            token=token,
            query={"page": page, "page_size": page_size},
        )

    def list_notifications(self, *, page: int = 1, page_size: int = 20) -> Any:
        token = self._require_token()
        return self._http().request_json(
            "GET",
            "/api/v1/notifications",
            token=token,
            query={"page": page, "page_size": page_size},
        )

    def get_unread_notifications_count(self) -> int:
        token = self._require_token()
        resp = self._http().request_json("GET", "/api/v1/notifications/unread-count", token=token)
        if isinstance(resp, dict) and resp.get("count") is not None:
            return int(resp["count"])
        return 0

    def mark_notification_read(self, notification_id: str) -> dict[str, Any]:
        token = self._require_token()
        self._http().request_json(
            "POST",
            f"/api/v1/notifications/{urllib.parse.quote(notification_id, safe='')}/read",
            token=token,
        )
        return {"ok": True}

    def mark_all_notifications_read(self) -> dict[str, Any]:
        token = self._require_token()
        self._http().request_json("POST", "/api/v1/notifications/read-all", token=token)
        return {"ok": True}

    # ── Console Collection (Steam Deck Auto-Registration) ───────────────

    def list_consoles(self, *, limit: int = 100) -> list[dict[str, Any]]:
        token = self._require_token()
        gamer_id = self._require_gamer_id()
        resp = self._http().request_json(
            "GET",
            f"/api/v1/gamers/{urllib.parse.quote(gamer_id, safe='')}/collection/consoles",
            token=token,
            query={"limit": max(1, min(200, int(limit)))},
        )
        if isinstance(resp, dict) and isinstance(resp.get("entries"), list):
            return [e for e in resp["entries"] if isinstance(e, dict)]
        if isinstance(resp, list):
            return [e for e in resp if isinstance(e, dict)]
        return []

    def _find_hardware_catalog_id(self, name: str, manufacturer: str) -> str | None:
        """Best-effort lookup in Alvanista Hardware Wiki to link hardware_id when available."""
        try:
            resp = self._http().request_json(
                "GET",
                "/api/v1/hardware",
                query={"q": name, "limit": 10},
            )
        except AlvaApiError:
            return None
        items = resp.get("items") if isinstance(resp, dict) else None
        if not isinstance(items, list):
            return None
        target_name = name.strip().lower()
        target_mfg = manufacturer.strip().lower()
        fallback_id: str | None = None
        for item in items:
            if not isinstance(item, dict):
                continue
            item_id = str(item.get("id") or "").strip()
            if not item_id:
                continue
            item_name = str(item.get("name") or "").strip().lower()
            item_mfg = str(item.get("manufacturer") or "").strip().lower()
            if item_name == target_name and (not target_mfg or item_mfg == target_mfg):
                return item_id
            if "steam deck" in item_name and (not target_mfg or item_mfg == target_mfg):
                fallback_id = fallback_id or item_id
        return fallback_id

    def register_deck_console(
        self,
        *,
        serial_number: str = "",
        bios_version: str = "",
        os_name: str = "",
        hostname: str = "",
        force: bool = False,
        dmi_dir: Path | str | None = None,
    ) -> dict[str, Any]:
        """Idempotently register this Steam Deck (and its private serial) in the user's Consoles collection."""
        cfg = self.settings.load()
        if not force and not bool(cfg.get("auto_register_console", True)):
            return {"status": "disabled", "has_serial": False}

        token = self._require_token()
        gamer_id = self._require_gamer_id()
        detect_kwargs: dict[str, Any] = {
            "serial_hint": serial_number,
            "bios_version": bios_version,
            "os_name": os_name,
            "hostname": hostname,
        }
        if dmi_dir is not None:
            detect_kwargs["dmi_dir"] = dmi_dir
        hw = detect_deck_hardware(**detect_kwargs)

        cache_key = f"{gamer_id}:{hw.serial_number.lower() or hw.model_number.lower() or hw.name.lower()}"
        if not force and cache_key in self._console_sync_cache:
            return dict(self._console_sync_cache[cache_key])

        existing = self.list_consoles(limit=200)
        norm_serial = hw.serial_number.strip().lower()
        encoded_gamer = urllib.parse.quote(gamer_id, safe="")

        def _is_matching_deck_entry(entry: dict[str, Any]) -> bool:
            ename = str(entry.get("name") or "").strip().lower()
            emfg = str(entry.get("manufacturer") or "").strip().lower()
            emodel = str(entry.get("model_number") or "").strip().lower()
            if hw.is_steam_deck:
                if "steam deck" in ename or "steamdeck" in ename:
                    return True
                if emfg == "valve" and emodel in ("jupiter", "galileo"):
                    return True
                return False
            return ename == hw.name.strip().lower() and (not emfg or emfg == hw.manufacturer.strip().lower())

        # 1. Exact serial match -> already registered, never duplicate.
        if norm_serial:
            for entry in existing:
                existing_serial = clean_serial(str(entry.get("serial_number") or ""))
                if existing_serial and existing_serial.lower() == norm_serial:
                    result = {
                        "status": "already_registered",
                        "entry_id": str(entry.get("id") or ""),
                        "name": str(entry.get("name") or hw.name),
                        "model_number": str(entry.get("model_number") or hw.model_number),
                        "has_serial": True,
                        "serial_masked": mask_serial(existing_serial),
                    }
                    self._console_sync_cache[cache_key] = dict(result)
                    return result

        # 2. Existing Steam Deck entry without serial -> backfill private serial_number instead of duplicating.
        if norm_serial:
            for entry in existing:
                if not _is_matching_deck_entry(entry):
                    continue
                existing_serial = clean_serial(str(entry.get("serial_number") or ""))
                if not existing_serial:
                    entry_id = str(entry.get("id") or "").strip()
                    if entry_id:
                        update_payload: dict[str, Any] = {"serial_number": hw.serial_number}
                        if not entry.get("manufacturer") and hw.manufacturer:
                            update_payload["manufacturer"] = hw.manufacturer
                        if not entry.get("model_number") and hw.model_number:
                            update_payload["model_number"] = hw.model_number
                        if not entry.get("year") and hw.year:
                            update_payload["year"] = hw.year
                        updated = self._http().request_json(
                            "PUT",
                            f"/api/v1/gamers/{encoded_gamer}/collection/consoles/{urllib.parse.quote(entry_id, safe='')}",
                            token=token,
                            json_body=update_payload,
                        )
                        result = {
                            "status": "updated_serial",
                            "entry_id": str(
                                (updated.get("id") if isinstance(updated, dict) else None) or entry_id
                            ),
                            "name": str(
                                (updated.get("name") if isinstance(updated, dict) else None)
                                or entry.get("name")
                                or hw.name
                            ),
                            "model_number": str(
                                (updated.get("model_number") if isinstance(updated, dict) else None)
                                or hw.model_number
                            ),
                            "has_serial": True,
                            "serial_masked": mask_serial(hw.serial_number),
                        }
                        self._console_sync_cache[cache_key] = dict(result)
                        return result

        # 3. No serial available, but a Steam Deck entry already exists -> avoid serial-less duplicates.
        if not norm_serial:
            for entry in existing:
                if _is_matching_deck_entry(entry):
                    existing_serial = clean_serial(str(entry.get("serial_number") or ""))
                    result = {
                        "status": "already_registered",
                        "entry_id": str(entry.get("id") or ""),
                        "name": str(entry.get("name") or hw.name),
                        "model_number": str(entry.get("model_number") or hw.model_number),
                        "has_serial": bool(existing_serial),
                        "serial_masked": mask_serial(existing_serial),
                    }
                    self._console_sync_cache[cache_key] = dict(result)
                    return result

        # 4. Create new console entry in the user's Consoles collection.
        payload: dict[str, Any] = {
            "name": hw.name,
            "manufacturer": hw.manufacturer,
            "ownership": "owned",
            "metadata": hw.to_metadata(),
        }
        if hw.model_number:
            payload["model_number"] = hw.model_number
        if hw.year is not None:
            payload["year"] = hw.year
        if hw.serial_number:
            payload["serial_number"] = hw.serial_number
        hardware_id = self._find_hardware_catalog_id(hw.name, hw.manufacturer)
        if hardware_id:
            payload["hardware_id"] = hardware_id

        created = self._http().request_json(
            "POST",
            f"/api/v1/gamers/{encoded_gamer}/collection/consoles",
            token=token,
            json_body=payload,
        )
        result = {
            "status": "created",
            "entry_id": str(created.get("id") or "") if isinstance(created, dict) else "",
            "name": str(created.get("name") or hw.name) if isinstance(created, dict) else hw.name,
            "model_number": hw.model_number,
            "has_serial": bool(hw.serial_number),
            "serial_masked": mask_serial(hw.serial_number),
        }
        self._console_sync_cache[cache_key] = dict(result)
        return result
