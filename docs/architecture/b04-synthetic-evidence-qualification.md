# B04 synthetic evidence qualification

The catalog inventory contains 58 entries. The synthetic route fixture supplies a BattleResults example for Damage and Kills and three currency examples. It contains invented values and cannot establish real-game semantics or mode coverage.

| Metric | Evidence path and shape | Scope of verification |
|---|---|---|
| Damage | data.damage, nonnegative safe integer | Selected participant score extraction and synthetic arena match |
| Kills | data.shipsKilled, nonnegative safe integer | Selected participant score extraction and synthetic arena match |
| Credits | economicCurrency subtype credits, amount | Supplemental structural candidate, modifiers require qualification |
| Ship XP | economicCurrency subtype exp, amount | Supplemental structural candidate, distinct from Base XP |
| Free XP | economicCurrency subtype freeXP, amount | Supplemental structural candidate |
| Base XP | Team Score screenshot, manual integer | No automatic log mapping |
| Remaining manual fields | Catalog screenshot source and declared shape | Source-backed mode, scope and range qualification outstanding |
| Context fields | Catalog log paths | Context only, field semantics and coverage outstanding |

The structural parser uses subtype and amount for currency entries. Catalog currency paths describe the containing category and require the structural crosswalk for extraction. Only Damage and Kills enter the score-only log path. The score-only path checks the selected arena and rejects invalid values. The server must still verify retained evidence, identity, opening authority and selection.

The remaining catalog entries require independent real-world evidence, including source build, mode, participant or team scope, units, shape, range, aggregation and missing/zero semantics. No catalog eligibility or saved policy changes are made by this audit.
