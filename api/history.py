import json
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from clinical_notes.storage import (
    StorageError, is_supabase_configured, list_analyses_from_supabase, save_analysis_to_supabase,
)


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

    def do_GET(self):
        if not is_supabase_configured():
            self.send_json(200, {"supabase_enabled": False, "items": []})
            return
        try:
            items = list_analyses_from_supabase(limit=20)
            self.send_json(200, {"supabase_enabled": True, "items": items})
        except StorageError as exc:
            self.send_json(502, {"error": str(exc)})

    def do_POST(self):
        if not is_supabase_configured():
            self.send_json(200, {"saved": False, "storage": "browser"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if not 1 <= length <= 200_000:
            self.send_json(400, {"error": "Invalid payload size."})
            return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            saved = save_analysis_to_supabase(payload)
            self.send_json(201, {"saved": True, "storage": "supabase", "item": saved})
        except (UnicodeError, json.JSONDecodeError):
            self.send_json(400, {"error": "Send valid UTF-8 JSON."})
        except StorageError as exc:
            self.send_json(502, {"error": str(exc)})
