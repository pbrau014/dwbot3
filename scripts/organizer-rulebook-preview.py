"""Export local organizer reference text without Office automation or document metadata."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "src" / "setup" / "organizer-rulebooks.json"
WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
COMPAT = "{http://schemas.openxmlformats.org/markup-compatibility/2006}"


def contents(node):
    # Text boxes can have both current and legacy renderings. Read only one.
    if node.tag == COMPAT + "AlternateContent":
        yield from contents(node[0])
    elif node.tag == WORD + "t":
        yield node.text or ""
    elif node.tag in {WORD + "br", WORD + "p", WORD + "tab"}:
        yield " "
        for child in node:
            yield from contents(child)
    else:
        for child in node:
            yield from contents(child)


def preview(title):
    source = ROOT / "Manual_Rules" / f"YOLO {title}.docx"
    with ZipFile(source) as doc:
        body = ET.fromstring(doc.read("word/document.xml")).find(WORD + "body")
    blocks = []
    for part in body:
        if part.tag == WORD + "tbl":
            for row in part.findall(WORD + "tr"):
                cells = [" ".join("".join(contents(c)).split()) for c in row.findall(WORD + "tc")]
                if any(cells):
                    blocks.append(" | ".join(cells))
        else:
            text = " ".join("".join(contents(part)).split())
            if text:
                blocks.append(text)
    if not blocks:
        raise ValueError(f"Missing rulebook text for {title}")
    return {"title": title, "sourceSha256": sha256(source.read_bytes()).hexdigest(), "paragraphs": blocks}


def generate():
    return json.dumps({"pilot": preview("Pilot Event"), "season": preview("Full Season")},
                      ensure_ascii=False, indent=2) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    text = generate()
    if args.write:
        TARGET.write_text(text, encoding="utf-8", newline="\n")
    elif TARGET.read_text(encoding="utf-8") != text:
        raise SystemExit("Organizer preview differs from the two source rulebooks.")
    print("Organizer rulebook text verified against the local source documents.")
