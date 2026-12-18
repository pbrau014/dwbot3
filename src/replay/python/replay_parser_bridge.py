"""Local-only World of Warships replay BattleResults extraction bridge."""
from __future__ import annotations

import base64
import dataclasses
from datetime import datetime, timezone
import hashlib
import importlib.metadata
import json
import os
import struct
import sys
from collections.abc import Mapping
from pathlib import Path
import re

try:
    from battle_results_schema import decode_battle_results, ribbon_counts_from_raw
except ModuleNotFoundError:  # Support the repository's importlib-based bridge tests.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from battle_results_schema import decode_battle_results, ribbon_counts_from_raw

MAGIC = 0x11343212
MAX_REPLAY_BYTES = 64 * 1024 * 1024
MAX_DECLARED_PACKET_BYTES = 128 * 1024 * 1024
MAX_HEADER_BLOCKS = 16
MAX_HEADER_BLOCK_BYTES = 8 * 1024 * 1024
EXACT_SCHEMA_SOURCE_SHA256 = {
    "13533378": "3b6a89314a81507b4f58a8de9b48731cefa70b37f62e32f482f655e802102e97",
}
EXACT_SCHEMA_SOURCE_REPOSITORY = "https://github.com/padtrack/wows-constants"


def replay_build(game_version):
    if not isinstance(game_version, str):
        return None
    match = re.search(r"(?:^|[,\.])(\d{7,})$", game_version)
    return match.group(1) if match else None


def exact_schema_for_build(build):
    expected_hash = EXACT_SCHEMA_SOURCE_SHA256.get(build)
    if expected_hash is None:
        return None
    configured = os.environ.get("DWBOT_GAME_DATA_ROOT")
    root = Path(configured) if configured else Path(__file__).resolve().parents[3] / "data" / "reference" / "game-data"
    if not root.is_absolute():
        raise ValueError("Game data root must be absolute")
    schema_path = root / build / "battle-results-constants.source.json"
    provenance_path = root / build / "battle-results-constants.provenance.json"
    source_bytes = schema_path.read_bytes()
    if len(source_bytes) > 2 * 1024 * 1024 or hashlib.sha256(source_bytes).hexdigest() != expected_hash:
        raise ValueError("Exact-build BattleResults schema failed its pinned source hash")
    provenance = json.loads(provenance_path.read_text(encoding="utf-8-sig"))
    if provenance.get("build") != build or provenance.get("sha256") != expected_hash:
        raise ValueError("Exact-build BattleResults schema provenance does not match")
    return json.loads(source_bytes.decode("utf-8-sig"))


def fail(code: str) -> None:
    sys.stdout.write(json.dumps({"error": {"code": code}}, separators=(",", ":")))
    raise SystemExit(2)


def read_header_bounds(raw: bytes) -> tuple[int, int]:
    if len(raw) < 8 or struct.unpack_from("<I", raw, 0)[0] != MAGIC:
        fail("invalid_replay_signature")
    block_count = struct.unpack_from("<I", raw, 4)[0]
    if block_count < 1 or block_count > MAX_HEADER_BLOCKS:
        fail("unsupported_replay_header")
    offset = 8
    for _ in range(block_count):
        if offset + 4 > len(raw):
            fail("truncated_replay_header")
        block_length = struct.unpack_from("<I", raw, offset)[0]
        offset += 4
        if block_length > MAX_HEADER_BLOCK_BYTES or offset + block_length > len(raw):
            fail("invalid_replay_header_size")
        offset += block_length
    if offset + 8 > len(raw):
        fail("incomplete_replay_packet_stream")
    unpacked_size, compressed_size = struct.unpack_from("<II", raw, offset)
    offset += 8
    if unpacked_size > MAX_DECLARED_PACKET_BYTES or compressed_size != len(raw) - offset:
        fail("replay_packet_stream_out_of_bounds")
    return offset, unpacked_size


