import { readClosedRoundOpeningAuthority, matchesRoundOpeningInputs } from './round-opening-authority.js';
import { matchesCurrentRoundEvidence, commonRoundEvidence } from './round-evidence-receipt.js';
import { randomUUID } from 'node:crypto';
import { classifyLegacyStandardReceiptTransition } from '../scoring/legacy-standard-receipt.js';
const IDENTIFIER = /^[A-Za-z0-9_-]{1,80}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function validId(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) throw new Error(label + ' is invalid.');
  return value;
}

function validText(value, label, maxLength = 100) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(label + ' is invalid.');
  return value.trim();
}

function validTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error('Score calculation time must be normalized UTC.');
  return value;
}

function encodeResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Structured score result must be a JSON object.');
  let encoded;
  try { encoded = JSON.stringify(value); } catch { throw new Error('Structured score result must be JSON-compatible.'); }
  if (typeof encoded !== 'string' || Buffer.byteLength(encoded, 'utf8') > 1_000_000) throw new Error('Structured score result exceeds its size limit.');
  return encoded;
}

export function createScoreResultsRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function' || typeof opened.db.exec !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  const db = opened.db;
  const eventRuleSet = db.prepare('SELECT scoring_rule_set_id, status FROM events WHERE event_id = ?');
  const ruleSet = db.prepare('SELECT status FROM scoring_rule_sets WHERE rule_set_id = ?');
  const recordScope = db.prepare('SELECT submission_id FROM reconciled_records WHERE record_id = ?');
  const submissionScope = db.prepare('SELECT event_id FROM submissions WHERE submission_id = ?');
  const existingResult = db.prepare(
    'SELECT score_result_id, structured_result_json, score_total_microunits FROM score_results ' +
    'WHERE event_id = ? AND submission_id IS ? AND record_id IS ? AND rule_set_id = ? AND calculation_version = ? AND inputs_sha256 = ? LIMIT 1',
  );
  const insertResult = db.prepare(
    'INSERT INTO score_results (score_result_id, event_id, submission_id, record_id, rule_set_id, calculation_version, inputs_sha256, structured_result_json, score_total_microunits, calculated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );

  function saveCalculatedResult({
    scoreResultId, eventId, submissionId = null, recordId = null, ruleSetId,
    calculationVersion, inputsSha256, structuredResult, scoreTotalMicrounits, calculatedAt,
  } = {}) {
    const resultId = validId(scoreResultId, 'Score result ID');
    const eventKey = validId(eventId, 'Event ID');
    const submissionKey = validId(submissionId, 'Submission ID', true);
    const recordKey = validId(recordId, 'Reconciled record ID', true);
    if (recordKey !== null && submissionKey === null) throw new Error('A reconciled score record requires its submission ID.');
    const ruleKey = validId(ruleSetId, 'Scoring rule set ID');
    const version = validText(calculationVersion, 'Scoring calculation version');
    if (typeof inputsSha256 !== 'string' || !SHA256.test(inputsSha256)) throw new Error('Score input fingerprint must be a lowercase SHA-256 hash.');
    const structuredJson = encodeResult(structuredResult);
    if (!Number.isSafeInteger(scoreTotalMicrounits)) throw new Error('Score total must be a safe integer in microunits.');
    const timestamp = validTimestamp(calculatedAt);

    db.exec('BEGIN IMMEDIATE');
    try {
      const event = eventRuleSet.get(eventKey);
      if (!event) throw new Error('Score event was not found.');
      if (event.scoring_rule_set_id !== ruleKey) throw new Error('Scoring rule set does not match the event configuration.');
      const rules = ruleSet.get(ruleKey);
      if (!rules || rules.status !== 'active') throw new Error('Only an active scoring rule set may produce an authoritative score result.');
      if (submissionKey !== null) {
        const submission = submissionScope.get(submissionKey);
        if (!submission || submission.event_id !== eventKey) throw new Error('Score submission must belong to the supplied event.');
      }
      if (recordKey !== null) {
        const scope = recordScope.get(recordKey);
        if (!scope || scope.submission_id !== submissionKey) throw new Error('Score record must belong to the supplied submission.');
      }
      const existing = existingResult.get(eventKey, submissionKey, recordKey, ruleKey, version, inputsSha256);
      if (existing) {
        if (existing.structured_result_json !== structuredJson || existing.score_total_microunits !== scoreTotalMicrounits) {
          throw new Error('The same score inputs and calculation version produced a different stored result.');
        }
        db.exec('COMMIT');
        return Object.freeze({ scoreResultId: existing.score_result_id, reused: true, calculatedAt: timestamp });
      }
      insertResult.run(resultId, eventKey, submissionKey, recordKey, ruleKey, version, inputsSha256,
        structuredJson, scoreTotalMicrounits, timestamp);
      db.exec('COMMIT');
      return Object.freeze({ scoreResultId: resultId, reused: false, calculatedAt: timestamp });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function saveRoundCalculation({eventId,roundNumber,configurationId,ruleSetId,calculation,inputEvidence,calculatedAt,actor,insideTransaction=false}) {
    validId(eventId,'Event ID');validId(configurationId,'Configuration ID');validId(ruleSetId,'Rule set ID');validTimestamp(calculatedAt);
    if(actor?.role!=='administrator' || !Number.isSafeInteger(roundNumber) || roundNumber<1 || !calculation || !SHA256.test(calculation.inputsHash||'') || !SHA256.test(calculation.sourceSha256||'') || !Array.isArray(calculation.results) || !calculation.results.length || !inputEvidence) throw new Error('Invalid authoritative round calculation.');
    if(typeof opened.adminAudit?.insertInTransaction!=='function') throw new Error('Round score audit persistence is required.');
    const version=validText(calculation.version,'Calculation version');
    const rows=calculation.results.map(result=>{
      validId(result.participantId,'Score participant ID');
      if(typeof result.score!=='number' || !Number.isFinite(result.score) || result.score<0 || !Number.isSafeInteger(Math.round(result.score*1000000))) throw new Error('Round score exceeds microunit storage range.');
      return {participantId:result.participantId,microunits:Math.round(result.score*1000000),json:encodeResult({roundNumber,configurationId,participantId:result.participantId,calculation,inputEvidence,storageConversion:'nearest_microunit_half_up_nonnegative'})};
    });
    if(new Set(rows.map(row=>row.participantId)).size!==rows.length) throw new Error('Duplicate round score participant.');
    if(insideTransaction && !db.isTransaction) throw new Error('Caller-owned round score persistence requires an active transaction.');
    if(!insideTransaction) db.exec('BEGIN IMMEDIATE');
    try {
      const event=eventRuleSet.get(eventId);
      const rules=db.prepare('SELECT status,source_sha256 FROM scoring_rule_sets WHERE rule_set_id=?').get(ruleSetId);
      const config=db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get(eventId);
      if(event?.status!=='active' || event.scoring_rule_set_id!==ruleSetId || rules?.status!=='active' || rules.source_sha256!==calculation.sourceSha256 || config?.event_configuration_id!==configurationId) throw new Error('Round scoring authority or configuration is not current.');
      const authority=readClosedRoundOpeningAuthority({db,eventId,roundNumber});
      const roster=authority.participants.map(row=>row.participant_id);
      if(authority.blockers.length||roster.length!==rows.length||rows.some(row=>!roster.includes(row.participantId))||
         !matchesRoundOpeningInputs(authority,inputEvidence)) throw Object.assign(new Error('Round calculation does not match frozen opening authority.'),{code:'round_opening_authority_mismatch'});
      if(!matchesCurrentRoundEvidence(opened.eventGames?.getRoundEvidenceForReceipt({eventId,roundNumber}),inputEvidence)) throw Object.assign(new Error('Round calculation evidence no longer matches current verified assignments.'),{code:'round_evidence_receipt_mismatch'});
      const results=[];
      for(const row of rows){
        const prior=db.prepare('SELECT score_result_id,rule_set_id,score_total_microunits,structured_result_json FROM score_results WHERE event_id=? AND participant_id=? AND round_number=? AND event_configuration_id=? AND calculation_version=? AND inputs_sha256=?').get(eventId,row.participantId,roundNumber,configurationId,version,calculation.inputsHash);
        if(prior){
          if(prior.rule_set_id!==ruleSetId||prior.score_total_microunits!==row.microunits||prior.structured_result_json!==row.json)
            throw new Error('Identical round inputs produced different evidence.');
          results.push({scoreResultId:prior.score_result_id,reused:true});continue;
        }
        // A historical standard receipt can differ solely because an older
        // mapper recorded a non-scoring Grand timing default. Never silently
        // create a new score revision for that format transition.
        if(['damage','kills'].includes(calculation.kind)&&Array.isArray(calculation.scoreInputDefaults)&&
           !calculation.scoreInputDefaults.some(item=>item?.field==='grand_elapsed_seconds')){
          const historicalRows=db.prepare('SELECT inputs_sha256,structured_result_json FROM score_results WHERE event_id=? AND participant_id=? AND round_number=? AND event_configuration_id=? AND rule_set_id=? AND calculation_version=? AND inputs_sha256<>?')
            .iterate(eventId,row.participantId,roundNumber,configurationId,ruleSetId,version,calculation.inputsHash);
          const current=JSON.parse(row.json);
          for(const candidate of historicalRows){
            let historical;
            try{historical=JSON.parse(candidate.structured_result_json);}catch{continue;}
            if(historical?.calculation?.inputsHash!==candidate.inputs_sha256)continue;
            const compatibility=classifyLegacyStandardReceiptTransition({historical,current});
            if(compatibility.compatible)throw Object.assign(new Error('Historical score receipt format differs; explicit compatibility reconciliation is required.'),{code:'historical_score_receipt_compatibility_required'});
          }
        }
        const scoreResultId=randomUUID();
        db.prepare('INSERT INTO score_results (score_result_id,event_id,participant_id,round_number,event_configuration_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(scoreResultId,eventId,row.participantId,roundNumber,configurationId,ruleSetId,version,calculation.inputsHash,row.json,row.microunits,calculatedAt);
        results.push({scoreResultId,reused:false});
      }
      if(results.some(result=>!result.reused)) opened.adminAudit.insertInTransaction({actor,action:'round.score.calculate',targetType:'event',targetId:eventId,occurredAt:calculatedAt,after:{roundNumber,configurationId,inputsHash:calculation.inputsHash,participantCount:rows.length}});
      if(!insideTransaction) db.exec('COMMIT');return Object.freeze({eventId,roundNumber,results});
    }catch(error){if(!insideTransaction) db.exec('ROLLBACK');throw error;}
  }

  function getRoundCalculationStatus({eventId,roundNumber,configurationId,ruleSetId,calculationVersion,inputsSha256,sourceSha256,participantIds,selectionMarkers}={}) {
    validId(eventId,'Event ID');validId(configurationId,'Configuration ID');validId(ruleSetId,'Rule set ID');
    const version=validText(calculationVersion,'Calculation version');
    if(!Number.isSafeInteger(roundNumber)||roundNumber<1||!SHA256.test(inputsSha256||'')||!SHA256.test(sourceSha256||'')||!Array.isArray(participantIds)||!participantIds.length||participantIds.some(id=>!IDENTIFIER.test(id))||new Set(participantIds).size!==participantIds.length||!Array.isArray(selectionMarkers)) throw new Error('Round score status request is invalid.');
    const ids=[...participantIds].sort();
    const markerMap=new Map();
    for(const marker of selectionMarkers){
      validId(marker?.participantId,'Selection marker participant ID');validTimestamp(marker.selectedAt);
      if(!ids.includes(marker.participantId)) throw new Error('Selection marker is outside the current round cohort.');
      const prior=markerMap.get(marker.participantId);
      if(!prior||marker.selectedAt>prior) markerMap.set(marker.participantId,marker.selectedAt);
    }
    const blockers=[];
    const event=db.prepare('SELECT status,scoring_rule_set_id FROM events WHERE event_id=?').get(eventId);
    if(event?.status!=='active') blockers.push({code:'event_not_active'});
    if(event?.scoring_rule_set_id!==ruleSetId) blockers.push({code:'scoring_rule_set_not_current'});
    const rules=db.prepare('SELECT status,source_sha256 FROM scoring_rule_sets WHERE rule_set_id=?').get(ruleSetId);
    if(rules?.status!=='active'||rules.source_sha256!==sourceSha256) blockers.push({code:'scoring_rule_set_source_not_active'});
    const latestConfiguration=db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get(eventId);
    if(latestConfiguration?.event_configuration_id!==configurationId) blockers.push({code:'round_configuration_is_not_current'});
    const authority=readClosedRoundOpeningAuthority({db,eventId,roundNumber});
    blockers.push(...authority.blockers);
    const currentRoster=authority.participants.map(row=>row.participant_id).sort();
    if(currentRoster.length!==ids.length||currentRoster.some((id,index)=>id!==ids[index])) blockers.push({code:'frozen_roster_mismatch'});
    const stored=db.prepare('SELECT participant_id,calculated_at,structured_result_json FROM score_results WHERE event_id=? AND round_number=? AND event_configuration_id=? AND rule_set_id=? AND calculation_version=? AND inputs_sha256=? ORDER BY participant_id')
      .all(eventId,roundNumber,configurationId,ruleSetId,version,inputsSha256);
    const storedByParticipant=new Map(stored.map(row=>[row.participant_id,row.calculated_at]));
    if(stored.length){
      const receipt=commonRoundEvidence(stored);
      if(!matchesRoundOpeningInputs(authority,receipt)) blockers.push({code:'stored_round_opening_authority_mismatch'});
      else if(!matchesCurrentRoundEvidence(opened.eventGames?.getRoundEvidenceForReceipt({eventId,roundNumber}),receipt)) blockers.push({code:'stored_round_evidence_receipt_mismatch'});
    }
    let currentScoreParticipantCount=0;
    const currentTimes=[];
    for(const participantId of ids){
      const calculatedAt=storedByParticipant.get(participantId);
      const selectedAt=markerMap.get(participantId);
      if(!selectedAt){blockers.push({code:'record_freshness_unavailable',participantId});continue;}
      if(calculatedAt&&calculatedAt>=selectedAt){currentScoreParticipantCount++;currentTimes.push(calculatedAt);}
    }
    const authoritativeScoreAvailable=blockers.length===0&&currentScoreParticipantCount===ids.length;
    return Object.freeze({calculationAllowed:blockers.length===0,authoritativeScoreAvailable,
      storedParticipantCount:storedByParticipant.size,participantCount:ids.length,currentScoreParticipantCount,
      calculatedAt:authoritativeScoreAvailable?currentTimes.sort().at(-1):null,blockers:Object.freeze(blockers)});
  }
  return Object.freeze({ saveCalculatedResult, saveRoundCalculation, getRoundCalculationStatus });
}



