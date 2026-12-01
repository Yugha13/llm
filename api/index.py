import json
import sys
from functools import partial
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from clinical_notes.cloud_llm import (
    DEFAULT_GEMINI_MODEL, DEFAULT_OPENAI_MODEL, select_with_gemini, select_with_openai,
)
from clinical_notes.ollama import DEFAULT_MODEL, ModelError
from clinical_notes.pipeline import (
    CODEBOOK, KINDS, MAX_DOCUMENT_LENGTH, MAX_DOCUMENTS, MAX_TOTAL_LENGTH, InputError, analyze,
)

CASES = json.loads((ROOT / "data" / "cases.json").read_text(encoding="utf-8"))
CONFIG = {
    "model": DEFAULT_MODEL,
    "cloud_models": {"gemini": DEFAULT_GEMINI_MODEL, "openai": DEFAULT_OPENAI_MODEL},
    "kinds": KINDS,
    "limits": {"documents": MAX_DOCUMENTS, "characters": MAX_DOCUMENT_LENGTH, "total": MAX_TOTAL_LENGTH},
    "cases": [{key: item[key] for key in ("id", "name", "description", "documents")} for item in CASES],
    "catalog": [{key: row[key] for key in ("code", "description")} for row in CODEBOOK],
}
MAX_BODY = 160_000


class handler(BaseHTTPRequestHandler):
    def send_content(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status, value):
        self.send_content(status, "application/json; charset=utf-8", json.dumps(value, ensure_ascii=False).encode())

    def do_HEAD(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/")
        if path in ("/api/config", "/config", "/api"):
            self.send_json(200, CONFIG)
        else:
            self.send_json(404, {"error": "Page unavailable."})

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/")
        if path not in ("/api/analyze", "/analyze"):
            self.send_json(404, {"error": "Page unavailable."})
            return
        if self.headers.get_content_type() != "application/json":
            self.send_json(415, {"error": "Send an application/json request."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if not 1 <= length <= MAX_BODY:
            self.send_json(400 if length <= 0 else 413, {"error": "Provide a JSON request within the request size limit."})
            return

        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(payload, dict):
                raise InputError("Provide an object with an engine and documents.")
            engine = payload.get("engine", "baseline")
            if engine not in ("baseline", "ollama", "gemini", "openai"):
                raise InputError("Choose baseline, Ollama, Gemini, or OpenAI.")
            if engine == "ollama":
                raise ModelError("Ollama is a local LLM service and is not reachable in the cloud deployment. Please use Gemini, OpenAI, or the baseline engine.")
            api_key = payload.get("api_key")
            if engine == "gemini":
                selector = partial(select_with_gemini, api_key=api_key)
            elif engine == "openai":
                selector = partial(select_with_openai, api_key=api_key)
            else:
                selector = None
            result = analyze(payload.get("documents"), selector, engine_name=engine)
            if engine == "gemini":
                result["model"] = DEFAULT_GEMINI_MODEL
            elif engine == "openai":
                result["model"] = DEFAULT_OPENAI_MODEL
            self.send_json(200, result)
        except (UnicodeError, json.JSONDecodeError):
            self.send_json(400, {"error": "Send valid UTF-8 JSON."})
        except InputError as exc:
            self.send_json(422, {"error": str(exc)})
        except ModelError as exc:
            self.send_json(503, {"error": str(exc)})
