// The subjects Robin works on at the same time: each has a small orb and a window, and the orb comes back to him with the result.
(() => {
  const $ = (id) => document.getElementById(id);
  const team = $('team'), lines = $('teamLines'), desk = $('desktop');
  if (!team) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const LABEL = { queued: 'Waiting for a turn', running: 'Working', waiting: 'Needs your approval', done: 'Done', stopped: 'Stopped', error: 'Not finished' };
  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; return n; };
  const views = new Map();   // key -> {task, window, orb, x, y, trip}
  let running = false, last = 0;
  const same = (node, text) => { if (node.textContent !== text) node.textContent = text; };

  function build(task, id) {
    const win = el('article', '', 'helper'), head = el('header'), close = el('button', '×');
    const view = { win, name: el('b', task.agent), job: el('span'), state: el('em'), steps: el('ol'), screen: el('pre'), report: el('p', '', 'report'), orb: el('div', '', 'mini-orb'), seen: '', close };
    view.job.dir = view.report.dir = 'auto'; view.screen.tabIndex = 0;
    close.type = 'button';
    // The window can go on to a next job, so the button is about the one that is in it now.
    close.onclick = () => { const now = views.get(id)?.task; if (now) window.robinBridge?.[now.live ? 'stopHelper' : 'dismiss'](now.key); };
    head.append(view.name, view.job, view.state, close);
    win.append(head, view.steps, view.screen, view.report);
    view.orb.append(el('i'), el('i'));
    const from = window.robinOrbAt || { x: innerWidth / 2, y: 260 };
    view.x = from.x; view.y = from.y; view.born = performance.now() + views.size * 90;
    team.append(win); desk.append(view.orb);
    views.set(id, view);
    return view;
  }
  // Output of the terminal: the command, then what it printed. Text only.
  function blocks(rows) {
    // One terminal that stays readable: a repeated command is one line, and only the latest output is open.
    const list = [];
    for (const row of rows) {
      const last = list.at(-1);
      if (last && last.done && last.command === row.command) list[list.length - 1] = { ...row, times: last.times + 1 };
      else list.push({ ...row, times: 1 });
    }
    const out = [], hidden = Math.max(0, list.length - 14), open = new Set(list.filter((r) => r.output).slice(-2));
    if (hidden) out.push(el('div', hidden + ' earlier commands', 'fold'));
    for (const row of list.slice(hidden)) {
      out.push(el('div', (row.command || 'command') + (row.times > 1 ? '  ×' + row.times : ''), 'cmd' + (row.failed ? ' failed' : '') + (row.done ? '' : ' busy')));
      if (row.output && (open.has(row) || row.failed)) out.push(el('div', row.output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r(?!\n)/g, '\n').trimEnd()));
    }
    return out;
  }
  function paint(tasks) {
    for (const task of tasks) {
      const id = task.view || task.key, view = views.get(id) || build(task, id);
      const was = view.task && view.shown;
      view.task = task; view.leaving = false;
      view.win.dataset.state = view.orb.dataset.state = task.state === 'stopped' ? 'stopped' : task.state;
      same(view.name, task.agent);
      // The first request often is the title; saying it twice helps nobody.
      const words = task.name === task.agent ? '' : task.name;
      same(view.job, words); view.job.title = words;
      same(view.state, LABEL[task.state] || task.state);
      view.close.title = task.live ? 'Stop this job' : 'Close';
      view.close.setAttribute('aria-label', view.close.title + ': ' + task.agent);
      view.steps.replaceChildren(...task.rows.map((row) => { const li = el('li', row.name); li.dataset.state = row.state; li.dir = 'auto'; return li; }));
      const key = task.lines.map((r) => r.id + r.done + r.output.length).join();
      if (key !== view.seen || !view.screen.firstChild) {
        view.seen = key;
        const atEnd = view.screen.scrollHeight - view.screen.scrollTop - view.screen.clientHeight < 40;
        view.screen.replaceChildren(...(task.lines.length ? blocks(task.lines) : [el('div', 'Reading the job…', 'busy')]));
        if (atEnd) view.screen.scrollTop = view.screen.scrollHeight;
      }
      view.report.hidden = !task.result; same(view.report, task.result || '');
      // Finished: the helper flies to Robin, hands over the report and goes back to its place.
      if (was && was !== task.state && ['done', 'error'].includes(task.state)) view.trip = performance.now();
      if (was && !['running', 'queued', 'waiting'].includes(was) && task.live) view.handover = view.trip = performance.now();
      view.shown = task.state;
    }
    for (const [key, view] of views) if (!tasks.some((t) => (t.view || t.key) === key) && !view.leaving) { view.leaving = performance.now(); view.win.remove(); }
    document.body.classList.toggle('team-on', tasks.length > 0);
    place();
    if (views.size && !running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
  }
  // The windows take the free part of the lower board, next to the cards that are open there.
  function place() {
    if (!views.size) return;
    const split = document.body.classList.contains('split-view'), mail = document.body.classList.contains('mail-view');
    const wide = split ? innerWidth * .46 : mail ? innerWidth - Math.max(340, Math.min(540, innerWidth * .36)) : innerWidth;
    const top = Math.round(Math.max(330, innerHeight * .47)), bottom = innerHeight - 142;
    let left = 16, right = wide - 16;
    for (const card of document.querySelectorAll('.board-card')) {
      if (card.hidden || card.classList.contains('is-hidden')) continue;
      const r = card.getBoundingClientRect();
      if (!r.width || r.bottom < top - 50 || r.top > bottom) continue;
      if (r.left + r.width / 2 < wide / 2) left = Math.max(left, r.right + 14); else right = Math.min(right, r.left - 14);
    }
    if (right - left < Math.min(420, wide * .5)) { left = 16; right = wide - 16; }
    const count = team.childElementCount || 1;
    team.classList.toggle('narrow', (right - left) / count < 250);
    Object.assign(team.style, { left: left + 'px', width: right - left + 'px', top: top + 'px', height: Math.max(150, bottom - top) + 'px' });
  }
  function frame(now) {
    const dt = Math.min(.05, (now - last) / 1000), robin = window.robinOrbAt || { x: innerWidth / 2, y: 260, r: 92 };
    last = now;
    const paths = [], narrow = team.classList.contains('narrow');
    if (!(frame.n = (frame.n || 0) + 1) || frame.n % 30 === 0) place();
    let i = 0;
    for (const [key, view] of views) {
      const t = now / 1000 + i * 1.7; i++;
      let to;
      if (view.leaving) to = { x: robin.x, y: robin.y };
      else {
        const r = view.win.getBoundingClientRect();
        to = narrow ? { x: r.right - 34, y: r.top - 4 } : { x: r.left + r.width / 2, y: r.top - 46 };
        to = { x: to.x + (still ? 0 : Math.sin(t * .9) * 7), y: to.y + (still ? 0 : Math.sin(t * 1.3) * 5) };
        const age = now - (view.trip || -9e9);
        if (age < 1500) to = { x: robin.x + (view.x < robin.x ? -1 : 1) * robin.r * 1.15, y: robin.y + robin.r * .75 };
      }
      const speed = now < view.born ? 0 : 1 - Math.exp(-dt * 3.6);
      view.x += (to.x - view.x) * speed; view.y += (to.y - view.y) * speed;
      const far = Math.hypot(view.x - robin.x, view.y - robin.y), gone = view.leaving && (far < 30 || now - view.leaving > 2500);
      if (gone) { view.orb.remove(); views.delete(key); continue; }
      const grow = Math.min(1, .25 + far / 180) * (narrow ? .6 : 1);
      view.orb.style.transform = `translate(${view.x.toFixed(1)}px,${view.y.toFixed(1)}px) scale(${grow.toFixed(3)})`;
      const n = (v) => v.toFixed(0);
      if (far > robin.r * 1.25) {
        const ux = (view.x - robin.x) / far, uy = (view.y - robin.y) / far, sx = robin.x + ux * robin.r * .95, sy = robin.y + uy * robin.r * .95, mid = (sy + view.y) / 2;
        paths.push(`<path class="${view.task?.live ? 'live' : ''}" d="M ${n(sx)} ${n(sy)} C ${n(sx)} ${n(mid)}, ${n(view.x)} ${n(mid)}, ${n(view.x)} ${n(view.y - 26)}"/>`);
      }
    }
    const drawn = paths.join('');
    if (drawn !== frame.drawn) lines.innerHTML = frame.drawn = drawn;
    if (views.size) requestAnimationFrame(frame); else { running = false; lines.innerHTML = frame.drawn = ''; }
  }
  // Robin's own commands, in the window behind the board.
  let now = null;
  // A new subject starts on a clean terminal. The same subject goes on in the one that is there.
  function fresh(name) {
    now = el('div', '', 'now');
    const head = el('div', name, 'job'); head.dir = 'auto';
    $('logLines').replaceChildren(head, now);
  }
  function main(rows) {
    if (!now?.isConnected) { now = el('div', '', 'now'); $('logLines').append(now); }
    now.replaceChildren(...blocks(rows));
    $('logLines').scrollTop = $('logLines').scrollHeight;
  }
  addEventListener('resize', place);
  window.robinTeam = { paint, main, fresh, reading: (key) => [...views.values()].some((v) => v.task?.key === key && v.win.matches(':hover')) };
})();
