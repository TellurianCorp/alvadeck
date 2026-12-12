"""Steam Deck / SteamOS hardware and serial number detection.

Combines non-privileged Linux DMI files (/sys/class/dmi/id/*) with optional
hints collected from Steam Gaming Mode's frontend API
(SteamClient.Settings.GetRegisteredSteamDeck and SteamClient.System.GetSystemInfo).
Never requires root privileges and never returns generic OEM placeholder serials.
"""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import re
from typing import Any

DEFAULT_DMI_DIR = Path("/sys/class/dmi/id")

_STEAMUI_SYSTEM_RE = re.compile(
    r"System details:.*\bvendor:(?P<vendor>[^\s]+).*\bdevice:(?P<device>[^\s]+)(?:.*\bbios:(?P<bios>[^\s]+))?",
    re.IGNORECASE,
)

_PLACEHOLDER_SERIALS = {
    "",
    "0",
    "0000",
    "00000000",
    "0000000000",
    "none",
    "n/a",
    "na",
    "null",
    "unknown",
    "default string",
    "to be filled by o.e.m.",
    "system serial number",
    "not specified",
    "not available",
    "chassis serial number",
    "base board serial number",
    "123456789",
}

_PLACEHOLDER_STRINGS = {
    "",
    "none",
    "n/a",
    "unknown",
    "default string",
    "to be filled by o.e.m.",
    "system product name",
    "system manufacturer",
    "not specified",
}


@dataclass(frozen=True)
class DeckHardwareInfo:
    name: str
    manufacturer: str
    model_number: str
    year: int | None
    serial_number: str
    board_name: str
    product_version: str
    bios_version: str
    is_steam_deck: bool

    def to_metadata(self) -> dict[str, Any]:
        meta: dict[str, Any] = {"source": "alvadeck"}
        if self.board_name:
            meta["board_name"] = self.board_name
        if self.product_version:
            meta["product_version"] = self.product_version
        if self.bios_version:
            meta["bios_version"] = self.bios_version
        return meta


def clean_serial(raw: str | None) -> str:
    """Return a trimmed hardware serial or '' if it looks like an OEM placeholder."""
    if not raw:
        return ""
    value = str(raw).strip()
    lowered = value.lower()
    if lowered in _PLACEHOLDER_SERIALS:
        return ""
    if len(value) < 4:
        return ""
    # Reject all-zeros or all-F strings (unprogrammed EEPROMs)
    stripped = value.replace("-", "").replace(" ", "")
    if stripped and (set(stripped) <= {"0"} or set(stripped.lower()) <= {"f"}):
        return ""
    return value


def _clean_text(raw: str | None) -> str:
    if not raw:
        return ""
    value = str(raw).strip()
    if value.lower() in _PLACEHOLDER_STRINGS:
        return ""
    return value


def mask_serial(serial: str | None) -> str:
    """Mask a serial number for safe display/logging (e.g. FXAA••••1234)."""
    cleaned = clean_serial(serial)
    if not cleaned:
        return ""
    if len(cleaned) <= 6:
        return cleaned[:2] + "•" * max(2, len(cleaned) - 2)
    return f"{cleaned[:4]}••••{cleaned[-4:]}"


def _read_dmi_file(dmi_dir: Path, name: str) -> str:
    try:
        return (dmi_dir / name).read_text(encoding="utf-8", errors="ignore").strip()
    except OSError:
        return ""


def _default_steam_logs_dirs() -> list[Path]:
    home = Path(os.environ.get("DECKY_USER_HOME") or os.path.expanduser("~"))
    candidates = [
        home / ".local" / "share" / "Steam" / "logs",
        home / ".steam" / "steam" / "logs",
        Path("/home/deck/.local/share/Steam/logs"),
        Path("/home/deck/.steam/steam/logs"),
    ]
    seen: set[str] = set()
    out: list[Path] = []
    for p in candidates:
        key = str(p)
        if key not in seen:
            seen.add(key)
            out.append(p)
    return out


