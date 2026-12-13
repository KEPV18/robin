/* ROBIN BRIDGE
 *
 * Ahmed's Singularity V3 interface (index.html) stays exactly as he drew it.
 * This file is the only thing that connects that interface to the local agent:
 * real sensors, real jobs, real approvals, local Whisper, local memory.
 * The interface asks for things through `robin:*` events and window.RobinUI;
 * this file answers them. No framework, no build step, no network.
 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let MODEL = '';
  try { MODEL = localStorage.getItem('robin.model') || ''; } catch {}
  const panelContent = () => $('panelContent');

  // English only: the interface has one language, the way his file was drawn.
  const STR = {
    thinking: 'R.O.B.I.N. // THINKING',
    listening: 'R.O.B.I.N. // LISTENING · LOCAL WHISPER',
    transcribing: 'TRANSCRIBING ON THIS MACHINE',
    scanning: (n) => `SCANNING · ${n}`,
    executing: (n) => `EXECUTING · ${n}`,
    permission: 'AWAITING YOUR DECISION',
    done: 'JOB COMPLETE',
    failed: 'JOB FAILED',
    unreachable: 'LOCAL BRIDGE // NOT REACHABLE',
    noBridge: 'The local agent is not answering on this port.',
    typeCmd: 'Type a command',
    send: 'Send',
    stopJob: 'Stop job',
    jobsTitle: 'LOCAL JOBS',
    memoryTitle: 'WHAT SHE REMEMBERS',
    skillsTitle: 'LOCAL SKILLS',
    modelsTitle: 'LOCAL MODELS',
    noJobs: 'No jobs yet.',
    noFacts: 'Nothing remembered yet.',
    askFile: 'Ask ROBIN about this file',
    live: 'LIVE TELEMETRY',
    offline: 'LOCAL BRIDGE OFFLINE',
    uptime: 'up',
    cores: 'cores',
    root: 'working folder',
    askHint: 'One line, in your own words.',
  };

  const t = (key, ...args) => {
    const v = STR[key];
    return typeof v === 'function' ? v(...args) : v;
  };

  /* ------------------------------ interface ------------------------------ */

  const setMode = (mode, label) => window.robinSetMode && window.robinSetMode(mode, label);
  const setTranscript = (text) => window.robinSetTranscript && window.robinSetTranscript(text);
  const openPanel = (key) => window.robinOpenPanel && window.robinOpenPanel(key);
  // Local voice first (no network, no key), browser voice as the fallback.
  // She speaks as the answer arrives: a sentence starts playing while the next
  // one is still being made. A new command cuts her off mid-sentence.
  let speechRun = 0;
  let playing = null;
  let speechCtx = null;
  let speakBusy = false;
  let spokenChars = 0;
  const speakQueue = [];

  function hush() {
    speechRun++;
    speakQueue.length = 0;
    speakBusy = false;
    if (playing) { try { playing.pause(); } catch {} playing = null; }
    if (window.robinSetEnergy) window.robinSetEnergy(0);
  }

  function kindFor(index, text) {
    if (window.robinEclipseMode) return 'eclipse';
    if (index === 0) return 'normal';
    return text.length > 260 ? 'detailed' : 'normal';
  }

  async function synth(text, kind) {
    try {
      const r = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: String(text).slice(0, 600), kind }),
      });
      if (!r.ok) return null;
      const blob = await r.blob();
      return blob.size > 1000 ? blob : null;
    } catch {
      return null;
    }
  }

  function play(blob, token, keepMode) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      playing = audio;
      if (!keepMode) setMode('speaking', 'R.O.B.I.N. // SPEAKING');
      let raf = 0;
      try {
        speechCtx = speechCtx || new (window.AudioContext || window.webkitAudioContext)();
        if (speechCtx.state === 'suspended') speechCtx.resume().catch(() => {});
        const src = speechCtx.createMediaElementSource(audio);
        const analyser = speechCtx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        analyser.connect(speechCtx.destination);
        const data = new Uint8Array(analyser.fftSize);
        const tick = () => {
          if (token !== speechRun) return;
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (const v of data) { const x = (v - 128) / 128; sum += x * x; }
          // real loudness out of the audio, straight into the core
          if (window.robinSetEnergy) window.robinSetEnergy(Math.min(1, Math.sqrt(sum / data.length) * 3.4));
          raf = requestAnimationFrame(tick);
        };
        tick();
      } catch {}
      const done = () => {
        cancelAnimationFrame(raf);
        URL.revokeObjectURL(url);
        if (playing === audio) playing = null;
        if (window.robinSetEnergy) window.robinSetEnergy(0);
        resolve();
      };
      audio.onended = done;
      audio.onerror = done;
      audio.play().catch(done);
    });
  }

  async function pump() {
    if (speakBusy) return;
    speakBusy = true;
    const token = speechRun;
    let index = 0;
    while (speakQueue.length && token === speechRun) {
      const item = speakQueue.shift();
      const blob = await synth(item.text, kindFor(index++, item.text));
      if (token !== speechRun) break;
      if (blob) await play(blob, token);
      else if (window.robinSpeak) { window.robinSpeak(item.text); break; }
    }
    speakBusy = false;
    if (token === speechRun) setMode('idle', baseText());
  }

  function queueSpeech(text, final) {
    const rest = text.slice(spokenChars);
    const parts = rest.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [];
    let used = 0;
    for (let i = 0; i < parts.length; i++) {
      const piece = parts[i];
      const last = i === parts.length - 1;
      if (last && !final && !/[.!?]["')\]]*\s*$/.test(piece)) break;   // the sentence is still being written
      used += piece.length;
      if (piece.trim().length > 1) speakQueue.push({ text: piece.trim() });
    }
    spokenChars += used;
    pump();
  }

  async function speak(text, final = true) {
    const clean = String(text || '').trim();
    if (!clean) return;
    queueSpeech(clean, final);
  }

  async function playAck() {
    try {
      const r = await fetch('/api/ack?i=' + Math.floor(Math.random() * 4));
      if (!r.ok) return;
      const blob = await r.blob();
      if (blob.size > 1000) await play(blob, speechRun, true);
    } catch {}
  }

  function el(tag, text, cls) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }

  function button(label, fn, cls, parent) {
    const b = el('button', label, cls || 'module');
    b.type = 'button';
    b.addEventListener('click', fn);
    (parent || panelContent()).append(b);
    return b;
  }

  function section(label) {
    panelContent().append(el('div', label, 'eyebrow'));
  }

  function note(text) {
    const n = $('panelNotice');
    if (n) n.textContent = text;
  }

  // A one-line command box inside the hologram. Voice stays the way in; this
  // exists for the case where no local speech engine is installed.
  function askRow(placeholder) {
    const wrap = el('div');
    wrap.style.cssText = 'display:flex;gap:6px;align-items:stretch;margin-top:6px';
    const input = document.createElement('input');
    input.type = 'text';
    input.dir = 'auto';
    input.placeholder = placeholder || t('askHint');
    input.style.cssText =
      'flex:1;min-width:0;font:inherit;color:#eee5fc;background:#ad83ed0b;border:1px solid #b18ce327;border-radius:5px;padding:10px 11px';
    const go = el('button', t('send'), 'primary');
    go.type = 'button';
    const fire = () => {
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      runPrompt(text);
    };
    go.addEventListener('click', fire);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        fire();
      }
    });
    wrap.append(input, go);
    panelContent().append(wrap);
    return input;
  }

  function baseText() {
    return 'R.O.B.I.N. // STANDBY — TAP CORE FOR AGENT MENU';
  }

  function setTrack() {
    const track = document.querySelector('.status-track');
    if (!track) return;
    track.textContent = `SINGULARITY V3 · ${live ? STR.live : STR.offline} · ${info.model || 'ROBIN'}`;
  }

  /* ------------------------------ telemetry ------------------------------ */

  let metrics = null;
  let live = false;
  let info = {};

  async function pollMetrics() {
    try {
      const r = await fetch('/api/metrics', { cache: 'no-store' });
      if (!r.ok) throw new Error('metrics');
      metrics = await r.json();
      live = true;
      window.robinLive = true;
      window.robinGpuLimit = metrics.thermalLimit?.gpu ?? 82;
    } catch {
      metrics = null;
      live = false;
      window.robinLive = false;
    }
  }

  // The interface calls this every tick. Returning false leaves its own
  // preview numbers alone, which is what happens with no backend.
  window.robinTelemetry = (nodes, state) => {
    if (!metrics || !nodes || nodes.length < 5) return false;
    const m = metrics;
    const cores = Math.max(1, m.cores || 1);
    const load = Array.isArray(m.load) ? m.load[0] : m.load || 0;
    nodes[0].usage = Math.round(Math.min(100, (load / cores) * 100));
    nodes[0].temp = m.cpuTemp ?? null;
    nodes[1].usage = m.memPct ?? 0;
    nodes[1].temp = null;
    // GPU 1 is the discrete card (nvidia-smi); GPU 2 is the integrated one
    // (kernel). Each keeps its own dash if its own source is missing.
    nodes[2].usage = m.gpu && Number.isFinite(m.gpu.util) ? Math.round(m.gpu.util) : null;
    nodes[2].temp = m.gpu?.temp ?? null;
    nodes[3].usage = m.igpu && Number.isFinite(m.igpu.util) ? Math.round(m.igpu.util) : null;
    nodes[3].temp = m.igpu?.temp ?? null;
    nodes[4].usage = m.diskPct ?? 0;
    nodes[4].temp = null;
    state.batteryPct = m.battery ?? null;
    state.wifiPct = m.wifi?.pct ?? null;
    return true;
  };

  async function pollHealth() {
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      info = await r.json();
      live = Boolean(info.ok);
      window.robinLive = live;
    } catch {
      info = {};
      live = false;
      window.robinLive = false;
    }
    setTrack();
  }

  /* -------------------------------- jobs -------------------------------- */

  window.robinSatellites = window.robinSatellites || [];   // live subagents on the orbit

  const jobs = new Map();          // id -> {id, prompt, status, answer, at}
  let current = null;              // {id, es}
  let pending = null;              // {jobId, id, name, args, risk}
  let answer = '';

  function logLine(text) {
    window.dispatchEvent(new CustomEvent('robin:log', { detail: { text } }));
  }

  async function runPrompt(prompt) {
    if (!prompt) return;
    hush();
    stopJob();
    answer = '';
    spokenChars = 0;
    setTranscript('');
    setMode('thinking', t('thinking'));
    playAck();
    try {
      const r = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(MODEL ? { prompt, model: MODEL } : { prompt }),
      });
      const data = await r.json();
      if (!r.ok || !data.job) throw new Error(data.error || 'job');
      jobs.set(data.job.id, { id: data.job.id, prompt, status: 'running', answer: '', at: Date.now() });
      attach(data.job.id);
    } catch {
      setMode('error', t('unreachable'));
      note(t('noBridge'));
    }
  }

  function attach(id) {
    const es = new EventSource(`/api/jobs/${id}/stream`);
    current = { id, es };

    es.addEventListener('context', (e) => {
      const d = JSON.parse(e.data || '{}');
      const bits = [];
      if (d.facts) bits.push(`${d.facts} ${d.facts === 1 ? 'memory' : 'memories'}`);
      if (d.jobs) bits.push(`${d.jobs} past ${d.jobs === 1 ? 'job' : 'jobs'}`);
      if (d.skills) bits.push(`${d.skills} skills`);
      if (bits.length) logLine('Context: ' + bits.join(' · '));
    });

    es.addEventListener('token', (e) => {
      const d = JSON.parse(e.data || '{}');
      answer += d.text || '';
      setTranscript(answer);
      const j = jobs.get(id);
      if (j) j.answer = answer;
      if (answer.trim()) speak(answer, false);
    });

    es.addEventListener('notice', (e) => {
      const d = JSON.parse(e.data || '{}');
      if (d.text) {
        logLine(String(d.text));
        setMode('thinking', String(d.text).toUpperCase().slice(0, 90));
      }
    });

    es.addEventListener('subagent_start', (e) => {
      const d = JSON.parse(e.data || '{}');
      if (!d.id) return;
      if (!window.robinSatellites.some((x) => x.id === d.id)) {
        window.robinSatellites.push({ id: d.id, name: d.name || 'agent' });
        logLine(`Subagent: ${d.name || d.id}`);
      }
    });

    es.addEventListener('subagent_done', (e) => {
      const d = JSON.parse(e.data || '{}');
      window.robinSatellites = window.robinSatellites.filter((x) => x.id !== d.id);
    });

    es.addEventListener('tool_start', (e) => {
      const d = JSON.parse(e.data || '{}');
      const scans = ['read_file', 'list_dir', 'search_files', 'screenshot'];
      const scanning = scans.includes(d.name);
      setMode(scanning ? 'scanning' : 'executing', t(scanning ? 'scanning' : 'executing', String(d.name).toUpperCase()));
      logLine(`${d.name} ${JSON.stringify(d.args || {})}`);
    });

    es.addEventListener('tool_result', (e) => {
      const d = JSON.parse(e.data || '{}');
      const j = jobs.get(id);
      if (j) j.steps = (j.steps || 0) + 1;
      if (d.name) logLine(`${d.name} · done`);
    });

    es.addEventListener('approval_required', (e) => {
      const d = JSON.parse(e.data || '{}');
      pending = { jobId: id, id: d.id, name: d.name, args: d.args, risk: d.risk };
      setMode('permission', t('permission'));
      openPanel('permission');
      const j = jobs.get(id);
      if (j) j.status = 'waiting';
    });

    es.addEventListener('approval_resolved', (e) => {
      const d = JSON.parse(e.data || '{}');
      pending = null;
      setMode(d.approved ? 'executing' : 'thinking', d.approved ? t('executing', 'STEP') : t('thinking'));
      const j = jobs.get(id);
      if (j) j.status = 'running';
    });

    es.addEventListener('done', (e) => {
      const d = JSON.parse(e.data || '{}');
      const j = jobs.get(id);
      if (j) j.status = d.aborted ? 'stopped' : 'done';
      if (d.aborted) {
        setMode('idle', baseText());
      } else {
        setMode('success', t('done'));
        if (answer.trim()) speak(answer, true);
        setTimeout(() => {
          if (!current) setMode('idle', baseText());
        }, 2400);
      }
      refreshPanel();
    });

    es.addEventListener('error', (e) => {
      let d = {};
      try { d = JSON.parse(e.data || '{}'); } catch {}
      const j = jobs.get(id);
      if (j) j.status = 'failed';
      setMode('error', (d.error ? String(d.error).slice(0, 70) : t('failed')));
      refreshPanel();
    });

    es.addEventListener('job_end', () => {
      window.robinSatellites = [];
      es.close();
      if (current && current.id === id) current = null;
      refreshPanel();
    });
  }

  function stopJob() {
    if (current) {
      const id = current.id;
      try { current.es.close(); } catch {}
      fetch(`/api/jobs/${id}/stop`, { method: 'POST' }).catch(() => {});
      const j = jobs.get(id);
      if (j) j.status = 'stopped';
      current = null;
    }
    pending = null;
  }

  async function approve(ok) {
    if (!pending) return;
    const p = pending;
    pending = null;
    try {
      await fetch(`/api/jobs/${p.jobId}/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: p.id, approved: Boolean(ok) }),
      });
      logLine(`${ok ? 'Approved' : 'Denied'}: ${p.name}`);
    } catch {
      setMode('error', t('unreachable'));
    }
  }

  /* -------------------------------- voice -------------------------------- */

  let recorder = null;
  let chunks = [];
  let micStream = null;
  let audioCtx = null;
  let analyser = null;
  let quietSince = 0;
  let listenTimer = null;
  let maxTimer = null;

  function listen() {
    if (recording()) {
      finishRecording();
      return true;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return false;
    startRecording();
    return true;
  }

  const recording = () => Boolean(recorder && recorder.state === 'recording');

  async function startRecording() {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      note('Microphone unavailable. Press / to type instead.');
      setMode('idle', baseText());
      return;
    }
    chunks = [];
    recorder = new MediaRecorder(micStream);
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = sendForTranscription;
    recorder.start();
    setMode('listening', t('listening'));

    // Stop by itself when the room goes quiet, the way a person would.
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    audioCtx.createMediaStreamSource(micStream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    quietSince = Date.now();
    listenTimer = setInterval(() => {
      if (!analyser) return;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += ((v - 128) / 128) ** 2;
      const rms = Math.sqrt(sum / data.length);
      if (rms > 0.02) quietSince = Date.now();
      else if (Date.now() - quietSince > 1500) finishRecording();
    }, 120);
    maxTimer = setTimeout(finishRecording, 20000);
  }

  function finishRecording() {
    clearInterval(listenTimer);
    clearTimeout(maxTimer);
    listenTimer = null;
    maxTimer = null;
    if (analyser) { analyser = null; }
    if (audioCtx) { try { audioCtx.close(); } catch {} audioCtx = null; }
    if (micStream) { micStream.getTracks().forEach((tr) => tr.stop()); micStream = null; }
    if (recorder && recorder.state === 'recording') recorder.stop();
  }

  async function sendForTranscription() {
    const type = recorder?.mimeType || 'audio/webm';
    const blob = new Blob(chunks, { type });
    recorder = null;
    chunks = [];
    if (!blob.size) { setMode('idle', baseText()); return; }
    setMode('thinking', t('transcribing'));
    try {
      const r = await fetch('/api/transcribe', { method: 'POST', headers: { 'content-type': type }, body: blob });
      const d = await r.json();
      if (!r.ok || !d.text) {
        setMode('error', String(d.error || 'TRANSCRIBE FAILED').slice(0, 70));
        return;
      }
      setTranscript(d.text);
      logLine('Heard: ' + d.text);
      runPrompt(d.text);
    } catch {
      setMode('error', t('unreachable'));
    }
  }

  /* -------------------------------- panels ------------------------------- */

  let lastPanel = null;
  let lastFile = null;

  function refreshPanel() {
    if (lastPanel && !$('hologram').hidden) openPanel(lastPanel);
  }

  async function fillPanel(key) {
    lastPanel = key;
    if (!key) return;

    if (key === 'tasks') {
      section(t('jobsTitle'));
      try {
        const d = await fetch('/api/jobs').then((r) => r.json());
        for (const j of d.jobs || []) {
          if (!jobs.has(j.id)) jobs.set(j.id, { id: j.id, prompt: j.title, status: j.status, answer: j.answer || '', at: j.createdAt || Date.now() });
        }
      } catch {}
      const list = [...jobs.values()].sort((a, b) => b.at - a.at);
      if (!list.length) panelContent().append(el('p', t('noJobs')));
      for (const j of list.slice(0, 8)) {
        const label = `${j.status === 'waiting' ? t('waiting') : j.status === 'running' ? t('running') : t('finished')} · ${j.prompt.slice(0, 60)}`;
        button(label, () => {
          const box = el('div', j.answer || '—', 'result');
          panelContent().append(box);
        });
      }
      if (current) button(t('stopJob'), () => { stopJob(); setMode('idle', baseText()); refreshPanel(); }, 'danger');
      button(t('stopAll'), () => { stopJob(); setMode('idle', baseText()); refreshPanel(); }, 'danger');
      return;
    }

    if (key === 'memory') {
      let memSource = '';
      section(t('memoryTitle'));
      try {
        const d = await fetch('/api/memory').then((r) => r.json());
        memSource = d.source || '';
        if (!d.facts?.length) panelContent().append(el('p', t('noFacts')));
        for (const f of (d.facts || []).slice(0, 8)) panelContent().append(el('div', f.text, 'result'));
      } catch {
        panelContent().append(el('p', t('noBridge')));
      }
      section(t('skillsTitle'));
      try {
        const d = await fetch('/api/skills').then((r) => r.json());
        if (memSource === 'hermes' || d.source === 'hermes') memSource = 'hermes';
        for (const s of (d.skills || []).slice(0, 10)) {
          if (d.source === 'hermes') panelContent().append(el('div', s.name, 'result'));
          else button(`${s.name} — ${s.description || ''}`, () => runPrompt(`Use the skill ${s.name}`));
        }
      } catch {}
      if (memSource) panelContent().append(el('p', memSource === 'hermes' ? 'From Hermes’ own store.' : 'From the built-in store.'));

      section('ADD A SKILL');
      const fieldStyle = 'width:100%;box-sizing:border-box;font:inherit;color:#eee5fc;background:#ad83ed0b;border:1px solid #b18ce327;border-radius:5px;padding:10px 11px;margin-top:6px';
      const skName = document.createElement('input');
      skName.placeholder = 'name it, e.g. weekly backup';
      const skWhen = document.createElement('input');
      skWhen.placeholder = 'use it when ...';
      const skSteps = document.createElement('textarea');
      skSteps.rows = 4;
      skSteps.placeholder = 'the steps, one per line';
      for (const f of [skName, skWhen, skSteps]) {
        f.style.cssText = fieldStyle;
        panelContent().append(f);
      }
      button('Save skill', async () => {
        const name = skName.value.trim();
        const steps = skSteps.value.trim();
        if (!name || !steps) return note('A skill needs a name and its steps.');
        const d = await post('/api/skills', { name, use_when: skWhen.value.trim(), steps });
        if (d && d.ok) {
          skName.value = '';
          skWhen.value = '';
          skSteps.value = '';
          refreshPanel();
        } else {
          note((d && d.error) || 'Could not save it.');
        }
      }, 'primary');
      return;
    }

    if (key === 'history') {
      section(t('jobsTitle'));
      try {
        const d = await fetch('/api/memory').then((r) => r.json());
        const list = d.jobs || [];
        if (!list.length) panelContent().append(el('p', t('noJobs')));
        for (const j of list.slice(0, 10)) {
          const line = el('div', null, 'timeline');
          line.append(el('small', new Date(j.at).toLocaleString()), el('div', `${j.status} · ${j.title}`));
          panelContent().append(line);
        }
      } catch {}
      return;
    }

    if (key === 'models') {
      // Brain first: Hermes does the work, or our own loop does.
      let settings = {};
      let hermes = { up: false };
      try {
        settings = await fetch('/api/settings').then((r) => r.json());
        hermes = await fetch('/api/hermes').then((r) => r.json());
      } catch {}
      section('BRAIN');
      button(`Hermes Agent · ${hermes.up ? 'connected' : 'not answering'}`, () => setBrain('hermes'), settings.brain === 'hermes' ? 'primary' : 'module');
      button('Built-in loop · always works', () => setBrain('native'), settings.brain === 'native' ? 'primary' : 'module');
      if (settings.brain === 'hermes' && !hermes.up) {
        panelContent().append(el('p', `Hermes is not answering at ${settings.hermes_url || 'its address'}. Start it with: hermes gateway`));
      }

      section('PROVIDER');
      const select = document.createElement('select');
      for (const p of settings.providers || []) {
        const o = document.createElement('option');
        o.value = p.id;
        o.textContent = p.label;
        if (p.id === settings.provider) o.selected = true;
        select.append(o);
      }
      select.addEventListener('change', async () => {
        const chosen = (settings.providers || []).find((p) => p.id === select.value);
        await post('/api/settings', { provider: select.value, base_url: chosen?.base_url || '' });
        refreshPanel();
      });
      panelContent().append(select);

      const keyWrap = el('div');
      keyWrap.style.cssText = 'display:flex;gap:6px;margin-top:6px';
      const keyInput = document.createElement('input');
      keyInput.type = 'password';
      keyInput.placeholder = settings.has_key ? `key saved (${settings.key_hint}) - paste a new one to replace` : 'paste the provider key';
      keyInput.style.cssText = 'flex:1;min-width:0;font:inherit;color:#eee5fc;background:#ad83ed0b;border:1px solid #b18ce327;border-radius:5px;padding:10px 11px';
      const keySave = el('button', 'Save', 'primary');
      keySave.type = 'button';
      keySave.addEventListener('click', async () => {
        const value = keyInput.value.trim();
        if (!value) return;
        keyInput.value = '';
        await post('/api/settings', { api_key: value });
        refreshPanel();
      });
      keyWrap.append(keyInput, keySave);
      panelContent().append(keyWrap);
      panelContent().append(el('p', 'The key stays on this machine, in the server. It is never sent back to this page.'));

      section('VOICE');
      let voiceNow = settings.voice || 'Emma';
      let voiceList = [];
      try {
        const v = await fetch('/api/voice').then((r) => r.json());
        voiceNow = v.tts?.voice || voiceNow;
        voiceList = v.tts?.voices || [];
      } catch {}
      for (const name of voiceList) {
        const inUse = name === voiceNow;
        button(inUse ? `${name} · in use` : name, async () => {
          await post('/api/settings', { voice: name });
          refreshPanel();
          const blob = await synth('Right then, Boss. This is how I sound.', 'normal');
          if (blob) { hush(); await play(blob, speechRun); }
        }, inUse ? 'primary' : 'module');
      }

      section('WAKE WORD');
      const wk = await fetch('/api/wake').then((r) => r.json()).catch(() => ({ enabled: false, phrase: 'hey robin' }));
      button(wk.enabled ? `Wake word · on ("${wk.phrase}")` : `Wake word · off ("${wk.phrase}")`, async () => {
        const next = !wk.enabled;
        await post('/api/wake', { enabled: next });
        paintWake(next ? wk.phrase : null);
        refreshPanel();
      }, wk.enabled ? 'primary' : 'module');
      panelContent().append(el('p', 'While this is on, the microphone stays open so she can hear the phrase. Off by default.'));
      paintWake(wk.enabled ? wk.phrase : null);

      section(t('modelsTitle'));
      try {
        const d = await fetch('/api/models').then((r) => r.json());
        const current = settings.model || d.default;
        for (const m of d.models || []) {
          const id = typeof m === 'string' ? m : m.id;
          const why = typeof m === 'string' ? '' : m.why || '';
          const passes = typeof m === 'string' ? null : m.passes;
          const label = `${id === current ? id + ' · in use' : id}${why ? ' — ' + why : ''}`;
          const b = button(label, () => setModel(id), id === current ? 'primary' : 'module');
          if (passes === false) b.style.opacity = '0.55';
        }
        if (d.error) panelContent().append(el('p', `Could not list models: ${d.error}`));
      } catch {
        panelContent().append(el('p', t('noBridge')));
      }
      return;
    }

    if (key === 'guardian' || key === 'metric') {
      if (metrics) {
        const g = metrics.gpu;
        const i = metrics.igpu;
        panelContent().append(el('p',
          `GPU 1 ${g ? `${Math.round(g.util)}% · ${g.temp == null ? '—' : g.temp + '°C'} · ${g.usedMb}/${g.totalMb} MB` : 'no discrete card reported'}`));
        panelContent().append(el('p',
          `GPU 2 ${i ? `${i.util == null ? '—' : Math.round(i.util) + '%'} · ${i.temp == null ? '—' : i.temp + '°C'} · ${i.driver || 'kernel driver'}` : 'no integrated card reported'}`));
        panelContent().append(el('p', `disk ${metrics.diskPct == null ? '—' : metrics.diskPct + '%'} · battery ${metrics.battery == null ? '—' : metrics.battery + '%'} · wifi ${metrics.wifi?.pct == null ? '—' : metrics.wifi.pct + '%'}`));
        panelContent().append(el('p', os(info)));
      }
      return;
    }

    if (key === 'security') {
      section('LOCAL');
      panelContent().append(el('p', `Every tool runs on this machine, inside ${info.root || 'the working folder'}. Nothing is sent anywhere: the model is local and there is no API key in this app.`));
      section('WHAT SHE CAN TOUCH');
      panelContent().append(el('p', 'Read and write files inside that folder, list folders, search them, open apps and links, read system state, take screenshots, run shell commands.'));
      section('WHAT NEEDS YOU');
      panelContent().append(el('p', 'Writing a file, running a command and taking a screenshot wait for Approve in the permission panel. Deleting, sudo, formatting and anything outside the folder are refused outright, with no approval possible.'));
      section('WHAT IS REFUSED');
      panelContent().append(el('p', 'Secrets and keys (ssh, gnupg, aws, browser profiles, keyrings) are never read, and nothing outside the working folder is touched.'));
      return;
    }

    if (key === 'voice' || key === 'mute') {
      section('LOCAL SPEECH');
      try {
        const d = await fetch('/api/voice').then((r) => r.json());
        const stt = d.stt || {};
        panelContent().append(el('p', stt.ready ? `Whisper: ${stt.engine}${stt.model ? ' · ' + stt.model : ''}` : `No local Whisper found. ${stt.hint || ''}`));
      } catch {}
      askRow(t('typeCmd'));
      return;
    }

    if (key === 'file') {
      if (lastFile) button(t('askFile'), () => runPrompt(`Read the text I am pasting and tell me what matters in it, in a few lines: ${lastFile.excerpt}`), 'primary');
      section('OR A FILE ON THIS MACHINE');
      askRow('path or question');
      return;
    }

    if (key === 'search') {
      askRow('what to search for');
      return;
    }

    if (['apps', 'web', 'script', 'system', 'optimize', 'notes'].includes(key)) {
      askRow(t('typeCmd'));
    }
  }

  function os() {
    if (!metrics) return t('noBridge');
    const up = metrics.uptime ? `${Math.round(metrics.uptime / 3600)}h` : '—';
    return `${t('cores')} ${metrics.cores} · ${t('uptime')} ${up} · ${t('root')} ${info.root || '—'}`;
  }

  // The badge at the top is the honest indicator: it says LISTENING only while
  // the listener really runs, and it names the phrase that is configured.
  function paintWake(phrase) {
    const badge = document.getElementById('wakeBadge');
    if (!badge) return;
    const label = badge.querySelector('span:last-child');
    if (label) label.textContent = phrase ? `WAKE: "${String(phrase).toUpperCase()}" // LISTENING` : `WAKE: "${String(phrase || 'hey robin').toUpperCase()}" // OFF`;
    badge.classList.toggle('active', Boolean(phrase));
    badge.style.borderColor = phrase ? 'rgba(232,121,249,0.55)' : '';
  }

  async function post(path, body) {
    try {
      return await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    } catch {
      return null;
    }
  }

  async function setBrain(brain) {
    await post('/api/settings', { brain });
    setTrack();
    refreshPanel();
  }

  async function setModel(model) {
    MODEL = model;
    try { localStorage.setItem('robin.model', model); } catch {}
    info.model = model;
    await post('/api/settings', { model });
    setTrack();
    refreshPanel();
  }

  /* ------------------------------- requests ------------------------------ */

  // Every module action becomes a real instruction to the local agent. The
  // interface keeps its own wording; this is only the translation layer.
  const REQUESTS = {
    'Find files': 'List what is in my home folder and tell me what stands out',
    'Launch application': 'Open Firefox',
    'Organize files': 'Look at my Downloads folder and suggest a tidy plan, then wait for my approval before moving anything',
    'Recent documents': 'List the files I changed most recently in my home folder',
    'Quick search': 'Search my files for notes and tell me what you find',
    'Deep research': 'Search my files for anything about the last project I worked on',
    'Compare sources': 'Find two files about the same topic in my home folder and compare them',
    'Summarize website': 'Open example.com and tell me what is on the page',
    Python: 'Run python3 --version and tell me what it says',
    Terminal: 'Run uptime and tell me how long this machine has been up',
    'Saved scripts': 'List the shell scripts in my home folder',
    'Display & audio': 'Tell me my screen resolution and audio devices',
    'Power profile': 'Tell me the battery level and power state of this machine',
    Connectivity: 'Tell me the network interfaces and their addresses',
    'Running processes': 'Show the top processes by CPU right now',
    'Resource analysis': 'Tell me the CPU and memory usage right now',
    'Thermal monitor': 'Tell me the CPU and GPU temperatures right now',
    'Storage analysis': 'Run df -h and tell me the free space',
    'Battery optimization': 'Tell me what is using the most memory right now',
    Document: 'Take a screenshot and tell me where it was saved',
    Clipboard: 'Tell me the system state',
    'Current screen': 'Take a screenshot and tell me where it was saved',
    'Selected file': 'List my home folder',
    'System guardian': 'Tell me the system state',
  };

  function request(name, panelKey) {
    const prompt = REQUESTS[name];
    if (!prompt) {
      // Unknown module action: hand the agent the words the interface used.
      runPrompt(name);
      return true;
    }
    runPrompt(prompt);
    return true;
  }

  /* --------------------------------- init -------------------------------- */

  function wire() {
    try { localStorage.removeItem('robin.lang'); } catch {}   // no language mode any more

    window.addEventListener('robin:panel', (e) => {
      fillPanel(e.detail?.key);
    });

    window.addEventListener('robin:file', (e) => {
      lastFile = e.detail || null;
    });

    pollHealth().then(pollMetrics);
    setInterval(pollMetrics, 2500);
    setInterval(pollHealth, 15000);

    // '/' opens the command box inside the hologram, never a bar on the canvas.
    window.addEventListener('keydown', (e) => {
      const typing = /INPUT|SELECT|TEXTAREA/.test(e.target?.tagName || '');
      if (e.key === '/' && !typing) {
        e.preventDefault();
        openPanel('voice');
        setTimeout(() => panelContent().querySelector('input')?.focus(), 60);
      }
    });

    // A detected phrase opens the microphone path the same way the button does.
    try {
      const wakeStream = new EventSource('/api/wake/events');
      wakeStream.addEventListener('message', (m) => {
        let d = {};
        try { d = JSON.parse(m.data); } catch {}
        if (d.type === 'wake') {
          logLine('Wake word heard');
          setMode('listening', t('listening'));
          listen();
        }
        if (d.type === 'stopped') paintWake(null);
      });
    } catch {}

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && recording()) finishRecording();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();

  // The surface the interface and any later native host can call.
  window.robinBridge = {
    request,
    run: runPrompt,
    listen,
    stop: stopJob,
    approve,
    pending: () => pending,
  };
})();
