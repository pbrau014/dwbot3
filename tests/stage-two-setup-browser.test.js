import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { QUESTIONNAIRE_CATALOG } from '../src/setup/tournament-questionnaire.js';

const browser = process.env.DWBOT_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url));

test('Chromium exercises first setup, returning bypass and repair of a failed prerequisite', {
  skip: browser ? false : 'Set DWBOT_TEST_BROWSER to a local Chromium executable.',
}, async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'dwbot-stage-two-browser-'));
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      if (pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(page());
        return;
      }
      if (pathname === '/catalog') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(QUESTIONNAIRE_CATALOG));
        return;
      }
      if (!/^\/src\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.js$/i.test(pathname)) {
        res.writeHead(404).end();
        return;
      }
      const asset = await readFile(path.join(sourceRoot, pathname.slice(5)));
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(asset);
    } catch {
      res.writeHead(404).end();
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { stdout } = await promisify(execFile)(browser, [
      '--headless', '--disable-background-networking', '--no-first-run', '--no-default-browser-check',
      '--disable-component-update', '--disable-sync', '--disable-extensions', '--disable-gpu',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--user-data-dir=' + profile, '--virtual-time-budget=5000', '--dump-dom', 'http://127.0.0.1:' + server.address().port,
    ], { timeout: 30_000, windowsHide: true });
    assert.match(stdout, /data-synthetic-result="passed"/, stdout.match(/<output[^>]*>[\s\S]*?<\/output>/)?.[0] || stdout.slice(-1800));
  } finally {
    try {
      await new Promise(resolve => server.close(resolve));
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
});

