"""Process-local bridge for the bounded python.log candidate parser."""
from __future__ import annotations

import base64
import binascii
import json
import sys
from pathlib import Path

try:
    from battle_log_candidates import (
        DEFAULT_MAX_BYTES,
        parse_python_log_candidates,
    )
except ModuleNotFoundError:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from battle_log_candidates import (
        DEFAULT_MAX_BYTES,
        parse_python_log_candidates,
    )

MAX_REQUEST_BYTES = 24 * 1024 * 1024


def fail(code: str) -> None:
    sys.stdout.write(json.dumps({"error": {"code": code}}, separators=(",", ":")))
    raise SystemExit(2)


def main() -> None:
    try:
        request_bytes = sys.stdin.buffer.read(MAX_REQUEST_BYTES + 1)
        if len(request_bytes) > MAX_REQUEST_BYTES:
            fail("request_too_large")
        request = json.loads(request_bytes.decode("utf-8"))
        if not isinstance(request, dict):
            fail("invalid_request")
        encoded = request.get("logBase64")
        if not isinstance(encoded, str) or len(encoded) > ((DEFAULT_MAX_BYTES + 2) // 3) * 4:
            fail("invalid_log_bytes")
        try:
            raw_bytes = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError):
            fail("invalid_log_bytes")
        result = parse_python_log_candidates(
            raw_bytes,
            expected_arena_id=request.get("expectedArenaId"),
            source_path=request.get("sourcePath"),
        )
        sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    except SystemExit:
        raise
    except ValueError as error:
        text = str(error)
        safe_codes = {
            "A numeric arena ID is required.",
            "A supported python.log source path is required.",
            "A non-empty python.log byte buffer is required.",
            "python.log exceeds its configured size limit.",
            "python.log exceeds its configured line limit.",
            "python.log line limit is invalid.",
            "python.log is not valid UTF-8; no encoding fallback was attempted.",
            "python.log matched-message limit exceeded.",
            "python.log warning limit exceeded.",
        }
        fail("invalid_log_input" if text in safe_codes else "log_parse_failed")
    except Exception:
        fail("log_parse_failed")


if __name__ == "__main__":
    main()
