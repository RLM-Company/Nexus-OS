"""Reread the BIZ-013 originals, downloaded CSV and retained analysis independently."""

import argparse
import csv
from decimal import Decimal
import gzip
import hashlib
from io import BytesIO
import json
from pathlib import Path
import runpy
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def verify_checkpoints(path, receipt):
    records = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
    coverage = records[0]["coverage"]
    analysis = receipt["documents"]["analysis"]
    manifest = [[entry["file_id"], entry["version"], entry["sha256"]] for entry in coverage["files"]]
    assert analysis["sources_sha256"] == digest(compact(manifest))
    assert analysis["id"] == records[0]["id"]
    batch_digest = hashlib.sha256()
    fragments = 0
    for ordinal, record in enumerate(records[1:]):
        assert record["type"] == "verified_batch" and record["ordinal"] == ordinal
        payload = record["result"]
        del payload["original_url"]
        by_id = {}
        for fragment in payload["fragments"]:
            del fragment["current_fragment_url"]
            by_id[fragment["chunk_id"]] = fragment
        if payload["notes"]:
            for source in payload["notes"]["sources"]:
                fragment = by_id[source["chunk_id"]]
                address = [source[key] for key in ("page", "line_start", "line_end", "content")]
                assert digest(compact(address)) == fragment["sha256"]
        fragments += len(by_id)
        batch_digest.update(compact([ordinal, record["input_hash"], compact(payload).decode()]))
    assert analysis["analyzed_chunks"] == fragments == coverage["analyzed_chunks"]
    assert analysis["batches"] == len(records) - 1
    assert analysis["batches_sha256"] == batch_digest.hexdigest()
    return analysis


def verify_rows(root, receipt):
    with (root / "supplier-comparison.csv").open(encoding="utf-8", newline="") as stream:
        rows = list(csv.DictReader(stream))
    data = {(row["Поставщик"], row["Позиция"]): row for row in rows if row["Тип строки"] == "Требование"}
    for claim in receipt["calculations"]:
        assert claim["kind"] == "calculated"
        row = data[claim["supplier"], claim["item_id"]]
        assert claim["currency"] == row["Валюта"]
        assert Decimal(row[claim["csv_column"]]) == (
            Decimal(str(claim["quantity"])) * Decimal(str(claim["unit_price"]))
        )
    return data


def verify_browser(root, language):
    docs = Path(__file__).resolve().parents[4]
    baseline = docs / "operation-2026-12-01/breakthrough/deliveries/03/verify_supplier_run.py"
    office_verifier = runpy.run_path(str(baseline))
    office = office_verifier["verify"](root)
    receipt = read_json(root / "supplier-evidence.json")
    analysis = verify_checkpoints(root / "document-run.ndjson", receipt)
    rows = verify_rows(root, receipt)
    date = office_verifier["worksheet_value"](
        office_verifier["xml_from"](
            root / "Предложения.xlsx", "xl/worksheets/sheet1.xml"
        ), "H2"
    )
    assert rows["Альфа", "00123"]["Дата из предложения"] == date == "01.12.2026"
    fields = receipt["documents"]["fields"]
    assert any(field.get("kind") == "literal" and field["value"] == "19 700" for field in fields)
    assert any(field.get("reason_code") == "formula_without_verified_value" for field in fields)
    assert any(field.get("reason_code") == "delivery_conflict" for field in fields)
    scan = root / "supplier-scan.pdf"
    with ZipFile(root / "nested-supplier-fixture.zip") as outer:
        assert outer.testzip() == "bad.txt"
        with ZipFile(BytesIO(outer.read("пакет.zip"))) as inner:
            assert inner.read("скан.pdf") == scan.read_bytes()
    if office["artifact"]["scan_pages"] > 1:
        assert any(field.get("reason_code") == "missing_pdf_text" for field in fields)
    with TemporaryDirectory() as directory:
        temporary = Path(directory)
        (temporary / "rus.traineddata").write_bytes(gzip.decompress(language.read_bytes()))
        image = temporary / "scan"
        subprocess.run(["pdftoppm", "-f", "1", "-l", "1", "-r", "180", "-singlefile", "-png", str(scan), str(image)], check=True)
        ocr = subprocess.check_output(
            ["tesseract", str(image.with_suffix(".png")), "stdout", "--tessdata-dir", directory,
             "-l", "rus", "--psm", "6"], text=True
        )
        assert "включая доставку" in ocr.casefold()
        assert "00123" in ocr
        if office["artifact"]["scan_pages"] > 1:
            subprocess.run(
                ["pdftoppm", "-f", "2", "-l", "2", "-r", "180", "-singlefile", "-png",
                 str(scan), str(image)],
                check=True
            )
            blank = subprocess.check_output(
                ["tesseract", str(image.with_suffix(".png")), "stdout", "--tessdata-dir",
                 directory, "-l", "rus", "--psm", "6"], text=True
            )
            assert not blank.strip()
    return {"office": office, "analysis": analysis, "independent_scan_readback": ocr.strip()}


def verify_large(root):
    run = read_json(root / "document-run.json")
    receipt = read_json(root / "supplier-evidence.json")
    analysis = verify_checkpoints(root / "document-recovered.ndjson", receipt)
    rows = verify_rows(root, receipt)
    pages = 0
    size = 0
    for entry in run["inputs"]:
        path = root / "originals" / entry["name"]
        data = path.read_bytes()
        assert len(data) == entry["bytes"] and digest(data) == entry["sha256"]
        size += len(data)
        if entry["pages"]:
            text = subprocess.check_output(["pdftotext", str(path), "-"], text=True)
            page_text = [part for part in text.split("\f") if part.strip()]
            assert len(page_text) == entry["pages"]
            assert all("00123 amount 19 700" in page for page in page_text)
            pages += len(page_text)
    assert size == run["total_bytes"] and pages == 576
    assert "кроме доставки" in (root / "originals" / "conditions.txt").read_text(encoding="utf-8")
    assert rows["Альфа", "00123"]["Известная сумма"] == "19700"
    assert any(dispute.get("reason_code") == "different_currency" for dispute in receipt["disputes"])
    assert any(field.get("reason_code") == "delivery_conflict" for field in receipt["documents"]["fields"])
    return {"bytes": size, "pages": pages, "analysis": analysis,
            "indexed_chunks_read": run["recovered_coverage"]["indexed_chunks_read"],
            "replay_dispatches": run["replay_dispatches"],
            "peak_vitest_worker_rss_kib": run["peak_vitest_worker_rss_kib"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--ocr-language", type=Path, help="Path to the project's generated rus.traineddata.gz")
    args = parser.parse_args()
    evidence = verify_browser(args.directory, args.ocr_language) if args.ocr_language else verify_large(args.directory)
    print(json.dumps(evidence, ensure_ascii=False, indent=2))
