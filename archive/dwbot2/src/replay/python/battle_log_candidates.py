"""Bounded, local-only structural extraction of python.log battle candidates.

This module deliberately does not map candidates to DWBOT score fields.
"""
from __future__ import annotations

import ast
import hashlib
import json
import math
import re
from typing import Any

MESSAGE_MARKER = "[SysMessagesFactory] Got message:"
PARSER_NAME = "dwbot-python-log-structural"
PARSER_VERSION = "1"
SCHEMA_VERSION = 1
DEFAULT_MAX_BYTES = 16 * 1024 * 1024
DEFAULT_MAX_LINE_BYTES = 2 * 1024 * 1024
MAX_MATCHES = 100
MAX_WARNINGS = 10_000
MAX_JSON_VALUE_BYTES = 256 * 1024
CANDIDATE_KEYS = (
    "battleCreateTime",
    "damage",
    "shipsKilled",
    "winnerTeamId",
    "creditsPenalty",
    "creditsCompensation",
    "expPenalty",
    "economicCurrency",
)


def _canonical_arena_id(value: Any) -> str:
    if isinstance(value, bool):
        raise ValueError("A numeric arena ID is required.")
    if isinstance(value, int):
        text = str(value)
    elif isinstance(value, str):
        text = value
    else:
        raise ValueError("A numeric arena ID is required.")
    if not re.fullmatch(r"[0-9]{1,40}", text):
        raise ValueError("A numeric arena ID is required.")
    return text


def _literal_end(text: str, start: int) -> int | None:
    """Return the end offset of one balanced Python literal, respecting quotes."""
    opening = text.find("{", start)
    if opening < 0:
        return None
    stack: list[str] = []
    quote: str | None = None
    triple = False
    escaped = False
    pairs = {"}": "{", "]": "[", ")": "("}
    index = opening
    while index < len(text):
        char = text[index]
        if quote is not None:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif triple and text.startswith(quote * 3, index):
                quote = None
                triple = False
                index += 2
            elif not triple and char == quote:
                quote = None
        elif char in ("'", '"'):
            if text.startswith(char * 3, index):
                quote = char
                triple = True
                index += 2
            else:
                quote = char
        elif char in "{[(":
            stack.append(char)
        elif char in "}])":
            if not stack or stack[-1] != pairs[char]:
                return None
            stack.pop()
            if not stack:
                return index + 1
        index += 1
    return None


def _remove_python2_long_suffix(text: str) -> str:
    """Remove Python 2 integer L suffixes without changing quoted strings."""
    output: list[str] = []
    quote: str | None = None
    triple = False
    escaped = False
    index = 0
    while index < len(text):
        char = text[index]
        if quote is not None:
            output.append(char)
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif triple and text.startswith(quote * 3, index):
                output.extend(text[index + 1:index + 3])
                quote = None
                triple = False
                index += 2
            elif not triple and char == quote:
                quote = None
            index += 1
            continue
        if char in ("'", '"'):
            if text.startswith(char * 3, index):
                quote = char
                triple = True
                output.extend(text[index:index + 3])
                index += 3
            else:
                quote = char
                output.append(char)
                index += 1
            continue
        if char == "L" and index > 0 and text[index - 1].isdigit():
            following = text[index + 1:index + 2]
            if not following or following.isspace() or following in ",}]):":
                index += 1
                continue
        output.append(char)
        index += 1
    return "".join(output)


def _json_safe(value: Any, depth: int = 0) -> Any:
    if depth > 8:
        raise ValueError("Candidate nesting exceeds the supported limit.")
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("Non-finite candidate value is not supported.")
        return value
    if isinstance(value, (list, tuple)):
        return [_json_safe(item, depth + 1) for item in value]
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, (str, int)) or isinstance(key, bool):
                raise ValueError("Candidate object key is not supported.")
            result[str(key)] = _json_safe(item, depth + 1)
        return result
    raise ValueError("Candidate value type is not supported.")


def _append_warning(warnings: list[dict[str, Any]], code: str, line_number: int) -> None:
    if len(warnings) >= MAX_WARNINGS:
        raise ValueError("python.log warning limit exceeded.")
    warnings.append({"code": code, "lineNumber": line_number})