function page() {
  return `<!doctype html><meta charset="utf-8"><main></main><output></output>
<script type="module">
import { mountPilotSetup } from '/src/ui/pilot-setup.js';
import { createPilotSetup } from '/src/domain/pilot-setup.js';
import { createPilotStarterAnswers } from '/src/domain/pilot-starter-defaults.js';
import { createFourNightSchedule, FOUR_NIGHT_BETA_FORMAT, SINGLE_NIGHT_PILOT_FORMAT } from '/src/domain/four-night-beta.js';
const root = document.querySelector('main');
const output = document.querySelector('output');
const check = (condition, label) => { if (!condition) throw new Error(label); };
const button = text => [...root.querySelectorAll('button')].find(item => item.textContent === text);
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
let preferences = { revision: 0, timezone: 'America/Chicago', publish: true, reader: true,
  startWithWindows: false, signedUpdateFormats: ['signed_file'], signedUpdatePublishLocation: 'public_information_channel' };
let backup = false;
let repairs = 0;
const request = async (url, options) => {
  switch (url) {
    case '/api/setup/pilot': return { revision: 1, draft: {}, applicationReady: backup };
    case '/api/setup/application-preferences':
      if (options?.method === 'POST') preferences = { ...JSON.parse(options.body), revision: 1 };
      return preferences;
    case '/api/setup/application-readiness': return { ready: backup, checks: [{
      id: 'backup-schedule', label: 'Local backup', status: backup ? 'ready' : 'blocked',
      detail: backup ? '' : 'Check available disk space and retry local backup.',
    }] };
    case '/api/admin/backups': return { primary: { backupExists: backup, state: 'scheduled' } };
    case '/api/setup/pilot/backup':
      check(options?.method === 'POST', 'backup repair method'); repairs++; backup = true; return { ready: true };
    case '/api/setup/credentials': return { credentials: [] };
    case '/api/setup/discord-workspace': return { workspaces: [] };
    default: throw new Error('Unexpected request ' + url);
  }
};
try {
  await mountPilotSetup({ root, request });
  await tick();
  const next = 'Continue to tournament selection';
  check(button(next)?.disabled, 'first launch must be gated');
  check(root.textContent.includes('Check available disk space'), 'missing targeted recovery copy');
  check([...root.querySelectorAll('input')].some(input => input.value === 'America/Chicago'), 'missing detected zone');
  await button('Retry local backup').onclick();
  check(button(next).disabled, 'unsaved preferences must block progression');
  await button('Save application defaults').form.onsubmit(new Event('submit', { cancelable: true }));
  check(!button(next).disabled, 'completed prerequisites should allow progression');
  button(next).click();
  await tick();
  check(root.querySelector('h1').textContent === 'One-night or four-night tournament?', 'tournament selection expected');
  await mountPilotSetup({ root, request });
  check(root.querySelector('h1').textContent === 'One-night or four-night tournament?', 'returning admin should bypass setup');
  backup = false;
  await mountPilotSetup({ root, request });
  await tick();
  check(button(next)?.disabled, 'returning admin must see newly failed prerequisite');
  await button('Retry local backup').onclick();
  check(!button(next).disabled && repairs === 2, 'targeted retry must restore progression');
  button(next).click();
  await tick();
  check(root.querySelector('h1').textContent === 'One-night or four-night tournament?', 'recovery should return to selection');
  const catalog = await (await fetch('/catalog')).json();
  for(const [format,file] of [[SINGLE_NIGHT_PILOT_FORMAT,'single-night'],[FOUR_NIGHT_BETA_FORMAT,'four-night']]) {
    const { mountOrganizer } = await import('/src/ui/'+file+'-organizer.js');
    const draft = createPilotSetup(new Date().toISOString(),null,null,null,'UTC');
    draft.format=format;
    draft.extra.no_show_restart_faults='';
    if (format===FOUR_NIGHT_BETA_FORMAT) draft.nights=createFourNightSchedule(draft);
    const state={catalog,draft,discordEnabled:false,controls:createPilotStarterAnswers(),issues:[],applicationReady:true,backup:'ready',participants:[]};
    await mountOrganizer({root,initialState:state,request:async path=>{
      if(path.startsWith('/api/setup/pilot/rulebooks/')) return {paragraphs:['Selected '+path.split('/').pop()]};
      throw Error('unexpected autosave');
    }});
    check(root.querySelector('#pilot-no_show_restart_faults')?.value==='' && draft.extra.no_show_restart_faults==='',file+' inserted an answer');
    check(!root.querySelector('#pilot-publish') && !root.querySelector('#pilot-signed_update_publish_location'),file+' offered inactive Discord');
    button('Edit communication').click();
    check(document.activeElement.id==='pilot-reader',file+' communication navigation missed the Reader');
    const reference=root.querySelector('#pilot-rulebook');
    const preview=reference.parentElement.parentElement.querySelector('details');
    preview.open=true;
    await tick();
    check(preview.textContent.includes('Selected pilot'),'pilot text absent');
    const scoring=draft.metric;
    reference.value='season';
    reference.dispatchEvent(new Event('change'));
    await tick();
    check(preview.textContent.includes('Selected season') && !preview.textContent.includes('Selected pilot'),'stale rulebook text');
    check(draft.rulebook==='season' && draft.metric===scoring,'document changed scoring');
    if(format===SINGLE_NIGHT_PILOT_FORMAT) {
      const select=id=>{
        const field=root.querySelector('#pilot-metric');
        check(field.options.length===19,'scoring choices must match the eligible catalog');
        field.value=id;
        field.dispatchEvent(new Event('change'));
      };
      select('spotting_damage');
      check(root.querySelector('#pilot-required-spotting_damage').disabled && !root.querySelector('#pilot-required-damage').checked,'primary selection left Damage required');
      root.querySelector('#pilot-required-fires').click();
      const pool=root.querySelector('#pilot-pool');
      pool.value='1234';
      pool.dispatchEvent(new Event('input'));
      select('kills');
      select('spotting_damage');
      check(draft.pool===1234 && draft.requiredMetrics.includes('fires'),'switching metrics lost a saved coefficient or required statistic');
    } else {
      for(const [key,value] of [['night-2-map','New Dawn'],['night-2-mode','Domination'],['night-2-kills-metric','base_xp'],
          ['night-4-damage-metric','spotting_damage'],['night-4-kills-metric','fires']]){
        const input=root.querySelector('#pilot-'+key);
        check(input && [...input.options].some(o=>o.value===value),'missing choice '+key);
        input.value=value;
        input.dispatchEvent(new Event('change'));
      }
      check(!root.querySelector('#pilot-night-3-damage-metric'),'race should use the time equation');
      check(root.querySelector('#pilot-night-4-required-fires').disabled,'scoring inputs cannot be unchecked');
      check(!root.querySelector('#pilot-night-4-required-damage').checked,'replaced damage was still required');
      check(draft.nights[1].map==='New Dawn' && draft.nights[1].mode==='Domination' && !draft.nights[0].map,'night selection leaked');
      check(draft.nights[3].formulaInputs.kills==='fires' && draft.nights[3].formulaInputs.damage==='spotting_damage','lost Grand inputs');
    }
  }
  output.dataset.syntheticResult = 'passed';
} catch (error) {
  output.dataset.syntheticResult = 'failed';
  output.textContent = error.stack;
}
</script>`;
}
