"""Decky Loader backend entry point for AlvaDeck."""

from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path
from typing import Any, Callable, TypeVar

try:
    import decky  # type: ignore[import-not-found]
except ImportError:  # Local test / non-Decky environment
    decky = None

PLUGIN_DIR = Path(__file__).resolve().parent
PY_MODULES_DIR = PLUGIN_DIR / "py_modules"
if str(PY_MODULES_DIR) not in sys.path:
    sys.path.insert(0, str(PY_MODULES_DIR))

from alvadeck.audio import AudioRecorder  # noqa: E402
from alvadeck.client import AlvanistaClient  # noqa: E402
from alvadeck.config import SaveDeviceStore, SettingsStore, TokenStore  # noqa: E402
from alvadeck.http_client import AlvaApiError  # noqa: E402
from alvadeck.session_monitor import GameSessionMonitor  # noqa: E402
from alvadeck.steam import (  # noqa: E402
    discover_installed_games,
    read_thumbnail_data_uri,
    scan_local_screenshots,
    scan_local_videos,
)

T = TypeVar("T")


def _default_settings_dir() -> Path:
    if decky is not None and getattr(decky, "DECKY_PLUGIN_SETTINGS_DIR", None):
        return Path(decky.DECKY_PLUGIN_SETTINGS_DIR)
    env_dir = os.environ.get("DECKY_PLUGIN_SETTINGS_DIR")
    if env_dir:
        return Path(env_dir)
    return Path.home() / ".config" / "alvadeck"


def _log(level: str, message: str) -> None:
    if decky is not None and getattr(decky, "logger", None) is not None:
        fn = getattr(decky.logger, level, decky.logger.info)
        fn(f"[AlvaDeck] {message}")


