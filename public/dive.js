/* Robin Dive: click-through companion overlay and the small control bar. */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const api = window.robinDive;
  const stopKeys = /^Win/i.test(globalThis.navigator?.platform) ? 'Ctrl+Alt+Shift+Esc' : 'Ctrl+Shift+Esc';
  const hint = document.querySelector('.keys');
  if (hint) hint.textContent = 'Stop: Stop Dive · ' + stopKeys + ' · Esc Esc';
  const mode = new URLSearchParams(location.search).get('mode') || 'overlay';
  const reducedMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

  if (mode === 'bar') startBar();
  else if (mode === 'handle') startHandle();
  else startOverlay();

  /* The spot on top of Robin that the owner can take hold of. The overlay draws the movement. */
  function startHandle() {
    document.body.dataset.dive = 'handle';
    let held = false, frame = 0, last = null;
    const send = (phase, event) => api?.drag?.(phase, event.screenX, event.screenY)?.catch?.(() => {});
    addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      held = true;
      document.body.setPointerCapture(event.pointerId);
      document.body.dataset.held = 'true';
      send('start', event);
    });
    addEventListener('pointermove', event => {
      if (!held) return;
      last = event;
      frame ||= requestAnimationFrame(() => { frame = 0; if (held && last) send('move', last); });
    });
    const release = event => {
      if (!held) return;
      held = false;
      cancelAnimationFrame(frame); frame = 0;
      delete document.body.dataset.held;
      // A cancelled hold has no position of its own: let go at the last known one.
      send('end', event.type === 'pointerup' ? event : last || event);
      last = null;
    };
    addEventListener('pointerup', release);
    addEventListener('pointercancel', release);
  }

  /* ------------------------------ overlay ------------------------------ */

  function startOverlay() {
    const canvas = $('diveCanvas');
    if (!canvas) return;
    document.body.dataset.dive = 'overlay';
    canvas.hidden = false;
    const ctx = canvas.getContext('2d');
    const ORB_R = 44;
    let screen = null;
    let paused = false;
    let testMode = false;
    let voiceState = 'off';
    let voiceLevel = 0;
    let voiceAt = 0;
    let companion = { x: 120, y: 120 };
    let walk = null;
    let here = true, hereTimer = 0, held = false, bounceAt = 0, stretch = { x: 0, y: 0 };
    let annotations = [];
    let speeches = [];
    let ripples = [];
    let speechSeq = 0;
    let raf = 0;
    let dpr = 1;
    let lastDraw = 0;
    let pilot = { on: false, status: '', step: 0, since: 0, took: 0 };
    let pilotCursor = null;
    let pilotTrail = [];
    let pilotFlight = null;
    let pilotRipple = null;
    let pilotLingerTimer = 0;
    let pointer = null;
    let gaze = { x: 0, y: 0, at: 0 };
    let follow = { x: 0, y: 0 };
    let lastFrame = 0;
    const CURSOR_ACTIVE = new Set(['flying', 'click', 'typing', 'thinking', 'confirm']);
    const CURSOR_COLOR = {
      idle: '#ff2a1f', thinking: '#ff2a1f', flying: '#ff2a1f', click: '#ff2a1f',
      typing: '#ff2a1f', confirm: '#ffb020', done: '#30d158', stopped: '#96969e',
      error: '#ff453a',
    };

    function pilotMood() {
      const status = String(pilot.status || '');
      if (status === 'done') return 'done';
      if (status === 'stopped' || status === 'error' || status.startsWith('waiting') || status === 'confirming') return 'halt';
      if (!status || status === 'ready') return 'ready';
      return 'busy';
    }

    function pilotWorking() {
      return !!pilot.on && !paused && pilotMood() === 'busy';
    }

    function pilotElapsed() {
      if (!pilot.on) return 0;
      if (pilotWorking() && pilot.since > 0) return Math.max(0, (Date.now() - pilot.since) / 1000);
      return Math.max(0, (Number(pilot.took) || 0) / 1000);
    }

    function ease(t) {
      return 0.5 - 0.5 * Math.cos(Math.PI * clamp(t, 0, 1));
    }

    function flightPoint(from, to, t) {
      const e = ease(t);
      const lift = Math.min(140, Math.hypot(to.x - from.x, to.y - from.y) / 4);
      return {
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e - lift * Math.sin(Math.PI * e),
      };
    }

    function cursorVisible(now) {
      if (!pilot.on || !pilotCursor) return false;
      if (CURSOR_ACTIVE.has(pilotCursor.state)) return true;
      return now - pilotCursor.receivedAt < (Number(pilotCursor.linger) || 0);
    }

    function pointOnThisScreen(x, y) {
      if (!screen) return true;
      return x >= screen.x && x < screen.x + screen.width && y >= screen.y && y < screen.y + screen.height;
    }

    function updateGaze(x, y, now = performance.now()) {
      if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) return;
      gaze = { x: Number(x), y: Number(y), at: now };
    }

    function advanceFollow(now, dt) {
      const age = now - gaze.at;
      let tx = 0, ty = 0;
      if (!reducedMotion && gaze.at > 0 && age < 9000) {
        const dx = gaze.x - companion.x, dy = gaze.y - companion.y;
        const far = Math.hypot(dx, dy);
        if (far > 6) {
          // Robin leans toward the pointer or Pilot's cursor without leaving its walk anchor.
          const pull = Math.min(34, far * 0.16);
          tx = (dx / far) * pull;
          ty = (dy / far) * pull;
        }
      }
      if (reducedMotion) {
        follow.x = 0;
        follow.y = 0;
        return;
      }
      const k = 1 - Math.exp(-Math.max(1, dt) / 170);
      follow.x += (tx - follow.x) * k;
      follow.y += (ty - follow.y) * k;
    }

    /* The same atom cloud as on Robin's board (neural-orb.js), on its own canvas under this one.
       The drawn sphere below stays for a machine that cannot draw the cloud. */
    const CLOUD = 144;
    let cloud = null, cloudAt = -1e9, cloudMisses = 0, loudAt = -1e9, pilotAt = -1e9;
    function mountCloud() {
      if (cloud || cloudMisses >= 6 || performance.now() - cloudAt < 1500) return;
      cloudAt = performance.now();
      const node = $('diveOrb');
      cloud = node && window.RobinAtomCloud?.mount(node, { size: CLOUD, grains: 16000, maxPx: 320 }) || null;
      if (cloud) node.addEventListener('robin-orb-lost', cloudLost, { once: true });
      else cloudLost();
    }
    // Sleep or a switched graphics card takes the drawing away: a new canvas brings it back.
    function cloudLost() {
      cloudMisses = cloud && performance.now() - cloudAt > 60000 ? 0 : cloudMisses + 1;
      cloud = null;
      const old = $('diveOrb');
      if (!old) return;
      const fresh = old.cloneNode();
      fresh.hidden = true;
      old.replaceWith(fresh);
      if (cloudMisses < 6) setTimeout(() => { mountCloud(); wake(); }, 2000 * cloudMisses);
    }
    function cloudMood(now) {
      if (paused) return 'sleep';
      if (voiceState === 'speaking') return 'speaking';
      if (voiceState === 'listening' || now - loudAt < 700) return 'listening';
      const mood = pilot.on ? pilotMood() : 'ready';
      if (mood === 'busy') return /think|look|read/i.test(pilot.status) ? 'thinking' : 'executing';
      if (mood === 'halt' && now - pilotAt < 3000 && pilot.status === 'error') return 'error';
      if (mood === 'halt' && pilot.status !== 'stopped' && pilot.status !== 'error') return 'permission';
      if (mood === 'done' && now - pilotAt < 2500) return 'success';
      return voiceState === 'transcribing' ? 'thinking' : 'idle';
    }
    function placeCloud(now, x, y, by, box) {
      const node = $('diveOrb');
      if (!here || !cloud) { cloud?.stop(); if (node && !node.hidden) node.hidden = true; return; }
      node.hidden = false;
      cloud.mood(cloudMood(now));
      if (!document.hidden) cloud.start();
      node.style.transform = `translate(${(x * box.sx - CLOUD / 2).toFixed(1)}px,${(y * box.sy - CLOUD / 2).toFixed(1)}px) scale(${by.x.toFixed(3)},${by.y.toFixed(3)})`;
    }

    function resize() {
      dpr = Math.max(1, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(innerWidth * dpr));
      canvas.height = Math.max(1, Math.round(innerHeight * dpr));
      canvas.style.width = innerWidth + 'px';
      canvas.style.height = innerHeight + 'px';
      draw(performance.now());
    }

    function setTransform(now) {
      const sx = screen && screen.width ? innerWidth / screen.width : 1;
      const sy = screen && screen.height ? innerHeight / screen.height : 1;
      ctx.setTransform(dpr * sx, 0, 0, dpr * sy, 0, 0);
      return { sx, sy, width: screen?.width || innerWidth, height: screen?.height || innerHeight };
    }

    function roundRect(x, y, w, h, r) {
      const radius = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + w, y, x + w, y + h, radius);
      ctx.arcTo(x + w, y + h, x, y + h, radius);
      ctx.arcTo(x, y + h, x, y, radius);
      ctx.arcTo(x, y, x + w, y, radius);
      ctx.closePath();
    }

    function wrapLines(text, maxWidth) {
      const lines = [];
      for (const paragraph of String(text || '').split(/\n+/)) {
        const words = paragraph.split(/\s+/).filter(Boolean);
        let line = '';
        for (const word of words) {
          const test = line ? line + ' ' + word : word;
          if (line && ctx.measureText(test).width > maxWidth) {
            lines.push(line);
            line = word;
          } else {
            line = test;
          }
        }
        if (line) lines.push(line);
        if (lines.length > 9) break;
      }
      return lines.slice(0, 10);
    }

    function drawSpeech(box) {
      const now = Date.now();
      speeches = speeches.filter(item => item.until > now);
      const item = speeches.at(-1);
      if (!item) return;
      const maxWidth = Math.min(300, box.width - 36);
      ctx.font = '13px system-ui, -apple-system, "Segoe UI", sans-serif';
      const lines = wrapLines(item.text, maxWidth);
      if (!lines.length) return;
      const lineHeight = 17;
      let textWidth = 0;
      for (const line of lines) textWidth = Math.max(textWidth, ctx.measureText(line).width);
      const padX = 12, padY = 9;
      const w = Math.min(box.width - 16, Math.max(80, textWidth + padX * 2));
      const h = lines.length * lineHeight + padY * 2;
      const anchorX = companion.x + follow.x;
      const anchorY = companion.y + follow.y - ORB_R * 1.45;
      const x = clamp(anchorX - w / 2, 8, Math.max(8, box.width - w - 8));
      const y = clamp(anchorY - h - 12, 8, Math.max(8, box.height - h - 12));
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,.4)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 6;
      ctx.fillStyle = 'rgba(17, 20, 26, .94)';
      roundRect(x, y, w, h, 12);
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = 'rgba(157, 211, 255, .55)';
      ctx.lineWidth = 1.2;
      roundRect(x, y, w, h, 12);
      ctx.stroke();
      // Tail pointing toward Robin.
      const tailX = clamp(anchorX, x + 20, x + w - 20);
      ctx.beginPath();
      ctx.moveTo(tailX - 7, y + h - 0.5);
      ctx.lineTo(tailX, y + h + 8);
      ctx.lineTo(tailX + 7, y + h - 0.5);
      ctx.closePath();
      ctx.fillStyle = 'rgba(17, 20, 26, .94)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(157, 211, 255, .45)';
      ctx.beginPath();
      ctx.moveTo(tailX - 7, y + h);
      ctx.lineTo(tailX, y + h + 8);
      ctx.lineTo(tailX + 7, y + h);
      ctx.stroke();
      ctx.fillStyle = '#eef5fc';
      ctx.font = '13px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.textBaseline = 'top';
      lines.forEach((line, index) => ctx.fillText(line, x + padX, y + padY + index * lineHeight));
      ctx.restore();
    }

    function drawAnnotation(a) {
      const color = a.color || '#7dd3fc';
      ctx.save();
      if (a.kind === 'box') {
        const w = Math.max(8, a.width || 160), h = Math.max(8, a.height || 80);
        ctx.fillStyle = color + '22';
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.5;
        roundRect(a.x, a.y, w, h, 8);
        ctx.fill();
        ctx.stroke();
      } else if (a.kind === 'arrow') {
        const x2 = a.x2 ?? a.x + 120, y2 = a.y2 ?? a.y;
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        const angle = Math.atan2(y2 - a.y, x2 - a.x);
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - 16 * Math.cos(angle - 0.45), y2 - 16 * Math.sin(angle - 0.45));
        ctx.lineTo(x2 - 16 * Math.cos(angle + 0.45), y2 - 16 * Math.sin(angle + 0.45));
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.shadowColor = color;
        ctx.shadowBlur = 14;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(a.x, a.y, 17, 0, Math.PI * 2);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(a.x, a.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1.5;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          ctx.beginPath();
          ctx.moveTo(a.x + dx * 22, a.y + dy * 22);
          ctx.lineTo(a.x + dx * 32, a.y + dy * 32);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      if (a.text) {
        ctx.font = '12px system-ui, -apple-system, "Segoe UI", sans-serif';
        const width = Math.min(260, ctx.measureText(a.text).width + 16);
        const x = a.kind === 'box' ? a.x + 4 : a.x + 20;
        const y = a.kind === 'box' ? a.y - 28 : a.y + 20;
        ctx.fillStyle = 'rgba(15, 19, 26, .92)';
        roundRect(x, y, width, 23, 7);
        ctx.fill();
        ctx.strokeStyle = color + '99';
        ctx.lineWidth = 1;
        roundRect(x, y, width, 23, 7);
        ctx.stroke();
        ctx.fillStyle = '#f2f7fd';
        ctx.textBaseline = 'middle';
        ctx.fillText(a.text, x + 8, y + 12);
      }
      ctx.restore();
    }

    function drawRipples(now) {
      ripples = ripples.filter(r => now - r.start < 700);
      for (const r of ripples) {
        const t = (now - r.start) / 700;
        const radius = 10 + 38 * t;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - t);
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = r.color;
        ctx.globalAlpha = Math.max(0, 0.6 * (1 - t));
        ctx.beginPath();
        ctx.arc(r.x, r.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    function drawCompanion(now, box) {
      const walking = !!walk;
      const speaking = voiceState === 'speaking';
      const idleBob = !reducedMotion && !paused ? Math.sin(now / 1050) * 1.6 : 0;
      const bob = !reducedMotion ? (walking ? Math.sin((now - walk.start) / 85) * 3 : speaking ? Math.sin(now / 520) * 2 : idleBob) : 0;
      const x = companion.x + follow.x, y = companion.y + follow.y + bob;
      const R = ORB_R;
      placeCloud(now, x, y, squash(now), box);
      const phase = reducedMotion ? 0 : now / 1000;
      ctx.save();

      if (!cloud) {
      // Soft ground shadow and halo.
      const shadow = ctx.createRadialGradient(x, y + R * 1.05, 2, x, y + R * 1.05, R * 1.15);
      shadow.addColorStop(0, 'rgba(0,0,0,.34)');
      shadow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = shadow;
      ctx.beginPath();
      ctx.ellipse(x, y + R * 1.05, R * 1.05, R * 0.32, 0, 0, Math.PI * 2);
      ctx.fill();
      const halo = ctx.createRadialGradient(x, y, R * 0.15, x, y, R * 2.15);
      halo.addColorStop(0, paused ? 'rgba(251,191,36,.18)' : 'rgba(226,231,240,.28)');
      halo.addColorStop(0.55, paused ? 'rgba(251,191,36,.06)' : 'rgba(160,167,180,.11)');
      halo.addColorStop(1, 'rgba(160,167,180,0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(x, y, R * 2.15, 0, Math.PI * 2);
      ctx.fill();

      // Orbital rings, like the orb on Robin's panel.
      const ringColor = paused ? 'rgba(251,191,36,.55)' : 'rgba(214,218,226,.82)';
      const ringSub = paused ? 'rgba(251,191,36,.22)' : 'rgba(162,163,168,.42)';
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = ringSub;
      ctx.lineWidth = 1.2;
      const subStart = -0.6 - phase * 0.35;
      ctx.beginPath();
      ctx.ellipse(x, y, R * 1.42, R * 0.46, 24 * Math.PI / 180, subStart, subStart + 1.9);
      ctx.stroke();
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 2.1;
      const mainStart = -1.15 + phase * 0.55;
      ctx.beginPath();
      ctx.ellipse(x, y, R * 1.56, R * 0.5, -19 * Math.PI / 180, mainStart, mainStart + 4.25);
      ctx.stroke();
      ctx.restore();

      // Sphere body.
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, R, 0, Math.PI * 2);
      ctx.clip();
      const body = ctx.createRadialGradient(x - R * 0.32, y - R * 0.38, R * 0.06, x, y, R * 1.06);
      body.addColorStop(0, '#ffffff');
      body.addColorStop(0.16, '#eef0f4');
      body.addColorStop(0.38, '#b7bdc8');
      body.addColorStop(0.62, '#6d727c');
      body.addColorStop(0.82, '#4b4f57');
      body.addColorStop(1, '#d8dce4');
      ctx.fillStyle = body;
      ctx.fillRect(x - R, y - R, R * 2, R * 2);
      const core = ctx.createRadialGradient(x, y + R * 0.05, R * 0.05, x, y + R * 0.05, R * 0.72);
      core.addColorStop(0, 'rgba(24,26,31,.42)');
      core.addColorStop(0.55, 'rgba(32,35,41,.22)');
      core.addColorStop(1, 'rgba(32,35,41,0)');
      ctx.fillStyle = core;
      ctx.fillRect(x - R, y - R, R * 2, R * 2);
      // Top highlight.
      ctx.save();
      ctx.translate(x - R * 0.12, y - R * 0.58);
      ctx.scale(1, 0.48);
      const shine = ctx.createRadialGradient(0, 0, R * 0.03, 0, 0, R * 0.9);
      shine.addColorStop(0, 'rgba(255,255,255,.88)');
      shine.addColorStop(0.35, 'rgba(255,255,255,.26)');
      shine.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = shine;
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      // Bottom inner shade.
      const shade = ctx.createLinearGradient(x, y + R * 0.1, x, y + R);
      shade.addColorStop(0, 'rgba(20,22,26,0)');
      shade.addColorStop(1, 'rgba(20,22,26,.46)');
      ctx.fillStyle = shade;
      ctx.fillRect(x - R, y + R * 0.05, R * 2, R);
      ctx.restore();

      // Rim.
      ctx.beginPath();
      ctx.arc(x, y, R, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,.32)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      }

      // Eyes and pupils: look at the pointer or Pilot's cursor, with a tiny idle drift.
      ctx.save();
      ctx.shadowColor = paused ? 'rgba(251,191,36,.75)' : 'rgba(232,238,248,.72)';
      ctx.shadowBlur = 9;
      const eyeW = R * 0.27, eyeH = paused ? R * 0.1 : R * 0.46;
      const freshGaze = gaze.at > 0 && now - gaze.at < 12000;
      let gx = freshGaze ? gaze.x - x : (reducedMotion ? 0 : Math.sin(now / 1700) * 90);
      let gy = freshGaze ? gaze.y - y : (reducedMotion ? 0 : Math.cos(now / 2300) * 30);
      const gFar = Math.hypot(gx, gy) || 1;
      const pupilX = (gx / gFar) * eyeW * 0.2;
      const pupilY = (gy / gFar) * eyeH * 0.22;
      if (cloud) drawCloudEyes(now, x, y, gx / gFar * Math.min(1, gFar / 130), gy / gFar * Math.min(1, gFar / 130));
      else for (const ox of [-R * 0.31, R * 0.31]) {
        if (paused) {
          ctx.fillStyle = '#fbbf24';
          roundRect(x + ox - eyeW * 0.62, y - eyeH / 2, eyeW * 1.24, eyeH, eyeH / 2);
          ctx.fill();
        } else {
          const eyeX = x + ox - eyeW / 2, eyeY = y - eyeH / 2;
          const eye = ctx.createRadialGradient(x + ox - eyeW * 0.16, y - eyeH * 0.24, 0.4, x + ox, y + eyeH * 0.2, eyeH * 0.7);
          eye.addColorStop(0, '#ffffff');
          eye.addColorStop(0.55, '#eef1f6');
          eye.addColorStop(1, '#b4bbc8');
          ctx.fillStyle = eye;
          roundRect(eyeX, eyeY, eyeW, eyeH, eyeW / 2);
          ctx.fill();
          // Pupil clipped to the eye so it follows the cursor without escaping the white.
          ctx.save();
          roundRect(eyeX, eyeY, eyeW, eyeH, eyeW / 2);
          ctx.clip();
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#171b23';
          ctx.beginPath();
          ctx.ellipse(x + ox + pupilX, y + pupilY, eyeW * 0.29, Math.min(eyeW * 0.42, eyeH * 0.3), 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,.72)';
          ctx.beginPath();
          ctx.arc(x + ox + pupilX - eyeW * 0.09, y + pupilY - eyeW * 0.1, eyeW * 0.07, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          ctx.shadowBlur = 9;
        }
      }
      ctx.restore();

      if (paused) {
        ctx.save();
        const text = 'DIVE PAUSED';
        ctx.font = '700 11px ui-monospace, monospace';
        const w = ctx.measureText(text).width + 22;
        ctx.fillStyle = 'rgba(32, 24, 9, .88)';
        roundRect(20, 20, w, 28, 9);
        ctx.fill();
        ctx.strokeStyle = 'rgba(251,191,36,.7)';
        ctx.lineWidth = 1;
        roundRect(20, 20, w, 28, 9);
        ctx.stroke();
        ctx.fillStyle = '#fcd773';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, 31, 34.5);
        ctx.restore();
      }

      // Speech above companion.
      drawSpeech(box);
    }

    // The eyes of the board: two light capsules that move with the gaze and change shape with the mood.
    function drawCloudEyes(now, x, y, gx, gy) {
      const mood = cloudMood(now), k = ORB_R / 92;
      let [w, h] = { sleep: [22, 5], thinking: [22, 14], executing: [20, 22], listening: [20, 34], success: [24, 12], permission: [20, 24] }[mood] || [18, 30];
      if (!reducedMotion && mood !== 'sleep' && now % 3800 < 130) h = 3;
      const reach = mood === 'sleep' ? 0 : 17 * k;
      ctx.fillStyle = paused ? '#fbbf24' : '#f7f8fb';
      ctx.shadowColor = paused ? 'rgba(251,191,36,.7)' : 'rgba(232,238,248,.85)';
      for (const side of [-1, 1]) {
        roundRect(x + side * 21.5 * k + gx * reach - w * k / 2, y + gy * reach - h * k / 2, w * k, h * k, Math.min(w, h) * k / 2);
        ctx.fill();
      }
    }

    // Held, Robin stretches along the pull; let go or landed, it wobbles and settles.
    function squash(now) {
      if (reducedMotion) return { x: 1, y: 1 };
      if (held) return { x: 1.08 + Math.min(.16, Math.abs(stretch.x) / 260), y: 1.08 + Math.min(.16, Math.abs(stretch.y) / 260) };
      const t = (now - bounceAt) / 1000;
      if (!bounceAt || t > .8) return { x: 1, y: 1 };
      const wave = Math.sin(t * 22) * Math.exp(-t * 6) * .2;
      return { x: 1 + wave, y: 1 - wave };
    }

    function drawPilotCursor(now, box) {
      if (!pilotCursor) return;
      if (pilotFlight) {
        if (now >= pilotFlight.end) {
          pilotCursor.visualX = pilotFlight.to.x;
          pilotCursor.visualY = pilotFlight.to.y;
          pilotFlight = null;
        } else {
          const t = (now - pilotFlight.start) / Math.max(1, pilotFlight.end - pilotFlight.start);
          const at = flightPoint(pilotFlight.from, pilotFlight.to, t);
          pilotCursor.visualX = at.x;
          pilotCursor.visualY = at.y;
        }
      }
      pilotTrail = pilotTrail.filter(item => now - item.at < 650 && pointOnThisScreen(item.x, item.y));
      if (pilotRipple && now - pilotRipple.start > 480) pilotRipple = null;
      if (!cursorVisible(now)) return;
      const ox = screen?.x || 0, oy = screen?.y || 0;
      const state = String(pilotCursor.state || 'idle');
      const color = CURSOR_COLOR[state] || CURSOR_COLOR.idle;
      const tip = { x: pilotCursor.visualX - ox, y: pilotCursor.visualY - oy };
      const age = now - pilotCursor.receivedAt;

      // Trail: fading segments behind the dart.
      const trail = pilotTrail.map(item => ({ x: item.x - ox, y: item.y - oy, at: item.at }));
      trail.push({ x: tip.x, y: tip.y, at: now });
      if (trail.length > 1) {
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 1; i < trail.length; i++) {
          const f = i / (trail.length - 1);
          const life = clamp(1 - (now - trail[i - 1].at) / 650, 0, 1);
          if (life <= 0) continue;
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.74 * f * f * life;
          ctx.lineWidth = Math.max(1, 3.6 * f);
          ctx.shadowColor = color;
          ctx.shadowBlur = 8 * f;
          ctx.beginPath();
          ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
          ctx.lineTo(trail[i].x, trail[i].y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Target lock: corner brackets snap around the control.
      if (pilotCursor.target && Number.isFinite(Number(pilotCursor.target.x)) && Number.isFinite(Number(pilotCursor.target.y))) {
        const target = pilotCursor.target;
        const tw = Math.max(18, Number(target.w) || 28);
        const th = Math.max(16, Number(target.h) || 22);
        const cx = Number(target.x) - ox, cy = Number(target.y) - oy;
        const lock = clamp(age / 250, 0, 1);
        const s = 1 + 0.35 * (1 - ease(lock));
        const hw = (tw / 2) * s + 5, hh = (th / 2) * s + 5;
        const ln = Math.min(hw, hh) * 0.55;
        ctx.save();
        ctx.globalAlpha = ease(lock);
        ctx.fillStyle = color + '1c';
        ctx.fillRect(cx - hw, cy - hh, hw * 2, hh * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const px = cx + sx * hw, py = cy + sy * hh;
          ctx.beginPath();
          ctx.moveTo(px, py); ctx.lineTo(px - sx * ln, py);
          ctx.moveTo(px, py); ctx.lineTo(px, py - sy * ln);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Click ripple.
      let rippleT = -1;
      if (pilotRipple) {
        rippleT = (now - pilotRipple.start) / 450;
        if (rippleT >= 0 && rippleT <= 1) {
          const radius = 6 + 30 * ease(rippleT);
          ctx.save();
          ctx.globalAlpha = Math.max(0, 1 - rippleT);
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(tip.x, tip.y, radius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else {
          rippleT = -1;
        }
      }

      // Thinking: a shimmering dashed ring around the tip.
      if (state === 'thinking' && !reducedMotion) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        for (let i = 0; i < 8; i++) {
          const a0 = ((now / 1000) * 240 + i * 45) % 360;
          ctx.globalAlpha = 0.35 + 0.45 * (0.5 + 0.5 * Math.sin((now / 1000) * 6 + i));
          ctx.beginPath();
          ctx.arc(tip.x, tip.y, 15, (a0 * Math.PI) / 180, ((a0 + 18) * Math.PI) / 180);
          ctx.stroke();
        }
        ctx.restore();
      }

      // The dart, squashing on click and shaking on error.
      const sq = rippleT >= 0 ? 1 - 0.18 * Math.sin(Math.PI * rippleT) : 1;
      const jx = state === 'error' && !reducedMotion ? 4 * Math.sin((now / 1000) * 60) : 0;
      const k = 1.5 * sq;
      const dart = [[0, 0], [19, 9], [10, 11.5], [7.5, 21]].map(([px, py]) => ({
        x: tip.x + jx + px * k, y: tip.y + py * k,
      }));
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = 12;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(dart[0].x, dart[0].y);
      for (const p of dart.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255,255,255,.6)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(dart[0].x, dart[0].y);
      ctx.lineTo(dart[2].x, dart[2].y);
      ctx.strokeStyle = 'rgba(255,235,230,.8)';
      ctx.stroke();
      ctx.restore();

      // Step label chip beside and below the tip.
      const label = String(pilotCursor.label || '');
      const verb = String(pilotCursor.verb || '');
      const typed = String(pilotCursor.typed || '');
      const step = Number(pilotCursor.step) || 0;
      if (label || verb || typed) {
        ctx.save();
        const mono = 'ui-monospace, "SFMono-Regular", Consolas, monospace';
        const parts = [];
        if (step) parts.push({ text: String(step).padStart(2, '0'), font: '11px ' + mono, color: '#82828c' });
        if (verb) parts.push({ text: verb, font: '700 13px ' + mono, color });
        if (label || typed) parts.push({ text: label + typed, font: '13px ' + mono, color: '#eeeef2' });
        const gap = 8;
        let total = 22;
        for (const part of parts) {
          ctx.font = part.font;
          part.width = ctx.measureText(part.text).width;
          total += part.width;
        }
        total += gap * Math.max(0, parts.length - 1) + (typed ? 8 : 0);
        const w = Math.min(Math.max(60, total), Math.max(80, box.width - 16));
        const h = 26;
        const x = clamp(tip.x + 26, 8, Math.max(8, box.width - w - 8));
        const y = clamp(tip.y + 30, 8, Math.max(8, box.height - h - 8));
        ctx.fillStyle = 'rgba(12,12,16,.91)';
        roundRect(x, y, w, h, 7);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,.12)';
        ctx.lineWidth = 1;
        roundRect(x, y, w, h, 7);
        ctx.stroke();
        ctx.fillStyle = color;
        roundRect(x, y + 6, 2.5, h - 12, 1.25);
        ctx.fill();
        ctx.textBaseline = 'middle';
        let cx = x + 12;
        for (const part of parts) {
          ctx.font = part.font;
          ctx.fillStyle = part.color;
          ctx.fillText(part.text, cx, y + h / 2);
          cx += part.width + gap;
        }
        if (typed && (reducedMotion || ((now / 1000) * 2) % 1 < 0.6)) {
          ctx.fillStyle = color;
          ctx.fillRect(cx - gap + 2, y + 7, 1.6, h - 14);
        }
        ctx.restore();
      }
    }

    function drawPilotPill(box, now) {
      // On Robin's own screen the control bar already says this.
      if (!pilot.on || here || pilotMood() === 'ready') return;
      const width = Math.min(440, box.width - 24);
      if (width < 200) return;
      const height = 44;
      const x = (box.width - width) / 2;
      const y = 10;
      const cy = y + height / 2;
      const mood = pilotMood();
      const color = mood === 'done' ? '#2ee59d' : mood === 'halt' ? '#ffb02e' : '#ff3b3b';
      const working = mood === 'busy';
      ctx.save();

      ctx.shadowColor = 'rgba(0,0,0,.55)';
      ctx.shadowBlur = 22;
      ctx.shadowOffsetY = 6;
      ctx.fillStyle = 'rgba(9,10,14,.96)';
      roundRect(x, y, width, height, height / 2);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      const grad = ctx.createLinearGradient(0, y, 0, y + height);
      grad.addColorStop(0, '#16191f');
      grad.addColorStop(1, '#090a0e');
      ctx.fillStyle = grad;
      roundRect(x, y, width, height, height / 2);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.globalAlpha = working ? 0.85 : 0.55;
      ctx.lineWidth = 1.2;
      roundRect(x + 0.6, y + 0.6, width - 1.2, height - 1.2, height / 2);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Turning reticle.
      const rcx = x + 24, r = 11;
      const spin = working && !reducedMotion ? (now / 1000) * 130 : 0;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      for (let q = 0; q < 4; q++) {
        const a = spin + q * 90 + 15;
        ctx.beginPath();
        ctx.arc(rcx, cy, r, (a * Math.PI) / 180, ((a + 60) * Math.PI) / 180);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1;
      for (let q = 0; q < 4; q++) {
        const ang = ((q * 90 + 45) * Math.PI) / 180;
        ctx.beginPath();
        ctx.moveTo(rcx + Math.cos(ang) * r * 0.55, cy + Math.sin(ang) * r * 0.55);
        ctx.lineTo(rcx + Math.cos(ang) * r * 0.85, cy + Math.sin(ang) * r * 0.85);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      const pulse = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin((now / 1000) * (working ? 2.2 : 0.8));
      const core = r * (0.2 + 0.08 * pulse);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(rcx, cy, core, 0, Math.PI * 2);
      ctx.fill();

      ctx.textBaseline = 'middle';
      let tx = x + 46;

      // Right side: elapsed time and ESC×2 hint while working.
      ctx.font = '12px ui-monospace, "SFMono-Regular", Consolas, monospace';
      let right = x + width - 20;
      const secs = pilotElapsed();
      if (secs > 0) {
        const text = secs.toFixed(1) + 's';
        ctx.fillStyle = '#8b93a1';
        ctx.textAlign = 'right';
        ctx.fillText(text, right, cy);
        ctx.textAlign = 'left';
        right -= ctx.measureText(text).width + 10;
      }
      if (working) {
        const label = stopKeys;
        ctx.font = '9px ui-monospace, "SFMono-Regular", Consolas, monospace';
        const bw = ctx.measureText(label).width + 10;
        const bx = right - bw;
        ctx.strokeStyle = '#343842';
        ctx.lineWidth = 1;
        roundRect(bx, cy - 8, bw, 16, 4);
        ctx.stroke();
        ctx.fillStyle = '#6e7683';
        ctx.textAlign = 'center';
        ctx.fillText(label, bx + bw / 2, cy + 0.5);
        ctx.textAlign = 'left';
        right = bx - 10;
      }

      // Step and status, cut to fit.
      ctx.font = '12px ui-monospace, "SFMono-Regular", Consolas, monospace';
      if (pilot.step) {
        const num = String(pilot.step).padStart(2, '0');
        ctx.fillStyle = color;
        ctx.fillText(num, tx, cy);
        tx += ctx.measureText(num).width + 8;
      }
      let status = String(pilot.status || 'ready');
      const maxWidth = Math.max(20, right - tx - 4);
      while (status.length > 1 && ctx.measureText(status).width > maxWidth) status = status.slice(0, -2) + '…';
      ctx.fillStyle = '#c7ced9';
      ctx.save();
      ctx.beginPath();
      ctx.rect(tx, y, maxWidth + 2, height);
      ctx.clip();
      ctx.fillText(status, tx, cy);
      ctx.restore();

      // Scan line along the bottom while it works.
      if (working) {
        const span = width * 0.22;
        const yLine = y + height - 4;
        const phase = reducedMotion ? 0.5 : ((now / 1000) * 0.63) % 1.3 - 0.15;
        const head = x + phase * width;
        const leftBound = x + height / 2;
        const rightBound = x + width - height / 2;
        for (let i = 0; i < 24; i++) {
          const t = i / 23;
          const segX = head - span * (1 - t);
          if (segX > leftBound && segX < rightBound) {
            ctx.globalAlpha = t * t;
            ctx.fillStyle = color;
            ctx.fillRect(segX, yLine, span / 23 + 1, 1.4);
          }
        }
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }

    function drawTestBanner(box) {
      if (!testMode) return;
      const width = Math.min(460, Math.max(240, box.width - 40));
      const height = 68;
      const x = (box.width - width) / 2;
      const y = here ? 128 : pilot.on ? 64 : 16;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,.5)';
      ctx.shadowBlur = 22;
      ctx.shadowOffsetY = 6;
      ctx.fillStyle = 'rgba(43, 28, 4, .95)';
      roundRect(x, y, width, height, 15);
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      roundRect(x, y, width, height, 15);
      ctx.stroke();
      ctx.fillStyle = '#fde68a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '800 30px ui-monospace, "SFMono-Regular", Consolas, monospace';
      ctx.fillText('TEST', box.width / 2, y + 25);
      ctx.font = '600 11.5px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.fillStyle = '#f8e7b5';
      ctx.fillText('Robin is testing — leave mouse and keyboard', box.width / 2, y + 50);
      ctx.restore();
    }

    function draw(now) {
      if (!canvas.width || !canvas.height) return;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
      const box = setTransform(now);
      ctx.save();
      for (const a of annotations) drawAnnotation(a);
      drawRipples(now);
      ctx.restore();
      if (here) {
        mountCloud();
        const by = squash(now);
        ctx.save();
        ctx.translate(companion.x, companion.y); ctx.scale(by.x, by.y); ctx.translate(-companion.x, -companion.y);
        drawCompanion(now, box);
        ctx.restore();
      } else placeCloud(now, 0, 0, { x: 1, y: 1 }, box);
      ctx.save();
      drawTestBanner(box);
      ctx.restore();
      ctx.save();
      drawPilotPill(box, now);
      ctx.restore();
      ctx.save();
      drawPilotCursor(now, box);
      ctx.restore();
    }

    function tick(now) {
      raf = 0;
      const dt = lastFrame ? clamp(now - lastFrame, 0, 120) : 16;
      lastFrame = now;
      let moving = false;
      if (walk && !paused) {
        const duration = Math.max(1, walk.end - walk.start);
        const t = clamp((now - walk.start) / duration, 0, 1);
        const ease = reducedMotion ? t : t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        companion.x = walk.from.x + (walk.to.x - walk.from.x) * ease;
        companion.y = walk.from.y + (walk.to.y - walk.from.y) * ease;
        if (t >= 1) {
          companion = { x: walk.to.x, y: walk.to.y };
          walk = null;
        } else {
          moving = true;
        }
      }
      // Keep the orb alive even between actions: gentle hover, drifting eyes and a soft lean
      // toward the pointer or Pilot cursor. Reduced motion keeps a single static frame.
      advanceFollow(now, dt);
      const ripplesActive = ripples.some(r => now - r.start < 700);
      const pilotFast = !!pilotFlight || (pilotRipple && now - pilotRipple.start < 480) || pilotTrail.some(item => now - item.at < 650);
      const pilotSlow = pilotWorking();
      const voiceLoop = !paused && !reducedMotion && (voiceState === 'speaking' || voiceState === 'transcribing' || now - voiceAt < 700);
      const busy = !paused && (moving || held || now - bounceAt < 800 || ripplesActive || pilotFast || voiceLoop || pilotSlow);
      const idleLoop = here && !paused && !reducedMotion && !document.hidden;
      const interval = busy ? 16 : 33;
      if (busy || now - lastDraw >= interval) {
        draw(now);
        lastDraw = now;
      }
      if (busy || idleLoop) raf = requestAnimationFrame(tick);
    }

    function wake() {
      if (!raf) raf = requestAnimationFrame(tick);
    }

    function stepWalkPause(now) {
      if (!walk) return;
      if (paused && !walk.pauseAt) walk.pauseAt = now;
      else if (!paused && walk.pauseAt) {
        const delta = now - walk.pauseAt;
        walk.start += delta;
        walk.end += delta;
        walk.pauseAt = null;
      }
    }

    function addSpeech(text, durationMs) {
      const value = String(text ?? '').trim();
      if (!value) return;
      const id = ++speechSeq;
      const duration = clamp(Math.round(Number(durationMs) || 7000), 800, 30000);
      const until = Date.now() + duration;
      speeches.push({ id, text: value.slice(0, 400), until });
      while (speeches.length > 4) speeches.shift();
      setTimeout(() => {
        const before = speeches.length;
        speeches = speeches.filter(item => item.id !== id);
        if (speeches.length !== before) draw(performance.now());
      }, duration + 40);
    }

    function applyInit(init) {
      if (!init || init.kind !== 'overlay') return;
      screen = init.screen || null;
      paused = !!init.paused;
      testMode = !!init.test;
      voiceState = String(init.voice || 'off');
      voiceLevel = clamp(Number(init.level) || 0, 0, 1);
      voiceAt = 0;
      if (init.pointer && typeof init.pointer === 'object' && Number.isFinite(Number(init.pointer.x)) && Number.isFinite(Number(init.pointer.y))) {
        pointer = { ...init.pointer };
        updateGaze(pointer.x, pointer.y, performance.now());
      }
      if (init.companion) companion = { x: Number(init.companion.x) || 0, y: Number(init.companion.y) || 0 };
      here = init.here !== false;
      if (init.pilot && typeof init.pilot === 'object') {
        pilot = {
          on: init.pilot.on !== false, status: String(init.pilot.status || ''),
          step: Number(init.pilot.step) || 0, since: Number(init.pilot.since) || 0,
          took: Number(init.pilot.took) || 0,
        };
      }
      if (init.pilotCursor && typeof init.pilotCursor === 'object') {
        const cursor = init.pilotCursor;
        pilotCursor = {
          ...cursor,
          visualX: Number(cursor.x) || 0,
          visualY: Number(cursor.y) || 0,
          receivedAt: performance.now(),
        };
      }
      annotations = Array.isArray(init.annotations) ? init.annotations.slice() : [];
      for (const item of Array.isArray(init.speech) ? init.speech : []) addSpeech(item.text, item.durationMs);
      resize();
      if (!paused && !reducedMotion) { lastFrame = 0; wake(); }
    }

    function onEvent(event) {
      if (!event || typeof event !== 'object') return;
      switch (event.type) {
        case 'status':
          paused = !!event.paused;
          stepWalkPause(performance.now());
          if (!paused && !reducedMotion) { lastFrame = 0; wake(); } else draw(performance.now());
          break;
        case 'pointer': {
          if (!event.screen || !screen || event.screen !== screen.name) break;
          const px = Number(event.x), py = Number(event.y);
          if (!Number.isFinite(px) || !Number.isFinite(py)) break;
          pointer = { ...event };
          updateGaze(px, py, performance.now());
          if (!reducedMotion) wake(); else draw(performance.now());
          break;
        }
        case 'pilot':
          pilotAt = performance.now();
          pilot = {
            on: event.on !== false, status: String(event.status || ''),
            step: Number(event.step) || 0, since: Number(event.since) || 0,
            took: Number(event.took) || 0,
          };
          if (!pilot.on) {
            pilotCursor = null;
            pilotTrail = [];
            pilotFlight = null;
            pilotRipple = null;
            clearTimeout(pilotLingerTimer);
            draw(performance.now());
          } else if (pilotWorking() || pilotCursor) {
            wake();
          } else {
            draw(performance.now());
          }
          break;
        case 'pilotCursor': {
          if (event.screen && screen && event.screen !== screen.name) break;
          const gx = Number(event.x), gy = Number(event.y);
          if (screen && !event.screen && !pointOnThisScreen(gx, gy)) break;
          const now = performance.now();
          updateGaze(gx - (screen?.x || 0), gy - (screen?.y || 0), now);
          const prev = pilotCursor
            ? { x: Number(pilotCursor.visualX ?? pilotCursor.x) || 0, y: Number(pilotCursor.visualY ?? pilotCursor.y) || 0 }
            : null;
          const next = {
            ...event,
            x: gx, y: gy,
            visualX: gx, visualY: gy,
            receivedAt: now,
          };
          if (prev && Math.hypot(gx - prev.x, gy - prev.y) > 2) pilotTrail.push({ x: prev.x, y: prev.y, at: now });
          while (pilotTrail.length > 14) pilotTrail.shift();
          pilotCursor = next;
          if (reducedMotion || !prev || Math.hypot(gx - prev.x, gy - prev.y) <= 2) {
            pilotFlight = null;
          } else {
            const dist = Math.hypot(gx - prev.x, gy - prev.y);
            pilotFlight = { from: prev, to: { x: gx, y: gy }, start: now, end: now + clamp(dist * 0.55, 180, 520) };
          }
          if (event.state === 'click') pilotRipple = { x: gx, y: gy, start: now };
          clearTimeout(pilotLingerTimer);
          const linger = Number(event.linger) || 0;
          if (linger > 0 && !CURSOR_ACTIVE.has(String(event.state || 'idle'))) {
            pilotLingerTimer = setTimeout(() => { draw(performance.now()); }, linger + 60);
          }
          if (pilotWorking() || pilotFlight || event.state === 'click') wake(); else draw(now);
          break;
        }
        case 'voice':
          voiceState = String(event.state || 'off');
          if (!['listening', 'speaking', 'transcribing', 'microphone'].includes(voiceState)) voiceLevel = 0;
          if (!paused && !reducedMotion) wake(); else draw(performance.now());
          break;
        case 'level':
          voiceLevel = clamp(Number(event.value) || 0, 0, 1);
          voiceAt = performance.now();
          if (voiceLevel > .12) loudAt = voiceAt;
          cloud?.level(voiceLevel);
          if (!paused && !reducedMotion) wake(); else draw(voiceAt);
          break;
        case 'walk': {
          if (event.screen && screen && event.screen !== screen.name) return;
          const from = event.from || companion;
          const to = event.to || companion;
          if (event.speech?.text) addSpeech(event.speech.text, event.speech.durationMs);
          if (paused || reducedMotion) {
            companion = { x: to.x, y: to.y };
            walk = null;
            draw(performance.now());
          } else {
            walk = { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, start: performance.now(), end: performance.now() + clamp(Number(event.durationMs) || 600, 120, 12000), pauseAt: 0 };
            wake();
          }
          break;
        }
        case 'here': {
          clearTimeout(hereTimer);
          held = false;
          const still = paused || reducedMotion;
          const slide = (from, to, ms) => { walk = { from, to, start: performance.now(), end: performance.now() + ms, pauseAt: 0 }; companion = { ...from }; };
          if (!event.on) {
            if (event.exit && !still && here) {
              slide({ ...companion }, event.exit, event.durationMs);
              hereTimer = setTimeout(() => { here = false; walk = null; speeches = []; draw(performance.now()); }, event.durationMs);
            } else { here = false; walk = null; speeches = []; }
          } else {
            walk = null;
            if (event.enter && !still) {
              here = false;
              hereTimer = setTimeout(() => {
                here = true;
                slide(event.enter, event.to, event.durationMs);
                hereTimer = setTimeout(() => { bounceAt = performance.now(); if (event.say) addSpeech(event.say, 1600); wake(); }, event.durationMs);
                wake();
              }, event.delayMs);
            } else { here = true; companion = { ...event.to }; }
          }
          draw(performance.now());
          if (!still) wake();
          break;
        }
        case 'drag':
          clearTimeout(hereTimer);
          here = true; walk = null;
          stretch = { x: stretch.x * .6 + (event.x - companion.x), y: stretch.y * .6 + (event.y - companion.y) };
          companion = { x: event.x, y: event.y };
          if (held && !event.held) { bounceAt = performance.now(); stretch = { x: 0, y: 0 }; }
          held = !!event.held;
          draw(performance.now());
          if (!paused && !reducedMotion) wake();
          break;
        case 'say':
          if (event.screen && screen && event.screen !== screen.name) return;
          addSpeech(event.text, event.durationMs);
          draw(performance.now());
          break;
        case 'annotate':
          if (event.annotation && (!screen || event.annotation.screen === screen.name)) {
            annotations.push({ ...event.annotation });
            while (annotations.length > 50) annotations.shift();
            draw(performance.now());
          }
          break;
        case 'clear': {
          if (event.screen && screen && event.screen !== screen.name) return;
          if (event.scope !== 'speech') annotations = [];
          if (event.scope !== 'annotations') speeches = [];
          draw(performance.now());
          break;
        }
        case 'action': {
          if (event.point && screen && event.point.screen !== screen.name) return;
          const at = event.point ? { x: event.point.x, y: event.point.y } : { x: companion.x + follow.x, y: companion.y + follow.y + 10 };
          ripples.push({ x: at.x, y: at.y, start: performance.now(), color: event.method === 'type' || event.method === 'key' ? '#a5b4fc' : '#7dd3fc' });
          if (reducedMotion) draw(performance.now()); else wake();
          break;
        }
        default:
          break;
      }
    }

    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      lastFrame = 0;
      if (!paused && !reducedMotion) wake(); else draw(performance.now());
    });
    if (api?.event) api.event(onEvent);
    resize();
    Promise.resolve(api?.init?.()).then(applyInit).catch(() => {});
  }

  /* ------------------------------- bar ------------------------------- */

  function startBar() {
    document.body.dataset.dive = 'bar';
    const bar = $('diveBar');
    const dot = $('diveDot');
    const screenNames = $('screenNames');
    const voiceState = $('voiceState');
    const voiceLabel = $('voiceLabel');
    const pauseBtn = $('pauseBtn');
    const stopBtn = $('stopBtn');
    const testBadge = $('testBadge');
    const takeoverBtn = $('takeoverBtn');
    const heardRow = $('heardRow');
    const heardText = $('heardText');
    const captionRow = $('captionRow');
    const captionText = $('captionText');
    const notice = $('barNotice');
    const permissionCard = $('permissionCard');
    const approvalCard = $('approvalCard');
    const pilotRow = $('pilotRow');
    const pilotState = $('pilotState');
    const pilotStep = $('pilotStep');
    const pilotTime = $('pilotTime');
    const pilotAction = $('pilotAction');
    const details = $('diveDetails');

    if (!bar) return;
    bar.hidden = false;
    bar.dataset.collapsed = 'true';
    if (details) details.dataset.collapsed = 'true';

    let paused = false;
    let testMode = false;
    let screens = [];
    let permission = null;
    let approval = null;
    let stopped = false;
    let resizeQueued = false;
    let lastHeight = 0;
    let pilot = { on: false, status: '', step: 0, since: 0, took: 0 };
    let pilotLog = [];
    let pilotTickTimer = 0;
    let hovered = false;
    let focusWithin = false;
    let collapsed = true;
    let idle = false;
    let activityUntil = 0;
    let hudTimer = 0;
    let idleTimer = 0;
    let currentVoice = 'off';
    const DETAIL_MS = 5200;
    const IDLE_MS = 3600;

    function pilotMood() {
      const status = String(pilot.status || '');
      if (status === 'done') return 'done';
      if (status === 'stopped' || status === 'error' || status.startsWith('waiting') || status === 'confirming') return 'halt';
      if (!status || status === 'ready') return 'ready';
      return 'busy';
    }

    function pilotWorking() {
      return !!pilot.on && !paused && pilotMood() === 'busy';
    }

    function attentionNeeded() {
      if (permission || approval || paused || testMode) return true;
      if (!pilot.on) return false;
      const status = String(pilot.status || '');
      return pilotMood() === 'busy' || status.startsWith('waiting') || status === 'confirming';
    }

    function syncHud() {
      if (!bar) return;
      const attention = attentionNeeded();
      const expanded = attention || hovered || focusWithin || Date.now() < activityUntil;
      const nextCollapsed = !expanded;
      if (nextCollapsed !== collapsed) {
        collapsed = nextCollapsed;
        bar.dataset.collapsed = String(collapsed);
        if (details) details.dataset.collapsed = String(collapsed);
        resizeSoon();
      }
      if (!collapsed) {
        if (idle) {
          idle = false;
          document.body.dataset.idle = 'false';
        }
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
        if (hudTimer) { clearTimeout(hudTimer); hudTimer = 0; }
        if (!attention && !hovered && !focusWithin) {
          hudTimer = setTimeout(() => {
            hudTimer = 0;
            syncHud();
          }, Math.max(40, activityUntil - Date.now() + 20));
        }
      } else {
        if (hudTimer) { clearTimeout(hudTimer); hudTimer = 0; }
        if (!idle && !idleTimer) {
          idleTimer = setTimeout(() => {
            idleTimer = 0;
            if (collapsed && !hovered && !focusWithin && !attentionNeeded()) {
              idle = true;
              document.body.dataset.idle = 'true';
            }
          }, IDLE_MS);
        }
      }
    }

    function noteActivity(ms = DETAIL_MS) {
      activityUntil = Math.max(activityUntil, Date.now() + ms);
      if (idle) {
        idle = false;
        document.body.dataset.idle = 'false';
      }
      syncHud();
    }

    function stopPilotClock() {
      if (!pilotTickTimer) return;
      clearInterval(pilotTickTimer);
      pilotTickTimer = 0;
    }

    function paintPilotTime() {
      if (!pilotRow || !pilotTime) return;
      if (!pilot.on) {
        pilotTime.textContent = '';
        stopPilotClock();
        return;
      }
      const working = pilotWorking();
      const secs = working && pilot.since > 0
        ? Math.max(0, (Date.now() - pilot.since) / 1000)
        : Math.max(0, (Number(pilot.took) || 0) / 1000);
      pilotTime.textContent = secs > 0 ? secs.toFixed(1) + 's' : '';
      if (working && !pilotTickTimer) pilotTickTimer = setInterval(paintPilotTime, 250);
      if (!working) stopPilotClock();
    }

    function setPilot(next) {
      if (!next || typeof next !== 'object' || !pilotRow) return;
      pilot = {
        on: next.on !== false,
        status: String(next.status || ''),
        step: Number(next.step) || 0,
        since: Number(next.since) || 0,
        took: Number(next.took) || 0,
      };
      pilotRow.hidden = !pilot.on;
      if (!pilot.on) {
        stopPilotClock();
        if (pilotAction) pilotAction.textContent = '';
        resizeSoon();
        syncHud();
        return;
      }
      pilotRow.dataset.mood = pilotMood();
      if (pilotState) pilotState.textContent = pilot.status || 'ready';
      if (pilotStep) pilotStep.textContent = pilot.step ? String(pilot.step).padStart(2, '0') : '';
      paintPilotTime();
      resizeSoon();
      syncHud();
    }

    function setPilotAction(verb, label) {
      if (!pilotAction) return;
      const text = [verb, label].filter(Boolean).join(' ');
      if (text) pilotAction.textContent = text;
    }

    function setPilotLog(log) {
      if (Array.isArray(log)) pilotLog = log.slice(-20);
      if (!pilotRow) return;
      pilotRow.title = pilotLog
        .map(item => String(item?.line || '') + (item?.result ? ' → ' + String(item.result) : ''))
        .filter(Boolean)
        .join('\n');
    }

    function resizeSoon() {
      if (resizeQueued) return;
      resizeQueued = true;
      requestAnimationFrame(() => {
        resizeQueued = false;
        if (!bar || bar.hidden) return;
        const height = Math.min(460, Math.max(88, Math.ceil(bar.getBoundingClientRect().height)));
        if (height !== lastHeight) {
          lastHeight = height;
          api?.resize?.(height);
        }
      });
    }

    function showNotice(text) {
      if (!notice) return;
      notice.textContent = text || '';
      notice.hidden = !text;
      if (text) noteActivity(6500);
      resizeSoon();
    }

    function paintDisabled() {
      pauseBtn.disabled = stopped;
      stopBtn.disabled = stopped;
      if (takeoverBtn) takeoverBtn.disabled = stopped;
    }

    function applyState(state) {
      if (!state || typeof state !== 'object') return;
      if (typeof state.paused === 'boolean') paused = state.paused;
      if (typeof state.test === 'boolean') testMode = state.test;
      else if (state.source === 'test') testMode = true;
      if (Array.isArray(state.screens)) screens = state.screens;
      if (state.pilot && typeof state.pilot === 'object') setPilot(state.pilot);
      document.body.dataset.paused = String(paused);
      document.body.dataset.test = String(testMode);
      if (testBadge) testBadge.hidden = !testMode;
      if (takeoverBtn) {
        takeoverBtn.textContent = testMode ? "I'm using the device now — Cancel test" : "I'm using the device now";
        takeoverBtn.title = testMode
          ? 'Cancel the test and stop Robin immediately — you are using the device now'
          : 'Stop Robin immediately — you are using the device now';
      }
      if (screens.length) {
        screenNames.textContent = state.on ? `Screen ${state.on.number} · ${state.on.screen}` : screens.map(item => item.name).join(' + ');
        screenNames.title = screens.map(item => item.label || `${item.name} · ${item.width}×${item.height} at ${item.x},${item.y}`).join('\n');
      }
      pauseBtn.textContent = paused ? 'Resume' : 'Pause';
      pauseBtn.title = paused ? 'Resume Dive' : 'Pause Dive (Robin cannot see or act while paused)';
      paintDisabled();
      resizeSoon();
      syncHud();
    }

    function setVoice(state, muted) {
      const value = String(state || 'off');
      currentVoice = value;
      voiceState.dataset.state = value;
      const labels = {
        ready: muted ? 'Mic off' : 'Listening',
        microphone: 'Microphone',
        listening: 'Listening',
        transcribing: 'Understanding',
        speaking: 'Speaking',
        starting: 'Starting',
        muted: 'Mic off',
        off: 'Voice off',
        failed: 'Voice error',
      };
      voiceLabel.textContent = labels[value] || value;
      // Robin itself shows listening and speaking; words are for a voice that is not working.
      voiceState.hidden = !(muted || ['muted', 'off', 'failed'].includes(value));
    }

    function setCaption(text) {
      const value = String(text ?? '');
      captionText.textContent = value;
      captionRow.hidden = !value;
      if (value) captionRow.scrollTop = captionRow.scrollHeight;
      if (value) noteActivity(7000);
      resizeSoon();
    }

    function setHeard(text) {
      const value = String(text ?? '');
      heardText.textContent = value;
      heardRow.hidden = !value;
      if (value) noteActivity(6000);
      resizeSoon();
    }

    function renderPermission(request) {
      permission = request || null;
      permissionCard.replaceChildren();
      permissionCard.hidden = !permission;
      if (permission) noteActivity(8000);
      resizeSoon();
      syncHud();
      if (!permission) return;
      const add = (tag, text, className) => {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        if (className) node.className = className;
        permissionCard.append(node);
        return node;
      };
      add('small', 'ROBIN / PERMISSION', 'eyebrow');
      add('h2', permission.title || 'Allow this action?');
      if (permission.detail) add('pre', permission.detail);
      if (permission.explanation) add('p', permission.explanation);
      if (permission.remember) add('p', 'Always allow covers all requests for this operation, with any parameters. ' + permission.remember);
      let choice = 0;
      let confirmButton = null;
      let decided = false;
      const disableAll = () => {
        for (const control of permissionCard.querySelectorAll('button,input')) control.disabled = true;
      };
      if (Array.isArray(permission.images) && permission.images.length) {
        const wrap = add('div', null, 'prompt-images');
        const preview = document.createElement('img');
        preview.alt = 'Selected screen preview';
        preview.src = permission.images[0];
        wrap.append(preview);
        if (permission.images.length > 1) {
          choice = [0];
          const labels = Array.isArray(permission.labels) ? permission.labels : [];
          const picker = document.createElement('div');
          picker.className = 'screen-picker';
          const boxes = permission.images.map((_, index) => {
            const row = document.createElement('label');
            row.className = 'screen-choice';
            const boxEl = document.createElement('input');
            boxEl.type = 'checkbox';
            boxEl.checked = index === 0;
            const text = document.createElement('span');
            text.textContent = labels[index] || `Screen ${index + 1}`;
            row.append(boxEl, text);
            picker.append(row);
            boxEl.onchange = () => {
              const picked = boxes.map((box, i) => box.checked ? i : -1).filter(i => i >= 0);
              choice = picked;
              if (confirmButton) confirmButton.disabled = decided || !picked.length;
              if (picked.length) preview.src = permission.images[picked[0]];
            };
            return boxEl;
          });
          wrap.append(picker);
        } else if (permission.labels?.[0]) {
          add('p', permission.labels[0], 'screen-caption');
        }
      }
      const row = add('div', null, 'prompt-buttons');
      const decide = (allow, always = false) => {
        if (decided) return;
        decided = true;
        disableAll();
        Promise.resolve(api?.permissionDecision?.(permission.id, allow, choice, always)).catch(error => {
          showNotice(String(error?.message || error || 'Could not send decision.'));
          decided = false;
          for (const control of permissionCard.querySelectorAll('button,input')) control.disabled = false;
          if (confirmButton) confirmButton.disabled = Array.isArray(choice) && !choice.length;
        });
      };
      const deny = document.createElement('button');
      deny.type = 'button';
      deny.textContent = 'Deny';
      deny.onclick = () => decide(false);
      confirmButton = document.createElement('button');
      confirmButton.type = 'button';
      confirmButton.className = 'primary';
      confirmButton.textContent = permission.confirm || 'Allow once';
      confirmButton.onclick = () => decide(true);
      if (Array.isArray(choice) && !choice.length) confirmButton.disabled = true;
      row.append(deny, confirmButton);
      if (permission.remember) {
        const always = document.createElement('button');
        always.type = 'button';
        always.textContent = 'Always allow';
        always.onclick = () => decide(true, true);
        row.append(always);
      }
      if (Array.isArray(permission.images) && permission.images.length && permission.images.length > 1) {
        // Keep the confirm button optional state in sync with checkboxes after creation.
        for (const boxEl of permissionCard.querySelectorAll('.screen-choice input')) {
          boxEl.addEventListener('change', () => {
            if (!decided) confirmButton.disabled = !permissionCard.querySelector('.screen-choice input:checked');
          });
        }
      }
    }

    function renderApproval(request) {
      approval = request || null;
      approvalCard.replaceChildren();
      approvalCard.hidden = !approval;
      if (approval) noteActivity(8000);
      resizeSoon();
      syncHud();
      if (!approval) return;
      const add = (tag, text, className) => {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        if (className) node.className = className;
        approvalCard.append(node);
        return node;
      };
      add('small', 'APPROVAL NEEDED', 'eyebrow');
      add('h2', approval.name || 'Approve this action?');
      if (approval.detail) add('pre', approval.detail);
      if (approval.risk) add('p', approval.risk);
      const row = add('div', null, 'prompt-buttons');
      let decided = false;
      const decide = (allow, always = false) => {
        if (decided) return;
        decided = true;
        for (const control of approvalCard.querySelectorAll('button')) control.disabled = true;
        Promise.resolve(api?.approvalDecision?.(approval.id, allow, always)).catch(error => {
          showNotice(String(error?.message || error || 'Could not send decision.'));
          decided = false;
          for (const control of approvalCard.querySelectorAll('button')) control.disabled = false;
        });
      };
      const deny = document.createElement('button');
      deny.type = 'button';
      deny.textContent = 'Deny';
      deny.onclick = () => decide(false);
      const allow = document.createElement('button');
      allow.type = 'button';
      allow.className = 'primary';
      allow.textContent = 'Allow once';
      allow.onclick = () => decide(true);
      row.append(deny, allow);
      if (approval.canRemember) {
        const always = document.createElement('button');
        always.type = 'button';
        always.textContent = 'Always allow';
        always.onclick = () => decide(true, true);
        row.append(always);
      }
    }

    function onEvent(event) {
      if (!event || typeof event !== 'object') return;
      switch (event.type) {
        case 'state': applyState(event); break;
        case 'permission': renderPermission(event.request); break;
        case 'approval': renderApproval(event.request); break;
        case 'caption': setCaption(event.text); break;
        case 'heard': setHeard(event.text); break;
        case 'voice':
          if (['speaking', 'transcribing', 'listening', 'microphone', 'starting'].includes(event.state)) noteActivity(3600);
          setVoice(event.state, event.muted);
          break;
        case 'pilot':
          if (event.on !== false && (event.status === 'done' || event.status === 'stopped' || event.status === 'error')) noteActivity(6500);
          setPilot(event);
          break;
        case 'pilotCursor':
          if (event.label || event.verb) noteActivity(2600);
          setPilotAction(event.verb, event.label);
          break;
        case 'pilotSay': if (event.text) setCaption(event.text); break;
        case 'stopped':
          stopped = true;
          paintDisabled();
          break;
        default: break;
      }
    }

    function applyInit(init) {
      if (!init || init.kind !== 'bar') return;
      applyState(init.state);
      setVoice(init.voice, false);
      setCaption(init.caption);
      setHeard(init.heard);
      renderPermission(init.permission);
      renderApproval(init.approval);
      setPilot(init.pilot);
      setPilotLog(init.pilotLog);
      resizeSoon();
      syncHud();
      setTimeout(() => {
        if (paused) pauseBtn.focus?.();
      }, 40);
    }

    pauseBtn.addEventListener('click', async () => {
      pauseBtn.disabled = true;
      showNotice('');
      try {
        const result = await Promise.resolve(paused ? api?.resume?.() : api?.pause?.());
        if (result?.error) showNotice(result.error);
        else if (result) applyState(result);
      } catch (error) {
        showNotice(String(error?.message || error || 'Could not change pause state.'));
      } finally {
        pauseBtn.disabled = stopped;
      }
    });

    stopBtn.addEventListener('click', async () => {
      if (stopped) return;
      stopped = true;
      paintDisabled();
      try {
        await Promise.resolve(api?.stop?.());
      } catch (error) {
        showNotice(String(error?.message || error || 'Could not stop Dive.'));
        stopped = false;
        paintDisabled();
      }
    });

    takeoverBtn?.addEventListener('click', async () => {
      if (stopped) return;
      stopped = true;
      paintDisabled();
      try {
        await Promise.resolve(api?.takeover?.());
      } catch (error) {
        showNotice(String(error?.message || error || 'Could not cancel Dive.'));
        stopped = false;
        paintDisabled();
      }
    });

    let lastEscape = 0;
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.repeat) return;
      const now = Date.now();
      if (now - lastEscape < 650) {
        lastEscape = 0;
        stopBtn.click();
      } else {
        lastEscape = now;
      }
    }, true);

    bar.addEventListener('pointerenter', () => { hovered = true; syncHud(); });
    bar.addEventListener('pointerleave', () => { hovered = false; syncHud(); });
    bar.addEventListener('pointerdown', () => noteActivity());
    bar.addEventListener('focusin', () => { focusWithin = true; syncHud(); });
    bar.addEventListener('focusout', () => {
      setTimeout(() => {
        focusWithin = !!(document.activeElement && bar.contains?.(document.activeElement));
        syncHud();
      }, 0);
    });
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(resizeSoon);
      observer.observe(bar);
    }
    if (api?.event) api.event(onEvent);
    resizeSoon();
    Promise.resolve(api?.init?.()).then(applyInit).catch(() => showNotice('Dive is unavailable.'));
  }
})();
