'use strict';
{
const $ = id => document.getElementById(id);
const DEFAULT_CATS = ['Identité', 'Factures', 'Banque', 'Impôts', 'Santé', 'Travail', 'Maison', 'Divers'];
const AUTOLOCK_MS = 30 * 60 * 1000; // 30 minutes sans utiliser l'app, ou hors de l'app
const APP_VERSION = '11 (10 déc. 2026)';

const S = { docs: [], filter: 'Tous', doc: null, queue: [], src: null, quad: null, warped: null, mode: 'magic', urls: [], ocrWorker: null };

// ---------- utilitaires ----------
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const norm = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fileName = s => (s || 'document').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80) || 'document';
const fmtDate = t => new Date(t).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });

function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  window.scrollTo(0, 0);
}
let toastT;
function toast(msg, ms = 3200) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms);
}
function busy(on, txt = 'Traitement…') { $('busy').hidden = !on; $('busyTxt').textContent = txt; }
const tick = () => new Promise(r => setTimeout(r, 30)); // laisse l'écran se mettre à jour

function dialog(text, { ok = 'Confirmer', danger = false, input = null, password = false } = {}) {
  const d = $('dlg'), inp = $('dlgIn'), btn = d.querySelector('button[value=yes]');
  $('dlgTxt').textContent = text; btn.textContent = ok; btn.className = 'btn ' + (danger ? 'danger' : 'primary');
  inp.hidden = input === null; inp.value = input || ''; inp.type = password ? 'password' : 'text';
  return new Promise(res => {
    d.onclose = () => res(d.returnValue === 'yes' ? (input === null ? true : inp.value.trim()) : (input === null ? false : null));
    d.returnValue = ''; d.showModal(); if (input !== null) inp.focus();
  });
}

// ---------- verrouillage ----------
async function afterUnlock() {
  S.docs = await Vault.listDocs(); await loadFolders(); S.folder = ''; S.sel = null;
  busy(false); renderLibrary(); show('library'); armAutolock();
  importShared();
}
// Session : après un déverrouillage, l'app reste ouverte 30 minutes même si Android la recharge en arrière-plan.
// Le code est gardé chiffré dans la session de l'onglet (effacée à la fermeture de l'app), avec une clé non exportable.
const SESS = 'feuillo-session';
async function startSession(pass) {
  try {
    const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(pass)));
    await Vault.rawPut('sess_k', k);
    sessionStorage.setItem(SESS, JSON.stringify({ iv: [...iv], ct: [...ct], exp: Date.now() + AUTOLOCK_MS }));
  } catch { /* pas de session : le code sera redemandé */ }
}
function touchSession() { try { const s = JSON.parse(sessionStorage.getItem(SESS)); if (s) { s.exp = Date.now() + AUTOLOCK_MS; sessionStorage.setItem(SESS, JSON.stringify(s)); } } catch { /* idem */ } }
function endSession() { try { sessionStorage.removeItem(SESS); } catch {} Vault.rawDel('sess_k').catch(() => {}); }
async function resumeSession() {
  try {
    const s = JSON.parse(sessionStorage.getItem(SESS) || 'null'); if (!s) return false;
    if (Date.now() > s.exp) { endSession(); return false; }
    const k = await Vault.rawGet('sess_k'); if (!k) return false;
    const pass = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(s.iv) }, k, new Uint8Array(s.ct)));
    return await Vault.unlock(pass);
  } catch { return false; }
}

// Empreinte (ou visage) : passkey de l'appareil avec l'extension PRF, qui fournit un secret seulement après
// reconnaissance biométrique. Ce secret chiffre le code ; sans lui, le code stocké est illisible.
const Bio = {
  KEY: 'feuillo-bio',
  enabled() { try { return !!localStorage.getItem(this.KEY); } catch { return false; } },
  async available() { try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; } },
  async prf(id, salt) {
    const r = await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id }], userVerification: 'required', timeout: 60000, extensions: { prf: { eval: { first: salt } } } } });
    const out = r && r.getClientExtensionResults().prf;
    if (!out || !out.results || !out.results.first) throw new Error('PRF');
    return crypto.subtle.importKey('raw', out.results.first, 'AES-GCM', false, ['encrypt', 'decrypt']);
  },
  async enable(pass) {
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const cred = await navigator.credentials.create({ publicKey: { rp: { name: 'Feuillo', id: location.hostname },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Feuillo', displayName: 'Coffre Feuillo' },
      challenge: crypto.getRandomValues(new Uint8Array(32)), pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' }, timeout: 60000,
      extensions: { prf: { eval: { first: salt } } } } });
    const ext = cred.getClientExtensionResults().prf;
    if (!ext || ext.enabled === false) throw new Error('PRF');
    const id = new Uint8Array(cred.rawId);
    const k = ext.results && ext.results.first ? await crypto.subtle.importKey('raw', ext.results.first, 'AES-GCM', false, ['encrypt']) : await this.prf(id, salt);
    const iv = crypto.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(pass)));
    localStorage.setItem(this.KEY, JSON.stringify({ id: [...id], salt: [...salt], iv: [...iv], ct: [...ct] }));
  },
  async pass() {
    const b = JSON.parse(localStorage.getItem(this.KEY));
    const k = await this.prf(new Uint8Array(b.id), new Uint8Array(b.salt));
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(b.iv) }, k, new Uint8Array(b.ct)));
  },
  disable() { try { localStorage.removeItem(this.KEY); } catch {} },
};
async function bioUnlock() {
  $('lockErr').textContent = '';
  try {
    const pass = await Bio.pass(); busy(true, 'Ouverture…'); await tick();
    if (!(await Vault.unlock(pass))) { busy(false); Bio.disable(); $('bioBtn').hidden = true; $('lockErr').textContent = 'Code changé : entrez-le, puis réactivez l’empreinte.'; return; }
    await startSession(pass); await afterUnlock();
  } catch (x) { busy(false); if (x && x.name !== 'NotAllowedError') $('lockErr').textContent = 'Empreinte non reconnue. Entrez votre code.'; }
}
async function enableBio(pass) {
  try { await Bio.enable(pass); toast('Empreinte activée : touchez « Empreinte » sur l’écran du code.', 5000); }
  catch (x) {
    if (x && x.message === 'PRF') toast('Ce téléphone ne permet pas encore l’empreinte de façon sûre pour Feuillo (fonction PRF absente). Mettez Chrome à jour.', 7000);
    else if (!(x && x.name === 'NotAllowedError')) toast('Empreinte non activée : ' + (x && x.message || 'erreur'), 5000);
  }
}
async function offerBio(pass) {
  try { if (localStorage.getItem('feuillo-bio-asked') || !(await Bio.available())) return; localStorage.setItem('feuillo-bio-asked', '1'); } catch { return; }
  if (await dialog('Déverrouiller Feuillo avec votre empreinte la prochaine fois ?', { ok: 'Activer l’empreinte' })) enableBio(pass);
}
let creating = false;
async function initLock() {
  creating = !(await Vault.exists());
  if (!creating && await resumeSession()) { busy(true, 'Ouverture…'); await afterUnlock(); return; }
  $('bioBtn').hidden = creating || !Bio.enabled();
  $('pass2').hidden = !creating; $('pass2').required = creating;
  $('lockHint').hidden = !creating;
  $('lockBtn').textContent = creating ? 'Créer mon coffre' : 'Déverrouiller';
  $('lockMsg').textContent = creating ? 'Créez votre code secret pour protéger vos documents.' : 'Vos documents sont chiffrés sur cet appareil.';
  $('pass1').autocomplete = creating ? 'new-password' : 'current-password';
  if (/[?&]partage=1/.test(location.search)) $('lockMsg').textContent = 'Fichier reçu. Entrez votre code pour l’importer dans Feuillo.';
  show('lock'); $('pass1').focus();
}
$('showPass').onclick = () => {
  const vis = $('pass1').type === 'password';
  $('pass1').type = $('pass2').type = vis ? 'text' : 'password';
  $('showPass').textContent = vis ? 'Masquer le code' : 'Afficher le code';
  $('showPass').setAttribute('aria-pressed', vis);
};
$('lockForm').addEventListener('submit', async e => {
  e.preventDefault();
  const p1 = $('pass1').value, err = $('lockErr'); err.textContent = '';
  if (p1.length < 6) { err.textContent = 'Au moins 6 caractères.'; return; }
  if (creating && p1 !== $('pass2').value) { err.textContent = 'Les deux codes sont différents.'; return; }
  busy(true, creating ? 'Création du coffre…' : 'Ouverture…'); await tick();
  try {
    if (creating) await Vault.create(p1);
    else if (!(await Vault.unlock(p1))) { busy(false); err.textContent = 'Code incorrect.'; return; }
    $('pass2').value = ''; $('pass1').type = $('pass2').type = 'password'; $('showPass').textContent = 'Afficher le code';
    await startSession(p1); $('pass1').value = '';
    await afterUnlock();
    if (creating || !Bio.enabled()) offerBio(p1);
  } catch (x) { busy(false); err.textContent = 'Erreur : ' + x.message; }
});
function lockNow() {
  endSession();
  if (S.updateReady) { Vault.lock(); location.reload(); return; }
  stopCamera();
  Vault.lock(); S.docs = []; S.folders = []; S.folder = ''; S.sel = null; S.doc = null; S.queue = []; S.src = S.warped = null;
  freeUrls(); $('ocrText').textContent = ''; $('q').value = '';
  initLock();
}
$('lockNow').onclick = lockNow;
$('bioBtn').onclick = bioUnlock;
let idleT, hiddenAt = 0;
function armAutolock() { clearTimeout(idleT); if (Vault.unlocked) { idleT = setTimeout(lockNow, AUTOLOCK_MS); if (Date.now() - (armAutolock.t || 0) > 60000) { armAutolock.t = Date.now(); touchSession(); } } }
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, armAutolock, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); if (Vault.unlocked) touchSession(); }
  else if (Vault.unlocked && hiddenAt && Date.now() - hiddenAt > AUTOLOCK_MS) lockNow();
});

// ---------- bibliothèque ----------
function allCats() {
  const used = S.docs.map(d => d.cat).filter(Boolean);
  return [...new Set([...DEFAULT_CATS, ...used])];
}
// Préférences d'affichage (non sensibles) et dossiers (chiffrés dans le coffre).
const pref = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* pas de stockage */ } };
const SIGNED = '__signed';
S.folder = ''; S.folders = []; S.sel = null; S.sort = pref('sort', 'date'); S.view = pref('view', 'list');
const SORTS = { date: ['Date de modification', (a, b) => b.updated - a.updated], created: ['Date de création', (a, b) => b.created - a.created],
  az: ['Nom (A à Z)', (a, b) => a.title.localeCompare(b.title, 'fr', { numeric: true })], za: ['Nom (Z à A)', (a, b) => b.title.localeCompare(a.title, 'fr', { numeric: true })] };
const fmtDT = t => new Date(t).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', '');
const PG_ICON = '<svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 8h6M9 12h6" stroke="currentColor" stroke-width="2"/></svg>';
const FOLDER_SVG = c => `<svg viewBox="0 0 44 40"><path d="M2 6a4 4 0 0 1 4-4h11l4 4h17a4 4 0 0 1 4 4v24a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4z" fill="${c}"/>`;
async function loadFolders() { S.folders = (await Vault.getMeta('folders')) || []; }
const saveFolders = () => Vault.setMeta('folders', S.folders);
function allFolders() { return [...new Set([...S.folders, ...S.docs.map(d => d.folder).filter(Boolean)])].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true })); }
function inView(d) { return S.folder === SIGNED ? !!d.signed : (d.folder || '') === S.folder; }

