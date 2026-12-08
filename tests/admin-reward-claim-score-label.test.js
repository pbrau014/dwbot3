import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

test('admin claim review explains that the active formula determines numeric score impact', async () => {
  const [script, reviewView, page, participantPage] = await Promise.all([
    fs.readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8'),
    fs.readFile(new URL('../src/ui/admin-manual-claim-review-view.js', import.meta.url), 'utf8'),
    fs.readFile(new URL('../src/ui/index.html', import.meta.url), 'utf8'),
    fs.readFile(new URL('../src/participant-viewer/viewer.html', import.meta.url), 'utf8'),
  ]);
  assert.match(reviewView, /Accept as human-reviewed record field/);
  assert.match(reviewView, /active scoring formula determines whether this field changes numeric points/);
  assert.match(reviewView, /python\.log candidate:/);
  assert.match(reviewView, /participant claim \$\{comparison\} from the log candidate/);
  assert.match(reviewView, /Credits may include modifiers/);
  assert.match(reviewView, /I compared the participant claim with the available python\.log evidence/);
  assert.match(reviewView, /sourceComparisonReviewed:\s*sourceComparisonCheckbox\?\.checked === true/);
  assert.match(reviewView, /Review the available python\.log evidence and confirm the comparison before deciding this claim/);
  assert.match(page, /A reviewed field changes numeric points only if the active scoring formula uses that field/);
  assert.match(participantPage, /only a field used by the active tournament scoring formula affects numeric points/);
  assert.doesNotMatch(reviewView, /Accept and apply to score/);
  assert.match(script, /renderAdminManualClaimReview/);
});
