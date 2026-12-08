import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const statePath = resolve(process.cwd(), 'docs/architecture/pipeline-state.json');
const errors = [];
let state;
try {
  state = JSON.parse(readFileSync(statePath, 'utf8'));
} catch (error) {
  console.error(`Cannot read/parse ${statePath}: ${error.message}`);
  process.exit(2);
}

const isLegacyPipelineState = typeof state.project === 'string' && state.project_id === undefined;
const requiredGates = isLegacyPipelineState
  ? [
    'GATE_0_AUDIT_COMPLETE', 'GATE_1_ADR_AND_CONTRACTS_APPROVED',
    'GATE_2_TRACK1_TESTS_CREATED', 'GATE_3_IMPLEMENTATION_AUTHORIZED',
    'GATE_4_OFFLINE_VERIFICATION_PASSED', 'GATE_5_MANUAL_HOST_OPS_APPROVED'
  ]
  : [
    'GATE_00_PREFLIGHT', 'GATE_01_SEED_PREVIEW', 'GATE_02_SEED_EXECUTION',
    'GATE_0_AUDIT_COMPLETE', 'GATE_1_ADR_AND_CONTRACTS_APPROVED',
    'GATE_2_TESTS_CREATED', 'GATE_3_IMPLEMENTATION_AUTHORIZED',
    'GATE_4_OFFLINE_VERIFICATION_PASSED', 'GATE_5_MANUAL_HOST_OPS_APPROVED',
    'GATE_RELEASE_AUTHORIZED'
  ];
const gateValues = new Set(['PENDING', 'PENDING_HUMAN', 'IN_PROGRESS', 'READY_FOR_REVIEW', 'APPROVED', 'PASSED', 'FAILED', 'BLOCKED', 'NOT_APPLICABLE']);
const humanOnly = new Set([
  'GATE_00_PREFLIGHT', 'GATE_01_SEED_PREVIEW', 'GATE_02_SEED_EXECUTION',
  'GATE_0_AUDIT_COMPLETE', 'GATE_1_ADR_AND_CONTRACTS_APPROVED',
  'GATE_2_TESTS_CREATED', 'GATE_3_IMPLEMENTATION_AUTHORIZED',
  'GATE_4_OFFLINE_VERIFICATION_PASSED', 'GATE_5_MANUAL_HOST_OPS_APPROVED',
  'GATE_RELEASE_AUTHORIZED'
]);
const stagePrerequisites = {
  STEP_00_PREFLIGHT: [],
  STEP_01_SEED_REVIEW: ['GATE_00_PREFLIGHT'],
  STATE_0: ['GATE_00_PREFLIGHT', 'GATE_01_SEED_PREVIEW'],
  STATE_1: ['GATE_0_AUDIT_COMPLETE'],
  STATE_2: ['GATE_1_ADR_AND_CONTRACTS_APPROVED'],
  STATE_3: ['GATE_2_TESTS_CREATED', 'GATE_3_IMPLEMENTATION_AUTHORIZED'],
  STATE_4: ['GATE_3_IMPLEMENTATION_AUTHORIZED'],
  STATE_5: ['GATE_4_OFFLINE_VERIFICATION_PASSED'],
  STEP_08_RELEASE_REVIEW: ['GATE_5_MANUAL_HOST_OPS_APPROVED']
};
const legacyStagePrerequisites = {
  STATE_0: [],
  STATE_1: ['GATE_0_AUDIT_COMPLETE'],
  STATE_2: ['GATE_1_ADR_AND_CONTRACTS_APPROVED'],
  STATE_3: ['GATE_2_TRACK1_TESTS_CREATED', 'GATE_3_IMPLEMENTATION_AUTHORIZED'],
  STATE_4: ['GATE_3_IMPLEMENTATION_AUTHORIZED'],
  STATE_5: ['GATE_4_OFFLINE_VERIFICATION_PASSED'],
};

