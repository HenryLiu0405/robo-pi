/* Opening loop: from wiring the robot yourself to a harness that is already wired.
   A real head-camera frame. The model's terminal (top left) throws grey wires to the camera,
   the joints, the grippers, a clock and a stop button, and one black wire to the task.
   Act 1: it wires everything itself. Act 2: the wires are pulled out and thrown again, the
   next episode. Act 3: the grey wires sink into a blue ring, the harness, leaving sockets;
   the black wire crosses the ring at a gate and keeps going to the bowls. No words. */
(function () {
  'use strict';
  var T = 14;
  window.T = T;
  var W = 1280, H = 960;
  var STILL_T = 10.6;
  var IMG = '/img/open/bowls-head.jpg';

  /* geometry (mock coordinates x2) */
  var TERM = { x: 44, y: 44, w: 300, h: 192 };
  var WIRES = [ /* [x0,y0, c1x,c1y, c2x,c2y, x1,y1, socketX, socketY] */
    [344, 100, 600, 60, 840, 40, 1120, 96, 1120, 220],     /* camera */
    [344, 120, 520, 120, 600, 220, 640, 264, 660, 156],    /* clock */
    [344, 140, 460, 300, 240, 460, 180, 600, 140, 660],    /* left shoulder */
    [344, 160, 520, 320, 340, 480, 280, 564, 240, 840],    /* left gripper */
    [344, 180, 660, 340, 1000, 440, 1120, 600, 1180, 660], /* right shoulder */
    [344, 200, 680, 400, 920, 460, 1010, 564, 1080, 840],  /* right gripper */
    [200, 236, 160, 400, 120, 660, 80, 880, 260, 280]      /* stop */
  ];
  var TASK = [344, 220, 520, 380, 600, 430, 670, 464];
  var RING = { cx: 660, cy: 536, rx: 596, ry: 376 };
  var GATE = [472, 324];
  var BARS = [[180, '#9ad0ff'], [240, null], [140, null], [208, null], [100, '#f4b8b8'], [160, null], [120, null]];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function ease(u) { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); }
  function seg(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }
  function tok(cs, n) { return cs.getPropertyValue(n).trim(); }
  function bez(p, u) {
    var v = 1 - u, a = v * v * v, b = 3 * v * v * u, c = 3 * v * u * u, d = u * u * u;
    return [a * p[0] + b * p[2] + c * p[4] + d * p[6], a * p[1] + b * p[3] + c * p[5] + d * p[7]];
  }
  /* draw the part of a bezier between fractions u0..u1 */
  function strokeBez(ctx, p, u0, u1, w, col, alpha, halo) {
    if (u1 <= u0) return;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    var n = 48;
    for (var i = 0; i <= n; i++) { var q = bez(p, u0 + (u1 - u0) * i / n); if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); }
    if (halo) { ctx.globalAlpha = alpha * 0.7; ctx.strokeStyle = halo; ctx.lineWidth = w + 5; ctx.stroke(); }
    ctx.globalAlpha = alpha; ctx.strokeStyle = col; ctx.lineWidth = w; ctx.stroke(); ctx.globalAlpha = 1;
  }
  function dot(ctx, x, y, r, col, alpha, stroke, sw) {
    ctx.globalAlpha = alpha; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    if (stroke) { ctx.fillStyle = col; ctx.fill(); ctx.strokeStyle = stroke; ctx.lineWidth = sw; ctx.stroke(); }
    else { ctx.fillStyle = col; ctx.fill(); }
    ctx.globalAlpha = 1;
  }
  function icons(ctx, col, alpha) {
    ctx.globalAlpha = alpha; ctx.strokeStyle = col; ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.shadowColor = 'rgba(255,255,255,0.9)'; ctx.shadowBlur = 6;
    /* camera */
    ctx.beginPath(); roundRect(ctx, 1092, 72, 56, 44, 8); ctx.stroke(); ctx.beginPath(); ctx.arc(1120, 94, 10, 0, Math.PI * 2); ctx.stroke();
    /* clock */
    ctx.beginPath(); ctx.arc(640, 264, 28, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.moveTo(640, 248); ctx.lineTo(640, 266); ctx.lineTo(652, 274); ctx.stroke();
    /* stop */
    ctx.beginPath(); roundRect(ctx, 56, 856, 48, 48, 8); ctx.stroke();
    ctx.globalAlpha = 1; ctx.shadowBlur = 0;
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function terminal(ctx, typed, blink, C) {
    ctx.fillStyle = '#1f1f23'; ctx.beginPath(); roundRect(ctx, TERM.x, TERM.y, TERM.w, TERM.h, 16); ctx.fill();
    for (var i = 0; i < BARS.length; i++) {
      var u = clamp(typed * BARS.length - i, 0, 1); if (u <= 0) continue;
      ctx.fillStyle = BARS[i][1] || '#8a8a93'; ctx.beginPath(); roundRect(ctx, 68, 80 + i * 24, BARS[i][0] * u, 12, 6); ctx.fill();
    }
    if (blink) { ctx.fillStyle = '#e8e8ec'; ctx.fillRect(68 + (typed >= 1 ? 0 : 0), 80 + Math.min(BARS.length, Math.floor(typed * BARS.length)) * 24, 10, 14); }
  }

  var img = new Image(), imgReady = false; img.src = IMG; img.onload = function () { imgReady = true; };

  /* Pure frame function: the same t always draws the same frame. */
  function render(ctx, t) {
    var cs = getComputedStyle(document.documentElement);
    var C = { ink: tok(cs, '--ink') || '#26272b', grey: tok(cs, '--ink-2') || '#52525b', sky: tok(cs, '--h-sky') || '#25a3e4', surf: tok(cs, '--surface') || '#fff' };
    var cw = ctx.canvas.width, s = cw / W;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    ctx.fillStyle = C.surf; ctx.fillRect(0, 0, W, H);
    if (imgReady) { ctx.globalAlpha = 0.92; ctx.drawImage(img, 0, 0, W, H); ctx.globalAlpha = 1; }
    ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillRect(0, 0, W, H);

    /* --- timeline --- */
    var A1 = [0, 4.6], A2 = [4.6, 7.4], A3 = [7.4, 12.4], OUT = [12.4, 14];
    var grey = [], greyAlpha = 1, ringU = 0, sockU = 0, gateU = 0, taskU = 0, typed = 0, pulseU = -1, fadeOut = 1 - ease(seg(t, OUT[0] + 0.4, OUT[1] - 0.1));

    if (t < A2[0]) {                                    /* act 1: wire it yourself */
      typed = ease(seg(t, 0.1, 1.2));
      for (var i = 0; i < WIRES.length; i++) grey.push([0, ease(seg(t, 0.9 + i * 0.42, 1.6 + i * 0.42))]);
      taskU = ease(seg(t, 3.7, 4.5));
    } else if (t < A3[0]) {                             /* act 2: pulled out, thrown again */
      var e = seg(t, A2[0], A2[0] + 0.9);               /* retract from the terminal end */
      var r = seg(t, A2[0] + 1.1, A2[0] + 2.6);         /* redraw, faster */
      typed = e < 1 ? 1 - ease(e) : ease(seg(t, A2[0] + 1.0, A2[0] + 1.8));
      for (var j = 0; j < WIRES.length; j++) {
        if (e < 1) grey.push([ease(seg(e, 0, 1) * 1.0 - j * 0.03 + 0.2), 1]);
        else grey.push([0, ease(seg(r * 7 - j * 0.7, 0, 1.4))]);
      }
      taskU = e < 1 ? 1 - ease(seg(e, 0.2, 1)) : ease(seg(t, A2[0] + 2.4, A2[0] + 2.8));
    } else {                                            /* act 3: the harness is already wired */
      typed = 1;
      ringU = ease(seg(t, A3[0], A3[0] + 1.1));
      greyAlpha = 1 - ease(seg(t, A3[0] + 0.5, A3[0] + 1.7));
      for (var k = 0; k < WIRES.length; k++) grey.push([0, 1]);
      sockU = ease(seg(t, A3[0] + 0.9, A3[0] + 1.9));
      gateU = ease(seg(t, A3[0] + 1.6, A3[0] + 2.2));
      taskU = 1;
      var pu = (t - (A3[0] + 2.4)) / 1.6; if (pu >= 0) pulseU = pu % 1.25; /* repeating pulse along the task wire */
      if (t >= OUT[0]) { greyAlpha = 0; }
    }
    var blink = typed > 0 && Math.floor(t * 2) % 2 === 0 && t < A3[0];

    /* ring (harness) */
    if (ringU > 0) {
      ctx.save(); ctx.globalAlpha = fadeOut;
      ctx.beginPath(); ctx.ellipse(RING.cx, RING.cy, RING.rx, RING.ry, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ringU);
      ctx.strokeStyle = C.sky; ctx.lineWidth = 18; ctx.lineCap = 'round'; ctx.globalAlpha = 0.85 * fadeOut; ctx.stroke();
      if (ringU >= 1) { ctx.globalAlpha = 0.07 * fadeOut; ctx.fillStyle = C.sky; ctx.fill(); }
      ctx.restore();
    }
    /* grey wires + endpoints */
    for (var m = 0; m < WIRES.length; m++) {
      var p = WIRES[m], g = grey[m]; if (!g) continue;
      var a = greyAlpha * 0.9 * fadeOut;
      if (g[1] > g[0]) {
        strokeBez(ctx, p, g[0], g[1], 4.5, C.grey, a, C.surf);
        var tip = bez(p, g[1]);
        dot(ctx, tip[0], tip[1], g[1] >= 1 ? 9 : 6, C.grey, a, C.surf, 3);
      }
      if (sockU > 0) dot(ctx, p[8], p[9], 17 * sockU, C.surf, fadeOut, C.sky, 7);
    }
    icons(ctx, C.grey, Math.max(greyAlpha, sockU > 0 ? 0.35 : 0) * fadeOut * (grey.length ? 1 : 0));
    /* task wire */
    if (taskU > 0) {
      strokeBez(ctx, TASK, 0, taskU, 7, C.ink, fadeOut, C.surf);
      var tp = bez(TASK, taskU); dot(ctx, tp[0], tp[1], taskU >= 1 ? 12 : 8, C.ink, fadeOut);
      if (pulseU >= 0 && pulseU <= 1) {
        var q = bez(TASK, pulseU), f = Math.min(1, pulseU / 0.1, (1 - pulseU) / 0.1);
        dot(ctx, q[0], q[1], 14, C.sky, f * fadeOut, C.surf, 4);
      }
    }
    if (gateU > 0) dot(ctx, GATE[0], GATE[1], 22 * gateU, C.surf, fadeOut, C.sky, 8);
    /* terminal last, on top */
    ctx.globalAlpha = 1; terminal(ctx, typed, blink, C);
  }

  function init(canvas) {
    var ctx = canvas.getContext('2d'), fig = canvas.closest('.wires-cover');
    var btn = fig && fig.querySelector('.motion-toggle');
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
    img.addEventListener('load', still);
    size(); sync();
  }
  function start() { document.querySelectorAll('canvas[data-director="wires"]').forEach(init); }
  start();
  window.RoboPiWires = { render: render, T: T, W: W, H: H };
})();
