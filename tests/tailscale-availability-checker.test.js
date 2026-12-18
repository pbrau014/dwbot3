import test from 'node:test';
import assert from 'node:assert/strict';

let createTailscaleAvailabilityChecker;
try {
  ({ createTailscaleAvailabilityChecker } = await import('../src/runtime/tailscale-availability-checker.js'));
} catch {
  // The initial missing implementation is the expected RED state.
}

test('Tailscale CLI availability check returns only installed status without exposing its path', async () => {
  assert.equal(typeof createTailscaleAvailabilityChecker, 'function');
  let observed;
  const check = createTailscaleAvailabilityChecker({
    execFileImpl: (executable, args, options, callback) => {
      observed = { executable, args, timeout: options.timeout, maxBuffer: options.maxBuffer };
      callback(null, 'C:\\Program Files\\Tailscale\\tailscale.exe\r\n', '');
    },
    systemRoot: 'C:\\Windows',
  });
  assert.deepEqual(await check(), { status: 'installed' });
  assert.deepEqual(observed, {
    executable: 'C:\\Windows\\System32\\where.exe',
    args: ['tailscale.exe'],
    timeout: 5000,
    maxBuffer: 4096,
  });
});

test('Tailscale CLI availability check distinguishes not found and unavailable without exposing output', async () => {
  assert.equal(typeof createTailscaleAvailabilityChecker, 'function');
  const missing = createTailscaleAvailabilityChecker({
    execFileImpl: (_executable, _args, _options, callback) => callback(Object.assign(new Error('missing'), { code: 1 }), '', ''),
    systemRoot: 'C:\\Windows',
  });
  assert.deepEqual(await missing(), { status: 'not_found' });
  const unavailable = createTailscaleAvailabilityChecker({
    execFileImpl: (_executable, _args, _options, callback) => callback(Object.assign(new Error('private'), { code: 'EACCES', stderr: 'secret' }), '', 'secret'),
    systemRoot: 'C:\\Windows',
  });
  assert.deepEqual(await unavailable(), { status: 'unavailable' });
});

test('Tailscale CLI availability check rejects unrelated command paths', async () => {
  assert.equal(typeof createTailscaleAvailabilityChecker, 'function');
  const check = createTailscaleAvailabilityChecker({
    execFileImpl: (_executable, _args, _options, callback) => callback(null, 'C:\\Temp\\tailscale.exe\r\n', ''),
    systemRoot: 'C:\\Windows',
  });
  assert.deepEqual(await check(), { status: 'unavailable' });
});

test('opt-in discovery exposes only the local DNS suggestion and matching HTTPS route state',async()=>{
  const host='reader.demo.ts.net', route=host+':443';
  const state={BackendState:'Running',Self:{Online:true,DNSName:host+'.'},Peer:{private:'not returned'}};
  const serve={TCP:{443:{HTTPS:true}},Web:{[route]:{Handlers:{'/':{Proxy:'http://127.0.0.1:9000'}}}},AllowFunnel:{[route]:true}};
  const calls=[];
  const check=createTailscaleAvailabilityChecker({
    programFilesRoots:['C:/Program Files'],execFileImpl:(exe,args,opts,cb)=>{
      calls.push(args.join(' '));
      if(args[0]==='tailscale.exe')return cb(null,'C:/Program Files/Tailscale/tailscale.exe');
      assert.match(exe,/Program Files/);
      cb(null,JSON.stringify(args[0]==='serve'?serve:state));
    }
  });
  assert.deepEqual(await check({discover:true}),{status:'installed',suggestedUrl:'https://'+host,routeState:'funnel_configured'});
  assert.deepEqual(calls,['tailscale.exe','status --json','serve status --json']);
  serve.AllowFunnel[route]=false;
  assert.equal((await check({discover:true})).routeState,'serve_only');
  delete serve.Web[route];
  assert.equal((await check({discover:true})).routeState,'unverified');
  state.Self.DNSName='reader.example.org/evil.ts.net';
  assert.deepEqual(await check({discover:true}),{status:'installed'});
  state.Self.DNSName=host;
  state.Self.Online=false;
  assert.deepEqual(await check({discover:true}),{status:'installed'});
});
