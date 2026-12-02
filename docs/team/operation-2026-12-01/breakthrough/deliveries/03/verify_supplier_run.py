"""Independently reread the synthetic Office originals and downloaded BIZ-013 CSV."""

import argparse
import csv
import hashlib
import json
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def xml_from(path, member):
    with ZipFile(path) as archive:
        return ElementTree.fromstring(archive.read(member))


def worksheet_value(sheet, address):
    cell = sheet.find(f".//{{*}}c[@r='{address}']")
    if cell is None:
        return None
    if cell.get("t") == "inlineStr":
        return "".join(node.text or "" for node in cell.findall(".//{*}t"))
    return cell.findtext("{*}v")


def verify(root):
    requirements = root / "Требования.docx"
    offers = root / "Предложения.xlsx"
    output = root / "supplier-comparison.csv"
    report = root / "supplier-comparison.md"
    receipt = json.loads((root / "supplier-evidence.json").read_text(encoding="utf-8"))
    run = json.loads((root / "supplier-office-run.json").read_text(encoding="utf-8"))
    word = xml_from(requirements, "word/document.xml")
    text = "\n".join(node.text or "" for node in word.findall(".//{*}t"))
    sheet = xml_from(offers, "xl/worksheets/sheet1.xml")
    item = worksheet_value(sheet, "C2")
    price = worksheet_value(sheet, "F2")
    condition = worksheet_value(sheet, "I2")
    assert item == "00123" and f"Артикул: {item}" in text
    assert "Количество: 1 | Ед.: шт" in text
    assert price == "19 700" and condition == "кроме доставки"
    assert worksheet_value(sheet, "H2") == "01.12.2026"
    assert sheet.find(".//{*}c[@r='F5']/{*}f").text == "SUM(F2:F2)"
    assert worksheet_value(sheet, "F5") is None
    assert worksheet_value(sheet, "C6") is None
    with output.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    by_row = {(row["Тип строки"], row["Поставщик"], row["Позиция"]): row for row in rows}
    alpha = by_row["Требование", "Альфа", item]
    factor = int(worksheet_value(sheet, "D2"))
    amount = factor * int(price.replace(" ", ""))
    assert alpha["Требуется"] == alpha["Предложено"] == str(factor)
    assert alpha["Известная сумма"] == str(amount)
    assert alpha["Ед. требования"] == alpha["Ед. предложения"] == worksheet_value(sheet, "E2")
    assert by_row["Итог", "Альфа", ""]["Полная сумма"] == ""
    mismatch = by_row["Требование", "Бета", item]
    assert mismatch["Ед. предложения"] == worksheet_value(sheet, "E4")
    assert mismatch["Состояние"] == "разные единицы"
    unknown = by_row["Требование", "Бета", "00124"]
    assert unknown["Цена за ед."] == "" and "недокомплект" in unknown["Состояние"]
    assert any(row["Наименование"] == condition for row in rows)
    assert output.stat().st_size == run["bytes"]
    assert sha256(output.read_bytes()) == run["csv_sha256"]
    fields = receipt["documents"]["fields"]
    sources = {source["name"]: source for source in receipt["documents"]["sources"]}
    for path in (requirements, offers):
        assert sources[path.name]["sha256"] == sha256(path.read_bytes())
        assert sources[path.name]["bytes"] == path.stat().st_size
    assert any(
        row["location"].endswith("!F2") and row["value"] == price
        and row["status"] == "confirmed"
        for row in fields
    )
    if "scan_id" in run:
        scan = root / "supplier-scan.pdf"
        scan_source = next(source for source in sources.values() if source["id"] == run["scan_id"])
        assert scan_source["sha256"] == sha256(scan.read_bytes())
        assert scan.stat().st_size == scan_source["bytes"] == run["scan_pdf_bytes"]
        for key, expected in {
            "pages": run["scan_pages"], "indexed_pages": run.get("indexed_pages", run["scan_pages"]),
            "chunks": run["indexed_parts"],
        }.items():
            assert scan_source["coverage"][key] == expected
        with ZipFile(root / "nested-supplier-fixture.zip") as archive:
            assert archive.testzip() == "bad.txt"
        assert any(
            row["source_id"] == run["scan_id"] and row["status"] == "review"
            and "включая доставку" in row["value"].lower() and "Конфликт" in row["reason"]
            for row in fields
        )
    if "research" in run:
        research = run["research"]
        original_research = (root / "research-report.md").read_bytes()
        attached_research = (root / "research-material.txt").read_bytes()
        assert research["version"] == research["materials_version"] == 1
        assert research["export_sha256"] == sha256(original_research)
        assert research["attachment_sha256"] == sha256(attached_research)
        assert b"SELENE-047" in attached_research
    assert condition in report.read_text(encoding="utf-8")
    return {
        "item": item,
        "unit_price": amount // factor,
        "row_amount": amount,
        "delivery_condition": condition,
        "disputes": len(receipt["disputes"]),
        "artifact": run,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_directory", type=Path)
    args = parser.parse_args()
    print(json.dumps(verify(args.run_directory), ensure_ascii=False, indent=2))
