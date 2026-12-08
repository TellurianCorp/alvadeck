"""RetroArch / EmuDeck WebDAV Cloud Save pairing helpers for SteamOS.

Strictly restricts reads and writes to known RetroArch configuration paths,
refuses to modify `retroarch.cfg` while RetroArch is running (since RetroArch
overwrites its config on exit), and creates a backup before applying changes.
"""

from __future__ import annotations

import os
import shutil
import stat
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .http_client import AlvaApiError

DAV_USERNAME = "alvanista"


@dataclass
class RetroArchConfigInfo:
    path: str
    kind: str  # "flatpak" | "steam" | "native"
    cloud_sync_enabled: bool
    alvanista_configured: bool

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _user_home(home_override: Path | None = None) -> Path:
    if home_override is not None:
        return home_override
    return Path(os.environ.get("DECKY_USER_HOME") or os.path.expanduser("~"))


def allowlisted_retroarch_candidates(home_override: Path | None = None) -> list[tuple[Path, str]]:
    home = _user_home(home_override)
    return [
        (home / ".var/app/org.libretro.RetroArch/config/retroarch/retroarch.cfg", "flatpak"),
        (home / ".local/share/Steam/steamapps/common/RetroArch/retroarch.cfg", "steam"),
        (home / ".steam/steam/steamapps/common/RetroArch/retroarch.cfg", "steam"),
        (home / ".config/retroarch/retroarch.cfg", "native"),
    ]


def is_retroarch_running() -> bool:
    """Detect a running RetroArch process via /proc on Linux/SteamOS."""
    proc_root = Path("/proc")
    if not proc_root.is_dir():
        return False
    for entry in proc_root.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            comm = (entry / "comm").read_text(encoding="utf-8", errors="replace").strip().lower()
            if comm == "retroarch":
                return True
            cmdline = (entry / "cmdline").read_text(encoding="utf-8", errors="replace").lower()
            if "org.libretro.retroarch" in cmdline or "/retroarch\x00" in cmdline:
                return True
        except OSError:
            continue
    return False


def _inspect_config(path: Path, kind: str) -> RetroArchConfigInfo:
    enabled = False
    alvanista = False
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
        for raw_line in text.splitlines():
            if "=" not in raw_line:
                continue
            key, val = raw_line.split("=", 1)
            key = key.strip()
            cleaned_val = val.strip().strip('"').lower()
            if key == "cloud_sync_enable" and cleaned_val == "true":
                enabled = True
            if key == "cloud_sync_url" and "alvanista" in cleaned_val:
                alvanista = True
    except OSError:
        pass
    return RetroArchConfigInfo(
        path=str(path),
        kind=kind,
        cloud_sync_enabled=enabled,
        alvanista_configured=alvanista,
    )


def discover_retroarch_configs(home_override: Path | None = None) -> list[RetroArchConfigInfo]:
    found: list[RetroArchConfigInfo] = []
    seen: set[Path] = set()
    for candidate, kind in allowlisted_retroarch_candidates(home_override):
        if not candidate.is_file():
            continue
        try:
            resolved = candidate.resolve(strict=True)
        except OSError:
            continue
        if resolved in seen:
            continue
        seen.add(resolved)
        found.append(_inspect_config(resolved, kind))
    return found


def validate_retroarch_config_path(path_str: str, home_override: Path | None = None) -> Path:
    raw = str(path_str or "").strip()
    if not raw:
        raise AlvaApiError(status=400, code="config_not_found", message="RetroArch config path is required")
    try:
        resolved = Path(raw).resolve(strict=True)
    except OSError as exc:
        raise AlvaApiError(status=404, code="config_not_found", message="RetroArch config file not found") from exc

    allowed: set[Path] = set()
    for candidate, _ in allowlisted_retroarch_candidates(home_override):
        if candidate.is_file():
            try:
                allowed.add(candidate.resolve(strict=True))
            except OSError:
                continue

    if resolved not in allowed:
        raise AlvaApiError(
            status=403,
            code="config_path_not_allowed",
            message="Path is not a recognized RetroArch configuration file",
        )
    return resolved


def cloud_sync_lines(dav_url: str, username: str, token: str) -> list[tuple[str, str]]:
    """Return the exact RetroArch WebDAV keys required by Alvanista Cloud Save."""
    return [
        ("cloud_sync_enable", "true"),
        ("cloud_sync_driver", "webdav"),
        ("cloud_sync_url", dav_url),
        ("cloud_sync_username", username),
        ("cloud_sync_password", token),
        ("cloud_sync_sync_saves", "true"),
        ("cloud_sync_sync_configs", "true"),
        ("cloud_sync_sync_system", "true"),
        ("cloud_sync_sync_thumbs", "false"),
        ("cloud_sync_sync_mode", "0"),
        ("cloud_sync_destructive", "false"),
        ("network_cmd_enable", "true"),
        ("network_cmd_port", "55355"),
    ]


def rewrite_retroarch_config(contents: str, lines: list[tuple[str, str]]) -> str:
    """Update target `key = "value"` lines in place and append missing keys."""
    newline = "\r\n" if "\r\n" in contents else "\n"
    line_map = {k: v for k, v in lines}
    seen: set[str] = set()
    out_parts: list[str] = []

    for raw in contents.splitlines(keepends=True):
        stripped = raw.rstrip("\r\n")
        key = stripped.split("=", 1)[0].strip() if "=" in stripped else ""
        if key in line_map:
            seen.add(key)
            out_parts.append(f'{key} = "{line_map[key]}"{newline}')
        else:
            out_parts.append(raw)

    if out_parts and not out_parts[-1].endswith(("\n", "\r")):
        out_parts.append(newline)

    for key, val in lines:
        if key not in seen:
            out_parts.append(f'{key} = "{val}"{newline}')

    return "".join(out_parts)


def apply_retroarch_cloud_sync(
    *,
    config_path: str,
    dav_url: str,
    token: str,
    username: str = DAV_USERNAME,
    home_override: Path | None = None,
    check_running: bool = True,
) -> dict[str, str]:
    """Back up retroarch.cfg and atomically write Alvanista WebDAV settings."""
    if check_running and is_retroarch_running():
        raise AlvaApiError(
            status=409,
            code="retroarch_running",
            message="Close RetroArch before applying Cloud Save configuration",
        )

    target = validate_retroarch_config_path(config_path, home_override=home_override)
    original = target.read_text(encoding="utf-8", errors="replace")

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    backup = target.with_name(f"{target.name}.alvadeck-{stamp}.bak")
    shutil.copy2(target, backup)

    updated = rewrite_retroarch_config(original, cloud_sync_lines(dav_url, username, token))
    tmp_path = target.with_suffix(target.suffix + ".alvadeck.tmp")
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
    fd = os.open(str(tmp_path), flags, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(updated)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    os.replace(tmp_path, target)
    if os.name != "nt":
        try:
            os.chmod(target, stat.S_IRUSR | stat.S_IWUSR)
        except OSError:
            pass

    return {"path": str(target), "backup": str(backup)}
