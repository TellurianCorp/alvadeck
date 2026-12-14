"""Local SteamOS / Steam Deck filesystem helpers.

Scans Steam userdata screenshot folders and installed Steam app manifests
(`appmanifest_*.acf`) with strict path containment so RPC methods can only
read validated Steam screenshot images.
"""

from __future__ import annotations

import base64
import hashlib
import os
import re
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .http_client import AlvaApiError, guess_image_mime

SUPPORTED_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}
SUPPORTED_VIDEO_EXTS = {".mp4", ".webm", ".mov", ".m4v"}
STEAM_TS_RE = re.compile(r"^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:_\d+)?$")
ACF_KV_RE = re.compile(r'"([^"]+)"\s+"([^"]*)"')
MAX_THUMBNAIL_BYTES = 512 * 1024


@dataclass
class LocalScreenshot:
    id: str
    steam_appid: str
    game_name: str
    game_id: str
    file_path: str
    thumbnail_path: str
    filename: str
    size_bytes: int
    taken_at: str
    mtime: float

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class LocalVideoClip:
    id: str
    file_path: str
    filename: str
    content_type: str
    size_bytes: int
    taken_at: str
    mtime: float

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class InstalledSteamGame:
    steam_appid: str
    name: str
    last_played: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def default_steam_roots() -> list[Path]:
    home = Path(os.environ.get("DECKY_USER_HOME") or os.path.expanduser("~"))
    candidates = [
        home / ".local" / "share" / "Steam",
        home / ".steam" / "steam",
        Path("/home/deck/.local/share/Steam"),
        Path("/home/deck/.steam/steam"),
    ]
    seen: set[Path] = set()
    existing: list[Path] = []
    for path in candidates:
        resolved = path.resolve() if path.exists() else path
        if resolved in seen:
            continue
        seen.add(resolved)
        if path.exists():
            existing.append(path)
    return existing


def parse_screenshot_timestamp(filename: str, fallback_mtime: float) -> str:
    stem = Path(filename).stem
    match = STEAM_TS_RE.match(stem)
    if match:
        y, mo, d, h, mi, s = (int(part) for part in match.groups())
        try:
            dt = datetime(y, mo, d, h, mi, s, tzinfo=timezone.utc)
            return dt.isoformat().replace("+00:00", "Z")
        except ValueError:
            pass
    dt = datetime.fromtimestamp(fallback_mtime, tz=timezone.utc)
    return dt.isoformat().replace("+00:00", "Z")


def parse_appmanifest(path: Path) -> InstalledSteamGame | None:
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    fields: dict[str, str] = {}
    for match in ACF_KV_RE.finditer(text):
        key = match.group(1).lower()
        if key in ("appid", "name", "lastplayed") and key not in fields:
            fields[key] = match.group(2)
    appid = fields.get("appid", "").strip()
    name = fields.get("name", "").strip()
    if not appid or not name:
        return None
    try:
        last_played = int(fields.get("lastplayed", "0") or 0)
    except ValueError:
        last_played = 0
    return InstalledSteamGame(steam_appid=appid, name=name, last_played=last_played)


def discover_library_roots(steam_roots: list[Path] | None = None) -> list[Path]:
    """Discover all Steam library roots including SD cards listed in libraryfolders.vdf."""
    roots = list(steam_roots if steam_roots is not None else default_steam_roots())
    seen: set[Path] = set()
    ordered: list[Path] = []

    def _add(p: Path) -> None:
        if not p.exists():
            return
        try:
            resolved = p.resolve()
        except OSError:
            resolved = p
        if resolved not in seen:
            seen.add(resolved)
            ordered.append(p)

    for root in roots:
        _add(root)
        vdf = root / "steamapps" / "libraryfolders.vdf"
        if not vdf.is_file():
            continue
        try:
            text = vdf.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for match in ACF_KV_RE.finditer(text):
            if match.group(1).lower() == "path":
                raw_lib = match.group(2).replace("\\\\", "\\").strip()
                if raw_lib:
                    _add(Path(raw_lib))
    return ordered


def discover_installed_games(steam_roots: list[Path] | None = None) -> dict[str, InstalledSteamGame]:
    roots = discover_library_roots(steam_roots)
    games: dict[str, InstalledSteamGame] = {}
    for root in roots:
        steamapps = root / "steamapps"
        if not steamapps.is_dir():
            continue
        for acf in steamapps.glob("appmanifest_*.acf"):
            parsed = parse_appmanifest(acf)
            if parsed and parsed.steam_appid not in games:
                games[parsed.steam_appid] = parsed
    return games


def discover_userdata_dirs(override_dir: str = "") -> list[Path]:
    if override_dir:
        candidate = Path(override_dir)
        return [candidate] if candidate.is_dir() else []
    dirs: list[Path] = []
    seen: set[Path] = set()
    for root in default_steam_roots():
        ud = root / "userdata"
        if ud.is_dir():
            resolved = ud.resolve()
            if resolved not in seen:
                seen.add(resolved)
                dirs.append(ud)
    return dirs


