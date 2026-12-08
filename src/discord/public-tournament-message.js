import { createHash } from 'node:crypto';

function markdownText(value, max = 180) {
  return String(value || '').replace(/[\\`*_{}\[\]()<>#+\-.!|]/g, '\\$&').replace(/[\r\n\u0000-\u001f]/g, ' ').slice(0, max);
}

export function formatPublicTournamentMessage(snapshot) {
  const pages = new Set(snapshot.view.pageIds);
  const fields = new Set(snapshot.view.publicFieldIds);
  const timestamp = Math.floor(Date.parse(snapshot.dataAsOf) / 1000);
  const header = [`**${markdownText(snapshot.event.name || 'Tournament', 120)}**`];
  if (snapshot.event.status) header.push(markdownText(snapshot.event.status, 20));
  const eventMeta = [snapshot.event.eventCode, snapshot.event.timezone].filter(Boolean).map((value) => markdownText(value, 60)).join(' · ');
  if (eventMeta) header.push(eventMeta);
  header.push(`Updated <t:${timestamp}:R> · Data as of <t:${timestamp}:F>`);

  const sections = [];
  if (snapshot.event.status === 'archived' && pages.has('standings') && fields.has('overall_standing') && fields.has('player_display_name')) {
    const podium = snapshot.standings.filter(row => row.rank >= 1 && row.rank <= 3 && row.displayName);
    if (podium.length) sections.push({heading: '**Final championship podium**', lines: podium.map(row => row.rank + '. ' + markdownText(row.displayName,100))});
  }
  if (pages.has('standings') || pages.has('team_roster') || pages.has('battle_scores') || pages.has('round_scores')) {
    const rows = [];
    if (snapshot.standings.length === 0) rows.push('No verified scores have been published yet.');
    else for (const row of snapshot.standings.slice(0, 24)) {
      const parts = [];
      if (row.rank !== null) parts.push(String(row.rank) + '.');
      const name = row.displayName ? `**${markdownText(row.displayName, 100)}**` : '';
      if (name) parts.push(name);
      if (row.team) parts.push(markdownText(row.team, 80));
      if (row.scoreTotalMicrounits !== null) parts.push((row.scoreTotalMicrounits / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 2 }));
      if (row.adjustmentNote) parts.push(markdownText(row.adjustmentNote,160));
      if (pages.has('battle_scores') && fields.has('published_battle_score')) {
        const scores = row.battleScores.slice(-3).map((score) => (score.scoreMicrounits / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 2 })).join(', ');
        if (scores) parts.push('Recent: ' + scores);
      }
      if (pages.has('round_scores') && fields.has('published_round_score')) {
        const scores = (row.roundScores || []).slice(-4).map((score) => `R${score.roundNumber}: ${(score.scoreMicrounits / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 2 })}`).join(', ');
        if (scores) parts.push('Rounds: ' + scores);
      }
      rows.push(parts.join(' · '));
    }
    sections.push({ heading: '**Standings**', lines: rows });
  }
  if (pages.has('event_schedule')) {
    const rows = snapshot.schedule.length === 0 ? ['No public schedule items are listed.'] : snapshot.schedule.slice(0, 12).map((item) => {
      const time = item.startsAt ? `<t:${Math.floor(Date.parse(item.startsAt) / 1000)}:f>` : '';
      const title = item.title ? markdownText(item.title, 130) : '';
      const status = item.status ? ` (${markdownText(item.status, 20)})` : '';
      return '• ' + [time, title].filter(Boolean).join(' — ') + status;
    });
    sections.push({ heading: '**Schedule**', lines: rows });
  }
  if (pages.has('awards') && fields.has('public_award_details')) {
    const awards = snapshot.awards || [];
    const rows = awards.length === 0 ? ['No host-approved public side-award details are listed.'] : awards.slice(0, 12).map((award) => {
      const scope = [award.phase, award.scoringNight, award.scope?.replaceAll('_', ' ')].filter(Boolean).map((value) => markdownText(value, 50)).join(' · ');
      const status = award.status ? ` (${markdownText(award.status, 20)})` : '';
      return `• **${markdownText(award.awardName, 100)}**${status}${scope ? ` — ${scope}` : ''}: ${markdownText(award.description, 300)}`;
    });
    sections.push({ heading: '**Public side awards**', lines: rows });
  }

  const footer = [
    `Projection ${markdownText(snapshot.sourceVersion, 40)}.`,
    'Full standings: use /standings (20 participants per page; set the page option to continue).',
    'Event details: use /event-status and /schedule (schedule also has a page option).',
    'Discord displays event times in your local time zone.',
    'Your records: use /status with your event code for the current round or next session, /receipt for your latest submission, /my-score for your latest score, or /my-submissions for recent entries.',
    'Not on the event roster? Contact the Tournament Administrator to link your Discord account privately.',
  ];
  const omissionNotice = 'Some approved entries are omitted from this channel post; use the commands below for complete pages.';
  const maxLength = 1950;
  const contentLines = [...header];
  let omitted = false;
  for (const section of sections) {
    const included = [];
    for (const line of section.lines) {
      const trial = [...contentLines, '', section.heading, ...included, line, omissionNotice, ...footer].join('\n');
      if (trial.length <= maxLength) included.push(line);
      else { omitted = true; break; }
    }
    if (included.length > 0) contentLines.push('', section.heading, ...included);
    if (included.length < section.lines.length) omitted = true;
  }
  const content = [...contentLines, ...(omitted ? [omissionNotice] : []), ...footer].join('\n');
  return Object.freeze({ content, contentSha256: createHash('sha256').update(content, 'utf8').digest('hex') });
}
