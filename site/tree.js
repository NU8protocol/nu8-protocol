// The tree: the logo itself, taken apart into its own characters. Each character of the picture is a
// small sprite; under the pointer they heat up, lift off the tree and drift back, and a few characters
// fall from the canopies like leaves.
(function () {
  const cv = document.getElementById("tree"); if (!cv) return;
  const c = cv.getContext("2d");
  const W = 680, H = 580;                           // the scene, in its own units
  const SIDE = 560, TALL = 1.05;                    // the picture, centred in the scene and drawn a touch taller
  const still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Screen pixels per scene unit: the canvas is drawn at the exact size it takes on this screen, so the
  // browser never rescales it (a rescaled canvas is what makes small characters look soft).
  const density = () => Math.max(0.5, Math.min(3, (cv.getBoundingClientRect().width || W) / W * (window.devicePixelRatio || 1)));
  let D = 1, PW = 0, PH = 0, sprites = [], atlas = null, gold = [];
  const img = new Image();
  img.onload = start; img.src = cv.dataset.src || (density() * SIDE > 1000 ? "assets/tree-2x.png" : "assets/tree.png");

  function build() {
    D = density(); PW = Math.round(W * D); PH = Math.round(H * D);
    cv.width = PW; cv.height = PH;
    // The picture at the canvas's own resolution, its black made transparent so it sits on the page.
    const sp = document.createElement("canvas"); sp.width = PW; sp.height = PH;
    const sc = sp.getContext("2d", { willReadFrequently: true });
    sc.imageSmoothingEnabled = true; sc.imageSmoothingQuality = "high";
    sc.drawImage(img, Math.round((W - SIDE) / 2 * D), Math.round((H - SIDE * TALL) / 2 * D), Math.round(SIDE * D), Math.round(SIDE * TALL * D));
    const im = sc.getImageData(0, 0, PW, PH), d = im.data;
    for (let p = 0; p < d.length; p += 4) {
      const m = Math.max(d[p], d[p + 1], d[p + 2]);
      if (m < 16) { d[p + 3] = 0; continue; }
      const a = Math.min(1, (m - 16) / 60), k = Math.min(255 / m, 1 / a);
      d[p] *= k; d[p + 1] *= k; d[p + 2] *= k; d[p + 3] = a * 255;
    }

    // Find the characters: ink on a coarse grid, joined into connected groups. A group is one character
    // (or one piece of the rim); anything larger is cut into character-sized pieces.
    const CS = Math.max(2, Math.round(2 * D)), GW = Math.ceil(PW / CS), GH = Math.ceil(PH / CS);
    const ink = new Uint8Array(GW * GH), label = new Int32Array(GW * GH).fill(-1);
    for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) if (d[(y * PW + x) * 4 + 3] > 70) ink[Math.floor(y / CS) * GW + Math.floor(x / CS)] = 1;
    const groups = [], stack = [], MAX = 8, PIECE = 6;
    for (let i = 0; i < ink.length; i++) {
      if (!ink[i] || label[i] !== -1) continue;
      const mine = []; stack.push(i); label[i] = -2;
      while (stack.length) {
        const q = stack.pop(), x = q % GW, y = (q - x) / GW; mine.push(q);
        for (const n of [x > 0 ? q - 1 : -1, x < GW - 1 ? q + 1 : -1, y > 0 ? q - GW : -1, y < GH - 1 ? q + GW : -1]) if (n >= 0 && ink[n] && label[n] === -1) { label[n] = -2; stack.push(n); }
      }
      let x0 = GW, y0 = GH, x1 = 0, y1 = 0;
      for (const q of mine) { const x = q % GW, y = (q - x) / GW; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 - x0 < MAX && y1 - y0 < MAX) { for (const q of mine) label[q] = groups.length; groups.push(mine); continue; }
      const parts = new Map();
      for (const q of mine) { const x = q % GW, y = (q - x) / GW, key = Math.floor((x - x0) / PIECE) + "," + Math.floor((y - y0) / PIECE); if (!parts.has(key)) parts.set(key, []); parts.get(key).push(q); }
      for (const part of parts.values()) { for (const q of part) label[q] = groups.length; groups.push(part); }
    }

    // One sprite per character, packed into an atlas that holds only that character's own pixels.
    const AW = 2048; let ax = 0, ay = 0, rowH = 0; sprites = []; gold = [];
    for (let g = 0; g < groups.length; g++) {
      let x0 = GW, y0 = GH, x1 = 0, y1 = 0;
      for (const q of groups[g]) { const x = q % GW, y = (q - x) / GW; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const s = { g, x: x0 * CS, y: y0 * CS, w: Math.min(PW, (x1 + 1) * CS) - x0 * CS, h: Math.min(PH, (y1 + 1) * CS) - y0 * CS, heat: 0, ox: 0, oy: 0 };
      if (ax + s.w + 2 > AW) { ax = 0; ay += rowH + 2; rowH = 0; }
      s.ax = ax; s.ay = ay; ax += s.w + 2; if (s.h > rowH) rowH = s.h;
      s.cx = (s.x + s.w / 2) / D; s.cy = (s.y + s.h / 2) / D; s.ph = s.cx * 0.03 + s.cy * 0.018;
      sprites.push(s);
    }
    atlas = document.createElement("canvas"); atlas.width = AW; atlas.height = ay + rowH + 2;
    const ac = atlas.getContext("2d"), aim = ac.createImageData(atlas.width, atlas.height), ad = aim.data;
    for (const s of sprites) {
      let r = 0, b = 0;
      for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
        const px = s.x + x, py = s.y + y;
        if (label[Math.floor(py / CS) * GW + Math.floor(px / CS)] !== s.g) continue;
        const p = (py * PW + px) * 4, o = ((s.ay + y) * AW + s.ax + x) * 4;
        ad[o] = d[p]; ad[o + 1] = d[p + 1]; ad[o + 2] = d[p + 2]; ad[o + 3] = d[p + 3]; r += d[p]; b += d[p + 2];
      }
      if (b < r * 0.55 && s.cy < H * 0.6 && s.cy > H * 0.3) gold.push(s);
    }
    ac.putImageData(aim, 0, 0);
    cv.dataset.sprites = sprites.length; cv.dataset.density = D.toFixed(3);
  }

  function start() {
    build();
    const ptr = { x: -999, y: -999, on: false, vx: 0, vy: 0 };
    const at = (e) => { const q = cv.getBoundingClientRect(), x = (e.clientX - q.left) * W / q.width, y = (e.clientY - q.top) * H / q.height; ptr.vx = ptr.on ? x - ptr.x : 0; ptr.vy = ptr.on ? y - ptr.y : 0; ptr.x = x; ptr.y = y; ptr.on = true; };
    cv.addEventListener("pointermove", at); cv.addEventListener("pointerdown", at);
    cv.addEventListener("pointerleave", () => { ptr.on = false; ptr.x = ptr.y = -999; });

    const LEAF = "*+x%", leaves = [];
    const seed = (l, t) => { const s = gold[Math.floor(Math.random() * gold.length)] || { cx: W / 2, cy: H / 3 }; l.x = s.cx; l.y = s.cy + 6; l.t0 = t + Math.random() * 3; l.life = 4.5 + Math.random() * 3; l.sw = Math.random() * 6.28; l.ch = LEAF[Math.floor(Math.random() * LEAF.length)]; };
    for (let i = 0; i < 16; i++) { const l = {}; seed(l, -Math.random() * 7); leaves.push(l); }

    function draw(t) {
      c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, PW, PH);
      const RAD = 96, hot = [];
      for (const s of sprites) {
        // pointer: characters near it heat up, lift off along the push, then cool and drift back
        if (ptr.on) {
          const dx = s.cx - ptr.x, dy = s.cy - ptr.y, q = Math.hypot(dx, dy);
          if (q < RAD) { const f = 1 - q / RAD, n = q || 1; s.heat = Math.min(1, s.heat + f * 0.5); s.ox += (dx / n) * f * 8 + ptr.vx * f * 0.25; s.oy += (dy / n) * f * 8 + ptr.vy * f * 0.25; }
        }
        s.heat *= 0.93; s.ox *= 0.9; s.oy *= 0.9;
        c.globalAlpha = Math.min(1, 0.9 + 0.07 * Math.sin(t * 1.6 + s.ph) + s.heat * 0.2);
        c.drawImage(atlas, s.ax, s.ay, s.w, s.h, s.x + s.ox * D, s.y + s.oy * D, s.w, s.h);
        if (s.heat > 0.06) hot.push(s);
      }
      if (hot.length) {
        c.globalCompositeOperation = "lighter";
        for (const s of hot) { c.globalAlpha = s.heat * 0.5; c.drawImage(atlas, s.ax, s.ay, s.w, s.h, s.x + s.ox * D, s.y + s.oy * D, s.w, s.h); }
        c.globalCompositeOperation = "source-over";
      }
      c.globalAlpha = 1; ptr.vx *= 0.6; ptr.vy *= 0.6;
      if (still) return;
      c.setTransform(D, 0, 0, D, 0, 0);
      c.font = '500 12px "Martian Mono",ui-monospace,monospace'; c.textBaseline = "middle"; c.textAlign = "center"; c.fillStyle = "#F0B32A";
      for (const l of leaves) {
        const a = t - l.t0; if (a < 0) continue;
        if (a > l.life) { seed(l, t); continue; }
        c.globalAlpha = Math.min(1, a * 2) * Math.min(1, (1 - a / l.life) / 0.35) * 0.8;   // stays visible on the way down, fades near the ground
        c.fillText(l.ch, l.x + Math.sin(a * 1.7 + l.sw) * 10 + a * 5, l.y + a * 28 + a * a * 3);
      }
      c.globalAlpha = 1;
    }
    const t0 = performance.now(); let last = 0, seen = true;
    if ("IntersectionObserver" in window) new IntersectionObserver((e) => { seen = e[0].isIntersecting; }).observe(cv);
    function loop(now) {
      requestAnimationFrame(loop);
      if (!seen || document.hidden || now - last < (ptr.on ? 33 : 66)) return;   // 30 fps under the pointer, 15 at rest
      last = now; draw((now - t0) / 1000);
    }
    (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()).then(() => { draw(0); if (!still) requestAnimationFrame(loop); });
    // The page was resized or zoomed: cut the characters again at the new size.
    let again = 0;
    const refit = () => { clearTimeout(again); again = setTimeout(() => { if (Math.abs(density() - D) > 0.02) { build(); draw((performance.now() - t0) / 1000); } }, 250); };
    window.addEventListener("resize", refit);
    if ("ResizeObserver" in window) new ResizeObserver(refit).observe(cv);
  }
})();
