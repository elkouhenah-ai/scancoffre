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

  // Cherche la plus grande zone uniforme (la feuille) qui se distingue du fond.
  function detect(src) {
    const sm = scaled(src, 360), w = sm.width, h = sm.height, d = ctx2d(sm).getImageData(0, 0, w, h).data;
    let g = new Uint8ClampedArray(w * h);
    for (let i = 0; i < w * h; i++) g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
    g = blur(g, w, h);
    const t = otsu(g), N = w * h; let best = null;
    for (const bright of [true, false]) {
      const lab = new Int32Array(N).fill(-1);
      for (let s = 0; s < N; s++) {
        if (lab[s] !== -1 || (g[s] > t) !== bright) continue;
        const id = s, stack = [s]; lab[s] = id;
        let area = 0, border = 0; const minX = new Int32Array(h).fill(w), maxX = new Int32Array(h).fill(-1);
        while (stack.length) {
          const p = stack.pop(), x = p % w, y = (p - x) / w; area++;
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border++;
          if (x < minX[y]) minX[y] = x; if (x > maxX[y]) maxX[y] = x;
          const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
          for (const q of nb) if (q >= 0 && lab[q] === -1 && (g[q] > t) === bright) { lab[q] = id; stack.push(q); }
        }
        if (area < N * 0.1 || border > 2 * (w + h) * 0.5) continue;
        const pts = []; for (let y = 0; y < h; y++) if (maxX[y] >= 0) { pts.push([minX[y], y]); pts.push([maxX[y] + 1, y]); }
        const q = toQuad(hull(pts)); if (!q) continue;
        const qa = polyArea(q), fill = area / qa;
        if (qa < N * 0.1 || fill < 0.8) continue;
        const score = qa * fill;
        if (!best || score > best.score) best = { score, q };
      }
    }
    if (!best) return null;
    // léger retrait vers l'intérieur pour ne pas garder de liseré de fond
    const k = src.width / w, q = order(best.q), cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    return q.map(([x, y]) => [x + (cx - x) * 0.012, y + (cy - y) * 0.012])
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
  function warp(src, q) {
    let W = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), H = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
    const s = Math.min(1, MAX / Math.max(W, H)); W = Math.max(8, Math.round(W * s)); H = Math.max(8, Math.round(H * s));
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
  return { load, scaled, rotate, detect, order, warp, apply, toBlob, thumb, canvas, FILTERS };
})();
