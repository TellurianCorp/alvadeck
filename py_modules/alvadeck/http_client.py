"""Zero-dependency HTTP + multipart client for Alvanista API v1."""

from __future__ import annotations

import json
import mimetypes
import os
import ssl
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

USER_AGENT = "AlvaDeck/1.0.0 (SteamDeck; DeckyLoader)"
DEFAULT_TIMEOUT_SEC = 20.0
UPLOAD_TIMEOUT_SEC = 60.0


@dataclass
class AlvaApiError(Exception):
    status: int
    code: str
    message: str

    def __str__(self) -> str:
        return f"AlvaApiError(status={self.status}, code={self.code!r}, message={self.message!r})"


def parse_error_payload(status: int, raw_body: bytes) -> AlvaApiError:
    text = raw_body.decode("utf-8", errors="replace").strip()
    if not text:
        return AlvaApiError(status=status, code=f"http_{status}", message=f"HTTP {status}")
    try:
        parsed = json.loads(text)
    except ValueError:
        return AlvaApiError(status=status, code=f"http_{status}", message=text[:240])

    if isinstance(parsed, dict):
        err = parsed.get("error")
        if isinstance(err, dict):
            code = str(err.get("code") or f"http_{status}")
            msg = str(err.get("message") or code)
            return AlvaApiError(status=status, code=code, message=msg)
        if isinstance(err, str) and err:
            return AlvaApiError(status=status, code=err, message=err)
        msg = parsed.get("message")
        if isinstance(msg, str) and msg:
            return AlvaApiError(status=status, code=f"http_{status}", message=msg)
    return AlvaApiError(status=status, code=f"http_{status}", message=f"HTTP {status}")


def build_multipart_body(
    fields: dict[str, str],
    file_field: str,
    file_name: str,
    file_bytes: bytes,
    content_type: str,
) -> tuple[bytes, str]:
    boundary = f"----AlvaDeckBoundary{uuid.uuid4().hex}"
    chunks: list[bytes] = []

    for name, value in fields.items():
        chunks.append(f"--{boundary}\r\n".encode("ascii"))
        chunks.append(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode("utf-8"))
        chunks.append(value.encode("utf-8"))
        chunks.append(b"\r\n")

    safe_name = file_name.replace('"', "_")
    chunks.append(f"--{boundary}\r\n".encode("ascii"))
    chunks.append(
        f'Content-Disposition: form-data; name="{file_field}"; filename="{safe_name}"\r\n'.encode(
            "utf-8"
        )
    )
    chunks.append(f"Content-Type: {content_type}\r\n\r\n".encode("ascii"))
    chunks.append(file_bytes)
    chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("ascii"))

    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def guess_media_mime(path: Path) -> str:
    ext = path.suffix.lower()
    mapping = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".ogg": "audio/ogg",
        ".opus": "audio/ogg",
        ".wav": "audio/wav",
        ".m4a": "audio/mp4",
        ".mp3": "audio/mpeg",
        ".mp4": "video/mp4",
        ".m4v": "video/mp4",
        ".mov": "video/quicktime",
        ".webm": "video/webm",
    }
    if ext in mapping:
        return mapping[ext]
    guessed, _ = mimetypes.guess_type(str(path))
    return guessed or "application/octet-stream"


guess_image_mime = guess_media_mime


SYSTEM_CA_BUNDLES = (
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/ca-certificates/extracted/tls-ca-bundle.pem",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/cert.pem",
)


def build_ssl_context() -> ssl.SSLContext:
    """Create a verified TLS context that works inside Decky's PyInstaller runtime.

    Decky Loader's embedded OpenSSL binary may not point to SteamOS's system CA
    bundle by default, causing `unable to get local issuer certificate`. Loading
    the system CA bundle (or certifi if present) preserves strict TLS verification.
    """
    candidates: list[str] = []
    env_ca = os.environ.get("SSL_CERT_FILE", "").strip()
    if env_ca:
        candidates.append(env_ca)
    candidates.extend(SYSTEM_CA_BUNDLES)
    try:
        import certifi  # type: ignore[import-not-found]

        certifi_path = certifi.where()
        if certifi_path:
            candidates.append(certifi_path)
    except Exception:
        pass

    for cafile in candidates:
        if Path(cafile).is_file():
            return ssl.create_default_context(cafile=cafile)

    return ssl.create_default_context()


