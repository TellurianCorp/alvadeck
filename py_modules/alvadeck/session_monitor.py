"""Background Steam Deck game session monitor for live presence, history, and auto check-in.

Runs inside Decky Loader's Python daemon (plugin_loader.service), so timers are
never throttled by Steam CEF while a fullscreen game is active. Combines
frontend SteamClient lifetime events with a direct Linux /proc SteamLaunch
fallback so background auto check-in works reliably even when the Quick Access
Menu stays closed for the entire play session.
"""

from __future__ import annotations

import threading
import time
from typing import Any, Callable

from .client import AlvanistaClient
from .http_client import AlvaApiError
from .steam import detect_running_steam_appid, discover_installed_games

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
        self._last_resolve_attempt_at: float = 0.0
        self._last_checkin_attempt_at: float = 0.0
        self._missing_ticks: int = 0
        self._local_name_cache: dict[str, str] = {}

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
            now = self._clock()
            elapsed = max(0, int(now - self._started_at)) if self._active_appid and self._started_at > 0 else 0
            return {
                "active_appid": self._active_appid,
                "active_name": self._active_name,
                "game_id": str((self._resolved_game or {}).get("game_id") or ""),
                "elapsed_sec": elapsed,
                "presence_sent": self._presence_sent,
                "history_sent": self._history_sent,
                "checkin_done": self._checkin_done,
            }

    def invalidate_mapping(self, steam_appid: str) -> None:
        appid = str(steam_appid).strip()
        with self._lock:
            if appid and appid == self._active_appid:
                self._resolved_game = None
                self._history_sent = False
                self._checkin_done = False
                self._last_resolve_attempt_at = 0.0
                self._last_checkin_attempt_at = 0.0
                self._log("info", f"Cleared cached resolution for active appid={appid}")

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
        self._last_resolve_attempt_at = 0.0
        self._last_checkin_attempt_at = 0.0
        self._missing_ticks = 0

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
                    # If frontend explicitly told us the app exited (and /proc agrees), end right away.
                    # Otherwise tolerate 1 missed poll tick so transient launcher handoffs don't reset timers.
                    self._missing_ticks += 1
                    if (self._js_reported and not self._js_appid) or self._missing_ticks >= 2:
                        ended_appid = self._active_appid
                        self._log("info", f"Game session ended: appid={ended_appid}")
                        self._reset_session()
                        self._maybe_clear_presence()
                return self._status_unlocked(now)

            self._missing_ticks = 0

            # 2. New game session detected
            if detected_appid != self._active_appid:
                self._reset_session()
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

            # Resolve game (retry every 30s if unresolved or if transient error occurred)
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
                            self._log(
                                "info",
                                f"Auto check-in posted: {game_title!r} ({game_id}, {elapsed_min}m)",
                            )
                        else:
                            self._log(
                                "info",
                                f"Auto check-in skipped ({res.get('reason')}): {game_title!r} ({game_id})",
                            )
                    except AlvaApiError as exc:
                        self._log(
                            "warning",
                            f"Auto check-in failed ({exc.status}/{exc.code}): {exc.message} — will retry",
                        )
                    except Exception as exc:
                        self._log("warning", f"Auto check-in unexpected error: {exc} — will retry")

            return self._status_unlocked(now)

    def _maybe_clear_presence(self) -> None:
        if not self.client.is_authenticated():
            return
        cfg = self.client.settings.load()
        if not cfg.get("auto_presence", True):
            return
        try:
            self.client.clear_my_status()
            self._log("info", "Cleared live presence after game exit")
        except Exception as exc:
            self._log("warning", f"Failed to clear live presence: {exc}")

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
        }
