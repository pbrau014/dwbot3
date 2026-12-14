import json
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[3]
STATE_PATH = ROOT / "docs" / "architecture" / "pipeline-state.json"
SCHEMA_PATH = ROOT / "docs" / "architecture" / "pipeline-state.schema.json"


def test_pipeline_state_matches_schema() -> None:
    state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    errors = list(Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(state))
    assert not errors, [error.message for error in errors]


def test_canonical_workspace_remote_and_approval_lock() -> None:
    state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    assert state["canonical_workspace"] == r"C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3"
    assert state["canonical_remote"] == "https://github.com/pbrau014/dwbot3.git"
    assert state["agent_may_create_human_approval"] is False
    assert all(approval["approved_by"] == "user" for approval in state["human_approvals"])
    assert "GATE_3_IMPLEMENTATION_AUTHORIZED" in {approval["gate"] for approval in state["human_approvals"]}


def test_current_stage_has_matching_permission_and_recorded_implementation_approval() -> None:
    state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    # The owner explicitly returned this project from STATE_5 to STATE_3.
    # Historical gate receipts are not fresh acceptance of a later build.
    permissions = {
        "STATE_3": "AUTHORIZED_BRANCH_WRITE",
        "STATE_4": "TEST_AND_SCRIPT_GEN",
        "STATE_5": "USER_EXECUTED",
    }
    assert state["current_state"] in permissions
    assert state["permission_mode"] == permissions[state["current_state"]]
    assert any(
        approval["gate"] == "GATE_3_IMPLEMENTATION_AUTHORIZED"
        and approval["approved_by"] == "user"
        for approval in state["human_approvals"]
    )


def test_historical_verification_and_host_approval_are_preserved() -> None:
    state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    assert state["gates"]["GATE_3_IMPLEMENTATION_AUTHORIZED"] == "APPROVED"
    assert state["gates"]["GATE_4_OFFLINE_VERIFICATION_PASSED"] == "PASSED"
    assert state["gates"]["GATE_5_MANUAL_HOST_OPS_APPROVED"] == "PASSED"
    assert any(
        approval["gate"] == "GATE_5_MANUAL_HOST_OPS_APPROVED"
        and approval["approved_by"] == "user"
        for approval in state["human_approvals"]
    )
