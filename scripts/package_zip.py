"""Package AlvaDeck into a Decky Loader installable ZIP (POSIX forward slashes)."""

from __future__ import annotations

import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT_ZIP = ROOT / "out" / "AlvaDeck.zip"
TOP_DIR = "AlvaDeck"

ROOT_FILES = ["plugin.json", "package.json", "main.py", "LICENSE", "README.md"]
INCLUDE_DIRS = ["dist", "py_modules"]


def build_zip() -> Path:
    dist_entry = ROOT / "dist" / "index.js"
    if not dist_entry.is_file():
        raise SystemExit("dist/index.js not found. Run `pnpm build` first.")

    OUT_ZIP.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel in ROOT_FILES:
            src = ROOT / rel
            if src.is_file():
                zf.write(src, f"{TOP_DIR}/{rel}")

        for dir_name in INCLUDE_DIRS:
            base = ROOT / dir_name
            if not base.is_dir():
                continue
            for path in sorted(base.rglob("*")):
                if not path.is_file():
                    continue
                if "__pycache__" in path.parts or path.suffix == ".pyc":
                    continue
                arcname = f"{TOP_DIR}/{path.relative_to(ROOT).as_posix()}"
                zf.write(path, arcname)

    return OUT_ZIP


if __name__ == "__main__":
    zip_path = build_zip()
    print(f"Created {zip_path} ({zip_path.stat().st_size:,} bytes)")
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            print(f"  {info.filename} ({info.file_size:,} bytes)")
