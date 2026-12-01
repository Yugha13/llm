import json
import os
import urllib.error
import urllib.request

from .ollama import ModelError, SYSTEM_PROMPT, validated_selections

DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
DEFAULT_OPENAI_MODEL = "gpt-4o-mini"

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


def select_with_gemini(events, api_key=None, model=DEFAULT_GEMINI_MODEL):
    key = (api_key or os.environ.get("GEMINI_API_KEY") or "").strip()
    if not key:
        raise ModelError("Provide a Gemini API key in the UI or set GEMINI_API_KEY on the server.")

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
    payload = {
        "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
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
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = json.loads(resp.read(1_000_000).decode("utf-8"))
        text = raw["candidates"][0]["content"]["parts"][0]["text"]
        selections = validated_selections(json.loads(text), events)
    except urllib.error.HTTPError as exc:
        if exc.code in (400, 401, 403):
            raise ModelError("Gemini API key was rejected. Check your key and try again.") from exc
        if exc.code == 429:
            raise ModelError("Gemini API rate limit reached. Try again shortly or use the baseline.") from exc
        raise ModelError(f"Gemini API returned HTTP {exc.code}.") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise ModelError("Could not reach Gemini API. Check network connectivity or use the baseline.") from exc
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise ModelError("Gemini returned unreadable output. Try again or use the baseline.") from exc

    if not selections:
        raise ModelError("Gemini returned no usable evidence selections. Try again or use the baseline.")
    return selections


def select_with_openai(events, api_key=None, model=DEFAULT_OPENAI_MODEL):
    key = (api_key or os.environ.get("OPENAI_API_KEY") or "").strip()
    if not key:
        raise ModelError("Provide an OpenAI API key in the UI or set OPENAI_API_KEY on the server.")

    url = "https://api.openai.com/v1/chat/completions"
    payload = {
        "model": model,
        "temperature": 0,
        "max_tokens": 1200,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(_build_source_payload(events), ensure_ascii=False)},
        ],
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {key}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = json.loads(resp.read(1_000_000).decode("utf-8"))
        text = raw["choices"][0]["message"]["content"]
        selections = validated_selections(json.loads(text), events)
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            raise ModelError("OpenAI API key was rejected. Check your key and try again.") from exc
        if exc.code == 429:
            raise ModelError("OpenAI API rate limit reached. Try again shortly or use the baseline.") from exc
        raise ModelError(f"OpenAI API returned HTTP {exc.code}.") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise ModelError("Could not reach OpenAI API. Check network connectivity or use the baseline.") from exc
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise ModelError("OpenAI returned unreadable output. Try again or use the baseline.") from exc

    if not selections:
        raise ModelError("OpenAI returned no usable evidence selections. Try again or use the baseline.")
    return selections
