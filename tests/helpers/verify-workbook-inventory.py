"""Read-only reconciliation of the pinned OOXML workbook and its formula inventory.

No Excel engine, VBA execution, formula evaluation, cache recalculation or writes.
The independent XML walk compares stored content, not scorer output.
"""
import hashlib
import io
import json
import posixpath
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

WORKBOOK_PATH = "data/reference/scoring/test27xlsm_race-corrected_2026-11-09.xlsm"
INVENTORY_PATH = "docs/sources/CORRECTED-WORKBOOK-FORMULA-INVENTORY.json"
WORKBOOK_SHA = "d3322510600d0fceeda28172eb54a56702e9ae437706a2da2930a4f5b518ec70"
INVENTORY_SHA = "49b576e2090e68b403993145d5dc9b8544774871e7dfd280b6d630dec794059b"
S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
P = "{http://schemas.openxmlformats.org/package/2006/relationships}"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify(workbook_bytes, inventory_bytes):
    require(hashlib.sha256(workbook_bytes).hexdigest() == WORKBOOK_SHA,
            "Pinned workbook SHA-256 mismatch")
    require(hashlib.sha256(inventory_bytes).hexdigest() == INVENTORY_SHA,
            "Pinned inventory SHA-256 mismatch")
    inventory = json.loads(inventory_bytes)
    require(inventory["sha256"] == WORKBOOK_SHA, "Inventory workbook identity mismatch")
    require(inventory["source"].replace(chr(92), "/") == WORKBOOK_PATH,
            "Inventory source path mismatch")
    with zipfile.ZipFile(io.BytesIO(workbook_bytes)) as archive:
        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        rels = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        relationships = {rel.attrib["Id"]: rel.attrib["Target"]
                         for rel in rels.findall(P + "Relationship")}
        shared_strings = []
        if "xl/sharedStrings.xml" in archive.namelist():
            strings = ET.fromstring(archive.read("xl/sharedStrings.xml"))
            shared_strings = ["".join(si.itertext()) for si in strings.findall(S + "si")]
        sheets = workbook.find(S + "sheets").findall(S + "sheet")
        require(len(sheets) == len(inventory["sheets"]), "Worksheet count mismatch")
        summary = []
        for sheet, recorded_sheet in zip(sheets, inventory["sheets"], strict=True):
            name = sheet.attrib["name"]
            target = relationships[sheet.attrib[R + "id"]]
            member = target.lstrip("/") if target.startswith("/") else posixpath.normpath("xl/" + target)
            require((name, sheet.attrib.get("state", "visible"), member) ==
                    (recorded_sheet["name"], recorded_sheet["state"], recorded_sheet["member"]),
                    f"Worksheet identity mismatch: {name}")
            xml = ET.fromstring(archive.read(member))
            actual = []
            for row in xml.find(S + "sheetData").findall(S + "row"):
                for cell in row.findall(S + "c"):
                    formula = cell.find(S + "f")
                    value = cell.find(S + "v")
                    cell_type = cell.get("t")
                    raw = value.text if value is not None else None
                    if cell_type == "s" and raw is not None:
                        raw = shared_strings[int(raw)]
                    elif cell_type == "inlineStr":
                        inline = cell.find(S + "is")
                        raw = "".join(inline.itertext()) if inline is not None else None
                    if formula is None and raw is None:
                        continue
                    actual.append({
                        "cell": cell.attrib["r"],
                        "type": cell_type,
                        "valueOrCachedResult": raw,
                        "formula": formula.text if formula is not None else None,
                        "formulaAttributes": dict(formula.attrib) if formula is not None else None,
                    })
            expected = recorded_sheet["cells"]
            require(len(actual) == len(expected), f"Stored cell count mismatch: {name}")
            require(len({cell["cell"] for cell in actual}) == len(actual),
                    f"Duplicate stored cell: {name}")
            for left, right in zip(actual, expected, strict=True):
                require(left == right, f"Stored cell mismatch: {name}!{left['cell']}")
            summary.append({"name": name, "cells": len(actual),
                            "formulas": sum(cell["formulaAttributes"] is not None for cell in actual)})
        defined_names = [{"attributes": dict(item.attrib), "expression": item.text}
                         for item in workbook.findall(S + "definedNames/" + S + "definedName")]
        require(defined_names == inventory["definedNames"], "Defined names mismatch")
        require([name for name in archive.namelist() if "vba" in name.lower()] ==
                inventory["vbaMembers"], "VBA member inventory mismatch")
    return summary


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    print(json.dumps(verify((root / WORKBOOK_PATH).read_bytes(),
                            (root / INVENTORY_PATH).read_bytes())))
