"""Read-only OOXML scoring inventory; does not recalculate or execute VBA."""
import hashlib
import json
import posixpath
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'data/reference/scoring/test27xlsm_race-corrected_2026-11-09.xlsm'
OUTPUT = ROOT / 'docs/sources/CORRECTED-WORKBOOK-FORMULA-INVENTORY.json'
NS = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(SOURCE) as archive:
    workbook = ET.fromstring(archive.read('xl/workbook.xml'))
    relationships = ET.fromstring(archive.read('xl/_rels/workbook.xml.rels'))
    targets = {item.attrib['Id']: item.attrib['Target'] for item in relationships}
    strings = []
    if 'xl/sharedStrings.xml' in archive.namelist():
        strings = [''.join(item.itertext()) for item in ET.fromstring(archive.read('xl/sharedStrings.xml'))]
    sheets = []
    for sheet in workbook.find('s:sheets', NS):
        relation = sheet.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']
        target = targets[relation]
        member = target.lstrip('/') if target.startswith('/') else posixpath.normpath('xl/' + target)
        tree = ET.fromstring(archive.read(member))
        cells = []
        for cell in tree.findall('.//s:sheetData/s:row/s:c', NS):
            formula = cell.find('s:f', NS)
            value = cell.find('s:v', NS)
            text = value.text if value is not None else None
            if cell.attrib.get('t') == 's' and text is not None:
                text = strings[int(text)]
            elif cell.attrib.get('t') == 'inlineStr':
                inline = cell.find('s:is', NS)
                text = ''.join(inline.itertext()) if inline is not None else None
            if formula is not None or text is not None:
                cells.append({'cell': cell.attrib['r'], 'type': cell.attrib.get('t'), 'valueOrCachedResult': text, 'formula': formula.text if formula is not None else None, 'formulaAttributes': formula.attrib if formula is not None else None})
        sheets.append({'name': sheet.attrib['name'], 'state': sheet.attrib.get('state', 'visible'), 'member': member, 'cells': cells})
    output = {'source': str(SOURCE.relative_to(ROOT)), 'sha256': hashlib.sha256(SOURCE.read_bytes()).hexdigest(), 'coverage': 'All stored worksheet cell values and formula elements; shared-formula followers remain attributed to anchor IDs. Cached values are not recalculated evidence. VBA not executed or reviewed by this extractor.', 'definedNames': [{'attributes': item.attrib, 'expression': item.text} for item in workbook.findall('s:definedNames/s:definedName', NS)], 'vbaMembers': [name for name in archive.namelist() if 'vba' in name.lower()], 'sheets': sheets}
OUTPUT.write_text(json.dumps(output, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
print(json.dumps({'sheets': len(sheets), 'storedCells': sum(len(s['cells']) for s in sheets), 'formulaElements': sum(c['formulaAttributes'] is not None for s in sheets for c in s['cells']), 'output': str(OUTPUT)}))
