import json
import re
from dataclasses import dataclass
from datetime import date
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
KINDS = ("Physician note", "Lab report", "Discharge summary")
MAX_DOCUMENTS = 6
MAX_DOCUMENT_LENGTH = 5000
MAX_TOTAL_LENGTH = 12000
MAX_EVENTS = 16
MAX_SPANS = 180
MAX_HIGHLIGHTS = 3

DATE_HEADER = re.compile(
    r"^(?:(?:date|note date|encounter date|(?:admission|discharge|collection)(?: date)?|"
    r"(?:collected|reported)(?: on)?)[ \t]*:[ \t]*|on[ \t]+)?"
    r"(?P<date>\d{4}-\d{2}-\d{2})(?=$|[ \t,:–—])"
    r"[ \t]*(?P<delimiter>[:–—-]|,(?!\d))?[ \t]*(?P<body>.*)$", re.IGNORECASE,
)
SECTION_HEADER = re.compile(
    r"^(?P<heading>assessment(?:\s*(?:and|&)\s*plan|\s*/\s*plan)?|(?:discharge |final |"
    r"admitting |principal |secondary |confirmed |active )?diagnos(?:is|es)|"
    r"(?:active )?problem list|family history|social history|past medical history|"
    r"medical history|history of present illness|history|differential(?: diagnosis)?|"
    r"plan|course|hospital course|disposition|follow-up|medications|"
    r"findings|results|reason for visit|patient instructions)\s*:\s*(?P<body>.*)$", re.IGNORECASE,
)
DIAGNOSIS_SECTION = re.compile(r"assessment|diagnos|problem list")
EXCLUDED_SECTION = re.compile(r"history|differential|instructions|medications")
EXPLICIT_PREFIX = re.compile(
    r"^(?:(?:the )?patient (?:was |is )?diagnosed with|diagnosed with|"
    r"(?:final |confirmed )?diagnosis (?:is|was)|confirmed)\s+", re.IGNORECASE,
)
BULLET = re.compile(r"^(?:[-*•]|\d+[.)])\s+")
SENTENCE_END = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9])|(?<=;)\s+")
SALIENT = re.compile(
    r"\b(?:presented|admitted|started|treated|improved|discharg\w*|follow-up|"
    r"follow up|creatinine|hemoglobin|ferritin|culture|glucose|assessment|diagnos\w*|flagged)\b",
    re.IGNORECASE,
)
CODEBOOK = json.loads((ROOT / "data" / "icd10cm.json").read_text(encoding="utf-8"))


class InputError(ValueError):
    """The submitted records cannot be analyzed as provided."""


@dataclass(frozen=True)
class Document:
    id: str
    title: str
    kind: str
    date: str | None
    text: str


@dataclass(frozen=True)
class Span:
    id: str
    quote: str
    line: int
    section: str
    statement: str


@dataclass
class Event:
    id: str
    document: Document
    date: str | None
    spans: list[Span]


def parse_documents(records):
    if not isinstance(records, list) or not 1 <= len(records) <= MAX_DOCUMENTS:
        raise InputError(f"Provide between 1 and {MAX_DOCUMENTS} documents.")

    documents = []
    for number, record in enumerate(records, 1):
        if not isinstance(record, dict):
            raise InputError(f"Record {number} must contain a document type and text.")

        kind = record.get("kind")
        if kind not in KINDS:
            raise InputError(f"Choose a supported document type for record {number}.")

        title = record.get("title", "")
        text = record.get("text")
        raw_date = record.get("date", "")
        if not isinstance(title, str) or len(title) > 100:
            raise InputError(f"Use a title of at most 100 characters for record {number}.")
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_DOCUMENT_LENGTH:
            raise InputError(f"Enter between 1 and {MAX_DOCUMENT_LENGTH:,} characters in record {number}.")
        if raw_date not in ("", None) and (
            not isinstance(raw_date, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_date)
            or not iso_date(raw_date)
        ):
            raise InputError(f"Use a valid YYYY-MM-DD date for record {number}.")

        documents.append(Document(f"D{number}", title.strip() or kind, kind, raw_date or None, text))

    if sum(len(document.text) for document in documents) > MAX_TOTAL_LENGTH:
        raise InputError(f"Keep the combined record text under {MAX_TOTAL_LENGTH:,} characters.")
    return documents


def iso_date(value):
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        return None


