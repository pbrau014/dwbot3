"""Count eligible numeric fields without publishing player, device or replay data."""
import argparse
import hashlib
import json
import math
import runpy
import subprocess
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PARSER = ROOT / "data/tools/replayshark-v1.1.3/replayshark.exe"
PARSER_HASH = "aca482564cf40b2b5877caf0c9abe9426174e16854dbe14db7a3161089afe362"
# Use one canonical representation. The equivalent *_by_type maps are not counted.
GROUPS = {
    "": "damage kills raw_xp xp hits spotting_damage potential_damage received_damage fires_dealt floods_dealt citadels_dealt crits_dealt distance_traveled max_health torpedoes_spotted anti_air_damage",
    "damage_details": "he ap sap torps deep_water_torps he_secondaries sap_secondaries fire flooding",
    "hits_details": "he ap sap torps he_secondaries sap_secondaries he_secondaries_manual sap_secondaries_manual ap_secondaries_manual",
    "potential_damage_details": "torpedoes planes artillery",
    "received_damage_details": "he ap sap torps he_secondaries sap_secondaries fire flooding",
    "objective_points": "capture hold block drop battle_end",
    "planes_killed": "bombers skip_bombers torpedo_bombers rocket_planes scouts consumable_fighters",
}
CATALOG = {"damage": "damage", "kills": "kills", "raw_xp": "base_xp", "spotting_damage": "spotting_damage",
           "potential_damage": "potential_damage", "received_damage": "damage_received", "fires_dealt": "fires",
           "distance_traveled": "distance_traveled", "anti_air_damage": "aircraft_damage",
           "hits_details.he": "he_hits", "hits_details.ap": "ap_hits", "damage_details.he": "he_damage",
           "damage_details.ap": "ap_damage"}


def describe(path):
    if path == "distance_traveled":
        return "source distance (unit unconfirmed)", "number"
    if path in ("xp", "raw_xp"):
        return "XP", "integer"
    if "damage" in path or path == "max_health":
        return "HP", "integer"
    if path.startswith("objective_points."):
        return "points", "number"
    return "count", "integer"


def empty_report():
    fields = {}
    for group, names in GROUPS.items():
        for name in names.split():
            path = ".".join(filter(None, (group, name)))
            unit, kind = describe(path)
            fields[path] = {"source": "players[].server_results." + path, "catalogCandidate": CATALOG.get(path),
                            "scope": "player", "unit": unit, "type": kind, "minimum": 0, "modes": {}}
    return {"fields": fields, "modes": {}, "duplicates": 0, "incomplete": 0, "failed": 0,
            "parserSha256": PARSER_HASH, "timeoutRetries": 0, "processRetries": {}, "errors": {}}


def observe(report, mode, players):
    if mode not in ("brawl", "pvp", "clan", "training", "pve", "ranked"):
        mode = "other"
    totals = report["modes"].setdefault(mode, {"battles": 0, "rows": 0})
    totals["battles"] += 1
    totals["rows"] += len(players)
    for player in players:
        for path, field in report["fields"].items():
            counts = field["modes"].setdefault(mode, {"missing": 0, "zero": 0, "positive": 0, "invalid": 0})
            value = player.get("server_results") if isinstance(player, dict) else None
            for key in path.split("."):
                value = value.get(key) if isinstance(value, dict) else None
            if value is None:
                status = "missing"
            # Check the JS safe range before any int-to-float conversion.
            elif (type(value) not in (float, int) or value < 0 or value > 2**53 - 1
                  or not math.isfinite(value)
                  or (field["type"] == "integer" and type(value) is not int)):
                status = "invalid"
            else:
                status = "zero" if value == 0 else "positive"
            counts[status] += 1


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--expected-pending", type=int, default=0,
                        help="Expected fixtures where the parser explicitly reports no battle results")
    parser.add_argument("game", type=Path)
    parser.add_argument("replays", type=Path, nargs="+")
    args = parser.parse_args()
    if hashlib.sha256(PARSER.read_bytes()).hexdigest() != PARSER_HASH:
        raise SystemExit("Replay parser hash mismatch")
    engine = runpy.run_path(str(ROOT / "src/replay/python/wows_ingestion.py"))
    parse = engine["replayshark_output"]
    report = empty_report()
    report["pending"] = 0
    def run(replay, output, fmt):
        _, build = engine["read_replay_header"](replay)
        constants = engine["local_constants"](build, required=True)
        for attempt in range(3):
            try:
                return parse(PARSER, args.game.resolve(), replay.resolve(), output, fmt, constants)
            except subprocess.TimeoutExpired:
                if attempt == 2:
                    raise
                report["timeoutRetries"] += 1
            except subprocess.CalledProcessError as exc:
                # Record only the exit status. Parser diagnostics can contain local paths or player data.
                if attempt == 2:
                    raise
                key = f"{fmt}:{exc.returncode}"
                report["processRetries"][key] = report["processRetries"].get(key, 0) + 1
            time.sleep(attempt + 1)
    seen = set()
    scratch = ROOT / ".tmp-test-db"
    scratch.mkdir(exist_ok=True)
    for replay in args.replays:
        if replay.is_symlink() or replay.suffix.lower() != ".wowsreplay" or replay.name.lower() == "temp.wowsreplay":
            report["incomplete"] += 1
            continue
        try:
            with tempfile.TemporaryDirectory(dir=scratch) as tmp:
                output = Path(tmp) / "scoreboard.json"
                fingerprint = hashlib.sha256(replay.read_bytes()).digest()
                raw = run(replay, output, "raw")
                if raw is None:
                    if fingerprint != hashlib.sha256(replay.read_bytes()).digest():
                        raise ValueError("Replay changed while reading")
                    report["pending"] += 1
                    continue
                arena = raw.get("arenaUniqueID")
                expected = raw.get("playersPublicInfo")
                if not arena or not isinstance(expected, dict) or not expected:
                    report["incomplete"] += 1
                    continue
                if arena in seen:
                    report["duplicates"] += 1
                    continue
                board = run(replay, output, "normalized")
                if fingerprint != hashlib.sha256(replay.read_bytes()).digest():
                    raise ValueError("Replay changed while reading")
                players = board["players"]
                metadata = board["metadata"]
                _, build = engine["read_replay_header"](replay)
                if str(metadata.get("version", {}).get("build")) != build:
                    raise ValueError("Mismatched replay and scoreboard build")
                mode = str(metadata.get("match_group") or metadata.get("game_type") or "other").lower()
                if len(players) != len(expected) or not all(isinstance(row, dict) for row in players):
                    report["incomplete"] += 1
                    continue
                seen.add(arena)
                observe(report, mode, players)
        except (OSError, ValueError, TypeError, KeyError, OverflowError, subprocess.SubprocessError) as exc:
            report["failed"] += 1
            kind = type(exc).__name__
            report["errors"][kind] = report["errors"].get(kind, 0) + 1
    print(json.dumps(report, separators=(",", ":"), allow_nan=False))
    return int(bool(report["failed"] or report["incomplete"] or report["pending"] != args.expected_pending or not seen))


if __name__ == "__main__":
    raise SystemExit(main())

