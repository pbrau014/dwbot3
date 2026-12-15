"""Strict, data-only decoding of versioned BattleResults arrays."""
from collections.abc import Mapping
import math

RIBBON_COUNT_BASE_INDEX = 481
RIBBON_COUNT_TOTAL = 60

def ribbon_counts_from_raw(values):
    """Return 60 count candidates; absent or unusable raw slots stay None.

    wows-replay-parser 0.1.4 documents raw slots 481..540 as ribbon totals.
    Keep slot presence distinct from a confirmed numeric zero.
    """
    output = {}
    for ribbon_id in range(RIBBON_COUNT_TOTAL):
        slot_index = RIBBON_COUNT_BASE_INDEX + ribbon_id
        value = values[slot_index] if isinstance(values, list) and slot_index < len(values) else None
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0 or not float(value).is_integer():
            value = None
        else:
            value = int(value)
        output[str(ribbon_id)] = value
    return output


def ribbon_counts_from_named_fields(stats, ribbons):
    """Use the exact-build ID/name map, never the legacy positional offset."""
    output = {str(ribbon_id): None for ribbon_id in range(RIBBON_COUNT_TOTAL)}
    if not isinstance(ribbons, Mapping):
        return output
    names = [name for name in ribbons.values() if isinstance(name, str)]
    for ribbon_id in output:
        name = ribbons.get(ribbon_id)
        if not isinstance(name, str) or not name.startswith("RIBBON_") or names.count(name) != 1:
            continue
        value = stats.get(name)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        if isinstance(value, float) and (not math.isfinite(value) or not value.is_integer()):
            continue
        if 0 <= value <= 9007199254740991:
            output[ribbon_id] = int(value)
    return output


def decode_fields(values, names, label):
    if not isinstance(names, list) or not names or any(not isinstance(n, str) or not n for n in names) or len(set(names)) != len(names):
        raise ValueError(label + " schema field names are invalid")
    if not isinstance(values, list) or len(values) != len(names):
        raise ValueError(label + " array length does not match its exact-build schema")
    return dict(zip(names, values))


def decode_battle_results(raw, schema, client_build):
    """Decode without executing client code or computing economic rewards."""
    if not isinstance(raw, Mapping) or not isinstance(schema, Mapping):
        raise ValueError("BattleResults and schema must be objects")
    version = schema.get("VERSION")
    if not isinstance(version, Mapping) or str(version.get("BUILD")) != str(client_build):
        raise ValueError("BattleResults schema build does not match replay build")
    public = raw.get("playersPublicInfo")
    if not isinstance(public, Mapping) or len(public) > 64:
        raise ValueError("BattleResults public player map is invalid")
    players = []
    for account_id, values in public.items():
        entity_id = str(account_id)
        if len(entity_id) > 25 or not entity_id.lstrip("-").isdigit() or entity_id.count("-") > 1 or ("-" in entity_id and not entity_id.startswith("-")):
            raise ValueError("BattleResults entity ID is invalid")
        stats = decode_fields(values, schema.get("CLIENT_PUBLIC_RESULTS"), "public player")
        if str(stats.get("account_db_id")) != entity_id:
            raise ValueError("BattleResults entity key and player field disagree")
        # Training-room packets can include bot/synthetic entities with negative
        # IDs. Keep their rows and metrics, but never treat them as participants.
        account_db_id = entity_id if entity_id.isdigit() and int(entity_id) > 0 else None
        players.append({"entityId": entity_id, "accountDbId": account_db_id, "stats": stats, "ribbonCounts": ribbon_counts_from_named_fields(stats, schema.get("RIBBONS"))})
    private = decode_fields(raw.get("privateDataList"), schema.get("PLAYER_PRIVATE_RESULTS"), "private player")
    for field, schema_key in (("init_economics", "INIT_ECONOMICS"), ("common_economics", "COMMON_ECONOMICS"), ("subtotal_economics", "SUBTOTAL_ECONOMICS")):
        private[field] = decode_fields(private.get(field), schema.get(schema_key), field)
    common = decode_fields(raw.get("commonList"), schema.get("COMMON_RESULTS"), "common results")
    owner = str(raw.get("accountDBID", ""))
    if not owner.isdigit() or int(owner) <= 0 or owner not in {p["accountDbId"] for p in players}:
        raise ValueError("BattleResults owner is absent from public results")
    return {"schemaBuild": str(client_build), "arenaUniqueId": str(raw.get("arenaUniqueID", "")) or None,
            "ownerAccountDbId": owner, "common": common, "players": players, "ownPrivate": private}
