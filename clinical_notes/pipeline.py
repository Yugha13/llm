import json
import re
import time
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


ALERT_PATTERN = re.compile(
    r"\b(?:flagged\s+(?:high|low)|critical|abnormal|acute\s+kidney\s+injury|sepsis|myocardial\s+infarction|"
    r"respiratory\s+failure|stroke|deep\s+vein\s+thrombosis|shortness\s+of\s+breath|chest\s+tightness)\b",
    re.IGNORECASE,
)


def extract_clinical_alerts(events):
    alerts = []
    seen = set()
    for event in events:
        for span in event.spans:
            if EXCLUDED_SECTION.search(span.section):
                continue
            match = ALERT_PATTERN.search(span.quote)
            if not match:
                continue
            key = (event.document.id, span.line, span.quote)
            if key in seen:
                continue
            seen.add(key)
            trigger = match.group(0)
            severity = "high" if re.search(r"flagged|critical|sepsis|infarction|failure|stroke", trigger, re.I) else "medium"
            alerts.append({
                "severity": severity,
                "trigger": trigger,
                "date": event.date,
                "evidence": evidence(event.document, span),
            })
    return alerts


def suggest_codes_with_audit(events):
    confirmed = {}
    excluded = {}
    ignored = []
    seen_ignored = set()

    for event in events:
        if event.document.kind == "Lab report":
            continue
        for span in event.spans:
            statement = BULLET.sub("", span.statement).rstrip(".!; ").strip()
            diagnosis = EXPLICIT_PREFIX.sub("", statement)
            if EXCLUDED_SECTION.search(span.section):
                for row in CODEBOOK:
                    for term in row["terms"]:
                        if re.search(rf"\b{re.escape(term)}\b", statement.casefold()):
                            key = (row["code"], event.document.id, span.line)
                            if key not in seen_ignored:
                                seen_ignored.add(key)
                                ignored.append({
                                    "code": row["code"],
                                    "description": row["description"],
                                    "reason": f"Ignored: non-diagnostic section ({span.section or 'history/context'})",
                                    "evidence": evidence(event.document, span),
                                })
                            break
                continue

            for row in CODEBOOK:
                code = row["code"]
                term = row["denial_term"]
                denial = rf"(?:\b(?:no (?:evidence of )?|negative for |ruled out )\b{term}\b|\b{term}\s+(?:was |is )?(?:ruled out|excluded|absent)\b)"
                if re.search(denial, statement, re.IGNORECASE):
                    excluded[code] = {
                        "code": code,
                        "description": row["description"],
                        "reason": f"Suppressed: explicitly ruled out / denied in {event.document.kind}",
                        "evidence": evidence(event.document, span),
                    }

            is_diagnostic = bool(DIAGNOSIS_SECTION.search(span.section)) or (diagnosis != statement)
            if not is_diagnostic:
                continue

            clauses = [c.strip() for c in re.split(r"[,;]|\band\b", diagnosis) if c.strip()]
            candidates = [diagnosis] + clauses

            matched_codes_for_span = set()
            for cand in candidates:
                cand_clean = BULLET.sub("", cand).rstrip(".!; ").strip()
                if UNCONFIRMED_PREFIX.search(cand_clean):
                    for row in CODEBOOK:
                        for term in row["terms"]:
                            if re.search(rf"\b{re.escape(term)}\b", cand_clean.casefold()):
                                key = (row["code"], event.document.id, span.line)
                                if key not in seen_ignored:
                                    seen_ignored.add(key)
                                    ignored.append({
                                        "code": row["code"],
                                        "description": row["description"],
                                        "reason": "Ignored: uncertain / differential diagnosis",
                                        "evidence": evidence(event.document, span),
                                    })
                                break
                    continue
                cand_lower = cand_clean.casefold()
                for row in CODEBOOK:
                    code = row["code"]
                    if code == "E11.9" and (
                        re.search(r"\bwith (?:a )?complications?\b", cand_lower)
                        or re.search(r"\b(?:type\s*1|type\s*i|insulin[- ]dependent|gestational)\b", cand_lower)
                    ):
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
                    source_ctx = f"{span.section.title()} section" if span.section else "Explicit diagnostic statement"
                    confirmed[code] = (priority, {
                        "code": code,
                        "description": row["description"],
                        "rationale": f"Confirmed in {event.document.kind} ({source_ctx})",
                        "evidence": evidence(event.document, span),
                    })

    final_codes = [confirmed[code][1] for code in sorted(confirmed.keys() - excluded.keys())]
    suppressed = [excluded[code] for code in sorted(excluded.keys())] + ignored
    return final_codes, suppressed