def build_events(documents):
    events = []
    span_number = 0
    for document in documents:
        current_date = document.date
        section = ""
        spans = []
        for line_number, raw_line in enumerate(document.text.splitlines(), 1):
            line = raw_line.strip()
            dated = DATE_HEADER.match(line)
            if dated and iso_date(dated["date"]):
                if spans and dated["date"] != current_date:
                    events.append(Event(f"E{len(events) + 1}", document, current_date, spans))
                    spans = []
                current_date = dated["date"]
                if not spans:
                    section = ""
                line = dated["body"].strip()
            if not line:
                continue

            heading = SECTION_HEADER.match(line)
            if heading:
                section = heading["heading"].lower()
                if not heading["body"]:
                    continue

            body_start = heading.start("body") if heading else 0
            bullet = BULLET.match(line[body_start:])
            split_start = body_start + (bullet.end() if bullet else 0)
            sentences = SENTENCE_END.split(line[split_start:])
            sentences[0] = line[:split_start] + sentences[0]
            for index, sentence in enumerate(sentences):
                quote = sentence.strip()
                statement = quote[body_start:] if index == 0 else quote
                span_number += 1
                spans.append(Span(f"S{span_number}", quote, line_number, section, statement.strip()))

        if spans:
            events.append(Event(f"E{len(events) + 1}", document, current_date, spans))

    if not events:
        raise InputError("Add clinical text beyond dates and section headings.")
    if len(events) > MAX_EVENTS or span_number > MAX_SPANS:
        raise InputError(f"Use at most {MAX_EVENTS} dated sections and {MAX_SPANS} sentences or lines per case.")
    return sorted(events, key=lambda event: (event.date is None, event.date or ""))


def baseline_highlights(event):
    unique = list({span.quote: span for span in reversed(event.spans)}.values())
    unique.sort(key=lambda span: (span.line, int(span.id[1:])))
    ranked = sorted(unique, key=lambda span: (
        bool(EXCLUDED_SECTION.search(span.section)),
        not bool(SALIENT.search(span.quote)),
        not bool(DIAGNOSIS_SECTION.search(span.section)),
    ))
    highlights = {span.id for span in ranked[:MAX_HIGHLIGHTS]}
    return [span for span in unique if span.id in highlights]


UNCONFIRMED_PREFIX = re.compile(
    r"\b(?:differential|possible|probable|suspected|questionable|rule\s*out|r/o|eval(?:uate)?\s*(?:for|of)?)\b",
    re.IGNORECASE,
)


def evidence(document, span):
    return {"document_id": document.id, "title": document.title, "line": span.line, "quote": span.quote}


def suggest_codes(events):
    confirmed = {}
    excluded = set()
    for event in events:
        if event.document.kind == "Lab report":
            continue
        for span in event.spans:
            if EXCLUDED_SECTION.search(span.section):
                continue
            statement = BULLET.sub("", span.statement).rstrip(".!; ").strip()
            diagnosis = EXPLICIT_PREFIX.sub("", statement)
            for row in CODEBOOK:
                code = row["code"]
                term = row["denial_term"]
                denial = rf"(?:\b(?:no (?:evidence of )?|negative for |ruled out )\b{term}\b|\b{term}\s+(?:was |is )?(?:ruled out|excluded|absent)\b)"
                if re.search(denial, statement, re.IGNORECASE):
                    excluded.add(code)

            is_diagnostic = bool(DIAGNOSIS_SECTION.search(span.section)) or (diagnosis != statement)
            if not is_diagnostic:
                continue

            clauses = [c.strip() for c in re.split(r"[,;]|\band\b", diagnosis) if c.strip()]
            candidates = [diagnosis] + clauses

            matched_codes_for_span = set()
            for cand in candidates:
                cand_clean = BULLET.sub("", cand).rstrip(".!; ").strip()
                if UNCONFIRMED_PREFIX.search(cand_clean):
                    continue
                cand_lower = cand_clean.casefold()
                for row in CODEBOOK:
                    code = row["code"]
                    if code == "E11.9" and re.search(r"\bwith (?:a )?complications?\b", cand_lower):
                        continue
                    if code == "K21.9" and re.search(r"\bwith esophagitis\b", cand_lower):
                        continue
                    if cand_lower in row["terms"]:
                        matched_codes_for_span.add(code)
                    else:
                        for term in row["terms"]:
                            if re.search(rf"\b{re.escape(term)}\b", cand_lower):
                                matched_codes_for_span.add(code)
                                break

            if "D50.9" in matched_codes_for_span and "D64.9" in matched_codes_for_span:
                matched_codes_for_span.remove("D64.9")

            for code in matched_codes_for_span:
                row = next(r for r in CODEBOOK if r["code"] == code)
                priority = (event.date or "", event.document.kind == "Discharge summary")
                if code not in confirmed or priority > confirmed[code][0]:
                    confirmed[code] = (priority, {
                        "code": code, "description": row["description"],
                        "evidence": evidence(event.document, span),
                    })
    return [confirmed[code][1] for code in sorted(confirmed.keys() - excluded)]


def analyze(records, selector=None):
    documents = parse_documents(records)
    events = build_events(documents)
    selections = selector(events) if selector else {}
    return {
        "engine": "ollama" if selector else "baseline",
        "document_count": len(documents),
        "model_event_count": len(selections),
        "events": [
            {
                "id": event.id, "date": event.date, "kind": event.document.kind,
                "title": event.document.title, "selected_by": "ollama" if event.id in selections else "baseline",
                "highlights": [evidence(event.document, span) for span in (
                    selections[event.id] if event.id in selections else baseline_highlights(event)
                )],
            }
            for event in events
        ],
        "codes": suggest_codes(events),
    }
