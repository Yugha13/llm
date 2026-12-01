import json
import unittest

from clinical_notes.ollama import ModelError, validate_model_name, validated_selections
from clinical_notes.pipeline import CODEBOOK, ROOT, InputError, analyze, build_events, parse_documents


def record(text, kind="Physician note", date="", title=""):
    return {"kind": kind, "date": date, "title": title, "text": text}


class PipelineTest(unittest.TestCase):
    def test_example_dates_and_codes(self):
        cases = json.loads((ROOT / "data" / "cases.json").read_text(encoding="utf-8"))
        for case in cases:
            with self.subTest(case=case["name"]):
                result = analyze(case["documents"])
                self.assertEqual([event["date"] for event in result["events"]], case["expected_dates"])
                self.assertEqual([item["code"] for item in result["codes"]], case["expected_codes"])
                for citation in [item["evidence"] for item in result["codes"]] + [
                    item for event in result["events"] for item in event["highlights"]
                ]:
                    source = case["documents"][int(citation["document_id"][1:]) - 1]["text"]
                    self.assertIn(citation["quote"], source.splitlines()[citation["line"] - 1])

    def test_date_headers_inline_dates_and_undated_notes(self):
        result = analyze([
            record("Patient called for an appointment."),
            record("On 2026-11-08, Presented for follow-up.\nDate: 2026-11-02\nPresented for intake."),
            record("Repeat testing was ordered.", date="2026-11-04"),
        ])
        self.assertEqual([event["date"] for event in result["events"]], ["2026-11-02", "2026-11-04", "2026-11-08", None])
        self.assertEqual(result["events"][2]["highlights"][0]["quote"], "Presented for follow-up.")

    def test_arbitrary_dates_inside_clinical_sentences_do_not_split_events(self):
        result = analyze([record("Presented on 2026-10-13.\nFollow-up scheduled for 2026-10-30.", date="2026-10-14")])
        self.assertEqual([event["date"] for event in result["events"]], ["2026-10-14"])

    def test_recognizes_every_catalog_description(self):
        text = "Final diagnoses:\n" + "\n".join(f"- {row['description']}." for row in CODEBOOK)
        result = analyze([record(text, "Discharge summary")])
        self.assertEqual([item["code"] for item in result["codes"]], [row["code"] for row in CODEBOOK])

    def test_does_not_code_the_same_term_in_a_non_diagnostic_context(self):
        result = analyze([
            record("Family history: Iron deficiency anemia.\nDifferential diagnosis: Acute kidney injury.\n"
                   "Assessment: Possible pneumonia, unspecified organism.\nType 2 diabetes mellitus with a complication."),
            record("Diagnosis: Hyperlipidemia, unspecified.", "Lab report"),
        ])
        self.assertEqual(result["codes"], [])

    def test_suppresses_earlier_match_if_an_explicit_denial_is_present(self):
        result = analyze([
            record("Assessment: Pneumonia, unspecified organism.", date="2026-11-08"),
            record("Pneumonia was ruled out.", "Discharge summary", "2026-11-09"),
        ])
        self.assertEqual(result["codes"], [])

    def test_deduplicates_codes_using_discharge_evidence_on_the_same_date(self):
        result = analyze([
            record("Diagnosis: Essential hypertension.", date="2026-11-09"),
            record("Final diagnosis: Essential hypertension.", "Discharge summary", "2026-11-09"),
        ])
        self.assertEqual(len(result["codes"]), 1)
        self.assertEqual(result["codes"][0]["evidence"]["document_id"], "D2")

    def test_numbered_diagnoses_remain_complete_source_quotes(self):
        text = "Assessment: 1. Essential hypertension.\n2. Type 2 diabetes mellitus without complications."
        result = analyze([record(text)])
        self.assertEqual([item["quote"] for item in result["events"][0]["highlights"]], text.splitlines())
        self.assertEqual([item["code"] for item in result["codes"]], ["E11.9", "I10"])

    def test_invalid_inputs_are_rejected(self):
        for input_records in ([], [record(" ")], [record("Finding", date="2026-02-30")],
                              [record("Finding", kind="Other")], [record("Date: 2026-11-13\nAssessment:")]):
            with self.subTest(input_records=input_records), self.assertRaises(InputError):
                analyze(input_records)

    def test_type1_diabetes_is_not_coded_as_type2_and_audit_trace_is_present(self):
        result = analyze([
            record("Assessment: Type 1 diabetes mellitus.\nCreatinine: 1.9 mg/dL (flagged high).", date="2026-11-20"),
            record("Pneumonia was ruled out.", "Discharge summary", "2026-11-21"),
        ])
        self.assertEqual(result["codes"], [])
        self.assertEqual(len(result["agent_trace"]), 4)
        self.assertTrue(len(result["rag_context"]) > 0)
        self.assertTrue(any(item["trigger"].lower() == "flagged high" for item in result["alerts"]))
        self.assertTrue(any(item["code"] == "J18.9" for item in result["suppressed"]))


class ModelSelectionTest(unittest.TestCase):
    def setUp(self):
        self.records = [record("Two notes. The first note continues.", date="2026-11-02"),
                        record("Second source.", date="2026-11-03")]
        self.events = build_events(parse_documents(self.records))

    def test_cross_record_citation_uses_baseline_for_the_affected_event(self):
        response = {"events": [{"event_id": "E1", "evidence_ids": ["S2"]},
                               {"event_id": "E2", "evidence_ids": ["S1"]}]}
        result = analyze(self.records, lambda events: validated_selections(response, events))
        self.assertEqual(result["model_event_count"], 1)
        self.assertEqual(result["events"][0]["highlights"][0]["quote"], "The first note continues.")
        self.assertEqual(result["events"][1]["selected_by"], "baseline")

    def test_rejects_duplicate_event_and_duplicate_evidence(self):
        response = {"events": [{"event_id": "E1", "evidence_ids": ["S1"]},
                               {"event_id": "E1", "evidence_ids": ["S2"]},
                               {"event_id": "E2", "evidence_ids": ["S3", "S3"]}]}
        self.assertEqual(validated_selections(response, self.events), {})

    def test_rejects_invalid_output_shape_and_cloud_model(self):
        with self.assertRaises(ModelError):
            validated_selections({"events": "unstructured text"}, self.events)
        with self.assertRaises(ValueError):
            validate_model_name("model:variant-cloud")