function renderLibrary() {
  const q = norm($('q').value.trim()), searching = !!q;
  // la recherche porte sur tous les documents, dossiers compris
  const scope = searching ? S.docs : S.docs.filter(inView);
  const used = [...new Set(scope.map(d => d.cat || 'Divers'))].sort((a, b) => a.localeCompare(b, 'fr'));
  if (S.filter !== 'Tous' && !used.includes(S.filter)) S.filter = 'Tous';
  $('cats').innerHTML = used.length > 1 || S.filter !== 'Tous' ? ['Tous', ...used].map(c => {
    const n = c === 'Tous' ? scope.length : scope.filter(d => (d.cat || 'Divers') === c).length;
    return `<button role="tab" data-c="${esc(c)}" class="${c === S.filter ? 'on' : ''}" aria-selected="${c === S.filter}">${esc(c)} (${n})</button>`;
  }).join('') : '';
  const rows = scope.filter(d => S.filter === 'Tous' || (d.cat || 'Divers') === S.filter).map(d => {
    if (!q) return { d, hit: '' };
    const txt = d.pages.map(p => p.ocr || '').join(' ');
    if (norm(d.title + ' ' + (d.cat || '') + ' ' + (d.folder || '')).includes(q)) return { d, hit: '' };
    const i = norm(txt).indexOf(q);
    return i < 0 ? null : { d, hit: '…' + txt.slice(Math.max(0, i - 25), i + q.length + 40).replace(/\s+/g, ' ') + '…' };
  }).filter(Boolean).sort((x, y) => SORTS[S.sort][1](x.d, y.d));
  // en-tête : « Tout (n) » ou nom du dossier
  const inFolder = !!S.folder && !searching;
  $('tiles').hidden = inFolder || !!S.sel;
  $('folderBack').hidden = !inFolder; $('folderMenu').hidden = !inFolder || S.folder === SIGNED;
  const name = searching ? 'Résultats' : S.folder === SIGNED ? 'Documents signés' : S.folder || 'Tout';
  $('listTitle').innerHTML = `${esc(name)}<small>(${rows.length})</small>`;
  // dossiers, à la racine seulement
  const folders = !searching && !S.folder && !S.sel ? allFolders() : [];
  const nSigned = S.docs.filter(d => d.signed).length;
  $('folderList').innerHTML = (!searching && !S.folder && !S.sel && nSigned ? `<li data-f="${SIGNED}">${FOLDER_SVG('#19C39C')}<path d="M13 27c3-6 5-8 6-7s-3 7-1 7 3-4 5-4 0 4 2 4 3-2 4-2" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg><div><b>Documents signés</b><small>${nSigned} document${nSigned > 1 ? 's' : ''}</small></div></li>` : '') +
    folders.map(f => { const docs = S.docs.filter(d => d.folder === f), last = Math.max(0, ...docs.map(d => d.updated));
      return `<li data-f="${esc(f)}">${FOLDER_SVG('#19C39C')}</svg><div><b>${esc(f)}</b><small>${docs.length} document${docs.length > 1 ? 's' : ''}${last ? ' · ' + fmtDT(last) : ''}</small></div></li>`; }).join('');
  const L = $('docList'); L.className = 'doc-list' + (S.view === 'grid' ? ' grid' : '') + (S.sel ? ' sel' : '');
  L.innerHTML = rows.map(({ d, hit }) => `<li data-id="${esc(d.id)}" class="${S.sel && S.sel.has(d.id) ? 'on' : ''}">
    <img alt="" src="${d.thumb && d.thumb.startsWith('data:image/jpeg') ? d.thumb : ''}">
    <div><b>${esc(d.title)}</b><small>${fmtDT(d.updated)} · <span class="pg">${PG_ICON}${d.pages.length}</span>${S.view === 'grid' ? '' : ` · <span class="tag">${esc(d.cat || 'Divers')}</span>`}${searching && d.folder ? ' · ' + esc(d.folder) : ''}</small>
    ${hit ? `<span class="hit">${esc(hit)}</span>` : ''}</div><span class="ck" aria-hidden="true"></span></li>`).join('');
  $('empty').hidden = rows.length > 0 || folders.length > 0 || (!!nSigned && !S.folder && !searching);
  $('empty').textContent = searching || S.docs.length ? (inFolder ? 'Ce dossier est vide.' : 'Aucun document ne correspond.') : 'Aucun document. Touchez « Scanner » pour commencer.';
  $('viewBtn').classList.toggle('on', S.view === 'grid'); $('selBtn').classList.toggle('on', !!S.sel);
  $('fabRow').hidden = !!S.sel; $('selBar').hidden = !S.sel;
  if (S.sel) $('selCount').textContent = `${S.sel.size} sélectionné${S.sel.size > 1 ? 's' : ''}`;
}
$('cats').onclick = e => { const b = e.target.closest('button'); if (b) { S.filter = b.dataset.c; renderLibrary(); } };
$('q').oninput = renderLibrary;
$('docList').onclick = e => {
  const li = e.target.closest('li'); if (!li) return;
  if (S.sel) { const id = li.dataset.id; S.sel.has(id) ? S.sel.delete(id) : S.sel.add(id); renderLibrary(); return; }
  openDoc(S.docs.find(d => d.id === li.dataset.id));
};
$('folderList').onclick = e => { const li = e.target.closest('li'); if (li) { S.folder = li.dataset.f; S.filter = 'Tous'; renderLibrary(); window.scrollTo(0, 0); } };
$('folderBack').onclick = () => { S.folder = ''; S.filter = 'Tous'; renderLibrary(); };
$('newFolder').onclick = async () => {
  const n = await dialog('Nom du nouveau dossier', { ok: 'Créer', input: '' });
  if (!n) return;
  if (allFolders().some(f => norm(f) === norm(n))) return toast('Ce dossier existe déjà');
  S.folders.push(n); await saveFolders(); S.folder = n; renderLibrary(); toast(`Dossier « ${n} » créé`);
};
async function folderAction(f, a) {
  const docs = S.docs.filter(d => d.folder === f);
  if (a === 'open') { S.folder = f; S.filter = 'Tous'; renderLibrary(); window.scrollTo(0, 0); }
  else if (a === 'share') { if (!docs.length) return toast('Ce dossier est vide'); await docsAction('share', docs, f); }
  else if (a === 'ren') {
    const n = await dialog('Nouveau nom du dossier', { ok: 'Renommer', input: f });
    if (!n || n === f) return;
    if (allFolders().some(x => x !== f && norm(x) === norm(n))) return toast('Ce dossier existe déjà');
    busy(true, 'Renommage…'); for (const d of docs) { d.folder = n; await Vault.saveDoc(d); }
    S.folders = S.folders.filter(x => x !== f).concat(n); await saveFolders(); busy(false); if (S.folder === f) S.folder = n; renderLibrary();
  } else if (a === 'del') {
    if (!(await dialog(docs.length ? `Supprimer le dossier « ${f} » ? Ses ${docs.length} document${docs.length > 1 ? 's' : ''} restent dans « Tout ».` : `Supprimer le dossier « ${f} » ?`, { ok: 'Supprimer', danger: true }))) return;
    busy(true, 'Suppression du dossier…'); for (const d of docs) { delete d.folder; await Vault.saveDoc(d); }
    S.folders = S.folders.filter(x => x !== f); await saveFolders(); busy(false); if (S.folder === f) S.folder = ''; renderLibrary(); toast('Dossier supprimé');
  }
}
async function folderSheet(f) {
  if (f === SIGNED) { const n = S.docs.filter(d => d.signed); const a = await menu('Documents signés', [{ label: 'Ouvrir', value: 'open' }, { label: `Partager les ${n.length} PDF`, value: 'share' }]);
    if (a === 'open') { S.folder = SIGNED; renderLibrary(); } else if (a === 'share') docsAction('share', n, 'Documents signés'); return; }
  const n = S.docs.filter(d => d.folder === f).length;
  const a = await menu(f, [{ label: 'Ouvrir', value: 'open' }, ...(n ? [{ label: `Partager (${n} PDF)`, value: 'share' }] : []),
    { label: 'Renommer', value: 'ren' }, { label: 'Supprimer le dossier', value: 'del', danger: true }]);
  if (a) folderAction(f, a);
}
$('folderMenu').onclick = async () => {
  const a = await sheet(S.folder, [{ label: 'Partager le dossier', value: 'share' }, { label: 'Renommer le dossier', value: 'ren' }, { label: 'Supprimer le dossier', value: 'del', danger: true }]);
  if (a) folderAction(S.folder, a);
};
$('sortBtn').onclick = async () => {
  const k = await sheet('Trier par', Object.entries(SORTS).map(([k, [l]]) => ({ label: (k === S.sort ? '✓ ' : '') + l, value: k })));
  if (k) { S.sort = k; setPref('sort', k); renderLibrary(); }
};
$('viewBtn').onclick = () => { S.view = S.view === 'grid' ? 'list' : 'grid'; setPref('view', S.view); renderLibrary(); };
$('selBtn').onclick = () => { S.sel = S.sel ? null : new Set(); renderLibrary(); };
// déplace des documents vers un dossier choisi (ou en crée un)
async function pickFolder(title) {
  const f = await sheet(title, [...allFolders().map(f => ({ label: f, value: f })), { label: '+ Nouveau dossier…', value: '__new' }, { label: 'Aucun dossier (Tout)', value: '__root' }]);
  if (f === '__new') { const n = await dialog('Nom du nouveau dossier', { ok: 'Créer', input: '' }); if (!n) return null; if (!S.folders.includes(n)) { S.folders.push(n); await saveFolders(); } return n; }
  return f;
}
$('selBar').onclick = async e => {
  const b = e.target.closest('button[data-s]'); if (!b) return;
  const act = b.dataset.s, visible = [...$('docList').querySelectorAll('li')].map(li => li.dataset.id);
  if (act === 'all') { if (visible.every(id => S.sel.has(id))) S.sel.clear(); else visible.forEach(id => S.sel.add(id)); return renderLibrary(); }
  const docs = S.docs.filter(d => S.sel.has(d.id));
  if (!docs.length) return toast('Touchez des documents pour les sélectionner');
  docsAction(act, docs);
};
async function docsAction(act, docs, label) {
  if (act === 'share') {
    busy(true, 'Préparation des PDF…'); await tick();
    try {
      const files = []; for (const d of docs) files.push(await buildPdf(d)); busy(false);
      const total = files.reduce((s, f) => s + f.size, 0);
      if (total > 20 * 1048576 && !(await dialog(`Les fichiers font ${fmtSize(total)}, au-delà de la limite de beaucoup de messageries (20 à 25 Mo).`, { ok: 'Envoyer quand même' }))) return;
      const r = await Platform.share(files, label || (docs.length === 1 ? docs[0].title : `${docs.length} documents`));
      if (r === 'shared') toast(`Envoyé : ${files.length} PDF, ${fmtSize(total)}`); else if (r === 'saved') toast('Fichiers enregistrés');
    } catch (x) { busy(false); toast('Erreur : ' + x.message); }
  } else if (act === 'move') {
    const f = await pickFolder(`Déplacer ${docs.length} document${docs.length > 1 ? 's' : ''} vers :`); if (!f) return;
    busy(true, 'Déplacement…'); for (const d of docs) { if (f === '__root') delete d.folder; else d.folder = f; await Vault.saveDoc(d); }
    busy(false); S.sel = null; renderLibrary(); toast(f === '__root' ? 'Documents sortis du dossier' : `Déplacés dans « ${f} »`);
  } else if (act === 'merge') {
    if (docs.length < 2) return toast('Sélectionnez au moins 2 documents');
    const ordered = [...docs].sort((a, b) => a.created - b.created), first = ordered[0];
    if (!(await dialog(`Fusionner ${docs.length} documents dans « ${first.title} » (ordre de création) ?`, { ok: 'Fusionner' }))) return;
    for (const o of ordered.slice(1)) { first.pages.push(...o.pages); if (o.signed) first.signed = true; await Vault.removeDocRecord(o.id); }
    S.docs = S.docs.filter(d => d === first || !ordered.includes(d)); await saveDoc(first);
    S.sel = null; renderLibrary(); toast('Documents fusionnés');
  } else if (act === 'del') {
    if (!(await dialog(`Supprimer définitivement ${docs.length} document${docs.length > 1 ? 's' : ''} ?`, { ok: 'Supprimer', danger: true }))) return;
    busy(true, 'Suppression…'); for (const d of docs) await Vault.deleteDoc(d);
    S.docs = S.docs.filter(d => !docs.includes(d)); busy(false); S.sel = null; renderLibrary(); toast('Supprimé');
  }
}

