import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveReplayPythonExecutable } from './runtime-path.js';

const bridge = fileURLToPath(new URL('./python/wows_ingestion.py', import.meta.url));

// The desktop Toolkit and the stand-alone CLI can have the same filename.
// Ask for help only, without opening a replay or the user's game directory.
export async function supportsReplaySharkCli(executable) {
  const help = args => new Promise(resolve => {
    execFile(executable, args, {
      cwd:path.dirname(executable), windowsHide:true, timeout:4000, maxBuffer:128*1024,
      encoding:'utf8', env:Object.fromEntries(['SystemRoot','WINDIR','PATH','TEMP','TMP']
        .filter(key=>process.env[key]!==undefined).map(key=>[key,process.env[key]])),
    },(error,stdout,stderr)=>resolve(error?'':stdout+'\n'+stderr)).stdin?.end();
  });
  try {
    const root=await help(['--help']);
    if(!/^\s*battle-results\s/m.test(root)||!/(?:^|\s)-g(?:,|\s)/m.test(root)) return false;
    const result=await help(['battle-results','--help']);
    return ['--format','--out-file','raw','normalized'].every(option=>result.includes(option));
  } catch { return false; }
}

export function createToolkitResultsParser({ executable, pythonExecutable = resolveReplayPythonExecutable(),
  gameDataRoot=process.env.DWBOT_GAME_DATA_ROOT, requireLocalConstants=false }) {
  if (!path.isAbsolute(executable)) throw new Error('The replayshark executable path must be absolute.');
  if (gameDataRoot && !path.isAbsolute(gameDataRoot)) throw new Error('Game data root must be absolute.');

  function invoke(input, cwd) {
    return new Promise((resolve, reject) => {
      const child = execFile(pythonExecutable, ['-I', '-B', bridge], {
        cwd, windowsHide: true, timeout: 48_000, maxBuffer: 8 * 1024 * 1024,
        encoding: 'utf8',
        env: {
          ...Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE']
            .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]])),
          ...(gameDataRoot ? {DWBOT_GAME_DATA_ROOT:gameDataRoot} : {}),
          ...(requireLocalConstants ? {DWBOT_REQUIRE_LOCAL_CONSTANTS:'1'} : {}),
        },
      }, (error, stdout) => {
        if (error) { reject(new Error('Toolkit replay ingestion is unavailable.')); return; }
        try { resolve(JSON.parse(stdout)); }
        catch { reject(new Error('Toolkit returned invalid replay ingestion output.')); }
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(input));
    });
  }

  return {
    parse({ replayPath, gameDirectory, perspective }) {
      const staging = path.dirname(replayPath);
      return invoke({ mode: 'parse', executable, replayPath, gameDirectory, perspective, staging }, staging);
    },
    merge(primary, secondary, staging) {
      return invoke({ mode: 'merge', primary, secondary }, staging);
    },
  };
}
