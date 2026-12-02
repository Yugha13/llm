import json
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from clinical_notes.cloud_llm import DEFAULT_GEMINI_MODEL
from clinical_notes.ollama import DEFAULT_MODEL
from clinical_notes.pipeline import (
    CODEBOOK, KINDS, MAX_DOCUMENT_LENGTH, MAX_DOCUMENTS, MAX_TOTAL_LENGTH,
)
from clinical_notes.rag import DATASET
from clinical_notes.storage import is_supabase_configured

CASES = json.loads((ROOT / "data" / "cases.json").read_text(encoding="utf-8"))
PATIENTS = json.loads((ROOT / "data" / "patients.json").read_text(encoding="utf-8"))
WARDS = json.loads((ROOT / "data" / "wards.json").read_text(encoding="utf-8"))
CONFIG = {
    "model": DEFAULT_MODEL,
    "cloud_models": {"gemini": DEFAULT_GEMINI_MODEL},
    "supabase_enabled": is_supabase_configured(),
    "kinds": KINDS,
    "limits": {"documents": MAX_DOCUMENTS, "characters": MAX_DOCUMENT_LENGTH, "total": MAX_TOTAL_LENGTH},
    "cases": [{key: item[key] for key in ("id", "name", "description", "documents")} for item in CASES],
    "catalog": [{key: row[key] for key in ("code", "description")} for row in CODEBOOK],
    "dataset": DATASET,
    "patients": PATIENTS,
    "wards": WARDS,
}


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
        self.send_json(200, CONFIG)
