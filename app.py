import argparse
import json
import os
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from clinical_notes.benchmark import run_benchmark
from clinical_notes.cloud_llm import DEFAULT_GEMINI_MODEL, select_with_gemini
from clinical_notes.ollama import DEFAULT_MODEL, ModelError, select_with_ollama, validate_model_name
from clinical_notes.pipeline import (
    CODEBOOK, KINDS, MAX_DOCUMENT_LENGTH, MAX_DOCUMENTS, MAX_TOTAL_LENGTH, ROOT, InputError, analyze,
)
from clinical_notes.rag import DATASET
from clinical_notes.storage import (
    StorageError, is_supabase_configured, list_analyses_from_supabase, save_analysis_to_supabase,
)

_env_file = ROOT / ".env"
if _env_file.exists():
    for _line in _env_file.read_text(encoding="utf-8").splitlines():
        _line = _line.strip()
        if _line and not _line.startswith("#") and "=" in _line:
            _k, _v = _line.split("=", 1)
            os.environ.setdefault(_k.strip(), _v.strip().strip('"').strip("'"))


CASES = json.loads((ROOT / "data" / "cases.json").read_text(encoding="utf-8"))
PATIENTS = json.loads((ROOT / "data" / "patients.json").read_text(encoding="utf-8"))
WARDS = json.loads((ROOT / "data" / "wards.json").read_text(encoding="utf-8"))
ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
}
MAX_BODY = 160_000


class ClinicalNotesServer(ThreadingHTTPServer):
    def __init__(self, address, handler, model, ollama_port):
        self.selector = partial(select_with_ollama, model=model, port=ollama_port)
        self.config = {
            "model": model,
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
        super().__init__(address, handler)


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(15)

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
        if self.path == "/api/config":
            self.send_json(200, self.server.config)
        elif self.path == "/api/history":
            if not is_supabase_configured():
                self.send_json(200, {"supabase_enabled": False, "items": []})
                return
            try:
                self.send_json(200, {"supabase_enabled": True, "items": list_analyses_from_supabase(limit=20)})
            except StorageError as exc:
                self.send_json(502, {"error": str(exc)})
        elif self.path in ASSETS:
            file, content_type = ASSETS[self.path]
            static_dir = ROOT / "public" if (ROOT / "public" / file).exists() else ROOT / "frontend"
            self.send_content(200, content_type, (static_dir / file).read_bytes())
        elif self.path == "/favicon.ico":
            self.send_content(204, "image/x-icon", b"")
        else:
            self.send_json(404, {"error": "Page unavailable."})

    def do_POST(self):
        if self.path == "/api/evaluate":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}
                engine = payload.get("engine", "baseline")
                if engine not in ("baseline", "ollama", "gemini"):
                    raise InputError("Choose baseline, Ollama, or Gemini.")
                if engine == "ollama":
                    selector = self.server.selector
                elif engine == "gemini":
                    selector = partial(select_with_gemini, api_key=payload.get("api_key"))
                else:
                    selector = None
                self.send_json(200, run_benchmark(selector, engine_name=engine))
            except InputError as exc:
                self.send_json(422, {"error": str(exc)})
            except ModelError as exc:
                self.send_json(503, {"error": str(exc)})
            except (ValueError, UnicodeError, json.JSONDecodeError) as exc:
                self.send_json(400, {"error": str(exc)})
            return
        if self.path == "/api/history":
            if not is_supabase_configured():
                self.send_json(200, {"saved": False, "storage": "browser"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
                saved = save_analysis_to_supabase(payload)
                self.send_json(201, {"saved": True, "storage": "supabase", "item": saved})
            except (ValueError, UnicodeError, json.JSONDecodeError, StorageError) as exc:
                self.send_json(400, {"error": str(exc)})
            return
        if self.path != "/api/analyze":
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
            if engine not in ("baseline", "ollama", "gemini"):
                raise InputError("Choose baseline, Ollama, or Gemini.")
            api_key = payload.get("api_key")
            if engine == "ollama":
                selector = self.server.selector
            elif engine == "gemini":
                selector = partial(select_with_gemini, api_key=api_key)
            else:
                selector = None
            result = analyze(payload.get("documents"), selector, engine_name=engine)
            if engine == "ollama":
                result["model"] = self.server.config["model"]
            elif engine == "gemini":
                result["model"] = DEFAULT_GEMINI_MODEL
            self.send_json(200, result)
        except (UnicodeError, json.JSONDecodeError):
            self.send_json(400, {"error": "Send valid UTF-8 JSON."})
        except InputError as exc:
            self.send_json(422, {"error": str(exc)})
        except ModelError as exc:
            self.send_json(503, {"error": str(exc)})

    def log_message(self, *_args):
        pass


def main():
    parser = argparse.ArgumentParser(description="Start the Clinical Notes Lab classroom app.")
    parser.add_argument("--port", type=int, default=8000, help="Browser port (default: 8000)")
    parser.add_argument("--model", default=DEFAULT_MODEL, help="Local Ollama model tag")
    parser.add_argument("--ollama-port", type=int, default=11434, help="Local Ollama service port")
    args = parser.parse_args()
    try:
        model = validate_model_name(args.model)
        if not 1 <= args.port <= 65535 or not 1 <= args.ollama_port <= 65535:
            raise ValueError("Use ports between 1 and 65535.")
        server = ClinicalNotesServer(("127.0.0.1", args.port), Handler, model, args.ollama_port)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    with server:
        print(f"Clinical Notes Lab · http://127.0.0.1:{args.port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
