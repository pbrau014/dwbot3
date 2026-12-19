import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mountPilotSetup, communicationControl } from '../src/ui/pilot-setup.js';
import { SINGLE_NIGHT_PILOT_FORMAT } from '../src/domain/four-night-beta.js';

const preferences = { revision: 1, timezone: 'UTC', publish: true, reader: true,
  signedUpdateFormats: ['signed_file', 'signed_text'], signedUpdatePublishLocation: 'public_information_channel' };
const preferencesPath = '/api/setup/application-preferences';

class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.dataset = {}; this.disabled = false; this.attributes = new Map(); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  addEventListener() {}
  querySelector() { return null; }
}

test('communication selector distinguishes active connections from a saved mode awaiting restart', async () => {
  const previous=globalThis.document;
  globalThis.document={createElement:tag=>new Element(tag)};
  try {
    const panel=communicationControl(async(path,input)=>{
      assert.equal(path,'/api/setup/communication-mode');
      assert.deepEqual(JSON.parse(input.body),{mode:'offline',revision:2});
      return {mode:'offline',activeMode:'hybrid',revision:3,restartRequired:true};
    },{mode:'hybrid',activeMode:'hybrid',revision:2});
    const [label,save,status]=panel.children;
    const select=label.children[0];
    assert.deepEqual(select.children.map(item=>item.value),['hybrid','tunnel','discord','offline']);
    select.value='offline';
    await save.onclick();
    assert.match(status.textContent,/Active mode: Hybrid.*Restart DWBot to apply Offline/);
  } finally {globalThis.document=previous;}
});

test('keeps setup errors visible without making an unhandled second request', async () => {
  const previous = { document: globalThis.document, history: globalThis.history, FormData: globalThis.FormData };
  const body = { dataset: {} };
  globalThis.document = { body, createElement: (tag) => new Element(tag), createTextNode: (text) => ({ textContent: String(text) }) };
  globalThis.history = { replaceState() {} };
  globalThis.FormData = class { get() { return SINGLE_NIGHT_PILOT_FORMAT; } };
  try {
    const root = new Element('main');
    const calls = [];
    await mountPilotSetup({
      root,
      request: async (url, options) => {
        calls.push([url, options?.method || 'GET']);
        if (url === preferencesPath) return preferences;
        if (url === '/api/setup/pilot' && options?.method !== 'POST') return { revision: 1, draft: {}, applicationReady: true };
        throw new Error('connection lost');
      },
    });
    const form = root.children.find((node) => node.tagName === 'form');
    assert.equal(typeof form.onsubmit, 'function');
    await form.onsubmit({ preventDefault() {} });
    assert.deepEqual(calls, [['/api/setup/pilot', 'GET'], [preferencesPath, 'GET'], ['/api/setup/pilot', 'POST']]);
    assert.deepEqual(calls.at(-1), ['/api/setup/pilot', 'POST']);
    const status = root.children.at(-1);
    assert.equal(status.attributes.get('role'), 'alert');
    assert.match(status.textContent, /could not confirm whether this setup choice was saved/i);
    assert.match(status.textContent, /reload saved setup and status/i);
  } finally {
    if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    if (previous.history === undefined) delete globalThis.history; else globalThis.history = previous.history;
    globalThis.FormData = previous.FormData;
  }
});

test('mounts from the shared saved setup state without requesting it again', async () => {
  const previous = { document: globalThis.document, history: globalThis.history };
  globalThis.document = { body: { dataset: {} }, createElement: (tag) => new Element(tag), createTextNode: (text) => ({ textContent: String(text) }) };
  globalThis.history = { replaceState() {} };
  try {
    const root = new Element('main');
    const state = { revision: 4, draft: {}, applicationReady: true, savedEvents: [{ eventId: 'saved-event' }] };
    await mountPilotSetup({ root, initialState: state, request: async (url) => {
      assert.equal(url, preferencesPath, 'Only application preferences may be fetched');
      return preferences;
    } });
    assert.equal(root.children.some((node) => node.tagName === 'form'), true);
  } finally {
    if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    if (previous.history === undefined) delete globalThis.history; else globalThis.history = previous.history;
  }
});

