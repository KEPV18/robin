// Which models exist, and whether each one can actually serve Hermes. The gate
// is the model's own declared context length: Hermes refuses anything under
// 64,000 and the run dies later if we do not check it now.
import { loadSettings, getSecret } from './settings.mjs';

function nativeBase(baseUrl) {
  // Ollama serves its native API one level above the OpenAI-compatible /v1 path.
  return String(baseUrl || '').replace(/\/v1\/?$/, '').replace(/\/$/, '');
}

async function ollamaContext(base, model) {
  try {
    const r = await fetch(`${base}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return null;
    const d = await r.json();
    const info = d.model_info || {};
    for (const [k, v] of Object.entries(info)) {
      if (/context_length$/i.test(k) && Number(v)) return Number(v);
    }
    return null;
  } catch {
    return null;
  }
}

export async function listModelsWithContext() {
  const s = await loadSettings();
  const key = await getSecret('provider_key');
  const out = { provider: s.provider, base_url: s.base_url, min_context: s.min_context, models: [], error: null };

  if (s.provider === 'ollama' || s.provider === 'openai') {
    const base = nativeBase(s.base_url);
    try {
      const r = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (r.ok) {
        const d = await r.json();
        for (const m of d.models || []) {
          const ctx = await ollamaContext(base, m.name);
          out.models.push({ id: m.name, context: ctx, passes: ctx === null ? null : ctx >= s.min_context });
        }
        return out;
      }
    } catch (err) {
      out.error = String(err?.message || err);
    }
  }

  // Anything else: ask the OpenAI-compatible endpoint for its list, and be
  // honest that the context length is unknown rather than guessing.
  try {
    const h = { 'Content-Type': 'application/json' };
    if (key) h.Authorization = `Bearer ${key}`;
    const r = await fetch(`${s.base_url.replace(/\/$/, '')}/models`, { headers: h, signal: AbortSignal.timeout(4000) });
    if (r.ok) {
      const d = await r.json();
      for (const m of d.data || []) out.models.push({ id: m.id, context: null, passes: null });
    } else {
      out.error = `HTTP ${r.status}`;
    }
  } catch (err) {
    out.error = String(err?.message || err);
  }
  return out;
}

export function contextVerdict(ctx, min) {
  if (ctx === null || ctx === undefined) return 'context length not reported by this provider';
  if (ctx >= min) return `passes the ${Math.round(min / 1000)}k floor`;
  return `${ctx.toLocaleString()} context, below the ${Math.round(min / 1000)}k floor Hermes requires`;
}
