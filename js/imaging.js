// Traitement d'image : chargement, détection des bords, redressement, filtres.
'use strict';
const Imaging = (() => {
  const MAX = 2400;

  function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  function ctx2d(c) { return c.getContext('2d', { willReadFrequently: true }); }

  // Charge une photo (orientation EXIF respectée par le navigateur), réduite à 2400 px max.
  function load(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const s = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
        const c = canvas(Math.round(img.naturalWidth * s), Math.round(img.naturalHeight * s));
        ctx2d(c).drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); res(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Image illisible')); };
      img.src = url;
    });
  }

  function scaled(src, maxSide) {
    const s = Math.min(1, maxSide / Math.max(src.width, src.height));
    const c = canvas(Math.max(1, Math.round(src.width * s)), Math.max(1, Math.round(src.height * s)));
    const x = ctx2d(c); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  function rotate(src) {
    const c = canvas(src.height, src.width), x = ctx2d(c);
    x.translate(c.width, 0); x.rotate(Math.PI / 2); x.drawImage(src, 0, 0);
    return c;
  }

  // ---------- Détection des bords du document ----------
  function otsu(g) {
    const h = new Float64Array(256); for (const v of g) h[v]++;
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * h[i];
    let sB = 0, wB = 0, best = 0, t = 127; const n = g.length;
    for (let i = 0; i < 256; i++) {
      wB += h[i]; if (!wB) continue; const wF = n - wB; if (!wF) break;
      sB += i * h[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2;
      if (v > best) { best = v; t = i; }
    }
    return t;
  }
  function blur(g, w, h) {
    const o = new Uint8ClampedArray(g.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let dy = -2; dy <= 2; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -2; dx <= 2; dx++) { const xx = x + dx; if (xx < 0 || xx >= w) continue; s += g[yy * w + xx]; n++; } }
      o[y * w + x] = s / n;
    }
    return o;
  }
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  function hull(pts) {
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const lo = [], up = [];
    for (const p of pts) { while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length > 1 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }
  const polyArea = p => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
  function toQuad(h) {
    const p = h.slice();
    while (p.length > 4) {
      let mi = 0, ma = Infinity;
      for (let i = 0; i < p.length; i++) {
        const a = p[(i - 1 + p.length) % p.length], b = p[i], c = p[(i + 1) % p.length];
        const ar = Math.abs(cross(a, b, c)); if (ar < ma) { ma = ar; mi = i; }
      }
      p.splice(mi, 1);
    }
    return p.length === 4 ? p : null;
  }
  // Ordonne : haut-gauche, haut-droit, bas-droit, bas-gauche.
  function order(q) {
    const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    const r = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    let k = 0; r.forEach((p, i) => { if (p[0] + p[1] < r[k][0] + r[k][1]) k = i; });
    return r.slice(k).concat(r.slice(0, k));
  }

  // ---------- Détection : plusieurs méthodes proposent des quadrilatères, le mieux soutenu par les bords gagne ----------
  const DW = 420; // taille de travail
  // Gradient couleur : la feuille blanche se distingue d'une table claire par la luminosité ET par la teinte.
  function gradients(d, w, h) {
    const N = w * h, L = new Float32Array(N), A = new Float32Array(N), B = new Float32Array(N);
    for (let i = 0; i < N; i++) { const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2]; L[i] = 0.3 * r + 0.59 * g + 0.11 * b; A[i] = r - g; B[i] = (r + g) / 2 - b; }
    const sm = ch => { // flou 3x3 deux fois
      for (let k = 0; k < 2; k++) { const t = ch.slice();
        for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x;
          ch[i] = (t[i - w - 1] + 2 * t[i - w] + t[i - w + 1] + 2 * t[i - 1] + 4 * t[i] + 2 * t[i + 1] + t[i + w - 1] + 2 * t[i + w] + t[i + w + 1]) / 16; } }
    };
    sm(L); sm(A); sm(B);
    const mag = new Float32Array(N), gx = new Float32Array(N), gy = new Float32Array(N);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x; let best = -1;
      for (const [ch, k] of [[L, 1], [A, 1.6], [B, 1.6]]) {
        const sx = (ch[i - w + 1] + 2 * ch[i + 1] + ch[i + w + 1] - ch[i - w - 1] - 2 * ch[i - 1] - ch[i + w - 1]) * k;
        const sy = (ch[i + w - 1] + 2 * ch[i + w] + ch[i + w + 1] - ch[i - w - 1] - 2 * ch[i - w] - ch[i - w + 1]) * k;
        const m = sx * sx + sy * sy; if (m > best) { best = m; gx[i] = sx; gy[i] = sy; }
      }
      mag[i] = Math.sqrt(best);
    }
    return { mag, gx, gy, L };
  }
  function quantile(arr, q) {
    const h = new Uint32Array(1024); let mx = 0; for (const v of arr) if (v > mx) mx = v;
    if (!mx) return 0; const k = 1023 / mx; for (const v of arr) h[Math.round(v * k)]++;
    let c = 0, n = arr.length * q; for (let i = 0; i < 1024; i++) { c += h[i]; if (c >= n) return i / k; }
    return mx;
  }
  // Zones fermées par un contour : on remplit le fond depuis le bord de l'image, ce qui reste est un objet.
  function regionsFromEdges(mag, w, h, T, grow) {
    const N = w * h; let e = new Uint8Array(N);
    for (let i = 0; i < N; i++) e[i] = mag[i] > T ? 1 : 0;
    for (let r = 0; r < grow; r++) { const t = e.slice();
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (!t[i] && (t[i - 1] | t[i + 1] | t[i - w] | t[i + w])) e[i] = 1; } }
    const bg = new Uint8Array(N), st = [];
    for (let x = 0; x < w; x++) { st.push(x, (h - 1) * w + x); } for (let y = 0; y < h; y++) { st.push(y * w, y * w + w - 1); }
    while (st.length) { const p = st.pop(); if (bg[p] || e[p]) continue; bg[p] = 1; const x = p % w;
      if (x > 0) st.push(p - 1); if (x < w - 1) st.push(p + 1); if (p >= w) st.push(p - w); if (p < N - w) st.push(p + w); }
    const m = new Uint8Array(N); for (let i = 0; i < N; i++) m[i] = bg[i] ? 0 : 1;
    return m;
  }
  function components(mask, w, h, minArea, out) {
    const N = w * h, seen = new Uint8Array(N);
    for (let s = 0; s < N; s++) {
      if (!mask[s] || seen[s]) continue;
      const st = [s]; seen[s] = 1; let area = 0, border = 0;
      const minX = new Int32Array(h).fill(w), maxX = new Int32Array(h).fill(-1);
      while (st.length) { const p = st.pop(), x = p % w, y = (p - x) / w; area++;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border++;
        if (x < minX[y]) minX[y] = x; if (x > maxX[y]) maxX[y] = x;
        if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; st.push(p - 1); }
        if (x < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; st.push(p + 1); }
        if (y > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; st.push(p - w); }
        if (y < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; st.push(p + w); } }
      if (area < minArea || border > (w + h) * 0.2) continue;
      const pts = []; for (let y = 0; y < h; y++) if (maxX[y] >= 0) { pts.push([minX[y], y]); pts.push([maxX[y] + 1, y]); }
      const q = toQuad(hull(pts)); if (!q) continue;
      if (area / polyArea(q) < 0.75) continue;
      out.push(order(q));
    }
  }
  // Ajuste chaque côté sur les vrais bords (droite des moindres carrés), puis recalcule les coins.
  function refine(q, G, w, h, T, d) {
    let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000);
    const RB = Math.max(9, Math.round(Math.max(w, h) * 0.05));
    const lines = [], cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    for (let s = 0; s < 4; s++) {
      const a = q[s], b = q[(s + 1) % 4], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 10) return null;
      const tx = (b[0] - a[0]) / len, ty = (b[1] - a[1]) / len, pts = [];
      let nx = -ty, ny = tx; // normale tournée vers l'extérieur
      if ((a[0] + b[0]) / 2 * nx + (a[1] + b[1]) / 2 * ny < cx * nx + cy * ny) { nx = -nx; ny = -ny; }
      let ns = 0;
      for (let t = 0.06; t <= 0.94; t += 0.6 / Math.max(10, len / 3)) {
        const px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t, prof = [];
        for (let o = -RB; o <= RB; o += 0.5) {
          const x = Math.round(px + nx * o), y = Math.round(py + ny * o); if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) { prof.push(0); continue; }
          const i = y * w + x, m = G.mag[i];
          prof.push(m && Math.abs(G.gx[i] * nx + G.gy[i] * ny) / m > 0.85 ? m : 0); // le bord doit être parallèle au côté
        }
        // tous les bords nets le long de la normale : le bon sera choisi parce qu'il est droit
        for (let k = 1; k < prof.length - 1; k++) if (prof[k] >= T && prof[k] >= prof[k - 1] && prof[k] > prof[k + 1])
          pts.push([px + nx * (-RB + k * 0.5), py + ny * (-RB + k * 0.5), ns, (-RB + k * 0.5)]);
        ns++;
      }
      if (ns < 6 || pts.length < 6) return null;
      // RANSAC : droites qui passent par un bord à beaucoup d'endroits du côté
      const found = [];
      for (let it = 0; it < 160; it++) {
        const p1 = pts[(rnd() * pts.length) | 0], p2 = pts[(rnd() * pts.length) | 0];
        const dx = p2[0] - p1[0], dy = p2[1] - p1[1], l = Math.hypot(dx, dy); if (l < len * 0.25) continue;
        const nx2 = -dy / l, ny2 = dx / l; if (Math.abs(nx2 * nx + ny2 * ny) < 0.97) continue; // presque parallèle au côté
        const per = new Map();
        for (const p of pts) { const e = Math.abs((p[0] - p1[0]) * nx2 + (p[1] - p1[1]) * ny2); if (e < 1.5 && (!per.has(p[2]) || e < per.get(p[2]).e)) per.set(p[2], { p, e }); }
        if (per.size < ns * 0.3) continue;
        const inl = [...per.values()].map(v => v.p), off = inl.reduce((t, p) => t + p[3], 0) / inl.length;
        const dup = found.find(f => Math.abs(f.off - off) < 2);
        if (dup) { if (inl.length > dup.inl.length) { dup.inl = inl; dup.off = off; } } else found.push({ inl, off });
      }
      if (!found.length) { lines.push({ x: a[0], y: a[1], nx: -ty, ny: tx }); continue; }
      const C = Math.max(...found.map(f => f.inl.length));
      // parmi les droites bien soutenues, le bord de la feuille est la plus extérieure (cadres et texte sont dedans)
      // Choix : parmi les droites bien soutenues, dont la bande intérieure est d'une couleur régulière
      // (marge du papier, bandeau d'une carte), la plus extérieure. Une « droite » née des motifs du fond
      // mélange papier et motif à l'intérieur : elle est écartée.
      const col = (x, y) => { x = Math.max(0, Math.min(w - 1, Math.round(x))); y = Math.max(0, Math.min(h - 1, Math.round(y))); const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
      const off2 = Math.max(2, RB * 0.3);
      for (const f of found) {
        const cs = f.inl.map(p => col(p[0] - nx * off2, p[1] - ny * off2));
        const med = [0, 1, 2].map(c => cs.map(v => v[c]).sort((u, v) => u - v)[cs.length >> 1]);
        f.u = cs.filter(v => Math.abs(v[0] - med[0]) + Math.abs(v[1] - med[1]) + Math.abs(v[2] - med[2]) < 50).length / cs.length;
        // et un vrai bord : dedans et dehors diffèrent tout du long
        f.c = f.inl.filter((p, k) => { const o = col(p[0] + nx * off2, p[1] + ny * off2), I = cs[k]; return Math.abs(I[0] - o[0]) + Math.abs(I[1] - o[1]) + Math.abs(I[2] - o[2]) > 45; }).length / cs.length;
      }
      const strong = found.filter(f => f.inl.length >= C * 0.6), maxU = Math.max(...strong.map(f => f.u)), maxC = Math.max(...strong.map(f => f.c));
      const good = strong.filter(f => f.u >= Math.min(0.75, maxU - 0.12) && f.c >= Math.min(0.7, maxC - 0.15));
      const pool = good.length ? good : strong;
      let pick = pool.slice().sort((u, v) => Math.abs(u.off) - Math.abs(v.off))[0];
      // Une droite plus à l'extérieur n'est retenue que si la bande entre les deux fait partie du document
      // (bandeau coloré d'une carte) : différente du fond qui est au-delà, et régulière.
      for (const f of pool.filter(f => f.off > pick.off + 2).sort((u, v) => u.off - v.off)) {
        const gap = f.off - pick.off; let ok = 0; const band = [];
        for (const p of f.inl) {
          const B = col(p[0] - nx * gap / 2, p[1] - ny * gap / 2), O = col(p[0] + nx * off2, p[1] + ny * off2);
          band.push(B); if (Math.abs(B[0] - O[0]) + Math.abs(B[1] - O[1]) + Math.abs(B[2] - O[2]) > 45) ok++;
        }
        const med = [0, 1, 2].map(c => band.map(v => v[c]).sort((u, v) => u - v)[band.length >> 1]);
        const uni = band.filter(v => Math.abs(v[0] - med[0]) + Math.abs(v[1] - med[1]) + Math.abs(v[2] - med[2]) < 50).length / band.length;
        if (ok / f.inl.length >= 0.75 && uni >= 0.75) pick = f; else break;
      }
      const L = fitLine(pick.inl.map(p => [p[0], p[1], 1]));
      const R0 = { x: a[0], y: a[1], nx: -ty, ny: tx };
      lines.push(energy(L, a, b, G, w, h) >= energy(R0, a, b, G, w, h) * 0.6 ? L : R0);
    }
    const out = [];
    for (let s = 0; s < 4; s++) { const p = meet(lines[(s + 3) % 4], lines[s]); if (!p) return null; out.push(p); }
    for (let s = 0; s < 4; s++) if (Math.hypot(out[s][0] - q[s][0], out[s][1] - q[s][1]) > RB * 2.5) return null;
    return out;
  }
  function energy(L, a, b, G, w, h) {
    let e = 0, n = 0;
    for (let t = 0.1; t <= 0.9; t += 0.04) {
      let px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t; const d = (px - L.x) * L.nx + (py - L.y) * L.ny;
      px -= d * L.nx; py -= d * L.ny; let m = 0;
      for (let o = -1; o <= 1; o++) { const x = Math.round(px + L.nx * o), y = Math.round(py + L.ny * o);
        if (x >= 0 && y >= 0 && x < w && y < h) m = Math.max(m, G.mag[y * w + x]); }
      e += m; n++;
    }
    return e / n;
  }
  function fitLine(pts) {
    let sw = 0, mx = 0, my = 0; for (const [x, y, k] of pts) { sw += k; mx += x * k; my += y * k; } mx /= sw; my /= sw;
    let sxx = 0, sxy = 0, syy = 0; for (const [x, y, k] of pts) { const dx = x - mx, dy = y - my; sxx += k * dx * dx; sxy += k * dx * dy; syy += k * dy * dy; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); return { x: mx, y: my, nx: -Math.sin(th), ny: Math.cos(th) };
  }
  function meet(A, B) {
    const det = A.nx * B.ny - A.ny * B.nx; if (Math.abs(det) < 1e-6) return null;
    const ca = A.nx * A.x + A.ny * A.y, cb = B.nx * B.x + B.ny * B.y;
    return [(ca * B.ny - A.ny * cb) / det, (A.nx * cb - ca * B.nx) / det];
  }
  // Note : part du contour réellement présente le long des 4 côtés.
  function support(q, G, w, h, T) {
    let worst = 1, tot = 0;
    for (let s = 0; s < 4; s++) {
      const a = q[s], b = q[(s + 1) % 4], len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(12, Math.round(len / 3));
      let hit = 0;
      for (let k = 1; k < n; k++) {
        const px = a[0] + (b[0] - a[0]) * k / n, py = a[1] + (b[1] - a[1]) * k / n; let m = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const x = Math.round(px + dx), y = Math.round(py + dy);
          if (x >= 0 && y >= 0 && x < w && y < h && G.mag[y * w + x] > m) m = G.mag[y * w + x]; }
        if (m > T) hit++;
      }
      const f = hit / (n - 1); worst = Math.min(worst, f); tot += f;
    }
    return { worst, mean: tot / 4 };
  }
  function plausible(q, w, h) {
    const A = polyArea(q); if (A < w * h * 0.06) return false;
    for (let i = 0; i < 4; i++) { const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
      const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
      const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2));
      if (Math.abs(cos) > 0.6) return false; // angles entre 53° et 127°
      if (cross(a, b, c) > 0 !== cross(q[3], q[0], q[1]) > 0) return false; }
    return true;
  }
  // un côté collé au bord de la photo n'est en général pas un bord de feuille
  // ouverture morphologique : coupe les liaisons fines entre la feuille et un motif clair qui la touche
  function opening(m, w, h, r) {
    const pass = (src, val) => { let a = src;
      for (let k = 0; k < r; k++) { const t = a.slice();
        for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x;
          if (t[i] !== val && (t[i - 1] === val || t[i + 1] === val || t[i - w] === val || t[i + w] === val)) a[i] = val; } }
      return a; };
    return pass(pass(m.slice(), 0), 1);
  }
  // Contraste de part et d'autre de chaque côté : dedans (la marge du papier) uni et différent de dehors.
  function sideContrast(q, d, w, h) {
    const px = (x, y) => { x = Math.max(0, Math.min(w - 1, Math.round(x))); y = Math.max(0, Math.min(h - 1, Math.round(y))); const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
    const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4, off = Math.max(3, Math.max(w, h) * 0.012);
    let worst = 1, tot = 0;
    for (let s = 0; s < 4; s++) {
      const a = q[s], b = q[(s + 1) % 4], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 8) return { worst: 0, mean: 0 };
      let nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
      if ((a[0] + b[0]) / 2 * nx + (a[1] + b[1]) / 2 * ny < cx * nx + cy * ny) { nx = -nx; ny = -ny; }
      let ok = 0, n = 0;
      for (let t = 0.1; t <= 0.9; t += 0.04) {
        const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, I = px(x - nx * off, y - ny * off), O = px(x + nx * off, y + ny * off);
        const dl = Math.abs((I[0] + I[1] + I[2]) - (O[0] + O[1] + O[2])) / 3, dc = Math.abs((I[0] - I[1]) - (O[0] - O[1])) + Math.abs((I[2] - I[1]) - (O[2] - O[1]));
        if (dl + dc * 0.7 > 18) ok++; n++;
      }
      const f = ok / n; worst = Math.min(worst, f); tot += f;
    }
    return { worst, mean: tot / 4 };
  }
  function onFrame(q, w, h) {
    const m = Math.max(w, h) * 0.015;
    for (let s = 0; s < 4; s++) { const a = q[s], b = q[(s + 1) % 4];
      if ((a[0] < m && b[0] < m) || (a[1] < m && b[1] < m) || (a[0] > w - m && b[0] > w - m) || (a[1] > h - m && b[1] > h - m)) return true; }
    return false;
  }
  function detect(src, opts = {}) {
    const sm = scaled(src, DW), w = sm.width, h = sm.height, N = w * h, d = ctx2d(sm).getImageData(0, 0, w, h).data;
    const G = gradients(d, w, h), cand = [];
    // 1) contours fermés, à plusieurs seuils
    for (const qt of [0.6, 0.7, 0.8, 0.88, 0.94]) { const T = quantile(G.mag, qt); if (T > 3) components(regionsFromEdges(G.mag, w, h, T, 1), w, h, N * 0.06, cand); }
    // 2) « blancheur » : le papier est clair et peu coloré, contrairement à une nappe, du bois ou des fleurs
    const Wh = new Uint8ClampedArray(N);
    for (let i = 0; i < N; i++) { const r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2]; Wh[i] = (0.3 * r + 0.59 * gg + 0.11 * b) - 1.1 * (Math.max(r, gg, b) - Math.min(r, gg, b)); }
    const Wb = blur(Wh, w, h), tw = otsu(Wb);
    for (const t2 of [tw, (tw + quantile(Wb, 0.97)) / 2, tw * 0.8]) { const m = new Uint8Array(N); for (let i = 0; i < N; i++) m[i] = Wb[i] > t2 ? 1 : 0; components(opening(m, w, h, 2), w, h, N * 0.04, cand); }
    // 3) zones claires ou sombres (seuil d'Otsu), utile quand la feuille touche presque le bord
    const g = new Uint8ClampedArray(N); for (let i = 0; i < N; i++) g[i] = G.L[i];
    const t = otsu(g);
    for (const bright of [true, false]) { const m = new Uint8Array(N); for (let i = 0; i < N; i++) m[i] = (g[i] > t) === bright ? 1 : 0; components(m, w, h, N * 0.06, cand); }
    const T = Math.max(4, quantile(G.mag, 0.65)), Tn = Math.max(T * 1.5, quantile(G.mag, 0.5) * 4); let best = null;
    for (const c of cand) {
      if (!plausible(c, w, h)) continue;
      let q = c, sp = support(c, G, w, h, T);
      const r = refine(c, G, w, h, Tn, d);
      if (r && plausible(r, w, h)) { const s2 = support(r, G, w, h, T); if (s2.mean >= sp.mean - 0.02) { q = r; sp = s2; } }

      if (sp.worst < 0.6) continue;
      const cs = sideContrast(q, d, w, h);
      if (cs.worst < 0.45) continue;
      const score = sp.mean * sp.worst * cs.worst * cs.mean * Math.sqrt(polyArea(q) / N) * (onFrame(q, w, h) ? 0.3 : 1);
      if (!best || score > best.score) best = { score, q };
    }
    if (!best) return null;
    // Carte : si on n'a trouvé qu'une partie (bandeau coloré qui se confond avec le fond), on prolonge jusqu'au format carte.
    if (opts.ratio) {
      const q = best.q, L01 = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2, L12 = (dist(q[1], q[2]) + dist(q[0], q[3])) / 2;
      const r = trueRatio(q, w, h), long = Math.max(r, 1 / r);
      if (long > opts.ratio * 1.12) {
        const k = long / opts.ratio - 1, horiz = L01 >= L12, opts2 = [];
        // côtés courts : on les allonge vers l'un ou l'autre bout
        for (const end of [0, 1]) {
          const n = q.map(p => p.slice());
          if (horiz) { // côtés 1-2 et 3-0 sont courts : déplacer le haut (0,1) ou le bas (3,2)
            if (end === 0) { n[0] = [q[0][0] + (q[0][0] - q[3][0]) * k, q[0][1] + (q[0][1] - q[3][1]) * k]; n[1] = [q[1][0] + (q[1][0] - q[2][0]) * k, q[1][1] + (q[1][1] - q[2][1]) * k]; }
            else { n[3] = [q[3][0] + (q[3][0] - q[0][0]) * k, q[3][1] + (q[3][1] - q[0][1]) * k]; n[2] = [q[2][0] + (q[2][0] - q[1][0]) * k, q[2][1] + (q[2][1] - q[1][1]) * k]; }
          } else {
            if (end === 0) { n[0] = [q[0][0] + (q[0][0] - q[1][0]) * k, q[0][1] + (q[0][1] - q[1][1]) * k]; n[3] = [q[3][0] + (q[3][0] - q[2][0]) * k, q[3][1] + (q[3][1] - q[2][1]) * k]; }
            else { n[1] = [q[1][0] + (q[1][0] - q[0][0]) * k, q[1][1] + (q[1][1] - q[0][1]) * k]; n[2] = [q[2][0] + (q[2][0] - q[3][0]) * k, q[2][1] + (q[2][1] - q[3][1]) * k]; }
          }
          if (!plausible(n, w, h) || n.some(([x, y]) => x < 0 || y < 0 || x > w || y > h)) continue;
          const rr = refine(n, G, w, h, Tn, d), m = rr && plausible(rr, w, h) ? rr : n, sp = support(m, G, w, h, T);
          opts2.push({ q: m, sc: sp.worst + sp.mean });
        }
        opts2.sort((a, b) => b.sc - a.sc);
        if (opts2[0] && opts2[0].sc > 1.2) best.q = opts2[0].q;
      }
    }
    // léger retrait vers l'intérieur pour ne pas garder de liseré de fond
    const k = src.width / w, q = best.q, cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    return q.map(([x, y]) => [x + (cx - x) * 0.006, y + (cy - y) * 0.006])
      .map(([x, y]) => [Math.min(src.width, Math.max(0, x * k)), Math.min(src.height, Math.max(0, y * k))]);
  }

  // ---------- Redressement (perspective) ----------
  function solve(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let m = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
      [A[i], A[m]] = [A[m], A[i]]; [b[i], b[m]] = [b[m], b[i]];
      for (let r = i + 1; r < n; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
    return x;
  }
  function homography(from, to) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = from[i], [u, v] = to[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    return solve(A, b);
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  // Proportions réelles de la feuille, retrouvées malgré la perspective (modèle de caméra, Zhang et He),
  // puis alignées sur un format courant : A4 (1,414), lettre US (1,294), carte d'identité ou bancaire (1,586).
  const FORMATS = [{ r: Math.SQRT2, tol: 0.07 }, { r: 85.6 / 53.98, tol: 0.05 }, { r: 11 / 8.5, tol: 0.035 }];
  function trueRatio(q, w, h) {
    const c = p => [p[0] - w / 2, p[1] - h / 2, 1];
    const m1 = c(q[0]), m2 = c(q[1]), m3 = c(q[3]), m4 = c(q[2]); // haut-g, haut-d, bas-g, bas-d
    const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const k2 = dot(cr(m1, m4), m3) / dot(cr(m2, m4), m3), k3 = dot(cr(m1, m4), m2) / dot(cr(m3, m4), m2);
    const n2 = m2.map((v, i) => k2 * v - m1[i]), n3 = m3.map((v, i) => k3 * v - m1[i]);
    const sides = () => (dist(q[0], q[1]) + dist(q[3], q[2])) / (dist(q[0], q[3]) + dist(q[1], q[2]));
    if (Math.abs(n2[2]) < 1e-4 || Math.abs(n3[2]) < 1e-4) return sides(); // vue de face : pas de perspective
    let f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
    const L = Math.max(w, h);
    if (!(f2 > (0.4 * L) ** 2 && f2 < (3 * L) ** 2)) f2 = (0.8 * L) ** 2; // focale peu fiable : valeur d'un téléphone
    const r = Math.sqrt((n2[0] ** 2 + n2[1] ** 2 + n2[2] ** 2 * f2) / (n3[0] ** 2 + n3[1] ** 2 + n3[2] ** 2 * f2));
    return isFinite(r) && r > 0.1 && r < 10 ? r : sides();
  }
  // Taille de sortie [largeur, hauteur]. mode 'id' : toujours au format carte.
  function outSize(q, src, mode) {
    const w0 = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), h0 = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
    let r = trueRatio(q, src.width, src.height); // largeur / hauteur
    const land = r >= 1, long = land ? r : 1 / r;
    let snap = long;
    if (mode === 'id') snap = FORMATS[1].r;
    else for (const F of FORMATS) if (Math.abs(long / F.r - 1) < F.tol) { snap = F.r; break; }
    r = land ? snap : 1 / snap;
    let L = Math.max(w0, h0); L = Math.min(L, MAX);
    return land ? [Math.round(L), Math.round(L / r)] : [Math.round(L * r), Math.round(L)];
  }
  function warp(src, q, mode) {
    let [W, H] = outSize(q, src, mode); W = Math.max(8, W); H = Math.max(8, H);
    const m = homography([[0, 0], [W, 0], [W, H], [0, H]], q);
    const sw = src.width, sh = src.height, sd = ctx2d(src).getImageData(0, 0, sw, sh).data;
    const out = canvas(W, H), oc = ctx2d(out), od = oc.createImageData(W, H), o = od.data;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const z = m[6] * x + m[7] * y + 1;
      let u = (m[0] * x + m[1] * y + m[2]) / z, v = (m[3] * x + m[4] * y + m[5]) / z;
      u = Math.min(sw - 1.001, Math.max(0, u)); v = Math.min(sh - 1.001, Math.max(0, v));
      const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, i0 = (y0 * sw + x0) * 4, i1 = i0 + sw * 4, k = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        const a = sd[i0 + c] + (sd[i0 + 4 + c] - sd[i0 + c]) * fx, bb = sd[i1 + c] + (sd[i1 + 4 + c] - sd[i1 + c]) * fx;
        o[k + c] = a + (bb - a) * fy;
      }
      o[k + 3] = 255;
    }
    oc.putImageData(od, 0, 0);
    return out;
  }

  // ---------- Filtres ----------
  // Estime l'éclairage du papier (ombres, teinte) pour le neutraliser.
  function background(src) {
    const sw = Math.max(8, Math.round(src.width / 14)), sh = Math.max(8, Math.round(src.height / 14));
    const sm = canvas(sw, sh), x = ctx2d(sm); x.drawImage(src, 0, 0, sw, sh);
    const id = x.getImageData(0, 0, sw, sh), d = id.data, tmp = new Uint8ClampedArray(d);
    const R = 2; // dilatation : garde le papier, efface le texte
    for (let y = 0; y < sh; y++) for (let xx = 0; xx < sw; xx++) for (let c = 0; c < 3; c++) {
      let m = 0;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const yy = Math.min(sh - 1, Math.max(0, y + dy)), xs = Math.min(sw - 1, Math.max(0, xx + dx));
        const v = tmp[(yy * sw + xs) * 4 + c]; if (v > m) m = v;
      }
      d[(y * sw + xx) * 4 + c] = m;
    }
    x.putImageData(id, 0, 0);
    const big = canvas(src.width, src.height), bx = ctx2d(big);
    bx.filter = 'blur(4px)'; bx.imageSmoothingQuality = 'high'; bx.drawImage(sm, 0, 0, src.width, src.height);
    return bx.getImageData(0, 0, src.width, src.height).data;
  }
  // Étape 1 (mise en cache) : filtre de base. Étape 2 : réglages fins.
  const baseCache = new WeakMap();
  function base(src, mode, thr) {
    const key = mode + '|' + thr, hit = baseCache.get(src);
    if (hit && hit.key === key) return hit.data;
    const c = canvas(src.width, src.height), x = ctx2d(c); x.drawImage(src, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data, n = d.length;
    const lum = i => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    if (mode === 'invert') {
      for (let i = 0; i < n; i += 4) for (let k = 0; k < 3; k++) d[i + k] = 255 - d[i + k];
    } else if (mode === 'light') {
      // Éclaircir : relève les tons sombres et moyens sans toucher aux couleurs.
      const lut = new Uint8ClampedArray(256); for (let v = 0; v < 256; v++) lut[v] = 255 * Math.pow(v / 255, 0.7) + 6;
      for (let i = 0; i < n; i += 4) for (let k = 0; k < 3; k++) d[i + k] = lut[d[i + k]];
    } else if (mode !== 'orig') {
      const bg = background(src);
      for (let i = 0; i < n; i += 4) for (let k = 0; k < 3; k++) d[i + k] = Math.min(255, d[i + k] * 255 / Math.max(40, bg[i + k]));
      if (mode !== 'noshadow') {
        const hist = new Uint32Array(256);
        for (let i = 0; i < n; i += 4) hist[lum(i)]++;
        let acc = 0, bp = 0; const lim = n / 4 * 0.02; while (bp < 200 && (acc += hist[bp]) < lim) bp++;
        const k = 255 / Math.max(30, 245 - bp);
        for (let i = 0; i < n; i += 4) for (let c2 = 0; c2 < 3; c2++) d[i + c2] = (d[i + c2] - bp) * k;
      }
      if (mode === 'nowm') {
        // Sans filigrane : les marques pâles (tampons clairs, filigranes) passent au blanc, l'encre foncée reste.
        for (let i = 0; i < n; i += 4) if (lum(i) > 165) d[i] = d[i + 1] = d[i + 2] = 255;
      }
      if (mode === 'gray' || mode === 'bw' || mode === 'eco') {
        const g = new Uint8ClampedArray(n / 4);
        for (let i = 0, j = 0; i < n; i += 4, j++) g[j] = lum(i);
        const t = mode === 'gray' ? -1 : Math.max(20, Math.min(otsu(g) + 10 + thr, 240));
        const ink = mode === 'eco' ? 105 : 0; // Éco : encre grise, moins de toner à l'impression
        for (let i = 0, j = 0; i < n; i += 4, j++) { const v = t < 0 ? g[j] : (g[j] > t ? 255 : ink); d[i] = d[i + 1] = d[i + 2] = v; }
      }
    }
    baseCache.set(src, { key, data: d });
    return d;
  }
  // o : bright, contr, blacks, whites, mids, sharp, sat (-100…100 ou 0…100), auto (bool), thr (seuil N&B)
  const PRESET = { clarte: { auto: true, sharp: 70, blacks: 15, contr: 10 } };
  function apply(src, mode, o = {}) {
    if (PRESET[mode]) { const p = PRESET[mode], m = { ...o }; for (const k in p) if (!m[k]) m[k] = p[k]; o = m; mode = 'magic'; }
    const W = src.width, H = src.height, b = base(src, mode, o.thr || 0);
    const out = canvas(W, H), oc = ctx2d(out), id = oc.createImageData(W, H), d = id.data, n = d.length;
    d.set(b);
    // Netteté (masque flou) : renforce les contours des lettres.
    if (o.sharp > 0 && mode !== 'bw' && mode !== 'eco') {
      const a = o.sharp / 40, src2 = new Uint8ClampedArray(b), row = W * 4;
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
        const i = y * row + x * 4;
        for (let c = 0; c < 3; c++) {
          const m = (src2[i - 4 + c] + src2[i + 4 + c] + src2[i - row + c] + src2[i + row + c]) / 4;
          d[i + c] = src2[i + c] + a * (src2[i + c] - m);
        }
      }
    }
    // Courbe de tons commune aux trois canaux.
    let lo = 0, hi = 255;
    if (o.auto) {
      const h = new Uint32Array(256); for (let i = 0; i < n; i += 4) h[(d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8]++;
      const lim = n / 4 * 0.005; let acc = 0; while (lo < 250 && (acc += h[lo]) < lim) lo++;
      acc = 0; while (hi > lo + 5 && (acc += h[hi]) < lim) hi--;
    }
    lo += (o.blacks || 0) * 1.2; hi -= (o.whites || 0) * 1.2; if (hi < lo + 10) hi = lo + 10;
    const gam = Math.pow(2, -(o.mids || 0) / 50), cc = (o.contr || 0) * 2.5, f = (259 * (cc + 255)) / (255 * (259 - cc)), br = (o.bright || 0) * 1.5;
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) {
      let t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
      t = Math.pow(t, gam) * 255;
      lut[v] = (t - 128) * f + 128 + br;
    }
    const sat = 1 + (o.sat || 0) / 100, doSat = sat !== 1 && !['gray', 'bw', 'eco'].includes(mode);
    for (let i = 0; i < n; i += 4) {
      let r = lut[d[i]], g = lut[d[i + 1]], bl = lut[d[i + 2]];
      if (doSat) { const l = r * 0.3 + g * 0.59 + bl * 0.11; r = l + (r - l) * sat; g = l + (g - l) * sat; bl = l + (bl - l) * sat; }
      d[i] = r; d[i + 1] = g; d[i + 2] = bl; d[i + 3] = 255;
    }
    oc.putImageData(id, 0, 0);
    return out;
  }

  const toBlob = (c, q = 0.82) => new Promise(r => c.toBlob(r, 'image/jpeg', q));
  const thumb = c => scaled(c, 200).toDataURL('image/jpeg', 0.7);

  const FILTERS = [['orig', 'Original'], ['light', 'Éclaircir'], ['magic', 'Amélioré'], ['clarte', '✦ Clarté+'], ['noshadow', 'Sans ombre'],
    ['nowm', 'Sans filigrane'], ['gray', 'Gris'], ['bw', 'N&B'], ['eco', 'Éco'], ['invert', 'Inverser']];
  return { load, scaled, rotate, detect, order, warp, outSize, trueRatio, apply, toBlob, thumb, canvas, FILTERS };
})();
