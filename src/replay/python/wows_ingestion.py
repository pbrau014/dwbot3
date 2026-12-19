"""Read build-matched server scoreboards using the replayshark 1.1.3 interface."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import struct
import sys
import tempfile


MAX_JSON_BYTES = 8 * 1024 * 1024
MAX_REPLAY_BYTES = 64 * 1024 * 1024
SERVER_FIELDS = {"damage": "damage", "kills": "kills", "raw_xp": "base_xp", "xp": "xp"}
CONSTANTS_SHA256 = {
    "13533378": "3b6a89314a81507b4f58a8de9b48731cefa70b37f62e32f482f655e802102e97",
    "13699633": "953bfeddf0094b2474128bfaebba61ebebbc46b29aec554047e74159bb4193ea",
}


def integer(value):
    return value if type(value) is int else None


def merge_facts(left, right):
    result = dict(left)
    for key, value in right.items():
        previous = result.get(key)
        if previous is not None and value is not None and previous != value:
            raise ValueError("Conflicting replay facts")
        if previous is None:
            result[key] = value
    return result


def scoreboard(arena, metadata, players, sources, expected_rows, roster_size):
    players = sorted(players, key=lambda row: int(row["entity_id"]))
    expected = set(expected_rows)
    covered = {
        row["entity_id"] for row in players
        if row["team_id"] is not None and any(row[field] is not None for field in SERVER_FIELDS.values())
    }
    perspectives = sorted(set(sources))
    return {
        "arena_id": arena,
        "metadata": metadata,
        "players": players,
        "source": "merged_replays" if len(perspectives) > 1 else "replayshark",
        "perspectives": perspectives,
        "expected_rows": sorted(expected),
        "roster_size": roster_size,
        "complete": bool(expected and len(covered) >= roster_size and expected <= covered
                         and covered == {row["entity_id"] for row in players}),
    }


def merge_dual_perspective_replays(primary, secondary):
    arena = primary["arena_id"]
    if not isinstance(arena, str) or not arena.isascii() or not arena.isdecimal() or arena != secondary["arena_id"]:
        raise ValueError("The replays need the same server arena ID")
    metadata = merge_facts(primary["metadata"], secondary["metadata"])
    def identity(row):
        if row.get("account_id") and not row.get("is_bot"):
            return ("account", row["account_id"])
        if row.get("name") and row.get("ship_id") is not None:
            return ("ship", row["name"], row["ship_id"])
        return ("entity", row["entity_id"])

    rows = {identity(row): row for row in primary["players"]}
    if len(rows) != len(primary["players"]) or len({identity(row) for row in secondary["players"]}) != len(secondary["players"]):
        raise ValueError("Ambiguous scoreboard identity")
    aliases = {}
    for row in secondary["players"]:
        key = identity(row)
        if key in rows:
            aliases[row["entity_id"]] = rows[key]["entity_id"]
            row = dict(row, entity_id=rows[key]["entity_id"])
        rows[key] = merge_facts(rows.get(key, {}), row)
    report = scoreboard(
        arena, metadata, rows.values(), primary["perspectives"] + secondary["perspectives"],
        primary["expected_rows"] + [aliases.get(key, key) for key in secondary["expected_rows"]],
        max(primary["roster_size"], secondary["roster_size"]),
    )
    report["perspective_types"] = merge_facts(primary.get("perspective_types", {}), secondary.get("perspective_types", {}))
    return report


def read_replay_header(replay):
    if replay.suffix.lower() != ".wowsreplay" or not 12 <= replay.stat().st_size <= MAX_REPLAY_BYTES:
        raise ValueError("Invalid replay file")
    with replay.open("rb") as file:
        magic, blocks, length = struct.unpack("<III", file.read(12))
        if magic != 0x11343212 or blocks < 1 or not 2 <= length <= MAX_JSON_BYTES:
            raise ValueError("Invalid replay header")
        header = json.loads(file.read(length).decode("utf-8"))
    if not isinstance(header, dict):
        raise ValueError("Invalid replay header")
    build = str(header.get("clientVersionFromExe", "")).replace(".", ",").rsplit(",", 1)[-1]
    return header, build


def local_constants(build, required=False):
    """Only exact, pinned local data may override ReplayShark's connected resolver."""
    root = os.environ.get("DWBOT_GAME_DATA_ROOT")
    if root and not Path(root).is_absolute():
        raise ValueError("Game data root must be absolute")
    expected = CONSTANTS_SHA256.get(build)
    directory = Path(root) if root else Path(__file__).resolve().parents[3] / "data" / "reference" / "game-data"
    if expected:
        source = directory / build / "battle-results-constants.source.json"
        if source.is_file():
            if (source.is_symlink() or source.stat().st_size > 2 * 1024 * 1024
                    or hashlib.sha256(source.read_bytes()).hexdigest() != expected):
                raise ValueError("The exact-build constants file failed verification")
            return source
    if required or os.environ.get("DWBOT_REQUIRE_LOCAL_CONSTANTS") == "1":
        raise ValueError("Install the verified constants file for this replay build")
    return None


