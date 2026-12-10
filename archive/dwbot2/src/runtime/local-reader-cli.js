import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { resolveDataDirectory } from '../persistence/database.js';
import { createTesseractJsReader } from '../ocr/adapters/tesseract-js.js';
import { createNativeTesseractReader } from '../ocr/adapters/native-tesseract.js';
import { createPaddleOcrReader, createOpenOcrReader } from '../ocr/adapters/python-bridge.js';
import { createReaderInput } from '../domain/reader-contract.js';
import { IMAGE_PROCESSING_HOLD } from '../config/runtime-feature-state.js';

export const LOCAL_READER_IDS = Object.freeze(['tesseract-js', 'tesseract-native', 'paddleocr', 'openocr']);
export const MAX_STANDALONE_IMAGE_BYTES = 1_000_000;
const MAX_IMAGE_PIXELS = 50_000_000;
const MEDIA_TYPES = Object.freeze({
  png: 'image/png',
  jpeg: 'image/jpeg',
  tiff: 'image/tiff',
  bmp: 'image/bmp',
});
const USAGE = 'Usage: npm run read-local-image -- --reader <tesseract-js|tesseract-native|paddleocr|openocr> --image <local-image-path> --config <local-reader-config.json>';

function localPath(value, optionName) {
  if (typeof value !== 'string' || !value.trim() || /^https?:\/\//i.test(value) || /^(?:\\\\|\/\/)/.test(value)) {
    throw new Error(`${optionName} must be a local filesystem path.`);
  }
  return path.resolve(value);
}

export function parseLocalReaderArguments(argv) {
  if (!Array.isArray(argv) || argv.some((value) => typeof value !== 'string')) {
    throw new Error('Arguments must be a list of text values.');
  }
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) {
    return { help: true };
  }
  const values = new Map();
  const allowed = new Set(['--reader', '--image', '--config']);
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!allowed.has(key)) throw new Error('Unknown standalone reader option.');
    if (values.has(key)) throw new Error(`Repeated option: ${key}.`);
    const value = argv[index + 1];
    if (typeof value !== 'string' || !value || value.startsWith('--')) throw new Error(`Option ${key} requires a value.`);
    values.set(key, value);
    index += 1;
  }
  const readerId = values.get('--reader');
  if (!LOCAL_READER_IDS.includes(readerId)) throw new Error('Choose exactly one supported local reader.');
  const imagePath = values.get('--image');
  const configPath = values.get('--config');
  if (!imagePath) throw new Error('The --image path is required.');
  if (!configPath) throw new Error('The --config path is required.');
  return {
    readerId,
    imagePath: localPath(imagePath, '--image'),
    configPath: localPath(configPath, '--config'),
    help: false,
  };
}

export function createConfiguredLocalReader(readerId, config = {}, dataDirectory) {
  if (!LOCAL_READER_IDS.includes(readerId)) throw new Error('Choose exactly one supported local reader.');
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Local reader configuration must be an object.');
  const localReaders = config.localReaders ?? {};
  if (!localReaders || typeof localReaders !== 'object' || Array.isArray(localReaders)) {
    throw new Error('The localReaders configuration must be an object.');
  }
  const entry = localReaders[readerId] ?? {};
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('The selected local reader configuration must be an object.');
  const settings = entry.settings ?? {};
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Reader settings must be an object.');
  const version = typeof entry.version === 'string' && !/^(?:SET_|PIN_|UNSELECTED_)/i.test(entry.version)
    ? entry.version
    : null;
  const pythonExecutable = entry.pythonExecutable ?? config.pythonExecutable ?? null;

  if (readerId === 'tesseract-js') {
    return createTesseractJsReader({
      version,
      languages: settings.languages,
      langPath: settings.langPath,
      workerOptions: entry.workerOptions ?? settings.workerOptions,
    });
  }
  if (readerId === 'tesseract-native') {
    return createNativeTesseractReader({
      executable: entry.executable ?? settings.executable,
      language: settings.language,
      version,
      dataDirectory,
    });
  }
  if (readerId === 'paddleocr') {
    return createPaddleOcrReader({ pythonExecutable, dataDirectory, version, settings });
  }
  return createOpenOcrReader({ pythonExecutable, dataDirectory, version, settings });
}

