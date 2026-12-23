/* Cover: three loops, three clocks (the closed loop of Section 4, drawn schematically).
   Outer ring: the model, slow. Middle ring: the harness, one cell at a time. Inner ring: a
   controller acting on the world every 20 ms. Actions travel in through the harness gate;
   observations and receipts travel back out. Every motion completes a whole number of
   cycles in T, so the loop wraps without a seam. */
(function () {
  'use strict';
  var T = 8;
  window.T = T;
  var W = 1920, H = 1080, CX = 800, CY = 540;
  var R0 = 54, R1 = 130, R2 = 260, R3 = 400;            // world, controller, harness, model
  var REV1 = 24, REV2 = 2, REV3 = 1;                     // whole revolutions per T
  var ACT = -150 * Math.PI / 180, LOOK = 150 * Math.PI / 180;
  var STILL_T = 2.1;                                     // both pulses in flight

  var L = {
    model: ['model', '模型'],        modS: [' · thinks in seconds', ' · 以秒为单位思考'],
    harn:  ['harness', 'harness'],   harS: [' · one cell at a time', ' · 一次一个 cell'],
    ctrl:  ['controller', 'controller'], ctrS: [' · every 20 ms', ' · 每 20 ms 一步'],
    world: ['world', '世界'],
    act:   ['act', '动作'], look: ['look', '观测'],
    aria:  ['Three concentric loops turning at different speeds: the model on the outside, slow; the harness in the middle; a controller on the inside, fast, around the world. Actions travel inward through the harness, observations travel back out.',
            '三个以不同速度转动的同心圆环：外圈是模型，转得慢；中圈是 harness；内圈是 controller，围绕世界飞快地转。动作经由 harness 向内传递，观测再向外传回。']
  };
  function lang() { return document.documentElement.getAttribute('data-lang') === 'zh' ? 1 : 0; }
  function tx(k) { return L[k][lang()]; }
  function tok(cs, n) { return cs.getPropertyValue(n).trim(); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function ease(u) { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); }
  function font(size, weight) {
    var fam = tok(getComputedStyle(document.documentElement), '--font-sans') || 'sans-serif';
    return (weight || 400) + ' ' + size + 'px ' + fam;
  }
  function pt(r, a) { return [CX + r * Math.cos(a), CY + r * Math.sin(a)]; }
  function ring(ctx, r, w, col, alpha) { ctx.globalAlpha = alpha; ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); ctx.arc(CX, CY, r, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1; }
  function dot(ctx, x, y, r, col, alpha) { ctx.globalAlpha = alpha; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1; }
  /* a bead with a fading tail along a ring */
  function comet(ctx, r, ang, len, w, col) {
    var n = 28;
    for (var i = 0; i < n; i++) {
      var a0 = ang - len * (i + 1) / n, a1 = ang - len * i / n;
      ctx.globalAlpha = Math.pow(1 - i / n, 1.6) * 0.9; ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(CX, CY, r, a0, a1); ctx.stroke();
    }
    ctx.globalAlpha = 1; var p = pt(r, ang); dot(ctx, p[0], p[1], w * 0.9, col, 1);
  }
  /* a pulse travelling along a spoke; u in [0,1] */
  function pulse(ctx, ang, rFrom, rTo, u, col) {
    if (u < 0 || u > 1) return;
    var e = ease(u), r = rFrom + (rTo - rFrom) * e, fade = Math.min(1, u / 0.12, (1 - u) / 0.12);
    for (var i = 5; i >= 1; i--) {
      var rr = rFrom + (rTo - rFrom) * ease(Math.max(0, u - i * 0.018)), q = pt(rr, ang);
      dot(ctx, q[0], q[1], 9 - i, col, fade * 0.12 * (6 - i));
    }
    var p = pt(r, ang); dot(ctx, p[0], p[1], 11, col, fade);
  }
  function phase(t, start, dur) { var u = ((t - start) % T + T) % T; return u <= dur ? u / dur : -1; }

  /* Pure frame function: the same t always draws the same frame. */
  function render(ctx, t) {
    var cs = getComputedStyle(document.documentElement);
    var C = { paper: tok(cs, '--surface') || tok(cs, '--paper') || '#fff', ink: tok(cs, '--ink'), ink3: tok(cs, '--ink-3'), rule: tok(cs, '--rule'),
              accent: tok(cs, '--hue-gate') || tok(cs, '--accent'), env: tok(cs, '--hue-fast') || tok(cs, '--h-green'), mod: tok(cs, '--hue-model') || tok(cs, '--ch-standard-2'),
              accentInk: tok(cs, '--h-sky-ink'), edge: tok(cs, '--brand-yellow-edge') };
    var TAU = Math.PI * 2, f = t / T;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    var k = ctx.canvas.width / W; ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.fillStyle = C.paper; ctx.fillRect(0, 0, W, H);

    /* spokes */
    ctx.strokeStyle = C.rule; ctx.lineWidth = 2;
    [ACT, LOOK].forEach(function (a) { var p = pt(R0 + 8, a), q = pt(R3 + 70, a); ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); });

    /* outer ring: the model, slow; two beads */
    ring(ctx, R3, 2, C.mod, 0.35);
    var a3 = -Math.PI / 2 + TAU * REV3 * f;
    comet(ctx, R3, a3, 1.1, 9, C.mod); comet(ctx, R3, a3 + Math.PI, 1.1, 9, C.mod);

    /* middle ring: the harness, cells as segments */
    var a2 = TAU * REV2 * f, nSeg = 10, gap = 0.16;
    ctx.strokeStyle = C.accent; ctx.lineWidth = 10; ctx.lineCap = 'round';
    for (var i = 0; i < nSeg; i++) {
      var s0 = a2 + i * TAU / nSeg + gap / 2, s1 = a2 + (i + 1) * TAU / nSeg - gap / 2;
      ctx.beginPath(); ctx.arc(CX, CY, R2, s0, s1);
      // Light yellow is too faint on paper by itself, so each cell gets an outline (in dark the edge is the same yellow).
      if (C.edge && C.edge !== C.accent) {
        ctx.globalAlpha = 1; ctx.strokeStyle = C.edge; ctx.lineWidth = 14; ctx.stroke();
        ctx.strokeStyle = C.paper; ctx.lineWidth = 10; ctx.stroke(); ctx.strokeStyle = C.accent;
      }
      ctx.globalAlpha = 0.28 + 0.5 * (i === 0 ? 1 : 0); ctx.stroke();
    }
    ctx.globalAlpha = 1;

    /* inner ring: the controller, fast; 50 ticks, one per 20 ms step */
    var a1 = TAU * REV1 * f;
    ring(ctx, R1, 2, C.env, 0.3);
    ctx.strokeStyle = C.env; ctx.lineWidth = 4; ctx.lineCap = 'round';
    for (var j = 0; j < 50; j++) {
      var aj = a1 + j * TAU / 50, lit = Math.pow(1 - j / 50, 3);
      var p0 = pt(R1 - 12, aj), p1 = pt(R1 + 12, aj);
      ctx.globalAlpha = 0.12 + 0.88 * lit; ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.stroke();
    }
    ctx.globalAlpha = 1;

    /* world */
    dot(ctx, CX, CY, R0 + 16, C.ink, 0.06); dot(ctx, CX, CY, R0, C.ink, 1);

    /* act: inward through the harness gate; look: outward. Two of each per loop. */
    for (var h = 0; h < 2; h++) {
      var uA = phase(t, h * T / 2, 2.2);
      pulse(ctx, ACT, R3, R0 + 6, uA, C.ink);
      if (uA >= 0) {                                     // gate check where the act crosses the harness ring
        var uc = (uA - 0.42) / 0.3;
        if (uc >= 0 && uc <= 1) { var g = pt(R2, ACT); ctx.globalAlpha = 0.7 * (1 - uc); ctx.strokeStyle = C.accent; ctx.lineWidth = 4;
          ctx.beginPath(); ctx.arc(g[0], g[1], 16 + 34 * ease(uc), 0, TAU); ctx.stroke(); ctx.globalAlpha = 1; }
      }
      pulse(ctx, LOOK, R0 + 6, R3, phase(t, h * T / 2 + 2, 2.2), C.env);
    }

    /* labels: one per ring, on the right, with hairline leaders */
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    var LX = 1310;
    [[R3, -32, 'model', 'modS', C.mod], [R2, -4, 'harn', 'harS', C.accent], [R1, 24, 'ctrl', 'ctrS', C.env]].forEach(function (d) {
      var a = d[1] * Math.PI / 180, p = pt(d[0] + 18, a), y = p[1];
      ctx.strokeStyle = C.rule; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(p[0], y); ctx.lineTo(LX - 20, y); ctx.stroke();
      if (d[4] === C.accent && C.edge) dot(ctx, p[0], y, 7, C.edge, 1);
      dot(ctx, p[0], y, 5, d[4], 1);
      ctx.font = font(36, 700); ctx.fillStyle = d[4] === C.accent ? C.accentInk : d[4]; ctx.fillText(tx(d[2]), LX, y);
      var w = ctx.measureText(tx(d[2])).width;
      ctx.font = font(31, 400); ctx.fillStyle = C.ink3; ctx.fillText(tx(d[3]), LX + w, y);
    });
    ctx.font = font(26, 600); ctx.fillStyle = C.paper; ctx.textAlign = 'center'; ctx.fillText(tx('world'), CX, CY + 1);
    ctx.font = font(32, 600); ctx.textAlign = 'right';
    var pa = pt(R3 + 92, ACT); ctx.fillStyle = C.ink; ctx.fillText(tx('act'), pa[0], pa[1]);
    var pl = pt(R3 + 92, LOOK); ctx.fillStyle = C.env; ctx.fillText(tx('look'), pl[0], pl[1]);
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  }

  function init(canvas) {
    var ctx = canvas.getContext('2d'), fig = canvas.closest('figure');
    var btn = fig && fig.querySelector('.motion-toggle');
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    var paused = false, onScreen = true, raf = 0, base = 0, tNow = 0;
    function label() { canvas.setAttribute('aria-label', L.aria[lang()]); }
    function size() {
      var dpr = Math.min(2, window.devicePixelRatio || 1), w = canvas.clientWidth || W;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(w * 9 / 16 * dpr);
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
    var mo = new MutationObserver(function () { label(); still(); });
    function onVis() { sync(); }
    function onKey(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }
    function cleanup() { ro.disconnect(); io.disconnect(); mo.disconnect(); document.removeEventListener('visibilitychange', onVis);
      if (reduced.removeEventListener) reduced.removeEventListener('change', sync); }
    ro.observe(canvas); io.observe(canvas);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-lang'] });
    document.addEventListener('visibilitychange', onVis);
    if (reduced.addEventListener) reduced.addEventListener('change', sync);
    canvas.addEventListener('click', toggle); canvas.addEventListener('keydown', onKey);
    if (btn) btn.addEventListener('click', toggle);
    size(); label(); sync();
  }

  function start() { document.querySelectorAll('canvas[data-director="loops"]').forEach(init); }
  var ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  ready.then(start, start);
  window.RoboPiLoops = { render: render, T: T, W: W, H: H };
})();
