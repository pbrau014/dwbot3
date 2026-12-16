import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Independent read-only OOXML attribution check: the pinned JSON must actually
// describe the pinned workbook, not merely carry its SHA-256 in a metadata field.
// No spreadsheet application, macro execution, workbook changes, or regeneration
// of the committed reference inventory.
test('B04: pinned formula inventory matches the original workbook worksheet contents', (t) => {
  const workbook = fileURLToPath(new URL('../data/reference/scoring/test27xlsm_race-corrected_2026-11-09.xlsm', import.meta.url));
  const inventory = fileURLToPath(new URL('../docs/sources/CORRECTED-WORKBOOK-FORMULA-INVENTORY.json', import.meta.url));
  const python = process.env.DWBOT_TEST_PYTHON_EXECUTABLE || (process.platform === 'win32' ? 'python' : 'python3');
  const script = [
    'import hashlib, json, pathlib, posixpath, sys, zipfile',
    'from xml.etree import ElementTree as ET',
    'source, reference = map(pathlib.Path, sys.argv[1:])',
    'expected_workbook = "d3322510600d0fceeda28172eb54a56702e9ae437706a2da2930a4f5b518ec70"',
    'expected_inventory = "49b576e2090e68b403993145d5dc9b8544774871e7dfd280b6d630dec794059b"',
    'actual_workbook = hashlib.sha256(source.read_bytes()).hexdigest()',
    'assert actual_workbook == expected_workbook, "Pinned workbook bytes changed"',
    'ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}',
    'rel = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"',
    'observed = []',
    'with zipfile.ZipFile(source) as z:',
    '    entries = z.infolist()',
    '    assert len(entries) <= 1000 and sum(e.file_size for e in entries) <= 128 * 1024 * 1024, "Workbook exceeds inspection bounds"',
    '    assert len({e.filename for e in entries}) == len(entries), "Duplicate workbook member"',
    '    w = ET.fromstring(z.read("xl/workbook.xml"))',
    '    relationships = {e.attrib["Id"]: e.attrib["Target"] for e in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}',
    '    strings = ["".join(e.itertext()) for e in ET.fromstring(z.read("xl/sharedStrings.xml"))] if "xl/sharedStrings.xml" in z.namelist() else []',
    '    for sheet in w.findall("m:sheets/m:sheet", ns):',
    '        target = relationships[sheet.attrib[rel]]',
    '        member = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join("xl", target))',
    '        assert member.startswith("xl/worksheets/"), "Unexpected worksheet relationship"',
    '        cells = []',
    '        for c in ET.fromstring(z.read(member)).findall(".//m:sheetData/m:row/m:c", ns):',
    '            f, value = c.find("m:f", ns), c.find("m:v", ns)',
    '            text = value.text if value is not None else None',
    '            if c.get("t") == "s" and text is not None: text = strings[int(text)]',
    '            elif c.get("t") == "inlineStr":',
    '                inline = c.find("m:is", ns)',
    '                text = "".join(inline.itertext()) if inline is not None else None',
    '            if f is not None or text is not None:',
    '                cells.append({"cell": c.attrib["r"], "type": c.get("t"), "valueOrCachedResult": text, "formula": f.text if f is not None else None, "formulaAttributes": f.attrib if f is not None else None})',
    '        assert len({c["cell"] for c in cells}) == len(cells), "Duplicate worksheet cell"',
    '        observed.append({"name": sheet.attrib["name"], "state": sheet.get("state", "visible"), "member": member, "cells": cells})',
    '    defined_names = [{"attributes": e.attrib, "expression": e.text} for e in w.findall("m:definedNames/m:definedName", ns)]',
    '    vba_members = [n for n in z.namelist() if "vba" in n.lower()]',
    'print(json.dumps({"workbookSha256": actual_workbook, "sheets": [{"name": s["name"], "cells": len(s["cells"]), "formulaElements": sum(c["formulaAttributes"] is not None for c in s["cells"])} for s in observed]}))',
    'raw = reference.read_bytes()',
    'assert hashlib.sha256(raw).hexdigest() == expected_inventory, "Pinned inventory bytes changed"',
    'pinned = json.loads(raw)',
    'assert pinned["sha256"] == actual_workbook, "Inventory refers to another workbook"',
    'assert pinned["source"] == "data/reference/scoring/test27xlsm_race-corrected_2026-11-09.xlsm", "Inventory source path differs"',
    'assert pinned["definedNames"] == defined_names, "Defined names differ"',
    'assert pinned["vbaMembers"] == vba_members, "VBA member inventory differs"',
    'assert len(pinned["sheets"]) == len(observed), "Worksheet count differs"',
    'for recorded, actual in zip(pinned["sheets"], observed):',
    '    for key in ("name", "state", "member"): assert recorded[key] == actual[key], "Worksheet metadata differs: " + actual["name"]',
    '    left, right = recorded["cells"], actual["cells"]',
    '    assert len(left) == len(right), "Stored cell count differs: " + actual["name"]',
    '    for stored, cell in zip(left, right):',
    '        assert stored == cell, "Cell attribution differs: " + actual["name"] + "!" + cell["cell"]',
    'print(json.dumps({"inventorySha256": expected_inventory, "allWorksheetCellsMatch": True, "macroExecution": False}))',
  ].join('\n');
  const result = spawnSync(python, ['-c', script, workbook, inventory], { encoding: 'utf8', timeout: 60000, maxBuffer: 1024 * 1024 });
  assert.ifError(result.error);
  if (result.stdout) t.diagnostic(result.stdout.trim());
  assert.equal(result.status, 0, result.stderr);
});