class Plugin:
    """Decky Loader plugin class exposing async RPC methods to the React UI."""

    def __init__(self, settings_dir: str | Path | None = None) -> None:
        resolved_dir = Path(settings_dir) if settings_dir is not None else _default_settings_dir()
        self.settings_store = SettingsStore(resolved_dir)
        self.token_store = TokenStore(resolved_dir)
        self.save_device_store = SaveDeviceStore(resolved_dir)
        self.audio_recorder = AudioRecorder(resolved_dir)
        self.client = AlvanistaClient(self.settings_store, self.token_store, self.save_device_store)
        self.session_monitor = GameSessionMonitor(self.client, log=_log)
        self._monitor_task: asyncio.Task[None] | None = None

    async def _session_monitor_loop(self) -> None:
        while True:
            try:
                await asyncio.to_thread(self.session_monitor.tick)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                _log("warning", f"Session monitor tick error: {exc}")
            await asyncio.sleep(15)

    async def _main(self) -> None:
        self._monitor_task = asyncio.create_task(self._session_monitor_loop())
        _log("info", "AlvaDeck backend initialized (background session monitor running)")

    async def _unload(self) -> None:
        if self._monitor_task is not None:
            self._monitor_task.cancel()
            try:
                await self._monitor_task
            except asyncio.CancelledError:
                pass
            self._monitor_task = None
        self.audio_recorder.discard()
        _log("info", "AlvaDeck backend unloading")

    async def _run(self, fn: Callable[..., T], *args: Any, **kwargs: Any) -> dict[str, Any]:
        try:
            data = await asyncio.to_thread(fn, *args, **kwargs)
            return {"ok": True, "data": data}
        except AlvaApiError as exc:
            _log("warning", f"API error ({exc.status}/{exc.code}): {exc.message}")
            return {"ok": False, "status": exc.status, "code": exc.code, "error": exc.message}
        except ValueError as exc:
            _log("warning", f"Validation error: {exc}")
            return {"ok": False, "status": 400, "code": "validation_error", "error": str(exc)}
        except Exception as exc:  # pragma: no cover - defensive boundary for Decky RPC
            _log("error", f"Unexpected error: {exc}")
            return {"ok": False, "status": 500, "code": "internal_error", "error": str(exc)}

    # ── Settings & Auth ─────────────────────────────────────────────────

    async def get_settings(self) -> dict[str, Any]:
        return await self._run(self.settings_store.load)

    async def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        return await self._run(self.settings_store.update, patch)

    async def set_appid_mapping(self, steam_appid: str, game_id: str) -> dict[str, Any]:
        res = await self._run(self.settings_store.set_appid_mapping, steam_appid, game_id)
        if res.get("ok"):
            self.session_monitor.invalidate_mapping(steam_appid)
            await self._run(self.session_monitor.tick)
        return res

    async def report_running_game(self, steam_appid: str = "", display_name: str = "") -> dict[str, Any]:
        return await self._run(
            self.session_monitor.report_from_frontend,
            steam_appid,
            display_name,
        )

    async def get_running_session_status(self) -> dict[str, Any]:
        return await self._run(self.session_monitor.status)

    async def record_achievement_unlocked(self, steam_appid: str = "") -> dict[str, Any]:
        return await self._run(self.session_monitor.record_achievement_unlocked, steam_appid)

    async def handle_new_screenshot(self, steam_appid: str = "") -> dict[str, Any]:
        return await self._run(self.session_monitor.handle_new_screenshot, steam_appid)

    async def drain_toast_events(self) -> dict[str, Any]:
        return await self._run(self.session_monitor.drain_toasts)

    async def check_for_update(self, force: bool = False) -> dict[str, Any]:
        return await self._run(self.client.check_for_update, force=force)

    async def get_session_state(self) -> dict[str, Any]:
        def _load() -> dict[str, Any]:
            authed = self.client.is_authenticated()
            if not authed:
                return {"authenticated": False, "me": None, "settings": self.settings_store.load()}
            try:
                me = self.client.get_me()
                return {"authenticated": True, "me": me, "settings": self.settings_store.load()}
            except AlvaApiError as exc:
                if exc.status == 401:
                    self.token_store.clear()
                    self.client.invalidate_caches()
                    return {
                        "authenticated": False,
                        "me": None,
                        "expired": True,
                        "settings": self.settings_store.load(),
                    }
                raise

        return await self._run(_load)

    async def device_auth_start(self, device_name: str = "Steam Deck") -> dict[str, Any]:
        return await self._run(self.client.device_auth_start, device_name)

    async def device_auth_poll(self, device_code: str) -> dict[str, Any]:
        return await self._run(self.client.device_auth_poll, device_code)

    async def exchange_handoff_code(self, code: str) -> dict[str, Any]:
        return await self._run(self.client.exchange_handoff_code, code)

    async def login_with_password(self, identifier: str, password: str) -> dict[str, Any]:
        return await self._run(self.client.login_with_password, identifier, password)

    async def save_session_token(self, token: str) -> dict[str, Any]:
        return await self._run(self.client.save_session_token, token)

    async def logout(self) -> dict[str, Any]:
        return await self._run(self.client.logout)

    async def register_deck_console(
        self,
        serial_number: str = "",
        bios_version: str = "",
        os_name: str = "",
        hostname: str = "",
        force: bool = False,
    ) -> dict[str, Any]:
        return await self._run(
            self.client.register_deck_console,
            serial_number=serial_number,
            bios_version=bios_version,
            os_name=os_name,
            hostname=hostname,
            force=bool(force),
        )

    # ── Game Resolution & SteamOS Local Data ────────────────────────────

    async def resolve_steam_game(self, steam_appid: str, game_name: str = "") -> dict[str, Any]:
        return await self._run(self.client.resolve_steam_game, steam_appid, game_name)

    async def search_games(self, query: str, limit: int = 10) -> dict[str, Any]:
        return await self._run(self.client.search_games, query, limit)

    async def list_installed_steam_games(self) -> dict[str, Any]:
        def _scan() -> list[dict[str, Any]]:
            games = discover_installed_games()
            ordered = sorted(games.values(), key=lambda g: g.last_played, reverse=True)
            return [g.to_dict() for g in ordered]

        return await self._run(_scan)

    async def list_local_screenshots(self, steam_appid: str = "", limit: int = 24) -> dict[str, Any]:
        def _scan() -> list[dict[str, Any]]:
            cfg = self.settings_store.load()
            shots = scan_local_screenshots(
                userdata_override=str(cfg.get("steam_userdata_dir") or ""),
                steam_appid=steam_appid or None,
                limit=limit,
            )
            return self.client.enrich_screenshots([s.to_dict() for s in shots])

        return await self._run(_scan)

    async def get_screenshot_thumbnail(self, thumbnail_path: str) -> dict[str, Any]:
        def _read() -> str | None:
            cfg = self.settings_store.load()
            return read_thumbnail_data_uri(
                thumbnail_path,
                userdata_override=str(cfg.get("steam_userdata_dir") or ""),
            )

        return await self._run(_read)

    # ── Presence, History Sync, Check-ins & Reviews ─────────────────────

    async def get_my_status(self) -> dict[str, Any]:
        return await self._run(self.client.get_my_status)

    async def set_playing_status(
        self,
        game_id: str = "",
        game_title: str = "",
        custom_message: str = "",
        expires_in_hours: int = 4,
    ) -> dict[str, Any]:
        return await self._run(
            self.client.set_playing_status,
            game_id=game_id,
            game_title=game_title,
            custom_message=custom_message,
            expires_in_hours=expires_in_hours,
        )

    async def clear_my_status(self) -> dict[str, Any]:
        return await self._run(self.client.clear_my_status)

    async def upsert_history(
        self,
        game_id: str,
        status: str,
        game_title: str = "",
        playtime_minutes: int | None = None,
        playtime_mode: str | None = None,
        progress: int | None = None,
        source: str = "manual",
    ) -> dict[str, Any]:
        return await self._run(
            self.client.upsert_history,
            game_id=game_id,
            status=status,
            game_title=game_title,
            playtime_minutes=playtime_minutes,
            playtime_mode=playtime_mode,
            progress=progress,
            source=source,
        )

    async def get_history(self, status: str = "", limit: int = 20, offset: int = 0) -> dict[str, Any]:
        return await self._run(self.client.get_history, status=status, limit=limit, offset=offset)

    async def get_history_stats(self) -> dict[str, Any]:
        return await self._run(self.client.get_history_stats)

    async def trigger_steam_sync(self) -> dict[str, Any]:
        return await self._run(self.client.trigger_steam_sync)

    # ── Hybrid Cloud Save & RetroArch WebDAV Pairing ────────────────────

    async def get_cloud_save_overview(self) -> dict[str, Any]:
        return await self._run(self.client.get_cloud_save_overview)

    async def register_deck_save_device(self, label: str = "Steam Deck") -> dict[str, Any]:
        return await self._run(self.client.register_deck_save_device, label)

    async def revoke_save_device(self, device_id: str) -> dict[str, Any]:
        return await self._run(self.client.revoke_save_device, device_id)

    async def pair_retroarch_new(
        self,
        config_path: str,
        label: str = "Steam Deck (RetroArch)",
    ) -> dict[str, Any]:
        return await self._run(
            self.client.pair_retroarch_new,
            config_path=config_path,
            label=label,
        )

    async def pair_retroarch_with_code(
        self,
        config_path: str,
        pair_code: str,
    ) -> dict[str, Any]:
        return await self._run(
            self.client.pair_retroarch_with_code,
            config_path=config_path,
            pair_code=pair_code,
        )

    async def create_checkin(
        self,
        game_id: str,
        status: str,
        comment: str = "",
        playtime_min: int = 0,
        spoiler: bool = False,
        game_title: str = "",
    ) -> dict[str, Any]:
        return await self._run(
            self.client.create_checkin,
            game_id=game_id,
            status=status,
            comment=comment,
            playtime_min=playtime_min,
            spoiler=spoiler,
            game_title=game_title,
        )

    async def auto_checkin_game(
        self,
        game_id: str,
        game_title: str = "",
        game_cover_url: str = "",
        playtime_min: int = 0,
    ) -> dict[str, Any]:
        return await self._run(
            self.client.auto_checkin_game,
            game_id=game_id,
            game_title=game_title,
            game_cover_url=game_cover_url,
            playtime_min=playtime_min,
        )

    async def create_review(
        self,
        game_id: str,
        title: str,
        body: str,
        locale: str = "pt",
        scores: dict[str, float] | None = None,
    ) -> dict[str, Any]:
        return await self._run(
            self.client.create_review,
            game_id=game_id,
            title=title,
            body=body,
            locale=locale,
            scores=scores,
        )

    async def create_tip(
        self,
        game_id: str,
        body: str,
        visibility: str = "public",
    ) -> dict[str, Any]:
        return await self._run(
            self.client.create_tip,
            game_id=game_id,
            body=body,
            visibility=visibility,
        )

    async def get_game_companion(self, game_id: str) -> dict[str, Any]:
        return await self._run(self.client.get_game_companion, game_id)

    # ── Gamelog (Screenshots, Notes, Audio, Videos, Albums) & Check-in Grouping ──

    async def list_gamelog_albums(self, game_id: str) -> dict[str, Any]:
        return await self._run(self.client.list_gamelog_albums, game_id)

    async def create_gamelog_album(
        self,
        game_id: str,
        title: str,
        description: str = "",
        visibility: str = "private",
    ) -> dict[str, Any]:
        return await self._run(
            self.client.create_gamelog_album,
            game_id=game_id,
            title=title,
            description=description,
            visibility=visibility,
        )

    async def create_gamelog_note(
        self,
        game_id: str,
        body: str,
        title: str = "",
        visibility: str = "private",
    ) -> dict[str, Any]:
        return await self._run(
            self.client.create_gamelog_note,
            game_id=game_id,
            body=body,
            title=title,
            visibility=visibility,
        )

    async def audio_status(self) -> dict[str, Any]:
        return await self._run(self.audio_recorder.status)

    async def audio_start(self) -> dict[str, Any]:
        return await self._run(self.audio_recorder.start)

    async def audio_stop(self) -> dict[str, Any]:
        return await self._run(self.audio_recorder.stop)

    async def audio_discard(self) -> dict[str, Any]:
        return await self._run(self.audio_recorder.discard)

    async def upload_gamelog_audio(
        self,
        game_id: str,
        title: str = "",
        body: str = "",
        visibility: str = "private",
    ) -> dict[str, Any]:
        def _upload() -> Any:
            audio_path = self.audio_recorder.consume_ready_path()
            item = self.client.upload_gamelog_audio(
                game_id=game_id,
                file_path=audio_path,
                title=title,
                body=body,
                visibility=visibility,
            )
            self.audio_recorder.discard()
            return item

        return await self._run(_upload)

    async def list_local_videos(self, limit: int = 20) -> dict[str, Any]:
        return await self._run(lambda: [v.to_dict() for v in scan_local_videos(limit=limit)])

    async def upload_gamelog_video(
        self,
        game_id: str,
        file_path: str,
        caption: str = "",
        visibility: str = "private",
        album_id: str = "",
        taken_at: str = "",
        share_to_timeline: bool = False,
    ) -> dict[str, Any]:
        return await self._run(
            self.client.upload_gamelog_video,
            game_id=game_id,
            file_path=file_path,
            caption=caption,
            visibility=visibility,
            album_id=album_id,
            taken_at=taken_at,
            share_to_timeline=share_to_timeline,
        )

    async def upload_screenshot_to_gamelog(
        self,
        game_id: str,
        file_path: str,
        caption: str = "",
        visibility: str = "public",
        taken_at: str = "",
        share_to_timeline: bool = False,
        share_text: str = "",
        album_id: str = "",
    ) -> dict[str, Any]:
        return await self._run(
            self.client.upload_screenshot_to_gamelog,
            game_id=game_id,
            file_path=file_path,
            caption=caption,
            visibility=visibility,
            album_id=album_id,
            taken_at=taken_at,
            share_to_timeline=share_to_timeline,
            share_text=share_text,
        )

    async def upload_screenshots_to_checkin(
        self,
        file_paths: list[str],
        caption: str = "",
        visibility: str = "public",
        game_id: str = "",
        game_title: str = "",
        is_spoiler: bool = False,
        group_into_checkin: bool = True,
    ) -> dict[str, Any]:
        return await self._run(
            self.client.upload_screenshots_to_checkin,
            file_paths=file_paths,
            caption=caption,
            visibility=visibility,
            game_id=game_id,
            game_title=game_title,
            is_spoiler=is_spoiler,
            group_into_checkin=group_into_checkin,
        )

    async def upload_screenshot_to_timeline(
        self,
        file_path: str,
        caption: str = "",
        visibility: str = "public",
        game_id: str = "",
        game_title: str = "",
        is_spoiler: bool = False,
        group_into_checkin: bool = True,
    ) -> dict[str, Any]:
        return await self._run(
            self.client.upload_screenshot_to_timeline,
            file_path=file_path,
            caption=caption,
            visibility=visibility,
            game_id=game_id,
            game_title=game_title,
            is_spoiler=is_spoiler,
            group_into_checkin=group_into_checkin,
        )

    # ── Social (Feed, Likes, Gamers, Notifications) ─────────────────────

    async def get_home_timeline(self, page: int = 1, page_size: int = 12, scope: str = "") -> dict[str, Any]:
        return await self._run(self.client.get_home_timeline, page=page, page_size=page_size, scope=scope)

    async def toggle_like(self, target_type: str, target_id: str) -> dict[str, Any]:
        return await self._run(self.client.toggle_like, target_type, target_id)

    async def create_comment(self, target_type: str, target_id: str, body: str) -> dict[str, Any]:
        return await self._run(self.client.create_comment, target_type, target_id, body)

    async def repost_post(self, post_id: str) -> dict[str, Any]:
        return await self._run(self.client.repost_post, post_id)

    async def list_gamers(self, online_only: bool = False, page: int = 1, page_size: int = 30) -> dict[str, Any]:
        return await self._run(self.client.list_gamers, online_only=online_only, page=page, page_size=page_size)

    async def list_notifications(self, page: int = 1, page_size: int = 20) -> dict[str, Any]:
        return await self._run(self.client.list_notifications, page=page, page_size=page_size)

    async def get_unread_notifications_count(self) -> dict[str, Any]:
        return await self._run(self.client.get_unread_notifications_count)

    async def mark_notification_read(self, notification_id: str) -> dict[str, Any]:
        return await self._run(self.client.mark_notification_read, notification_id)

    async def mark_all_notifications_read(self) -> dict[str, Any]:
        return await self._run(self.client.mark_all_notifications_read)
