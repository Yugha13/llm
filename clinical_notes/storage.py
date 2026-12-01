import json
import os
import urllib.error
import urllib.request


class StorageError(RuntimeError):
    """Raised when Supabase persistence fails."""


def supabase_config():
    url = (os.environ.get("SUPABASE_URL") or "").strip().rstrip("/")
    if url.endswith("/rest/v1"):
        url = url[:-8]
    key = (os.environ.get("SUPABASE_SERVICE_KEY") or os.environ.get("SUPABASE_ANON_KEY") or "").strip()
    return url, key


def _headers(key, extra=None):
    headers = {"apikey": key}
    if key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {key}"
    if extra:
        headers.update(extra)
    return headers


def is_supabase_configured():
    url, key = supabase_config()
    return bool(url and key)


def save_analysis_to_supabase(entry):
    url, key = supabase_config()
    if not (url and key):
        return None
    endpoint = f"{url}/rest/v1/clinical_analyses"
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(entry, ensure_ascii=False).encode("utf-8"),
        headers=_headers(key, {"Content-Type": "application/json", "Prefer": "return=representation"}),
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            rows = json.loads(resp.read(500_000).decode("utf-8"))
            return rows[0] if rows else entry
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError) as exc:
        raise StorageError(f"Could not save to Supabase: {exc}") from exc


def list_analyses_from_supabase(limit=20):
    url, key = supabase_config()
    if not (url and key):
        return []
    endpoint = f"{url}/rest/v1/clinical_analyses?select=id,created_at,case_title,engine,document_count,event_count,code_count,codes,alerts,result&order=created_at.desc&limit={int(limit)}"
    req = urllib.request.Request(
        endpoint,
        headers=_headers(key),
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read(1_000_000).decode("utf-8"))
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError) as exc:
        raise StorageError(f"Could not load from Supabase: {exc}") from exc
