// The coin: a "NU8" stamped in characters. Its right side comes apart and drifts off (paid on Solana,
// landed on Zcash behind Bonsai). Under the pointer the characters lift off the coin and fall back.
(function () {
  const cv = document.getElementById("coin"); if (!cv) return;
  const c = cv.getContext("2d");
  const W = 740, H = 620, D = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = W * D; cv.height = H * D; c.scale(D, D);
  const CW = 9, CH = 14, COLS = Math.floor(W / CW), ROWS = Math.floor(H / CH);
  const X0 = W * 0.44, Y0 = H * 0.5, R = 252;
  const m = document.createElement("canvas"); m.width = W; m.height = H;
  const mc = m.getContext("2d");
  mc.fillStyle = "#fff"; mc.textAlign = "center"; mc.textBaseline = "middle";
  const FACE = '"Arial Black","Segoe UI Black",Impact,sans-serif', WORD = "NU8";
  mc.font = "900 214px " + FACE;
  const size = Math.floor(214 * Math.min(1, 372 / mc.measureText(WORD).width));   // the word must sit inside the rim
  mc.font = "900 " + size + "px " + FACE;
  mc.fillText(WORD, X0, Y0 + 8);
  const md = mc.getImageData(0, 0, W, H).data;
  const A = (x, y) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= W || y >= H) return 0; return md[(y * W + x) * 4 + 3] > 120 ? 1 : 0; };
  const hsh = (a, b, s) => { const v = Math.sin(a * 127.1 + b * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };
  const RAMP = " .·:-=+*x#%@";
  const sm = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };

  // Fixed per cell, computed once: where it sits on the coin and how bright it is.
  const cells = [];
  for (let r = 0; r < ROWS; r++) for (let q = 0; q < COLS; q++) {
    const x = q * CW + CW / 2, y = r * CH + CH / 2, dx = (x - X0) / R, dy = (y - Y0) / R, d = Math.hypot(dx, dy);
    if (d > 1) continue;
    const lit = (-dx - dy) * 0.707;
    let b;
    if (d > 0.9) b = 0.62 + 0.38 * lit;
    else if (d > 0.84) b = 0.1;
    else { b = 0.2 + 0.07 * lit; if (A(x, y)) b = 0.93 + 0.07 * lit; else if (A(x - 7, y - 7)) b = 0.02; }
    cells.push({ q, r, x, y, b, p: sm(0.38, 1.02, dx) * 0.93, h: hsh(q, r, 1), k: hsh(q, r, 2), j: hsh(q, r, 3), g: hsh(q, r, 4), heat: 0, ox: 0, oy: 0 });
  }
  const ptr = { x: -999, y: -999, on: false, vx: 0, vy: 0 };
  const at = (e) => { const b = cv.getBoundingClientRect(), x = (e.clientX - b.left) * W / b.width, y = (e.clientY - b.top) * H / b.height; ptr.vx = x - ptr.x; ptr.vy = y - ptr.y; ptr.x = x; ptr.y = y; ptr.on = true; };
  cv.addEventListener("pointermove", at); cv.addEventListener("pointerdown", at);
  cv.addEventListener("pointerleave", () => { ptr.on = false; ptr.x = ptr.y = -999; });

  const still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  function draw(t) {
    c.clearRect(0, 0, W, H);
    c.font = '12px "Martian Mono",ui-monospace,monospace'; c.textBaseline = "top";
    const RAD = 96;
    for (const s of cells) {
      // pointer: characters near it heat up, lift off along the push, then cool and return
      if (ptr.on) {
        const dx = s.x - ptr.x, dy = s.y - ptr.y, d = Math.hypot(dx, dy);
        if (d < RAD) {
          const f = 1 - d / RAD; s.heat = Math.min(1, s.heat + f * 0.5);
          const n = d || 1; s.ox += (dx / n) * f * 9 + ptr.vx * f * 0.25; s.oy += (dy / n) * f * 9 + ptr.vy * f * 0.25;
        }
      }
      s.heat *= 0.93; s.ox *= 0.9; s.oy *= 0.9;
      let b = Math.min(1, Math.max(0, s.b + 0.035 * Math.sin(t * 1.6 + s.q * 0.35 + s.r * 0.2)));
      let px = s.q * CW, py = s.r * CH, alpha = 1; const free = s.h < s.p;
      if (free) {
        const drift = (t * 14 * (0.3 + s.k)) % 60;
        px += s.p * s.k * 250 + drift * s.p; py += (s.j - 0.5) * 90 * s.p;
        alpha = Math.max(0, 0.75 - s.p * s.k * 0.75 - drift / 140);
      }
      px += s.ox; py += s.oy;
      let gi = Math.floor(b * (RAMP.length - 1));
      if (free) gi = Math.max(1, Math.min(gi, 3 + ((Math.floor(t * 3 + s.h * 9)) % 3)));
      if (s.heat > 0.25) gi = Math.max(2, Math.min(RAMP.length - 1, gi + ((Math.floor(t * 9 + s.h * 7)) % 3) - 1));
      const ch = RAMP[gi]; if (ch === " ") continue;
      c.globalAlpha = Math.min(1, alpha + s.heat * 0.5);
      c.fillStyle = s.heat > 0.18 ? "#F4B728" : free ? (s.g < 0.4 ? "#F4B728" : "#615C53") : (b > 0.78 ? "#F4B728" : b > 0.42 ? "#EDE8DC" : "#6B665C");
      c.fillText(ch, px, py);
    }
    c.globalAlpha = 1; ptr.vx *= 0.6; ptr.vy *= 0.6;
  }
  const t0 = performance.now(); let last = 0, seen = true;
  if ("IntersectionObserver" in window) new IntersectionObserver((e) => { seen = e[0].isIntersecting; }).observe(cv);
  function loop(now) {
    requestAnimationFrame(loop);
    if (!seen || document.hidden || now - last < (ptr.on ? 33 : 66)) return;   // 30 fps under the pointer, 15 at rest
    last = now; draw((now - t0) / 1000 + 3);
  }
  (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()).then(() => { draw(3); if (!still) requestAnimationFrame(loop); });
})();
