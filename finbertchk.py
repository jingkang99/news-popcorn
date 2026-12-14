"""
finbert_sentiment.py — Batch sentiment classification for news headlines
using FinBERT-DeBERTa-Large.

Reads headlines from _newsdumpt.csv (columns: idns, news), classifies each
as positive (1), neutral (0), or negative (-1), and writes results to
_sentiment_results.csv with columns: news_id, sentiment.

Usage:
    python finbert_sentiment.py
    python finbert_sentiment.py --input my_file.csv --output my_results.csv
"""
import argparse
import csv
import sys
from pathlib import Path

import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer


def main():
    parser = argparse.ArgumentParser(description="FinBERT sentiment classification")
    parser.add_argument("--input", default="_newsdumpt.csv", help="Input CSV (idns, news)")
    parser.add_argument("--output", default="_sentiment_results.csv", help="Output CSV (news_id, sentiment)")
    parser.add_argument("--model", default="9mark9/finbert-deberta-large-sentiment", help="HuggingFace model ID")
    parser.add_argument("--batch-size", type=int, default=32, help="Batch size for inference")
    parser.add_argument("--max-length", type=int, default=500, help="Max token length")
    args = parser.parse_args()

    input_path = Path(args.input)
    output_path = Path(args.output)

    if not input_path.exists():
        print(f"Error: {input_path} not found", file=sys.stderr)
        sys.exit(1)

    # Load model
    print(f"Loading model: {args.model}")
    tokenizer = AutoTokenizer.from_pretrained(args.model)
    model = AutoModelForSequenceClassification.from_pretrained(args.model)
    model.eval()
    print("Model loaded.")

    # Read CSV
    rows = []
    with open(input_path, "r", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            news_id = row.get("idns", "").strip()
            headline = row.get("news", "").strip()
            if news_id and headline:
                rows.append((news_id, headline))

    print(f"Loaded {len(rows)} headlines from {input_path}")

    if not rows:
        print("No headlines to process.", file=sys.stderr)
        sys.exit(1)

    # Process in batches
    results = []
    for i in range(0, len(rows), args.batch_size):
        batch = rows[i : i + args.batch_size]
        texts = [h for _, h in batch]
        ids = [nid for nid, _ in batch]

        enc = tokenizer(texts, padding=True, truncation=True, max_length=args.max_length, return_tensors="pt")
        with torch.no_grad():
            probs = model(**enc).logits.softmax(-1)

        for news_id, p in zip(ids, probs):
            label_idx = int(p.argmax())
            label = model.config.id2label[label_idx]
            # Map label to numeric sentiment
            # FinBERT labels are typically: positive, neutral, negative
            if "pos" in label.lower():
                sentiment = 1
            elif "neg" in label.lower():
                sentiment = -1
            else:
                sentiment = 0
            results.append((news_id, sentiment))

        print(f"Processed {min(i + args.batch_size, len(rows))}/{len(rows)}")

    # Write output
    with open(output_path, "w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["news_id", "sentiment"])
        writer.writerows(results)

    print(f"\nDone. Wrote {len(results)} results to {output_path}")


if __name__ == "__main__":
    main()