// ---------- appui long : menu d'actions sur un document ou un dossier ----------
async function docSheet(doc) {
  const others = S.docs.filter(d => d !== doc);
  const a = await menu(doc.title, [
    { label: 'Partager en PDF', value: 'share' }, { label: 'Partager en photos (JPEG)', value: 'jpg' },
    { label: 'Renommer', value: 'ren' }, { label: doc.folder ? `Déplacer (dossier : ${doc.folder})` : 'Déplacer dans un dossier', value: 'move' },
    ...(others.length ? [{ label: 'Fusionner avec un autre document…', value: 'merge' }] : []),
    { label: 'Sélectionner plusieurs documents', value: 'sel' },
    { label: 'Supprimer', value: 'del', danger: true }]);
  if (!a) return;
  if (a === 'sel') { S.sel = new Set([doc.id]); return renderLibrary(); }
  if (a === 'ren') {
    const t = await dialog('Nouveau nom du document', { ok: 'Renommer', input: doc.title });
    if (!t || t === doc.title) return;
    doc.title = t; await saveDoc(doc); renderLibrary(); return toast('Document renommé');
  }
  if (a === 'jpg') {
    busy(true, 'Préparation des photos…'); await tick();
    try { const prev = S.doc; S.doc = doc; const files = await jpegFiles(doc); S.doc = prev; busy(false);
      const r = await Platform.share(files, doc.title); if (r === 'shared') toast('Envoyé'); else if (r === 'saved') toast('Fichiers enregistrés'); }
    catch (x) { busy(false); toast('Erreur : ' + x.message); }
    return;
  }
  if (a === 'merge') {
    const o = await sheet(`Ajouter à la fin de « ${doc.title} » :`, others.map(d => ({ label: `${d.title} (${d.pages.length} p.)`, value: d })));
    if (!o) return;
    doc.pages.push(...o.pages); if (o.signed) doc.signed = true;
    await saveDoc(doc); await Vault.removeDocRecord(o.id); S.docs = S.docs.filter(d => d !== o); renderLibrary(); return toast('Documents fusionnés');
  }
  docsAction(a, [doc]);
}
// Appui long d'environ une demi-seconde ; un léger glissement (défilement) l'annule.
function longPress(list, onLong, item = 'li') {
  let t = 0, x0 = 0, y0 = 0, fired = false;
  list.addEventListener('pointerdown', e => {
    const li = e.target.closest(item); if (!li || S.sel || S.reorder) return;
    fired = false; x0 = e.clientX; y0 = e.clientY; clearTimeout(t);
    t = setTimeout(() => { fired = true; S.anchor = li; if (navigator.vibrate) navigator.vibrate(15); li.classList.add('pressed'); setTimeout(() => li.classList.remove('pressed'), 250); onLong(li); }, 480);
  });
  list.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x0, e.clientY - y0) > 10) clearTimeout(t); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) list.addEventListener(ev, () => clearTimeout(t));
  list.addEventListener('contextmenu', e => { if (e.target.closest(item)) e.preventDefault(); }); // pas le menu du navigateur
  // le clic qui suit un appui long ne doit pas ouvrir le document
  list.addEventListener('click', e => { if (fired) { fired = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
}
longPress($('docList'), li => { const d = S.docs.find(x => x.id === li.dataset.id); if (d) docSheet(d); });
longPress($('folderList'), li => folderSheet(li.dataset.f));
longPress($('pages'), el => pageMenu([...$('pages').children].indexOf(el)), '.page');

// ---------- import / capture ----------
for (const inp of document.querySelectorAll('[data-import]')) inp.addEventListener('change', async () => {
  const files = [...inp.files]; inp.value = '';
  if (!files.length) return;
  if ($('idNext').open) $('idNext').close();
  if ($('doc').hidden && !(S.idcard && S.idcard.parts.length)) newDoc();
  S.queue.push(...files); nextFile();
});
// ---------- import de fichiers d'autres applis (PDF, images déjà traitées) ----------
// Les pages sont gardées telles quelles : pas de recadrage, le texte des PDF est repris pour la recherche.
let pdfjs = null;
async function loadPdfjs() {
  if (!pdfjs) { pdfjs = await import(abs('vendor/pdfjs/pdf.min.mjs')); pdfjs.GlobalWorkerOptions.workerSrc = abs('vendor/pdfjs/pdf.worker.min.mjs'); }
  return pdfjs;
}
const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
const baseName = f => (f.name || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_]+/g, ' ').trim();
function blankDoc(title) {
  const now = Date.now(), d = { id: uid(), title: title || 'Import ' + new Date(now).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }),
    cat: S.filter !== 'Tous' ? S.filter : 'Divers', created: now, updated: now, pages: [], thumb: '' };
  if (S.folder && S.folder !== SIGNED) d.folder = S.folder;
  return d;
}
async function addRawPage(doc, c, extra = {}) {
  const p = { id: uid(), w: c.width, h: c.height, ocr: '', ...extra };
  await Vault.putImage(p.id, await Imaging.toBlob(c, 0.8)); doc.pages.push(p);
  if (doc.pages.length === 1) doc.thumb = Imaging.thumb(c);
}
async function importPdf(f, doc) {
  const lib = await loadPdfjs();
  let pdf; const task = lib.getDocument({ data: new Uint8Array(await f.arrayBuffer()) });
  try { pdf = await task.promise; }
  catch (x) { throw new Error(x && x.name === 'PasswordException' ? `« ${f.name} » est protégé par mot de passe` : `« ${f.name} » n'est pas un PDF lisible`); }
  for (let n = 1; n <= pdf.numPages; n++) {
    $('busyTxt').textContent = `${f.name} : page ${n} sur ${pdf.numPages}…`; await tick();
    const page = await pdf.getPage(n), v1 = page.getViewport({ scale: 1 });
    const scale = Math.min(4, 2000 / Math.max(v1.width, v1.height)), vp = page.getViewport({ scale });
    const c = Imaging.canvas(Math.round(vp.width), Math.round(vp.height)), x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: x, canvas: c, viewport: vp }).promise;
    // texte du PDF : sert à la recherche et à la couche de texte du PDF exporté
    const tc = await page.getTextContent(), words = []; let txt = '';
    for (const it of tc.items) {
      if (it.str === undefined) continue;
      txt += it.str + (it.hasEOL ? '\n' : ' ');
      if (!it.str.trim()) continue;
      const t = lib.Util.transform(vp.transform, it.transform), h = Math.hypot(t[2], t[3]);
      if (h > 0 && it.width > 0) words.push([t[4], t[5] - h * 0.8, t[4] + it.width * scale, t[5] + h * 0.2, it.str.trim()]);
    }
    txt = txt.replace(/[ \t]+\n/g, '\n').trim();
    await addRawPage(doc, c, txt ? { ocr: txt, words } : {});
    page.cleanup();
  }
  await task.destroy();
}
async function importFiles(files) {
  if (!files.length) return;
  const pdfs = files.filter(isPdf), imgs = files.filter(f => !isPdf(f) && /^image\//.test(f.type || 'image/'));
  const skipped = files.length - pdfs.length - imgs.length, made = [], errs = [];
  busy(true, 'Import…'); await tick();
  for (const f of pdfs) {
    const doc = blankDoc(baseName(f));
    try { await importPdf(f, doc); if (doc.pages.length) { autoClassify(doc); await saveDoc(doc); made.push(doc); } }
    catch (x) { for (const p of doc.pages) await Vault.deleteImage(p.id); errs.push(x.message); }
  }
  if (imgs.length) {
    const doc = blankDoc(imgs.length === 1 || !/^(IMG|image|photo|\d)/i.test(baseName(imgs[0])) ? baseName(imgs[0]) : '');
    for (let i = 0; i < imgs.length; i++) {
      $('busyTxt').textContent = `Image ${i + 1} sur ${imgs.length}…`; await tick();
      try { await addRawPage(doc, Imaging.scaled(await Imaging.load(imgs[i]), 2400)); } catch { errs.push(`« ${imgs[i].name} » illisible`); }
    }
    if (doc.pages.length) { await saveDoc(doc); made.push(doc); }
  }
  busy(false);
  if (errs.length || skipped) toast([...errs, skipped ? `${skipped} fichier(s) ignoré(s) : seuls les PDF et les images sont acceptés` : ''].filter(Boolean).join(' · '), 6000);
  if (made.length === 1) { await openDoc(made[0]); if (!errs.length) toast(`Importé : ${made[0].pages.length} page${made[0].pages.length > 1 ? 's' : ''}`); }
  else if (made.length) { renderLibrary(); show('library'); if (!errs.length) toast(`${made.length} documents importés`); }
}
$('fileImport').addEventListener('change', () => { const f = [...$('fileImport').files]; $('fileImport').value = ''; importFiles(f); });
// Fichiers reçus par « Partager vers Feuillo » : déposés par le service worker, importés une fois le coffre ouvert.
const SHARE_CACHE = 'feuillo-partage';
async function sharedFiles() {
  if (!('caches' in window)) return [];
  const c = await caches.open(SHARE_CACHE), out = [];
  for (const req of await c.keys()) {
    const r = await c.match(req);
    out.push(new File([await r.blob()], decodeURIComponent(r.headers.get('x-name') || 'fichier'), { type: r.headers.get('content-type') || '' }));
    await c.delete(req);
  }
  return out;
}
async function importShared() {
  if (!/[?&]partage=1/.test(location.search)) return;
  history.replaceState(null, '', location.pathname);
  try { const f = await sharedFiles(); if (f.length) await importFiles(f); } catch (x) { toast('Import impossible : ' + x.message); }
}

function newDoc() {
  const now = Date.now();
  S.doc = { id: uid(), title: 'Scan ' + new Date(now).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }),
    cat: S.filter !== 'Tous' ? S.filter : 'Divers', created: now, updated: now, pages: [], thumb: '' };
  if (S.folder && S.folder !== SIGNED) S.doc.folder = S.folder;
}
async function nextFile() {
  const f = S.queue.shift();
  $('cropAll').hidden = !S.queue.length || !!S.idcard;
  if (!f) {
    if (!(S.doc && S.doc.pages.length)) { S.autoOcr = false; renderLibrary(); show('library'); return; }
    await openDoc(S.doc);
    if (S.autoOcr) { S.autoOcr = false; $('doOcr').click(); }
    return;
  }
  busy(true, 'Détection des bords…'); await tick();
  try {
    S.src = await Imaging.load(f);
    S.quad = Imaging.detect(S.src, S.idcard ? { ratio: ID_RATIO } : {});
    // Le cadre vu en direct (médiane de plusieurs images) sert de référence : si la détection sur la photo
    // s'en écarte nettement ou échoue, on garde le cadre stable.
    if (f.quad) {
      const live = f.quad.map(([x, y]) => [x * S.src.width, y * S.src.height]), D = Math.hypot(S.src.width, S.src.height);
      if (!S.quad || S.quad.some((p, i) => Math.hypot(p[0] - live[i][0], p[1] - live[i][1]) > D * 0.04)) S.quad = live;
    }
    $('cropNote').textContent = S.quad ? 'Ajustez les coins si besoin (pincez pour zoomer).' : 'Bords non trouvés : placez les 4 coins à la main.';
    if (!S.quad) S.quad = insetQuad(S.src, 0.05);
    busy(false); show('crop'); drawCrop();
  } catch (x) { busy(false); toast(x.message); nextFile(); }
}
const insetQuad = (c, k) => { const dx = c.width * k, dy = c.height * k; return [[dx, dy], [c.width - dx, dy], [c.width - dx, c.height - dy], [dx, c.height - dy]]; };

// ---------- zoom : pincer à deux doigts, double-toucher, déplacer l'image agrandie ----------
function Zoomer(stage, el, { canPan = () => true, onChange = () => {}, onPinchStart = () => {}, max = 6 } = {}) {
  const Z = { s: 1, tx: 0, ty: 0, pts: new Map(), pinch: null, pan: null, lastTap: 0, moved: false, gesture: false };
  const apply = () => { el.style.transformOrigin = '0 0'; el.style.transform = Z.s === 1 ? '' : `translate(${Z.tx}px,${Z.ty}px) scale(${Z.s})`; onChange(); };
  const base = () => { const r = el.getBoundingClientRect(); return { L: r.left - Z.tx, T: r.top - Z.ty, W: r.width / Z.s, H: r.height / Z.s }; };
  function clamp() {
    if (Z.s <= 1.01) { Z.s = 1; Z.tx = Z.ty = 0; return; }
    const b = base(), sr = stage.getBoundingClientRect(), cx = sr.left + sr.width / 2, cy = sr.top + sr.height / 2;
    // le centre de l'écran reste sur l'image
    Z.tx = Math.min(cx - b.L, Math.max(cx - b.L - Z.s * b.W, Z.tx));
    Z.ty = Math.min(cy - b.T, Math.max(cy - b.T - Z.s * b.H, Z.ty));
  }
  function zoomAt(px, py, ns) {
    const b = base(), qx = (px - b.L - Z.tx) / Z.s, qy = (py - b.T - Z.ty) / Z.s;
    Z.s = Math.max(1, Math.min(max, ns)); Z.tx = px - b.L - Z.s * qx; Z.ty = py - b.T - Z.s * qy; clamp(); apply();
  }
  Z.reset = () => { Z.s = 1; Z.tx = Z.ty = 0; Z.pts.clear(); Z.pinch = Z.pan = null; Z.gesture = false; apply(); };
  Z.busy = () => Z.gesture || Z.pts.size > 1;
  stage.addEventListener('pointerdown', e => {
    Z.pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (Z.pts.size === 2) {
      const [a, b] = [...Z.pts.values()];
      Z.pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, s: Z.s, mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 }; Z.pan = null; Z.gesture = true;
      onPinchStart(); e.stopPropagation(); e.preventDefault(); return;
    }
    if (Z.pts.size > 2) { e.stopPropagation(); return; }
    Z.moved = false; Z.down = [e.clientX, e.clientY];
    if (Z.s > 1 && canPan(e)) { Z.pan = { x: e.clientX, y: e.clientY, tx: Z.tx, ty: Z.ty }; e.stopPropagation(); }
  }, true);
  stage.addEventListener('pointermove', e => {
    if (!Z.pts.has(e.pointerId)) return;
    Z.pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (Z.down && Math.hypot(e.clientX - Z.down[0], e.clientY - Z.down[1]) > 12) Z.moved = true;
    if (Z.pinch && Z.pts.size >= 2) {
      const [a, b] = [...Z.pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
      zoomAt(Z.pinch.mx, Z.pinch.my, Z.pinch.s * d / Z.pinch.d);
      Z.tx += mx - Z.pinch.mx; Z.ty += my - Z.pinch.my; Z.pinch.mx = mx; Z.pinch.my = my; Z.pinch.s = Z.s; Z.pinch.d = d; clamp(); apply();
      e.stopPropagation(); e.preventDefault();
    } else if (Z.pan && Z.moved) {
      Z.gesture = true; Z.tx = Z.pan.tx + e.clientX - Z.pan.x; Z.ty = Z.pan.ty + e.clientY - Z.pan.y; clamp(); apply(); e.stopPropagation();
    }
  }, true);
  const up = e => {
    if (!Z.pts.has(e.pointerId)) return;
    Z.pts.delete(e.pointerId);
    const wasGesture = Z.gesture;
    if (Z.pts.size < 2) Z.pinch = null;
    if (Z.pts.size === 0) {
      Z.pan = null; Z.gesture = false;
      if (!wasGesture && !Z.moved && e.type === 'pointerup') { // double-toucher : agrandir là où on touche, ou revenir
        const now = Date.now();
        if (now - Z.lastTap < 320 && Z.tapAt && Math.hypot(e.clientX - Z.tapAt[0], e.clientY - Z.tapAt[1]) < 30) {
          Z.lastTap = 0; if (Z.s > 1) { Z.s = 1; clamp(); apply(); } else zoomAt(e.clientX, e.clientY, 2.5);
          e.stopPropagation(); return;
        }
        Z.lastTap = now; Z.tapAt = [e.clientX, e.clientY];
      }
    }
    if (wasGesture) e.stopPropagation();
  };
  stage.addEventListener('pointerup', up, true); stage.addEventListener('pointercancel', up, true);
  stage.addEventListener('wheel', e => { e.preventDefault(); zoomAt(e.clientX, e.clientY, Z.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15)); }, { passive: false });
  return Z;
}

