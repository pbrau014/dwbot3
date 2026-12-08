import json
from datetime import datetime
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker
import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
SCHEMA_PATH = REPO_ROOT / "schemas" / "protocol-v1.schema.json"
FIXTURES_PATH = REPO_ROOT / "tests" / "fixtures" / "protocol-v1-fixtures.json"


def _load_json(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


@pytest.fixture(scope="module")
def schema() -> dict:
    return _load_json(SCHEMA_PATH)


@pytest.fixture(scope="module")
def fixtures() -> dict:
    return _load_json(FIXTURES_PATH)


@pytest.fixture(scope="module")
def validator(schema: dict) -> Draft202012Validator:
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema, format_checker=FormatChecker())


def _utc(value: str) -> datetime:
    # Fixtures require UTC Z strings; convert Z for fromisoformat.
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def test_schema_is_draft_2020_12_and_strict(schema: dict) -> None:
    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert schema["additionalProperties"] is False
    assert set(schema["required"]) >= {
        "protocolVersion", "messageId", "senderDeviceId", "recipientDeviceId",
        "messageType", "schemaVersion", "createdAt", "expiresAt", "payload"
    }


@pytest.mark.parametrize("case_name", [
    "heartbeat_ping_minimal",
    "endpoint_update_notify_signed",
    "message_ack_with_correlation_and_state",
])
def test_valid_fixtures(case_name: str, fixtures: dict, validator: Draft202012Validator) -> None:
    case = next(item for item in fixtures["valid"] if item["name"] == case_name)
    errors = list(validator.iter_errors(case["envelope"]))
    assert not errors, f"{case_name}: {[error.message for error in errors]}"
    assert _utc(case["envelope"]["expiresAt"]) > _utc(case["envelope"]["createdAt"])


@pytest.mark.parametrize("case", [
    pytest.param("reject_unknown_top_level_property", id="unknown-property"),
    pytest.param("reject_malformed_sender_device_id", id="malformed-device-id"),
    pytest.param("reject_ack_missing_correlation_and_state", id="ack-requirements"),
    pytest.param("reject_unsupported_protocol_version", id="unsupported-version"),
    pytest.param("reject_bad_expiry_format", id="bad-expiry-format"),
])
def test_invalid_fixtures_rejected(case: str, fixtures: dict, validator: Draft202012Validator) -> None:
    item = next(entry for entry in fixtures["invalid"] if entry["name"] == case)
    errors = list(validator.iter_errors(item["envelope"]))
    assert errors, f"Expected rejection for {case}: {item['reason']}"


def test_semantic_expiry_order_is_checked_outside_json_schema(
    fixtures: dict, validator: Draft202012Validator
) -> None:
    case = fixtures["semantic_invalid"][0]
    envelope = case["envelope"]
    # Structurally valid: JSON Schema cannot compare two timestamp properties.
    assert not list(validator.iter_errors(envelope))
    # Runtime semantic rule: expiry must be strictly later than creation.
    assert _utc(envelope["expiresAt"]) <= _utc(envelope["createdAt"])