def validate_screenshot_path(path_str: str, *, userdata_override: str = "") -> Path:
    """Resolve and verify that a file path sits inside a Steam screenshots folder."""
    raw = str(path_str or "").strip()
    if not raw:
        raise AlvaApiError(status=400, code="invalid_path", message="Screenshot path is required")

    try:
        resolved = Path(raw).resolve(strict=True)
    except OSError as exc:
        raise AlvaApiError(status=404, code="file_not_found", message="Screenshot file not found") from exc

    if not resolved.is_file():
        raise AlvaApiError(status=400, code="invalid_path", message="Screenshot path is not a file")

    if resolved.suffix.lower() not in SUPPORTED_IMAGE_EXTS:
        raise AlvaApiError(status=400, code="unsupported_format", message="Unsupported image file extension")

    userdata_dirs = discover_userdata_dirs(userdata_override)
    for ud_dir in userdata_dirs:
        try:
            ud_resolved = ud_dir.resolve(strict=True)
            rel = resolved.relative_to(ud_resolved)
        except (OSError, ValueError):
            continue
        parts = rel.parts
        # Expected: <uid>/760/remote/<appid>/screenshots/<file>
        #       or: <uid>/760/remote/<appid>/screenshots/thumbnails/<file>
        if (
            len(parts) in (6, 7)
            and parts[0].isdigit()
            and parts[1] == "760"
            and parts[2] == "remote"
            and parts[4] == "screenshots"
            and (len(parts) == 6 or parts[5] == "thumbnails")
        ):
            return resolved

    raise AlvaApiError(
        status=403,
        code="path_not_allowed",
        message="File path must be inside a Steam screenshots directory",
    )


def scan_local_screenshots(
    *,
    userdata_override: str = "",
    steam_appid: str | None = None,
    limit: int = 30,
    steam_roots: list[Path] | None = None,
) -> list[LocalScreenshot]:
    userdata_dirs = discover_userdata_dirs(userdata_override)
    installed = discover_installed_games(steam_roots)
    results: list[LocalScreenshot] = []
    seen_paths: set[str] = set()

    for ud_dir in userdata_dirs:
        if not ud_dir.is_dir():
            continue
        for account_dir in ud_dir.iterdir():
            if not account_dir.is_dir() or not account_dir.name.isdigit():
                continue
            remote_dir = account_dir / "760" / "remote"
            if not remote_dir.is_dir():
                continue

            app_dirs = (
                [remote_dir / str(steam_appid)]
                if steam_appid
                else [p for p in remote_dir.iterdir() if p.is_dir()]
            )
            for app_dir in app_dirs:
                shots_dir = app_dir / "screenshots"
                if not shots_dir.is_dir():
                    continue
                appid = app_dir.name
                game_name = installed[appid].name if appid in installed else f"Steam App {appid}"
                thumbs_dir = shots_dir / "thumbnails"

                for entry in shots_dir.iterdir():
                    if not entry.is_file():
                        continue
                    if entry.suffix.lower() not in SUPPORTED_IMAGE_EXTS:
                        continue
                    norm_path = str(entry.resolve())
                    if norm_path in seen_paths:
                        continue
                    seen_paths.add(norm_path)
                    try:
                        st = entry.stat()
                    except OSError:
                        continue
                    thumb = thumbs_dir / entry.name
                    thumb_path = str(thumb) if thumb.is_file() else str(entry)
                    taken_at = parse_screenshot_timestamp(entry.name, st.st_mtime)
                    results.append(
                        LocalScreenshot(
                            id=f"{appid}:{entry.name}",
                            steam_appid=appid,
                            game_name=game_name,
                            game_id="",
                            file_path=str(entry),
                            thumbnail_path=thumb_path,
                            filename=entry.name,
                            size_bytes=st.st_size,
                            taken_at=taken_at,
                            mtime=st.st_mtime,
                        )
                    )

    results.sort(key=lambda s: s.mtime, reverse=True)
    return results[: max(1, limit)]


def read_thumbnail_data_uri(path_str: str, *, userdata_override: str = "") -> str | None:
    """Validate and encode a local Steam screenshot thumbnail as a data URI for Decky UI."""
    path = validate_screenshot_path(path_str, userdata_override=userdata_override)
    try:
        st = path.stat()
        if st.st_size > MAX_THUMBNAIL_BYTES:
            return None
        raw = path.read_bytes()
    except OSError:
        return None
    mime = guess_image_mime(path)
    encoded = base64.b64encode(raw).decode("ascii")
    return f"data:{mime};base64,{encoded}"


def _video_content_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext == ".webm":
        return "video/webm"
    if ext == ".mov":
        return "video/quicktime"
    return "video/mp4"


def allowlisted_video_dirs(home_override: Path | None = None) -> list[Path]:
    home = home_override if home_override is not None else Path(os.environ.get("DECKY_USER_HOME") or os.path.expanduser("~"))
    candidates = [
        home / "Videos",
        home / "Pictures",
        home / "Downloads",
    ]
    existing: list[Path] = []
    seen: set[Path] = set()
    for p in candidates:
        if not p.is_dir():
            continue
        try:
            res = p.resolve(strict=True)
        except OSError:
            continue
        if res not in seen:
            seen.add(res)
            existing.append(res)
    return existing


