// The panel "Automatic tasks": all that Robin does by itself, and when. The owner changes the time, pauses, deletes or adds here,
// and it happens at once, without a model in between. The work itself is in desktop/electron/schedule.cjs.
window.robinSchedule = (() => {
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
  const iso = (days = 0) => { const d = new Date(); d.setDate(d.getDate() + days); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); };
  const many = (n, one) => n === 1 ? one : n + ' ' + one + 's';
  const nice = (date) => new Date(date + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const when = (time) => new Date(time).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const often = (minutes) => minutes % 1440 === 0 ? 'every ' + many(minutes / 1440, 'day') : minutes % 60 === 0 ? 'every ' + many(minutes / 60, 'hour') : 'every ' + many(minutes, 'minute');
  function planWords(p, fallback) {
    if (!p) return fallback || 'its own schedule';
    return { minutes: 'every ' + many(p.n, 'minute'), hours: 'every ' + many(p.n, 'hour'), days: 'every ' + many(p.n, 'day'), day: 'every day at ' + p.at,
      workdays: 'Sunday to Thursday at ' + p.at, week: 'every ' + DAYS[p.on] + ' at ' + p.at, month: 'day ' + p.n + ' of each month at ' + p.at, once: 'once, ' + p.date + ' ' + p.at }[p.every];
  }

  async function panel({ root, desktop, note, askRow, current, open }) {
    const data = await desktop.schedule();
    if (!current()) return;
    if (!data || data.error) { note(data?.error || 'Cannot read the schedule.'); return; }
    root.replaceChildren();
    const redraw = (keep) => panel({ root, desktop, note, askRow, current, open: keep });
    const act = async (req, said, keep) => {
      note('Saving…');
      const r = await desktop.schedule(req).catch((error) => ({ error: error.message }));
      if (!current()) return;
      if (r?.error) { note(r.error); return; }
      await redraw(keep); note(said);
    };
    const title = (text) => root.append(el('div', text, 'eyebrow'));
    const press = (parent, label, run, cls = 'auto-btn') => { const b = el('button', label, cls); b.type = 'button'; b.onclick = run; parent.append(b); return b; };
    const field = (form, label, type, value, more = {}) => {
      const row = el('label', label, 'auto-field'), input = el(type === 'area' ? 'textarea' : type === 'choice' ? 'select' : 'input');
      if (type === 'choice') for (const [v, t] of more.choices) { const o = el('option', t); o.value = v; input.append(o); } else if (type !== 'area') input.type = type;
      if (more.min != null) input.min = more.min; if (more.max != null) input.max = more.max; if (more.hint) input.placeholder = more.hint;
      input.value = value ?? ''; input.dir = 'auto'; input.setAttribute('aria-label', label);
      input.addEventListener('keydown', (e) => e.stopPropagation());
      row.append(input); form.append(row); return input;
    };
    const entry = (key, head, state, off) => {
      const box = el('details', null, 'result auto-task' + (off ? ' is-off' : '')), top = el('summary', head);
      top.dir = 'auto'; top.append(el('small', state)); box.append(top); box.open = open === key; root.append(box); return box;
    };
    // On/off, a pause with an end, run now and delete: the same row under every entry.
    const controls = (box, kind, item, { run, remove } = {}) => {
      const ref = { kind, id: item.id }, row = el('div', null, 'auto-row'), key = kind + item.id;
      press(row, item.on && !item.rest ? 'Turn off' : 'Turn on', () => act({ ...ref, act: item.on && !item.rest ? 'off' : 'on' }, item.on && !item.rest ? 'Off until you turn it on.' : 'On.', key));
      if (run) press(row, 'Run now', () => act({ ...ref, act: 'run' }, 'Started.', key));
      if (remove) {
        const b = press(row, 'Delete', () => {
          if (b.dataset.sure) return void act({ ...ref, act: 'remove' }, 'Deleted.');
          b.dataset.sure = '1'; b.textContent = 'Delete for good?'; setTimeout(() => { delete b.dataset.sure; b.textContent = 'Delete'; }, 4000);
        });
      }
      box.append(row);
      const rest = el('div', null, 'auto-row'), until = field(rest, 'Pause until', 'date', item.rest || iso(7), { min: iso(1) });
      press(rest, 'Pause', () => act({ ...ref, act: 'pause', until: until.value }, 'Paused. It goes on by itself on ' + until.value + '.', key));
      box.append(rest);
    };
    const state = (item, text, next) => !item.on ? 'Off · ' + text : item.rest ? 'Paused until ' + nice(item.rest) + ' · ' + text : text + (next ? ' · next ' + next : '');

    const messageForm = (box, m) => {
      const form = el('div', null, 'auto-form');
      const chat = field(form, 'WeChat chat, exactly as the app shows it', 'text', m?.chat), text = field(form, 'Message', 'area', m?.text);
      const days = field(form, 'Every how many days', 'number', m?.everyDays || 2, { min: 1, max: 365 }), next = field(form, 'Next message on', 'date', m?.next || (m?.rest ?? iso(0)), { min: iso(0) });
      const at = field(form, 'From', 'time', m?.at || '19:00'), until = field(form, 'Not later than', 'time', m?.until || '23:00');
      press(form, m ? 'Save changes' : 'Add this message', () => act({ kind: 'message', act: 'save', ...(m ? { id: m.id } : {}), chat: chat.value, text: text.value, everyDays: Number(days.value),
        at: at.value, until: until.value, ...(m && !m.next ? {} : { next: next.value }) }, m ? 'Saved.' : 'Added. It goes out by itself from now on.', m && 'message' + m.id), 'primary');
      box.append(form);
    };
    const jobForm = (box, j) => {
      const form = el('div', null, 'auto-form'), p = j ? j.plan : { every: 'day', at: '09:00' };
      const name = field(form, 'Name', 'text', j?.title), prompt = field(form, 'What Robin should do each time', 'area', j?.prompt);
      const kinds = [['day', 'Every day'], ['workdays', 'Sunday to Thursday'], ['week', 'Every week'], ['month', 'Every month'], ['days', 'Every few days, counted from now'], ['hours', 'Every few hours'], ['minutes', 'Every few minutes'], ['once', 'Once']];
      const every = field(form, 'How often', 'choice', p?.every || 'own', { choices: p ? kinds : [['own', 'As it is: ' + (j.words || 'its own schedule')], ...kinds] });
      const n = field(form, 'How many', 'number', p?.n || 2, { min: 1 }), on = field(form, 'Day', 'choice', p?.on ?? 0, { choices: DAYS.map((d, i) => [i, d]) });
      const date = field(form, 'Date', 'date', p?.date || iso(1), { min: iso(0) }), at = field(form, 'At', 'time', p?.at || '09:00');
      const show = () => {
        const v = every.value;
        n.parentNode.hidden = !['days', 'hours', 'minutes', 'month'].includes(v); n.parentNode.firstChild.textContent = v === 'month' ? 'Day of the month (1 to 28)' : 'How many ' + v;
        on.parentNode.hidden = v !== 'week'; date.parentNode.hidden = v !== 'once'; at.parentNode.hidden = ['days', 'hours', 'minutes', 'own'].includes(v);
      };
      every.onchange = show; show();
      press(form, j ? 'Save changes' : 'Add this task', () => act({ kind: 'job', act: 'save', ...(j ? { id: j.id } : {}), title: name.value, prompt: prompt.value,
        ...(every.value === 'own' ? {} : { plan: { every: every.value, n: Number(n.value), on: Number(on.value), date: date.value, at: at.value } }) }, j ? 'Saved.' : 'Added.', j && 'job' + j.id), 'primary');
      box.append(form);
    };

    title('MESSAGES THAT REPEAT');
    if (!data.messages.length) root.append(el('p', 'None yet.'));
    for (const m of data.messages) {
      const box = entry('message' + m.id, 'WeChat · ' + m.chat, state(m, 'every ' + many(m.everyDays, 'day') + ' at ' + m.at, m.next && nice(m.next)), !m.on || m.rest);
      if (m.sentAt) box.append(el('p', 'Last sent ' + when(m.sentAt)));
      messageForm(box, m); controls(box, 'message', m, { remove: true });
    }
    messageForm(entry('new-message', '+ New message', 'The same words to one WeChat chat, every few days'));
    title('TASKS THAT REPEAT');
    if (!data.jobs.length) root.append(el('p', 'None yet.'));
    for (const j of data.jobs) {
      const box = entry('job' + j.id, j.title, state(j, planWords(j.plan, j.words), j.next && when(j.next)), !j.on);
      if (j.last) box.append(el('p', 'Last run ' + when(j.last) + (j.status ? ' · ' + (j.status === 'ok' ? 'fine' : j.status) : '')));
      jobForm(box, j); controls(box, 'job', j, { remove: true, run: true });
    }
    jobForm(entry('new-job', '+ New task', 'Anything Robin can do, such as a summary every morning'));
    if (askRow) { root.append(el('p', 'Or say it in your own words, and Robin sets it up:')); askRow('Every Sunday at 10, remind me to…'); }
    if (data.routines.length) title('ROBIN\'S OWN REGULAR WORK');
    for (const r of data.routines) {
      const box = entry('routine' + r.id, r.title, state(r, r.event ? r.event + ', over ' + many(r.minutes, 'minute') : r.fixed ? 'by itself' : often(r.minutes)), !r.on || r.rest);
      if (r.about) box.append(el('p', r.about));
      if (!r.fixed) {
        const form = el('div', null, 'auto-form'), minutes = field(form, (r.label || 'Every how many minutes') + ' (usually ' + r.usual + ')', 'number', r.minutes, { min: 1, max: 10080 });
        press(form, 'Save the time', () => act({ kind: 'routine', id: r.id, act: 'save', minutes: Number(minutes.value) }, 'Saved.', 'routine' + r.id), 'primary'); box.append(form);
      }
      controls(box, 'routine', r, { run: true });
    }
  }
  return { panel, planWords };
})();
