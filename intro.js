/* AMADEUS opening sequence for /amadeus/: tracked fish (OBB + head arrow) wander under a lamp,
   then assemble into the wordmark. The home page (iframe behind the overlay) is revealed, then loaded for real. */
(() => {
  "use strict";

  const root = document.documentElement;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const HOME = "/";
  const JP = root.lang === "ja";
  const WORDMARK_SRC = "/assets/wordmark_intro.webp";
  const WORDMARK_ASPECT = 429 / 1200;
  const WANDER_MS = 5000;
  const GATHER_MAX_MS = 3200;
  const EXIT_MS = 1000;
  const TEXT = JP
    ? { tag: "MULTI-ANIMAL TRACKING SOFTWARE", enter: "サイトに入る", skip: "スキップ" }
    : { tag: "MULTI-ANIMAL TRACKING SOFTWARE", enter: "Enter the site", skip: "Skip intro" };

  const overlay = document.createElement("div");
  overlay.className = "amd-intro";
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
  let gatherRequested = false;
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
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = view.width;
    H = view.height;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Measure the untransformed title box, not the wordmark image: the image's reveal
    // (clip-path / transform) makes its box unreliable in iOS Safari.
    const box = title.getBoundingClientRect();
    titleRect = {
      left: box.left - ox,
      top: box.top - oy,
      width: box.width,
      height: box.width * WORDMARK_ASPECT,
    };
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
    return picked.map(p => ({ u: p[0] / sw, v: p[1] / sh, color: `rgb(${p[2]},${p[3]},${p[4]})` }));
  }

  // Colour along the wordmark's gradient, used until the real pixel colour is known.
  const GRADIENT = [[0, 0, 200, 255], [0.45, 10, 80, 255], [0.6, 138, 31, 176], [0.72, 255, 16, 64], [1, 255, 64, 16]];
  function gradientColor(u) {
    let i = 1;
    while (i < GRADIENT.length - 1 && u > GRADIENT[i][0]) i++;
    const [u0, ...c0] = GRADIENT[i - 1], [u1, ...c1] = GRADIENT[i];
    const k = (u - u0) / (u1 - u0);
    return `rgb(${c0.map((c, j) => Math.round(c + (c1[j] - c) * k)).join(",")})`;
  }

  function makeAgents() {
    const n = W < 640 ? 120 : 220;
    agents = Array.from({ length: n }, (_, i) => {
      const u = Math.random();
      return {
        u, v: 0.5, color: gradientColor(u),
        x: Math.random() * W,
        y: Math.random() * H,
        h: Math.random() * Math.PI * 2,
        turn: 0,
        speed: 40 + Math.random() * 60,
        cruise: 50 + Math.random() * 70,
        pauseUntil: 0,
        delay: Math.random() * 450,
        arrived: false,
        id: i + 1,
        ph: Math.random() * Math.PI * 2,
        eff: 0,          // swimming effort 0..1 (fleeing / gathering), drives tail-beat rate and amplitude
        burst: false,
      };
    });
  }

  // Pair agents with wordmark targets left-to-right so their placeholder colours stay put.
  function assignTargets() {
    const targets = sampleWordmark(agents.length).sort((a, b) => a.u - b.u);
    const order = agents.slice().sort((a, b) => a.u - b.u);
    order.forEach((a, i) => {
      const t = targets[Math.floor(i * targets.length / order.length)];
      a.u = t.u; a.v = t.v; a.color = t.color;
    });
    targetsReady = true;
  }

  function targetOf(a) {
    return { x: titleRect.left + a.u * titleRect.width, y: titleRect.top + a.v * titleRect.height };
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

    if (phase === "wander" && targetsReady && (gatherRequested || t > WANDER_MS)) setPhase("gather", now);
    if (phase === "gather") {
      const done = agents.every(a => a.arrived);
      if (done || t > GATHER_MAX_MS) setPhase("formed", now);
    }

    for (const a of agents) {
      // calm cruising beats slowly; fleeing the light or gathering beats hard and fast
      a.eff += ((a.burst ? 1 : 0) - a.eff) * Math.min(1, dt * 6);
      a.burst = false;
      a.ph += dt * (3 + Math.min(a.speed, 120) * 0.05 + a.eff * 20);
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
          a.speed = Math.max(a.speed, 140 * (1 - d / 170) + 40);
          a.pauseUntil = 0;
          a.burst = true;
        }
        // keep inside the viewport
        const m = 30;
        if (a.x < m || a.x > W - m || a.y < m || a.y > H - m) {
          a.h += angleDiff(a.h, Math.atan2(H / 2 - a.y, W / 2 - a.x)) * dt * 4;
        }
      } else {
        const tg = targetOf(a);
        const dx = tg.x - a.x, dy = tg.y - a.y, d = Math.hypot(dx, dy);
        if (phase === "gather" && t < a.delay) {
          a.speed *= 0.9;
        } else if (d < 14) {
          a.x += dx * Math.min(1, dt * 7);
          a.y += dy * Math.min(1, dt * 7);
          a.speed = 0;
          if (d < 0.8) a.arrived = true;
          continue;
        } else {
          const turnMax = 9 * dt;
          const diff = angleDiff(a.h, Math.atan2(dy, dx));
          a.h += Math.max(-turnMax, Math.min(turnMax, diff));
          a.speed = Math.min(900, Math.max(80, d * 2.6));
          a.burst = true;
        }
      }
      a.x += Math.cos(a.h) * a.speed * dt;
      a.y += Math.sin(a.h) * a.speed * dt;
    }
  }

  // Slender teardrop fish; the rear of the body undulates and the tail fin follows the spine.
  const FISH_N = 16;
  const spine = Array.from({ length: FISH_N + 1 }, () => ({ x: 0, y: 0, half: 0 }));
  function drawFish(L, W, phase, eff) {
    const amp = W * (0.26 + 0.14 * eff);
    for (let i = 0; i <= FISH_N; i++) {
      const t = i / FISH_N;                        // 0 = nose, 1 = tail root
      const bend = Math.max(0, t - 0.35) / 0.65;   // front stays rigid
      const p = spine[i];
      p.x = L * (0.48 - t * 0.82);
      p.y = amp * bend * bend * Math.sin(phase - t * 3.0);
      p.half = W * 0.36 * (t < 0.3
        ? Math.sqrt(Math.sin((t / 0.3) * Math.PI / 2))
        : 0.28 + 0.72 * (1 - (t - 0.3) / 0.7));
    }
    const side = (s, i) => {
      const q = spine[Math.min(FISH_N, i + 1)], r = spine[Math.max(0, i - 1)], p = spine[i];
      const a = Math.atan2(q.y - r.y, q.x - r.x);
      ctx.lineTo(p.x + Math.sin(a) * p.half * s, p.y - Math.cos(a) * p.half * s);
    };
    ctx.beginPath();
    for (let i = 0; i <= FISH_N; i++) side(1, i);
    for (let i = FISH_N; i >= 0; i--) side(-1, i);
    ctx.closePath();
    ctx.fill();
    const e = spine[FISH_N], f = spine[FISH_N - 2];
    const a = Math.atan2(e.y - f.y, e.x - f.x) + 0.35 * Math.sin(phase - 4.1);
    const fl = L * 0.16, fs = 0.55;
    const bx = e.x - Math.cos(a) * L * 0.03, by = e.y - Math.sin(a) * L * 0.03;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + Math.cos(a - fs) * fl, by + Math.sin(a - fs) * fl);
    ctx.quadraticCurveTo(bx + Math.cos(a) * fl * 0.65, by + Math.sin(a) * fl * 0.65,
                         bx + Math.cos(a + fs) * fl, by + Math.sin(a + fs) * fl);
    ctx.closePath();
    ctx.fill();
  }

  function drawAgent(a, L, Wd, alpha, labelled) {
    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.rotate(a.h);
    ctx.globalAlpha = alpha * 0.55;
    ctx.fillStyle = "#d7dfe2";
    drawFish(L, Wd, a.ph, a.eff);
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = a.color;
    ctx.fillStyle = a.color;
    ctx.lineWidth = 1.3;
    ctx.strokeRect(-L / 2, -Wd / 2, L, Wd);
    ctx.beginPath();
    ctx.moveTo(L / 2 + L * 0.42, 0);
    ctx.lineTo(L / 2, -Wd * 0.5);
    ctx.lineTo(L / 2, Wd * 0.5);
    ctx.closePath();
    ctx.globalAlpha = alpha * 0.8;
    ctx.fill();
    ctx.restore();
    if (labelled) {
      ctx.globalAlpha = alpha * 0.8;
      ctx.fillStyle = a.color;
      ctx.fillText(String(a.id).padStart(3, "0"), a.x + L * 0.7, a.y - L * 0.6);
    }
  }

  function draw(now) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#04070a";
    ctx.fillRect(0, 0, W, H);

    // faint arena grid
    ctx.strokeStyle = "rgba(120, 190, 200, 0.05)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = (W / 2) % 48; x < W; x += 48) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); }
    for (let y = (H / 2) % 48; y < H; y += 48) { ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); }
    ctx.stroke();

    // the lamp
    const R = Math.max(W, H) * 0.42;
    const g = ctx.createRadialGradient(light.x, light.y, 0, light.x, light.y, R);
    g.addColorStop(0, "rgba(255, 214, 150, 0.20)");
    g.addColorStop(0.35, "rgba(230, 168, 60, 0.07)");
    g.addColorStop(1, "rgba(230, 168, 60, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    const scale = titleRect.width / 760;
    const L = Math.max(9, 15 * scale), Wd = L * 0.3;
    const t = now - phaseStart;
    let fade = 1;
    if (phase === "formed" || phase === "exit") fade = Math.max(0, 1 - (phase === "formed" ? t : 1200) / 1200);
    ctx.font = `${Math.max(8, 9 * scale)}px ui-monospace, Consolas, monospace`;

    for (const a of agents) {
      const d = Math.hypot(a.x - light.x, a.y - light.y);
      const lit = phase === "wander" ? 0.3 + 0.7 * Math.max(0, 1 - d / (R * 0.9)) : 1;
      if (fade > 0) drawAgent(a, L, Wd, lit * fade, phase === "wander" && a.id % 11 === 0 && lit > 0.5);
    }
    ctx.globalAlpha = 1;

    // iris ring during exit
    if (iris) {
      const r = irisRadius(now);
      ctx.strokeStyle = "rgba(230, 168, 60, 0.9)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(iris.x, iris.y, r + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  function setPhase(next, now) {
    if (phase === next) return;
    phase = next;
    phaseStart = now;
    if (next === "gather") overlay.classList.add("is-gathering");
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
  overlay.addEventListener("pointerdown", e => {
    if (e.target === skipBtn) return;
    light.user = true;
    light.tx = e.clientX - ox;
    light.ty = e.clientY - oy;
    if (phase === "wander") gatherRequested = true;
    else if (phase === "formed" && overlay.classList.contains("is-ready") && e.target !== enterBtn) enter(e.clientX - ox, e.clientY - oy);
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

  // Load the home page behind the overlay only after the wordmark, so they don't compete.
  const home = document.querySelector(".amd-home");
  const loadHome = () => { if (home && !home.src) home.src = home.dataset.src; };
  wordmark.decode().then(() => { assignTargets(); loadHome(); }, finish);
})();