def json_safe(value, depth: int = 0):
    """Convert parser models to bounded JSON data while preserving their named fields."""
    if depth > 10:
        raise ValueError("BattleResults nesting exceeds the supported limit")
    if value is None or isinstance(value, (str, bool, int, float)):
        return value
    if isinstance(value, bytes):
        return base64.b64encode(value).decode("ascii")
    if isinstance(value, Mapping):
        return {str(key): json_safe(item, depth + 1) for key, item in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [json_safe(item, depth + 1) for item in value]
    if dataclasses.is_dataclass(value):
        return {field.name: json_safe(getattr(value, field.name), depth + 1) for field in dataclasses.fields(value) if not field.name.startswith("_")}
    if hasattr(value, "model_dump"):
        return json_safe(value.model_dump(mode="json"), depth + 1)
    if hasattr(value, "_asdict"):
        return json_safe(value._asdict(), depth + 1)
    if hasattr(value, "__dict__"):
        return {str(key): json_safe(item, depth + 1) for key, item in vars(value).items() if not str(key).startswith("_") and not callable(item)}
    slots = getattr(type(value), "__slots__", ())
    if slots:
        return {str(key): json_safe(getattr(value, key), depth + 1) for key in slots if isinstance(key, str) and not key.startswith("_") and hasattr(value, key)}
    return str(value)


def attribute(value, name, default=None):
    if isinstance(value, Mapping):
        return value.get(name, default)
    return getattr(value, name, default)


def battle_results_json(battle_results):
    if battle_results is None:
        return None
    common = json_safe(attribute(battle_results, "common"))
    players_value = attribute(battle_results, "players", [])
    players = []
    if isinstance(players_value, Mapping):
        entries = list(players_value.items())
    elif isinstance(players_value, (list, tuple)):
        entries = list(enumerate(players_value))
    else:
        raise ValueError("BattleResults player list is invalid")
    if len(entries) > 64:
        raise ValueError("BattleResults player count exceeds the supported limit")
    for index, (player_key, player) in enumerate(entries):
        player_stats = attribute(player, "stats", {})
        account_id = attribute(player, "accountDbId", attribute(player, "account_db_id"))
        if account_id is None:
            account_id = attribute(player_stats, "account_db_id", attribute(player_stats, "accountDbId"))
        if account_id is None and isinstance(players_value, Mapping) and str(player_key).isdigit():
            account_id = player_key
        stats = json_safe(attribute(player, "stats"))
        extra = json_safe(attribute(player, "extra", {}))
        # Read raw slot presence directly. The upstream convenience method
        # converts absent slots to zero and omits all zero counts.
        ribbons = ribbon_counts_from_raw(attribute(player, "raw"))
        players.append({
            "accountDbId": str(account_id) if account_id is not None else None,
            "slot": index,
            "stats": stats,
            "extra": extra,
            "ribbonCounts": ribbons,
        })
    own_private = json_safe(attribute(battle_results, "own_private", attribute(battle_results, "ownPrivate", {})))
    return {
        "schemaBuild": "12267945",
        "arenaUniqueId": str(attribute(battle_results, "arena_unique_id", attribute(battle_results, "arenaUniqueId", ""))) or None,
        "ownerAccountDbId": str(attribute(battle_results, "own_db_id", "")) or None,
        "common": common,
        "players": players,
        "ownPrivate": own_private,
    }


def arena_id_only_payload(battle_results, parser_version):
    """Return the sole replay value permitted for python.log correlation."""
    raw_id = attribute(battle_results, "arenaUniqueID")
    if isinstance(raw_id, int) and not isinstance(raw_id, bool):
        raw_id = str(raw_id)
    if not isinstance(raw_id, str) or not re.fullmatch(r"[0-9]{1,40}", raw_id) or set(raw_id) == {"0"}:
        raise ValueError("Replay does not contain a valid numeric arena identifier")
    if not isinstance(parser_version, str) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", parser_version):
        raise ValueError("Replay parser version is invalid")
    return {"parser": {"name": "wows-replay-parser", "version": parser_version}, "arenaUniqueId": raw_id}


def organizer_replay_identity_payload(battle_results, parser_version):
    """Return replay ownership and arena identity without returning scores."""
    result = arena_id_only_payload(battle_results, parser_version)
    raw_account = attribute(battle_results, "accountDBID")
    if isinstance(raw_account, int) and not isinstance(raw_account, bool):
        raw_account = str(raw_account)
    if not isinstance(raw_account, str) or not re.fullmatch(r"[1-9][0-9]{0,23}", raw_account):
        raise ValueError("Replay does not identify the owning game account")
    return {**result, "accountDbId": raw_account}


def organizer_replay_occurrence_payload(raw_results, version, *, map_name, meta, common, realm):
    identity = organizer_replay_identity_payload(raw_results, version)
    start = attribute(common, "start_dt")
    mode = attribute(common, "game_mode")
    if (not isinstance(start, int) or isinstance(start, bool) or not 0 < start <= 253402300799 or
            not isinstance(mode, int) or isinstance(mode, bool) or mode != meta.get("gameMode")):
        raise ValueError("Replay battle time or mode is unavailable")
    game_type = meta.get("gameType")
    if not isinstance(map_name, str) or not map_name or map_name != meta.get("mapName"):
        raise ValueError("Replay map match is unavailable")
    if not isinstance(game_type, str) or not re.fullmatch(r"[A-Za-z0-9_]{1,80}", game_type):
        raise ValueError("Replay battle type is unavailable")
    if realm not in ("NA", "EU", "ASIA"):
        raise ValueError("Replay owner realm is unavailable")
    return {**identity, "mapName": map_name, "battleMode": game_type, "realm": realm,
            "battleStartUtc": datetime.fromtimestamp(start, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")}


def main() -> None:
    request_bytes = sys.stdin.buffer.read(4096)
    try:
        request = json.loads(request_bytes.decode("utf-8"))
    except Exception:
        fail("invalid_request")
    replay_path = request.get("replayPath") if isinstance(request, dict) else None
    mode = request.get("mode") if isinstance(request, dict) else None
    if mode not in (None, "arena-id-only", "organizer-identity-only", "organizer-occurrence-only"):
        fail("invalid_request_mode")
    if not isinstance(replay_path, str) or not os.path.isabs(replay_path) or replay_path.startswith(("\\\\", "//")):
        fail("invalid_replay_path")
    path = Path(replay_path)
    try:
        if not path.is_file() or path.stat().st_size < 8 or path.stat().st_size > MAX_REPLAY_BYTES:
            fail("replay_size_invalid")
        raw_bytes = path.read_bytes()
    except SystemExit:
        raise
    except Exception:
        fail("replay_unavailable")

    read_header_bounds(raw_bytes)
    try:
        from wows_replay_parser.battle_results import BattleResults
        from wows_replay_parser.events.models import BattleResultsEvent
        from wows_replay_parser.packets.decoder import PacketDecoder
        from wows_replay_parser.packets.types import PacketType
        from wows_replay_parser.replay.reader import ReplayReader

        replay = ReplayReader().parse(raw_bytes)
        packets = PacketDecoder(None, None).decode_stream(replay.packet_data)
        result_packets = [packet for packet in packets if packet.type == PacketType.BATTLE_RESULTS]
        decoded = [packet for packet in result_packets if isinstance(packet.battle_results_data, dict)]
        latest = decoded[-1] if decoded else None
        version = importlib.metadata.version("wows-replay-parser")
        if mode in ("arena-id-only", "organizer-identity-only"):
            # Read only the single raw BattleResults key used to join python.log.
            # Do not instantiate the convenience result model or decode scores.
            raw_results = latest.battle_results_data if latest is not None else None
            project = organizer_replay_identity_payload if mode == "organizer-identity-only" else arena_id_only_payload
            output = project(raw_results, version)
            sys.stdout.write(json.dumps(output, ensure_ascii=True, separators=(",", ":")))
            return
        if mode == "organizer-occurrence-only":
            if latest is None or not replay.is_complete:
                raise ValueError("Complete battle results are required")
            result = BattleResults.from_event(BattleResultsEvent(timestamp=latest.timestamp, results=latest.battle_results_data))
            identity = organizer_replay_occurrence_payload(latest.battle_results_data, version,
                map_name=replay.map_name, meta=replay.meta, common=result.common,
                realm=attribute(attribute(result.own_result, "stats"), "home_realm"))
            sys.stdout.write(json.dumps(identity, ensure_ascii=True, separators=(",", ":")))
            return
        battle_results = None
        if latest is not None:
            battle_results = BattleResults.from_event(BattleResultsEvent(timestamp=latest.timestamp, results=latest.battle_results_data))
        own = battle_results.own_result if battle_results is not None else None
        own_stats = own.stats if own is not None else None
        common = battle_results.common if battle_results is not None else None
        raw_payload = latest.raw_payload if latest is not None else b""
        raw_result_json = b""
        if len(raw_payload) >= 4:
            json_length = struct.unpack_from("<I", raw_payload, 0)[0]
            if 0 < json_length <= len(raw_payload) - 4:
                raw_result_json = raw_payload[4:4 + json_length]
        # Use a hash-pinned exact-build schema when one is present. The installed
        # parser model is retained for builds without a reviewed exact schema.
        client_build = replay_build(replay.game_version)
        exact_schema = exact_schema_for_build(client_build) if client_build else None
        exact_results = None
        exact_owner_stats = None
        exact_common = None
        exact_schema_hash = None
        schema_build = "12267945"
        if exact_schema is not None and raw_result_json:
            raw_results = json.loads(raw_result_json.decode("utf-8"))
            exact_results = decode_battle_results(raw_results, exact_schema, client_build)
            schema_build = client_build
            exact_schema_hash = EXACT_SCHEMA_SOURCE_SHA256[client_build]
            owner_player = next((player for player in exact_results["players"] if player["accountDbId"] == exact_results["ownerAccountDbId"]), None)
            if owner_player is None:
                raise ValueError("Exact-build BattleResults did not contain the replay owner")
            exact_owner_stats = owner_player["stats"]
            exact_common = exact_results["common"]
        meta = replay.meta if isinstance(replay.meta, dict) else {}
        if exact_results is not None:
            exact_results_json = {
                "schemaBuild": exact_results["schemaBuild"],
                "arenaUniqueId": exact_results["arenaUniqueId"],
                "ownerAccountDbId": exact_results["ownerAccountDbId"],
                "common": exact_common,
                "players": exact_results["players"],
                "ownPrivate": exact_results["ownPrivate"],
            }
            own_stats_output = {
                "team_id": exact_owner_stats.get("team_id"),
                "damage": exact_owner_stats.get("damage"),
                "exp": exact_owner_stats.get("exp"),
                "credits": None,
                "freeXp": None,
                "ships_killed": exact_owner_stats.get("ships_killed"),
            }
            common_output = exact_common
            owner_account_id = exact_results["ownerAccountDbId"]
        else:
            exact_results_json = battle_results_json(battle_results)
            own_stats_output = {key: own_stats[key] for key in ("team_id", "damage", "exp", "credits", "freeXp", "ships_killed") if isinstance(own_stats, dict) and key in own_stats} if own_stats else None
            common_output = {"winner_team_id": common.get("winner_team_id")} if common and "winner_team_id" in common else None
            owner_account_id = str(battle_results.own_db_id) if battle_results and battle_results.own_db_id > 0 else None
        common_source = exact_common if exact_results is not None else common
        owner_home_realm = exact_owner_stats.get("home_realm") if exact_owner_stats is not None else own_stats.get("home_realm") if isinstance(own_stats, dict) else None
        owner_vehicle_type_id = exact_owner_stats.get("vehicle_type_id") if exact_owner_stats is not None else own_stats.get("vehicle_type_id") if isinstance(own_stats, dict) else None
        output = {
            "parser": {
                "name": "wows-replay-parser", "version": version, "schemaBuild": schema_build,
                "schemaSourceRepository": EXACT_SCHEMA_SOURCE_REPOSITORY if exact_schema_hash else None,
                "schemaSourcePath": "data/versions/" + client_build + ".json" if exact_schema_hash else None,
                "schemaSourceSha256": exact_schema_hash,
            },
            "replay": {
                "complete": bool(replay.is_complete),
                "gameVersion": replay.game_version,
                "mapName": replay.map_name,
                "mapDisplayName": meta.get("mapDisplayName") if isinstance(meta.get("mapDisplayName"), str) else None,
                "battleStart": meta.get("dateTime") if isinstance(meta.get("dateTime"), str) else None,
                "gameType": meta.get("gameType") if isinstance(meta.get("gameType"), str) else None,
                "gameMode": meta.get("gameMode") if isinstance(meta.get("gameMode"), int) else None,
                "playerName": replay.player_name if replay.player_name != "unknown" else None,
                "ownAccountDbId": owner_account_id,
                "homeRealm": owner_home_realm,
                "ownVehicleTypeId": str(owner_vehicle_type_id) if isinstance(owner_vehicle_type_id, int) and owner_vehicle_type_id > 0 else None,
                "battleStartUtc": datetime.fromtimestamp(common_source["start_dt"], timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z") if isinstance(common_source, dict) and isinstance(common_source.get("start_dt"), (int, float)) and common_source["start_dt"] > 0 else None,
                "battleResultsPacketCount": len(result_packets),
                "ownStats": own_stats_output,
                "common": common_output,
                "battleResults": exact_results_json,
            },
            "rawResultBase64": base64.b64encode(raw_result_json).decode("ascii"),
        }
        sys.stdout.write(json.dumps(output, ensure_ascii=False, separators=(",", ":")))
    except SystemExit:
        raise
    except Exception:
        fail("replay_parse_failed")


if __name__ == "__main__":
    main()





