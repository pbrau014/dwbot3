/** Validate cohort boundaries before deriving any scoring inputs. */
export function assessRoundCohort(evidence) {
 if(!evidence || !Array.isArray(evidence.games) || !Array.isArray(evidence.participants) || !Array.isArray(evidence.assignments)) throw new Error('Round evidence is invalid.');
 const games=evidence.games.filter(game=>game.status!=='void');
 const blockers=[...(evidence.openingAuthorityBlockers||[])];
 const expectedGames=evidence.gamesPerPlayer ?? (evidence.singleGamePilot===true ? 1 : 7);
 if(!Number.isSafeInteger(expectedGames)||expectedGames<1) throw new Error('Expected game count is invalid.');
 if(games.length!==expectedGames) blockers.push({code:evidence.gamesPerPlayer!=null?'round_game_count_mismatch':expectedGames===1?'pilot_profile_requires_one_game':'workbook_profile_requires_seven_games',actual:games.length,...(evidence.gamesPerPlayer!=null?{expected:expectedGames}:{})});
 if(games.some(game=>game.status!=='closed')) blockers.push({code:'games_not_closed'});
 const kinds=new Set(games.map(game=>game.score_kind));
 if(kinds.size!==1) blockers.push({code:'mixed_or_missing_score_kind'});
 const primaryMetrics=new Set(games.map(game=>game.primary_metric||game.score_kind));
 if(primaryMetrics.size!==1) blockers.push({code:'mixed_or_missing_primary_metric'});
 const configurations=new Set(games.map(game=>game.event_configuration_id));
 if(configurations.size!==1) blockers.push({code:'mixed_or_missing_configuration'});
 const participants=evidence.participants.map(participant=>participant.participant_id);
 if(!participants.length || new Set(participants).size!==participants.length) blockers.push({code:'invalid_or_empty_roster'});
 const gameIds=new Set(games.map(game=>game.game_id));
 const grouped=new Map();
 for(const assignment of evidence.assignments) {
  for(const blocker of assignment.evidenceBlockers||[]) blockers.push(blocker);
  if(!gameIds.has(assignment.game_id)) continue;
  if(!participants.includes(assignment.participant_id)){blockers.push({code:'assignment_outside_roster',submissionId:assignment.submission_id});continue;}
  const key=assignment.participant_id+':'+assignment.game_id;
  if(grouped.has(key)) blockers.push({code:'duplicate_participant_game',participantId:assignment.participant_id,gameId:assignment.game_id});
  grouped.set(key,assignment);
 }
 for(const participantId of participants) for(const game of games) if(!grouped.has(participantId+':'+game.game_id)) blockers.push({code:'missing_participant_game',participantId,gameId:game.game_id});
 return Object.freeze({complete:blockers.length===0,scoreKind:kinds.size===1?[...kinds][0]:null,primaryMetric:primaryMetrics.size===1?[...primaryMetrics][0]:null,configurationId:configurations.size===1?[...configurations][0]:null,participantCount:participants.length,gameCount:games.length,blockers:Object.freeze(blockers)});
}
