import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { createTesseractJsReader } from '../ocr/adapters/tesseract-js.js';
import { createLocalMapModeScreenshotService } from '../application/local-map-mode-verification.js';
import { LOCAL_MAP_MODE_OCR_ENABLED } from '../config/runtime-feature-state.js';

const MAX_CONFIG_BYTES = 256 * 1024;
const HELP = 'Usage: npm run verify-map-mode -- --image <local-image-path> --config <local-json-config> [--expected-map <replay-map>] [--expected-mode <replay-mode>]';
const ALLOWED_CONFIG_KEYS = new Set(['schemaVersion', 'readerVersion', 'modelVersion', 'mapLabels', 'modeLabels', 'languages', 'langPath', 'workerOptions']);
const ALLOWED_WORKER_KEYS = new Set(['corePath', 'workerPath', 'gzip']);

function localPath(value, label) {
  if (typeof value !== 'string' || !value.trim() || /^(?:https?:|\\\\|\/\/)/i.test(value)) {
    throw Object.assign(new Error(`${label} must be a local filesystem path.`), { code: 'local_path_required' });
  }
  const resolved = path.resolve(value);
  if (/^(?:\\\\|\/\/)/.test(resolved)) throw Object.assign(new Error(`${label} must be a local filesystem path.`), { code: 'local_path_required' });
  return resolved;
}

export function parseLocalMapModeArguments(argv) {
  if (!Array.isArray(argv) || argv.some((item) => typeof item !== 'string')) throw new Error('Arguments must be text.');
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) return { help: true };
  const allowed = new Set(['--image', '--config', '--expected-map', '--expected-mode']);
  const values = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!allowed.has(key) || values.has(key)) throw new Error('Invalid or repeated option.');
    const value = argv[i + 1];
    if (typeof value !== 'string' || !value || value.startsWith('--')) throw new Error('Option value is missing.');
    values.set(key, value);
    i += 1;
  }
  const imagePath = values.get('--image');
  const configPath = values.get('--config');
  if (!imagePath || !configPath) throw new Error('The screenshot and local configuration paths are required.');
  const expected = {};
  if (values.has('--expected-map')) expected.map = values.get('--expected-map');
  if (values.has('--expected-mode')) expected.mode = values.get('--expected-mode');
  return { help: false, imagePath: localPath(imagePath, 'Screenshot'), configPath: localPath(configPath, 'Configuration'), expected };
}

