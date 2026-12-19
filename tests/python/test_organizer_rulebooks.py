"""The installed text previews are derived only from the two local rulebooks."""
import json
from pathlib import Path
from runpy import run_path


def test_organizer_previews_match_both_source_documents():
    script = Path(__file__).resolve().parents[2] / "scripts" / "organizer-rulebook-preview.py"
    generator = run_path(str(script))
    previews = generator["TARGET"].read_text(encoding="utf-8")
    assert previews == generator["generate"]()
    editions = json.loads(previews)
    assert set(editions) == {"pilot", "season"}
    assert editions["pilot"]["sourceSha256"] != editions["season"]["sourceSha256"]
    for edition in editions.values():
        assert len(edition["paragraphs"]) > 20
