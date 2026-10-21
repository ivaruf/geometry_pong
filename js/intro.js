/*
 * intro.js — the three-second sting that plays when the game opens.
 *
 * The game's whole idea in one move: a white ball loose in a triangle, and
 * every wall it strikes adds a side — three, four, five, up to eight, each
 * new edge in the next player colour, the struck one flaring. On the eighth
 * the ball runs home to the centre and flashes, and the octagon becomes a
 * window: the start screen fades in inside it while it swells past the
 * edges of the screen, so the curtain leaves through the same shape the
 * bots are already rallying on behind it. Nothing in it is text, so it has
 * nothing to translate.
 *
 * WHAT IT MAY NOT DO
 *   - Cost anyone a match (hub §1). It only ever plays at page load, over
 *     the start screen, and any tap or key skips straight to the hand-off.
 *   - Let the skipping press through. A key is swallowed in the capture
 *     phase on window — this script runs async from the top of <body>, long
 *     before the module graph, so its listener is registered before
 *     js/input.js's and js/ui.js's and runs first — because the press that
 *     skips must not also be the start screen's Escape (the way out to the
 *     arcade) or Enter. A tap lands on the curtain itself, which covers
 *     every button.
 *   - Delay the game. It is a curtain, not a gate: the module graph and the
 *     attract match boot underneath while it plays.
 *   - Play for someone who has asked for less motion. prefers-reduced-motion
 *     means the script does nothing at all.
 *
 * A classic script, self-contained, importing nothing, for the reason
 * touch-guard.js stands apart: if anything in the module graph fails, the
 * curtain must still lift. Every frame runs inside a try, a hard timeout
 * removes the curtain whatever happens, and a failure of this file leaves
 * the game exactly as it was without it. Modelled on neonfox's js/intro.js,
 * which set the contract every sting in the hub keeps.
 *
 * Canvas 2D, devicePixelRatio capped at 2, the ball's route worked out once
 * in unit space and no allocation in the frame loop (hub §10).
 */
(function () {
  'use strict';

  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  } catch (e) {
    /* No matchMedia: play it. */
  }

  // The board's black and the eight player colours, in js/sim.js COLORS
  // order, so side i here is the colour side i is in the game. Copied rather
  // than imported because this file imports nothing.
  var VOID = '#06070c';
  var COLORS = ['#3be8ff', '#ff4fd8', '#ffd23f', '#7dff6a', '#ff8a3d', '#a98bff', '#ff5266', '#e8f6ff'];
  var BALL = '#ffffff';

  // THE ROUTE. Five bounces take the polygon from three sides to eight; the
  // sixth leg runs the ball home to the centre. Each leg is a little quicker
  // than the one before, so it reads as a rally picking up.
  var FIRST = 3;
  var LEGS = [430, 380, 340, 305, 275, 250];
  var DRAW_IN = 320; // the triangle's edges drawing themselves
  var START = 260; // the ball's first move, once the triangle is mostly there
  var HOME = START;
  for (var l = 0; l < LEGS.length; l++) HOME += LEGS[l];
  var LAND = HOME + 160;
  var LAND_MS = 650;
  var SKIP_MS = 350;

  var canvas = document.createElement('canvas');
  canvas.id = 'intro';
  canvas.setAttribute('aria-hidden', 'true');
  var ctx = canvas.getContext('2d');
  if (!ctx) return;

  var W = 0;
  var H = 0;
  var dpr = 1;

  // An n-gon of circumradius 1 with a flat side at the bottom, as in the
  // icon: vertex i at this angle.
  function vertexAngle(n, i) {
    return Math.PI / 2 - Math.PI / n + (i * 2 * Math.PI) / n;
  }

  // The waypoints, in unit space (circumradius 1, y down): the centre, then
  // a point on one wall of each polygon in turn, then the centre again. Each
  // wall is the one roughly opposite where the ball last was, nudged along
  // the wall so the rally does not look ruled.
  var N_WAY = LEGS.length + 1;
  var wayX = new Float32Array(N_WAY);
  var wayY = new Float32Array(N_WAY);
  var waySide = new Int8Array(N_WAY); // which wall flares when it strikes
  waySide[0] = -1;
  var prevAng = Math.PI / 2 + 0.4; // as if it had come from low right
  for (var k = 1; k < N_WAY - 1; k++) {
    var n = FIRST + k - 1;
    var best = 0;
    var bestScore = -2;
    for (var i = 0; i < n; i++) {
      var mid = (vertexAngle(n, i) + vertexAngle(n, i + 1)) / 2;
      var score = -Math.cos(mid - prevAng); // 1 = dead opposite
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    var a0 = vertexAngle(n, best);
    var a1 = vertexAngle(n, best + 1);
    var f = 0.5 + (k % 2 ? 0.22 : -0.18); // along the wall
    var inset = 0.95; // the ball's centre stops a radius short of the wall
    wayX[k] = (Math.cos(a0) + (Math.cos(a1) - Math.cos(a0)) * f) * inset;
    wayY[k] = (Math.sin(a0) + (Math.sin(a1) - Math.sin(a0)) * f) * inset;
    prevAng = Math.atan2(wayY[k], wayX[k]);
    // The wall that flares is the one the ball is touching once the bounce
    // has added a side: the side of the (n+1)-gon nearest the hit, which is
    // not the same index as the n-gon's.
    var near = 0;
    var nearScore = -2;
    for (var i2 = 0; i2 <= n; i2++) {
      var mid2 = (vertexAngle(n + 1, i2) + vertexAngle(n + 1, i2 + 1)) / 2;
      var s2 = Math.cos(mid2 - prevAng);
      if (s2 > nearScore) {
        nearScore = s2;
        near = i2;
      }
    }
    waySide[k] = near;
  }
  wayX[N_WAY - 1] = 0;
  wayY[N_WAY - 1] = 0;
  waySide[N_WAY - 1] = -1;

  // Where the ball is at time t, written into these rather than returned as
  // a new object every call.
  var bx = 0;
  var by = 0;
  var bLeg = 0; // the leg it is on; also how many bounces it has made
  function ballAt(t) {
    var s = t - START;
    if (s <= 0) {
      bx = 0;
      by = 0;
      bLeg = 0;
      return;
    }
    for (var j = 0; j < LEGS.length; j++) {
      if (s < LEGS[j]) {
        var u = s / LEGS[j];
        bx = wayX[j] + (wayX[j + 1] - wayX[j]) * u;
        by = wayY[j] + (wayY[j + 1] - wayY[j]) * u;
        bLeg = j;
        return;
      }
      s -= LEGS[j];
    }
    bx = 0;
    by = 0;
    bLeg = LEGS.length;
  }
  // When bounce k (1-based) happened.
  function bounceTime(k) {
    var t = START;
    for (var j = 0; j < k; j++) t += LEGS[j];
    return t;
  }

  function size() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }

  function clamp01(x) {
    return x < 0 ? 0 : x > 1 ? 1 : x;
  }
  function easeInOut(x) {
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }
  function easeIn(x) {
    return x * x * x;
  }

  var t0 = 0;
  var landAt = LAND;
  var landMs = LAND_MS;
  var done = false;
  var raf = 0;

  function finish() {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', size);
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  function skip() {
    // Before the first frame there is no clock yet: hand off from zero.
    var now = t0 ? performance.now() - t0 : 0;
    if (now >= landAt) return;
    landAt = now;
    landMs = SKIP_MS;
  }

  function onKey(e) {
    // Skip, and let the press go no further: see the header.
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) skip();
  }

  // The polygon's outline as the current path, n sides, circumradius R.
  function polyPath(n, cx, cy, R) {
    ctx.beginPath();
    for (var i = 0; i < n; i++) {
      var a = vertexAngle(n, i);
      if (i) ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
      else ctx.moveTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    }
    ctx.closePath();
  }

  // The edges, each in its player colour. `drawn` (0..1) is how far along
  // its length each edge has got; `hit` the side that flares, `flare` 0..1.
  function drawEdges(n, cx, cy, R, drawn, hit, flare, alpha) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (var i = 0; i < n; i++) {
      var a0 = vertexAngle(n, i);
      var a1 = vertexAngle(n, i + 1);
      var x0 = cx + Math.cos(a0) * R;
      var y0 = cy + Math.sin(a0) * R;
      var x1 = x0 + (cx + Math.cos(a1) * R - x0) * drawn;
      var y1 = y0 + (cy + Math.sin(a1) * R - y0) * drawn;
      var f = i === hit ? flare : 0;
      ctx.strokeStyle = COLORS[i];
      // Two passes: a wide faint one for the glow, a narrow bright one for
      // the line. Cheaper than shadowBlur and it reads the same at speed.
      for (var pass = 0; pass < 2; pass++) {
        ctx.globalAlpha = (pass === 0 ? 0.2 + 0.4 * f : 0.95) * alpha;
        ctx.lineWidth = pass === 0 ? 14 + 18 * f : 3 + 3 * f;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  function frame(now) {
    if (done) return;
    try {
      if (!t0) t0 = now;
      var t = now - t0;
      var land = clamp01((t - landAt) / landMs);
      if (land >= 1) {
        finish();
        return;
      }

      var cx = W / 2;
      var cy = H / 2;
      var R0 = Math.min(W, H) * 0.34;

      ballAt(Math.min(t, landAt));
      var bounces = Math.min(bLeg, LEGS.length - 1);
      var n = FIRST + bounces;
      // The newest wall pops as it arrives, and the struck one flares.
      var since = bounces > 0 ? Math.min(t, landAt) - bounceTime(bounces) : 1e9;
      var pop = 1 + 0.07 * Math.max(0, 1 - since / 200);
      var hit = bounces > 0 ? waySide[bounces] : -1;
      var flare = Math.max(0, 1 - since / 320);
      // The polygon swells past the corners as the curtain goes.
      var R = R0 * pop * (1 + easeIn(land) * (Math.hypot(W, H) / R0));

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // The curtain, with the polygon a window in it during the hand-off:
      // the start screen fades in inside it while the outside stays black.
      ctx.fillStyle = VOID;
      ctx.fillRect(0, 0, W, H);
      if (land > 0) {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.globalAlpha = easeInOut(clamp01(land * 2.2));
        polyPath(n, cx, cy, R);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      }

      drawEdges(n, cx, cy, R, easeInOut(clamp01(t / DRAW_IN)), hit, flare, 1 - clamp01(land * 1.4));

      // The ball, with a short trail in the colour of the wall it last left.
      if (land === 0 && t >= START && t < HOME) {
        var br = Math.max(4, R0 * 0.035);
        var trail = hit >= 0 ? COLORS[hit] : BALL;
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = trail;
        for (var j = 5; j >= 1; j--) {
          ballAt(t - j * 14);
          ctx.globalAlpha = 0.12 * (6 - j);
          ctx.beginPath();
          ctx.arc(cx + bx * R0, cy + by * R0, br * (1 - j * 0.1), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalCompositeOperation = 'source-over';
        ballAt(t);
        ctx.globalAlpha = 1;
        ctx.fillStyle = BALL;
        ctx.beginPath();
        ctx.arc(cx + bx * R0, cy + by * R0, br, 0, Math.PI * 2);
        ctx.fill();
      }

      // Home: a bloom in the middle and a ring running out to the walls.
      var hf = (t - HOME) / 520;
      if (hf >= 0 && hf <= 1 && landAt >= HOME) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = (1 - hf) * 0.9;
        ctx.strokeStyle = BALL;
        ctx.lineWidth = 5 * (1 - hf) + 1;
        polyPath(n, cx, cy, R0 * easeInOut(hf) + 4);
        ctx.stroke();
        var b = clamp01(1 - hf * 2.5);
        if (b > 0) {
          ctx.globalAlpha = b * 0.8;
          ctx.fillStyle = BALL;
          ctx.beginPath();
          ctx.arc(cx, cy, 14 + 90 * hf, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
      }
    } catch (err) {
      finish();
      return;
    }
    raf = requestAnimationFrame(frame);
  }

  function start() {
    size();
    window.addEventListener('resize', size);
    window.addEventListener('keydown', onKey, true);
    canvas.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      skip();
    });
    document.body.appendChild(canvas);
    raf = requestAnimationFrame(frame);
    // Whatever happens to the frame loop, the curtain does not outstay this.
    setTimeout(finish, 6000);
  }

  // Loaded from the top of <body>, so the body exists even though the rest
  // of the page may not have been parsed yet.
  try {
    start();
  } catch (e) {
    finish();
  }
})();
