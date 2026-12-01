import json
import math
import re
from collections import Counter

from .pipeline import ROOT

DATASET = json.loads((ROOT / "data" / "clinical_dataset.json").read_text(encoding="utf-8"))
TOKEN_RE = re.compile(r"[a-z0-9]+")


def _tokenize(text):
    return TOKEN_RE.findall(text.lower())


def _tfidf_vectors(docs_tokens):
    df = Counter()
    for tokens in docs_tokens:
        df.update(set(tokens))
    n_docs = len(docs_tokens)
    vectors = []
    for tokens in docs_tokens:
        tf = Counter(tokens)
        vec = {}
        for term, count in tf.items():
            idf = math.log((n_docs + 1) / (df[term] + 1)) + 1.0
            vec[term] = (1.0 + math.log(count)) * idf
        norm = math.sqrt(sum(v * v for v in vec.values())) or 1.0
        vectors.append({k: v / norm for k, v in vec.items()})
    return vectors


def _cosine(a, b):
    if len(a) > len(b):
        a, b = b, a
    return sum(val * b.get(term, 0.0) for term, val in a.items())


def retrieve_similar_cases(query_text, top_k=3):
    if not query_text or not DATASET:
        return []
    corpus = [_tokenize(item["text"] + " " + item["title"] + " " + item["specialty"]) for item in DATASET]
    query_tokens = _tokenize(query_text)
    if not query_tokens:
        return []
    vectors = _tfidf_vectors(corpus + [query_tokens])
    query_vec = vectors[-1]
    scored = []
    for idx, item in enumerate(DATASET):
        score = _cosine(vectors[idx], query_vec)
        if score > 0:
            scored.append((score, item))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [
        {
            "id": item["id"],
            "title": item["title"],
            "specialty": item["specialty"],
            "source": item["source"],
            "similarity": round(score, 3),
            "gold_codes": item["gold_codes"],
            "guideline_note": item["guideline_note"],
            "key_facts": item["key_facts"],
        }
        for score, item in scored[:top_k]
    ]


def format_few_shot_context(retrieved_cases):
    if not retrieved_cases:
        return ""
    lines = ["Retrieved clinical dataset examples for grounding (follow these patterns):"]
    for case in retrieved_cases:
        codes = ", ".join(case["gold_codes"]) if case["gold_codes"] else "none"
        facts = ", ".join(case["key_facts"])
        lines.append(
            f"- [{case['id']} · {case['specialty']}] {case['title']} | "
            f"Key facts: {facts} | Gold codes: {codes} | Rule: {case['guideline_note']}"
        )
    return "\n".join(lines)
