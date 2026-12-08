"""SteamOS microphone recorder for Gamelog audio logs.

Uses PipeWire (`pw-record`) / PulseAudio (`parecord`) + `ffmpeg` built into
SteamOS to capture compact OGG/Opus voice notes without requiring browser
microphone permissions inside Steam CEF.
"""

from __future__ import annotations

import os
import shutil
import signal
import subprocess
import time
import uuid
from pathlib import Path
from typing import Any

from .http_client import AlvaApiError

MAX_AUDIO_DURATION_SEC = 15 * 60  # Gamelog 15-minute ceiling


class AudioRecorder:
    """Single-session microphone recorder storing temporary clips inside plugin dir."""

    def __init__(self, work_dir: Path) -> None:
        self.work_dir = work_dir / "audio_tmp"
        self._proc: subprocess.Popen[bytes] | None = None
        self._wav_path: Path | None = None
        self._ready_path: Path | None = None
        self._started_at: float = 0.0
        self._duration_sec: int = 0

    def is_supported(self) -> bool:
        return bool(shutil.which("pw-record") or shutil.which("parecord") or shutil.which("arecord"))

    def status(self) -> dict[str, Any]:
        recording = self._proc is not None and self._proc.poll() is None
        elapsed = int(time.monotonic() - self._started_at) if recording else self._duration_sec
        if recording and elapsed >= MAX_AUDIO_DURATION_SEC:
            try:
                self.stop()
                recording = False
            except Exception:
                pass
        ready = self._ready_path is not None and self._ready_path.is_file()
        return {
            "supported": self.is_supported(),
            "recording": recording,
            "elapsed_sec": max(0, elapsed),
            "has_recording": ready,
            "file_path": str(self._ready_path) if ready else "",
            "size_bytes": self._ready_path.stat().st_size if ready and self._ready_path else 0,
        }

    def start(self) -> dict[str, Any]:
        if self._proc is not None and self._proc.poll() is None:
            return self.status()

        self.discard()
        self.work_dir.mkdir(parents=True, exist_ok=True)
        wav = self.work_dir / f"rec-{uuid.uuid4().hex[:12]}.wav"

        cmd: list[str]
        if shutil.which("pw-record"):
            cmd = ["pw-record", "--rate=48000", "--channels=1", str(wav)]
        elif shutil.which("parecord"):
            cmd = ["parecord", "--file-format=wav", "--rate=48000", "--channels=1", str(wav)]
        elif shutil.which("arecord"):
            cmd = ["arecord", "-f", "S16_LE", "-r", "48000", "-c", "1", str(wav)]
        else:
            raise AlvaApiError(
                status=501,
                code="audio_recorder_unavailable",
                message="No system microphone recorder (pw-record/parecord/arecord) found",
            )

        try:
            self._proc = subprocess.Popen(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except OSError as exc:
            raise AlvaApiError(
                status=500,
                code="audio_record_failed",
                message=f"Failed to start audio recording: {exc}",
            ) from exc

        self._wav_path = wav
        self._ready_path = None
        self._started_at = time.monotonic()
        self._duration_sec = 0
        return self.status()

    def stop(self) -> dict[str, Any]:
        if self._proc is not None:
            elapsed = max(1, int(time.monotonic() - self._started_at))
            self._duration_sec = min(elapsed, MAX_AUDIO_DURATION_SEC)
            if self._proc.poll() is None:
                try:
                    sig = signal.SIGINT if os.name != "nt" else signal.SIGTERM
                    self._proc.send_signal(sig)
                    self._proc.wait(timeout=3.0)
                except Exception:
                    try:
                        self._proc.terminate()
                        self._proc.wait(timeout=2.0)
                    except Exception:
                        self._proc.kill()
            self._proc = None

        if self._wav_path is None or not self._wav_path.is_file() or self._wav_path.stat().st_size < 100:
            self.discard()
            raise AlvaApiError(
                status=400,
                code="audio_empty",
                message="Recording was empty or too short",
            )

        # Transcode to compact OGG/Opus if ffmpeg is available; otherwise keep WAV.
        ffmpeg_bin = shutil.which("ffmpeg")
        if ffmpeg_bin:
            ogg = self._wav_path.with_suffix(".ogg")
            res = subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-i",
                    str(self._wav_path),
                    "-c:a",
                    "libopus",
                    "-b:a",
                    "64k",
                    "-vbr",
                    "on",
                    str(ogg),
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=30,
                check=False,
            )
            if res.returncode == 0 and ogg.is_file() and ogg.stat().st_size > 0:
                try:
                    self._wav_path.unlink(missing_ok=True)
                except OSError:
                    pass
                self._wav_path = None
                self._ready_path = ogg
                return self.status()

        self._ready_path = self._wav_path
        self._wav_path = None
        return self.status()

    def consume_ready_path(self) -> Path:
        if self._ready_path is None or not self._ready_path.is_file():
            raise AlvaApiError(status=400, code="no_audio_recording", message="No recorded audio available")
        return self._ready_path

    def discard(self) -> dict[str, Any]:
        if self._proc is not None and self._proc.poll() is None:
            try:
                self._proc.terminate()
                self._proc.wait(timeout=2.0)
            except Exception:
                self._proc.kill()
        self._proc = None
        for p in (self._wav_path, self._ready_path):
            if p is not None:
                try:
                    p.unlink(missing_ok=True)
                except OSError:
                    pass
        self._wav_path = None
        self._ready_path = None
        self._duration_sec = 0
        return self.status()
