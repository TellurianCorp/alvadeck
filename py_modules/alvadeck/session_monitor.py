"""Background Steam Deck game session monitor for live presence, history,
auto check-in, end-of-session playtime/achievements sync, and auto-upload
for Steam screenshots (STEAM + R1).

Runs inside Decky Loader's Python daemon (plugin_loader.service), so timers are
never throttled by Steam CEF while a fullscreen game is active.
"""

from __future__ import annotations

import threading
import time
from typing import Any, Callable

from .client import AlvanistaClient
from .http_client import AlvaApiError
from .steam import detect_running_steam_appid, discover_installed_games, scan_local_screenshots

LogFn = Callable[[str, str], None]


def _noop_log(_level: str, _msg: str) -> None:
    return


class GameSessionMonitor:
    """Tracks the active Steam Deck play session and drives background syncs."""

    def __init__(
        self,
        client: AlvanistaClient,
        *,
        log: LogFn = _noop_log,
        proc_detector: Callable[[], str | None] = detect_running_steam_appid,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.client = client
        self._log = log
        self._proc_detector = proc_detector
        self._clock = clock
        self._lock = threading.Lock()

        # Latest report from SteamUI / SteamClient frontend
        self._js_reported: bool = False
        self._js_appid: str = ""
        self._js_name: str = ""

        # Active tracked session
        self._active_appid: str = ""
        self._active_name: str = ""
        self._started_at: float = 0.0
        self._resolved_game: dict[str, Any] | None = None
        self._presence_sent: bool = False
        self._history_sent: bool = False
        self._checkin_done: bool = False
        self._active_checkin_id: str | int | None = None
        self._checkin_created_this_session: bool = False
        self._checkin_base_playtime_min: int = 0
        self._checkin_last_playtime_min: int = 0
        self._last_playtime_update_at: float = 0.0
        self._achievements_unlocked: int = 0
        self._last_resolve_attempt_at: float = 0.0
        self._last_checkin_attempt_at: float = 0.0
        self._missing_ticks: int = 0
        self._local_name_cache: dict[str, str] = {}
        self._auto_uploaded_paths: set[str] = set()
        self._pending_toasts: list[dict[str, str]] = []

    def _enqueue_toast(self, kind: str, title: str, body: str) -> None:
        cfg = self.client.settings.load()
        if not cfg.get("show_toasts", True):
            return
        self._pending_toasts.append({"kind": kind, "title": title, "body": body})
        if len(self._pending_toasts) > 10:
            self._pending_toasts = self._pending_toasts[-10:]

    def drain_toasts(self) -> list[dict[str, str]]:
        with self._lock:
            items = list(self._pending_toasts)
            self._pending_toasts.clear()
            return items

    def _lookup_local_name(self, appid: str) -> str:
        if appid in self._local_name_cache:
            return self._local_name_cache[appid]
        try:
            installed = discover_installed_games()
            for aid, game in installed.items():
                if game.name:
                    self._local_name_cache[aid] = game.name
        except Exception:
            pass
        return self._local_name_cache.get(appid, f"Steam App {appid}")

    def status(self) -> dict[str, Any]:
        with self._lock:
            return self._status_unlocked(self._clock())

    def invalidate_mapping(self, steam_appid: str) -> None:
        appid = str(steam_appid).strip()
        with self._lock:
            if appid and appid == self._active_appid:
                self._resolved_game = None
                self._history_sent = False
                self._checkin_done = False
                self._active_checkin_id = None
                self._checkin_created_this_session = False
                self._checkin_base_playtime_min = 0
                self._checkin_last_playtime_min = 0
                self._last_playtime_update_at = 0.0
                self._last_resolve_attempt_at = 0.0
                self._last_checkin_attempt_at = 0.0
                self._log("info", f"Cleared cached resolution for active appid={appid}")

    def record_achievement_unlocked(self, steam_appid: str = "") -> dict[str, Any]:
        appid = str(steam_appid or "").strip()
        with self._lock:
            if not appid or not self._active_appid or appid == self._active_appid:
                self._achievements_unlocked += 1
                self._log(
                    "info",
                    f"Recorded Steam achievement unlock (session count={self._achievements_unlocked}, appid={appid or self._active_appid})",
                )
            return {"count": self._achievements_unlocked}

    def handle_new_screenshot(self, steam_appid: str = "") -> dict[str, Any]:
        """Auto-upload the newest local screenshot when auto_upload_screenshots is enabled."""
        if not self.client.is_authenticated():
            return {"uploaded": False, "reason": "not_authenticated"}
        cfg = self.client.settings.load()
        if not cfg.get("auto_upload_screenshots", False):
            return {"uploaded": False, "reason": "disabled"}

        appid = str(steam_appid or "").strip()
        with self._lock:
            if not appid or appid == "0":
                appid = self._active_appid
            session_game = dict(self._resolved_game) if self._resolved_game else None
            active_name = self._active_name

        if not appid:
            return {"uploaded": False, "reason": "missing_appid"}

        userdata_override = str(cfg.get("steam_userdata_dir") or "")
        newest = None
        # Steam may still be flushing the image to disk right after RegisterForScreenshotNotification
        for attempt in range(4):
            shots = scan_local_screenshots(
                steam_appid=appid,
                limit=3,
                userdata_override=userdata_override,
            )
            with self._lock:
                for shot in shots:
                    if shot.file_path not in self._auto_uploaded_paths:
                        newest = shot
                        break
            if newest is not None:
                break
            if attempt < 3:
                time.sleep(0.5)

        if newest is None:
            return {"uploaded": False, "reason": "no_new_screenshot"}

        with self._lock:
            self._auto_uploaded_paths.add(newest.file_path)

        game_id = str((session_game or {}).get("game_id") or "")
        game_title = str((session_game or {}).get("title") or newest.game_name or active_name)
        if not game_id:
            try:
                resolved = self.client.resolve_steam_game(appid, game_title)
            except Exception:
                resolved = None
            if resolved and resolved.get("game_id"):
                game_id = str(resolved["game_id"])
                game_title = str(resolved.get("title") or game_title)

        target = str(cfg.get("default_screenshot_target") or "gamelog")
        visibility = str(cfg.get("default_visibility") or "public")
        share_by_default = bool(cfg.get("share_gamelog_by_default", True))

        try:
            if target == "gamelog" and game_id:
                res = self.client.upload_screenshot_to_gamelog(
                    game_id=game_id,
                    file_path=newest.file_path,
                    caption="",
                    visibility=visibility,
                    taken_at=newest.taken_at,
                    share_to_timeline=share_by_default and visibility != "private",
                )
                grouped = bool(res.get("checkin_updated"))
                self._log(
                    "info",
                    f"Auto-uploaded screenshot to Gamelog (grouped_in_checkin={grouped}): {newest.filename}",
                )
                with self._lock:
                    self._enqueue_toast(
                        "auto_screenshot",
                        "AlvaDeck",
                        f"{game_title} · screenshot -> {'Check-in + Gamelog' if grouped else 'Gamelog'}",
                    )
                return {"uploaded": True, "mode": "gamelog", "checkin_updated": grouped, "filename": newest.filename}

            res = self.client.upload_screenshots_to_checkin(
                file_paths=[newest.file_path],
                caption="",
                visibility=visibility,
                game_id=game_id,
                game_title=game_title,
                is_spoiler=False,
                group_into_checkin=True,
            )
            mode = str(res.get("mode") or "timeline_post")
            self._log("info", f"Auto-uploaded screenshot ({mode}): {newest.filename}")
            with self._lock:
                self._enqueue_toast(
                    "auto_screenshot",
                    "AlvaDeck",
                    f"{game_title} · screenshot -> Check-in",
                )
            return {"uploaded": True, "mode": mode, "filename": newest.filename}
        except Exception as exc:
            self._log("warning", f"Auto-upload screenshot failed for {newest.filename}: {exc}")
            with self._lock:
                self._auto_uploaded_paths.discard(newest.file_path)
            return {"uploaded": False, "reason": str(exc)}

    def report_from_frontend(self, steam_appid: str, display_name: str = "") -> dict[str, Any]:
        cleaned_id = str(steam_appid or "").strip()
        if cleaned_id == "0":
            cleaned_id = ""
        cleaned_name = str(display_name or "").strip()
        with self._lock:
            self._js_reported = True
            self._js_appid = cleaned_id
            self._js_name = cleaned_name
        return self.tick()

    def _reset_session(self) -> None:
        self._active_appid = ""
        self._active_name = ""
        self._started_at = 0.0
        self._resolved_game = None
        self._presence_sent = False
        self._history_sent = False
        self._checkin_done = False
        self._active_checkin_id = None
        self._checkin_created_this_session = False
        self._checkin_base_playtime_min = 0
        self._checkin_last_playtime_min = 0
        self._last_playtime_update_at = 0.0
        self._achievements_unlocked = 0
        self._last_resolve_attempt_at = 0.0
        self._last_checkin_attempt_at = 0.0
        self._missing_ticks = 0

    def _finalize_ended_session(self, now: float) -> None:
        ended_appid = self._active_appid
        ended_game_id = str((self._resolved_game or {}).get("game_id") or "")
        ended_title = str((self._resolved_game or {}).get("title") or self._active_name)
        ended_cover = str((self._resolved_game or {}).get("cover_url") or "")
        elapsed_sec = max(0.0, now - self._started_at) if self._started_at > 0 else 0.0
        session_min = int(elapsed_sec // 60)
        checkin_id = self._active_checkin_id
        base_min = self._checkin_base_playtime_min
        last_reported_min = self._checkin_last_playtime_min
        achievements_count = self._achievements_unlocked

        self._log(
            "info",
            f"Game session ended: appid={ended_appid} duration={session_min}m achievements={achievements_count}",
        )
        self._reset_session()

        if not self.client.is_authenticated():
            return

        cfg = self.client.settings.load()

        # 1. Clear live presence
        if cfg.get("auto_presence", True):
            try:
                self.client.clear_my_status()
                self._log("info", "Cleared live presence after game exit")
            except Exception as exc:
                self._log("warning", f"Failed to clear live presence: {exc}")

        # 2. Update check-in playtime_min with the actual session duration
        checkin_synced_ok = False
        if checkin_id is not None and session_min > last_reported_min:
            target_total = base_min + session_min
            try:
                self.client.update_checkin_playtime(checkin_id, target_total)
                checkin_synced_ok = True
                self._log("info", f"Updated check-in {checkin_id} playtime to {target_total}m")
            except Exception as exc:
                self._log("warning", f"Failed to update check-in playtime: {exc}")

        # 3. Accumulate unsynced session playtime into play history (never touches ownership).
        # When check-in creation/updates already synced playtime server-side, only send
        # remaining unsynced minutes (e.g. auto_checkin disabled, session ended before
        # delay_min, or check-in update failed) so playtime is never double-counted.
        unsynced_min = session_min if checkin_id is None else (0 if checkin_synced_ok else max(0, session_min - last_reported_min))
        if cfg.get("auto_history_sync", True) and ended_game_id and unsynced_min >= 1:
            try:
                self.client.upsert_history(
                    game_id=ended_game_id,
                    status="playing",
                    game_title=ended_title,
                    game_cover_url=ended_cover,
                    playtime_minutes=unsynced_min,
                    playtime_mode="add",
                    source="checkin",
                )
                self._log("info", f"Added {unsynced_min}m to play history for {ended_title!r}")
            except Exception as exc:
                self._log("warning", f"Failed to add session playtime to history: {exc}")

        # 4. Sync Steam achievements if any unlocked during this session
        if achievements_count > 0 and cfg.get("auto_sync_achievements", True):
            try:
                self.client.sync_steam_achievements()
                self._log("info", f"Synced Steam achievements after {achievements_count} unlock(s)")
                self._enqueue_toast(
                    "achievements_synced",
                    "AlvaDeck",
                    f"{ended_title} · +{achievements_count} achievement(s) synced",
                )
            except Exception as exc:
                self._log("warning", f"Failed to sync Steam achievements on exit: {exc}")

    def tick(self) -> dict[str, Any]:
        with self._lock:
            now = self._clock()
            proc_appid = ""
            try:
                detected = self._proc_detector()
                if detected and detected != "0":
                    proc_appid = str(detected).strip()
            except Exception:
                proc_appid = ""

            detected_appid = ""
            detected_name = ""
            if self._js_appid:
                detected_appid = self._js_appid
                detected_name = self._js_name or self._lookup_local_name(self._js_appid)
            elif proc_appid:
                detected_appid = proc_appid
                detected_name = self._lookup_local_name(proc_appid)

            # 1. No running game detected
            if not detected_appid:
                if self._active_appid:
                    self._missing_ticks += 1
                    if (self._js_reported and not self._js_appid) or self._missing_ticks >= 2:
                        self._finalize_ended_session(now)
                return self._status_unlocked(now)

            self._missing_ticks = 0

            # 2. New game session detected
            if detected_appid != self._active_appid:
                if self._active_appid:
                    self._finalize_ended_session(now)
                self._active_appid = detected_appid
                self._active_name = detected_name or f"Steam App {detected_appid}"
                self._started_at = now
                self._log(
                    "info",
                    f"Game session started: appid={self._active_appid} name={self._active_name!r}",
                )
            elif (
                detected_name
                and not detected_name.startswith("Steam App ")
                and (not self._active_name or self._active_name.startswith("Steam App "))
            ):
                self._active_name = detected_name

            # 3. Sync with Alvanista if authenticated
            if not self.client.is_authenticated():
                return self._status_unlocked(now)

            cfg = self.client.settings.load()
            auto_presence = bool(cfg.get("auto_presence", True))
            auto_history = bool(cfg.get("auto_history_sync", True))
            auto_checkin = bool(cfg.get("auto_checkin", False))
            delay_min = max(1, min(60, int(cfg.get("auto_checkin_delay_min") or 5)))

            # Resolve game (retry every 30s if unresolved or transient error)
            if self._resolved_game is None and (
                self._last_resolve_attempt_at == 0.0 or (now - self._last_resolve_attempt_at) >= 30.0
            ):
                self._last_resolve_attempt_at = now
                try:
                    resolved = self.client.resolve_steam_game(self._active_appid, self._active_name)
                except Exception as exc:
                    self._log("warning", f"resolve_steam_game failed for {self._active_appid}: {exc}")
                    resolved = None
                if resolved and resolved.get("game_id"):
                    self._resolved_game = resolved
                    self._log(
                        "info",
                        f"Resolved appid={self._active_appid} -> game_id={resolved['game_id']} title={resolved.get('title')!r} ({resolved.get('source')})",
                    )
                else:
                    self._log(
                        "info",
                        f"Game appid={self._active_appid} ({self._active_name!r}) not matched on Alvanista yet",
                    )

            game_id = str((self._resolved_game or {}).get("game_id") or "")
            game_title = str((self._resolved_game or {}).get("title") or self._active_name)
            cover_url = str((self._resolved_game or {}).get("cover_url") or "")

            # Live presence
            if auto_presence and not self._presence_sent:
                try:
                    self.client.set_playing_status(
                        game_id=game_id,
                        game_title=game_title,
                        custom_message="",
                        expires_in_hours=4,
                    )
                    self._presence_sent = True
                    self._log("info", f"Live presence updated: {game_title!r}")
                except AlvaApiError as exc:
                    self._log("warning", f"Auto presence failed ({exc.status}/{exc.code}): {exc.message}")
                except Exception as exc:
                    self._log("warning", f"Auto presence unexpected error: {exc}")

            # Play history upsert (play-history axis only; never touches ownership)
            if auto_history and game_id and not self._history_sent:
                try:
                    self.client.upsert_history(
                        game_id=game_id,
                        status="playing",
                        game_title=game_title,
                        game_cover_url=cover_url,
                        source="checkin",
                    )
                    self._history_sent = True
                    self._log("info", f"Auto history synced: {game_title!r} ({game_id})")
                except AlvaApiError as exc:
                    self._log("warning", f"Auto history sync failed ({exc.status}/{exc.code}): {exc.message}")
                except Exception as exc:
                    self._log("warning", f"Auto history unexpected error: {exc}")

            # Automatic check-in after configured play delay (retries every 60s on transient failures)
            elapsed_sec = max(0.0, now - self._started_at)
            if (
                auto_checkin
                and not self._checkin_done
                and elapsed_sec >= delay_min * 60
                and (self._last_checkin_attempt_at == 0.0 or (now - self._last_checkin_attempt_at) >= 60.0)
            ):
                self._last_checkin_attempt_at = now
                if not game_id:
                    self._log(
                        "warning",
                        f"Auto check-in waiting for game match: appid={self._active_appid} ({self._active_name!r})",
                    )
                else:
                    elapsed_min = max(delay_min, int(elapsed_sec // 60))
                    try:
                        res = self.client.auto_checkin_game(
                            game_id=game_id,
                            game_title=game_title,
                            game_cover_url=cover_url,
                            playtime_min=elapsed_min,
                        )
                        self._checkin_done = True
                        if res.get("created"):
                            checkin_obj = res.get("checkin") if isinstance(res.get("checkin"), dict) else {}
                            self._active_checkin_id = (
                                res.get("checkin_id")
                                or checkin_obj.get("checkin_id")
                                or checkin_obj.get("id")
                            )
                            self._checkin_created_this_session = True
                            self._checkin_base_playtime_min = 0
                            self._checkin_last_playtime_min = elapsed_min
                            self._last_playtime_update_at = now
                            self._log(
                                "info",
                                f"Auto check-in posted: {game_title!r} ({game_id}, id={self._active_checkin_id}, {elapsed_min}m)",
                            )
                            self._enqueue_toast(
                                "auto_checkin",
                                "AlvaDeck · Check-in",
                                f"{game_title} (Steam Deck)",
                            )
                        else:
                            self._active_checkin_id = res.get("checkin_id")
                            self._checkin_created_this_session = False
                            try:
                                self._checkin_base_playtime_min = max(0, int(res.get("playtime_min") or 0))
                            except (TypeError, ValueError):
                                self._checkin_base_playtime_min = 0
                            self._checkin_last_playtime_min = 0
                            self._last_playtime_update_at = now
                            self._log(
                                "info",
                                f"Auto check-in attached to recent check-in ({res.get('reason')}, id={self._active_checkin_id}, base={self._checkin_base_playtime_min}m): {game_title!r} ({game_id})",
                            )
                    except AlvaApiError as exc:
                        self._log(
                            "warning",
                            f"Auto check-in failed ({exc.status}/{exc.code}): {exc.message} — will retry",
                        )
                    except Exception as exc:
                        self._log("warning", f"Auto check-in unexpected error: {exc} — will retry")

            # Periodic live check-in playtime heartbeat every 5 minutes while playing
            # so long sessions stay accurate on the timeline and survive sleep/restarts.
            elapsed_min_now = int(elapsed_sec // 60)
            if (
                self._checkin_done
                and self._active_checkin_id is not None
                and elapsed_min_now >= self._checkin_last_playtime_min + 5
                and (now - self._last_playtime_update_at) >= 60.0
            ):
                self._last_playtime_update_at = now
                target_total = self._checkin_base_playtime_min + elapsed_min_now
                try:
                    self.client.update_checkin_playtime(self._active_checkin_id, target_total)
                    self._checkin_last_playtime_min = elapsed_min_now
                    self._log(
                        "info",
                        f"Periodic check-in playtime update: id={self._active_checkin_id} -> {target_total}m",
                    )
                except Exception as exc:
                    self._log("warning", f"Periodic check-in playtime update failed: {exc}")

            return self._status_unlocked(now)

    def _status_unlocked(self, now: float) -> dict[str, Any]:
        elapsed = max(0, int(now - self._started_at)) if self._active_appid and self._started_at > 0 else 0
        return {
            "active_appid": self._active_appid,
            "active_name": self._active_name,
            "game_id": str((self._resolved_game or {}).get("game_id") or ""),
            "elapsed_sec": elapsed,
            "presence_sent": self._presence_sent,
            "history_sent": self._history_sent,
            "checkin_done": self._checkin_done,
            "achievements_unlocked": self._achievements_unlocked,
        }
