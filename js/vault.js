// Coffre chiffré : AES-GCM 256 bits, clé dérivée du code secret par PBKDF2-SHA256.
// Tout est chiffré : images, titres, texte reconnu, miniatures.
'use strict';
const Vault = (() => {
  const DB = 'scancoffre', VER = 1, ITER = 600000;
  const enc = new TextEncoder(), dec = new TextDecoder();
  let db = null, key = null;

  function open() {
    if (db) return Promise.resolve(db);
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB, VER);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const s of ['meta', 'docs', 'images']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
      };
      r.onsuccess = () => { db = r.result; res(db); };
      r.onerror = () => rej(r.error);
    });
  }
  async function tx(store, mode, fn) {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), s = t.objectStore(store);
      let out; const r = fn(s);
      if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out);
      t.onerror = t.onabort = () => rej(t.error);
    });
  }
  const get = (s, k) => tx(s, 'readonly', st => st.get(k));
  const put = (s, k, v) => tx(s, 'readwrite', st => st.put(v, k));
  const del = (s, k) => tx(s, 'readwrite', st => st.delete(k));
  const all = s => tx(s, 'readonly', st => st.getAll());

  async function derive(pass, salt) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(bytes, k = key) {
    if (!k) throw new Error('Coffre verrouillé');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, bytes);
    return { iv, ct };
  }
  async function open_(box, k = key) {
    if (!k) throw new Error('Coffre verrouillé');
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.iv }, k, box.ct);
  }
  const sealJSON = o => seal(enc.encode(JSON.stringify(o)));
  const openJSON = async b => JSON.parse(dec.decode(await open_(b)));

  return {
    get unlocked() { return !!key; },
    async exists() { return !!(await get('meta', 'vault')); },
    async create(pass) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const k = await derive(pass, salt);
      const check = await seal(enc.encode('scancoffre-ok'), k);
      await put('meta', 'vault', { salt, iter: ITER, check });
      key = k;
    },
    async unlock(pass) {
      const m = await get('meta', 'vault');
      const k = await derive(pass, m.salt);
      try {
        const t = dec.decode(await open_(m.check, k));
        if (t !== 'scancoffre-ok') return false;
      } catch { return false; }
      key = k; return true;
    },
    lock() { key = null; },
    // petites valeurs hors coffre (clé de session non exportable)
    rawGet: k => get('meta', k), rawPut: (k, v) => put('meta', k, v), rawDel: k => del('meta', k),
    async listDocs() {
      const rows = await all('docs');
      const out = [];
      for (const r of rows) out.push(await openJSON(r));
      return out.sort((a, b) => b.updated - a.updated);
    },
    // Réglages chiffrés (liste des dossiers…)
    async getMeta(n) { const r = await get('meta', 'x_' + n); return r ? openJSON(r) : null; },
    async setMeta(n, v) { await put('meta', 'x_' + n, await sealJSON(v)); },
    async saveDoc(doc) { doc.updated = Date.now(); await put('docs', doc.id, await sealJSON(doc)); },
    async deleteDoc(doc) {
      for (const p of doc.pages) { await del('images', p.id); if (p.orig) await del('images', p.id + '_o'); }
      await del('docs', doc.id);
    },
    async putImage(id, blob) { await put('images', id, await seal(await blob.arrayBuffer())); },
    async getImage(id) {
      const b = await get('images', id);
      return new Blob([await open_(b)], { type: 'image/jpeg' });
    },
    deleteImage: id => del('images', id),
    removeDocRecord: id => del('docs', id),
    async hasImage(id) { return !!(await get('images', id)); },

    // ---------- sauvegarde ----------
    // Fichier texte, une ligne JSON par élément, contenu resté chiffré avec le code actuel.
    async backup() {
      const m = await get('meta', 'vault'), parts = [];
      const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
      parts.push(JSON.stringify({ app: 'scancoffre', v: 1, date: Date.now(), salt: b64(m.salt), iter: m.iter, check: { iv: b64(m.check.iv), ct: b64(new Uint8Array(m.check.ct)) } }) + '\n');
      for (const store of ['meta', 'docs', 'images']) {
        const d = await open();
        await new Promise((res, rej) => {
          const r = d.transaction(store).objectStore(store).openCursor();
          r.onsuccess = () => { const c = r.result; if (!c) return res();
            if (store === 'meta' && !String(c.key).startsWith('x_')) { c.continue(); return; }
            parts.push(JSON.stringify({ s: store, k: c.key, iv: b64(c.value.iv), ct: b64(new Uint8Array(c.value.ct)) }) + '\n'); c.continue(); };
          r.onerror = () => rej(r.error);
        });
      }
      return new Blob(parts, { type: 'application/octet-stream' });
    },
    // Restaure une sauvegarde (même faite avec un autre code) et la fusionne au coffre ouvert.
    async restore(text, pass, progress) {
      const ub = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
      const lines = text.split('\n').filter(Boolean), h = JSON.parse(lines[0]);
      if (h.app !== 'scancoffre') throw new Error('Ce fichier n\u2019est pas une sauvegarde Feuillo');
      const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
      const k2 = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: ub(h.salt), iterations: h.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      try { await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ub(h.check.iv) }, k2, ub(h.check.ct)); }
      catch { throw new Error('Code de la sauvegarde incorrect'); }
      const have = new Set((await tx('docs', 'readonly', st => st.getAllKeys())) || []);
      let docs = 0;
      for (let i = 1; i < lines.length; i++) {
        const r = JSON.parse(lines[i]);
        if (r.s === 'meta') { if (String(r.k).startsWith('x_') && !(await get('meta', r.k))) await put('meta', r.k, await seal(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ub(r.iv) }, k2, ub(r.ct)))); continue; }
        if (r.s !== 'docs' && r.s !== 'images') continue;
        if (r.s === 'docs' && have.has(r.k)) continue;
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ub(r.iv) }, k2, ub(r.ct));
        await put(r.s, r.k, await seal(plain));
        if (r.s === 'docs') docs++;
        if (progress) progress(i / (lines.length - 1));
      }
      return docs;
    },
  };
})();
