"""Read-only VBA/control inventory. Requires optional oletools==0.60.2.

Usage: python scripts/inventory-workbook-vba.py WORKBOOK OUTPUT_JSON
Does not launch Office, execute VBA, alter the workbook, or access the network.
Raw source remains in the workbook; this derived inventory contains hashes,
procedure locations/ranges, normalized statement patterns, and control bindings.
"""
import collections
import hashlib
import importlib.metadata
import io
import json
import posixpath
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
import olefile
from oletools.olevba import VBA_Parser, decompress_stream

NS = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
      'v': 'urn:schemas-microsoft-com:vml', 'x': 'urn:schemas-microsoft-com:office:excel'}

def inventory(source):
    original = source.read_bytes()
    parser = VBA_Parser(str(source), relaxed=False)
    modules, patterns, procedures, blocks = [], collections.defaultdict(list), [], []
    try:
        for _, stream, filename, code in parser.extract_macros():
            lines = code.splitlines()
            modules.append({'filename': filename, 'stream': stream, 'sha256Utf8': hashlib.sha256(code.encode()).hexdigest(),
                            'lineCount': len(lines), 'nonblankLineCount': sum(bool(l.strip()) for l in lines)})
            current = None
            for line_number, line in enumerate(lines, 1):
                text = line.strip()
                if not text or text.startswith("'") or text.startswith('Attribute '):
                    continue
                match = re.match(r'(?:Private |Public )?(Sub|Function) (\w+)', text, re.I)
                if match:
                    current = {'module': filename, 'name': match[2], 'startLine': line_number,
                               'rangeReferences': set(), 'statements': []}
                    procedures.append(current)
                normalized = re.sub(r'"\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?"', '"<CELL>"', text)
                patterns[normalized].append({'module': filename, 'line': line_number})
                if current:
                    current['rangeReferences'].update(re.findall(r'Range\("([^"]+)"\)', text, re.I))
                    current['statements'].append(text)
                    if re.match(r'End (Sub|Function)', text, re.I):
                        current['endLine'] = line_number
                        current['rangeReferences'] = sorted(current['rangeReferences'])
                        current['statementSha256'] = hashlib.sha256('\n'.join(current.pop('statements')).encode()).hexdigest()
                        current = None
            if current:
                raise ValueError('Unclosed procedure: ' + filename)
            for match in re.finditer(r'Set DropdownCell = Range\("([A-Z]+\d+)"\)(.*?)End Select', code, re.S):
                blocks.append({'module': filename, 'line': code[:match.start()].count('\n') + 1,
                               'input': match[1], 'outputs': re.findall(r'Case "(BB|CA|DD)"\s+Range\("([A-Z]+\d+)"\)\.Value = ([234]) \* Range\("([A-Z]+\d+)"\)', match[2])})
        stomping = parser.detect_vba_stomping()
    finally:
        parser.close()
    with zipfile.ZipFile(io.BytesIO(original)) as archive:
        members = archive.namelist()
        workbook = ET.fromstring(archive.read('xl/workbook.xml'))
        rels = ET.fromstring(archive.read('xl/_rels/workbook.xml.rels'))
        targets = {r.get('Id'): r.get('Target') for r in rels}
        sheets, buttons, transformations, external_count = [], [], [], 0
        for sheet in workbook.findall('s:sheets/s:sheet', NS):
            rid = sheet.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id')
            target = targets[rid]
            member = target.lstrip('/') if target.startswith('/') else posixpath.normpath('xl/' + target)
            tree = ET.fromstring(archive.read(member))
            prop = tree.find('s:sheetPr', NS)
            vml_member = None
            legacy = tree.find('s:legacyDrawing', NS)
            rel_member = posixpath.join(posixpath.dirname(member), '_rels', posixpath.basename(member) + '.rels')
            if legacy is not None and rel_member in members:
                legacy_id = legacy.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id')
                rel_tree = ET.fromstring(archive.read(rel_member))
                vml_target = next(r.get('Target') for r in rel_tree if r.get('Id') == legacy_id)
                vml_member = vml_target.lstrip('/') if vml_target.startswith('/') else posixpath.normpath(posixpath.join(posixpath.dirname(member), vml_target))
            sheets.append({'name': sheet.get('name'), 'state': sheet.get('state', 'visible'), 'member': member,
                           'codeName': prop.get('codeName') if prop is not None else None, 'vmlMember': vml_member,
                           'validations': [dict(n.attrib, formula=n.findtext('s:formula1', namespaces=NS)) for n in tree.findall('s:dataValidations/s:dataValidation', NS)],
                           'protectionAttributes': [n.attrib for n in tree.findall('s:sheetProtection', NS)]})
        for member in members:
            if member.endswith('.rels'):
                external_count += sum(n.get('TargetMode') == 'External' for n in ET.fromstring(archive.read(member)))
            if not member.endswith('.vml'):
                continue
            raw = archive.read(member).decode('utf-8')
            normalized, count = re.subn(r'<br\s*>', '<br/>', raw)
            if count:
                transformations.append({'member': member, 'operation': 'In-memory HTML br to XML empty br for inspection only', 'count': count})
            tree = ET.fromstring(normalized)
            for shape in tree.findall('v:shape', NS):
                client = shape.find('x:ClientData', NS)
                if client is None:
                    continue
                textbox = shape.find('v:textbox', NS)
                buttons.append({'member': member, 'sheet': next((s['name'] for s in sheets if s['vmlMember'] == member), None),
                                'shape': shape.get('id'), 'type': client.get('ObjectType'), 'macro': client.findtext('x:FmlaMacro', namespaces=NS),
                                'caption': ' '.join(''.join(textbox.itertext()).split()) if textbox is not None else ''})
        vba = archive.read('xl/vbaProject.bin')
        with olefile.OleFileIO(io.BytesIO(vba)) as ole:
            directory = decompress_stream(ole.openstream('VBA/dir').read())
            refs = [s.decode('cp1252') for s in re.findall(rb'[ -~]{5,}', directory) if s.startswith(b'*\\G')]
        libraries = [{'guid': re.search(r'\{[^}]+\}', s)[0], 'version': s.split('#')[1], 'name': s.split('#')[-1]} for s in refs]
        result = {'schemaVersion': 1, 'source': source.name, 'sourceSha256': hashlib.sha256(original).hexdigest(),
                  'tool': {'name': 'oletools', 'version': importlib.metadata.version('oletools')}, 'vbaSha256': hashlib.sha256(vba).hexdigest(),
                  'macrosExecuted': False, 'sourceUnchanged': True, 'vbaStompingDetected': stomping,
                  'limits': 'Static extraction and statement/range inventory, not execution, signature trust, or full p-code equivalence certification.',
                  'modules': modules, 'procedures': procedures, 'classMappingBlocks': blocks, 'sheets': sheets,
                  'buttons': buttons, 'inspectionTransformations': transformations, 'libraryReferences': libraries,
                  'externalRelationshipCount': external_count, 'signatureMembers': [n for n in members if 'vbaProjectSignature' in n],
                  'activeXMembers': [n for n in members if n.startswith('xl/activeX/')],
                  'connectionMembers': [n for n in members if n == 'xl/connections.xml' or n.startswith('xl/externalLinks/')],
                  'canonicalStatementPatterns': [{'text': line, 'count': len(locations), 'firstOccurrence': locations[0]} for line, locations in patterns.items()]}
    if source.read_bytes() != original:
        raise RuntimeError('Source bytes changed during static inventory')
    return result

if __name__ == '__main__':
    source, output = map(Path, sys.argv[1:3])
    result = inventory(source)
    output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print(json.dumps({'modules': len(result['modules']), 'procedures': len(result['procedures']), 'buttons': len(result['buttons']),
                      'classMappingBlocks': len(result['classMappingBlocks']), 'sourceUnchanged': result['sourceUnchanged']}))
