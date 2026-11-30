# Automated Medical Record Summarization and Clinical Coding

Clinical Notes Lab is a local application for an LLM class. It takes synthetic physician notes, discharge summaries, and lab reports and produces a dated, extractive timeline alongside suggested U.S. ICD-10-CM diagnosis codes. A source viewer displays the original text and line numbers for each excerpt. The results can be exported as JSON.

## Run the app

Use Python 3.10 or newer. The app has no Python package dependencies.

```sh
python3 app.py
```

Open [Clinical Notes Lab](http://127.0.0.1:8000). The pneumonia example runs automatically with the baseline. To enter a custom case, choose **Start a blank case**, then paste text or upload a UTF-8 `.txt` file. Set each document's type and optionally supply its date. Lines such as `2026-11-06`, `Date: 2026-11-06`, and `Collection date: 2026-11-06` also date the text that follows. The app lists undated sections after dated sections.

### Enable the LLM

Install [Ollama](https://ollama.com/download) if needed. If its local service is stopped, run `ollama serve` in a separate terminal. Then pull the default model:

```sh
ollama pull qwen2.5:1.5b
```

Select **Local LLM via Ollama** and click **Run analysis**. The model runs locally and needs no API key. To use another installed model, start the app with `python3 app.py --model MODEL:TAG`. The page reports how many events used the model and labels any event that used the baseline after an incomplete response.

## How it works

1. Python groups source text by document and explicit date, assigns IDs to excerpts, and sorts the events chronologically. A case supports up to six documents, each with up to 5,000 characters, and up to 12,000 characters in total.
2. Fixed rules or the local LLM select up to three excerpts per event. Ollama receives a structured request and returns excerpt IDs. The app checks those IDs against the event before displaying the original wording. [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)
3. A separate rules pass matches explicitly documented diagnoses against eight verified ICD-10-CM entries. It uses the same rules in both modes. The demo skips lab reports for coding, recognizes selected phrases for uncertainty and history, and can suppress a previously matched condition when the record explicitly rules it out. [CMS FY 2027 code descriptions](https://www.cms.gov/files/zip/2027-code-descriptions-tabular-order.zip), [FY 2027 coding guidelines](https://www.cms.gov/files/document/fy-2027-icd-10-cm-coding-guidelines.pdf)

The coding catalog and the phrase patterns are in `data/icd10cm.json` and `clinical_notes/pipeline.py`. The catalog is intentionally small and the date and diagnosis patterns cover common text forms used in the classroom cases. Suggested codes need human review. Use synthetic records for the demo.

## Present it in class

1. Open **Pneumonia admission** and show how the app places admission, lab results, and discharge into date order even though the source records arrived out of order. Open a timeline source to show the exact excerpt and original note.
2. Open **ICD-10-CM codes** and show the evidence behind **I10** and **J18.9**. Run **Lab results only** to show that the measurements appear in the timeline while the code list is empty.
3. Run the same case using Ollama and compare which clinical details each mode keeps. The code results are shared by design, so the model comparison concerns timeline coverage.

## Evaluate

```sh
python3 -m unittest discover -s tests -v
python3 evaluate.py
python3 evaluate.py --engine ollama
```

The evaluator checks the code set, exact event order, and whether every quoted excerpt appears on its cited source line. It also reports micro-averaged code precision, recall, and F1 plus how many hand-labeled key facts appear in the selected timeline excerpts. The four synthetic cases are a classroom benchmark. A larger independent dataset would be needed to estimate performance outside these examples.

| Engine | Cases passing code, date, and citation checks | Timeline key facts |
| --- | ---: | ---: |
| Rule-based baseline | 4/4 | 15/16 |
| Ollama `qwen2.5:1.5b` | 4/4 | 12/16 |

Ollama selected highlights for all 10 events in this run. Use the difference in key fact counts to discuss how excerpt selection affects summary completeness.