test('shows first-run guidance about live availability, AutoStart, and uninstall', async () => {
  const previous = { document: globalThis.document, history: globalThis.history };
  globalThis.document = { body: { dataset: {} }, createElement: (tag) => new Element(tag), createTextNode: (text) => ({ textContent: String(text) }) };
  globalThis.history = { replaceState() {} };
  try {
    const root = new Element('main');
    await mountPilotSetup({ root, request: async (url) => url === preferencesPath ? preferences : ({ revision: 1, draft: {} }) });
    const note = root.children.find((node) => node.tagName === 'section' && node.attributes.get('role') === 'note');
    assert.equal(note.attributes.get('role'), 'note');
    const text = note.children.map((node) => node.textContent || node.children?.map((child) => child.textContent).join(' ') || '').join(' ');
    assert.match(text, /Keep DWBOT running throughout the event/i);
    assert.match(text, /participants can use all live features/i);
    assert.match(text, /AutoStart is off/i);
    assert.match(text, /open DWBOT after signing in/i);
    assert.match(text, /Settings > Apps > Installed apps/i);
    assert.match(text, /choose whether to keep tournament data/i);
    const walk = node => [node, ...(node.children || []).flatMap(walk)];
    const setupText = walk(root).map(node => node.textContent || '').join(' ');
    assert.match(setupText, /How long do you want to hold tournament data for\?/);
    assert.match(setupText, /What evidence would you like to collect\?/);
    assert.match(setupText, /Select at least one evidence type/);
    assert.match(setupText, /Automated OCR and replay score extraction remain on hold/);
    assert.match(setupText, /Channel names and purposes are fixed/);
    const retention = walk(root).find(node => node.id === 'application-retention-period');
    const dataSettings = walk(root).find(node => node.id === 'application-data-settings');
    assert.equal(retention.attributes.get('form'), 'application-defaults-form');
    assert.ok(walk(dataSettings).some(node => node.id === 'application-evidence-options'));
    assert.equal(walk(dataSettings).filter(node => node.tagName === 'form').length, 0);
  } finally {
    if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    if (previous.history === undefined) delete globalThis.history; else globalThis.history = previous.history;
  }
});

test('shows the shared runtime notice on both organizer setup formats', async () => {
  for (const file of ['single-night-organizer.js', 'four-night-organizer.js']) {
    const source = await fs.readFile(new URL(`../src/ui/${file}`, import.meta.url), 'utf8');
    assert.match(source, /import \{ createPilotRuntimeNotice \} from '\.\/pilot-setup\.js'/);
    assert.match(source, /root\.append\(createPilotRuntimeNotice\(\)\)/);
    assert.match(source, /application-settings-entry/);
  }
});

test('changed synchronization review reloads in place without repeating approval',async()=>{
  const previous=globalThis.document;
  globalThis.document={createElement:tag=>new Element(tag)};
  try{
    const state={activeMode:'offline',mode:'hybrid',revision:3,restartRequired:true,
      review:{digest:'old',events:[],targets:[],origin:null}};
    const calls=[];
    const panel=communicationControl(async(path,options)=>{
      calls.push(options?.method||'GET');
      if(options?.method==='POST')throw Error('changed');
      return {...state,review:{...state.review,digest:'new',origin:'https://example.test'}};
    },state);
    const region=panel.children.at(-1);
    const button=region.children.at(-1);
    await button.onclick();
    assert.equal(button.textContent,'Reload synchronization review');
    await button.onclick();
    assert.deepEqual(calls,['POST','GET']);
    assert.equal(region.children.at(-1).disabled,true);
    assert.equal(region.children.length,3);
  }finally{globalThis.document=previous;}
});

test('offline synchronization requires review of both the Reader and each queued publication',async()=>{
  const previous=globalThis.document;
  globalThis.document={createElement:tag=>new Element(tag)};
  try{
    const review={digest:'d'.repeat(64),events:[],origin:'https://reader.example.test',
      targets:[{eventCode:'SYN',purpose:'standings',destination:'synthetic',published:1,revision:3}]};
    const state={activeMode:'offline',mode:'hybrid',revision:3,restartRequired:true,review};
    let requests=0;
    const panel=communicationControl(async(path,options)=>{
      assert.equal(path,'/api/setup/communication-mode');
      assert.deepEqual(JSON.parse(options.body),{approveDigest:review.digest});
      requests++;
      return {...state,review:{...review,approved:true}};
    },state);
    const region=panel.children.at(-1);
    const [,first,second,accept]=region.children;
    assert.equal(accept.disabled,true);
    first.children[0].checked=true;first.children[0].onchange();
    await accept.onclick();assert.equal(requests,0);
    second.children[0].checked=true;second.children[0].onchange();
    assert.equal(accept.disabled,false);
    await accept.onclick();assert.equal(requests,1);
    assert.ok(region.children.some(node=>node.textContent?.includes('Approved · SYN')));
    assert.ok(region.children.some(node=>node.textContent?.includes('Approved · Reader')));
    assert.equal(region.children.at(-1).disabled,true);
  }finally{globalThis.document=previous;}
});

test('lost mode save reloads the actual settings without resubmitting a change',async()=>{
  const previous=globalThis.document;
  globalThis.document={createElement:tag=>new Element(tag)};
  try{
    const methods=[];
    const panel=communicationControl(async(path,options)=>{
      methods.push(options?.method??'GET');
      if(methods.length<3)throw Error('response lost');
      return {mode:'offline',activeMode:'hybrid',revision:4,restartRequired:true};
    },{mode:'hybrid',activeMode:'hybrid',revision:3});
    const [label,save,status]=panel.children;
    label.children[0].value='offline';
    await save.onclick();
    assert.equal(save.disabled,false);
    assert.equal(label.children[0].disabled,true);
    await save.onclick();
    assert.match(status.textContent,/Could not reload/);
    await save.onclick();
    assert.deepEqual(methods,['POST','GET','GET']);
    assert.equal(label.children[0].disabled,false);
    assert.equal(save.textContent,'Save communication mode');
    assert.match(status.textContent,/Restart DWBot to apply Offline/);
  }finally{globalThis.document=previous;}
});
