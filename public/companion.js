// Robin's board: the orb, the cards and the command bar. Everything shown here is real state, and every button acts.
(() => {
  const $ = (id) => document.getElementById(id);
  const ui = window.robinUi, desktop = window.robinDesktop;
  const bridge = () => window.robinBridge;
  let still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const el = (tag, text = '', cls = '') => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const remember = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
  const recall = (key, other) => { try { return JSON.parse(localStorage.getItem(key)) ?? other; } catch { return other; } };
  const orb = $('orb'), eyes = $('orbEyes'), paths = $('connectorPaths'), input = $('commandInput');
  const cards = () => [...document.querySelectorAll('.board-card')];
  const shown = (card) => !card.hidden && !card.classList.contains('is-hidden');
  const toast = (text) => ui.toast(text);
  const ask = (text) => { if (text) { ui.wake(); void bridge()?.run(text); } };

  // ---- Where the mouse is: the page knows it inside the window, the desktop tells the rest (both screens).
  const mouse = { x: innerWidth / 2, y: innerHeight * .6, moved: 0, own: 0 };
  let lastInput = performance.now();
  function see(x, y) {
    if (Math.hypot(x - mouse.x, y - mouse.y) > 2) { mouse.moved = performance.now(); wake(); }
    mouse.x = x; mouse.y = y;
  }
  addEventListener('pointermove', (e) => { mouse.own = performance.now(); lastInput = performance.now(); see(e.clientX, e.clientY); }, { capture: true, passive: true });
  addEventListener('pointerdown', () => { lastInput = performance.now(); wake(); }, { capture: true, passive: true });
  addEventListener('keydown', () => { lastInput = performance.now(); wake(); }, { capture: true, passive: true });
  desktop?.gaze?.(({ x, y, width }) => {
    if (performance.now() - mouse.own < 250) return;
    const scale = width ? document.documentElement.clientWidth / width : 1;
    see(x * scale, y * scale);
  });

  // ---- Mood: the agent's real state.
  const MOODS = { idle: '#e2e4ea', listening: '#ccced4', thinking: '#c4c6cb', speaking: '#afb0b5', happy: '#34d399', alert: '#fbbf24', sleep: '#717275' };
  const OF = { listening: 'listening', thinking: 'thinking', executing: 'thinking', scanning: 'thinking', speaking: 'speaking', success: 'happy', permission: 'alert', error: 'alert' };
  let mode = 'idle', level = 0, levelAt = 0;

  // ---- The atom cloud: Ultron-style live orb in Robin's silver. The classic sphere stays when it is off or unsupported.
  const LOOK = 'robin.board.look';
  let atoms = null, atomsAt = -1e9, atomsMisses = 0;
  function atomMood() { return ui.sleeping() ? 'sleep' : mode || 'idle'; }
  function look(name = recall(LOOK, 'atoms')) {
    if (name === 'atoms' && !atoms && atomsMisses < 6 && performance.now() - atomsAt > 1500) {
      atomsAt = performance.now();
      atoms = window.RobinAtomCloud?.mount($('orbAtoms'), { size: 300 }) || null;
      if (atoms) $('orbAtoms').addEventListener('robin-orb-lost', redraw, { once: true });
      else { atomsMisses++; redraw(); }
    }
    const on = name === 'atoms' && !!atoms;
    document.body.classList.toggle('orb-look-atoms', on);
    if (on) { atoms.mood(atomMood()); if (!document.hidden) atoms.start(); } else atoms?.stop();
    return on ? 'atoms' : 'classic';
  }
  // Sleep or a switched graphics card takes the drawing away: a new canvas brings the atoms back by itself.
  function redraw() {
    if (atoms && performance.now() - atomsAt < 60000) atomsMisses++; else if (atoms) atomsMisses = 0;
    atoms = null;
    document.body.classList.remove('orb-look-atoms');
    const old = $('orbAtoms');
    old.replaceWith(old.cloneNode());
    if (atomsMisses < 6) setTimeout(() => look(), 2000 * (atomsMisses + 1));
  }
  function setLook(name) { remember(LOOK, name); return look(name); }

  function mood() {
    atoms?.mood(atomMood());
    const name = ui.sleeping() ? 'sleep' : OF[mode] || 'idle';
    if (orb.dataset.mood === name) return;
    orb.dataset.mood = name;
    orb.style.setProperty('--mood', MOODS[name]);
    const button = { speaking: 'idle', alert: 'thinking' }[name] || name;
    document.querySelectorAll('.mood-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mood === button);
      b.setAttribute('aria-pressed', String(b.dataset.mood === button));
    });
    $('micButton').classList.toggle('is-listening', name === 'listening');
    input.placeholder = name === 'listening' ? 'Listening to you…' : 'Ask Robin… or press Space to speak';
  }
  if (!still) setInterval(() => {
    if (document.hidden || ['sleep', 'happy'].includes(orb.dataset.mood)) return;
    orb.dataset.blink = 'true';
    setTimeout(() => { orb.dataset.blink = 'false'; }, 130);
  }, 3800);

  // ---- Robin's place: floats around home like a cloud, waits under the mouse, goes beside the card in use.
  const area = () => document.body.classList.contains('split-view') ? innerWidth * .46
    : document.body.classList.contains('mail-view') ? innerWidth - clamp(innerWidth * .36, 340, 540) : innerWidth;
  const size = 184;
  // Free on the desktop Robin is smaller, has its own resting place, and may go right up to the edges.
  const loose = () => !!window.robinFree?.on;
  let freeHome = recall('robin.free.orb', { x: .9, y: .74 });
  let home = recall('robin.board.orb', null), near = null, focused = null;
  const at = { x: innerWidth / 2, y: innerHeight * .4, k: 1, t: Math.random() * 100, drag: false };
  let last = performance.now(), drawn = '', waveNode = null;
  // Card boxes barely change: keep them between frames instead of measuring every card each time.
  let rects = new Map(), rectsAt = -1e9, rectsValid = false;
  function invalidateRects() { rectsValid = false; }
  function cardRects(force = false) {
    const now = performance.now();
    if (force || !rectsValid || now - rectsAt > 500) {
      rects = new Map();
      for (const card of cards()) {
        if (!shown(card)) continue;
        const r = card.getBoundingClientRect();
        if (r.width) rects.set(card.id, { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
      }
      rectsAt = now; rectsValid = true;
    }
    return rects;
  }
  function restPlace(w, h, rs) {
    if (document.body.classList.contains('sky-open')) return { x: w / 2, y: h * .46, free: 0 };
    // With helpers at work Robin stands in the middle, above all of them.
    if (document.body.classList.contains('team-on') && !loose()) return { x: w / 2, y: Math.max(170, h * .22), free: .3 };
    const r = near && rs.get(near);
    if (r) {
      const gap = size * at.k * .5 + 70;
      // Towards the middle of the board, so Robin never covers the buttons at the edge.
      const x = r.left + r.width / 2 < w / 2 ? r.right + gap : r.left - gap;
      return { x: clamp(x, 110, w - 110), y: clamp(r.top + r.height / 2, 170, h - 250), free: .25 };
    }
    if (loose()) return { x: freeHome.x * w, y: freeHome.y * h, free: .35 };
    if (w < 1250) return { x: w / 2, y: Math.max(170, h * .27), free: .3 };
    return home ? { x: home.x * w, y: home.y * h, free: 1 } : { x: w * .5, y: h * .38, free: 1 };
  }
  function place() {
    const now = performance.now(), dt = Math.min(.25, (now - last) / 1000), w = area(), h = innerHeight;
    last = now;
    const rs = cardRects();
    const big = (w < 1000 ? .78 : clamp(h / 900, .9, 1.25)) * clamp(window.robinOrbScale || 1, .55, 1.15) * (loose() ? .62 : 1);
    at.k += (big - at.k) * .12;
    const over = Math.hypot(mouse.x - at.x, mouse.y - at.y) < size * at.k * .6;
    if (!at.drag) {
      const rest = restPlace(w, h, rs);
      if (!still && !over && !ui.sleeping()) at.t += dt;
      const free = still ? 0 : rest.free;
      const tx = rest.x + (Math.sin(at.t * .13) * .6 + Math.sin(at.t * .31 + 2) * .4) * w * .045 * free;
      const ty = rest.y + (Math.sin(at.t * .17 + 1) * .6 + Math.sin(at.t * .37) * .4) * h * .05 * free;
      const ease = over ? 0 : 1 - Math.exp(-dt * 2.1);
      at.x += (tx - at.x) * ease; at.y += (ty - at.y) * ease;
      const edge = loose() ? 60 : 80;
      at.x = clamp(at.x, edge, Math.max(edge, w - edge)); at.y = clamp(at.y, loose() ? edge : 140, h - (loose() ? edge : 200));
    }
    const transform = `translate(${(at.x - size / 2).toFixed(1)}px,${(at.y - size / 2).toFixed(1)}px) scale(${at.k.toFixed(3)})`;
    if (transform !== at.tf) orb.style.transform = at.tf = transform;
    // Eyes: the mouse while it moves, otherwise the card in use.
    let look = mouse;
    if (now - mouse.moved > 4000) {
      const r = focused && rs.get(focused);
      if (r) look = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    const dx = look.x - at.x, dy = look.y - at.y, far = Math.hypot(dx, dy) || 1, reach = Math.min(17, far / 16);
    const sleepy = orb.dataset.mood === 'sleep', up = orb.dataset.mood === 'thinking' ? -5 : 0;
    const ex = sleepy ? 0 : dx / far * reach, ey = sleepy ? 12 : dy / far * reach + up;
    at.ex = (at.ex || 0) + (ex - (at.ex || 0)) * .3; at.ey = (at.ey || 0) + (ey - (at.ey || 0)) * .3;
    const eyesTransform = `translate(${at.ex.toFixed(1)}px,${at.ey.toFixed(1)}px)`;
    if (eyesTransform !== at.eyesTf) eyes.style.transform = at.eyesTf = eyesTransform;
    // The bars under Robin follow the real voice.
    if (now - levelAt > 250) level *= .8;
    const beat = mode === 'speaking' && level < .05 ? .35 + .3 * Math.abs(Math.sin(now / 130) * Math.sin(now / 310)) : level;
    const waveLevel = clamp(beat, 0, 1).toFixed(2);
    if (waveLevel !== at.waveLevel) { (waveNode ||= orb.querySelector('.orb-wave'))?.style.setProperty('--level', waveLevel); at.waveLevel = waveLevel; }
    const heard = now - levelAt < 700 && level > .12;
    if (heard !== (orb.dataset.voice === 'true')) orb.dataset.voice = String(heard);
    connect(rs);
    return window.robinOrbAt = { x: at.x, y: at.y, r: size * at.k * .5 };
  }

  // ---- Lines from Robin to the cards. Drawn again only when something moved.
  function connect(rs = cardRects()) {
    const lines = [];
    if (!document.body.classList.contains('sky-open')) for (const card of cards()) {
      if (!shown(card) || !rs.get(card.id)) continue;
      const r = rs.get(card.id);
      const x = r.left + r.width / 2 < at.x ? r.right : r.left, y = clamp(at.y, r.top + 28, Math.max(r.top + 28, r.bottom - 28));
      const dx = x - at.x, dy = y - at.y, far = Math.hypot(dx, dy) || 1, edge = size * at.k * .41;
      if (far < edge + 12) continue;
      const sx = at.x + dx / far * edge, sy = at.y + dy / far * edge, mid = (sx + x) / 2, on = card.id === focused;
      const n = (v) => v.toFixed(0);
      lines.push(`<path class="conn-path ${on ? 'active-conn' : 'dashed'}" d="M ${n(sx)} ${n(sy)} C ${n(mid)} ${n(sy)}, ${n(mid)} ${n(y)}, ${n(x)} ${n(y)}"/><circle class="conn-dot" cx="${n(x)}" cy="${n(y)}" r="${on ? 4 : 3}"/>`);
    }
    const next = lines.join('');
    if (next !== drawn) paths.innerHTML = drawn = next;
  }

  // ---- Idle is quiet: draw frames while Robin is active, slow down and pause CSS loops when resting.
  let frame = 0, idleTimer = 0, calm = null;
  const activeMood = () => ['listening', 'thinking', 'speaking', 'happy', 'alert'].includes(orb.dataset.mood || '');
  const active = () => at.drag || activeMood() || performance.now() - lastInput < 1200 || !$('orbMenu').hidden;
  function paintCalm() {
    const next = still || document.hidden || ui.sleeping() || !active();
    if (next !== calm) { calm = next; document.body.dataset.calm = next ? 'true' : 'false'; atoms?.quiet(next); }
    return next;
  }
  function stopLoop() {
    if (frame) { cancelAnimationFrame(frame); frame = 0; }
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
  }
  function tick() {
    frame = 0; idleTimer = 0;
    if (document.hidden) { stopLoop(); paintCalm(); return; }
    place();
    if (still) { paintCalm(); return; }
    if (!paintCalm()) frame = requestAnimationFrame(tick);
    else idleTimer = setTimeout(tick, 150);
  }
  function wake() {
    lastInput = performance.now();
    if (document.hidden || still) { paintCalm(); return; }
    const quiet = paintCalm();
    if (quiet) {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
      idleTimer = setTimeout(tick, 40);
    } else if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; frame = requestAnimationFrame(tick); }
    else if (!frame) frame = requestAnimationFrame(tick);
  }

  // ---- Cards: places, dragging, showing and hiding. Dragged places are kept for the next time.
  let places = recall('robin.board.cards', {});
  function usual(card, w, h) {
    const wide = w >= 1250, left = wide ? Math.max(56, w * .05) : 16;
    const put = {
      'card-system': [left, 102], 'card-error': [left, 414], taskList: [wide ? left + 330 : left, wide ? 102 : 114],
      'card-email': [wide ? left + 330 : 16, wide ? h * .42 : 96],
      'card-answer': [wide ? Math.min(w - 600, w * .5 + 240) : Math.max(16, w / 2 - 215), wide ? 102 : h * .55],
      'card-reply': [wide ? Math.min(w - 470, w * .5 + 290) : Math.max(16, w - 320), wide ? h * .58 : h * .5],
      'card-music': [left, wide ? h * .36 : h * .3]
    }[card.id] || [left, 90];
    return { x: put[0], y: put[1] };
  }
  function layout() {
    const w = area(), h = innerHeight;
    for (const card of cards()) {
      const kept = w === innerWidth && places[card.id], p = kept ? { x: kept.x * w, y: kept.y * h } : usual(card, w, h);
      const high = card.offsetHeight || 220, wide = card.offsetWidth || 296;
      const left = clamp(p.x, 8, Math.max(8, w - wide - 8)) + 'px';
      const top = clamp(p.y, document.body.classList.contains('has-sites') ? 98 : 54, Math.max(60, h - Math.min(high, 420) - 120)) + 'px';
      if (card.style.left !== left) card.style.left = left;
      if (card.style.top !== top) card.style.top = top;
    }
    invalidateRects();
    wake();
  }
  function focus(id) {
    focused = id;
    for (const card of cards()) card.classList.toggle('is-focused', card.id === id);
    wake();
  }
  function show(id, come = true) {
    const card = $(id);
    card.classList.remove('is-hidden');
    invalidateRects();
    focus(id);
    if (come) near = id;
    layout();
  }
  function hide(id) {
    $(id).classList.add('is-hidden');
    invalidateRects();
    if (near === id) near = null;
    if (focused === id) focused = null;
    wake();
  }
  function drag(node, handle, done, click) {
    let from = null;
    handle.addEventListener('pointerdown', (e) => {
      if (e.button || e.target.closest('input,textarea,select,.card-close,.btn,.orb-status-pill')) return;
      const box = node === orb ? { left: at.x, top: at.y } : node.getBoundingClientRect();
      from = { x: e.clientX, y: e.clientY, left: box.left, top: box.top, moved: false };
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove', (e) => {
      if (!from) return;
      const dx = e.clientX - from.x, dy = e.clientY - from.y;
      if (!from.moved && Math.hypot(dx, dy) < 6) return;
      from.moved = true;
      // Over the edge: Robin's window follows the mouse to the other screen while it is still held.
      if (node === orb && !from.hop && window.robinFree?.desktop && (e.clientX < 0 || e.clientY < 0 || e.clientX >= innerWidth || e.clientY >= innerHeight)) {
        const held = from; held.hop = true;
        void window.robinFree.carry(e.screenX, e.screenY).catch(() => null).finally(() => { setTimeout(() => { held.hop = false; }, 120); });
      }
      node.classList.add('dragging');
      if (node === orb) { at.drag = true; const e0 = loose() ? 60 : 80; at.x = clamp(from.left + dx, e0, area() - e0); at.y = clamp(from.top + dy, loose() ? e0 : 130, innerHeight - (loose() ? e0 : 180)); }
      else {
        node.style.left = clamp(from.left + dx, 8, area() - node.offsetWidth - 8) + 'px';
        node.style.top = clamp(from.top + dy, 50, innerHeight - 120) + 'px';
        invalidateRects();
      }
      wake();
    });
    const end = (e) => {
      if (!from) return;
      const moved = from.moved;
      from = null;
      node.classList.remove('dragging');
      if (moved) done(e); else if (e.type === 'pointerup') click?.();
      wake();
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }
  for (const card of cards()) {
    drag(card, card.querySelector('.card-header'), () => {
      places[card.id] = { x: parseFloat(card.style.left) / innerWidth, y: parseFloat(card.style.top) / innerHeight };
      if (area() === innerWidth) remember('robin.board.cards', places);
    });
    card.addEventListener('pointerdown', () => { focus(card.id); });
    card.querySelector('.card-close').onclick = () => {
      if (card.id === 'card-error') dismissIssue();
      else if (card.id === 'card-reply') closeReply();
      else if (card.id === 'card-system') remember('robin.board.system', false);
      hide(card.id);
    };
  }
  drag(orb, orb, async (e) => {
    at.drag = false; near = null;
    if (window.robinFree?.desktop) {
      const there = await window.robinFree.carry(e.screenX, e.screenY).catch(() => null);
      if (there) { at.x = there.x; at.y = there.y; }
    }
    if (loose()) {
      freeHome = { x: clamp(at.x / area(), .02, .98), y: clamp(at.y / innerHeight, .04, .96) };
      remember('robin.free.orb', freeHome);
      return wake();
    }
    home = { x: at.x / area(), y: at.y / innerHeight };
    if (area() === innerWidth) remember('robin.board.orb', home);
  }, () => { if (loose() && !ui.sleeping()) window.robinFree.bars(); else menu(); });
  $('orbFace').addEventListener('keydown', (e) => { if (['Enter', ' '].includes(e.key)) { e.preventDefault(); e.stopPropagation(); menu(); } });

  // ---- The orb's own menu: Robin's modules.
  function menu(open = $('orbMenu').hidden) {
    const box = $('orbMenu');
    if (ui.sleeping()) { ui.wake(); return mood(); }
    box.hidden = !open;
    if (!open) return;
    if (!box.childElementCount) for (const item of ui.menu) {
      const b = el('button', item.label);
      b.type = 'button'; b.setAttribute('role', 'menuitem');
      b.append(el('small', String(item.sub || '').toLowerCase()));
      b.onclick = () => { menu(false); item.action(); };
      box.append(b);
    }
    box.style.left = clamp(at.x - 165, 12, area() - 342) + 'px';
    box.style.top = clamp(at.y + size * at.k * .5 + 14, 60, innerHeight - box.offsetHeight - 130) + 'px';
    box.querySelector('button').focus({ preventScroll: true });
  }
  addEventListener('pointerdown', (e) => { if (!$('orbMenu').hidden && !e.target.closest('#orbMenu,#orb')) menu(false); }, true);
  addEventListener('keydown', (e) => { if (e.key === 'Escape') menu(false); }, true);

  // ---- System Check: measured numbers only.
  const seconds = (ms) => ms == null ? '—' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s';
  const meters = {};
  let metrics = null, health = null, reply = recall('robin.board.reply', null);
  function meter(key, name, text, share, high) {
    let row = meters[key];
    if (!row) {
      const box = el('div', '', 'meter-row'), head = el('div', '', 'card-meta'), track = el('div', '', 'meter-track'), fill = el('div', '', 'meter-fill'), value = el('b');
      head.append(el('span', name), value); track.append(fill); box.append(head, track); $('meters').append(box);
      row = meters[key] = { value, fill, box };
    }
    row.box.hidden = text == null;
    row.value.textContent = text ?? '';
    row.fill.style.width = clamp(share || 0, 0, 100) + '%';
    row.fill.dataset.level = share >= high ? 'high' : '';
  }
  function system() {
    meter('reply', 'Robin’s last answer', seconds(reply), reply == null ? 0 : reply / 200, 75);
    if (!metrics) return;
    const heat = (v) => v == null ? '' : ' · ' + Math.round(v) + ' °C';
    meter('mem', 'Memory', metrics.memPct == null ? null : metrics.memPct + '%', metrics.memPct, 90);
    meter('cpu', 'Processor', metrics.cpuPct == null ? null : metrics.cpuPct + '%' + heat(metrics.cpuTemp), metrics.cpuPct, 92);
    meter('gpu', 'Graphics card', metrics.gpu?.util == null ? null : metrics.gpu.util + '%' + heat(metrics.gpu.temp), metrics.gpu?.util, 92);
    meter('disk', 'Disk', metrics.diskPct == null ? null : metrics.diskPct + '%', metrics.diskPct, 90);
    const badge = $('systemBadge'), bad = issues().length;
    badge.className = 'badge ' + (bad ? 'badge-warn' : 'badge-ok');
    badge.textContent = bad ? bad + (bad > 1 ? ' alerts' : ' alert') : '● All systems good';
  }
  async function check(spoken) {
    const button = $('runCheck');
    button.disabled = true;
    try {
      const [m, a] = await Promise.all([fetch('/api/metrics', { cache: 'no-store' }).then((r) => r.json()), fetch('/api/agent', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).catch(() => null)]);
      metrics = m; health = a;
      await tasks();
      if (spoken) {
        focus('card-system');
        const bad = issues();
        toast(bad.length ? bad[0].title : `All good · memory ${m.memPct}% · processor ${m.cpuPct}%`);
      }
    } catch { if (spoken) toast('Robin’s local service did not answer'); }
    finally { button.disabled = false; paint(); }
  }
  addEventListener('robin:sensors', ({ detail }) => { metrics = detail; paint(); });
  $('runCheck').onclick = () => check(true);

  // ---- Alerts: things that are wrong right now, each with the action that fixes it.
  let jobs = [], voice = '', away = recall('robin.board.away', {}), turn = 0;
  const limits = () => [...document.querySelectorAll('#limitBar [data-active][data-state="finished"]')];
  function issues() {
    const list = [], m = metrics, add = (key, title, text, fix, run) => {
      if (!(Date.now() - (away[key] || 0) < 43200000)) list.push({ key, title, text, fix, run });
    };
    if (voice === 'failed') add('voice', 'Voice stopped', 'The listener is not running, so “Hey Robin” is not heard.', 'Restart voice', () => desktop?.audio('on'));
    if (m) {
      const limit = m.thermalLimit || {}, hot = (m.gpu?.temp ?? 0) >= (limit.gpu || 85) ? ['graphics card', m.gpu.temp] : (m.cpuTemp ?? 0) >= Math.max(95, limit.cpu || 0) ? ['processor', m.cpuTemp] : null;
      if (hot) add('heat', 'Too hot', `The ${hot[0]} is at ${Math.round(hot[1])} °C.`, 'Find the cause', () => ask(`The ${hot[0]} is at ${Math.round(hot[1])} °C. Find which programs cause the load and tell me. Ask me before you close anything.`));
      if (m.memPct >= 93) add('memory', 'Memory almost full', `${m.memPct}% of the memory is in use.`, 'Find the cause', () => ask(`Memory is ${m.memPct}% full. Show me the programs that use the most, and ask me before you close anything.`));
      if (m.diskPct >= 90) add('disk', 'Disk almost full', `${m.diskPct}% of the disk is used.`, 'Auto-Fix Issue', () => ask(`My disk is ${m.diskPct}% full. Find what is safe to clean, such as caches, old packages and the trash. Show me a short list with sizes and ask me before you delete anything.`));
    }
    if (limits().length) add('limit', 'Model limit reached', limits()[0].textContent + '. A spare model answers meanwhile.', 'See limits', () => $('limitBar').click());
    const failed = jobs[0]?.status === 'failed' ? jobs[0] : null;
    if (failed) add('job-' + failed.id, 'Last task failed', failed.error ? `${title(failed)} — ${failed.error}` : title(failed), 'Try again', async () => {
      const whole = await fetch('/api/jobs/' + failed.id, { cache: 'no-store' }).then((r) => r.json()).then((d) => d.job).catch(() => null);
      if (!whole?.words) return toast('That request was not saved. Please say it again.');
      ask(whole.words);
    });
    return list;
  }
  function dismissIssue() {
    const list = issues(), one = list[turn % list.length];
    if (!one) return;
    away[one.key] = Date.now();
    away = Object.fromEntries(Object.entries(away).filter(([, t]) => Date.now() - t < 43200000));
    remember('robin.board.away', away);
    setTimeout(paint);
  }
  function paint() {
    const list = issues(), card = $('card-error'), one = list[turn % list.length];
    card.classList.toggle('is-hidden', !one);
    if (one) {
      $('issueBadge').textContent = one.title;
      $('issueText').textContent = one.text;
      $('issueCount').textContent = list.length > 1 ? `${turn % list.length + 1} of ${list.length}` : '';
      $('issueNext').hidden = list.length < 2;
      $('issueFix').textContent = one.fix;
    }
    system();
  }
  $('issueNext').onclick = () => { turn++; paint(); };
  $('issueFix').onclick = () => {
    const list = issues(), one = list[turn % list.length];
    if (!one) return;
    near = 'card-error';
    one.run();
    if (one.key.startsWith('job-')) { away[one.key] = Date.now(); remember('robin.board.away', away); paint(); }
  };

  // ---- The window behind: recent tasks, and what Robin does as it happens.
  const title = (job) => String(job.title || job.words || 'Task').replace(/\s*\[Context:.*/s, '').slice(0, 120);
  async function tasks() {
    try { jobs = (await (await fetch('/api/jobs', { cache: 'no-store' })).json()).jobs || []; } catch { return; }
    const list = $('recentTasks');
    list.replaceChildren(...jobs.slice(0, 8).map((job) => {
      const b = el('button', title(job), job.status === 'running' ? 'active-file' : '');
      b.type = 'button'; b.dir = 'auto'; b.dataset.status = job.status; b.title = title(job);
      b.onclick = async () => {
        // The list carries only the end of long answers, so the whole one is fetched.
        const whole = await fetch('/api/jobs/' + job.id, { cache: 'no-store' }).then((r) => r.json()).then((d) => d.job).catch(() => job);
        $('heard').hidden = false; $('heard').querySelector('span').textContent = title(job);
        window.robinSetTranscript(whole?.answer || 'No answer was saved for this task.');
        show('card-answer');
      };
      return b;
    }));
  }
  addEventListener('robin:log', ({ detail }) => {
    const lines = $('logLines'), row = el('div');
    row.append(el('span', new Date().toLocaleTimeString('en-GB') + '  ', 'cc'), el('span', String(detail?.text || ''), /fail|error/i.test(detail?.text) ? 'cf' : /done|ready|connected/i.test(detail?.text) ? 'cs' : ''));
    lines.append(row);
    while (lines.childElementCount > 120) lines.firstChild.remove();
    lines.scrollTop = lines.scrollHeight;
  });

  // ---- Conversation card: comes with words, stays until closed.
  new MutationObserver(() => {
    const card = $('card-answer');
    if (!$('transcript').textContent.trim() && $('heard').hidden) { if (shown(card)) hide('card-answer'); return; }
    if (card.classList.contains('is-hidden')) { card.classList.remove('is-hidden'); focus('card-answer'); layout(); }
  }).observe($('card-answer').querySelector('.card-body'), { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(() => { const list = $('taskList'); if (!list.hidden && !list.classList.contains('is-hidden')) layout(); }).observe($('taskList'), { attributes: true, attributeFilter: ['hidden'] });

  // ---- Email card: the draft itself lives in the window layer (preload), which puts its form in here.
  const tones = ['more formal', 'warmer and friendlier', 'shorter and more direct'];
  let tone = -1;
  new MutationObserver(() => {
    const form = $('emailDraft').querySelector('form');
    if (!form) { if (!$('card-email').dataset.asked) hide('card-email'); return; }
    if (form.dataset.waiting && !form.querySelector('.tone')) {
      const b = el('button', 'Switch Tone', 'tone');
      b.type = 'button';
      b.onclick = () => { tone = (tone + 1) % tones.length; near = 'card-email'; ask(`Rewrite the email draft that is open now to be ${tones[tone]}. Keep the same language, facts, recipient and subject. Only update the draft on screen. I will check it myself.`); };
      form.querySelector('.decision-buttons')?.prepend(b);
    }
    show('card-email');
  }).observe($('emailDraft'), { childList: true });
  function email() { $('card-email').dataset.asked = '1'; show('card-email'); }
  $('checkMail').onclick = () => ask('Check my unread emails and tell me which ones need an answer.');
  $('writeMail').onclick = () => { input.value = 'Write an email to '; input.focus(); };
  $('card-email').querySelector('.card-close').addEventListener('click', () => { delete $('card-email').dataset.asked; });

  // ---- Reply card: the new WhatsApp messages.
  let waiting = [], suggesting = false;
  const texts = {};
  function messages(list) {
    for (const item of list || []) { waiting = waiting.filter((w) => w.name !== item.name); waiting.unshift(item); }
    waiting = waiting.slice(0, 12);
    paintReply(list?.[0]?.name);
    // A message arrives quietly in its own card: it never takes focus or moves the active card.
    $('card-reply').classList.remove('is-hidden');
    invalidateRects();
    wake();
  }
  // Answered, or WhatsApp was closed: nothing is left to reply to.
  function messagesDone(name) {
    waiting = name ? waiting.filter((w) => w.name !== name) : [];
    if (name) delete texts[name];
    paintReply();
    if (!waiting.length) hide('card-reply');
  }
  function paintReply(name = $('replyTo').value) {
    const has = waiting.length > 0;
    $('replyOpen').hidden = !has; $('replyIdle').hidden = has;
    $('replySend').disabled = $('replySuggest').disabled = !has;
    $('replyTo').replaceChildren(...waiting.map((w) => { const o = el('option', w.name); o.value = w.name; return o; }));
    if (waiting.some((w) => w.name === name)) $('replyTo').value = name;
    const one = waiting.find((w) => w.name === $('replyTo').value);
    if (!one) return;
    $('replyPreview').textContent = one.last || (one.count > 1 ? one.count + ' new messages' : 'New message');
    $('replyText').value = texts[one.name] || '';
  }
  $('replyTo').onchange = () => paintReply();
  $('replyText').oninput = () => { texts[$('replyTo').value] = $('replyText').value; };
  $('replyText').addEventListener('keydown', (e) => e.stopPropagation());
  function closeReply() { waiting = []; paintReply(); hide('card-reply'); }
  $('replyDismiss').onclick = () => closeReply();
  $('replySuggest').onclick = () => {
    const name = $('replyTo').value;
    suggesting = name; near = 'card-reply';
    $('replySuggest').disabled = true;
    ask(`Read the last messages in my WhatsApp chat with "${name}" and think of one short, natural answer in the language of that chat. Your whole answer must be only that text, with no quotes and no comment. It is a draft for my screen, so do not write in the chat.`);
  };
  $('replySend').onclick = async () => {
    const name = $('replyTo').value, text = $('replyText').value.trim();
    if (!text) return $('replyText').focus();
    if (!desktop?.whatsappReply) return toast('Open the Robin app to send');
    const button = $('replySend');
    button.disabled = true; button.textContent = 'Sending…';
    let result;
    try { result = await desktop.whatsappReply(name, text); } catch { result = { error: 'It was not sent.' }; }
    button.textContent = 'Send Reply'; button.disabled = false;
    if (!result?.sent) return toast(result?.alreadySent ? 'This text is already in the chat' : result?.error || 'It was not sent');
    delete texts[name];
    waiting = waiting.filter((w) => w.name !== name);
    toast('Sent to ' + name);
    window.robinEffects?.cue('done');
    paintReply();
    if (!waiting.length) hide('card-reply');
  };
  paintReply();

  // ---- Top bar, moods, chips and the command bar.
  $('resetBoard').onclick = () => {
    places = {}; home = null; near = focused = null; away = {};
    for (const key of ['cards', 'orb', 'away', 'system']) localStorage.removeItem('robin.board.' + key);
    $('card-system').classList.remove('is-hidden'); $('taskList').classList.remove('is-hidden');
    paint(); layout(); toast('Board reset');
  };
  const sound = $('soundToggle');
  function paintSound() {
    const on = localStorage.getItem('robin.speech') !== 'off';
    sound.textContent = on ? 'Sound: On' : 'Sound: Off';
    sound.setAttribute('aria-pressed', String(on)); sound.classList.toggle('active', !on);
    sound.title = on ? 'Robin speaks answers aloud. Click for text only.' : 'Robin answers in text only. Click to hear Robin.';
  }
  sound.onclick = () => { const on = bridge()?.sound?.(); paintSound(); toast(on ? 'Robin will speak' : 'Robin will answer in text only'); };
  paintSound();
  const moods = {
    idle() { ui.wake(); desktop?.quietNow?.(); bridge()?.quiet?.(); },
    listening() { ui.wake(); talk(); },
    thinking() {
      ui.wake();
      const list = $('taskList');
      if (!list.hidden) { list.classList.remove('is-hidden'); near = 'taskList'; focus('taskList'); layout(); }
      else toast('Nothing is being worked on now');
    },
    async happy() {
      ui.wake(); await tasks();
      const done = jobs.filter((j) => j.status === 'done').slice(0, 6);
      if (!done.length) return toast('No finished tasks yet');
      $('heard').hidden = true;
      window.robinSetTranscript('Finished lately:\n' + done.map((j) => '✓ ' + title(j)).join('\n'));
      show('card-answer');
    },
    sleep() { if (!ui.sleeping()) ui.toggleSleep(); }
  };
  document.querySelectorAll('.mood-btn').forEach((b) => { b.onclick = () => { moods[b.dataset.mood](); mood(); }; });

  const chips = [
    ['Check my mail', () => ask('Check my unread emails and tell me which ones need an answer.')],
    ['Reply on WhatsApp', () => { if (waiting.length) return show('card-reply'); ask('Check my unread WhatsApp chats and tell me who wrote and what they want.'); }],
    ['My day', () => ask('What is on my calendar and my task list today?')],
    ['System check', () => { $('card-system').classList.remove('is-hidden'); remember('robin.board.system', true); near = 'card-system'; void check(true); }],
    ...(desktop?.music ? [['My music', () => $('musicButton').click()]] : []),
    ['Canvas', () => $('boardLaunch')?.click()],
    ['New chat', () => $('newChatButton').click()]
  ];
  $('quickChips').append(...chips.map(([name, run]) => { const b = el('button', name, 'chip'); b.type = 'button'; b.onclick = run; return b; }));

  $('commandBar').onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return input.focus();
    input.value = '';
    ask(text);
  };
  // In Arabic the line starts on the right by itself (dir=auto). Escape leaves the box.
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') input.blur(); if (e.key !== 'Escape' && !e.ctrlKey) e.stopPropagation(); });
  function talk() {
    const mic = $('micToggle');
    if (mic.getAttribute('aria-pressed') === 'false' && !mic.hidden) return mic.click();
    bridge()?.listen();
  }
  $('micButton').onclick = talk;
  new MutationObserver(() => $('micButton').classList.toggle('is-off', $('micToggle').getAttribute('aria-pressed') === 'false')).observe($('micToggle'), { attributes: true, attributeFilter: ['aria-pressed'] });
  addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.ctrlKey || e.repeat || e.target.closest?.('input,textarea,select,button,a,[contenteditable]') || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    talk();
  });

  const clock = () => { $('clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  clock(); setInterval(clock, 10000);
  addEventListener('resize', () => { layout(); wake(); });
  new MutationObserver(() => { layout(); wake(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stopLoop(); paintCalm(); atoms?.stop(); }
    else { invalidateRects(); wake(); if (document.body.classList.contains('orb-look-atoms')) atoms?.start(); }
  });
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', (event) => {
    still = event.matches; stopLoop(); invalidateRects();
    if (still) { place(); paintCalm(); } else wake();
  });
  // A closed window draws nothing: the atom cloud stops with it, so the graphics card rests.
  desktop?.present?.((on) => { if (on) { invalidateRects(); wake(); if (document.body.classList.contains('orb-look-atoms')) atoms?.start(); } else { stopLoop(); paintCalm(); atoms?.stop(); } });
  if (!recall('robin.board.system', true)) $('card-system').classList.add('is-hidden');

  window.robinCompanion = {
    place, show, menu, messages, messagesDone, layout, email, wake,
    mode(next) { mode = next; mood(); wake(); if (next === 'idle' && near && near !== 'card-email') setTimeout(() => { if (mode === 'idle') { near = null; wake(); } }, 6000); },
    level(value) { level = value; levelAt = performance.now(); atoms?.level(value); },
    look: () => (document.body.classList.contains('orb-look-atoms') ? 'atoms' : 'classic'),
    setLook,
    // Robin walks to a point of the screen, and stays there.
    walk({ x, y }) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || !loose()) return;
      freeHome = { x: clamp(x / area(), .02, .98), y: clamp(y / innerHeight, .04, .96) };
      near = null; at.t = 0; wake();
    },
    voice(state) { voice = state; paint(); },
    focusInput(text = '') { if (text) input.value = text; input.focus(); },
    // Called once per finished task, with the time to the first words and the answer.
    answered(text, ms) {
      if (ms != null) { reply = ms; remember('robin.board.reply', ms); }
      if (suggesting) {
        texts[suggesting] = String(text || '').trim().replace(/^["“«]+|["”»]+$/g, '');
        if (waiting.some((w) => w.name === suggesting)) { paintReply(suggesting); show('card-reply'); }
        suggesting = false;
      }
      $('replySuggest').disabled = !waiting.length;
      void tasks().then(paint);
    }
  };
  look(); mood(); layout(); wake(); void check(false);
  setInterval(() => { if (!document.hidden) void tasks().then(paint); }, 60000);
})();
