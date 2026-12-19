import path from 'node:path';
import { stat } from 'node:fs/promises';

async function firstFile(candidates) {
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
  }
}

export async function resolveLocalGameDirectory({env=process.env,platform=process.platform}={}) {
  const drive = env.SystemDrive;
  const gameRoots = platform === 'win32' && /^[a-z]:$/i.test(drive ?? '')
    ? [path.join(drive + '/', 'Games', 'World_of_Warships'),
      path.join(drive + '/', 'Program Files (x86)', 'Steam', 'steamapps', 'common', 'World of Warships')]
    : [];
  const game = env.DWBOT_WOWS_GAME_DIR == null
    ? await firstFile(gameRoots.map(root => path.join(root, 'WorldOfWarships.exe')))
    : undefined;
  return env.DWBOT_WOWS_GAME_DIR ?? (game && path.dirname(game));
}

export async function resolveLocalReplayPaths({ dataDir, env, platform = process.platform }) {
  return {
    gameDirectory: await resolveLocalGameDirectory({env,platform}),
    executable: env.DWBOT_REPLAYSHARK_EXECUTABLE ?? await firstFile([
      path.join(dataDir, 'tools', 'replayshark', platform === 'win32' ? 'replayshark.exe' : 'replayshark'),
    ]),
    gameDataRoot: env.DWBOT_GAME_DATA_ROOT ?? (
      await stat(path.join(dataDir, 'game-data')).then(entry => entry.isDirectory(), () => false)
        ? path.join(dataDir, 'game-data') : undefined
    ),
  };
}
