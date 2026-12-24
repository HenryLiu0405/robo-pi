/* Figure: two responses to the same slip. Illustrative timing. Both lanes start when the block
   slips and stop at the first response. Model lane: the slip report waits for the model's reply,
   the block falls first. Controller lane: the controller tightens the grip within milliseconds
   and keeps holding while the model is still thinking. One loop of T seconds; every element
   returns to its start at T so the wrap is invisible. */
(function () {
  'use strict';
  var T = 9; window.T = T;
  var W = 1200, H = 520, STILL_T = 6.2;
  var L = { slip: 'Block slips', reply: 'Model replies', wait: 'Waiting for a reply', late: 'Too late', falls: 'Block falls',
            grip: 'Grip tightens', holds: 'Controller keeps holding', model: 'Model', ctrl: 'Controller', s: 'seconds', ms: 'milliseconds' };
  function tok(cs, n) { return cs.getPropertyValue(n).trim(); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function ease(u) { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); }
  function seg(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }
  function font(size, w, fam) { return (w || 400) + ' ' + size + 'px ' + fam; }
  function rr(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function clock(g, cx, cy, r, col, frac, ticks, fam, lw) {
    g.strokeStyle = col; g.lineWidth = lw; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
    for (var i = 0; i < ticks; i++) { var a = i / ticks * Math.PI * 2 - Math.PI / 2; g.globalAlpha = 0.5; g.lineWidth = 2; g.beginPath(); g.moveTo(cx + (r - 9) * Math.cos(a), cy + (r - 9) * Math.sin(a)); g.lineTo(cx + (r - 3) * Math.cos(a), cy + (r - 3) * Math.sin(a)); g.stroke(); g.globalAlpha = 1; }
    if (frac > 0) { g.lineWidth = lw + 2; g.beginPath(); g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2); g.stroke(); }
    var a = -Math.PI / 2 + frac * Math.PI * 2; g.lineWidth = 4; g.lineCap = 'round'; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + (r - 16) * Math.cos(a), cy + (r - 16) * Math.sin(a)); g.stroke();
    g.fillStyle = col; g.beginPath(); g.arc(cx, cy, 5, 0, Math.PI * 2); g.fill();
  }
  function gripper(g, x, y, open, col, blockY, blockCol, arrows, arrowCol) {
    /* a top bar with two fingers; open in [0,1]; the block at blockY (bottom of fingers = y+70) */
    g.fillStyle = col; rr(g, x - 46, y, 92, 14, 5); g.fill(); rr(g, x - 7, y - 22, 14, 24, 4); g.fill();
    var gap = 22 + 26 * open;
    rr(g, x - gap - 8, y + 10, 8, 60, 3); g.fill(); rr(g, x + gap, y + 10, 8, 60, 3); g.fill();
    g.fillStyle = blockCol; rr(g, x - 20, blockY, 40, 40, 5); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 2; g.beginPath(); g.moveTo(x - 12, blockY + 8); g.lineTo(x + 12, blockY + 8); g.stroke();
    if (arrows > 0) { g.strokeStyle = arrowCol; g.globalAlpha = arrows; g.lineWidth = 3; g.lineCap = 'round';
      [[-1, x - gap - 30], [1, x + gap + 30]].forEach(function (d) { var s = d[0], ax = d[1]; g.beginPath(); g.moveTo(ax - s * 14, y + 40); g.lineTo(ax, y + 40); g.stroke(); g.beginPath(); g.moveTo(ax - s * 6, y + 34); g.lineTo(ax, y + 40); g.lineTo(ax - s * 6, y + 46); g.stroke(); });
      g.globalAlpha = 1; }
  }
  function render(ctx, t) {
    var cs = getComputedStyle(document.documentElement), fam = tok(cs, '--font-sans') || 'sans-serif';
    var C = { surf: tok(cs, '--surface') || '#fff', ink: tok(cs, '--ink') || '#26272b', ink2: tok(cs, '--ink-2') || '#52525b', ink3: tok(cs, '--ink-3') || '#8a8a93', rule: tok(cs, '--rule-strong') || '#d4d4d8',
              model: tok(cs, '--hue-model') || '#818fee', modelW: tok(cs, '--h-violet-wash') || '#f6f1f8', fast: tok(cs, '--hue-fast') || '#25a3e4', fastW: tok(cs, '--h-sky-wash') || '#eef5fa', block: tok(cs, '--h-ochre') || '#b49614' };
    var k = ctx.canvas.width / W; ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.fillStyle = C.surf; ctx.fillRect(0, 0, W, H);
    /* timeline geometry: the slip at x0, the model's reply at x1 */
    var x0 = 330, x1 = 850, lanes = [{ y: 70, h: 190, col: C.model, wash: C.modelW, name: L.model, unit: L.s }, { y: 290, h: 190, col: C.fast, wash: C.fastW, name: L.ctrl, unit: L.ms }];
    /* phases (seconds of loop): 0–0.8 hold at start; 0.8–6.2 the reply interval plays out; 6.2–8.2 hold; 8.2–9 fade to start */
    var u = ease(seg(t, 0.8, 6.2)), fade = 1 - ease(seg(t, 8.2, 9));
    var fallU = 0.62, gripU = 0.14;                      /* where on the interval each lane's first response lands */
    ctx.font = font(22, 700, fam); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = C.ink;
    ctx.fillText(L.slip, x0, 46); ctx.fillText(L.reply, x1, 46);
    ctx.setLineDash([5, 6]); ctx.strokeStyle = C.rule; ctx.lineWidth = 2;
    [x0, x1].forEach(function (x) { ctx.beginPath(); ctx.moveTo(x, 56); ctx.lineTo(x, 486); ctx.stroke(); }); ctx.setLineDash([]);
    lanes.forEach(function (ln, i) {
      ctx.fillStyle = ln.wash; rr(ctx, 20, ln.y, W - 40, ln.h, 18); ctx.fill();
      var cy = ln.y + ln.h / 2, done = i === 0 ? fallU : gripU, p = u, reached = p >= done;
      /* clock: starts at the slip, stops at the first response */
      var cf = i === 0 ? Math.min(p, done) / 0.8 : Math.min(p, done) / gripU * 0.85;
      clock(ctx, 110, cy, 54, ln.col, Math.min(cf, 1) * fade, 12, fam, 3);
      ctx.textAlign = 'left'; ctx.fillStyle = ln.col; ctx.font = font(26, 800, fam); ctx.fillText(ln.name, 190, cy - 2);
      ctx.fillStyle = C.ink2; ctx.font = font(18, 400, fam); ctx.fillText(ln.unit, 190, cy + 26);
      /* bar */
      ctx.strokeStyle = C.rule; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(x0, cy); ctx.lineTo(x1, cy); ctx.stroke();
      var xe = x0 + (x1 - x0) * Math.min(p, done);
      ctx.strokeStyle = ln.col; ctx.globalAlpha = fade; ctx.beginPath(); ctx.moveTo(x0, cy); ctx.lineTo(xe, cy); ctx.stroke();
      ctx.fillStyle = ln.col; ctx.beginPath(); ctx.arc(x0, cy, 9, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(x1, cy, 9, 0, Math.PI * 2); ctx.fill();
      if (reached) { var xd = x0 + (x1 - x0) * done; ctx.fillStyle = C.ink; ctx.beginPath(); ctx.arc(xd, cy, 10, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = C.surf; ctx.lineWidth = 3; ctx.stroke(); }
      ctx.globalAlpha = 1;
      ctx.textAlign = 'center';
      if (i === 0) {
        ctx.fillStyle = C.ink2; ctx.font = font(18, 400, fam); ctx.fillText(L.wait, (x0 + x0 + (x1 - x0) * fallU) / 2, cy - 22);
        if (reached) { ctx.fillStyle = ln.col; ctx.font = font(20, 800, fam); ctx.fillText(L.falls, x0 + (x1 - x0) * fallU, cy + 40); ctx.fillText(L.late, x1 - 70, cy - 22); }
      } else {
        if (reached) { ctx.fillStyle = ln.col; ctx.font = font(20, 800, fam); ctx.fillText(L.grip, x0 + (x1 - x0) * gripU + 70, cy - 22);
          ctx.fillStyle = C.ink2; ctx.font = font(18, 400, fam); ctx.fillText(L.holds, (x0 + x1) / 2 + 60, cy + 40); }
      }
      /* gripper and block */
      var gx = 1060, gy = ln.y + 36;
      if (i === 0) { var fallK = reached ? ease(seg(p, fallU, fallU + 0.18)) : 0; gripper(ctx, gx, gy, 1, C.ink, gy + 40 + 100 * fallK, C.block, 0, ln.col); }
      else { var held = reached ? 1 : 0; gripper(ctx, gx, gy, held ? 0.15 : 0.6, C.ink, gy + 30 + (held ? 0 : 10 * Math.min(p / gripU, 1)), C.block, held ? fade : 0, ln.col); }
      ctx.strokeStyle = C.rule; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(gx - 70, ln.y + ln.h - 14); ctx.lineTo(gx + 70, ln.y + ln.h - 14); ctx.stroke();
    });
  }
  function init(canvas) {
    var ctx = canvas.getContext('2d'), fig = canvas.closest('.fb-cover'), btn = fig && fig.querySelector('.motion-toggle');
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
  function start() { document.querySelectorAll('canvas[data-director="feedback"]').forEach(init); }
  var ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve(); ready.then(start, start);
  window.RoboPiFeedback = { render: render, T: T, W: W, H: H };
})();
