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


def test_current_stage_is_user_executed_with_gates_four_and_five_passed() -> None:
    state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    assert state["current_state"] == "STATE_5"
    assert state["permission_mode"] == "USER_EXECUTED"
    assert state["gates"]["GATE_3_IMPLEMENTATION_AUTHORIZED"] == "APPROVED"
    assert state["gates"]["GATE_4_OFFLINE_VERIFICATION_PASSED"] == "PASSED"
    assert state["gates"]["GATE_5_MANUAL_HOST_OPS_APPROVED"] == "PASSED"
    assert any(
        approval["gate"] == "GATE_5_MANUAL_HOST_OPS_APPROVED"
        and approval["approved_by"] == "user"
        for approval in state["human_approvals"]
    )
