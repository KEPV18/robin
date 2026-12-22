// Robin free on the desktop (free.cjs is its window). This page tells the window which parts are Robin's: the orb, the
// cards and the open panels. Everything else is not there, neither to see nor to click.
(() => {
  const desktop = window.robinDesktop, body = document.body, $ = (id) => document.getElementById(id);
  if (!desktop?.free) return;
  const BACK = new Set(['orbCanvas', 'activityLog', 'musicWaves', 'teamLines', 'orb', 'team', 'desktop', 'statusWhisper']);
  const SOLID = ['split-view', 'mail-view', 'has-sites', 'sky-open'];
  let on = false, solid = false, sent = '', holding = false, timer = 0, answerAt = 0;

  const seen = (node) => {
    if (node.hidden || BACK.has(node.id) || /^(?:script|style|svg|link)$/i.test(node.localName) || node.type === 'file') return null;
    const r = node.getBoundingClientRect();
    if (r.width < 3 || r.height < 3) return null;
    const css = getComputedStyle(node);
    return css.visibility === 'hidden' || css.display === 'none' || Number(css.opacity) < .02 ? null : r;
  };
  function rects() {
    // A question over everything (sign-in, approval) needs the whole screen.
    if (document.querySelector('dialog[open]')) return 'all';
    const list = [], pad = 14;
    const nodes = [...body.children, ...$('desktop').children, ...$('team').children, ...document.querySelectorAll('.bottom-cluster > *, .topbar #moreMenu')];
    for (const node of nodes) {
      if (node.classList.contains('bottom-cluster')) continue;
      const r = seen(node);
      if (r) list.push([r.left - pad, r.top - pad, r.width + pad * 2, r.height + pad * 2]);
    }
    // Robin is round: strips follow the circle, so the corners beside it still belong to the program underneath.
    const o = window.robinOrbAt;
    if (o) {
      const R = o.r * 1.5, step = R / 5;
      for (let i = -5; i < 5; i++) {
        const y = (i + .5) * step, half = Math.sqrt(Math.max(0, R * R - y * y)) + step;
        list.push([o.x - half, o.y + i * step, half * 2, step + 1]);
      }
    }
    // Whole steps of 6 px: the slow drift of Robin does not move the window's shape on every frame.
    return list.map((r) => [Math.floor(r[0] / 6) * 6, Math.floor(r[1] / 6) * 6, Math.ceil(r[2] / 6) * 6 + 6, Math.ceil(r[3] / 6) * 6 + 6]);
  }
  function shape() {
    timer = 0;
    if (!on || document.hidden) return;
    const want = SOLID.some((name) => body.classList.contains(name));
    if (want !== solid) { solid = want; body.classList.toggle('free-solid', solid); sent = ''; void desktop.free('solid', solid); }
    const next = solid || holding ? 'all' : rects(), key = JSON.stringify(next);
    if (key !== sent) { sent = key; void desktop.free('shape', next).catch(() => { sent = ''; }); }
  }
  // One panel beside Robin instead of bars at every edge: the buttons, the suggestions and the line to write in.
  let anchor = null;
  function dock(force) {
    const o = window.robinOrbAt;
    if (!on || solid || !o) return;
    if (!force && anchor && Math.hypot(o.x - anchor.x, o.y - anchor.y) < 70 && anchor.w === innerWidth && anchor.h === innerHeight) return;
    anchor = { x: o.x, y: o.y, w: innerWidth, h: innerHeight };
    const wide = 440, gap = 8, away = o.r * 1.35 + 10, put = (name, value) => body.style.setProperty(name, Math.round(value) + 'px');
    const bar = document.querySelector('.topbar').offsetHeight || 84, low = document.querySelector('.bottom-cluster').offsetHeight || 96, high = bar + gap + low;
    const x = Math.max(12, Math.min(innerWidth - wide - 12, o.x > innerWidth / 2 ? o.x - away - wide : o.x + away));
    const y = Math.max(12, Math.min(innerHeight - high - 12, o.y - high / 2));
    put('--dock-x', x); put('--dock-y', y); put('--dock-low', y + bar + gap); put('--dock-menu', Math.max(12, Math.min(y + 46, innerHeight - 480)));
  }
  const soon = () => { if (!timer) timer = setTimeout(shape, 30); };

  // Taking hold of something: the whole window listens until it is let go, so nothing is cut on the way.
  addEventListener('pointerdown', () => { if (on) { holding = true; soon(); } }, true);
  for (const name of ['pointerup', 'pointercancel']) addEventListener(name, () => { holding = false; soon(); }, true);

  // A click on Robin opens the bars; working in another program puts them away.
  function bars(open = !body.classList.contains('free-open')) { body.classList.toggle('free-open', open); if (open) dock(true); window.robinCompanion?.layout(); soon(); }
  addEventListener('blur', () => { if (on && !$('commandInput').value.trim()) { bars(false); window.robinCompanion?.menu(false); } holding = false; });
  addEventListener('keydown', (e) => { if (on && e.key === 'Escape') bars(false); }, true);

  // The answer goes away by itself half a minute after its last word, unless the mouse is on it.
  new MutationObserver(() => { answerAt = performance.now(); }).observe($('transcript'), { childList: true, characterData: true, subtree: true });
  setInterval(() => {
    if (!on || solid || document.hidden) return;
    dock(); soon();
    const card = $('card-answer');
    if (card.matches(':hover') || body.dataset.mode !== 'idle' || body.classList.contains('free-open')) answerAt = Math.max(answerAt, performance.now() - 10000);
    else if (!card.classList.contains('is-hidden') && performance.now() - answerAt > 30000) card.querySelector('.card-close').click();
  }, 120);

  // The terminal's lines, for its own window.
  let linesTimer = 0;
  const lines = () => { linesTimer = 0; void desktop.free('lines', $('logLines').innerHTML); };
  new MutationObserver(() => { linesTimer ||= setTimeout(lines, 200); }).observe($('logLines'), { childList: true, characterData: true, subtree: true });

  function paint(state) {
    on = !!state?.on;
    body.classList.toggle('free', on);
    sent = '';
    const view = $('clearBackdrop');
    view.textContent = on ? 'Board view' : 'Free Robin';
    view.title = on ? 'The full board with its background' : 'Robin alone on the desktop, on any screen';
    $('terminalButton').hidden = $('systemButton').hidden = !on;
    if (on) $('card-system').classList.toggle('is-hidden', localStorage.getItem('robin.free.system') === 'off');
    window.robinCompanion?.layout();
    if (on) { lines(); dock(true); }
    shape();
  }
  $('clearBackdrop').onclick = async () => { bars(false); paint(await desktop.free('mode', on ? 'board' : 'free')); };
  $('terminalButton').onclick = () => void desktop.free('terminal');
  // Temperatures and usage stay on the screen until the owner closes them; the button brings them back.
  const system = (show) => { localStorage.setItem('robin.free.system', show ? 'on' : 'off'); $('card-system').classList.toggle('is-hidden', !show); window.robinCompanion?.layout(); soon(); };
  $('systemButton').onclick = () => system($('card-system').classList.contains('is-hidden'));
  $('card-system').querySelector('.card-close').addEventListener('click', () => { if (on) system(false); });
  addEventListener('resize', soon);

  window.robinFree = {
    get on() { return on && !solid; },
    // On the desktop, also while a page fills the window: Robin can still be taken to another screen.
    get desktop() { return on; },
    bars,
    // Let go over another screen: Robin goes there. Gives back its place on that screen.
    async leaveBoard() { if (!on) paint(await desktop.free('mode', 'free')); },
    carry: (x, y) => desktop.free('carry', { x, y }),
    async say(text) { return on ? desktop.free('say', text) : null; },
  };
  void desktop.free('state').then(paint);
})();