def validate_video_path(path_str: str, *, home_override: Path | None = None) -> Path:
    raw = str(path_str or "").strip()
    if not raw:
        raise AlvaApiError(status=400, code="invalid_path", message="Video path is required")
    try:
        resolved = Path(raw).resolve(strict=True)
    except OSError as exc:
        raise AlvaApiError(status=404, code="file_not_found", message="Video file not found") from exc

    if not resolved.is_file():
        raise AlvaApiError(status=400, code="invalid_path", message="Video path is not a file")
    if resolved.suffix.lower() not in SUPPORTED_VIDEO_EXTS:
        raise AlvaApiError(
            status=400,
            code="unsupported_format",
            message="Unsupported video format (use MP4, MOV, or WebM)",
        )
    for root in allowlisted_video_dirs(home_override):
        try:
            resolved.relative_to(root)
            return resolved
        except ValueError:
            continue
    raise AlvaApiError(
        status=403,
        code="path_not_allowed",
        message="Video must reside in ~/Videos, ~/Pictures, or ~/Downloads",
    )


def scan_local_videos(*, limit: int = 20, home_override: Path | None = None) -> list[LocalVideoClip]:
    clips: list[LocalVideoClip] = []
    seen: set[str] = set()
    for root in allowlisted_video_dirs(home_override):
        for entry in root.rglob("*"):
            if not entry.is_file() or entry.suffix.lower() not in SUPPORTED_VIDEO_EXTS:
                continue
            try:
                resolved = entry.resolve(strict=True)
                st = resolved.stat()
            except OSError:
                continue
            key = str(resolved)
            if key in seen or st.st_size <= 0:
                continue
            seen.add(key)
            taken_at = parse_screenshot_timestamp(resolved.name, st.st_mtime)
            clips.append(
                LocalVideoClip(
                    id=f"vid:{resolved.name}:{int(st.st_mtime)}",
                    file_path=key,
                    filename=resolved.name,
                    content_type=_video_content_type(resolved),
                    size_bytes=st.st_size,
                    taken_at=taken_at,
                    mtime=st.st_mtime,
                )
            )
    clips.sort(key=lambda v: v.mtime, reverse=True)
    return clips[: max(1, limit)]


STEAM_LAUNCH_APPID_RE = re.compile(rb"SteamLaunch\x00+AppId=(\d+)")


def detect_running_steam_appid(proc_root: Path = Path("/proc")) -> str | None:
    """Detect an actively running Steam game AppID directly from Linux /proc cmdlines.

    SteamOS wraps every launched native or Proton game with:
      reaper SteamLaunch AppId=<appid> -- ...
    Reading /proc/<pid>/cmdline requires no root and works even when Steam CEF
    throttles background JavaScript timers in fullscreen Gaming Mode.
    """
    if not proc_root.exists():
        return None
    try:
        entries = list(proc_root.iterdir())
    except OSError:
        return None

    for entry in entries:
        if not entry.name.isdigit():
            continue
        cmdline_path = entry / "cmdline"
        try:
            raw = cmdline_path.read_bytes()
        except OSError:
            continue
        if b"SteamLaunch" not in raw or b"AppId=" not in raw:
            continue
        match = STEAM_LAUNCH_APPID_RE.search(raw)
        if not match:
            continue
        appid = match.group(1).decode("ascii", errors="ignore").strip()
        if appid and appid != "0":
            return appid
    return None


def snapshot_user_game_stats(
    steam_appid: str,
    steam_roots: list[Path] | None = None,
) -> dict[str, tuple[int, int, str]]:
    """Snapshot local Steam `UserGameStats_*_<appid>.bin` files for change detection.

    SteamOS writes `appcache/stats/UserGameStats_<accountid>_<appid>.bin` immediately
    when a Steam achievement unlocks locally. Tracking `(mtime_ns, size, sha256)`
    lets the background Python monitor detect unlocks reliably even if Steam CEF
    does not fire JS achievement notifications in fullscreen Gaming Mode.
    """
    clean_appid = str(steam_appid or "").strip()
    if not clean_appid or not clean_appid.isdigit():
        return {}
    roots = list(steam_roots if steam_roots is not None else default_steam_roots())
    snap: dict[str, tuple[int, int, str]] = {}
    pattern = f"UserGameStats_*_{clean_appid}.bin"
    for root in roots:
        stats_dir = root / "appcache" / "stats"
        if not stats_dir.is_dir():
            continue
        try:
            matches = list(stats_dir.glob(pattern))
        except OSError:
            continue
        for path in matches:
            if not path.is_file():
                continue
            try:
                st = path.stat()
                digest = hashlib.sha256(path.read_bytes()).hexdigest()
                snap[str(path.resolve())] = (int(st.st_mtime_ns), int(st.st_size), digest)
            except OSError:
                continue
    return snap
