import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveReplayPythonExecutable } from './runtime-path.js';

const bridge = fileURLToPath(new URL('./python/wows_ingestion.py', import.meta.url));

export function createToolkitResultsParser({ executable, pythonExecutable = resolveReplayPythonExecutable() }) {
  if (!path.isAbsolute(executable)) throw new Error('The replayshark executable path must be absolute.');

  function invoke(input, cwd) {
    return new Promise((resolve, reject) => {
      const child = execFile(pythonExecutable, ['-I', '-B', bridge], {
        cwd, windowsHide: true, timeout: 48_000, maxBuffer: 8 * 1024 * 1024,
        encoding: 'utf8',
        env: Object.fromEntries(['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE']
          .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]])),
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
