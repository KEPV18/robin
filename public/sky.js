// Status panels floating in space around the orb. Robin opens them for answers about many items.
(() => {
  const el = (tag, text = '', cls = '') => {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    return node;
  };
  const sky = el('section', '', 'sky');
  sky.hidden = true;
  sky.setAttribute('aria-label', 'Status panels');
  document.body.append(sky);
  const SVG = 'http://www.w3.org/2000/svg';
  let lines, frame;

  // One thread from the orb to each panel, with a star on the way.
  function connect() {
    if (sky.hidden || !lines) return;
    lines.replaceChildren();
    const x = innerWidth / 2, y = innerHeight * .46;
    for (const panel of sky.querySelectorAll('.sky-panel')) {
      const box = panel.getBoundingClientRect();
      const px = box.left > x ? box.left : box.right, py = box.top + Math.min(26, box.height / 2);
      const side = panel.parentElement.getBoundingClientRect();
      if (py < side.top || py > side.bottom) continue;   // scrolled out of sight
      const gap = innerHeight * .24 * window.robinOrbScale * 1.35, far = Math.hypot(px - x, py - y) || 1;
      const line = document.createElementNS(SVG, 'line'), star = document.createElementNS(SVG, 'circle');
      for (const [k, v] of Object.entries({ x1: x + (px - x) * gap / far, y1: y + (py - y) * gap / far, x2: px, y2: py })) line.setAttribute(k, v);
      for (const [k, v] of Object.entries({ cx: px, cy: py, r: 3.5 })) star.setAttribute(k, v);
      for (const node of [line, star]) node.dataset.tone = panel.dataset.tone;
      lines.append(line, star);
    }
  }
  function redraw() { cancelAnimationFrame(frame); frame = requestAnimationFrame(connect); }

  function close() {
    if (sky.hidden) return;
    sky.hidden = true;
    document.body.classList.remove('sky-open');
    window.robinOrbScale = 1;
  }

  function show(board) {
    if (!board?.groups?.length) return close();
    sky.replaceChildren();
    lines = document.createElementNS(SVG, 'svg');
    lines.setAttribute('aria-hidden', 'true');
    const head = el('header');
    const shut = el('button', '✕');
    shut.type = 'button';
    shut.setAttribute('aria-label', 'Close panels');
    shut.onclick = close;
    head.append(el('b', board.title || 'STATUS'), shut);
    const left = el('div', '', 'sky-side'), right = el('div', '', 'sky-side');
    board.groups.forEach((group, index) => {
      const panel = el('article', '', 'sky-panel');
      panel.dataset.tone = group.tone;
      panel.style.setProperty('--turn', index);
      const title = el('h3', group.label);
      title.dir = 'auto';
      title.append(el('span', String((group.count ?? group.items.length))));
      panel.append(title);
      if (group.note) { const note = el('p', group.note); note.dir = 'auto'; panel.append(note); }
      const tiles = el('div', '', 'sky-tiles');
      for (const item of group.items) {
        const tile = el('button', '', 'sky-tile');
        tile.type = 'button';
        tile.title = item.name + '\nClick to copy';
        // A long id is only recognisable by its first part.
        const short = /^[0-9a-f]{8}-[0-9a-f-]{20,}$/i.test(item.name) ? item.name.slice(0, 8) : item.name;
        const name = el('strong', short);
        name.dir = 'auto';
        tile.append(name);
        if (item.note) { const note = el('small', item.note); note.dir = 'auto'; tile.append(note); }
        tile.onclick = () => navigator.clipboard?.writeText(item.name).then(() => {
          name.textContent = '✓ Copied';
          setTimeout(() => { name.textContent = short; }, 1100);
        }).catch(() => {});
        tiles.append(tile);
      }
      panel.append(tiles);
      (index % 2 ? right : left).append(panel);
    });
    sky.append(lines, head, left, right);
    sky.hidden = false;
    document.body.classList.add('sky-open');
    // More panels, smaller orb. It eases to the new size and back.
    window.robinOrbScale = Math.max(.46, .68 - board.groups.length * .035);
    redraw();
    setTimeout(redraw, 900);
  }
  window.addEventListener('resize', redraw);
  sky.addEventListener('scroll', redraw, true);
  window.addEventListener('keydown', event => { if (event.key === 'Escape') close(); }, true);
  window.robinSky = { show, close };
  window.robinDesktop?.board?.(show);
})();