if ((state.project_id ?? state.project) !== 'dwbot3-direct-internet-comms') errors.push('project identifier mismatch');
if (state.canonical_workspace !== String.raw`C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3`) errors.push('canonical_workspace mismatch');
if (state.canonical_remote !== 'https://github.com/pbrau014/dwbot3.git') errors.push('canonical_remote mismatch');
if (state.agent_may_create_human_approval !== undefined && state.agent_may_create_human_approval !== false) {
  errors.push('agent_may_create_human_approval must be false');
}
if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(String(state.verified_head_sha || ''))) errors.push('verified_head_sha is invalid');
const legacyPermissionByState = {
  STATE_0: 'READ_ONLY',
  STATE_1: 'DESIGN_ONLY',
  STATE_2: 'SCOPED_WRITE',
  STATE_3: 'AUTHORIZED_BRANCH_WRITE',
  STATE_4: 'TEST_AND_SCRIPT_GEN',
  STATE_5: 'USER_EXECUTED',
};
if (isLegacyPipelineState && legacyPermissionByState[state.current_state] !== state.permission_mode) {
  errors.push('permission_mode does not match current_state');
}
if (!state.gates || typeof state.gates !== 'object') errors.push('gates object missing');
for (const gate of requiredGates) {
  const value = state.gates?.[gate];
  if (!gateValues.has(value)) errors.push(`${gate} has invalid/missing value: ${String(value)}`);
}
if (!Array.isArray(state.human_approvals)) errors.push('human_approvals must be an array');

const approvals = state.human_approvals ?? [];
const approvalGates = new Set(approvals.map(a => a?.gate));
for (const gate of (isLegacyPipelineState
  ? ['GATE_1_ADR_AND_CONTRACTS_APPROVED', 'GATE_2_TRACK1_TESTS_CREATED', 'GATE_3_IMPLEMENTATION_AUTHORIZED', 'GATE_4_OFFLINE_VERIFICATION_PASSED', 'GATE_5_MANUAL_HOST_OPS_APPROVED']
  : humanOnly)) {
  if (['APPROVED', 'PASSED'].includes(state.gates?.[gate]) && !approvalGates.has(gate)) {
    errors.push(`${gate} is ${state.gates[gate]} without a matching user approval record`);
  }
}
for (const approval of approvals) {
  if (!approval.gate || !approval.approved_by || !approval.approved_at || !approval.scope || !approval.note) {
    errors.push('human approval record is incomplete');
  }
  if (/^(copilot|ai agent|agent)$/i.test(String(approval.approved_by ?? ''))) {
    errors.push('AI agents cannot be recorded as human approvers');
  }
}

const forIndex = process.argv.indexOf('--for');
if (forIndex !== -1) {
  const expected = process.argv[forIndex + 1];
  const prerequisitesByStage = isLegacyPipelineState ? legacyStagePrerequisites : stagePrerequisites;
  if (!expected || !Object.hasOwn(prerequisitesByStage, expected)) {
    errors.push('Usage: node scripts/validate-pipeline-state.mjs --for <STEP_00_PREFLIGHT|STEP_01_SEED_REVIEW|STATE_0|STATE_1|STATE_2|STATE_3|STATE_4|STATE_5|STEP_08_RELEASE_REVIEW>');
  } else {
    if (state.current_state !== expected) errors.push(`current_state is ${state.current_state}; requested stage is ${expected}. Only the user may advance current_state after review.`);
    for (const gate of prerequisitesByStage[expected]) {
      if (!['APPROVED', 'PASSED'].includes(state.gates?.[gate]) || !approvalGates.has(gate)) {
        errors.push(`${expected} requires ${gate} to be approved with a matching user approval record`);
      }
    }
    if (expected === 'STATE_0') {
      if (['REQUIRED', 'USER_EXECUTED'].includes(state.repo_seed_status)) {
        if (state.gates?.GATE_02_SEED_EXECUTION !== 'APPROVED' || !approvalGates.has('GATE_02_SEED_EXECUTION')) {
          errors.push('STATE_0 requires user-approved source seeding when repo_seed_status is REQUIRED or USER_EXECUTED');
        }
      } else if (state.repo_seed_status === 'NOT_REQUIRED') {
        if (state.gates?.GATE_02_SEED_EXECUTION !== 'NOT_APPLICABLE') errors.push('When seeding is not required, GATE_02_SEED_EXECUTION must be NOT_APPLICABLE');
      } else {
        errors.push('STATE_0 requires repo_seed_status to be USER_EXECUTED or NOT_REQUIRED');
      }
    }
  }
}

if (errors.length) {
  console.error('PIPELINE STATE INVALID OR STAGE NOT AUTHORIZED:');
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log(`PIPELINE STATE OK${forIndex !== -1 ? ` FOR ${state.current_state}` : ''}. This does not prove repository facts or gate evidence.`);