class HttpClient:
    """Thin urllib wrapper for JSON and multipart requests."""

    def __init__(
        self,
        base_url: str,
        locale: str = "en",
        ssl_context: ssl.SSLContext | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.locale = locale
        self._ssl_context = ssl_context or build_ssl_context()

    def _build_url(self, path: str, query: dict[str, Any] | None = None) -> str:
        full = f"{self.base_url}{path}" if path.startswith("/") else f"{self.base_url}/{path}"
        if query:
            filtered = {k: str(v) for k, v in query.items() if v is not None and v != ""}
            if filtered:
                full = f"{full}?{urllib.parse.urlencode(filtered)}"
        return full

    def _base_headers(self, token: str | None) -> dict[str, str]:
        headers = {
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
            "X-Alvanista-Locale": self.locale,
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        return headers

    def request_json(
        self,
        method: str,
        path: str,
        *,
        token: str | None = None,
        query: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SEC,
    ) -> Any:
        url = self._build_url(path, query)
        headers = self._base_headers(token)
        data: bytes | None = None
        if json_body is not None:
            data = json.dumps(json_body).encode("utf-8")
            headers["Content-Type"] = "application/json"

        req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
        return self._execute(req, timeout=timeout)

    def upload_file(
        self,
        path: str,
        *,
        token: str,
        file_path: Path,
        file_field: str = "file",
        fields: dict[str, str] | None = None,
        timeout: float = UPLOAD_TIMEOUT_SEC,
    ) -> Any:
        if not file_path.exists() or not file_path.is_file():
            raise AlvaApiError(status=400, code="file_not_found", message=f"File not found: {file_path}")

        raw_bytes = file_path.read_bytes()
        content_type = guess_image_mime(file_path)
        body, header_ct = build_multipart_body(
            fields=fields or {},
            file_field=file_field,
            file_name=file_path.name,
            file_bytes=raw_bytes,
            content_type=content_type,
        )
        headers = self._base_headers(token)
        headers["Content-Type"] = header_ct
        url = self._build_url(path)
        req = urllib.request.Request(url, data=body, headers=headers, method="POST")
        return self._execute(req, timeout=timeout)

    def put_raw_url(
        self,
        absolute_url: str,
        *,
        file_path: Path,
        headers: dict[str, str] | None = None,
        timeout: float = 180.0,
    ) -> None:
        """PUT raw bytes directly to a presigned storage URL (no Authorization header)."""
        if not file_path.exists() or not file_path.is_file():
            raise AlvaApiError(status=400, code="file_not_found", message=f"File not found: {file_path}")
        raw_bytes = file_path.read_bytes()
        req_headers = {"User-Agent": USER_AGENT}
        if headers:
            req_headers.update(headers)
        req = urllib.request.Request(absolute_url, data=raw_bytes, headers=req_headers, method="PUT")
        self._execute(req, timeout=timeout)

    def _execute(self, req: urllib.request.Request, timeout: float) -> Any:
        try:
            with urllib.request.urlopen(req, timeout=timeout, context=self._ssl_context) as resp:
                status = getattr(resp, "status", 200)
                raw = resp.read()
                if status == 204 or not raw:
                    return None
                try:
                    return json.loads(raw.decode("utf-8"))
                except ValueError:
                    return raw.decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            raw = exc.read() if exc.fp is not None else b""
            raise parse_error_payload(exc.code, raw) from exc
        except urllib.error.URLError as exc:
            raise AlvaApiError(status=0, code="network_error", message=str(exc.reason)) from exc
        except TimeoutError as exc:
            raise AlvaApiError(status=0, code="timeout", message="Request timed out") from exc
