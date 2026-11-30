import argparse
import json
from functools import partial

from clinical_notes.ollama import DEFAULT_MODEL, ModelError, select_with_ollama, validate_model_name
from clinical_notes.pipeline import ROOT, analyze


def quote_matches(item, records):
    position = int(item["document_id"][1:]) - 1
    if not 0 <= position < len(records):
        return False
    lines = records[position]["text"].splitlines()
    line = item["line"]
    return 1 <= line <= len(lines) and bool(item["quote"]) and item["quote"] in lines[line - 1]


def evaluate(selector):
    cases = json.loads((ROOT / "data" / "cases.json").read_text(encoding="utf-8"))
    true_positive = false_positive = false_negative = 0
    fact_hits = fact_total = model_events = total_events = 0
    failures = 0

    for case in cases:
        records = case["documents"]
        result = analyze(records, selector)
        predicted = {item["code"] for item in result["codes"]}
        expected = set(case["expected_codes"])
        true_positive += len(predicted & expected)
        false_positive += len(predicted - expected)
        false_negative += len(expected - predicted)

        dates_match = [event["date"] for event in result["events"]] == case["expected_dates"]
        highlights = [item for event in result["events"] for item in event["highlights"]]
        citations = highlights + [item["evidence"] for item in result["codes"]]
        sources_match = all(quote_matches(item, records) for item in citations)
        selected_text = "\n".join(item["quote"] for item in highlights).casefold()
        facts = case["key_facts"]
        hits = sum(fact.casefold() in selected_text for fact in facts)
        fact_hits += hits
        fact_total += len(facts)
        model_events += result["model_event_count"]
        total_events += len(result["events"])

        passed = predicted == expected and dates_match and sources_match
        failures += not passed
        status = "PASS" if passed else "FAIL"
        codes = ", ".join(sorted(predicted)) or "none"
        print(f"{status}  {case['name']} | codes {codes} | dates {'OK' if dates_match else 'wrong'}"
              f" | evidence {'OK' if sources_match else 'wrong'} | key facts {hits}/{len(facts)}")

    precision = true_positive / (true_positive + false_positive) if true_positive + false_positive else 0
    recall = true_positive / (true_positive + false_negative) if true_positive + false_negative else 0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0
    print(f"\n{len(cases) - failures}/{len(cases)} cases passed. Code precision {precision:.2f}, recall {recall:.2f}, F1 {f1:.2f}.")
    print(f"Timeline key facts: {fact_hits}/{fact_total}.")
    if selector:
        print(f"Events selected by Ollama: {model_events}/{total_events}.")
    return failures


def main():
    parser = argparse.ArgumentParser(description="Evaluate the demo against the bundled synthetic cases.")
    parser.add_argument("--engine", choices=("baseline", "ollama"), default="baseline")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--ollama-port", type=int, default=11434)
    args = parser.parse_args()
    try:
        selector = None
        if args.engine == "ollama":
            model = validate_model_name(args.model)
            if not 1 <= args.ollama_port <= 65535:
                raise ValueError("Use an Ollama port between 1 and 65535.")
            selector = partial(select_with_ollama, model=model, port=args.ollama_port)
        return int(evaluate(selector) > 0)
    except (ValueError, ModelError) as exc:
        parser.exit(1, f"Evaluation stopped. {exc}\n")


if __name__ == "__main__":
    raise SystemExit(main())