def _parse_message(line: str) -> dict[str, Any] | None:
    marker = line.find(MESSAGE_MARKER)
    if marker < 0:
        return None
    literal_start = marker + len(MESSAGE_MARKER)
    end = _literal_end(line, literal_start)
    if end is None:
        raise ValueError("message_parse_failed")
    literal = _remove_python2_long_suffix(line[line.find("{", literal_start):end])
    parsed = ast.literal_eval(literal)
    if not isinstance(parsed, dict):
        raise ValueError("message_parse_failed")
    return parsed


def parse_python_log_candidates(
    raw_bytes: bytes,
    *,
    expected_arena_id: str | int,
    source_path: str = "python.log",
    max_bytes: int = DEFAULT_MAX_BYTES,
    max_line_bytes: int = DEFAULT_MAX_LINE_BYTES,
) -> dict[str, Any]:
    """Extract allowlisted structural candidates for one exact arena ID.

    Returns source-specific values labeled only as unmapped. The caller must
    keep the result private and must not feed it into reconciliation or scoring.
    """
    expected_id = _canonical_arena_id(expected_arena_id)
    if source_path not in ("python.log", "profile/python.log"):
        raise ValueError("A supported python.log source path is required.")
    if not isinstance(raw_bytes, bytes) or not raw_bytes:
        raise ValueError("A non-empty python.log byte buffer is required.")
    if not isinstance(max_bytes, int) or max_bytes < 1 or len(raw_bytes) > max_bytes:
        raise ValueError("python.log exceeds its configured size limit.")
    if not isinstance(max_line_bytes, int) or max_line_bytes < 1:
        raise ValueError("python.log line limit is invalid.")

    try:
        text = raw_bytes.decode("utf-8", errors="strict")
    except UnicodeDecodeError as error:
        raise ValueError("python.log is not valid UTF-8; no encoding fallback was attempted.") from error

    matches: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    for line_number, line in enumerate(text.splitlines(), start=1):
        line_bytes = len(line.encode("utf-8"))
        if line_bytes > max_line_bytes:
            raise ValueError("python.log exceeds its configured line limit.")
        if MESSAGE_MARKER not in line:
            continue
        try:
            message = _parse_message(line)
            if message is None:
                continue
            data = message.get("data")
            if not isinstance(data, dict):
                continue
            raw_arena_id = data.get("arenaUniqueID")
            try:
                arena_id = _canonical_arena_id(raw_arena_id)
            except ValueError:
                continue
            if arena_id != expected_id:
                continue
            if len(matches) >= MAX_MATCHES:
                raise ValueError("python.log matched-message limit exceeded.")
            candidates: dict[str, dict[str, Any]] = {}
            for key in CANDIDATE_KEYS:
                if key not in data:
                    continue
                raw_value = _json_safe(data[key])
                encoded = json.dumps(raw_value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                if len(encoded) > MAX_JSON_VALUE_BYTES:
                    _append_warning(warnings, "candidate_value_too_large", line_number)
                    continue
                candidates["data." + key] = {"status": "unmapped", "rawValue": raw_value}
            type_id = message.get("typeId")
            if isinstance(type_id, bool) or not isinstance(type_id, (int, str)):
                type_id = None
            else:
                type_id = str(type_id)[:80]
            matches.append({
                "lineNumber": line_number,
                "sourcePath": source_path,
                "typeId": type_id,
                "arenaUniqueId": arena_id,
                "candidates": candidates,
            })
        except ValueError as error:
            code = str(error) if str(error) in {
                "message_parse_failed",
                "message_data_missing",
                "arena_id_missing_or_invalid",
            } else None
            if code is None:
                raise
            _append_warning(warnings, code, line_number)
        except (SyntaxError, TypeError, RecursionError, MemoryError):
            _append_warning(warnings, "message_parse_failed", line_number)

    status = "unmatched" if not matches else ("matched" if len(matches) == 1 else "ambiguous")
    return {
        "schemaVersion": SCHEMA_VERSION,
        "parser": {"name": PARSER_NAME, "version": PARSER_VERSION},
        "source": {
            "filename": "python.log",
            "sourcePath": source_path,
            "byteLength": len(raw_bytes),
            "sha256": hashlib.sha256(raw_bytes).hexdigest(),
        },
        "expectedArenaUniqueId": expected_id,
        "status": status,
        "matches": matches,
        "warnings": warnings,
    }