// ---------- recadrage ----------
function cropGeom() {
  const cv = $('cropCanvas'), r = cv.getBoundingClientRect(), sr = $('cropStage').getBoundingClientRect();
  return { ox: r.left - sr.left, oy: r.top - sr.top, k: r.width / cv.width };
}
function drawCrop() {
  const cv = $('cropCanvas'); CZ.reset(); cv.width = S.src.width; cv.height = S.src.height;
  cv.getContext('2d').drawImage(S.src, 0, 0);
  requestAnimationFrame(drawHandles);
}
function drawHandles() {
  const { ox, oy, k } = cropGeom(), P = S.quad.map(([x, y]) => [ox + x * k, oy + y * k]);
  $('cropSvg').innerHTML = `<polygon points="${P.map(p => p.join(',')).join(' ')}"/>` +
    P.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="14" data-i="${i}"/>`).join('');
}
addEventListener('resize', () => { if (!$('crop').hidden) drawHandles(); });
const nearHandle = e => {
  const { ox, oy, k } = cropGeom(), sr = $('cropStage').getBoundingClientRect(), px = e.clientX - sr.left, py = e.clientY - sr.top;
  return S.quad && S.quad.some(([x, y]) => Math.hypot(ox + x * k - px, oy + y * k - py) < 48);
};
let cropDragCancel = () => {};
const CZ = Zoomer($('cropStage'), $('cropCanvas'), { canPan: e => !nearHandle(e), onChange: () => { if (S.quad) drawHandles(); }, onPinchStart: () => cropDragCancel() });
{
  let drag = -1;
  const svg = $('cropSvg');
  cropDragCancel = () => { drag = -1; };
  svg.addEventListener('pointerdown', e => {
    const { ox, oy, k } = cropGeom(), sr = $('cropStage').getBoundingClientRect();
    const px = e.clientX - sr.left, py = e.clientY - sr.top; let best = 48;
    S.quad.forEach(([x, y], i) => { const d = Math.hypot(ox + x * k - px, oy + y * k - py); if (d < best) { best = d; drag = i; } });
    if (drag >= 0) { svg.setPointerCapture(e.pointerId); e.preventDefault(); }
  });
  svg.addEventListener('pointermove', e => {
    if (drag < 0) return;
    const { ox, oy, k } = cropGeom(), sr = $('cropStage').getBoundingClientRect();
    const x = (e.clientX - sr.left - ox) / k, y = (e.clientY - sr.top - oy) / k;
    S.quad[drag] = [Math.max(0, Math.min(S.src.width, x)), Math.max(0, Math.min(S.src.height, y))];
    drawHandles();
  });
  const end = () => { drag = -1; };
  svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
}
$('cropAuto').onclick = () => {
  const q = Imaging.detect(S.src);
  if (q) { S.quad = q; $('cropNote').textContent = 'Bords détectés.'; } else $('cropNote').textContent = 'Bords non trouvés : placez les coins à la main.';
  drawHandles();
};
$('cropFull').onclick = () => { S.quad = insetQuad(S.src, 0); drawHandles(); };
$('cropRot').onclick = () => {
  const h = S.src.height; S.src = Imaging.rotate(S.src);
  S.quad = Imaging.order(S.quad.map(([x, y]) => [h - y, x])); drawCrop();
};
$('cropCancel').onclick = () => {
  if (S.recrop) { S.recrop = false; S.src = null; show('edit'); return; }
  S.src = null;
  if (S.idcard && S.idcard.parts.length) { $('idSkip').click(); return; }
  S.idcard = null; nextFile();
};
$('cropOk').onclick = async () => {
  if (S.recrop) {
    busy(true, 'Redressement…'); await tick();
    snapshot(); editSet(Imaging.warp(S.src, S.quad)); S.src = null; S.recrop = false;
    E.dirty = E.geom = true; E.filterSrc = null; busy(false); show('edit'); return;
  }
  busy(true, 'Redressement…'); await tick();
  S.warped = Imaging.warp(S.src, S.quad, S.idcard ? 'id' : undefined);
  S.preview = Imaging.scaled(S.warped, 1000);
  busy(false); $('adjust').dataset.mode = S.mode; show('adjust');
  filterStrip($('filters'), S.preview, S.mode, pickAdjustFilter); renderAdjust();
};

// ---------- retouche ----------
let adjRaf = 0;
function renderAdjust() {
  cancelAnimationFrame(adjRaf);
  adjRaf = requestAnimationFrame(() => {
    const out = Imaging.apply(S.preview, S.mode, tuneOpts()), cv = $('adjCanvas');
    cv.width = out.width; cv.height = out.height; cv.getContext('2d').drawImage(out, 0, 0);
  });
}
// Bande de filtres en vignettes, réutilisée par l'écran « Améliorer » et par l'éditeur.
function filterStrip(el, src, current, pick) {
  el.innerHTML = Imaging.FILTERS.map(([k, l]) => `<button role="radio" data-f="${k}" aria-checked="${k === current}"><canvas width="76" height="84"></canvas><span>${esc(l)}</span></button>`).join('');
  const small = Imaging.scaled(src, 160);
  el.querySelectorAll('button').forEach(b => {
    const out = Imaging.apply(small, b.dataset.f), c = b.querySelector('canvas'), x = c.getContext('2d');
    const k = Math.max(c.width / out.width, c.height / out.height);
    x.drawImage(out, (c.width - out.width * k) / 2, 0, out.width * k, out.height * k);
    b.onclick = () => { el.querySelectorAll('button').forEach(o => o.setAttribute('aria-checked', o === b)); pick(b.dataset.f); };
  });
  const on = el.querySelector('[aria-checked=true]'); if (on) on.scrollIntoView({ inline: 'center', block: 'nearest' });
}
function pickAdjustFilter(f) { S.mode = f; $('adjust').dataset.mode = f; renderAdjust(); }
const sliders = [...document.querySelectorAll('#sliders input')];
function tuneOpts() {
  const o = { auto: $('tAuto').getAttribute('aria-pressed') === 'true' };
  for (const r of sliders) { o[r.dataset.o] = +r.value; r.nextElementSibling.textContent = r.value > 0 ? '+' + r.value : r.value; }
  return o;
}
for (const r of sliders) r.oninput = renderAdjust;
$('tAuto').onclick = () => { const b = $('tAuto'); b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); renderAdjust(); };
$('tMore').onclick = () => { const on = $('sliders').classList.toggle('more'); $('tMore').setAttribute('aria-expanded', on); $('tMore').textContent = on ? 'Moins' : 'Plus de réglages'; };
$('tReset').onclick = () => { for (const r of sliders) r.value = 0; $('tAuto').setAttribute('aria-pressed', 'false'); renderAdjust(); };
$('adjBack').onclick = () => { show('crop'); drawCrop(); };
$('adjOk').onclick = async () => {
  busy(true, 'Enregistrement chiffré…'); await tick();
  try {
    let out = Imaging.apply(S.warped, S.mode, tuneOpts()); const orig = S.warped;
    S.src = S.warped = S.preview = null;
    if (S.idcard) {
      S.idcard.parts.push(out);
      if (S.idcard.parts.length < 2) { busy(false); if (S.queue.length) nextFile(); else $('idNext').showModal(); return; }
      out = composeId(S.idcard.parts); S.mode = S.idcard.prevMode || S.mode; S.idcard = null;
      return addPageCanvas(out);
    }
    await addPageCanvas(out, orig);
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
};
async function storePage(out, orig) {
  const blob = await Imaging.toBlob(out);
  let p;
  if (S.retake) { p = S.retake; S.retake = null; Object.assign(p, { w: out.width, h: out.height, ocr: '', words: null }); }
  else { p = { id: uid(), w: out.width, h: out.height, ocr: '' }; S.doc.pages.push(p); }
  await Vault.putImage(p.id, blob);
  if (orig) { await Vault.putImage(p.id + '_o', await Imaging.toBlob(Imaging.scaled(orig, 2000), 0.72)); p.orig = true; p.annotated = false; }
  else if (p.orig) { await Vault.deleteImage(p.id + '_o'); p.orig = false; }
  if (S.doc.pages[0] === p) S.doc.thumb = Imaging.thumb(out);
}
async function addPageCanvas(out, orig) {
  busy(true, 'Enregistrement chiffré…');
  await storePage(out, orig); await saveDoc(S.doc);
  busy(false); toast(`Page ${S.doc.pages.length} ajoutée`); nextFile();
}
// Valide la page affichée et toutes les suivantes du lot, avec les bords détectés et le filtre choisi.
$('cropAll').onclick = async () => {
  const total = S.queue.length + 1, o = tuneOpts();
  busy(true, `Traitement de ${total} pages…`); await tick();
  try {
    const items = [{ src: S.src, quad: S.quad }, ...S.queue.splice(0)];
    for (let i = 0; i < items.length; i++) {
      $('busyTxt').textContent = `Page ${i + 1} sur ${total}…`; await tick();
      let src = items[i].src, quad = items[i].quad;
      if (!src) { src = await Imaging.load(items[i]); quad = Imaging.detect(src) || insetQuad(src, 0); }
      const w = Imaging.warp(src, quad); await storePage(Imaging.apply(w, S.mode, o), w);
    }
    S.src = null; await saveDoc(S.doc); busy(false); toast(`${total} pages ajoutées`); nextFile();
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
};
async function saveDoc(doc) {
  await Vault.saveDoc(doc);
  if (!S.docs.includes(doc)) S.docs.unshift(doc);
  S.docs.sort((a, b) => b.updated - a.updated);
}

// ---------- document ----------
function freeUrls() { S.urls.forEach(u => URL.revokeObjectURL(u)); S.urls = []; }
function renderCatSelect() {
  const cats = allCats(); if (!cats.includes(S.doc.cat)) cats.push(S.doc.cat);
  $('docCat').innerHTML = cats.map(c => `<option${c === S.doc.cat ? ' selected' : ''}>${esc(c)}</option>`).join('') +
    '<option value="__new">+ Nouvelle catégorie…</option>';
}
async function openDoc(doc) {
  S.doc = doc; freeUrls(); show('doc');
  $('docTitle').value = doc.title; renderCatSelect();
  const txt = doc.pages.map((p, i) => p.ocr ? `— Page ${i + 1} —\n${p.ocr}` : '').filter(Boolean).join('\n\n');
  $('ocrText').textContent = txt; $('ocrBox').hidden = !txt;
  const ro = !!S.reorder, n = doc.pages.length;
  $('reorderBar').hidden = !ro;
  $('pages').innerHTML = doc.pages.map((p, i) => `<div class="page"><img alt="Page ${i + 1}"><span class="n">${i + 1}</span>` + (ro
    ? (i > 0 ? `<button class="up" data-i="${i}" aria-label="Déplacer la page ${i + 1} avant">←</button>` : '') + (i < n - 1 ? `<button class="dn" data-i="${i}" aria-label="Déplacer la page ${i + 1} après">→</button>` : '')
    : '') + `</div>`).join('');
  const imgs = $('pages').querySelectorAll('img');
  for (let i = 0; i < doc.pages.length; i++) {
    try { const u = URL.createObjectURL(await Vault.getImage(doc.pages[i].id)); S.urls.push(u); if (imgs[i]) imgs[i].src = u; } catch { /* page illisible */ }
  }
}
$('pages').onclick = async e => {
  const b = e.target.closest('.x');
  const mv = e.target.closest('.up,.dn');
  if (mv) {
    const i = +mv.dataset.i, j = mv.classList.contains('up') ? i - 1 : i + 1, P = S.doc.pages;
    [P[i], P[j]] = [P[j], P[i]];
    if (i === 0 || j === 0) await refreshThumb(S.doc);
    await saveDoc(S.doc); return openDoc(S.doc);
  }
  if (!b) { if (S.reorder) return; const pg = e.target.closest('.page'); if (pg) openEditor([...$('pages').children].indexOf(pg)); return; }
};
async function deletePage(i) {
  if (!(await dialog(`Supprimer la page ${i + 1} ?`, { ok: 'Supprimer', danger: true }))) return;
  const [p] = S.doc.pages.splice(i, 1); await Vault.deleteImage(p.id); if (p.orig) await Vault.deleteImage(p.id + '_o');
  if (!S.doc.pages.length) { await Vault.deleteDoc(S.doc); S.docs = S.docs.filter(d => d !== S.doc); goLibrary(); return; }
  if (i === 0) S.doc.thumb = Imaging.thumb(await blobToCanvas(await Vault.getImage(S.doc.pages[0].id)));
  await saveDoc(S.doc); openDoc(S.doc);
}
$('docTitle').addEventListener('change', async () => {
  const t = $('docTitle').value.trim(); if (!t) { $('docTitle').value = S.doc.title; return; }
  S.doc.title = t; await saveDoc(S.doc); toast('Nom modifié');
});
$('docTitle').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
$('docCat').onchange = async () => {
  let c = $('docCat').value;
  if (c === '__new') {
    c = await dialog('Nom de la nouvelle catégorie', { ok: 'Créer', input: '' });
    if (!c) { renderCatSelect(); return; }
  }
  S.doc.cat = c; await saveDoc(S.doc); renderCatSelect(); toast(`Classé dans « ${c} »`);
};
function goLibrary() { freeUrls(); S.doc = null; S.reorder = false; renderLibrary(); show('library'); }
$('docBack').onclick = goLibrary;
async function deleteDocAsk() {
  if (!(await dialog(`Supprimer définitivement « ${S.doc.title} » ?`, { ok: 'Supprimer', danger: true }))) return;
  await Vault.deleteDoc(S.doc); S.docs = S.docs.filter(d => d !== S.doc); goLibrary(); toast('Document supprimé');
}
function blobToCanvas(blob) { return Imaging.load(blob); }

// ---------- reconnaissance de texte ----------
const abs = p => new URL(p, location.href).href;
async function ocrWorker(log, langs = 'fra+eng') {
  if (S.ocrWorker && S.ocrLangs !== langs) { (await S.ocrWorker).terminate(); S.ocrWorker = null; }
  S.ocrLangs = langs;
  if (!S.ocrWorker) S.ocrWorker = Tesseract.createWorker(langs.split('+'), 1, {
    workerPath: abs('vendor/worker.min.js'), corePath: abs('vendor/core'), langPath: abs('vendor/lang'),
    logger: m => log && log(m),
  });
  return S.ocrWorker;
}
let ocrLog = null;
$('doOcr').onclick = async () => {
  const doc = S.doc, todo = doc.pages.filter(p => !p.ocr);
  if (!todo.length) { $('ocrBox').hidden = false; $('ocrBox').open = true; toast('Texte déjà reconnu'); return; }
  busy(true, 'Chargement de la lecture de texte…');
  try {
    ocrLog = null;
    const w = await ocrWorker(m => ocrLog && ocrLog(m), $('ocrLang').value);
    for (let i = 0; i < todo.length; i++) {
      const n = doc.pages.indexOf(todo[i]) + 1;
      ocrLog = m => { if (m.status === 'recognizing text') $('busyTxt').textContent = `Lecture page ${n} : ${Math.round(m.progress * 100)} %`; };
      $('busyTxt').textContent = `Lecture page ${n}…`;
      const r = await w.recognize(await Vault.getImage(todo[i].id), {}, { text: true, blocks: true });
      todo[i].ocr = (r.data.text || '').trim() || '(aucun texte trouvé)';
      todo[i].words = wordsOf(r.data);
    }
    const auto = autoClassify(doc);
    await saveDoc(doc); busy(false);
    if (auto) toast(auto, 5000);
    if (S.doc === doc) { await openDoc(doc); $('ocrBox').open = true; }
    if (!auto) toast('Texte reconnu et enregistré');
  } catch (x) { busy(false); S.ocrWorker = null; toast('Lecture impossible : ' + x.message); }
};
$('copyTxt').onclick = async () => {
  try { await navigator.clipboard.writeText($('ocrText').textContent); toast('Texte copié'); }
  catch { toast('Copie refusée : sélectionnez le texte à la main'); }
};

// ---------- export / partage ----------
function blobToDataURL(b) { return new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); }
// Taille d'envoi : côté le plus long en pixels et qualité JPEG.
const QUALITY = {
  compact: { max: 1600, q: 0.6, label: 'Compacte' },   // ≈ 135 ppp sur A4, lisible et léger
  standard: { max: 2000, q: 0.72, label: 'Standard' }, // ≈ 170 ppp
  high: { max: 0, q: 0, label: 'Haute qualité' },     // image enregistrée, sans recompression
};
const qPref = () => { try { return localStorage.getItem('exportQ') || 'compact'; } catch { return 'compact'; } };
async function exportImage(p) {
  const blob = await Vault.getImage(p.id), Q = QUALITY[$('expQ').value] || QUALITY.compact, wm = S.doc && S.doc.watermark;
  if (!Q.max && !wm) return blob;
  let c = await Imaging.load(blob); if (Q.max) c = Imaging.scaled(c, Q.max);
  if (wm) drawWatermark(c, wm);
  const out = await Imaging.toBlob(c, Q.q || 0.88);
  return out.size < blob.size || wm ? out : blob;
}
// Filigrane répété en diagonale, ajouté seulement aux fichiers partagés : les pages du coffre restent intactes.
function drawWatermark(c, text) {
  const x = c.getContext('2d'), fs = Math.round(c.width / 16);
  x.save(); x.globalAlpha = 0.16; x.fillStyle = '#d42b1e'; x.font = `800 ${fs}px Manrope, sans-serif`; x.textAlign = 'center';
  x.translate(c.width / 2, c.height / 2); x.rotate(-Math.PI / 6);
  const step = fs * 3.2, span = Math.hypot(c.width, c.height);
  for (let y = -span / 2; y < span / 2; y += step) x.fillText(text, (Math.round(y / step) % 2) * fs * 2, y);
  x.restore();
}
async function buildPdf(doc) {
  const { jsPDF } = window.jspdf; let pdf = null;
  for (const p of doc.pages) {
    const land = p.w > p.h, W = land ? 297 : 210, H = land ? 210 : 297;
    if (!pdf) pdf = new jsPDF({ orientation: land ? 'l' : 'p', unit: 'mm', format: 'a4', compress: true });
    else pdf.addPage('a4', land ? 'l' : 'p');
    const k = Math.min(W / p.w, H / p.h), w = p.w * k, h = p.h * k;
    pdf.addImage(await blobToDataURL(await exportImage(p)), 'JPEG', (W - w) / 2, (H - h) / 2, w, h, undefined, 'NONE');
    if (p.words && p.words.length) textLayer(pdf, p.words, k, (W - w) / 2, (H - h) / 2);
  }
  pdf.setProperties({ title: doc.title, creator: 'Feuillo' });
  return new File([pdf.output('blob')], fileName(doc.title) + '.pdf', { type: 'application/pdf' });
}
async function jpegFiles(doc) {
  const out = [], n = doc.pages.length;
  for (let i = 0; i < n; i++) out.push(new File([await exportImage(doc.pages[i])], fileName(doc.title) + (n > 1 ? `-${i + 1}` : '') + '.jpg', { type: 'image/jpeg' }));
  return out;
}
const fmtSize = b => b < 1e6 ? Math.max(1, Math.round(b / 1024)) + ' Ko' : (b / 1048576).toFixed(1).replace('.', ',') + ' Mo';
async function doShare(make, label) {
  busy(true, `Préparation ${label}…`); await tick();
  try {
    const files = await make(S.doc); busy(false);
    const total = files.reduce((s, f) => s + f.size, 0);
    if (total > 20 * 1048576 && !(await dialog(`Les fichiers font ${fmtSize(total)}, au-delà de la limite de beaucoup de messageries (20 à 25 Mo). Choisissez la taille « Compacte » ou envoyez quand même.`, { ok: 'Envoyer quand même' }))) return;
    const r = await Platform.share(files, S.doc.title);
    if (r === 'saved') toast(`Fichier enregistré (${fmtSize(total)}) : le partage n'est pas disponible ici`);
    else if (r === 'shared') toast(`Envoyé : ${fmtSize(total)}`);
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
}
$('sharePdf').onclick = () => doShare(async d => [await buildPdf(d)], 'du PDF');
$('shareJpg').onclick = () => doShare(jpegFiles, 'des photos');
$('savePdf').onclick = async () => {
  busy(true, 'Préparation du PDF…'); await tick();
  try { const f = await buildPdf(S.doc); busy(false); await Platform.save(f); toast(`PDF enregistré (${fmtSize(f.size)})`); }
  catch (x) { busy(false); toast('Erreur : ' + x.message); }
};

