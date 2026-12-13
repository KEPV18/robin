// Local speech-to-text. No cloud: the recording is written to a temp file and
// handed to whichever local Whisper build is installed on this machine.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const run = promisify(execFile);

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
/* Voice out: local, free, female. Piper if it is installed, or any    */
/* command you point ROBIN_TTS_CMD at. Never a cloud voice.            */
/* ------------------------------------------------------------------ */

export async function ttsStatus() {
  if (process.env.ROBIN_TTS_CMD) return { ready: true, engine: 'custom', hint: null };
  try {
    await run('/bin/sh', ['-c', 'command -v piper'], { timeout: 3000 });
    return {
      ready: true,
      engine: 'piper',
      model: process.env.ROBIN_TTS_MODEL || '',
      hint: process.env.ROBIN_TTS_MODEL ? null : 'Set ROBIN_TTS_MODEL to a piper voice file (.onnx).',
    };
  } catch {
    return { ready: false, engine: null, hint: 'Install piper, or set ROBIN_TTS_CMD.' };
  }
}

export async function speak(text) {
  const clean = String(text || '').trim().slice(0, 1200);
  if (!clean) throw new Error('Nothing to say.');
  const status = await ttsStatus();
  if (!status.ready) throw new Error(status.hint || 'No local voice installed.');
  const base = path.join(os.tmpdir(), `robin-tts-${crypto.randomUUID()}`);
  const wav = `${base}.wav`;

  if (process.env.ROBIN_TTS_CMD) {
    const cmd = process.env.ROBIN_TTS_CMD.replaceAll('{text}', JSON.stringify(clean)).replaceAll('{out}', wav);
    await run('/bin/sh', ['-c', cmd], { timeout: 60000 });
  } else {
    const model = process.env.ROBIN_TTS_MODEL;
    if (!model) throw new Error('Set ROBIN_TTS_MODEL to a piper voice file (.onnx).');
    await run('/bin/sh', ['-c', `printf %s ${JSON.stringify(clean)} | piper --model ${JSON.stringify(model)} --output_file ${JSON.stringify(wav)}`], { timeout: 60000 });
  }
  const buf = await fsp.readFile(wav);
  fsp.unlink(wav).catch(() => {});
  return buf;
}
