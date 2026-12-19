import hashlib
import json
import runpy
import struct
import subprocess
from pathlib import Path
from unittest.mock import patch

import pytest


def test_game_only_coverage_counts_zero_missing_and_unusable_measurements_separately():
    module = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/qualify-replay-measurements.py"))
    report = module["empty_report"]()
    module["observe"](report, "clan", [
        {"server_results": {"damage": 0, "raw_xp": 83, "damage_details": {"he": 1}, "kills": True,
                            "objective_points": {"capture": 2.5}}},
        {"server_results": {"damage": 88, "raw_xp": -1, "account_id": 333333, "player_name": "never-send-this"}},
        {"server_results": {"damage": 1.5, "kills": 1, "machine": "never-send-this"}},
        {"server_results": None},
    ])
    fields = report["fields"]
    assert len(fields) > 40
    assert fields["damage"]["modes"]["clan"] == {"positive": 1, "zero": 1, "missing": 1, "invalid": 1}
    assert fields["raw_xp"]["modes"]["clan"]["invalid"] == 1
    assert fields["kills"]["modes"]["clan"]["invalid"] == 1
    assert fields["objective_points.capture"]["modes"]["clan"]["positive"] == 1
    assert fields["damage_details.he"]["modes"]["clan"]["missing"] == 3
    assert "damage_by_type" not in json.dumps(report)
    assert all(value not in json.dumps(report) for value in ("333333", "never-send-this", "account_id"))


def test_inventory_distinguishes_missing_rows_from_values_unsafe_for_the_reader():
    module = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/qualify-replay-measurements.py"))
    report = module["empty_report"]()
    players = [None] + [{"server_results": {"damage": n}} for n in
                        (0, 2**53 - 1, 2**53, 10**400, float("nan"), float("inf"))]
    module["observe"](report, "training", players)
    assert report["fields"]["damage"]["modes"]["training"] == {
        "positive": 1, "zero": 1, "missing": 1, "invalid": 4}


def test_replay_parser_uses_exact_build_data_without_remote_resolution(tmp_path, monkeypatch):
    module = runpy.run_path(str(Path(__file__).resolve().parents[2] / "src/replay/python/wows_ingestion.py"))
    monkeypatch.setenv("DWBOT_GAME_DATA_ROOT", str(tmp_path))
    monkeypatch.setenv("DWBOT_REQUIRE_LOCAL_CONSTANTS", "1")
    build = "13699633"
    source = tmp_path / build / "battle-results-constants.source.json"
    with pytest.raises(ValueError):
        module["local_constants"](build)
    source.parent.mkdir()
    source.write_bytes(b'{"fixture":true}')
    with pytest.raises(ValueError):
        module["local_constants"](build)
    monkeypatch.setitem(module["CONSTANTS_SHA256"], build, hashlib.sha256(source.read_bytes()).hexdigest())
    assert module["local_constants"](build) == source
    with pytest.raises(ValueError):
        module["local_constants"]("13533378")
    output = tmp_path / "results.json"
    for fmt in ("raw", "normalized"):
        with patch("subprocess.run", side_effect=lambda *args, **kwargs: output.write_bytes(b"{}")) as run:
            assert module["replayshark_output"]("toolkit", tmp_path, "game.wowsreplay", output, fmt, source) == {}
            args = run.call_args.args[0]
            assert args[args.index("--constants") + 1] == str(source)
            assert "--allow-approximate-constants" not in args
    monkeypatch.delenv("DWBOT_REQUIRE_LOCAL_CONSTANTS")
    assert module["local_constants"]("99999999") is None
    with pytest.raises(ValueError):
        module["local_constants"]("99999999", required=True)


def test_replay_without_final_results_never_yields_a_score(tmp_path, monkeypatch):
    module = runpy.run_path(str(Path(__file__).resolve().parents[2] / "src/replay/python/wows_ingestion.py"))
    monkeypatch.delenv("DWBOT_REQUIRE_LOCAL_CONSTANTS", raising=False)
    monkeypatch.setenv("DWBOT_GAME_DATA_ROOT", str(tmp_path))
    replay = tmp_path / "interrupted.wowsreplay"
    header = b'{"clientVersionFromExe":"1.2.3.13699633","vehicles":[]}'
    replay.write_bytes(struct.pack("<III", 0x11343212, 1, len(header)) + header)
    missing = subprocess.CalledProcessError(1, "parser", stderr=b"replay has no battle results")
    with patch("subprocess.run", side_effect=missing) as run:
        assert module["ingest_replay"](tmp_path / "tool", tmp_path, replay, tmp_path, "synthetic") is None
        assert run.call_count == 1
        assert missing.stderr is None
    failure = subprocess.CalledProcessError(1, "parser", stderr=b"constants resolver failed")
    with patch("subprocess.run", side_effect=failure), pytest.raises(subprocess.CalledProcessError):
        module["ingest_replay"](tmp_path / "tool", tmp_path, replay, tmp_path, "synthetic")
    assert failure.stderr is None

