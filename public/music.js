// The music card, the waves behind Robin and the dance. The waves are the real sound of the song that is playing.
(() => {
  const $ = (id) => document.getElementById(id), desktop = window.robinDesktop;
  const card = $('card-music'), open = $('musicButton');
  if (!desktop?.music || !card) return;
  open.hidden = false;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let state = { songs: [], index: -1, volume: 60 }, drawn = '', busy = false, dragging = null;
  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; return n; };
  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const order = async (method, target) => {
    if (busy && !['volume', 'pause', 'stop'].includes(method)) return;
    if (!['volume', 'pause', 'stop', 'enable'].includes(method)) { busy = true; paint(); }
    let result;
    try { result = await desktop.music(method, target); } catch { result = { error: 'The music did not start.' }; }
    busy = false;
    if (result?.error && !state.error) state = { ...state, error: result.error };
    paint();
    return result;
  };
  function paint() {
    const song = state.songs?.[state.index];
    $('musicTitle').textContent = song?.title || (busy ? 'Opening YouTube Music…' : 'Nothing is playing');
    $('musicArtist').textContent = song ? song.artist + (busy ? ' · loading…' : '') : state.songs?.length ? `${state.songs.length} songs ready` : 'Songs you liked on YouTube Music';
    $('musicPlay').textContent = state.playing ? '❚❚' : '▶';
    $('musicPlay').setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
    const shown = dragging ?? state.time;
    $('musicTime').textContent = song && state.duration ? `${clock(shown)} / ${clock(state.duration)}` : '';
    $('musicLine').style.width = (state.duration ? Math.min(100, shown / state.duration * 100) : 0) + '%';
    $('musicLine').parentElement.classList.toggle('held', dragging != null);
    if (document.activeElement !== $('musicVolume')) $('musicVolume').value = state.volume;
    for (const id of ['musicPrevious', 'musicNext']) $(id).disabled = !song;
    $('musicError').hidden = !state.error; $('musicError').textContent = state.error || '';
    $('musicEnable').hidden = !state.fix;
    open.classList.toggle('active', !!state.playing);
    stagePaint();
    const key = state.source + '|' + state.songs?.map((s) => s.id).join();
    if (key !== drawn) {
      drawn = key;
      $('musicList').replaceChildren(...(state.songs || []).slice(0, 200).map((s, i) => {
        const b = el('button'); b.type = 'button'; b.dir = 'auto';
        b.append(el('span', s.title), el('small', s.artist));
        b.onclick = () => order('pick', i);
        return b;
      }));
    }
    [...$('musicList').children].forEach((b, i) => {
      const on = i === state.index;
      if (on && !b.classList.contains('active')) b.scrollIntoView({ block: 'nearest' });
      b.classList.toggle('active', on);
    });
  }
  // Lyrics when the song has them, otherwise its cover. The owner's own choice stays until the next song lacks it.
  const stage = $('musicStage'), words = $('musicWords');
  let wish = localStorage.getItem('robin.music.view') || 'words', sung = '', line = -1, heardTime = 0, heardWhen = 0, scrolled = 0;
  document.querySelectorAll('.music-tabs button').forEach((b) => { b.onclick = () => { wish = b.dataset.show; localStorage.setItem('robin.music.view', wish); line = -1; stagePaint(); }; });
  words.addEventListener('wheel', () => { scrolled = performance.now(); }, { passive: true });
  function stagePaint() {
    const song = state.songs?.[state.index], has = !!state.words?.length;
    const view = wish === 'list' || !song ? 'list' : wish === 'words' && has ? 'words' : 'cover';
    stage.dataset.view = view;
    document.querySelectorAll('.music-tabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.show === view);
      if (b.dataset.show === 'words') { b.disabled = !!song && !has; b.textContent = song && !has ? (state.reading ? 'Lyrics…' : 'No lyrics') : 'Lyrics'; }
    });
    const img = $('musicCover');
    if (state.cover && img.getAttribute('src') !== state.cover) { img.src = state.cover; img.onload = () => { img.hidden = false; }; img.onerror = () => { img.hidden = true; }; }
    if (!state.cover) { img.hidden = true; img.removeAttribute('src'); }
    $('musicEmpty').hidden = view === 'words' || view === 'list' && !!state.songs?.length || view === 'cover' && !img.hidden;
    const key = song && has ? [song.id, state.words.length, state.words[0].at].join() : '';
    if (key !== sung) {
      sung = key; line = -1;
      words.replaceChildren(...(has ? state.words : []).map((l) => { const p = el('p', l.text || ' '); p.dir = 'auto'; return p; }));
      words.scrollTop = 0;
    }
    words.classList.toggle('timed', !!state.words?.some((l) => l.at != null));
  }
  setInterval(() => {
    if (stage.dataset.view !== 'words' || card.classList.contains('is-hidden') || !state.words?.length || !state.duration && state.words[0].at == null) return;
    if (!state.words.some((l) => l.at != null)) {
      // No times for this song: the words roll by with the song, and no single line is claimed to be the sung one.
      if (performance.now() - scrolled < 4000) return;
      const at = (heardTime + (state.playing ? (performance.now() - heardWhen) / 1000 : 0)) / state.duration;
      const first = words.firstElementChild, last = words.lastElementChild, part = Math.max(0, Math.min(1, (at - .06) / .88));
      const want = first.offsetTop + (last.offsetTop - first.offsetTop) * part - words.clientHeight / 2 + 12;
      if (Math.abs(words.scrollTop - want) > 1) words.scrollTo({ top: want, behavior: still ? 'auto' : 'smooth' });
      return;
    }
    const now = heardTime + (state.playing ? (performance.now() - heardWhen) / 1000 : 0) + .25;
    let i = -1;
    while (i + 1 < state.words.length && state.words[i + 1].at <= now) i++;
    if (i === line) return;
    line = i;
    [...words.children].forEach((p, n) => { p.classList.toggle('now', n === i); p.classList.toggle('past', n < i); });
    const p = words.children[i];
    if (p && performance.now() - scrolled > 4000) words.scrollTo({ top: p.offsetTop - words.clientHeight / 2 + p.offsetHeight / 2, behavior: still ? 'auto' : 'smooth' });
  }, 200);
  function show() {
    window.robinCompanion?.show('card-music');
    if (!state.songs?.length && !state.error) void order('songs');
  }
  open.onclick = () => card.classList.contains('is-hidden') ? show() : card.classList.add('is-hidden');
  $('musicPlay').onclick = () => order(state.index >= 0 || state.songs?.length ? 'toggle' : 'liked');
  $('musicNext').onclick = () => order('next');
  $('musicPrevious').onclick = () => order('previous');
  $('musicLiked').onclick = () => order('liked');
  $('musicSurprise').onclick = () => order('surprise');
  $('musicStop').onclick = () => order('stop');
  $('musicEnable').onclick = () => order('enable');
  $('musicVolume').oninput = (e) => order('volume', e.target.value);
  // Drag along the line, or click on it, to move inside the song.
  const track = $('musicLine').parentElement;
  const spot = (e) => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * state.duration; };
  track.onpointerdown = (e) => { if (!state.duration || !state.songs?.[state.index]) return; track.setPointerCapture(e.pointerId); dragging = spot(e); paint(); };
  track.onpointermove = (e) => { if (dragging == null) return; dragging = spot(e); paint(); };
  track.onpointerup = async (e) => {
    if (dragging == null) return;
    const to = spot(e); dragging = null;
    state = { ...state, time: to }; heardTime = to; heardWhen = performance.now(); paint();
    await desktop.music('seek', to).catch(() => {});
  };
  track.onpointercancel = () => { dragging = null; paint(); };
  // The phone sends where on the line it was let go, as a part of the whole song.
  window.robinMusicSeek = (part) => {
    if (!state.duration || !(part >= 0 && part <= 1)) return false;
    const to = part * state.duration; state = { ...state, time: to }; heardTime = to; heardWhen = performance.now(); paint();
    void desktop.music('seek', to).catch(() => {}); return true;
  };
  $('musicSearch').onsubmit = (e) => { e.preventDefault(); const q = $('musicQuery').value.trim(); if (q) void order('play', q); };
  $('musicQuery').addEventListener('keydown', (e) => e.stopPropagation());
  desktop.musicState((next) => {
    const began = next.playing && !state.playing;
    if (next.time !== state.time || next.playing !== state.playing || next.index !== state.index) { heardTime = next.time || 0; heardWhen = performance.now(); }
    state = next; paint();
    if (began && card.classList.contains('is-hidden')) window.robinCompanion?.show('card-music', false);
    if (next.playing) dance();
  });
  desktop.music('state').then((s) => { if (s?.songs) { state = s; paint(); if (s.playing) dance(); } }).catch(() => {});

  // ---- Waves and dance.
  const canvas = $('musicWaves'), g = canvas.getContext('2d'), body = document.querySelector('#orb .orb-float');
  const bands = new Float32Array(24), goal = new Float32Array(24);
  let heardAt = 0, loudest = .25, bass = 0, beat = 0, sway = 0, running = false, life = 0, last = 0, rings = [];
  desktop.musicLevels((levels) => {
    heardAt = performance.now();
    // Quiet and loud songs fill the same height.
    loudest = Math.max(.12, loudest * .995, ...levels);
    for (let i = 0; i < 24; i++) goal[i] = Math.min(1, (levels[i] || 0) / loudest);
    const low = (goal[0] + goal[1] + goal[2]) / 3;
    if (low > bass * 1.12 + .03 && heardAt - beat > 240) { beat = heardAt; sway = sway > 0 ? -1 : 1; if (!still) rings.push(heardAt); }
    bass += (low - bass) * .12;
  });
  function dance() { if (!running) { running = true; last = performance.now(); requestAnimationFrame(frame); } }
  function frame(now) {
    const dt = Math.min(.05, (now - last) / 1000); last = now;
    const live = state.playing && now - heardAt < 600;
    life += ((live ? 1 : 0) - life) * Math.min(1, dt * 3);
    for (let i = 0; i < 24; i++) { const to = live ? goal[i] : 0; bands[i] += (to - bands[i]) * Math.min(1, dt * (to > bands[i] ? 22 : 7)); }
    const w = innerWidth, h = innerHeight, scale = Math.min(devicePixelRatio || 1, 1.5);
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) { canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale); }
    g.setTransform(scale, 0, 0, scale, 0, 0); g.clearRect(0, 0, w, h);
    const at = window.robinOrbAt;
    if (at && life > .01) {
      const reach = Math.min(w * .46, 760), t = now / 1000;
      const fade = g.createLinearGradient(at.x - reach, 0, at.x + reach, 0);
      fade.addColorStop(0, 'rgba(226,228,234,0)'); fade.addColorStop(.3, 'rgba(226,228,234,1)'); fade.addColorStop(.7, 'rgba(226,228,234,1)'); fade.addColorStop(1, 'rgba(226,228,234,0)');
      g.strokeStyle = fade; g.lineJoin = 'round';
      // Low notes swell beside Robin, high notes ripple at the ends.
      for (let line = 0; line < 5; line++) {
        g.globalAlpha = life * [.5, .34, .24, .16, .1][line]; g.lineWidth = line ? 1.2 : 2;
        g.beginPath();
        for (let x = -reach; x <= reach; x += 7) {
          const far = Math.abs(x) / reach, p = far * 22, i = Math.floor(p), f = p - i;
          const power = bands[i] * (1 - f) + bands[i + 1] * f, hill = Math.pow(1 - far * far, 1.5);
          const y = at.y + Math.sin(x * (.013 + line * .0035) + t * (still ? 0 : 2.6 + line * .7) * (line % 2 ? -1 : 1) + line) * power * hill * (at.r * 1.25 - line * 8) ;
          x === -reach ? g.moveTo(at.x + x, y) : g.lineTo(at.x + x, y);
        }
        g.stroke();
      }
      // Bars of the same sound all around Robin, and a ring that leaves on each beat.
      g.strokeStyle = '#e2e4ea'; g.lineWidth = 2.5; g.lineCap = 'round'; g.globalAlpha = life * .5;
      g.beginPath();
      for (let i = 0; i < 96; i++) {
        const half = i < 48 ? i : 95 - i, power = bands[Math.floor(half / 2)], a = Math.PI / 2 + i / 96 * Math.PI * 2, from = at.r * 1.12, to = from + 2 + power * at.r * .42;
        g.moveTo(at.x + Math.cos(a) * from, at.y + Math.sin(a) * from); g.lineTo(at.x + Math.cos(a) * to, at.y + Math.sin(a) * to);
      }
      g.stroke();
      rings = rings.filter((r) => now - r < 1100);
      for (const r of rings) { const age = (now - r) / 1100; g.globalAlpha = life * .28 * (1 - age); g.lineWidth = 1.5; g.beginPath(); g.arc(at.x, at.y, at.r * (1.15 + age * 1.5), 0, 7); g.stroke(); }
      g.globalAlpha = 1;
    }
    if (!still) {
      const hit = Math.exp(-(now - beat) / 170) * life, lean = Math.sin(Math.min(1, (now - beat) / 260) * Math.PI / 2) * sway * life;
      frame.lean = (frame.lean || 0) + (lean - (frame.lean || 0)) * Math.min(1, dt * 9);
      body.classList.toggle('dancing', life > .02);
      body.style.transform = life > .02 ? `translate(${(frame.lean * 13).toFixed(1)}px,${(-hit * 17).toFixed(1)}px) rotate(${(frame.lean * 8).toFixed(2)}deg) scale(${(1 + hit * .045).toFixed(3)},${(1 - hit * .035).toFixed(3)})` : '';
    }
    if (state.playing || life > .01) requestAnimationFrame(frame);
    else { running = false; rings = []; g.clearRect(0, 0, w, h); body.classList.remove('dancing'); body.style.transform = ''; }
  }
  paint();
})();
