// Local speech-to-text. No cloud: the recording is written to a temp file and
// handed to whichever local Whisper build is installed on this machine.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { DATA_DIR } from './memory.mjs';
import { loadSettings } from './settings.mjs';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

async function has(bin) {
  try {
    await run('which', [bin], { timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

async function firstExisting(paths) {
  for (const p of paths) {
    try {
      await fsp.access(p);
      return p;
    } catch {}
  }
  return null;
}

async function findModel() {
  if (process.env.ROBIN_WHISPER_MODEL) return process.env.ROBIN_WHISPER_MODEL;
  const home = os.homedir();
  const candidates = [
    path.join(home, '.local/share/robin/models/ggml-base.bin'),
    path.join(home, '.local/share/robin/models/ggml-small.bin'),
    path.join(home, '.cache/whisper/ggml-base.bin'),
    path.join(home, 'models/ggml-base.bin'),
    '/usr/share/whisper.cpp/models/ggml-base.bin',
    '/usr/local/share/whisper.cpp/models/ggml-base.bin',
  ];
  try {
    const dir = path.join(home, '.local/share/robin/models');
    for (const f of await fsp.readdir(dir)) {
      if (f.startsWith('ggml-') && f.endsWith('.bin')) candidates.unshift(path.join(dir, f));
    }
  } catch {}
  return firstExisting(candidates);
}

/** Which local engine can we use right now? */
export async function sttStatus() {
  if (process.env.ROBIN_WHISPER_CMD) {
    return { ready: true, engine: 'custom', model: 'custom command', hint: null };
  }
  const model = await findModel();
  if (await has('whisper-cli')) {
    return model
      ? { ready: true, engine: 'whisper.cpp', model }
      : {
          ready: false,
          engine: 'whisper.cpp',
          model: null,
          hint: 'whisper-cli is installed but there is no model. Download ggml-base.bin into ~/.local/share/robin/models/.',
        };
  }
  if (await has('whisper')) {
    return { ready: true, engine: 'openai-whisper', model: process.env.ROBIN_WHISPER_MODEL || 'base', hint: null };
  }
  if (await has('faster-whisper')) {
    return { ready: true, engine: 'faster-whisper', model: process.env.ROBIN_WHISPER_MODEL || 'base', hint: null };
  }
  return {
    ready: false,
    engine: null,
    model: null,
    hint: 'No local Whisper found, so voice input is off. Install whisper.cpp or openai-whisper, or type instead.',
  };
}

async function toWav(input) {
  if (!(await has('ffmpeg'))) return input;
  const wav = input.replace(/\.[^.]+$/, '') + '.16k.wav';
  try {
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', input, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], { timeout: 60000 });
  } catch {
    throw new Error("I couldn't read that recording. Try again.");
  }
  return wav;
}

/** Transcribe an audio buffer. Throws with a human message when nothing local can do it. */
export async function transcribe(buffer, mime = 'audio/webm') {
  const status = await sttStatus();
  if (!status.ready) throw new Error(status.hint || 'No local Whisper installed.');

  const ext = /ogg/.test(mime) ? '.ogg' : /wav/.test(mime) ? '.wav' : /mp4|m4a/.test(mime) ? '.m4a' : '.webm';
  const base = path.join(os.tmpdir(), `robin-voice-${crypto.randomUUID()}`);
  const src = base + ext;
  await fsp.writeFile(src, buffer);

  try {
    const wav = await toWav(src);
    let text = '';

    if (process.env.ROBIN_WHISPER_CMD) {
      const cmd = process.env.ROBIN_WHISPER_CMD.replaceAll('{input}', wav);
      const { stdout } = await run('/bin/sh', ['-c', cmd], { timeout: 180000, maxBuffer: 4 * 1024 * 1024 });
      text = stdout;
    } else if (status.engine === 'whisper.cpp') {
      const { stdout } = await run('whisper-cli', ['-m', status.model, '-f', wav, '-nt', '-l', 'ar', '-t', '4'], {
        timeout: 180000,
        maxBuffer: 4 * 1024 * 1024,
      });
      text = stdout;
    } else if (status.engine === 'openai-whisper') {
      const outDir = path.join(os.tmpdir(), `robin-stt-${crypto.randomUUID()}`);
      await fsp.mkdir(outDir, { recursive: true });
      await run('whisper', [wav, '--model', status.model, '--language', 'Arabic', '--output_format', 'txt', '--output_dir', outDir], {
        timeout: 300000,
        maxBuffer: 4 * 1024 * 1024,
      });
      const files = await fsp.readdir(outDir);
      const txt = files.find((f) => f.endsWith('.txt'));
      text = txt ? await fsp.readFile(path.join(outDir, txt), 'utf8') : '';
    } else if (status.engine === 'faster-whisper') {
      const { stdout } = await run('faster-whisper', ['--model', status.model, '--language', 'ar', '--output_format', 'txt', '--output_dir', '-', wav], {
        timeout: 300000,
        maxBuffer: 4 * 1024 * 1024,
      });
      text = stdout;
    }

    const clean = String(text)
      .split('\n')
      .map((l) => l.replace(/^\[[\d:.\s\->]+\]\s*/, '').trim())
      .filter((l) => l && !/^\[.*\]$/.test(l))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    return { text: clean, engine: status.engine };
  } finally {
    for (const f of [src, src.replace(/\.[^.]+$/, '') + '.16k.wav']) {
      fsp.unlink(f).catch(() => {});
    }
  }
}

/* ------------------------------------------------------------------ */
/* Voice out: local, free, female. Kokoro first, piper behind it, or    */
/* any command you point ROBIN_TTS_CMD at. Never a cloud voice.         */
/* ------------------------------------------------------------------ */

const KOKORO_DIR = process.env.ROBIN_KOKORO_DIR || path.join(DATA_DIR, 'models', 'kokoro');
const KOKORO_BASE = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0';
const KOKORO_FILES = ['kokoro-v1.0.onnx', 'voices-v1.0.bin'];
const KOKORO_MODEL = path.join(KOKORO_DIR, 'kokoro-v1.0.onnx');
const KOKORO_VOICES = path.join(KOKORO_DIR, 'voices-v1.0.bin');
const KOKORO_VOICE = process.env.ROBIN_KOKORO_VOICE || 'Emma';
// The voices she can wear, named the way he heard them on the audition tape.
// A blend is a weighted average of Kokoro's style vectors, handled in
// tools/tts_kokoro.py, so the picker treats all eight the same way.
export const VOICES = [
  'Emma',
  'Isabella',
  'Alice',
  'Lily',
  'Emma 70 + Isabella 30',
  'Emma 60 + Alice 40',
  'Emma 50 + Isabella 30 + Lily 20',
  'Alice 70 + Emma 30',
];
// 1.0 is Kokoro's own default. 1.15 is brisk and still clear; the same
// intent as piper's length_scale 0.92 below.
// Starting points, tuned by ear later. The kind of line decides the pace.
const SPEEDS = { quick: 1.25, greeting: 1.2, normal: 1.15, detailed: 1.08, warning: 1.0, eclipse: 0.95 };
const KOKORO_SPEED = Number(process.env.ROBIN_KOKORO_SPEED || 0);

export function speedFor(kind) {
  return KOKORO_SPEED || SPEEDS[kind] || SPEEDS.normal;
}

async function voiceName() {
  if (process.env.ROBIN_KOKORO_VOICE) return process.env.ROBIN_KOKORO_VOICE;
  try {
    const s = await loadSettings();
    if (s.voice) return String(s.voice);
  } catch {}
  return KOKORO_VOICE;
}
const PIPER_LENGTH_SCALE = process.env.ROBIN_PIPER_LENGTH_SCALE || '0.92';

// Only the engine readiness is cached; the voice and the speed are read fresh
// every time, so a new voice applies the moment it is picked.
let readiness = { at: 0, engine: null };
let ensuring = null;
async function download(url, dest) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const fh = await fsp.open(part, 'w');
  try {
    for await (const chunk of Readable.fromWeb(res.body)) await fh.write(chunk);
  } finally {
    await fh.close();
  }
  await fsp.rename(part, dest);
}

async function hasPackage() {
  try {
    await run('python3', ['-c', 'import kokoro_onnx'], { timeout: 15000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * First run only: put the voice where she lives, so nothing has to be hunted
 * for. Model files go into the data folder, the python package goes into the
 * user's own site-packages (no sudo). Runs once, in the background, and stays
 * quiet in the interface: the voice simply starts working.
 */
export function ensureVoice() {
  if (ensuring) return ensuring;
  ensuring = (async () => {
    if (process.env.ROBIN_TTS_KOKORO === '0') return { ok: false, why: 'kokoro switched off' };
    let pkg = await hasPackage();
    const missing = [];
    for (const name of KOKORO_FILES) {
      try {
        await fsp.access(path.join(KOKORO_DIR, name));
      } catch {
        missing.push(name);
      }
    }
    if (missing.length) {
      console.log(`[robin] first run: fetching the voice into ${KOKORO_DIR}`);
      for (const name of missing) {
        try {
          await download(`${KOKORO_BASE}/${name}`, path.join(KOKORO_DIR, name));
          console.log(`[robin] voice: ${name} is in place`);
        } catch (err) {
          console.log(`[robin] voice: could not fetch ${name} (${err?.message || err})`);
        }
      }
    }
    if (!pkg) {
      console.log('[robin] voice: installing the Kokoro runtime into your user account');
      try {
        await run('python3', ['-m', 'pip', 'install', '--user', '--quiet', 'kokoro-onnx', 'soundfile'], { timeout: 600000 });
        pkg = await hasPackage();
      } catch (err) {
        console.log(`[robin] voice: runtime install failed (${err?.message || err})`);
      }
    }
    readiness = { at: 0, engine: null };
    return { ok: pkg, why: pkg ? null : 'kokoro runtime missing' };
  })().catch((err) => ({ ok: false, why: String(err?.message || err) }));
  return ensuring;
}

async function kokoroReady() {
  if (process.env.ROBIN_TTS_KOKORO === '0') return false;
  try {
    await fsp.access(KOKORO_MODEL);
    await fsp.access(KOKORO_VOICES);
  } catch {
    return false;
  }
  try {
    await run('python3', ['-c', 'import kokoro_onnx'], { timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

async function piperReady() {
  try {
    await run('/bin/sh', ['-c', 'command -v piper'], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export async function ttsStatus() {
  let engine = null;
  if (process.env.ROBIN_TTS_CMD) engine = 'custom';
  else if (readiness.engine !== undefined && readiness.engine !== null && Date.now() - readiness.at < 60000) engine = readiness.engine;
  else {
    engine = (await kokoroReady()) ? 'kokoro' : (await piperReady()) ? 'piper' : null;
    readiness = { at: Date.now(), engine };
  }

  if (engine === 'custom') return { ready: true, engine, voice: null, hint: null };
  if (engine === 'kokoro') {
    return { ready: true, engine, voice: await voiceName(), speed: speedFor('normal'), voices: VOICES, hint: null };
  }
  if (engine === 'piper') {
    const model = process.env.ROBIN_TTS_MODEL || '';
    return {
      ready: true,
      engine,
      voice: model ? path.basename(model, '.onnx') : null,
      hint: model ? null : 'Set ROBIN_TTS_MODEL to a piper voice file (.onnx).',
    };
  }
  return {
    ready: false,
    engine: null,
    voice: null,
    voices: VOICES,
    preparing: Boolean(ensuring),
    hint: ensuring ? 'Getting her voice ready. This happens once.' : 'No local voice found. Install Kokoro or piper, or set ROBIN_TTS_CMD.',
  };
}

export async function speak(text, kind = 'normal') {
  const clean = String(text || '').trim().slice(0, 1200);
  if (!clean) throw new Error('Nothing to say.');
  const status = await ttsStatus();
  if (!status.ready) throw new Error(status.hint || 'No local voice installed.');
  const base = path.join(os.tmpdir(), `robin-tts-${crypto.randomUUID()}`);
  const wav = `${base}.wav`;
  const script = path.join(ROOT, 'tools', 'tts_kokoro.py');

  if (status.engine === 'custom') {
    const cmd = process.env.ROBIN_TTS_CMD.replaceAll('{text}', JSON.stringify(clean)).replaceAll('{out}', wav);
    await run('/bin/sh', ['-c', cmd], { timeout: 60000 });
  } else if (status.engine === 'kokoro') {
    // The line goes in on stdin, so quotes and apostrophes survive untouched.
    const child = spawn('python3', [script, '--out', wav, '--voice', await voiceName(), '--speed', String(speedFor(kind))], { timeout: 120000 });
    await new Promise((resolve, reject) => {
      let err = '';
      child.stderr.on('data', (d) => { err += d.toString().slice(0, 2000); });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `kokoro exited ${code}`))));
      child.stdin.end(clean);
    });
  } else {
    const model = process.env.ROBIN_TTS_MODEL;
    if (!model) throw new Error('Set ROBIN_TTS_MODEL to a piper voice file (.onnx).');
    // piper 1.2 CLI: -m model -f output, --length-scale under 1 speaks faster.
    await run('/bin/sh', ['-c', `printf %s ${JSON.stringify(clean)} | piper -m ${JSON.stringify(model)} --length-scale ${PIPER_LENGTH_SCALE} -f ${JSON.stringify(wav)}`], { timeout: 60000 });
  }
  const buf = await fsp.readFile(wav);
  fsp.unlink(wav).catch(() => {});
  return buf;
}


/* ------------------------------------------------------------------ */
/* Acknowledgements: the short line she says the moment he asks for   */
/* something, so the first sound is instant while the answer is built. */
/* ------------------------------------------------------------------ */

const ACKS = ['Right then, Boss.', 'Straight away.', 'On it, Boss.', 'Consider it done.'];
const ACK_DIR = path.join(DATA_DIR, 'voice');

export async function ackAudio(i = 0) {
  const idx = ((Number(i) || 0) % ACKS.length + ACKS.length) % ACKS.length;
  const file = path.join(ACK_DIR, `ack-${idx}.wav`);
  try {
    return await fsp.readFile(file);
  } catch {}
  const buf = await speak(ACKS[idx], 'quick');
  try {
    await fsp.mkdir(ACK_DIR, { recursive: true });
    await fsp.writeFile(file, buf);
  } catch {}
  return buf;
}