$('expQ').value = qPref();
try { $('ocrLang').value = localStorage.getItem('ocrLang') || 'fra+eng'; } catch { /* pas de stockage */ }
$('ocrLang').onchange = () => { try { localStorage.setItem('ocrLang', $('ocrLang').value); } catch { /* idem */ } };

// ---------- menus ----------
// Petit menu qui s'ouvre contre l'élément touché (appui long) ; la liste défile si elle est longue.
function menu(title, items) { const a = S.anchor; S.anchor = null; return a && a.isConnected ? popMenu(a, title, items) : sheet(title, items); }
function popMenu(anchor, title, items) {
  return new Promise(res => {
    const bg = document.createElement('div'); bg.className = 'pop-bg';
    const m = document.createElement('div'); m.className = 'pop'; m.setAttribute('role', 'menu');
    m.innerHTML = `<div class="pop-t">${esc(title)}</div><div class="pop-list">` +
      items.map((it, i) => `<button role="menuitem" data-i="${i}" class="${it.danger ? 'danger-text' : ''}">${esc(it.label)}</button>`).join('') + '</div>';
    bg.appendChild(m); document.body.appendChild(bg);
    const r = anchor.getBoundingClientRect(), vh = innerHeight, vw = innerWidth, W = Math.min(280, vw - 24);
    m.style.width = W + 'px';
    m.style.left = Math.max(12, Math.min(vw - W - 12, r.left + r.width / 2 - W / 2)) + 'px';
    const below = vh - r.bottom, above = r.top;
    if (below >= 260 || below >= above) { const top = Math.min(r.bottom + 6, vh - 200); m.style.top = top + 'px'; m.style.maxHeight = (vh - top - 12) + 'px'; m.style.transformOrigin = 'top center'; }
    else { m.style.bottom = (vh - r.top + 6) + 'px'; m.style.maxHeight = (r.top - 18) + 'px'; m.style.transformOrigin = 'bottom center'; }
    const done = v => { bg.remove(); res(v); };
    bg.addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (b) done(items[+b.dataset.i].value); else if (!m.contains(e.target)) done(null); });
    const back = e => { if (e.key === 'Escape') { removeEventListener('keydown', back); done(null); } }; addEventListener('keydown', back);
  });
}
function sheet(title, items) {
  const d = $('sheet');
  $('sheetTitle').textContent = title;
  $('sheetBtns').innerHTML = items.map((it, i) => `<button value="${i + 1}" class="btn ghost${it.danger ? ' danger-text' : ''}">${esc(it.label)}</button>`).join('');
  return new Promise(res => {
    d.onclose = () => { const v = +d.returnValue; res(v ? items[v - 1].value : null); };
    d.returnValue = ''; d.showModal();
  });
}
async function refreshThumb(doc) {
  if (doc.pages.length) doc.thumb = Imaging.thumb(await Imaging.load(await Vault.getImage(doc.pages[0].id)));
}

