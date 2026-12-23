/* Figure: a proposed check before release. Side view of a board held above two pillars.
   1 the model measures the overlap at both ends (the right end is barely supported),
   2 the controller shifts the board right, 3 the model checks again, 4 the gripper releases.
   Illustrative geometry. One loop of T seconds; everything returns to its start at T. */
(function () {
  'use strict';
  var T = 9; window.T = T;
  var W = 1200, H = 440, STILL_T = 2.0;
  var STEPS = [['Measure both ends', 'model'], ['Shift right', 'fast'], ['Check again', 'model'], ['Release', 'ink']];
  var PL = { x: 250, w: 80 }, PR = { x: 640, w: 80 }, BOARD = 420, BH = 26, GROUND = 380, PH = 120, BX0 = 234, DX = 56, MIN = 30;
  function tok(cs, n) { return cs.getPropertyValue(n).trim(); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function ease(u) { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); }
  function seg(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }
  function font(size, w, fam) { return (w || 400) + ' ' + size + 'px ' + fam; }
  function rr(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function overlap(bx, p) { return Math.max(0, Math.min(bx + BOARD, p.x + p.w) - Math.max(bx, p.x)); }
  function render(ctx, t) {
    var cs = getComputedStyle(document.documentElement), fam = tok(cs, '--font-sans') || 'sans-serif';
    var C = { surf: tok(cs, '--surface') || '#fff', ink: tok(cs, '--ink') || '#26272b', ink2: tok(cs, '--ink-2') || '#52525b', ink3: tok(cs, '--ink-3') || '#8a8a93', rule: tok(cs, '--rule-strong') || '#d4d4d8',
              model: tok(cs, '--hue-model') || '#78428e', modelInk: tok(cs, '--h-violet-ink') || '#5b3070', fast: tok(cs, '--hue-fast') || '#25a3e4', fastInk: tok(cs, '--h-sky-ink') || '#1d6f9b',
              gate: tok(cs, '--hue-gate') || '#b49614', alarm: tok(cs, '--h-coral') || '#e17174', alarmInk: tok(cs, '--h-coral-ink') || '#b2484b', board: tok(cs, '--h-ochre') || '#b49614', pillar: tok(cs, '--rule') || '#e4e4e7' };
    var k = ctx.canvas.width / W; ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.fillStyle = C.surf; ctx.fillRect(0, 0, W, H);
    /* phases */
    var step = t < 1.0 ? -1 : t < 2.6 ? 0 : t < 4.6 ? 1 : t < 6.0 ? 2 : t < 8.4 ? 3 : -1;
    var mIn = ease(seg(t, 1.0, 1.6)), shift = ease(seg(t, 2.8, 4.4)), rel = ease(seg(t, 6.2, 7.4)), fade = Math.min(ease(seg(t, 0, 0.5)), 1 - ease(seg(t, 8.4, 9)));
    var measuring = step === 0 ? mIn : step === 1 ? 1 : step === 2 ? 1 : step === 3 ? 1 - rel : 0;
    var bx = BX0 + DX * shift, cx = bx + BOARD / 2, by = GROUND - PH - BH;
    /* stepper */
    var sx = [150, 470, 760, 1010];
    STEPS.forEach(function (s, i) {
      var on = step === i, col = s[1] === 'model' ? C.modelInk : s[1] === 'fast' ? C.fastInk : C.ink;
      ctx.globalAlpha = on ? 1 : 0.42; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(sx[i] - 16, 46, 14, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = C.surf; ctx.font = font(15, 800, fam); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(i + 1), sx[i] - 16, 47);
      ctx.fillStyle = col; ctx.font = font(21, on ? 800 : 600, fam); ctx.textAlign = 'left'; ctx.fillText(s[0], sx[i] + 6, 47);
      if (on) { ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(sx[i] + 6, 66); ctx.lineTo(sx[i] + 6 + ctx.measureText(s[0]).width, 66); ctx.stroke(); }
      ctx.globalAlpha = 1; ctx.textBaseline = 'alphabetic';
    });
    /* who acts */
    ctx.font = font(15, 500, fam); ctx.textAlign = 'left';
    ctx.fillStyle = C.modelInk; ctx.fillText('Model loop: measure and decide', 150 - 30, 96);
    ctx.fillStyle = C.fastInk; ctx.fillText('Controller loop: hold and move', 470 - 30, 96);
    /* ground and pillars */
    ctx.strokeStyle = C.rule; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(120, GROUND); ctx.lineTo(W - 120, GROUND); ctx.stroke();
    [PL, PR].forEach(function (p) { ctx.fillStyle = C.pillar; rr(ctx, p.x, GROUND - PH, p.w, PH, 3); ctx.fill(); ctx.strokeStyle = C.rule; ctx.lineWidth = 1.5; ctx.stroke(); });
    /* board */
    var lift = 34 * rel;
    ctx.fillStyle = C.board; rr(ctx, bx, by, BOARD, BH, 4); ctx.fill();
    /* overlaps: a thick line along the top of each pillar; measured in mm (1 px = 1 mm, illustrative) */
    [PL, PR].forEach(function (p, i) {
      var o = overlap(bx, p); if (measuring <= 0) return;
      var a = Math.max(bx, p.x), ok = o >= MIN, col = ok ? C.fast : C.alarm;
      ctx.globalAlpha = measuring;
      ctx.strokeStyle = C.gate; ctx.setLineDash([5, 5]); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(a, by - 40); ctx.lineTo(a, GROUND - PH + 8); ctx.moveTo(a + o, by - 40); ctx.lineTo(a + o, GROUND - PH + 8); ctx.stroke(); ctx.setLineDash([]);
      ctx.strokeStyle = col; ctx.lineWidth = 8; ctx.lineCap = 'butt'; ctx.beginPath(); ctx.moveTo(a, GROUND - PH + 1); ctx.lineTo(a + o, GROUND - PH + 1); ctx.stroke();
      ctx.fillStyle = ok ? C.fastInk : C.alarmInk; ctx.font = font(20, 800, fam); ctx.textAlign = 'center'; ctx.fillText(Math.round(o) + ' mm', p.x + p.w / 2, GROUND - PH / 2 + 8);
      ctx.fillStyle = C.ink3; ctx.font = font(13, 500, fam); ctx.fillText(ok ? 'supported' : 'too little', p.x + p.w / 2, GROUND - PH / 2 + 30);
      ctx.globalAlpha = 1;
    });
    /* depth camera note during measuring steps */
    if (step === 0 || step === 2) { ctx.globalAlpha = mIn; ctx.fillStyle = C.gate; ctx.font = font(14, 600, fam); ctx.textAlign = 'left'; ctx.fillText('from a calibrated depth image', PR.x + PR.w + 30, by - 30); ctx.globalAlpha = 1; }
    /* shift arrow */
    if (step === 1) { ctx.globalAlpha = 1 - shift; ctx.strokeStyle = C.fast; ctx.lineWidth = 4; ctx.lineCap = 'round'; var ax = bx + BOARD + 20, ay = by + BH / 2; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + 44, ay); ctx.moveTo(ax + 32, ay - 10); ctx.lineTo(ax + 44, ay); ctx.lineTo(ax + 32, ay + 10); ctx.stroke(); ctx.globalAlpha = 1; }
    /* gripper: stem, bar, two fingers hugging the board */
    var gy = by - 64 - lift, open = rel;
    ctx.fillStyle = C.ink; rr(ctx, cx - 7, gy - 34, 14, 34, 4); ctx.fill(); rr(ctx, cx - 54, gy, 108, 14, 5); ctx.fill();
    var gap = 42 + 26 * open;
    rr(ctx, cx - gap - 8, gy + 10, 8, 50 + (open ? 0 : 0), 3); ctx.fill(); rr(ctx, cx + gap, gy + 10, 8, 50, 3); ctx.fill();
    if (rel > 0) { ctx.globalAlpha = rel; ctx.fillStyle = C.ink2; ctx.font = font(16, 600, fam); ctx.textAlign = 'center'; ctx.fillText('Both ends supported. Release.', cx, GROUND + 34); ctx.globalAlpha = 1; }
    /* fade for the wrap */
    if (fade < 1) { ctx.fillStyle = C.surf; ctx.globalAlpha = 1 - fade; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
  }
  function init(canvas) {
    var ctx = canvas.getContext('2d'), fig = canvas.closest('.sc-cover'), btn = fig && fig.querySelector('.motion-toggle');
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    var paused = false, onScreen = true, raf = 0, base = 0, tNow = 0;
    function size() { var dpr = Math.min(2, window.devicePixelRatio || 1), w = canvas.clientWidth || W; canvas.width = Math.round(w * dpr); canvas.height = Math.round(w * H / W * dpr); }
    function still() { render(ctx, reduced.matches ? STILL_T : tNow); }
    function running() { return !paused && onScreen && !document.hidden && !reduced.matches; }
    function frame(now) { raf = 0; if (!canvas.isConnected) { cleanup(); return; } tNow = ((now - base) / 1000) % T; render(ctx, tNow); if (running()) raf = requestAnimationFrame(frame); }
    function sync() { if (running() && !raf) { base = performance.now() - tNow * 1000; raf = requestAnimationFrame(frame); } else if (!running() && raf) { cancelAnimationFrame(raf); raf = 0; } if (!running()) still(); if (btn) { btn.setAttribute('aria-pressed', String(paused)); btn.hidden = reduced.matches; } }
    function toggle() { paused = !paused; sync(); }
    var ro = new ResizeObserver(function () { size(); still(); }), io = new IntersectionObserver(function (es) { onScreen = es[0].isIntersecting; sync(); });
    function onVis() { sync(); } function onKey(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }
    function cleanup() { ro.disconnect(); io.disconnect(); document.removeEventListener('visibilitychange', onVis); }
    ro.observe(canvas); io.observe(canvas); document.addEventListener('visibilitychange', onVis);
    canvas.addEventListener('click', toggle); canvas.addEventListener('keydown', onKey); if (btn) btn.addEventListener('click', toggle);
    size(); sync();
  }
  function start() { document.querySelectorAll('canvas[data-director="support"]').forEach(init); }
  var ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve(); ready.then(start, start);
  window.RoboPiSupport = { render: render, T: T, W: W, H: H };
})();
