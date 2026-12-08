"""Settings and secure session token storage for AlvaDeck.

On SteamOS Gaming Mode there is no unlocked secret-service keyring, so the
session token is persisted in a mode-0600 file inside Decky's plugin settings
directory.
"""

from __future__ import annotations

import json
import os
import stat
import urllib.parse
from pathlib import Path
from typing import Any

DEFAULT_API_BASE_URL = "https://api.alvanista.com"
DEFAULT_WEB_BASE_URL = "https://www.alvanista.com"
DEFAULT_PC_PLATFORM_ID = 6

DEFAULT_SETTINGS: dict[str, Any] = {
    "api_base_url": DEFAULT_API_BASE_URL,
    "web_base_url": DEFAULT_WEB_BASE_URL,
    "auto_presence": True,
    "auto_history_sync": True,
    "default_visibility": "public",
    "default_screenshot_target": "gamelog",
    "share_gamelog_by_default": True,
    "language": "auto",
    "pc_platform_id": DEFAULT_PC_PLATFORM_ID,
    "steam_userdata_dir": "",
    "custom_appid_map": {},
}

VALID_VISIBILITIES = {"public", "friends", "private"}
VALID_TARGETS = {"gamelog", "timeline"}
VALID_LANGUAGES = {"auto", "pt", "en", "ja", "zh"}
LOCAL_DEV_HOSTS = {"localhost", "127.0.0.1", "::1"}


def validate_base_url(raw: str, fallback: str) -> str:
    """Enforce HTTPS for remote URLs; allow plaintext HTTP only on loopback for local dev."""
    cleaned = raw.strip().rstrip("/")
    if not cleaned:
        return fallback
    parsed = urllib.parse.urlparse(cleaned)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    if not host:
        raise ValueError("URL must include a valid hostname")
    if scheme == "https":
        return cleaned
    if scheme == "http" and host in LOCAL_DEV_HOSTS:
        return cleaned
    raise ValueError("Remote API/Web URLs must use HTTPS")


def _atomic_write_text(path: Path, content: str, private: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
    mode = 0o600 if private else 0o644
    fd = os.open(str(tmp_path), flags, mode)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    os.replace(tmp_path, path)
    if private and os.name != "nt":
        try:
            os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)
        except OSError:
            pass


class SettingsStore:
    """JSON-backed plugin configuration stored under Decky's settings dir."""

    def __init__(self, settings_dir: str | Path) -> None:
        self.dir = Path(settings_dir)
        self.path = self.dir / "settings.json"

    def load(self) -> dict[str, Any]:
        merged = dict(DEFAULT_SETTINGS)
        merged["custom_appid_map"] = {}
        if not self.path.exists():
            return merged
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return merged
        if not isinstance(raw, dict):
            return merged
        for key, default_val in DEFAULT_SETTINGS.items():
            if key not in raw:
                continue
            val = raw[key]
            if key == "default_visibility" and val not in VALID_VISIBILITIES:
                continue
            if key == "default_screenshot_target" and val not in VALID_TARGETS:
                continue
            if key == "language" and val not in VALID_LANGUAGES:
                continue
            if key == "custom_appid_map" and isinstance(val, dict):
                merged[key] = {str(k): str(v) for k, v in val.items() if k and v}
                continue
            if key in ("api_base_url", "web_base_url") and isinstance(val, str):
                try:
                    merged[key] = validate_base_url(val, str(default_val))
                except ValueError:
                    merged[key] = default_val
                continue
            merged[key] = val
        return merged

    def update(self, patch: dict[str, Any]) -> dict[str, Any]:
        current = self.load()
        for key, val in patch.items():
            if key not in DEFAULT_SETTINGS:
                continue
            if key == "default_visibility" and val not in VALID_VISIBILITIES:
                continue
            if key == "default_screenshot_target" and val not in VALID_TARGETS:
                continue
            if key == "language" and val not in VALID_LANGUAGES:
                continue
            if key in ("api_base_url", "web_base_url") and isinstance(val, str):
                val = validate_base_url(val, str(DEFAULT_SETTINGS[key]))
            if key == "pc_platform_id":
                try:
                    val = int(val)
                except (TypeError, ValueError):
                    continue
            if key == "custom_appid_map" and isinstance(val, dict):
                val = {str(k): str(v) for k, v in val.items() if k and v}
            current[key] = val
        _atomic_write_text(self.path, json.dumps(current, indent=2, sort_keys=True))
        return current

    def set_appid_mapping(self, steam_appid: str, game_id: str) -> dict[str, Any]:
        current = self.load()
        mapping = dict(current.get("custom_appid_map", {}))
        mapping[str(steam_appid)] = str(game_id)
        return self.update({"custom_appid_map": mapping})


class TokenStore:
    """Mode-0600 file store for the Alvanista bearer session token."""

    def __init__(self, settings_dir: str | Path) -> None:
        self.dir = Path(settings_dir)
        self.path = self.dir / "session.token"

    def load(self) -> str | None:
        if not self.path.exists():
            return None
        try:
            token = self.path.read_text(encoding="utf-8").strip()
        except OSError:
            return None
        return token or None

    def save(self, token: str) -> None:
        cleaned = token.strip()
        if not cleaned:
            self.clear()
            return
        _atomic_write_text(self.path, cleaned + "\n", private=True)

    def clear(self) -> None:
        try:
            self.path.unlink(missing_ok=True)
        except OSError:
            pass


class SaveDeviceStore:
    """Stores this Steam Deck's dedicated Cloud Save device token (0600) and metadata."""

    def __init__(self, settings_dir: str | Path) -> None:
        self.dir = Path(settings_dir)
        self.token_path = self.dir / "save-device.token"
        self.meta_path = self.dir / "save-device.json"

    def load_token(self) -> str | None:
        if not self.token_path.exists():
            return None
        try:
            token = self.token_path.read_text(encoding="utf-8").strip()
        except OSError:
            return None
        return token or None

    def load_meta(self) -> dict[str, str] | None:
        if not self.meta_path.exists():
            return None
        try:
            parsed = json.loads(self.meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(parsed, dict) or not parsed.get("device_id"):
            return None
        return {
            "device_id": str(parsed.get("device_id", "")),
            "label": str(parsed.get("label", "Steam Deck")),
            "client_kind": str(parsed.get("client_kind", "steamdeck")),
        }

    def save(self, *, token: str, device_id: str, label: str, client_kind: str = "steamdeck") -> None:
        _atomic_write_text(self.token_path, token.strip() + "\n", private=True)
        meta = {"device_id": device_id, "label": label, "client_kind": client_kind}
        _atomic_write_text(self.meta_path, json.dumps(meta, indent=2, sort_keys=True))

    def clear(self) -> None:
        for path in (self.token_path, self.meta_path):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass

