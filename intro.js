/* AMADEUS opening sequence for /amadeus/: tracked fish (OBB + head arrow) wander under a lamp,
   then assemble into the wordmark. The home page (iframe behind the overlay) is revealed, then loaded for real. */
(() => {
  "use strict";

  const root = document.documentElement;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const JP = root.lang === "ja";
  const HOME = JP ? "/jp/" : "/";   // /jp/amadeus/ opens the Japanese home page
  const WORDMARK_SRC = "/assets/wordmark_intro.webp";
  const WORDMARK_ASPECT = 429 / 1200;
  const WANDER_MS = 3000;            // searching
  // Gather timeline (from the moment the fish start gathering). Both fades last GATHER_MS.
  const GATHER_MS = 1500;            // length of each fade
  const FISH_FADE_DELAY_MS = 500;    // the fish start fading out this long after the gather begins
  const LOGO_DELAY_MS = 1000;        // the wordmark starts fading in this long after the gather begins
  // One easing for both: the fish fade out along its mirror, the wordmark fades in along it.
  const GATHER_EASE = [0.5, 0, 0.75, 0.55];
  const EXIT_MS = 1000;
  const BEAT_PER_SPEED = 0.12;   // rad/s of tail beat per px/s of swimming speed (60 px/s ≈ 1.1 Hz)
  const BEAT_MAX = 24;           // ≈ 3.8 Hz: the readable ceiling, used while gathering
  const BEAT_IDLE = 2.5;         // slow sway when paused or settled in the logo
  const TEXT = JP
    ? { tag: "MULTI-ANIMAL TRACKING SOFTWARE", enter: "サイトに入る", skip: "スキップ" }
    : { tag: "MULTI-ANIMAL TRACKING SOFTWARE", enter: "Enter the site", skip: "Skip intro" };

  const overlay = document.createElement("div");
  overlay.className = "amd-intro";
  overlay.style.setProperty("--amd-gather", `${GATHER_MS}ms`);
  overlay.style.setProperty("--amd-logo-delay", `${LOGO_DELAY_MS}ms`);
  overlay.style.setProperty("--amd-gather-ease", `cubic-bezier(${GATHER_EASE.join(",")})`);
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-label", "AMADEUS");
  overlay.innerHTML = `
    <canvas class="amd-intro__canvas" aria-hidden="true"></canvas>
    <div class="amd-intro__title">
      <img class="amd-intro__wordmark" src="${WORDMARK_SRC}" alt="AMADEUS" width="1200" height="429">
      <p class="amd-intro__tagline"></p>
    </div>
    <button class="amd-intro__enter" type="button" aria-label="${TEXT.enter}">ENTER</button>
    <button class="amd-intro__skip" type="button" aria-label="${TEXT.skip}">SKIP</button>`;
  root.appendChild(overlay);

  const canvas = overlay.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const title = overlay.querySelector(".amd-intro__title");
  const wordmark = overlay.querySelector(".amd-intro__wordmark");
  const tagline = overlay.querySelector(".amd-intro__tagline");
  const enterBtn = overlay.querySelector(".amd-intro__enter");
  const skipBtn = overlay.querySelector(".amd-intro__skip");

  let W = 0, H = 0, ox = 0, oy = 0, dpr = 1;
  let titleRect = null;
  let agents = [];
  let targetsReady = false;
  let phase = "wander";            // wander -> gather -> formed -> exit
  let phaseStart = performance.now();
  let start = phaseStart;
  let last = phaseStart;
  let raf = 0;
  let iris = null;                 // {x, y, t0, rMax}
  const light = { x: 0, y: 0, tx: 0, ty: 0, user: false };

  function resize() {
    // Size everything from the overlay's own box: in-app browsers (Slack, etc.) can report
    // a window.innerHeight that differs from it, which stretched the canvas.
    const view = overlay.getBoundingClientRect();
    ox = view.left;
    oy = view.top;
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);   // thin strokes stay crisp enough; far fewer pixels
    W = view.width;
    H = view.height;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Measure the untransformed title box, not the wordmark image: the image's reveal
    // (transform) makes its box unreliable in iOS Safari.
    const box = title.getBoundingClientRect();
    titleRect = {
      left: box.left - ox,
      top: box.top - oy,
      width: box.width,
      height: box.width * WORDMARK_ASPECT,
    };
    buildFishGeometry();
    buildLamp();
  }

  /* Sample opaque wordmark pixels -> normalized targets with their own colour. */
  function sampleWordmark(count) {
    const sw = 600, sh = Math.round(sw * wordmark.naturalHeight / wordmark.naturalWidth);
    const off = document.createElement("canvas");
    off.width = sw; off.height = sh;
    const octx = off.getContext("2d", { willReadFrequently: true });
    octx.drawImage(wordmark, 0, 0, sw, sh);
    const data = octx.getImageData(0, 0, sw, sh).data;
    const pts = [];
    for (let y = 1; y < sh; y += 2) {
      for (let x = 1; x < sw; x += 2) {
        const i = (y * sw + x) * 4;
        if (data[i + 3] > 200) pts.push([x, y, data[i], data[i + 1], data[i + 2]]);
      }
    }
    // shuffle, then greedily keep points that are not too close (Poisson-like spacing)
    for (let i = pts.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      [pts[i], pts[j]] = [pts[j], pts[i]];
    }
    const minD = Math.sqrt((pts.length * 4) / count) * 0.8;
    const cell = minD, cols = Math.ceil(sw / cell) + 1;
    const grid = new Map();
    const picked = [];
    for (const p of pts) {
      if (picked.length >= count) break;
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
      let ok = true;
      for (let gy = cy - 1; gy <= cy + 1 && ok; gy++) {
        for (let gx = cx - 1; gx <= cx + 1 && ok; gx++) {
          const q = grid.get(gy * cols + gx);
          if (q && Math.hypot(q[0] - p[0], q[1] - p[1]) < minD) ok = false;
        }
      }
      if (ok) { grid.set(cy * cols + cx, p); picked.push(p); }
    }
    return picked.map(p => ({ u: p[0] / sw, v: p[1] / sh, ci: colorIndex(p[2], p[3], p[4]) }));
  }

  // Colour along the wordmark's gradient, used until the real pixel colour is known.
  const GRADIENT = [[0, 0, 200, 255], [0.45, 10, 80, 255], [0.6, 138, 31, 176], [0.72, 255, 16, 64], [1, 255, 64, 16]];
  function gradientColor(u) {
    let i = 1;
    while (i < GRADIENT.length - 1 && u > GRADIENT[i][0]) i++;
    const [u0, ...c0] = GRADIENT[i - 1], [u1, ...c1] = GRADIENT[i];
    const k = (u - u0) / (u1 - u0);
    const [r, g, b] = c0.map((c, j) => c + (c1[j] - c) * k);
    return colorIndex(r, g, b);
  }


  function makeAgents() {
    const n = W < 640 ? 120 : 220;
    agents = Array.from({ length: n }, (_, i) => {
      const u = Math.random();
      const vigor = 0.6 + Math.random() * 0.9;   // individual speed: 0.6x .. 1.5x
      return {
        u, v: 0.5, ci: gradientColor(u), level: 0,
        x: Math.random() * W,
        y: Math.random() * H,
        h: Math.random() * Math.PI * 2,
        turn: 0,
        vigor,
        speed: 50 * vigor,
        cruise: (45 + Math.random() * 30) * vigor,
        pauseUntil: 0,
        delay: Math.random() * 300,
        arrived: false,
        ph: Math.random() * Math.PI * 2,
        beat: 0,         // tail-beat rate (rad/s), smoothed
      };
    });
    drawOrder = agents.slice();
  }

  // Pair agents with wordmark targets left-to-right so their placeholder colours stay put.
  function assignTargets() {
    const targets = sampleWordmark(agents.length).sort((a, b) => a.u - b.u);
    const order = agents.slice().sort((a, b) => a.u - b.u);
    order.forEach((a, i) => {
      const t = targets[Math.floor(i * targets.length / order.length)];
      a.u = t.u; a.v = t.v; a.ci = t.ci;
    });
    targetsReady = true;
  }

  function angleDiff(a, b) {
    let d = b - a;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    return d;
  }

  function update(now, dt) {
    const t = now - phaseStart;
    if (!light.user) {
      const s = (now - start) / 1000;
      light.tx = W * (0.5 + 0.28 * Math.sin(s * 0.7));
      light.ty = H * (0.5 + 0.22 * Math.sin(s * 1.1 + 1));
    }
    light.x += (light.tx - light.x) * Math.min(1, dt * 6);
    light.y += (light.ty - light.y) * Math.min(1, dt * 6);

    if (phase === "wander" && targetsReady && t > WANDER_MS) setPhase("gather", now);   // fixed time, taps do not hurry it
    if (phase === "gather") {
      // fixed length, measured from the gather's own start (t above still holds the search's
      // elapsed time on the frame the gather begins), so it ends with the wordmark's fade-in
      if (now - phaseStart >= GATHER_MS + LOGO_DELAY_MS) setPhase("formed", now);   // wordmark complete
    }

    for (const a of agents) {
      // Tail beat is proportional to swimming speed; while gathering (very fast) it is held
      // at a fixed, still-readable maximum. A settled or paused fish keeps a slow idle sway.
      const gathering = phase !== "wander" && !a.arrived && a.speed > 0;
      const beatTarget = gathering ? BEAT_MAX : Math.min(BEAT_MAX, Math.max(BEAT_IDLE, a.speed * BEAT_PER_SPEED));
      a.beat += (beatTarget - a.beat) * Math.min(1, dt * 6);
      a.ph += a.beat * dt;
      if (phase === "wander") {
        // correlated random walk with stop-and-go, fleeing the lamp
        if (now < a.pauseUntil) { a.speed *= 0.85; }
        else {
          a.turn += (Math.random() - 0.5) * 18 * dt;
          a.turn *= 0.92;
          a.h += a.turn * dt * 3;
          a.speed += (a.cruise - a.speed) * dt * 3;
          if (Math.random() < dt * 0.35) a.pauseUntil = now + 200 + Math.random() * 500;
        }
        const dx = a.x - light.x, dy = a.y - light.y, d = Math.hypot(dx, dy);
        if (d < 170) {
          a.h += angleDiff(a.h, Math.atan2(dy, dx)) * dt * 6;
          a.speed = Math.max(a.speed, (140 * (1 - d / 170) + 40) * a.vigor);
          a.pauseUntil = 0;
        }
        // keep inside the viewport
        const m = 30;
        if (a.x < m || a.x > W - m || a.y < m || a.y > H - m) {
          a.h += angleDiff(a.h, Math.atan2(H / 2 - a.y, W / 2 - a.x)) * dt * 4;
        }
      } else {
        const dx = titleRect.left + a.u * titleRect.width - a.x;
        const dy = titleRect.top + a.v * titleRect.height - a.y;
        const d = Math.hypot(dx, dy);
        if (phase === "gather" && t < a.delay) {
          a.speed *= 0.9;
        } else if (d < 14) {
          a.x += dx * Math.min(1, dt * 12);
          a.y += dy * Math.min(1, dt * 12);
          a.speed = 0;
          if (d < 1) a.arrived = true;
          continue;
        } else {
          const turnMax = 12 * dt;
          const diff = angleDiff(a.h, Math.atan2(dy, dx));
          a.h += Math.max(-turnMax, Math.min(turnMax, diff));
          a.speed = Math.min(1200, Math.max(90, d * 3.3)) * (0.75 + 0.25 * a.vigor);
        }
      }
      a.x += Math.cos(a.h) * a.speed * dt;
      a.y += Math.sin(a.h) * a.speed * dt;
    }
  }

  /* ---------- rendering (batched; geometry shared by all fish) ---------- */

  // Fish outline: N spine samples from nose (t=0) to tail root (t=1). Everything that depends
  // only on t and the fish size is precomputed in resize(); per fish only N sines remain.
  const FISH_N = 8;
  const fishX = new Float32Array(FISH_N + 1);     // local x of each spine sample
  const fishHalf = new Float32Array(FISH_N + 1);  // half width of the body there
  const fishBend = new Float32Array(FISH_N + 1);  // bend weight (front stays rigid)
  const fishLag = new Float32Array(FISH_N + 1);   // wave phase lag along the body
  const sideY = new Float32Array(FISH_N + 1);     // scratch: lateral offset per sample
  const FIN_C = Math.cos(0.55), FIN_S = Math.sin(0.55);
  let fishL = 15, fishW = 4.5;

  function buildFishGeometry() {
    const scale = titleRect.width / 760;
    fishL = Math.max(9, 15 * scale);
    fishW = fishL * 0.3;
    for (let i = 0; i <= FISH_N; i++) {
      const t = i / FISH_N;
      const bend = Math.max(0, t - 0.35) / 0.65;
      fishX[i] = fishL * (0.48 - t * 0.82);
      fishBend[i] = bend * bend;
      fishLag[i] = t * 3.0;
      fishHalf[i] = fishW * 0.36 * (t < 0.3
        ? Math.sqrt(Math.sin((t / 0.3) * Math.PI / 2))
        : 0.28 + 0.72 * (1 - (t - 0.3) / 0.7));
    }
  }

  // The lamp is a pre-rendered radial sprite, blitted each frame instead of a full-screen gradient fill.
  const lamp = document.createElement("canvas");
  let lampR = 0;
  function buildLamp() {
    lampR = Math.max(W, H) * 0.42;
    const size = Math.ceil(lampR * 2 * Math.min(dpr, 1));   // a soft glow needs no hi-dpi pixels
    lamp.width = lamp.height = size;
    const lc = lamp.getContext("2d");
    const g = lc.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(255, 214, 150, 0.20)");
    g.addColorStop(0.35, "rgba(230, 168, 60, 0.07)");
    g.addColorStop(1, "rgba(230, 168, 60, 0)");
    lc.fillStyle = g;
    lc.fillRect(0, 0, size, size);
  }

  // Box colours are quantised to a small palette and fish are drawn grouped by
  // (colour, brightness level): one stroke + one fill call per group instead of per fish.
  const LEVELS = 4;                                  // brightness levels under the lamp
  const palette = [];                                // colour strings
  const paletteIndex = new Map();
  function colorIndex(r, g, b) {
    const q = (v) => Math.min(255, Math.round(v / 24) * 24);
    const key = `rgb(${q(r)},${q(g)},${q(b)})`;
    let i = paletteIndex.get(key);
    if (i === undefined) { i = palette.length; palette.push(key); paletteIndex.set(key, i); }
    return i;
  }
  let drawOrder = [];

  function addBody(a) {
    const c = Math.cos(a.h), s = Math.sin(a.h), x0 = a.x, y0 = a.y;
    const amp = fishW * (0.24 + 0.16 * Math.min(1, a.beat / BEAT_MAX));
    for (let i = 0; i <= FISH_N; i++) sideY[i] = amp * fishBend[i] * Math.sin(a.ph - fishLag[i]);
    // upper edge nose -> tail, lower edge tail -> nose (lateral offset only: bends are small)
    for (let i = 0; i <= FISH_N; i++) {
      const lx = fishX[i], ly = sideY[i] - fishHalf[i];
      if (i === 0) ctx.moveTo(x0 + lx * c - ly * s, y0 + lx * s + ly * c);
      else ctx.lineTo(x0 + lx * c - ly * s, y0 + lx * s + ly * c);
    }
    for (let i = FISH_N; i >= 0; i--) {
      const lx = fishX[i], ly = sideY[i] + fishHalf[i];
      ctx.lineTo(x0 + lx * c - ly * s, y0 + lx * s + ly * c);
    }
    ctx.closePath();
    // tail fin: a small triangle along the last spine segment, swinging a little behind the body
    const ex = fishX[FISH_N], ey = sideY[FISH_N];
    let dx = ex - fishX[FISH_N - 2], dy = ey - sideY[FISH_N - 2];
    const inv = 1 / Math.hypot(dx, dy); dx *= inv; dy *= inv;
    const w = 0.35 * Math.sin(a.ph - 4.1), wc = 1 - w * w * 0.5;   // small-angle rotation
    const fx = dx * wc - dy * w, fy = dx * w + dy * wc;
    const fl = fishL * 0.16, bx = ex - fx * fishL * 0.03, by = ey - fy * fishL * 0.03;
    const p1x = bx + (fx * FIN_C + fy * FIN_S) * fl, p1y = by + (fy * FIN_C - fx * FIN_S) * fl;
    const p2x = bx + (fx * FIN_C - fy * FIN_S) * fl, p2y = by + (fy * FIN_C + fx * FIN_S) * fl;
    ctx.moveTo(x0 + bx * c - by * s, y0 + bx * s + by * c);
    ctx.lineTo(x0 + p1x * c - p1y * s, y0 + p1x * s + p1y * c);
    ctx.lineTo(x0 + p2x * c - p2y * s, y0 + p2x * s + p2y * c);
    ctx.closePath();
  }

  function addBox(a) {
    const c = Math.cos(a.h), s = Math.sin(a.h), hl = fishL / 2, hw = fishW / 2;
    const ux = c * hl, uy = s * hl, vx = -s * hw, vy = c * hw;
    ctx.moveTo(a.x + ux + vx, a.y + uy + vy);
    ctx.lineTo(a.x + ux - vx, a.y + uy - vy);
    ctx.lineTo(a.x - ux - vx, a.y - uy - vy);
    ctx.lineTo(a.x - ux + vx, a.y - uy + vy);
    ctx.closePath();
  }

  function addArrow(a) {
    const c = Math.cos(a.h), s = Math.sin(a.h), hl = fishL / 2, hw = fishW / 2, tip = hl + fishL * 0.42;
    ctx.moveTo(a.x + c * tip, a.y + s * tip);
    ctx.lineTo(a.x + c * hl + s * hw, a.y + s * hl - c * hw);
    ctx.lineTo(a.x + c * hl - s * hw, a.y + s * hl + c * hw);
    ctx.closePath();
  }

  function draw(now) {
    ctx.clearRect(0, 0, W, H);   // background colour and grid are CSS
    ctx.globalAlpha = 1;
    ctx.drawImage(lamp, light.x - lampR, light.y - lampR, lampR * 2, lampR * 2);

    const t = now - phaseStart;
    // fish fade out exactly as the wordmark fades in (same curve), and are gone once it is complete
    const fade = phase === "wander" ? 1
      : phase === "gather" ? 1 - gatherEase(Math.min(1, Math.max(0, t - FISH_FADE_DELAY_MS) / GATHER_MS))
      : 0;
    if (fade > 0) {
      // brightness level under the lamp (wander only)
      const reach = lampR * 0.9;
      for (const a of agents) {
        if (phase !== "wander") { a.level = LEVELS - 1; continue; }
        const d = Math.hypot(a.x - light.x, a.y - light.y);
        a.level = Math.min(LEVELS - 1, Math.floor(Math.max(0, 1 - d / reach) * LEVELS));
      }
      const levelAlpha = (l) => (0.3 + 0.7 * (l + 1) / LEVELS) * fade;

      // bodies: one fill per brightness level
      ctx.fillStyle = "#d7dfe2";
      for (let l = 0; l < LEVELS; l++) {
        ctx.beginPath();
        let any = false;
        for (const a of agents) if (a.level === l) { addBody(a); any = true; }
        if (any) { ctx.globalAlpha = levelAlpha(l) * 0.55; ctx.fill(); }
      }

      // boxes + head arrows: one stroke + one fill per (colour, level) group
      drawOrder.sort((p, q) => (p.ci * LEVELS + p.level) - (q.ci * LEVELS + q.level));
      ctx.lineWidth = 1.3;
      for (let i = 0; i < drawOrder.length;) {
        const a0 = drawOrder[i], ci = a0.ci, l = a0.level;
        let j = i;
        ctx.beginPath();
        while (j < drawOrder.length && drawOrder[j].ci === ci && drawOrder[j].level === l) addBox(drawOrder[j++]);
        ctx.strokeStyle = palette[ci];
        ctx.globalAlpha = levelAlpha(l);
        ctx.stroke();
        ctx.beginPath();
        for (let k = i; k < j; k++) addArrow(drawOrder[k]);
        ctx.fillStyle = palette[ci];
        ctx.globalAlpha = levelAlpha(l) * 0.8;
        ctx.fill();
        i = j;
      }
    }

    // iris ring during exit
    if (iris) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "rgba(230, 168, 60, 0.9)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(iris.x, iris.y, irisRadius(now) + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // The home page behind the overlay (with its playing video) loads only once the fish start
  // gathering, so it does not compete with the opening for bandwidth and CPU.
  const home = document.querySelector(".amd-home");
  function loadHome() {
    if (home && !home.src) home.src = home.dataset.src;
  }

  // CSS cubic-bezier(x1, y1, x2, y2) timing function: progress x (0..1) -> output y.
  function gatherEase(x) {
    const [x1, y1, x2, y2] = GATHER_EASE;
    const bez = (t, a, b) => 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t;
    let lo = 0, hi = 1, u = x;
    for (let i = 0; i < 20; i++) {          // bisection on x(u) = x
      if (bez(u, x1, x2) < x) lo = u; else hi = u;
      u = (lo + hi) / 2;
    }
    return bez(u, y1, y2);
  }

  function setPhase(next, now) {
    if (phase === next) return;
    phase = next;
    phaseStart = now;
    if (next === "gather") {
      overlay.classList.add("is-gathering");
      loadHome();
    }
    if (next === "formed") {
      overlay.classList.add("is-formed");
      typeTagline();
    }
  }

  function typeTagline() {
    let i = 0;
    const step = () => {
      tagline.textContent = TEXT.tag.slice(0, ++i);
      if (i < TEXT.tag.length) setTimeout(step, JP ? 70 : 35);
      else setTimeout(() => {
        overlay.classList.add("is-ready");
        enterBtn.focus({ preventScroll: true });
      }, 250);
    };
    setTimeout(step, 600);
  }

  function irisRadius(now) {
    const p = Math.min(1, Math.max(0, (now - iris.t0) / EXIT_MS));
    const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    return e * iris.rMax;
  }

  function enter(x, y) {
    if (phase === "exit") return;
    phase = "exit";
    phaseStart = performance.now();
    overlay.classList.add("is-leaving");
    iris = {
      x, y, t0: performance.now() + 150,
      rMax: Math.hypot(Math.max(x, W - x), Math.max(y, H - y)) + 10,
    };
  }

  function finish() {
    cancelAnimationFrame(raf);
    location.replace(HOME);
  }

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    update(now, dt);
    draw(now);
    if (iris && now >= iris.t0) {
      const r = irisRadius(now);
      const mask = `radial-gradient(circle at ${iris.x}px ${iris.y}px, transparent ${r}px, #000 ${r + 1.5}px)`;
      overlay.style.maskImage = mask;
      overlay.style.webkitMaskImage = mask;
      if (now - iris.t0 >= EXIT_MS) { finish(); return; }
    }
    raf = requestAnimationFrame(frame);
  }

  function onMotionPreferenceChange() {
    if (reducedMotion.matches) finish();
  }

  function onKey(e) {
    if (e.key === "Escape") finish();
  }

  overlay.addEventListener("pointermove", e => {
    light.user = true;
    light.tx = e.clientX - ox;
    light.ty = e.clientY - oy;
  });
  // A tap moves the searchlight there (the fish flee from it); after ENTER appears it enters.
  overlay.addEventListener("pointerdown", e => {
    if (e.target === skipBtn) return;
    light.user = true;
    light.tx = e.clientX - ox;
    light.ty = e.clientY - oy;
    if (phase === "formed" && overlay.classList.contains("is-ready") && e.target !== enterBtn) enter(e.clientX - ox, e.clientY - oy);
  });
  enterBtn.addEventListener("click", () => {
    const r = enterBtn.getBoundingClientRect();
    enter(r.left + r.width / 2 - ox, r.top + r.height / 2 - oy);
  });
  skipBtn.addEventListener("click", finish);
  window.addEventListener("keydown", onKey);
  new ResizeObserver(resize).observe(overlay);
  reducedMotion.addEventListener("change", onMotionPreferenceChange);

  // Start at once; the wordmark only matters when the animals gather.
  resize();
  light.x = light.tx = W / 2;
  light.y = light.ty = H / 2;
  makeAgents();
  start = last = phaseStart = performance.now();
  raf = requestAnimationFrame(frame);

  wordmark.decode().then(assignTargets, finish);
})();