function boundedText(value, label, max = 160) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${label} is invalid.`);
  }
  return value.trim();
}

function validateLocalAssetPath(value, label, configDirectory) {
  if (typeof value !== 'string' || !value.trim() || /^(?:https?:|\\\\|\/\/)/i.test(value)) {
    throw Object.assign(new Error(`${label} must be a local filesystem path.`), { code: 'local_path_required' });
  }
  const resolved = path.isAbsolute(value) ? path.resolve(value) : path.resolve(configDirectory, value);
  if (/^(?:\\\\|\/\/)/.test(resolved)) throw Object.assign(new Error(`${label} must be a local filesystem path.`), { code: 'local_path_required' });
  return resolved;
}

function validateConfig(config, configDirectory) {
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      Object.keys(config).some((key) => !ALLOWED_CONFIG_KEYS.has(key)) || config.schemaVersion !== 1) {
    throw new Error('Local Map/Mode configuration schema is invalid.');
  }
  const readerVersion = boundedText(config.readerVersion, 'Tesseract.js version');
  const modelVersion = boundedText(config.modelVersion, 'English model version');
  if (!Array.isArray(config.languages) || config.languages.length !== 1 || config.languages[0] !== 'eng') {
    throw new Error('The scoped Map/Mode reader currently requires the local English model only.');
  }
  if (!Array.isArray(config.mapLabels) || !Array.isArray(config.modeLabels)) throw new Error('Map and Mode label lists are required.');
  if (!config.workerOptions || typeof config.workerOptions !== 'object' || Array.isArray(config.workerOptions) ||
      Object.keys(config.workerOptions).some((key) => !ALLOWED_WORKER_KEYS.has(key)) || config.workerOptions.gzip !== false) {
    throw new Error('Local Tesseract worker paths or uncompressed model setting are invalid.');
  }
  return {
    readerVersion,
    modelVersion,
    mapLabels: config.mapLabels,
    modeLabels: config.modeLabels,
    langPath: validateLocalAssetPath(config.langPath, 'Language data', configDirectory),
    workerOptions: {
      corePath: validateLocalAssetPath(config.workerOptions.corePath, 'Tesseract core', configDirectory),
      workerPath: validateLocalAssetPath(config.workerOptions.workerPath, 'Tesseract worker', configDirectory),
      gzip: false,
    },
  };
}

export async function readLocalMapModeConfiguration(configPath, { statFileImpl = fs.stat, realpathImpl = fs.realpath, readFileImpl = fs.readFile } = {}) {
  const resolved = localPath(configPath, 'Configuration');
  let stat;
  try { stat = await statFileImpl(resolved); } catch { throw new Error('Local configuration could not be opened.'); }
  if (!stat?.isFile?.() || !Number.isSafeInteger(stat.size) || stat.size < 1 || stat.size > MAX_CONFIG_BYTES) {
    throw new Error('Local configuration is missing or exceeds its size limit.');
  }
  let actualPath;
  try { actualPath = await realpathImpl(resolved); } catch { throw new Error('Local configuration could not be resolved.'); }
  if (/^(?:\\\\|\/\/)/.test(String(actualPath))) throw new Error('Local configuration must not use a network path.');
  let content;
  try { content = await readFileImpl(actualPath, 'utf8'); } catch { throw new Error('Local configuration could not be read.'); }
  try { return validateConfig(JSON.parse(content), path.dirname(actualPath)); } catch { throw new Error('Local Map/Mode configuration is invalid.'); }
}

export async function runLocalMapModeOcrCli(argv = process.argv.slice(2), {
  stdout = process.stdout,
  stderr = process.stderr,
  enabled = LOCAL_MAP_MODE_OCR_ENABLED,
  readConfigImpl = readLocalMapModeConfiguration,
  readerFactory = createTesseractJsReader,
  sharpImpl = sharp,
} = {}) {
  let args;
  try { args = parseLocalMapModeArguments(argv); }
  catch { stderr.write(JSON.stringify({ error: { code: 'invalid_arguments', usage: HELP } }) + '\n'); return 1; }
  if (args.help) { stdout.write(HELP + '\n'); return 0; }
  if (enabled !== true) { stderr.write(JSON.stringify({ error: { code: 'local_map_mode_disabled' } }) + '\n'); return 1; }
  try {
    const config = await readConfigImpl(args.configPath);
    const reader = readerFactory({ version: config.readerVersion, languages: ['eng'], langPath: config.langPath, workerOptions: config.workerOptions });
    const service = createLocalMapModeScreenshotService({
      reader,
      mapLabels: config.mapLabels,
      modeLabels: config.modeLabels,
      modelVersion: config.modelVersion,
      enabled,
      imageInspector: async (bytes) => {
        const metadata = await sharpImpl(bytes, { failOn: 'error', limitInputPixels: 50_000_000 }).metadata();
        return { format: metadata.format, width: metadata.width, height: metadata.height };
      },
    });
    const result = await service.verify({ imagePath: args.imagePath, expected: args.expected });
    stdout.write(JSON.stringify(result, null, 2) + '\n');
    return 0;
  } catch (error) {
    const code = ['local_path_required', 'image_size_invalid', 'unsupported_image', 'image_dimensions_invalid', 'image_unavailable'].includes(error?.code)
      ? error.code
      : /config|Tesseract|language data|reader local assets/i.test(error?.message || '')
        ? 'local_configuration_error'
        : 'local_map_mode_failed';
    stderr.write(JSON.stringify({ error: { code } }) + '\n');
    return 1;
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath && import.meta.url === invokedPath) process.exitCode = await runLocalMapModeOcrCli();
