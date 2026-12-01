import json
import os
import urllib.error
import urllib.request

from .ollama import ModelError, SYSTEM_PROMPT, validated_selections
from .rag import format_few_shot_context, retrieve_similar_cases

DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite"
GEMINI_MODELS = ("gemini-3.1-flash-lite", "gemini-3.8-flash", "gemini-flash-latest")

GEMINI_SCHEMA = {
    "type": "OBJECT",
    "required": ["events"],
    "properties": {
        "events": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["event_id", "evidence_ids"],
                "properties": {
                    "event_id": {"type": "STRING"},
                    "evidence_ids": {
                        "type": "ARRAY",
                        "items": {"type": "STRING"},
                    },
                },
            },
        },
    },
}


def _build_source_payload(events):
    return [
        {
            "event_id": event.id,
            "date": event.date,
            "kind": event.document.kind,
            "evidence": {span.id: span.quote for span in event.spans},
        }
        for event in events
    ]


def _call_gemini(events, key, model):
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
    query_text = " ".join(span.quote for event in events for span in event.spans)
    rag_examples = format_few_shot_context(retrieve_similar_cases(query_text, top_k=3))
    system_text = f"{SYSTEM_PROMPT}\n\n{rag_examples}" if rag_examples else SYSTEM_PROMPT
    payload = {
        "systemInstruction": {"parts": [{"text": system_text}]},
        "contents": [
            {"role": "user", "parts": [{"text": json.dumps(_build_source_payload(events), ensure_ascii=False)}]}
        ],
        "generationConfig": {
            "temperature": 0,
            "maxOutputTokens": 1200,
            "responseMimeType": "application/json",
            "responseSchema": GEMINI_SCHEMA,
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = json.loads(resp.read(1_000_000).decode("utf-8"))
    text = raw["candidates"][0]["content"]["parts"][0]["text"]
    return validated_selections(json.loads(text), events)


def select_with_gemini(events, api_key=None, model=DEFAULT_GEMINI_MODEL):
    key = (api_key or os.environ.get("GEMINI_API_KEY") or "").strip()
    if not key:
        raise ModelError("Provide a Gemini API key in the UI or set GEMINI_API_KEY on the server.")

    candidates = [model] + [m for m in GEMINI_MODELS if m != model]
    last_error = None
    selections = None

    for candidate in candidates:
        try:
            selections = _call_gemini(events, key, candidate)
            break
        except urllib.error.HTTPError as exc:
            if exc.code in (400, 401, 403):
                raise ModelError("Gemini API key was rejected. Check your key and try again.") from exc
            if exc.code == 429:
                raise ModelError("Gemini API rate limit reached. Try again shortly or use the baseline.") from exc
            if exc.code in (404, 503):
                last_error = exc
                continue
            raise ModelError(f"Gemini API returned HTTP {exc.code}.") from exc
        except (urllib.error.URLError, TimeoutError) as exc:
            raise ModelError("Could not reach Gemini API. Check network connectivity or use the baseline.") from exc
        except (ValueError, KeyError, IndexError, TypeError) as exc:
            raise ModelError("Gemini returned unreadable output. Try again or use the baseline.") from exc

    if selections is None:
        raise ModelError("Gemini service is temporarily unavailable. Please try again or use the baseline.") from last_error
    if not selections:
        raise ModelError("Gemini returned no usable evidence selections. Try again or use the baseline.")
    return selections
