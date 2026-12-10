"""Discord REST payload for a post-match scoreboard."""
import json
import sys
from urllib.parse import urlsplit


def fmt(value):
    return f"{value:,}" if isinstance(value, int) else "—"


def total(rows, key):
    values = [row.get(key) for row in rows]
    return sum(values) if values and all(isinstance(v, int) for v in values) else None


def build_tournament_scoreboard_embed(record, admin_match_url=None):
    meta = record.get("metadata", {})
    winner = meta.get("winner_team_id")
    official = record.get("complete") is True
    merged = record.get("source") == "merged_replays"
    title = ("OFFICIAL (Merged Dual-Replay)" if merged else "OFFICIAL (Single Replay)") if official else "PARTIAL / NEEDS REVIEW"
    teams = [[r for r in record.get("players", []) if r.get("team_id") == team] for team in (0, 1)]
    perspective = ", ".join(sorted(set(record.get("perspective_types", {}).values()))) or "Unknown"
    name = f"Team {winner}" if winner in (0, 1) else "Draw / Undecided"
    desc = f"{name} · Survivors {fmt(total(teams[0], 'survived'))} vs. {fmt(total(teams[1], 'survived'))}"
    desc += f"\n{str(meta.get('map') or 'Unknown map')[:100]} · {str(meta.get('game_type') or 'Unknown mode')[:100]} · {perspective} perspective\nArena {record['arena_id']}"
    fields = []
    for team in ([1, 0] if winner == 1 else [0, 1]):
        rows = sorted(teams[team], key=lambda r: r["damage"] if isinstance(r.get("damage"), int) else -1, reverse=True)
        footer = f"**Team Totals** · {fmt(total(rows,'damage'))} dmg · {fmt(total(rows,'kills'))} kills · {fmt(total(rows,'survived'))} survived"
        lines = []
        for row in rows:
            player = str(row.get("name") or "Unknown").replace("\n", " ")[:64]
            line = f"{'[BOT] ' if row.get('is_bot') else ''}{player} · {fmt(row.get('damage'))} dmg · {fmt(row.get('kills'))} kills · {fmt(row.get('base_xp'))} XP"
            if len(("\n".join(lines + [line, footer])).encode("utf-16-le")) > 2048:
                break
            lines.append(line)
        fields.append({"name": f"Team {team}", "value": "\n".join(lines + [footer]), "inline": False})
    notes = record.get("notes") or []
    if notes:
        fields.append({"name": "Admin audit", "value": "\n".join(notes)[:500], "inline": False})
    embed = {"title": title, "color": (0xF1C40F if merged else 0x2ECC71) if official else 0xE67E22,
             "description": desc, "fields": fields}
    components = []
    if admin_match_url and urlsplit(admin_match_url).scheme in ("http", "https"):
        components = [{"type": 1, "components": [{"type": 2, "style": 5, "label": "Open Admin Audit & Merge Drawer", "url": admin_match_url}]}]
    return {"embeds": [embed], "components": components}


if __name__ == "__main__":
    request = json.load(sys.stdin)
    print(json.dumps(build_tournament_scoreboard_embed(request["record"], request.get("url"))))
