from __future__ import annotations

import json
import mimetypes
import os
import uuid
from pathlib import Path
from typing import Any, Iterator
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen


class JinxiError(RuntimeError):
    pass


class JinxiClient:
    def __init__(self, base_url: str = "http://127.0.0.1:3000", timeout: float = 300.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def health(self) -> dict[str, Any]:
        return self._json("GET", "/api/health")

    def analyze(
        self,
        image: str | os.PathLike[str],
        *,
        body_region: str = "general orthopedic",
        clinical_context: str = "",
        analysis_targets: list[str] | None = None,
        output_language: str = "en",
    ) -> dict[str, Any]:
        body, content_type = self._multipart(image, body_region, clinical_context, analysis_targets, output_language)
        return self._json("POST", "/api/runs?wait=true", body, {"Content-Type": content_type})

    def analyze_stream(
        self,
        image: str | os.PathLike[str],
        *,
        body_region: str = "general orthopedic",
        clinical_context: str = "",
        analysis_targets: list[str] | None = None,
        output_language: str = "en",
    ) -> Iterator[dict[str, Any]]:
        body, content_type = self._multipart(image, body_region, clinical_context, analysis_targets, output_language)
        run = self._json("POST", "/api/runs", body, {"Content-Type": content_type})
        request = Request(self.base_url + run["events_url"], headers={"Accept": "text/event-stream"})
        with urlopen(request, timeout=self.timeout) as response:
            event = "message"
            data: list[str] = []
            for raw in response:
                line = raw.decode("utf-8").rstrip("\r\n")
                if line.startswith(":"):
                    continue
                if not line:
                    if data:
                        text = "\n".join(data)
                        try:
                            value: Any = json.loads(text)
                        except json.JSONDecodeError:
                            value = text
                        yield {"event": event, "data": value}
                    event, data = "message", []
                elif line.startswith("event:"):
                    event = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].lstrip())

    def runs(self, limit: int = 30) -> list[dict[str, Any]]:
        return self._json("GET", f"/api/runs?limit={int(limit)}")["runs"]

    def run(self, run_id: str) -> dict[str, Any]:
        return self._json("GET", f"/api/runs/{quote(run_id, safe='')}")

    def trace(self, run_id: str) -> dict[str, Any]:
        return self._json("GET", f"/api/oir/trace/{quote(run_id, safe='')}")

    def prompts(self, run_id: str) -> dict[str, Any]:
        return self._json("GET", f"/api/prompts/{quote(run_id, safe='')}")

    def packages(self) -> list[dict[str, Any]]:
        return self._json("GET", "/api/packages")["packages"]

    def chat(self, run_id: str, content: str, *, language: str = "en") -> dict[str, Any]:
        body = json.dumps({"content": content, "language": language}).encode("utf-8")
        return self._json("POST", f"/api/runs/{quote(run_id, safe='')}/chat", body, {"Content-Type": "application/json"})

    def chat_history(self, run_id: str) -> dict[str, Any]:
        return self._json("GET", f"/api/runs/{quote(run_id, safe='')}/chat")

    def clear_chat(self, run_id: str) -> dict[str, Any]:
        return self._json("DELETE", f"/api/runs/{quote(run_id, safe='')}/chat")

    def _json(self, method: str, path: str, body: bytes | None = None, headers: dict[str, str] | None = None) -> dict[str, Any]:
        request = Request(self.base_url + path, data=body, method=method, headers=headers or {})
        try:
            with urlopen(request, timeout=self.timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            payload = error.read().decode("utf-8", errors="replace")
            raise JinxiError(f"HTTP {error.code}: {payload}") from error

    @staticmethod
    def _multipart(
        image: str | os.PathLike[str],
        body_region: str,
        clinical_context: str,
        analysis_targets: list[str] | None,
        output_language: str,
    ) -> tuple[bytes, str]:
        path = Path(image)
        if not path.is_file():
            raise FileNotFoundError(path)
        boundary = f"jinxi-{uuid.uuid4().hex}"
        chunks: list[bytes] = []

        def field(name: str, value: str) -> None:
            chunks.extend([
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n".encode(),
                value.encode("utf-8"), b"\r\n",
            ])

        field("body_region", body_region)
        field("clinical_context", clinical_context)
        field("analysis_targets", json.dumps(analysis_targets or ["alignment", "fracture", "joint space", "hardware", "soft tissue"]))
        field("output_language", "zh-CN" if output_language.lower() in {"zh", "zh-cn", "chinese"} else "en")
        mime = "application/dicom" if path.suffix.lower() in {".dcm", ".dicom"} else mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        chunks.extend([
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{path.name}\"\r\nContent-Type: {mime}\r\n\r\n".encode(),
            path.read_bytes(), b"\r\n", f"--{boundary}--\r\n".encode(),
        ])
        return b"".join(chunks), f"multipart/form-data; boundary={boundary}"