def replayshark_output(executable, game, replay, output, format_name, constants=None):
    output.unlink(missing_ok=True)
    override = ["--constants", str(constants)] if constants is not None else []
    try:
        subprocess.run(
            [str(executable), "-g", str(game), *override, "battle-results", "--format", format_name,
             "--out-file", str(output), str(replay)],
            cwd=output.parent, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE, check=True, timeout=20,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except subprocess.CalledProcessError as exc:
        # An interrupted battle can have a valid header but no server result.
        # Never forward parser diagnostics (they may contain paths or names).
        missing = b"replay has no battle results" in (exc.stderr or b"").lower()
        exc.stderr = None
        if missing and format_name == "raw" and not output.exists():
            return None
        raise
    if output.stat().st_size > MAX_JSON_BYTES:
        raise ValueError("Replay parser output is too large")
    with output.open(encoding="utf-8") as file:
        payload = json.load(file)
    if not isinstance(payload, dict):
        raise ValueError("Expected one replay result")
    return payload


def ingest_replay(executable, game, replay, staging, perspective):
    if not all(item.is_absolute() for item in (executable, game, replay, staging)):
        raise ValueError("The replay, executable, game and staging paths must be absolute")
    header, build = read_replay_header(replay)
    constants = local_constants(build)
    vehicles = header.get("vehicles")
    roster_size = len(vehicles) if isinstance(vehicles, list) else 0
    with tempfile.TemporaryDirectory(prefix="toolkit-", dir=staging) as temporary:
        output = Path(temporary) / "results.json"
        raw = replayshark_output(executable, game, replay, output, "raw", constants)
        if raw is None:
            return None
        arena = integer(raw.get("arenaUniqueID"))
        server_players = raw.get("playersPublicInfo")
        if arena is None or arena <= 0 or not isinstance(server_players, dict) or not server_players:
            return None
        try:
            normalized = replayshark_output(executable, game, replay, output, "normalized", constants)
        except (OSError, subprocess.SubprocessError, ValueError):
            return scoreboard(str(arena), {}, [], [perspective], server_players, roster_size)

    metadata = normalized.get("metadata")
    source_players = normalized.get("players")
    if not isinstance(metadata, dict) or not isinstance(source_players, list):
        raise ValueError("Invalid Toolkit scoreboard")
    version = metadata.get("version")
    if not isinstance(version, dict) or str(integer(version.get("build"))) != build:
        return scoreboard(str(arena), {}, [], [perspective], server_players, roster_size)
    outcome = metadata.get("results_battle_result")
    winner = integer(outcome.get("team_id")) if isinstance(outcome, dict) else None
    facts = {
        "build": integer(version.get("build")) if isinstance(version, dict) else None,
        "map": metadata.get("map"),
        "game_type": metadata.get("game_type"),
        "match_group": metadata.get("match_group"),
        "winner_team_id": winner,
        "outcome": outcome.get("type") if isinstance(outcome, dict) else None,
    }
    rows = {}
    for player in source_players:
        if not isinstance(player, dict):
            raise ValueError("Invalid Toolkit scoreboard row")
        db_id = integer(player.get("db_id"))
        team = integer(player.get("team_id"))
        if db_id is None or db_id == 0 or team is None:
            continue
        entity = str(db_id)
        if entity in rows:
            raise ValueError("Duplicate scoreboard entity ID")
        stats = player.get("server_results")
        stats = stats if entity in server_players and isinstance(stats, dict) else {}
        is_bot = player.get("is_bot")
        row = {
            "entity_id": entity,
            "account_id": entity if db_id > 0 and is_bot is False else None,
            "team_id": team,
            "is_bot": is_bot if isinstance(is_bot, bool) else None,
            "name": player.get("name"),
            "ship_id": integer(player.get("ship_id")),
            "ship_name": player.get("ship_name"),
            "ship_tier": integer(player.get("ship_tier")),
            "ship_class": player.get("ship_class"),
            "clan": player.get("clan"),
            "survived": player.get("survived") if isinstance(player.get("survived"), bool) else None,
        }
        for source, field in SERVER_FIELDS.items():
            value = integer(stats.get(source))
            row[field] = value if value is not None and value >= 0 else None
        rows[entity] = row
    report = scoreboard(str(arena), facts, rows.values(), [perspective], set(server_players) | set(rows), roster_size)
    report["perspective_types"] = {perspective: "Player" if any(p.get("relation") == 0 for p in source_players) else "Spectator"}
    return report


def main():
    content = sys.stdin.buffer.read(MAX_JSON_BYTES + 1)
    if len(content) > MAX_JSON_BYTES:
        raise ValueError("Replay ingestion request is too large")
    request = json.loads(content.decode("utf-8"))
    if request["mode"] == "merge":
        try:
            result = merge_dual_perspective_replays(request["primary"], request["secondary"])
        except ValueError:
            result = None
    elif request["mode"] == "parse":
        result = ingest_replay(
            Path(request["executable"]), Path(request["gameDirectory"]), Path(request["replayPath"]),
            Path(request["staging"]), request["perspective"],
        )
    else:
        raise ValueError("Unsupported replay ingestion operation")
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=True, allow_nan=False).encode("utf-8"))


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        sys.exit(1)
