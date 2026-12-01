import json
import time

from .pipeline import ROOT, analyze


def quote_matches(item, records):
    position = int(item["document_id"][1:]) - 1
    if not 0 <= position < len(records):
        return False
    lines = records[position]["text"].splitlines()
    line = item["line"]
    return 1 <= line <= len(lines) and bool(item["quote"]) and item["quote"] in lines[line - 1]


def run_benchmark(selector=None, engine_name="baseline"):
    t0 = time.perf_counter()
    cases = json.loads((ROOT / "data" / "cases.json").read_text(encoding="utf-8"))
    true_positive = false_positive = false_negative = 0
    fact_hits = fact_total = model_events = total_events = 0
    citations_ok = citations_total = 0
    failures = 0
    per_case = []

    for case in cases:
        records = case["documents"]
        result = analyze(records, selector, engine_name=engine_name)
        predicted = {item["code"] for item in result["codes"]}
        expected = set(case["expected_codes"])
        true_positive += len(predicted & expected)
        false_positive += len(predicted - expected)
        false_negative += len(expected - predicted)

        dates_match = [event["date"] for event in result["events"]] == case["expected_dates"]
        highlights = [item for event in result["events"] for item in event["highlights"]]
        citations = highlights + [item["evidence"] for item in result["codes"]]
        verified = sum(1 for item in citations if quote_matches(item, records))
        citations_ok += verified
        citations_total += len(citations)
        sources_match = verified == len(citations)

        selected_text = "\n".join(item["quote"] for item in highlights).casefold()
        facts = case["key_facts"]
        hits = sum(fact.casefold() in selected_text for fact in facts)
        fact_hits += hits
        fact_total += len(facts)
        model_events += result["model_event_count"]
        total_events += len(result["events"])

        passed = predicted == expected and dates_match and sources_match
        failures += not passed
        per_case.append({
            "id": case["id"],
            "name": case["name"],
            "passed": passed,
            "predicted_codes": sorted(predicted),
            "expected_codes": sorted(expected),
            "dates_ok": dates_match,
            "evidence_ok": sources_match,
            "citations_verified": verified,
            "citations_total": len(citations),
            "fact_hits": hits,
            "fact_total": len(facts),
        })

    precision = true_positive / (true_positive + false_positive) if true_positive + false_positive else 0.0
    recall = true_positive / (true_positive + false_negative) if true_positive + false_negative else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    runtime_ms = round((time.perf_counter() - t0) * 1000, 1)

    return {
        "engine": engine_name,
        "cases_passed": len(cases) - failures,
        "total_cases": len(cases),
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
        "citations_verified": citations_ok,
        "citations_total": citations_total,
        "fact_hits": fact_hits,
        "fact_total": fact_total,
        "fact_recall": round(fact_hits / fact_total, 4) if fact_total else 0.0,
        "model_events": model_events,
        "total_events": total_events,
        "runtime_ms": runtime_ms,
        "per_case": per_case,
    }