async function inspectImage(bytes) {
  let metadata;
  try {
    metadata = await sharp(bytes, { failOn: 'error', limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
  } catch {
    throw new Error('The selected file is not a readable supported image.');
  }
  return { format: metadata.format, width: metadata.width, height: metadata.height };
}

export async function readStandaloneLocalImage({
  readerId,
  imagePath,
  reader,
  context = {},
  imageInspector = inspectImage,
  statFileImpl = fs.stat,
  readFileImpl = fs.readFile,
  maxBytes = MAX_STANDALONE_IMAGE_BYTES,
} = {}) {
  if (!LOCAL_READER_IDS.includes(readerId)) throw new Error('Choose exactly one supported local reader.');
  if (!reader || reader.id !== readerId || typeof reader.recognize !== 'function') {
    throw new Error('The selected adapter must match the chosen local reader ID.');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('The local image size limit must be a positive integer.');
  const resolvedImagePath = localPath(imagePath, 'Image');
  let info;
  try { info = await statFileImpl(resolvedImagePath); }
  catch { throw new Error('The selected local image file could not be opened.'); }
  if (!info.isFile()) throw new Error('The selected local image path must name a file.');
  if (!Number.isSafeInteger(info.size) || info.size < 1 || info.size > maxBytes) {
    throw new Error('The selected image is empty or exceeds the standalone image size limit.');
  }

  let bytes;
  try { bytes = await readFileImpl(resolvedImagePath); }
  catch { throw new Error('The selected local image file could not be read.'); }
  if (!(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > maxBytes) {
    throw new Error('The selected image is empty or exceeds the standalone image size limit.');
  }
  const image = await imageInspector(bytes);
  const mediaType = MEDIA_TYPES[image?.format];
  if (!mediaType) throw new Error('The standalone reader accepts PNG, JPEG, TIFF, and BMP images only.');
  if (!Number.isSafeInteger(image.width) || image.width < 1 ||
      !Number.isSafeInteger(image.height) || image.height < 1 || image.width * image.height > MAX_IMAGE_PIXELS) {
    throw new Error('The selected image dimensions are invalid or exceed the pixel limit.');
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const input = createReaderInput({
    artifactId: `standalone-original:${sha256}`,
    sha256,
    bytes,
    mediaType,
    width: image.width,
    height: image.height,
    filename: path.basename(resolvedImagePath),
  });
  const result = await reader.recognize(input, context);
  if (!result || result.readerName !== readerId || result.inputArtifactId !== input.artifactId || result.inputSha256 !== input.sha256) {
    throw new Error('The reader result does not preserve the selected original image input lineage.');
  }
  return result;
}

async function loadLocalReaderConfiguration(configPath) {
  const resolvedConfigPath = localPath(configPath, 'Configuration');
  let info;
  try { info = await fs.stat(resolvedConfigPath); }
  catch { throw new Error('The local reader configuration file could not be opened.'); }
  if (!info.isFile() || info.size > 256 * 1024) throw new Error('The local reader configuration file is invalid or too large.');
  let configuration;
  try { configuration = JSON.parse(await fs.readFile(resolvedConfigPath, 'utf8')); }
  catch { throw new Error('The local reader configuration must contain valid JSON.'); }
  if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)) {
    throw new Error('The local reader configuration must be a JSON object.');
  }
  return configuration;
}

export async function runLocalReaderCli(argv = process.argv.slice(2), { imageProcessingHold = IMAGE_PROCESSING_HOLD, stdout = process.stdout, stderr = process.stderr } = {}) {
  let args;
  try { args = parseLocalReaderArguments(argv); }
  catch {
    stderr.write(JSON.stringify({ error: { code: 'invalid_arguments', usage: USAGE } }) + os.EOL);
    return 1;
  }
  if (args.help) {
    stdout.write(USAGE + os.EOL);
    return 0;
  }
  if (imageProcessingHold) {
    stderr.write(JSON.stringify({ error: { code: 'image_processing_on_hold' } }) + os.EOL);
    return 1;
  }
  try {
    const config = await loadLocalReaderConfiguration(args.configPath);
    const dataDirectory = resolveDataDirectory({ dataDir: config.dataDirectory });
    const reader = createConfiguredLocalReader(args.readerId, config, dataDirectory);
    const readerConfig = config.localReaders?.[args.readerId] ?? {};
    const result = await readStandaloneLocalImage({
      readerId: args.readerId,
      imagePath: args.imagePath,
      reader,
      context: {
        settings: readerConfig.settings ?? {},
        dataDirectory,
        pythonExecutable: readerConfig.pythonExecutable ?? config.pythonExecutable,
      },
    });
    stdout.write(JSON.stringify(result, null, 2) + os.EOL);
    return ['succeeded', 'no_text'].includes(result.status) ? 0 : 2;
  } catch (error) {
    const code = /supported local reader/.test(error?.message || '') ? 'local_reader_unavailable' :
      /image/.test(error?.message || '') ? 'local_image_error' :
        /configuration|settings|DWBOT_DATA_DIR|OneDrive|synchronized|source checkout/.test(error?.message || '') ? 'local_configuration_error' : 'local_reader_error';
    stderr.write(JSON.stringify({ error: { code } }) + os.EOL);
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runLocalReaderCli();
}
