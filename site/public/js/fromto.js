/* Cover: from coding harness to robot-using harness.
   Act 1: in a coding harness the agent stacks up general-purpose plumbing (grey) under its
   task code (black); the harness band below holds only a shell and a file reader.
   Act 2: the next episode starts and the grey stack is rebuilt from nothing.
   Act 3: the grey blocks sink into the harness band and turn blue; the agent keeps the task.
   One periodic picture: the same t always draws the same frame. */
(function () {
  'use strict';
  var T = 15;
  window.T = T;
  var W = 1920, H = 1000;
  var STILL_T = 12.6;

  var GEN = ['read the client', 'camera plumbing', 'pixels to 3D', 'kinematics', 'motion check', 'hold the arm', 'decide when to stop'];
  var GEN_TO = ['saved views', 'camera + calibration', 'spatial tools', 'kinematics', 'motion receipts', 'controller', 'stop check'];
  var TASK = ['where each bowl goes', 'pick, lift, place'];
  var BASE = ['shell', 'file reader'];

  var COL_X = 250, BW = 560, BH = 72, GAP = 14;        // the agent's column
  var BAND_Y = 790, BAND_H = 150;                       // the harness band
  var SLOT_W = 196, SLOT_GAP = 14, SLOT_X0 = 150, SB_H = 66;

  function tok(cs, n) { return cs.getPropertyValue(n).trim(); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function ease(u) { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); }
  function lerp(a, b, u) { return a + (b - a) * u; }
  function font(size, weight, mono) {
    var cs = getComputedStyle(document.documentElement);
    var fam = tok(cs, mono ? '--font-mono' : '--font-sans') || (mono ? 'monospace' : 'sans-serif');
    return (weight || 400) + ' ' + size + 'px ' + fam;
  }
  function rrect(ctx, x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function mix(a, b, u) {                                 // blend two css colours via canvas
    if (u <= 0) return a; if (u >= 1) return b;
    return 'color-mix(in srgb, ' + a + ' ' + Math.round((1 - u) * 100) + '%, ' + b + ')';
  }
  function block(ctx, x, y, w, h, fill, text, textCol, alpha, size) {
    if (alpha <= 0) return;
    ctx.globalAlpha = alpha; ctx.fillStyle = fill; rrect(ctx, x, y, w, h, 12); ctx.fill();
    ctx.fillStyle = textCol; ctx.font = font(size || 27, 600); ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    ctx.fillText(text, x + w / 2, y + h / 2 + 1); ctx.globalAlpha = 1;
  }
  /* stack slot i (0 = bottom) in the agent's column, above the band */
  function stackY(i) { return BAND_Y - 28 - (i + 1) * (BH + GAP) + GAP; }
  function slotX(i) { return SLOT_X0 + i * (SLOT_W + SLOT_GAP); }

  function render(ctx, t) {
    var cs = getComputedStyle(document.documentElement);
    var C = { paper: tok(cs, '--surface') || '#fff', ink: tok(cs, '--ink') || '#26272b', ink2: tok(cs, '--ink-2') || '#52525b',
              ink3: tok(cs, '--ink-3') || '#8a8a93', rule: tok(cs, '--rule') || '#e4e4e7', band: tok(cs, '--band') || 'rgba(0,0,0,0.06)',
              grey: tok(cs, '--rule-strong') || '#d4d4d8', blue: tok(cs, '--h-sky') || '#3b8fc4', blueInk: tok(cs, '--h-sky-ink') || '#2a6a93',
              blueWash: tok(cs, '--h-sky-wash') || '#eef5fa', coral: tok(cs, '--h-coral') || '#d9736c' };
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    var k = ctx.canvas.width / W; ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.fillStyle = C.paper; ctx.fillRect(0, 0, W, H);

    /* global fade so the loop wraps without a seam */
    var wrap = Math.min(1, t / 0.5, (T - t) / 0.6);
    ctx.globalAlpha = 1;

    /* --- timeline --- */
    var A1 = 0.3, STEP1 = 0.5;              // act 1: blocks appear
    var CLEAR = 4.9, REGROW = 5.6, STEP2 = 0.24; // act 2: cleared and rebuilt
    var SINK = 8.0, STEP3 = 0.42, DUR3 = 0.9;    // act 3: blocks sink into the band
    var toAct3 = ease((t - SINK + 0.2) / 0.8);  // heading and line

    /* heading */
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    ctx.font = font(44, 800);
    var hx = COL_X, hy = 120;
    ctx.globalAlpha = wrap;
    ctx.fillStyle = C.ink; ctx.fillText('From', hx, hy);
    var wFrom = ctx.measureText('From ').width;
    ctx.fillStyle = C.ink3; ctx.fillText('coding harness', hx + wFrom, hy);
    var wOld = ctx.measureText('coding harness').width;
    if (toAct3 > 0) {                                        // strike the old, bring in the new
      ctx.strokeStyle = C.coral; ctx.lineWidth = 5; ctx.beginPath();
      ctx.moveTo(hx + wFrom, hy - 14); ctx.lineTo(hx + wFrom + wOld * toAct3, hy - 14); ctx.stroke();
      ctx.globalAlpha = wrap * toAct3; ctx.fillStyle = C.ink;
      ctx.fillText('to robot-using harness', hx + wFrom + wOld + 28, hy);
    }
    /* episode counter */
    ctx.globalAlpha = wrap * (1 - toAct3); ctx.font = font(26, 500, true); ctx.fillStyle = C.ink3; ctx.textAlign = 'right';
    ctx.fillText(t < CLEAR ? 'episode 1' : 'episode 2', W - 150, hy);
    ctx.textAlign = 'left';

    /* harness band */
    ctx.globalAlpha = wrap; ctx.fillStyle = C.band; rrect(ctx, 120, BAND_Y, W - 240, BAND_H, 18); ctx.fill();
    ctx.font = font(24, 700); ctx.fillStyle = mix(C.ink3, C.blueInk, toAct3);
    ctx.fillText('HARNESS PROVIDES', 150, BAND_Y + BAND_H + 44);
    ctx.fillStyle = C.ink3; ctx.font = font(24, 700);
    ctx.fillText('AGENT WRITES', COL_X, stackY(8) - 10 + (1 - toAct3) * 0 );

    /* base tools in the band */
    for (var b = 0; b < BASE.length; b++) {
      var bx = slotX(b), by = BAND_Y + (BAND_H - SB_H) / 2;
      block(ctx, bx, by, SLOT_W, SB_H, mix(C.grey, C.blue, toAct3), BASE[b], mix(C.ink2, C.paper, toAct3), wrap, 25);
    }

    /* the dividing line, act 3 */
    if (toAct3 > 0) {
      ctx.globalAlpha = wrap * toAct3; ctx.strokeStyle = C.coral; ctx.lineWidth = 4; ctx.setLineDash([14, 12]);
      ctx.beginPath(); ctx.moveTo(120, BAND_Y - 14); ctx.lineTo(120 + (W - 240) * toAct3, BAND_Y - 14); ctx.stroke(); ctx.setLineDash([]);
    }

    /* generic blocks */
    var n = GEN.length;
    for (var i = 0; i < n; i++) {
      var alpha, u, x, y, w, h, fill, tcol, label;
      var tIn1 = A1 + i * STEP1, tIn2 = REGROW + i * STEP2, tSink = SINK + i * STEP3;
      if (t < CLEAR) alpha = ease((t - tIn1) / 0.35);
      else if (t < REGROW) alpha = 1 - ease((t - CLEAR) / 0.45);
      else alpha = ease((t - tIn2) / 0.3);
      var s = ease((t - tSink) / DUR3);                        // 0 in the column, 1 in the band
      var sx = COL_X, sy = stackY(i), ex = slotX(i + BASE.length), ey = BAND_Y + (BAND_H - SB_H) / 2;
      x = lerp(sx, ex, s); y = lerp(sy, ey, s) - Math.sin(Math.PI * s) * 60;
      w = lerp(BW, SLOT_W, s); h = lerp(BH, SB_H, s);
      fill = mix(C.grey, C.blue, s); tcol = mix(C.ink2, C.paper, s);
      label = s < 0.5 ? GEN[i] : GEN_TO[i];
      block(ctx, x, y, w, h, fill, label, tcol, alpha * wrap, lerp(27, 24, s));
    }

    /* task blocks: black, stay with the agent; settle onto the band once the column empties */
    var settle = ease((t - (SINK + n * STEP3 - 0.6)) / 1.0);
    for (var j = 0; j < TASK.length; j++) {
      var a2 = ease((t - 0.05 - j * 0.15) / 0.3);
      if (t >= CLEAR && t < REGROW) a2 = Math.max(a2 * (1 - 0.5 * ease((t - CLEAR) / 0.45)), 0.5);
      var yTop = stackY(n + j), yLow = stackY(j);
      block(ctx, COL_X, lerp(yTop, yLow, settle), BW, BH, C.ink, TASK[j], C.paper, a2 * wrap, 27);
    }

    /* side note, right column */
    ctx.globalAlpha = wrap; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    var nx = 1060, ny = 330;
    ctx.font = font(30, 500); ctx.fillStyle = C.ink2;
    var note;
    if (t < CLEAR) note = ['Asked to stack bowls, the agent', 'writes two kinds of software.'];
    else if (t < SINK) note = ['The next task starts.', 'It writes the grey ones again.'];
    else note = ['The grey ones were never about', 'bowls. They move into the harness.'];
    var na = t < CLEAR ? ease((t - 1.2) / 0.5) : t < SINK ? ease((t - CLEAR) / 0.5) * (1 - ease((t - SINK + 0.4) / 0.4)) : ease((t - SINK - 0.2) / 0.5);
    ctx.globalAlpha = wrap * na;
    ctx.fillText(note[0], nx, ny); ctx.fillText(note[1], nx, ny + 44);
    ctx.globalAlpha = 1;
  }

  function init(canvas) {
    var ctx = canvas.getContext('2d'), wrapEl = canvas.parentElement;
    var btn = wrapEl && wrapEl.querySelector('.motion-toggle');
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    var paused = false, onScreen = true, raf = 0, base = 0, tNow = 0;
    function size() {
      var dpr = Math.min(2, window.devicePixelRatio || 1), w = canvas.clientWidth || W;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(w * H / W * dpr);
    }
    function still() { render(ctx, reduced.matches ? STILL_T : tNow); }
    function running() { return !paused && onScreen && !document.hidden && !reduced.matches; }
    function frame(now) {
      raf = 0;
      if (!canvas.isConnected) { cleanup(); return; }
      tNow = ((now - base) / 1000) % T; render(ctx, tNow);
      if (running()) raf = requestAnimationFrame(frame);
    }
    function sync() {
      if (running() && !raf) { base = performance.now() - tNow * 1000; raf = requestAnimationFrame(frame); }
      else if (!running() && raf) { cancelAnimationFrame(raf); raf = 0; }
      if (!running()) still();
      if (btn) { btn.setAttribute('aria-pressed', String(paused)); btn.hidden = reduced.matches; }
    }
    function toggle() { paused = !paused; sync(); }
    var ro = new ResizeObserver(function () { size(); still(); });
    var io = new IntersectionObserver(function (es) { onScreen = es[0].isIntersecting; sync(); });
    function onVis() { sync(); }
    function onKey(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }
    function cleanup() { ro.disconnect(); io.disconnect(); document.removeEventListener('visibilitychange', onVis);
      if (reduced.removeEventListener) reduced.removeEventListener('change', sync); }
    ro.observe(canvas); io.observe(canvas);
    document.addEventListener('visibilitychange', onVis);
    if (reduced.addEventListener) reduced.addEventListener('change', sync);
    canvas.addEventListener('click', toggle); canvas.addEventListener('keydown', onKey);
    if (btn) btn.addEventListener('click', toggle);
    size(); sync();
  }
  function start() { document.querySelectorAll('canvas[data-director="fromto"]').forEach(init); }
  var ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  ready.then(start, start);
  window.RoboPiFromTo = { render: render, T: T, W: W, H: H };
})();
