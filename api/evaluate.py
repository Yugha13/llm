import json
import sys
from functools import partial
from http.server import BaseHTTPRequestHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from clinical_notes.benchmark import run_benchmark
from clinical_notes.cloud_llm import select_with_gemini
from clinical_notes.ollama import ModelError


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

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        payload = {}
        if length > 0:
            try:
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
            except (UnicodeError, json.JSONDecodeError):
                self.send_json(400, {"error": "Send valid UTF-8 JSON."})
                return

        engine = payload.get("engine", "baseline")
        if engine not in ("baseline", "gemini"):
            self.send_json(422, {"error": "Live cloud evaluation supports baseline or gemini."})
            return

        try:
            selector = partial(select_with_gemini, api_key=payload.get("api_key")) if engine == "gemini" else None
            summary = run_benchmark(selector, engine_name=engine)
            self.send_json(200, summary)
        except ModelError as exc:
            self.send_json(503, {"error": str(exc)})
