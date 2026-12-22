// Streamed completions for Dive's Pilot mode.
// Pilot is a Linux/KDE port of OpenUltron's one-command-per-line Pilot design
// (Apache-2.0, https://github.com/codeWithNitish01/OpenUltron; inspired by Freefall, MIT).
// The local gateway always attaches Robin's own agent tools, so Pilot's system prompt
// insists on command-only replies and we forward only the text deltas.
import { AGENT_URL, agentKey } from './agent-runtime.mjs';

export const PILOT_MODEL = 'robin-agent';
export const PILOT_MAX_TOKENS = 400;
export const PILOT_TEMPERATURE = 0.1;

function deltaFromChunk(chunk) {
  if (!chunk || typeof chunk !== 'object') return '';
  if (chunk.model === 'keepalive') return '';
  const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
  const delta = choice?.delta?.content;
  if (typeof delta === 'string') return delta;
  const message = choice?.message?.content;
  return typeof message === 'string' ? message : '';
}

export async function* streamPilot(messages, options = {}) {
  const {
    signal,
    fetchImpl = globalThis.fetch,
    baseUrl = AGENT_URL,
    key,
    model = PILOT_MODEL,
    maxTokens = PILOT_MAX_TOKENS,
    temperature = PILOT_TEMPERATURE,
  } = options;
  if (typeof fetchImpl !== 'function') throw new Error('Fetch is unavailable.');
  const token = key === undefined ? await agentKey() : String(key || '');
  const response = await fetchImpl(`${String(baseUrl).replace(/\/$/, '')}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      model,
      messages: Array.isArray(messages) ? messages : [],
      max_tokens: maxTokens,
      temperature,
      stream: true,
    }),
    signal,
  });
  if (!response || !response.ok) {
    const status = response?.status || 502;
    let detail = '';
    try { detail = await response.text(); } catch {}
    throw new Error(`Pilot model failed (${status})${detail ? ': ' + detail.slice(0, 240) : ''}`);
  }
  const type = String(response.headers?.get?.('content-type') || '').toLowerCase();
  if (type.includes('application/json')) {
    const data = await response.json();
    const text = deltaFromChunk(data);
    if (text) yield text;
    return;
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    for (const line of String(text).split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let chunk;
      try { chunk = JSON.parse(payload); } catch { continue; }
      const delta = deltaFromChunk(chunk);
      if (delta) yield delta;
    }
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.search(/\r?\n/)) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + (buffer[index] === '\r' ? 2 : 1));
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let chunk;
        try { chunk = JSON.parse(payload); } catch { continue; }
        const delta = deltaFromChunk(chunk);
        if (delta) yield delta;
      }
    }
    buffer += decoder.decode();
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const payload = tail.slice(5).trim();
      if (payload && payload !== '[DONE]') {
        try {
          const delta = deltaFromChunk(JSON.parse(payload));
          if (delta) yield delta;
        } catch {}
      }
    }
  } finally {
    try { reader.releaseLock?.(); } catch {}
  }
}