def _read_steamui_system_log(logs_dir: Path | None) -> tuple[str, str, str]:
    """Read (vendor, serial, bios) from Steam's own user-readable steamui_system.txt.

    Decky Loader drops supplementary groups (such as ``wheel``) when spawning
    non-root plugins, which causes ``/sys/class/dmi/id/product_serial`` (0440
    ``root:wheel`` on SteamOS) to raise PermissionError. Steam itself logs the
    exact device serial and BIOS on every boot into ``steamui_system.txt``
    (owned by ``deck:deck``).
    """
    dirs = [logs_dir] if logs_dir is not None else _default_steam_logs_dirs()
    for base in dirs:
        for filename in ("steamui_system.txt", "steamui_system.previous.txt"):
            path = base / filename
            try:
                text = path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            last_match: re.Match[str] | None = None
            for match in _STEAMUI_SYSTEM_RE.finditer(text):
                last_match = match
            if last_match is not None:
                vendor = _clean_text(last_match.group("vendor"))
                serial = clean_serial(last_match.group("device"))
                bios = _clean_text(last_match.group("bios") or "")
                if serial or bios or vendor:
                    return vendor, serial, bios
    return "", "", ""


def detect_deck_hardware(
    *,
    serial_hint: str = "",
    bios_version: str = "",
    os_name: str = "",
    hostname: str = "",
    dmi_dir: Path | str = DEFAULT_DMI_DIR,
    steam_logs_dir: Path | str | None = None,
) -> DeckHardwareInfo:
    """Detect Steam Deck model (LCD/OLED), manufacturer, and serial number."""
    base = Path(dmi_dir)
    sys_vendor = _clean_text(_read_dmi_file(base, "sys_vendor"))
    product_name = _clean_text(_read_dmi_file(base, "product_name"))
    board_name = _clean_text(_read_dmi_file(base, "board_name"))
    product_version = _clean_text(_read_dmi_file(base, "product_version"))
    dmi_bios = _clean_text(_read_dmi_file(base, "bios_version"))

    log_vendor, log_serial, log_bios = _read_steamui_system_log(
        Path(steam_logs_dir) if steam_logs_dir is not None else None
    )
    if not sys_vendor and log_vendor:
        sys_vendor = log_vendor

    resolved_bios = _clean_text(bios_version) or dmi_bios or log_bios
    bios_upper = resolved_bios.upper()

    # Priority: SteamClient.Settings.GetRegisteredSteamDeck() -> DMI -> steamui_system.txt
    resolved_serial = (
        clean_serial(serial_hint)
        or clean_serial(_read_dmi_file(base, "product_serial"))
        or clean_serial(_read_dmi_file(base, "board_serial"))
        or log_serial
    )

    combined_board = f"{product_name} {board_name}".lower()
    is_galileo = "galileo" in combined_board or bios_upper.startswith("F7G")
    is_jupiter = "jupiter" in combined_board or bios_upper.startswith("F7A")
    is_valve = (
        "valve" in sys_vendor.lower()
        or is_galileo
        or is_jupiter
        or "steam deck" in combined_board
    )
    is_steamos = "steamos" in (os_name or "").lower() or "steamdeck" in (hostname or "").lower()

    if is_galileo:
        return DeckHardwareInfo(
            name="Steam Deck OLED",
            manufacturer="Valve",
            model_number="Galileo",
            year=2023,
            serial_number=resolved_serial,
            board_name=board_name or product_name or "Galileo",
            product_version=product_version,
            bios_version=resolved_bios,
            is_steam_deck=True,
        )

    if is_jupiter:
        return DeckHardwareInfo(
            name="Steam Deck",
            manufacturer="Valve",
            model_number="Jupiter",
            year=2022,
            serial_number=resolved_serial,
            board_name=board_name or product_name or "Jupiter",
            product_version=product_version,
            bios_version=resolved_bios,
            is_steam_deck=True,
        )

    if is_valve or is_steamos or clean_serial(serial_hint):
        return DeckHardwareInfo(
            name="Steam Deck",
            manufacturer="Valve",
            model_number=product_name or board_name or "",
            year=2022,
            serial_number=resolved_serial,
            board_name=board_name or product_name,
            product_version=product_version,
            bios_version=resolved_bios,
            is_steam_deck=True,
        )

    # Non-Valve PC/handheld running Decky (e.g. ROG Ally / Legion Go on Bazzite)
    fallback_name = product_name or "Steam Deck"
    fallback_vendor = sys_vendor or "Valve"
    return DeckHardwareInfo(
        name=fallback_name,
        manufacturer=fallback_vendor,
        model_number=board_name or product_name,
        year=None,
        serial_number=resolved_serial,
        board_name=board_name or product_name,
        product_version=product_version,
        bios_version=resolved_bios,
        is_steam_deck=False,
    )