def suggest_codes(events):
    codes, _ = suggest_codes_with_audit(events)
    return codes


def analyze(records, selector=None, engine_name=None):
    from .rag import retrieve_similar_cases

    t0 = time.perf_counter()
    documents = parse_documents(records)
    events = build_events(documents)
    t_parse = round((time.perf_counter() - t0) * 1000, 2)

    t_rag0 = time.perf_counter()
    query_text = " ".join(doc.text for doc in documents)
    rag_context = retrieve_similar_cases(query_text, top_k=3)
    t_rag = round((time.perf_counter() - t_rag0) * 1000, 2)

    t1 = time.perf_counter()
    selections = selector(events) if selector else {}
    t_select = round((time.perf_counter() - t1) * 1000, 2)

    t2 = time.perf_counter()
    codes, suppressed = suggest_codes_with_audit(events)
    alerts = extract_clinical_alerts(events)
    t_audit = round((time.perf_counter() - t2) * 1000, 2)

    resolved_engine = engine_name or ("ollama" if selector else "baseline")
    total_spans = sum(len(event.spans) for event in events)
    dated_count = sum(1 for event in events if event.date)

    agent_trace = [
        {
            "agent": "Temporal & ConText Parser Agent",
            "status": "completed",
            "duration_ms": t_parse,
            "summary": f"Parsed {len(documents)} doc(s) into {len(events)} chronological event(s) ({dated_count} dated) and {total_spans} verifiable spans.",
        },
        {
            "agent": "TF-IDF Dataset Retriever (RAG) Agent",
            "status": "completed",
            "duration_ms": t_rag,
            "summary": f"Retrieved {len(rag_context)} similar annotated case(s) from the clinical training dataset for few-shot grounding.",
        },
        {
            "agent": "Evidence Selector Agent",
            "status": "completed",
            "duration_ms": t_select,
            "summary": (
                f"Selected highlights via {resolved_engine} ({len(selections)}/{len(events)} model-selected, "
                f"{len(events) - len(selections)} baseline)."
                if selector
                else f"Selected top extractive highlights for {len(events)} event(s) using deterministic clinical salience."
            ),
        },
        {
            "agent": "ICD-10-CM Coding & Safety Auditor Agent",
            "status": "completed",
            "duration_ms": t_audit,
            "summary": f"Confirmed {len(codes)} ICD-10-CM code(s), suppressed {len(suppressed)} non-diagnostic/denied mention(s), flagged {len(alerts)} clinical alert(s).",
        },
    ]

    return {
        "engine": resolved_engine,
        "document_count": len(documents),
        "model_event_count": len(selections),
        "events": [
            {
                "id": event.id, "date": event.date, "kind": event.document.kind,
                "title": event.document.title,
                "selected_by": resolved_engine if event.id in selections else "baseline",
                "highlights": [evidence(event.document, span) for span in (
                    selections[event.id] if event.id in selections else baseline_highlights(event)
                )],
            }
            for event in events
        ],
        "codes": codes,
        "suppressed": suppressed,
        "alerts": alerts,
        "rag_context": rag_context,
        "agent_trace": agent_trace,
    }
