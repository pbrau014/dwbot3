import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createReaderResult } from '../../domain/reader-contract.js';

const EXTENSIONS = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/tiff': '.tif', 'image/bmp': '.bmp' };

function parseTsv(tsv) {
  const lines = String(tsv || '').split(/\r?\n/);
  const header = lines.shift()?.split('\t') || [];
  const indexes = Object.fromEntries(header.map((name, index) => [name, index]));
  const words = [];
  const grouped = new Map();
  for (const line of lines) {
    if (!line) continue;
    const values = line.split('\t');
    if (values[indexes.level] !== '5') continue;
    const text = values.slice(indexes.text).join('\t');
    if (!text) continue;
    const number = (key) => Number(values[indexes[key]]);
    const page = number('page_num');
    const block = number('block_num');
    const paragraph = number('par_num');
    const lineNumber = number('line_num');
    const left = number('left');
    const top = number('top');
    const width = number('width');
    const height = number('height');
    const confidence = Number(values[indexes.conf]);
    const word = {
      text,
      page,
      block,
      paragraph,
      line: lineNumber,
      box: { left, top, width, height },
      confidence: Number.isFinite(confidence) && confidence >= 0 ? confidence / 100 : null,
    };
    words.push(word);
    const key = [page, block, paragraph, lineNumber].join(':');
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(text);
  }
  return {
    text: Array.from(grouped.values(), (parts) => parts.join(' ')).join('\n'),
    words,
  };
}

function spawnCommand(executable, args, { timeoutMs = 30_000, maxOutputBytes = 5 * 1024 * 1024, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => {
      child.kill();
      finish(Object.assign(new Error('Reader process cancelled.'), { code: 'reader_cancelled' }));
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(Object.assign(new Error('Reader process timed out.'), { code: 'reader_timeout' }));
    }, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxOutputBytes) {
        child.kill();
        finish(Object.assign(new Error('Reader output exceeded its limit.'), { code: 'reader_output_too_large' }));
      } else stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= 64 * 1024) stderr.push(chunk);
    });
    child.on('error', (error) => finish(Object.assign(new Error('Reader process could not start.'), { code: error.code === 'ENOENT' ? 'reader_not_installed' : 'reader_process_error' })));
    child.on('close', (code) => {
      if (code !== 0) finish(Object.assign(new Error('Reader process returned a failure status.'), { code: 'reader_process_failed', exitCode: code }));
      else finish(null, { stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), code });
    });
  });
}

async function runProcess(executable, args, context) {
  const runner = context.runner || spawnCommand;
  return runner(executable, args, context);
}

export function createNativeTesseractReader(options = {}) {
  return Object.freeze({
    id: 'tesseract-native',
    async recognize(input, context = {}) {
      const settings = {
        language: String(context.settings?.language || options.language || 'eng'),
        pageSegmentationMode: context.settings?.pageSegmentationMode ?? null,
      };
      const executable = context.settings?.executable || options.executable;
      const dataDirectory = context.dataDirectory || options.dataDirectory;
      const startedAt = new Date().toISOString();
      if (!executable) {
        return createReaderResult({
          input, readerName: 'tesseract-native', engine: 'Tesseract CLI', version: options.version || null,
          status: 'unavailable', startedAt, finishedAt: new Date().toISOString(), rawText: '', settings,
          error: { code: 'reader_not_configured' },
        });
      }
      if (!dataDirectory) throw new Error('A private DWBOT data directory is required for local reader temporary files.');
      if (!/^[a-zA-Z0-9_+]{3,80}$/.test(settings.language)) throw new Error('Native Tesseract language identifier is invalid.');
      if (settings.pageSegmentationMode !== null &&
          (!Number.isInteger(settings.pageSegmentationMode) || settings.pageSegmentationMode < 0 || settings.pageSegmentationMode > 13)) {
        throw new Error('Native Tesseract page segmentation mode is invalid.');
      }
      if (!EXTENSIONS[input.mediaType]) {
        return createReaderResult({
          input, readerName: 'tesseract-native', engine: 'Tesseract CLI', version: options.version || null,
          status: 'unavailable', startedAt, finishedAt: new Date().toISOString(), rawText: '', settings,
          error: { code: 'reader_media_type_unsupported' },
        });
      }

      const tempRoot = path.join(dataDirectory, 'tmp');
      await fs.mkdir(tempRoot, { recursive: true, mode: 0o700 });
      const tempDirectory = await fs.mkdtemp(path.join(tempRoot, 'tesseract-'));
      const imagePath = path.join(tempDirectory, randomUUID() + EXTENSIONS[input.mediaType]);
      try {
        await fs.writeFile(imagePath, input.bytes, { flag: 'wx', mode: 0o600 });
        const args = [imagePath, 'stdout', '-l', settings.language];
        if (settings.pageSegmentationMode !== null) args.push('--psm', String(settings.pageSegmentationMode));
        args.push('tsv');
        let execution;
        try {
          execution = await runProcess(executable, args, {
            timeoutMs: Number.isSafeInteger(context.settings?.timeoutMs) ? context.settings.timeoutMs : 30_000,
            signal: context.signal,
            runner: context.runner || options.runner,
          });
        } catch (error) {
          const unavailable = ['ENOENT', 'reader_not_installed'].includes(error?.code);
          return createReaderResult({
            input, readerName: 'tesseract-native', engine: 'Tesseract CLI', version: options.version || null,
            status: unavailable ? 'unavailable' : context.signal?.aborted ? 'interrupted' : 'failed',
            startedAt, finishedAt: new Date().toISOString(), rawText: '',
            settings,
            error: { code: unavailable ? 'reader_not_installed' : context.signal?.aborted ? 'reader_cancelled' : error?.code || 'reader_process_error' },
          });
        }
        const parsed = parseTsv(execution.stdout);
        const status = parsed.text ? 'succeeded' : 'no_text';
        return createReaderResult({
          input,
          readerName: 'tesseract-native',
          engine: 'Tesseract CLI TSV',
          version: options.version || null,
          status,
          startedAt,
          finishedAt: new Date().toISOString(),
          durationMs: Date.now() - Date.parse(startedAt),
          rawText: parsed.text,
          rawResponse: execution.stdout,
          rawResponseMediaType: 'text/tab-separated-values',
          structuredOutput: { words: parsed.words },
          geometry: parsed.words,
          confidence: parsed.words.map((word) => ({ text: word.text, confidence: word.confidence })),
          settings,
          error: status === 'no_text' ? undefined : null,
        });
      } finally {
        await fs.rm(tempDirectory, { recursive: true, force: true });
      }
    },
  });
}


