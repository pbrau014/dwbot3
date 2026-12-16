# B04 catalog evidence inventory (baseline)

Baseline source: `src/scoring/metric-catalog.js` blob `41cf336598282f94ad75e34c4c946bd042edc3a7`. This is a source-code inventory, not independent proof of real-world field semantics or completeness. Mode, player/team scope and admissible range remain unverified unless established by separate evidence. Do not infer eligibility from an entry alone.

## Log candidates

| ID | Source path | Mapping status | Scoring eligibility | Unit / shape |
|---|---|---|---|---|
| damage | data.damage | verified_sample_mapping | yes | not specified in catalog |
| kills | data.shipsKilled | verified_sample_mapping | yes | not specified in catalog |
| credits | economicCurrency.credits | verified_visible_examples | no | not specified in catalog |
| ship_xp | economicCurrency.exp | verified_visible_examples | no | not specified in catalog |
| free_xp | economicCurrency.freeXP | verified_visible_examples | no | not specified in catalog |

## Manual fields

| ID | Evidence source | Unit | Shape | Scoring eligible |
|---|---|---|---|---|
| base_xp | Team Score screenshot | base_xp | integer | yes |
| damage_received | Detailed Report screenshot | damage | integer | no |
| warships_damaged | Detailed Report screenshot | ships | integer | yes |
| spotting_damage | Detailed Report screenshot | damage | integer | yes |
| potential_damage | Detailed Report screenshot | damage | integer | yes |
| warships_spotted | Detailed Report screenshot | ships | integer | yes |
| squadrons_spotted | Detailed Report screenshot | squadrons | integer | yes |
| capture_points | Detailed Report screenshot | points_pair | pair | no |
| defense_points | Detailed Report screenshot | points_pair | pair | no |
| objective_points | Detailed Report screenshot | points | integer | yes |
| key_area_defense | Detailed Report screenshot | points | integer | yes |
| points_deduction | Detailed Report screenshot | points | signed_integer | no |
| fires | Detailed Report screenshot | fires | integer | yes |
| incapacitated | Detailed Report screenshot | ships | integer | yes |
| aircraft_lost | Detailed Report screenshot | aircraft | integer | no |
| aircraft_damage | Detailed Report screenshot | damage | integer | yes |
| artillery_hits | Detailed Report screenshot | hits | integer | yes |
| artillery_damage | Detailed Report screenshot | damage | integer | yes |
| he_hits | Detailed Report screenshot | hits | integer | yes |
| he_damage | Detailed Report screenshot | damage | integer | yes |
| ap_hits | Detailed Report screenshot | hits | integer | yes |
| ap_damage | Detailed Report screenshot | damage | integer | yes |
| battle_duration | Detailed Report screenshot | seconds | integer | no |
| time_spent_in_battle | Detailed Report screenshot | seconds | integer | no |
| distance_traveled | Detailed Report screenshot | kilometers | decimal | no |

## Context fields

Each field below is `observed_key_unmapped` and is not score eligible; no unit, shape, mode, scope, range or automatic-persistence authority is asserted.

| ID | Source path |
|---|---|
| arena_unique_id | arenaUniqueID |
| battle_create_time | battleCreateTime |
| map_type_id | mapTypeId |
| game_mode | gameMode |
| pve | pve |
| team_build_type_id | teamBuildTypeId |
| team_id | teamId |
| winner_team_id | winnerTeamId |
| rank_info | rankInfo |
| team_ladder_place | teamLadderPlace |
| ship_id | shipId |
| bonus_currency | bonusCurrency |
| credits_compensation | creditsCompensation |
| credits_penalty | creditsPenalty |
| exp_penalty | expPenalty |
| crew_xp | economicCurrency.crewXP |
| elite_xp | economicCurrency.eliteXP |
| achievements | achievements |
| statist_achievements | statist_achievements |
| mastery_sign | mastery_sign |
| tasks_info | sseTasksInfo |
| killer_weapon | killerWeapon |
| account_leveling | accLeveling |
| aogas_factor | aogasFactor |
| has_arc | hasArc |
| is_afk | isAFK |
| is_leaver | isLeaver |
| is_team_killer | isTShooter |

## Evidence gaps and gates

- The structural Python log parser returns allowlisted raw candidates as unmapped; its existence is not evidence of scoring authorization. The Reader has a separate field-only extraction path for Damage and Kills, covered by existing synthetic tests.
- Validate mode, scope, source build, unit, value shape, range, missing/zero semantics, aggregation and provenance with authorized source evidence for every intended metric before promotion. Unknown is not zero.
- Saved v4 policies demand the exact catalog ID set and version; adding IDs requires a compatible versioned reader/migration and actual historical fixture coverage. No catalog IDs or policy semantics are changed here.
- Workbook scenario input slots and baseline, Race and Grand relationships are recorded in `docs/architecture/b04-b03-integration-preparation.md`; source-inventory fidelity passed B04.01 workflow #95. Native Excel calculation and full B04 acceptance remain separate gates.