// ---------- pages : pivoter, déplacer, extraire, signer ----------
async function pageMenu(i) {
  const doc = S.doc, n = doc.pages.length, p = doc.pages[i];
  const items = [{ label: 'Modifier la page (rogner, filtres, annoter…)', value: 'edit' }, { label: 'Pivoter d’un quart de tour', value: 'rot' }];
  if (i > 0) items.push({ label: '← Déplacer avant', value: 'left' });
  if (i < n - 1) items.push({ label: 'Déplacer après →', value: 'right' });
  items.push({ label: 'Signer cette page', value: 'sign' });
  if (n > 1) items.push({ label: 'Extraire dans un nouveau document', value: 'split' });
  items.push({ label: 'Supprimer la page', value: 'del', danger: true });
  const a = await menu(`Page ${i + 1}`, items);
  if (a) pageMenuAction(i, a);
}
async function pageMenuAction(i, a) {
  const doc = S.doc, p = doc.pages[i];
  if (a === 'del') return deletePage(i);
  if (a === 'edit') return openEditor(i);
  if (a === 'sign') return startSign(p);
  busy(true);
  try {
    if (a === 'rot') {
      const c = Imaging.rotate(await Imaging.load(await Vault.getImage(p.id)));
      await Vault.putImage(p.id, await Imaging.toBlob(c, 0.9));
      p.w = c.width; p.h = c.height; p.words = null;
      if (p.orig) { await Vault.deleteImage(p.id + '_o'); p.orig = false; }
    } else if (a === 'left' || a === 'right') {
      const j = a === 'left' ? i - 1 : i + 1;
      [doc.pages[i], doc.pages[j]] = [doc.pages[j], doc.pages[i]];
    } else if (a === 'split') {
      doc.pages.splice(i, 1);
      const nd = { id: uid(), title: `${doc.title} (page ${i + 1})`, cat: doc.cat, created: Date.now(), updated: Date.now(), pages: [p], thumb: '' };
      await refreshThumb(nd); await saveDoc(nd);
      toast(`Page extraite dans « ${nd.title} »`);
    }
    if (a !== 'split' || i === 0) await refreshThumb(doc);
    await saveDoc(doc); busy(false); openDoc(doc);
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
}

$('docMenu').onclick = async () => {
  const others = S.docs.filter(d => d !== S.doc);
  const a = await sheet(S.doc.title, [
    { label: S.doc.folder ? `Dossier : ${S.doc.folder} (changer…)` : 'Ranger dans un dossier…', value: 'folder' },
    ...(others.length ? [{ label: 'Fusionner avec un autre document…', value: 'merge' }] : []),
    { label: 'Supprimer le document', value: 'del', danger: true },
  ]);
  if (a === 'del') return deleteDocAsk();
  if (a === 'folder') {
    const f = await pickFolder('Ranger dans :'); if (!f) return;
    if (f === '__root') delete S.doc.folder; else S.doc.folder = f;
    await saveDoc(S.doc); toast(f === '__root' ? 'Sorti du dossier' : `Rangé dans « ${f} »`); return;
  }
  if (a !== 'merge') return;
  const o = await sheet('Ajouter à la fin de ce document :', others.map(d => ({ label: `${d.title} (${d.pages.length} p.)`, value: d })));
  if (!o) return;
  S.doc.pages.push(...o.pages);
  await saveDoc(S.doc); await Vault.removeDocRecord(o.id);
  S.docs = S.docs.filter(d => d !== o); openDoc(S.doc); toast('Documents fusionnés');
};

$('libMenu').onclick = async () => {
  const a = await sheet('Options', [
    { label: 'Scanner une carte (recto et verso sur une page)', value: 'id' },
    { label: 'Lire un QR code', value: 'qr' },
    { label: 'Sauvegarder le coffre (Drive, e-mail…)', value: 'backup' },
    { label: 'Restaurer une sauvegarde', value: 'restore' },
    { label: Bio.enabled() ? 'Désactiver le déverrouillage par empreinte' : 'Déverrouiller avec l’empreinte…', value: 'bio' },
    { label: `Version : ${APP_VERSION} (rechercher une mise à jour)`, value: 'update' },
  ]);
  if (a === 'bio') {
    if (Bio.enabled()) { Bio.disable(); return toast('Empreinte désactivée'); }
    if (!(await Bio.available())) return toast('Aucune empreinte ou reconnaissance faciale disponible sur cet appareil.', 5000);
    const pass = await dialog('Entrez votre code secret pour activer l’empreinte', { ok: 'Continuer', input: '', password: true });
    if (!pass) return;
    if (!(await Vault.unlock(pass))) return toast('Code incorrect');
    return enableBio(pass);
  }
  if (a === 'update') {
    const reg = await navigator.serviceWorker?.getRegistration(); if (reg) await reg.update().catch(() => {});
    toast(S.updateReady ? 'Nouvelle version prête : verrouillez pour l’appliquer.' : 'Recherche faite. Si une version existe, elle s’installe en arrière-plan.', 4000);
  }
  if (a === 'id') openCamera('id');
  else if (a === 'qr') openCamera('qr');
  else if (a === 'backup') backup();
  else if (a === 'restore') $('restoreIn').click();
};

// ---------- carte d'identité : recto et verso, taille réelle, sur une page A4 ----------
function composeId(parts) {
  const DPI = 200, mm = v => Math.round(v / 25.4 * DPI), page = Imaging.canvas(mm(210), mm(297)), x = page.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, page.width, page.height);
  const cw = mm(85.6);
  parts.forEach((c, i) => {
    if (c.height > c.width) c = Imaging.rotate(c); // une carte se pose à l'horizontale
    const w = cw, h = Math.round(w * c.height / c.width);
    const y = i === 0 ? mm(40) : mm(40) + mm(54) + mm(30);
    x.drawImage(c, Math.round((page.width - w) / 2), y, w, h);
  });
  if (/^Scan /.test(S.doc.title)) { S.doc.title = 'Carte d’identité'; S.doc.cat = 'Identité'; }
  return page;
}
$('idSkip').onclick = async () => {
  $('idNext').close();
  if (!S.idcard) return;
  const out = composeId(S.idcard.parts); S.mode = S.idcard.prevMode || S.mode; S.idcard = null;
  await addPageCanvas(out);
};

// ---------- QR code ----------
async function findQr(c) {
  if ('BarcodeDetector' in window) {
    try { const r = await new BarcodeDetector({ formats: ['qr_code'] }).detect(c); if (r[0]) return r[0].rawValue; } catch { /* repli */ }
  }
  if (window.jsQR) {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height), r = jsQR(d.data, c.width, c.height);
    if (r) return r.data;
  }
  return null;
}
async function showQr(txt) {
  const url = /^https?:\/\/\S+$/i.test(txt.trim());
  const a = await sheet(txt.length > 300 ? txt.slice(0, 300) + '…' : txt, [
    { label: 'Copier le texte', value: 'copy' }, ...(url ? [{ label: 'Ouvrir le lien', value: 'open' }] : []),
  ]);
  if (a === 'copy') { try { await navigator.clipboard.writeText(txt); toast('Copié'); } catch { toast('Copie refusée'); } }
  if (a === 'open') window.open(txt.trim(), '_blank', 'noopener');
}
$('qrIn').onchange = async () => {
  const f = $('qrIn').files[0]; $('qrIn').value = ''; if (!f) return;
  busy(true, 'Recherche du QR code…'); await tick();
  try {
    const txt = await findQr(Imaging.scaled(await Imaging.load(f), 1400)); busy(false);
    if (txt === null) return toast('Aucun QR code trouvé. Rapprochez-vous et réessayez.');
    showQr(txt);
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
};

// ---------- prise de vue intégrée ----------
const Cam = { stream: null, track: null, miss: 0, jump: 0, hist: [], mode: 'scan', lot: false, shots: [], timer: 0, append: false, quad: null, back: 'library' };
const HINTS = { scan: 'Cadrez le document', text: 'Le texte sera lu après la prise', id: 'Recto de la carte', qr: 'Visez le QR code' };
function camHint(t) { $('camHint').textContent = t || HINTS[Cam.mode]; }
function stopCamera() {
  clearTimeout(Cam.timer); Cam.timer = 0;
  if (Cam.stream) Cam.stream.getTracks().forEach(t => t.stop());
  Cam.stream = Cam.track = null; $('camVideo').srcObject = null; $('camSvg').innerHTML = '';
}
async function startStream() {
  stopCamera();
  const hd = $('camHD').getAttribute('aria-pressed') === 'true';
  Cam.stream = await navigator.mediaDevices.getUserMedia({ audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: hd ? 3840 : 1920 }, height: { ideal: hd ? 2160 : 1080 } } });
  Cam.track = Cam.stream.getVideoTracks()[0];
  const caps = Cam.track.getCapabilities ? Cam.track.getCapabilities() : {};
  $('camTorch').hidden = !caps.torch; $('camTorch').setAttribute('aria-pressed', 'false');
  const v = $('camVideo'); v.srcObject = Cam.stream; await v.play().catch(() => {});
  Cam.timer = setTimeout(camLoop, 400);
}
function setCamMode(m) {
  Cam.mode = m;
  for (const b of $('camModes').children) { const on = b.dataset.m === m; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); }
  $('camShot').classList.toggle('qr', m === 'qr');
  document.querySelector('.cam-batch').hidden = m === 'qr' || m === 'id';
  if (m === 'id' || m === 'qr') setLot(false);
  Cam.shots = []; updateShots(); camHint();
}
function setLot(on) { Cam.lot = on; $('camLot').setAttribute('aria-checked', on); $('camSingle').setAttribute('aria-checked', !on); }
function updateShots() {
  const n = Cam.shots.length; $('camCount').textContent = n; $('camDone').disabled = !n;
  const th = $('camThumb'); if (th.dataset.url) URL.revokeObjectURL(th.dataset.url);
  if (n) { th.dataset.url = URL.createObjectURL(Cam.shots[n - 1]); th.style.backgroundImage = `url("${th.dataset.url}")`; }
  else { th.style.backgroundImage = ''; delete th.dataset.url; }
}
async function openCamera(mode = 'scan', append) {
  Cam.append = append ?? !$('doc').hidden; Cam.back = Cam.append ? 'doc' : 'library';
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { (mode === 'qr' ? $('qrIn') : $('nativeCam')).click(); return; }
  Cam.quad = null; Cam.hist = []; Cam.miss = Cam.jump = 0;
  setCamMode(mode); show('camera');
  try { await startStream(); }
  catch (x) {
    closeCamera();
    toast('Accès à la caméra refusé : autorisez-le dans les réglages du navigateur, ou utilisez « Importer ».', 6000);
  }
}
function closeCamera() { stopCamera(); Cam.shots = []; updateShots(); S.retake = null; if (Cam.back === 'doc' && S.doc) show('doc'); else { renderLibrary(); show('library'); } }
// Détection en continu : contour du document, ou lecture du QR code.
const camSmall = Imaging.canvas(1, 1);
async function camLoop() {
  const v = $('camVideo');
  if (!Cam.stream || $('camera').hidden) return;
  if (v.videoWidth) {
    const k = Math.min(1, 480 / Math.max(v.videoWidth, v.videoHeight));
    camSmall.width = Math.round(v.videoWidth * k); camSmall.height = Math.round(v.videoHeight * k);
    camSmall.getContext('2d', { willReadFrequently: true }).drawImage(v, 0, 0, camSmall.width, camSmall.height);
    if (Cam.mode === 'qr') {
      const txt = await findQr(camSmall);
      if (txt !== null) { closeCamera(); showQr(txt); return; }
      $('camSvg').innerHTML = '';
    } else {
      const q = Imaging.detect(camSmall, Cam.mode === 'id' ? { ratio: ID_RATIO } : {}), nq = q && q.map(([x, y]) => [x / camSmall.width, y / camSmall.height]);
      camTrack(nq);
      drawCamQuad();
    }
  }
  Cam.timer = setTimeout(camLoop, 300);
}
// Cadre stable : médiane des dernières détections ; un saut n'est accepté que s'il se confirme.
const ID_RATIO = 85.6 / 53.98;
function camTrack(nq) {
  const far = (a, b) => a.some((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1]) > 0.06);
  if (!nq) { if (++Cam.miss > 3) { Cam.quad = null; Cam.hist = []; } return; }
  Cam.miss = 0;
  if (Cam.quad && far(nq, Cam.quad)) { if (++Cam.jump < 2) return; Cam.hist = []; }
  Cam.jump = 0; Cam.hist = (Cam.hist || []).concat([nq]).slice(-3);
  const med = v => v.slice().sort((a, b) => a - b)[v.length >> 1];
  const m = [0, 1, 2, 3].map(i => [med(Cam.hist.map(h => h[i][0])), med(Cam.hist.map(h => h[i][1]))]);
  // pas de micro-mouvements à l'écran
  if (!Cam.quad || m.some((p, i) => Math.hypot(p[0] - Cam.quad[i][0], p[1] - Cam.quad[i][1]) > 0.004)) Cam.quad = m;
}
function drawCamQuad() {
  const v = $('camVideo'), r = $('camView').getBoundingClientRect();
  if (!Cam.quad || !v.videoWidth) { $('camSvg').innerHTML = ''; return; }
  const s = Math.max(r.width / v.videoWidth, r.height / v.videoHeight), ox = (r.width - v.videoWidth * s) / 2, oy = (r.height - v.videoHeight * s) / 2;
  const pts = Cam.quad.map(([x, y]) => `${ox + x * v.videoWidth * s},${oy + y * v.videoHeight * s}`).join(' ');
  $('camSvg').innerHTML = `<polygon points="${pts}"/>`;
}
async function grabFrame() {
  const v = $('camVideo'), c = Imaging.canvas(v.videoWidth, v.videoHeight);
  c.getContext('2d').drawImage(v, 0, 0);
  return c;
}
$('camShot').onclick = async () => {
  const v = $('camVideo'); if (!v.videoWidth) return;
  const c = await grabFrame();
  if (Cam.mode === 'qr') {
    const txt = await findQr(Imaging.scaled(c, 1400));
    if (txt === null) return camHint('Aucun QR code lu : rapprochez-vous');
    closeCamera(); return showQr(txt);
  }
  $('camView').animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 180 });
  const blob = await Imaging.toBlob(c, 0.92);
  const file = new File([blob], `prise-${Cam.shots.length + 1}.jpg`, { type: 'image/jpeg' }); file.quad = Cam.quad;
  Cam.shots.push(file); updateShots();
  if (Cam.mode === 'id') { if (Cam.shots.length === 1) return camHint('Retournez la carte : photographiez le verso'); return camFinish(); }
  if (Cam.lot) return camHint(`${Cam.shots.length} page${Cam.shots.length > 1 ? 's' : ''} prise${Cam.shots.length > 1 ? 's' : ''}`);
  camFinish();
};
function camFinish(files) {
  const list = files || Cam.shots.slice(), mode = Cam.mode;
  stopCamera(); Cam.shots = []; updateShots();
  if (!list.length) return closeCamera();
  if (!Cam.append) newDoc();
  S.autoOcr = mode === 'text';
  S.idcard = mode === 'id' ? { parts: [], prevMode: S.mode } : null;
  if (S.idcard) S.mode = 'light'; // couleurs d'une carte gardées (le filtre « Amélioré » est fait pour le papier)
  S.queue.push(...list); nextFile();
}
$('camDone').onclick = () => camFinish();
$('camClose').onclick = closeCamera;
$('camImport').onchange = () => { const f = [...$('camImport').files]; $('camImport').value = ''; if (f.length) { if (Cam.mode === 'qr') setCamMode('scan'); camFinish(f); } };
$('camModes').onclick = e => { const b = e.target.closest('button'); if (b) setCamMode(b.dataset.m); };
$('camSingle').onclick = () => setLot(false);
$('camLot').onclick = () => setLot(true);
$('camHD').onclick = async () => {
  const b = $('camHD'); b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true');
  try { await startStream(); } catch { toast('Qualité non disponible'); }
};
$('camTorch').onclick = async () => {
  const b = $('camTorch'), on = b.getAttribute('aria-pressed') !== 'true';
  try { await Cam.track.applyConstraints({ advanced: [{ torch: on }] }); b.setAttribute('aria-pressed', on); } catch { toast('Flash indisponible'); }
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (Cam.stream) stopCamera(); }
  else if (!$('camera').hidden && Vault.unlocked) startStream().catch(() => closeCamera());
});
addEventListener('resize', () => { if (!$('camera').hidden) drawCamQuad(); });
$('openCam').onclick = () => openCamera('scan');
$('addPage').onclick = () => openCamera('scan');

// ---------- sauvegarde / restauration ----------
async function backup() {
  busy(true, 'Préparation de la sauvegarde…'); await tick();
  try {
    const blob = await Vault.backup(), d = new Date();
    const name = `Feuillo-sauvegarde-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.txt`;
    const f = new File([blob], name, { type: 'text/plain' });
    busy(false);
    const r = await Platform.share([f], 'Sauvegarde Feuillo');
    if (r !== 'cancel') toast(`Sauvegarde de ${fmtSize(f.size)} prête. Elle reste chiffrée avec votre code.`, 5000);
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
}
$('restoreIn').onchange = async () => {
  const f = $('restoreIn').files[0]; $('restoreIn').value = ''; if (!f) return;
  const pass = await dialog('Code secret utilisé lors de cette sauvegarde :', { ok: 'Restaurer', input: '', password: true });
  if (!pass) return;
  busy(true, 'Restauration…'); await tick();
  try {
    const n = await Vault.restore(await f.text(), pass, r => { $('busyTxt').textContent = `Restauration : ${Math.round(r * 100)} %`; });
    S.docs = await Vault.listDocs(); busy(false); renderLibrary();
    toast(n ? `${n} document${n > 1 ? 's' : ''} restauré${n > 1 ? 's' : ''}` : 'Rien de nouveau : ces documents étaient déjà là');
  } catch (x) { busy(false); toast(x.message, 5000); }
};

// ---------- texte : positions des mots, PDF consultable, classement auto ----------
function wordsOf(data) {
  const out = [];
  for (const b of data.blocks || []) for (const pa of b.paragraphs || []) for (const l of pa.lines || []) for (const w of l.words || []) {
    if (w.confidence > 30 && w.text.trim()) out.push([w.bbox.x0, w.bbox.y0, w.bbox.x1, w.bbox.y1, w.text.trim()]);
  }
  return out;
}
const WINANSI = /^[ -~ -ÿ€‘’“”–—…Œœ]+$/;
function textLayer(pdf, words, k, ox, oy) {
  pdf.setFont('helvetica', 'normal');
  for (const [x0, y0, x1, y1, t] of words) {
    if (!WINANSI.test(t)) continue; // les polices standard du PDF ne couvrent pas l'arabe
    const h = (y1 - y0) * k, w = (x1 - x0) * k; if (h <= 0 || w <= 0) continue;
    pdf.setFontSize(Math.max(1, h / 0.3528 * 0.9));
    const nat = pdf.getTextWidth(t); if (!nat) continue;
    pdf.text(t, ox + x0 * k, oy + y1 * k - h * 0.18, { renderingMode: 'invisible', horizontalScale: w / nat });
  }
}
const CAT_WORDS = {
  'Factures': ['facture', 'invoice', 'montant ttc', 'total ttc', 'net a payer', 'echeance', 'lydec', 'redal', 'amendis', 'onee', 'iam', 'inwi', 'orange'],
  'Banque': ['banque', 'iban', 'rib', 'releve de compte', 'virement', 'credit', 'attijariwafa', 'bmce', 'cih', 'banque populaire', 'societe generale', 'bnp'],
  'Impôts': ['impot', 'dgi', 'dgfip', 'fiscal', 'taxe', 'avis d’imposition', 'avis d\'imposition', 'declaration de revenus'],
  'Santé': ['ordonnance', 'medecin', 'docteur', 'pharmacie', 'mutuelle', 'cnss', 'cnops', 'amo', 'cpam', 'hopital', 'clinique', 'analyses'],
  'Identité': ['carte nationale', 'royaume du maroc', 'passeport', 'passport', 'permis de conduire', 'titre de sejour', 'nationalite', 'date de naissance'],
  'Travail': ['contrat de travail', 'bulletin de paie', 'fiche de paie', 'salaire', 'employeur', 'attestation de travail'],
  'Maison': ['bail', 'loyer', 'locataire', 'quittance', 'syndic', 'assurance habitation', 'electricite', 'eau potable'],
};
function autoClassify(doc) {
  const txt = norm(doc.pages.map(p => p.ocr || '').join(' ')), msg = [];
  if ((doc.cat || 'Divers') === 'Divers') {
    let best = null, score = 0;
    for (const [c, ws] of Object.entries(CAT_WORDS)) {
      const sc = ws.reduce((s, w) => s + (new RegExp('\\b' + norm(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(txt) ? 1 : 0), 0);
      if (sc > score) { score = sc; best = c; }
    }
    if (best) { doc.cat = best; msg.push(`classé dans « ${best} »`); }
  }
  if (/^Scan \d/.test(doc.title)) {
    const line = (doc.pages[0].ocr || '').split('\n').map(l => l.trim())
      .find(l => l.length >= 4 && l.length <= 60 && (l.match(/\p{L}/gu) || []).length >= 4);
    if (line) {
      doc.title = line === line.toUpperCase() ? line.charAt(0) + line.slice(1).toLowerCase() : line;
      msg.push(`renommé « ${doc.title} »`);
    }
  }
  return msg.length ? 'Texte reconnu, ' + msg.join(' et ') + '. Vous pouvez modifier.' : '';
}

// ---------- signature ----------
const pad = $('signPad'), pctx = pad.getContext('2d');
let inked = false;
function clearPad() { pctx.clearRect(0, 0, pad.width, pad.height); inked = false; }
{
  let last = null;
  const pos = e => { const r = pad.getBoundingClientRect(); return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height]; };
  pad.addEventListener('pointerdown', e => { pad.setPointerCapture(e.pointerId); last = pos(e); e.preventDefault(); });
  pad.addEventListener('pointermove', e => {
    if (!last) return; const p = pos(e);
    pctx.strokeStyle = '#13204d'; pctx.lineWidth = 6; pctx.lineCap = pctx.lineJoin = 'round';
    pctx.beginPath(); pctx.moveTo(...last); pctx.lineTo(...p); pctx.stroke(); last = p; inked = true;
  });
  const up = () => { last = null; };
  pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);
}
async function startSign(p) {
  S.signPage = p; clearPad();
  $('signSaved').hidden = !(await Vault.hasImage('signature'));
  show('sign');
}
$('signClear').onclick = clearPad;
$('signCancel').onclick = () => openDoc(S.doc);
function inkCrop() {
  const d = pctx.getImageData(0, 0, pad.width, pad.height).data;
  let x0 = pad.width, y0 = pad.height, x1 = -1, y1 = -1;
  for (let y = 0; y < pad.height; y++) for (let x = 0; x < pad.width; x++) if (d[(y * pad.width + x) * 4 + 3] > 20) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const m = 8, c = Imaging.canvas(x1 - x0 + 2 * m, y1 - y0 + 2 * m);
  c.getContext('2d').drawImage(pad, x0 - m, y0 - m, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}
$('signOk').onclick = async () => {
  if (!inked) return toast('Dessinez d’abord votre signature');
  const c = inkCrop(), blob = await new Promise(r => c.toBlob(r, 'image/png'));
  await Vault.putImage('signature', blob);
  placeSig(blob);
};
$('signSaved').onclick = async () => placeSig(await Vault.getImage('signature'));
let sigPos = { x: 0.55, y: 0.8 };
async function placeSig(blob) {
  const page = await Imaging.load(await Vault.getImage(S.signPage.id)), cv = $('placeCanvas');
  cv.width = page.width; cv.height = page.height; cv.getContext('2d').drawImage(page, 0, 0);
  S.placePage = page;
  const img = $('placeSig'); if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
  img.src = URL.createObjectURL(blob);
  await img.decode().catch(() => {});
  show('place'); requestAnimationFrame(layoutSig);
}
function layoutSig() {
  const cv = $('placeCanvas'), r = cv.getBoundingClientRect(), sr = $('placeStage').getBoundingClientRect(), img = $('placeSig');
  const w = r.width * $('sigSize').value / 100;
  img.style.width = w + 'px';
  img.style.left = (r.left - sr.left + sigPos.x * r.width - w / 2) + 'px';
  img.style.top = (r.top - sr.top + sigPos.y * r.height - img.offsetHeight / 2) + 'px';
  $('sigSize').nextElementSibling.textContent = $('sigSize').value + ' %';
}
$('sigSize').oninput = layoutSig;
{
  const img = $('placeSig'); let drag = false;
  img.addEventListener('pointerdown', e => { drag = true; img.setPointerCapture(e.pointerId); e.preventDefault(); });
  img.addEventListener('pointermove', e => {
    if (!drag) return; const r = $('placeCanvas').getBoundingClientRect();
    sigPos = { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
    layoutSig();
  });
  img.addEventListener('pointerup', () => { drag = false; });
}
$('placeCancel').onclick = () => openDoc(S.doc);
$('placeOk').onclick = async () => {
  busy(true, 'Signature de la page…'); await tick();
  try {
    const page = S.placePage, x = page.getContext('2d'), img = $('placeSig');
    const w = page.width * $('sigSize').value / 100, h = w * img.naturalHeight / img.naturalWidth;
    x.globalCompositeOperation = 'multiply';
    x.drawImage(img, sigPos.x * page.width - w / 2, sigPos.y * page.height - h / 2, w, h);
    await Vault.putImage(S.signPage.id, await Imaging.toBlob(page, 0.9)); S.doc.signed = true;
    if (S.doc.pages[0] === S.signPage) await refreshThumb(S.doc);
    await saveDoc(S.doc); S.placePage = null; busy(false); openDoc(S.doc); toast('Page signée');
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
};

$('expQ').onchange = () => { try { localStorage.setItem('exportQ', $('expQ').value); } catch {} };

// ---------- éditeur de page ----------
const E = { i: 0, page: null, tool: null, color: '#101418', undo: null, dirty: false, geom: false, filterSrc: null, filter: null, text: null, textPos: { x: 0.5, y: 0.5 } };
const ecv = $('editCanvas'), ectx = ecv.getContext('2d', { willReadFrequently: true });
// zoom de l'éditeur : avec un outil de dessin, un doigt dessine et deux doigts zooment ; sans outil, un doigt déplace l'image agrandie
const EZ = Zoomer($('editStage'), ecv, { canPan: () => !E.tool || E.tool === 'filter', onChange: () => { if (E.tool === 'text') layoutText(); },
  onPinchStart: () => { if (E.cancelStroke) E.cancelStroke(); } });
function editSet(c) { EZ.reset(); ecv.width = c.width; ecv.height = c.height; ectx.drawImage(c, 0, 0); }
function editCopy() { const c = Imaging.canvas(ecv.width, ecv.height); c.getContext('2d').drawImage(ecv, 0, 0); return c; }
async function openEditor(i, tab = 'img') {
  busy(true, 'Ouverture…'); await tick();
  try {
    E.i = i; E.page = S.doc.pages[i]; E.dirty = E.geom = false; E.all = false; $('editAll').checked = false; E.undo = null; E.filterSrc = null; E.filter = null;
    EZ.reset(); editSet(await Imaging.load(await Vault.getImage(E.page.id)));
    $('editTitle').textContent = `Page ${i + 1} sur ${S.doc.pages.length}`;
    busy(false); show('edit'); editTab(tab); editTool(null);
    editNote((S.doc.pages.length > 1 ? 'Glissez pour changer de page. ' : '') + 'Pincez ou touchez deux fois pour zoomer.');
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
}
function editTab(tab) {
  document.querySelectorAll('.edit-tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === tab));
  $('editTools').querySelectorAll('button').forEach(b => { b.hidden = b.dataset.tab !== tab; });
}
document.querySelector('.edit-tabs').onclick = e => { const b = e.target.closest('button'); if (b) editTab(b.dataset.tab); };
function editNote(t) { $('editNote').textContent = t || ''; }
function editTool(t) {
  E.tool = t;
  $('editTools').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  const draw = ['erase', 'brush', 'mark', 'mosaic', 'text'].includes(t);
  $('editOpts').hidden = !draw; $('editColors').hidden = !['brush', 'text'].includes(t);
  $('editFilters').hidden = $('editAllWrap').hidden = t !== 'filter';
  $('editTextOk').hidden = t !== 'text'; $('editText').hidden = t !== 'text'; $('editRect').hidden = true;
  $('editSize').value = { erase: 30, brush: 8, mark: 28, mosaic: 30, text: 24 }[t] || 12;
  editNote({ erase: 'Frottez pour effacer : la couleur du papier recouvre la zone.', brush: 'Dessinez avec le doigt.', mark: 'Passez sur le texte à surligner.',
    mosaic: 'Tracez un rectangle sur la zone à masquer.', text: 'Faites glisser le texte, puis touchez « Poser le texte ».', filter: 'Choisissez un filtre.' }[t]);
}
$('editColors').onclick = e => {
  const b = e.target.closest('button'); if (!b) return; E.color = b.dataset.c;
  $('editColors').querySelectorAll('button').forEach(o => o.setAttribute('aria-checked', o === b));
  if (E.tool === 'text') layoutText();
};
$('editColors').querySelector('button').setAttribute('aria-checked', 'true');
$('editSize').oninput = () => { if (E.tool === 'text') layoutText(); };
function snapshot() { E.undo = ectx.getImageData(0, 0, ecv.width, ecv.height); $('editUndo').disabled = false; }
$('editUndo').onclick = () => {
  if (!E.undo) return;
  if (E.undo.width !== ecv.width || E.undo.height !== ecv.height) { ecv.width = E.undo.width; ecv.height = E.undo.height; }
  ectx.putImageData(E.undo, 0, 0); E.undo = null; $('editUndo').disabled = true;
};
const unit = () => Math.max(ecv.width, ecv.height) / 1000; // taille relative à la page
function epos(e) { const r = ecv.getBoundingClientRect(); return [(e.clientX - r.left) * ecv.width / r.width, (e.clientY - r.top) * ecv.height / r.height]; }
// Couleur du papier autour d'un point : la plus claire du voisinage.
function paperColor([x, y]) {
  const R = Math.round(20 * unit()), x0 = Math.max(0, Math.round(x - R)), y0 = Math.max(0, Math.round(y - R));
  const w = Math.min(ecv.width - x0, 2 * R), h = Math.min(ecv.height - y0, 2 * R); if (w < 1 || h < 1) return '#fff';
  const d = ectx.getImageData(x0, y0, w, h).data; let best = 0, bi = 0;
  for (let i = 0; i < d.length; i += 4) { const l = d[i] + d[i + 1] + d[i + 2]; if (l > best) { best = l; bi = i; } }
  return `rgb(${d[bi]},${d[bi + 1]},${d[bi + 2]})`;
}
{
  let last = null, start = null;
  // deux doigts pendant un tracé : on annule le trait commencé (c'était un zoom)
  E.cancelStroke = () => { if (last) { if (E.undo) ectx.putImageData(E.undo, 0, 0); $('editRect').hidden = true; last = start = null; } };
  ecv.addEventListener('pointerdown', e => {
    if (!['erase', 'brush', 'mark', 'mosaic'].includes(E.tool)) return;
    ecv.setPointerCapture(e.pointerId); e.preventDefault(); snapshot();
    last = start = epos(e); E.dirty = true; E.page.annotated = true;
    if (E.tool === 'erase') E.strokeColor = paperColor(last);
  });
  ecv.addEventListener('pointermove', e => {
    if (!last) return; const p = epos(e), sz = +$('editSize').value * unit();
    if (E.tool === 'mosaic') {
      const r = ecv.getBoundingClientRect(), sr = $('editStage').getBoundingClientRect(), k = r.width / ecv.width, el = $('editRect');
      el.hidden = false;
      Object.assign(el.style, { left: (r.left - sr.left + Math.min(start[0], p[0]) * k) + 'px', top: (r.top - sr.top + Math.min(start[1], p[1]) * k) + 'px',
        width: Math.abs(p[0] - start[0]) * k + 'px', height: Math.abs(p[1] - start[1]) * k + 'px' });
      last = p; return;
    }
    ectx.save(); ectx.lineCap = ectx.lineJoin = 'round';
    if (E.tool === 'mark') { ectx.globalCompositeOperation = 'multiply'; ectx.globalAlpha = 0.35; ectx.strokeStyle = '#ffd400'; ectx.lineCap = 'butt'; ectx.lineWidth = sz; }
    else { ectx.strokeStyle = E.tool === 'erase' ? E.strokeColor : E.color; ectx.lineWidth = E.tool === 'erase' ? sz * 1.5 : sz / 2; }
    ectx.beginPath(); ectx.moveTo(...last); ectx.lineTo(...p); ectx.stroke(); ectx.restore();
    last = p;
  });
  const up = () => {
    if (last && E.tool === 'mosaic') {
      $('editRect').hidden = true;
      const x0 = Math.round(Math.min(start[0], last[0])), y0 = Math.round(Math.min(start[1], last[1]));
      const w = Math.round(Math.abs(last[0] - start[0])), h = Math.round(Math.abs(last[1] - start[1]));
      if (w > 4 && h > 4) pixelate(x0, y0, w, h, Math.max(6, Math.round(+$('editSize').value * unit() / 2)));
    }
    last = start = null;
  };
  ecv.addEventListener('pointerup', up); ecv.addEventListener('pointercancel', up);
}
function pixelate(x0, y0, w, h, b) {
  const id = ectx.getImageData(x0, y0, w, h), d = id.data;
  for (let by = 0; by < h; by += b) for (let bx = 0; bx < w; bx += b) {
    let r = 0, g = 0, bl = 0, n = 0;
    for (let y = by; y < Math.min(h, by + b); y++) for (let x = bx; x < Math.min(w, bx + b); x++) { const i = (y * w + x) * 4; r += d[i]; g += d[i + 1]; bl += d[i + 2]; n++; }
    r /= n; g /= n; bl /= n;
    for (let y = by; y < Math.min(h, by + b); y++) for (let x = bx; x < Math.min(w, bx + b); x++) { const i = (y * w + x) * 4; d[i] = r; d[i + 1] = g; d[i + 2] = bl; }
  }
  ectx.putImageData(id, x0, y0);
}
// Texte libre
function layoutText() {
  const el = $('editText'), r = ecv.getBoundingClientRect(), sr = $('editStage').getBoundingClientRect(), k = r.width / ecv.width;
  el.textContent = E.text || '';
  el.style.color = E.color; el.style.fontSize = (+$('editSize').value * unit() * 2 * k) + 'px';
  el.style.left = (r.left - sr.left + E.textPos.x * r.width - el.offsetWidth / 2) + 'px';
  el.style.top = (r.top - sr.top + E.textPos.y * r.height - el.offsetHeight / 2) + 'px';
}
{
  const el = $('editText'); let drag = false;
  el.addEventListener('pointerdown', e => { drag = true; el.setPointerCapture(e.pointerId); e.preventDefault(); });
  el.addEventListener('pointermove', e => {
    if (!drag) return; const r = ecv.getBoundingClientRect();
    E.textPos = { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
    layoutText();
  });
  el.addEventListener('pointerup', () => { drag = false; });
}
$('editTextOk').onclick = () => {
  if (!E.text) return;
  snapshot(); const fs = +$('editSize').value * unit() * 2;
  ectx.save(); ectx.fillStyle = E.color; ectx.font = `800 ${fs}px Manrope, sans-serif`; ectx.textAlign = 'center'; ectx.textBaseline = 'middle';
  ectx.fillText(E.text, E.textPos.x * ecv.width, E.textPos.y * ecv.height); ectx.restore();
  E.dirty = true; E.page.annotated = true; E.text = null; editTool(null); toast('Texte posé');
};
// Filtres sur une page enregistrée : depuis l'image non filtrée si elle existe et que la page n'a pas d'annotation.
async function filterSource(p) {
  if (p.orig && !p.annotated) { try { return await Imaging.load(await Vault.getImage(p.id + '_o')); } catch { /* repli */ } }
  return Imaging.load(await Vault.getImage(p.id));
}
$('editTools').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return;
  const t = b.dataset.t, p = E.page;
  if (t === 'rot') { snapshot(); editSet(Imaging.rotate(editCopy())); E.dirty = E.geom = true; return; }
  if (t === 'crop') {
    S.recrop = true; S.src = editCopy(); S.quad = Imaging.detect(S.src) || insetQuad(S.src, 0);
    $('cropNote').textContent = 'Ajustez les coins, puis « Suivant ».'; show('crop'); drawCrop(); return;
  }
  if (t === 'filter') {
    editTool('filter');
    if (!E.filterSrc) { busy(true); E.filterSrc = E.geom || (E.dirty && !p.orig) ? editCopy() : await filterSource(p); busy(false); }
    if (p.annotated && p.orig) editNote('Page annotée : le filtre s’applique par-dessus les annotations.');
    filterStrip($('editFilters'), E.filterSrc, E.filter, f => {
      E.filter = f; snapshot(); editSet(Imaging.apply(E.filterSrc, f)); E.dirty = true;
    });
    return;
  }
  if (t === 'retake') {
    if (!(await dialog('Reprendre cette page avec l’appareil photo ? La page actuelle sera remplacée.', { ok: 'Reprendre' }))) return;
    S.retake = p; await openCamera('scan', true); setLot(false); return;
  }
  if (t === 'sign') { if (E.dirty) await editSave(false); return startSign(p); }
  if (t === 'text') {
    const txt = await dialog('Texte à ajouter sur la page', { ok: 'Ajouter', input: '' }); if (!txt) return;
    editTool('text'); E.text = txt; E.textPos = { x: 0.5, y: 0.3 }; requestAnimationFrame(layoutText); return;
  }
  if (t === 'reorder') { if (E.dirty) await editSave(false); S.reorder = true; return openDoc(S.doc); }
  if (t === 'wm') {
    const w = await dialog('Texte du filigrane ajouté aux fichiers partagés (vide pour l’enlever). Vos pages enregistrées ne changent pas.', { ok: 'Valider', input: S.doc.watermark || '' });
    if (w === null) return; S.doc.watermark = w.slice(0, 40); await saveDoc(S.doc); toast(w ? `Filigrane « ${w} » ajouté aux partages` : 'Filigrane retiré'); return;
  }
  if (t === 'split' || t === 'del') {
    if (t === 'split' && S.doc.pages.length < 2) return toast('Le document n’a qu’une page');
    show('doc'); await openDoc(S.doc);
    const bx = $('pages').children[E.i];
    if (t === 'del') return bx && bx.querySelector('.x').click();
    return pageMenuAction(E.i, 'split');
  }
  editTool(E.tool === t ? null : t);
};
async function editSave(back = true) {
  busy(true, 'Enregistrement chiffré…'); await tick();
  try {
    const p = E.page;
    if (E.all && E.filter) {
      for (const q of S.doc.pages) if (q !== p) {
        $('busyTxt').textContent = `Filtre sur la page ${S.doc.pages.indexOf(q) + 1}…`; await tick();
        await Vault.putImage(q.id, await Imaging.toBlob(Imaging.apply(await filterSource(q), E.filter)));
      }
    }
    await Vault.putImage(p.id, await Imaging.toBlob(ecv, 0.85));
    if (E.geom) { p.w = ecv.width; p.h = ecv.height; p.words = null; if (p.orig) { await Vault.deleteImage(p.id + '_o'); p.orig = false; } }
    await refreshThumb(S.doc); await saveDoc(S.doc);
    E.dirty = E.geom = false; busy(false);
    if (back) { toast('Page enregistrée'); openDoc(S.doc); }
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
}
$('editAll').onchange = () => { E.all = $('editAll').checked; };
// Glisser vers la gauche ou la droite : page suivante ou précédente (quand aucun outil n'est choisi).
{
  let x0 = null, y0 = 0;
  const st = $('editStage');
  st.addEventListener('pointerdown', e => { x0 = E.tool || EZ.s > 1 ? null : e.clientX; y0 = e.clientY; });
  st.addEventListener('pointermove', e => { if (x0 !== null && !EZ.busy()) ecv.style.transform = `translateX(${(e.clientX - x0) * 0.6}px)`; });
  const end = async e => {
    if (x0 === null) return;
    if (EZ.busy() || EZ.s > 1) { x0 = null; return; } const dx = e.clientX - x0, dy = e.clientY - y0; x0 = null;
    const j = E.i + (dx < 0 ? 1 : -1);
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5 || j < 0 || j >= S.doc.pages.length) {
      ecv.animate([{ transform: ecv.style.transform || 'none' }, { transform: 'none' }], { duration: 150 }); ecv.style.transform = '';
      if (Math.abs(dx) >= 60 && (j < 0 || j >= S.doc.pages.length)) toast(j < 0 ? 'Première page' : 'Dernière page', 1200);
      return;
    }
    ecv.style.transform = '';
    if (E.dirty || (E.all && E.filter)) await editSave(false); // les retouches de la page sont gardées
    await openEditor(j);
    ecv.animate([{ transform: `translateX(${dx < 0 ? 60 : -60}px)`, opacity: 0.3 }, { transform: 'none', opacity: 1 }], { duration: 180 });
  };
  st.addEventListener('pointerup', end); st.addEventListener('pointercancel', () => { x0 = null; if (EZ.s === 1) ecv.style.transform = ''; });
}
$('editSave').onclick = () => (E.dirty || (E.all && E.filter) ? editSave() : openDoc(S.doc));
$('editCancel').onclick = async () => {
  if (E.dirty && !(await dialog('Abandonner les modifications de cette page ?', { ok: 'Abandonner', danger: true }))) return;
  openDoc(S.doc);
};
$('reorderDone').onclick = () => { S.reorder = false; openDoc(S.doc); };
// ---------- démarrage ----------
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost') && !Platform.native) {
  // Mises à jour : on cherche une nouvelle version à chaque ouverture et au retour dans l'app.
  // Elle s'applique tout de suite sur l'écran du code, sinon au prochain verrouillage (rien n'est perdu).
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return; // première installation
    if (!Vault.unlocked) location.reload();
    else { S.updateReady = true; toast('Nouvelle version prête : elle s’appliquera au verrouillage.', 5000); }
  });
}
if (!window.crypto || !crypto.subtle) {
  $('lockMsg').textContent = 'Ce navigateur ne permet pas le chiffrement (ouvrez l’application en HTTPS).';
  $('lockForm').hidden = true; show('lock');
} else initLock().catch(x => { $('lockErr').textContent = 'Stockage indisponible : ' + x.message; show('lock'); });
}
