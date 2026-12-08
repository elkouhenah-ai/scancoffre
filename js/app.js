'use strict';
{
const $ = id => document.getElementById(id);
const DEFAULT_CATS = ['Identité', 'Factures', 'Banque', 'Impôts', 'Santé', 'Travail', 'Maison', 'Divers'];
const AUTOLOCK_MS = 5 * 60 * 1000;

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

function dialog(text, { ok = 'Confirmer', danger = false, input = null } = {}) {
  const d = $('dlg'), inp = $('dlgIn'), btn = d.querySelector('button[value=yes]');
  $('dlgTxt').textContent = text; btn.textContent = ok; btn.className = 'btn ' + (danger ? 'danger' : 'primary');
  inp.hidden = input === null; inp.value = input || '';
  return new Promise(res => {
    d.onclose = () => res(d.returnValue === 'yes' ? (input === null ? true : inp.value.trim()) : (input === null ? false : null));
    d.returnValue = ''; d.showModal(); if (input !== null) inp.focus();
  });
}

// ---------- verrouillage ----------
let creating = false;
async function initLock() {
  creating = !(await Vault.exists());
  $('pass2').hidden = !creating; $('pass2').required = creating;
  $('lockHint').hidden = !creating;
  $('lockBtn').textContent = creating ? 'Créer mon coffre' : 'Déverrouiller';
  $('lockMsg').textContent = creating ? 'Créez votre code secret pour protéger vos documents.' : 'Vos documents sont chiffrés sur cet appareil.';
  $('pass1').autocomplete = creating ? 'new-password' : 'current-password';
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
    $('pass1').value = $('pass2').value = ''; $('pass1').type = $('pass2').type = 'password'; $('showPass').textContent = 'Afficher le code';
    S.docs = await Vault.listDocs();
    busy(false); renderLibrary(); show('library'); armAutolock();
  } catch (x) { busy(false); err.textContent = 'Erreur : ' + x.message; }
});
function lockNow() {
  Vault.lock(); S.docs = []; S.doc = null; S.queue = []; S.src = S.warped = null;
  freeUrls(); $('ocrText').textContent = ''; $('q').value = '';
  initLock();
}
$('lockNow').onclick = lockNow;
let idleT, hiddenAt = 0;
function armAutolock() { clearTimeout(idleT); if (Vault.unlocked) idleT = setTimeout(lockNow, AUTOLOCK_MS); }
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, armAutolock, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (Vault.unlocked && hiddenAt && Date.now() - hiddenAt > AUTOLOCK_MS) lockNow();
});

// ---------- bibliothèque ----------
function allCats() {
  const used = S.docs.map(d => d.cat).filter(Boolean);
  return [...new Set([...DEFAULT_CATS, ...used])];
}
function renderLibrary() {
  const used = [...new Set(S.docs.map(d => d.cat || 'Divers'))].sort((a, b) => a.localeCompare(b, 'fr'));
  if (S.filter !== 'Tous' && !used.includes(S.filter)) S.filter = 'Tous';
  $('cats').innerHTML = ['Tous', ...used].map(c => {
    const n = c === 'Tous' ? S.docs.length : S.docs.filter(d => (d.cat || 'Divers') === c).length;
    return `<button role="tab" data-c="${esc(c)}" class="${c === S.filter ? 'on' : ''}" aria-selected="${c === S.filter}">${esc(c)} (${n})</button>`;
  }).join('');
  const q = norm($('q').value.trim());
  const rows = S.docs.filter(d => S.filter === 'Tous' || (d.cat || 'Divers') === S.filter).map(d => {
    if (!q) return { d, hit: '' };
    const txt = d.pages.map(p => p.ocr || '').join(' ');
    if (norm(d.title + ' ' + (d.cat || '')).includes(q)) return { d, hit: '' };
    const i = norm(txt).indexOf(q);
    return i < 0 ? null : { d, hit: '…' + txt.slice(Math.max(0, i - 25), i + q.length + 40).replace(/\s+/g, ' ') + '…' };
  }).filter(Boolean);
  $('docList').innerHTML = rows.map(({ d, hit }) => `<li data-id="${esc(d.id)}">
    <img alt="" src="${d.thumb && d.thumb.startsWith('data:image/jpeg') ? d.thumb : ''}">
    <div><b>${esc(d.title)}</b><small><span class="tag">${esc(d.cat || 'Divers')}</span>${fmtDate(d.updated)} · ${d.pages.length} page${d.pages.length > 1 ? 's' : ''}</small>
    ${hit ? `<span class="hit">${esc(hit)}</span>` : ''}</div></li>`).join('');
  $('empty').hidden = rows.length > 0;
  $('empty').textContent = S.docs.length ? 'Aucun document ne correspond.' : 'Aucun document. Touchez « Scanner » pour commencer.';
}
$('cats').onclick = e => { const b = e.target.closest('button'); if (b) { S.filter = b.dataset.c; renderLibrary(); } };
$('q').oninput = renderLibrary;
$('docList').onclick = e => { const li = e.target.closest('li'); if (li) openDoc(S.docs.find(d => d.id === li.dataset.id)); };

// ---------- import / capture ----------
for (const inp of document.querySelectorAll('[data-import]')) inp.addEventListener('change', async () => {
  const files = [...inp.files]; inp.value = '';
  if (!files.length) return;
  if ($('doc').hidden) {
    const now = Date.now();
    S.doc = { id: uid(), title: 'Scan ' + new Date(now).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }),
      cat: S.filter !== 'Tous' ? S.filter : 'Divers', created: now, updated: now, pages: [], thumb: '' };
  }
  S.queue.push(...files); nextFile();
});
async function nextFile() {
  const f = S.queue.shift();
  if (!f) { return S.doc && S.doc.pages.length ? openDoc(S.doc) : (renderLibrary(), show('library')); }
  busy(true, 'Détection des bords…'); await tick();
  try {
    S.src = await Imaging.load(f);
    S.quad = Imaging.detect(S.src);
    $('cropNote').textContent = S.quad ? 'Ajustez les coins si besoin.' : 'Bords non trouvés : placez les 4 coins à la main.';
    if (!S.quad) S.quad = insetQuad(S.src, 0.05);
    busy(false); show('crop'); drawCrop();
  } catch (x) { busy(false); toast(x.message); nextFile(); }
}
const insetQuad = (c, k) => { const dx = c.width * k, dy = c.height * k; return [[dx, dy], [c.width - dx, dy], [c.width - dx, c.height - dy], [dx, c.height - dy]]; };

// ---------- recadrage ----------
function cropGeom() {
  const cv = $('cropCanvas'), r = cv.getBoundingClientRect(), sr = $('cropStage').getBoundingClientRect();
  return { ox: r.left - sr.left, oy: r.top - sr.top, k: r.width / cv.width };
}
function drawCrop() {
  const cv = $('cropCanvas'); cv.width = S.src.width; cv.height = S.src.height;
  cv.getContext('2d').drawImage(S.src, 0, 0);
  requestAnimationFrame(drawHandles);
}
function drawHandles() {
  const { ox, oy, k } = cropGeom(), P = S.quad.map(([x, y]) => [ox + x * k, oy + y * k]);
  $('cropSvg').innerHTML = `<polygon points="${P.map(p => p.join(',')).join(' ')}"/>` +
    P.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="14" data-i="${i}"/>`).join('');
}
addEventListener('resize', () => { if (!$('crop').hidden) drawHandles(); });
{
  let drag = -1;
  const svg = $('cropSvg');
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
$('cropCancel').onclick = () => { S.src = null; nextFile(); };
$('cropOk').onclick = async () => {
  busy(true, 'Redressement…'); await tick();
  S.warped = Imaging.warp(S.src, S.quad);
  S.preview = Imaging.scaled(S.warped, 1000);
  busy(false); $('adjust').dataset.mode = S.mode; show('adjust'); renderAdjust();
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
$('filters').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  S.mode = b.dataset.f; $('adjust').dataset.mode = S.mode;
  for (const x of $('filters').children) x.classList.toggle('on', x === b);
  renderAdjust();
};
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
    const out = Imaging.apply(S.warped, S.mode, tuneOpts());
    const blob = await Imaging.toBlob(out), id = uid();
    await Vault.putImage(id, blob);
    S.doc.pages.push({ id, w: out.width, h: out.height, ocr: '' });
    if (S.doc.pages.length === 1) S.doc.thumb = Imaging.thumb(out);
    await saveDoc(S.doc);
    S.src = S.warped = S.preview = null;
    busy(false); toast(`Page ${S.doc.pages.length} ajoutée`); nextFile();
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
  $('pages').innerHTML = doc.pages.map((p, i) => `<div class="page"><img alt="Page ${i + 1}"><span class="n">${i + 1}</span>
    <button class="x" data-i="${i}" aria-label="Supprimer la page ${i + 1}">×</button></div>`).join('');
  const imgs = $('pages').querySelectorAll('img');
  for (let i = 0; i < doc.pages.length; i++) {
    try { const u = URL.createObjectURL(await Vault.getImage(doc.pages[i].id)); S.urls.push(u); if (imgs[i]) imgs[i].src = u; } catch { /* page illisible */ }
  }
}
$('pages').onclick = async e => {
  const b = e.target.closest('.x'); if (!b) return;
  const i = +b.dataset.i;
  if (!(await dialog(`Supprimer la page ${i + 1} ?`, { ok: 'Supprimer', danger: true }))) return;
  const [p] = S.doc.pages.splice(i, 1); await Vault.deleteImage(p.id);
  if (!S.doc.pages.length) { await Vault.deleteDoc(S.doc); S.docs = S.docs.filter(d => d !== S.doc); goLibrary(); return; }
  if (i === 0) S.doc.thumb = Imaging.thumb(await blobToCanvas(await Vault.getImage(S.doc.pages[0].id)));
  await saveDoc(S.doc); openDoc(S.doc);
};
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
function goLibrary() { freeUrls(); S.doc = null; renderLibrary(); show('library'); }
$('docBack').onclick = goLibrary;
$('docDel').onclick = async () => {
  if (!(await dialog(`Supprimer définitivement « ${S.doc.title} » ?`, { ok: 'Supprimer', danger: true }))) return;
  await Vault.deleteDoc(S.doc); S.docs = S.docs.filter(d => d !== S.doc); goLibrary(); toast('Document supprimé');
};
function blobToCanvas(blob) { return Imaging.load(blob); }

// ---------- reconnaissance de texte ----------
const abs = p => new URL(p, location.href).href;
async function ocrWorker(log) {
  if (!S.ocrWorker) S.ocrWorker = Tesseract.createWorker(['fra', 'eng'], 1, {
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
    const w = await ocrWorker(m => ocrLog && ocrLog(m));
    for (let i = 0; i < todo.length; i++) {
      const n = doc.pages.indexOf(todo[i]) + 1;
      ocrLog = m => { if (m.status === 'recognizing text') $('busyTxt').textContent = `Lecture page ${n} : ${Math.round(m.progress * 100)} %`; };
      $('busyTxt').textContent = `Lecture page ${n}…`;
      const r = await w.recognize(await Vault.getImage(todo[i].id));
      todo[i].ocr = (r.data.text || '').trim() || '(aucun texte trouvé)';
    }
    await saveDoc(doc); busy(false);
    if (S.doc === doc) { await openDoc(doc); $('ocrBox').open = true; }
    toast('Texte reconnu et enregistré');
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
  const blob = await Vault.getImage(p.id), Q = QUALITY[$('expQ').value] || QUALITY.compact;
  if (!Q.max) return blob;
  const c = Imaging.scaled(await Imaging.load(blob), Q.max), out = await Imaging.toBlob(c, Q.q);
  return out.size < blob.size ? out : blob;
}
async function buildPdf(doc) {
  const { jsPDF } = window.jspdf; let pdf = null;
  for (const p of doc.pages) {
    const land = p.w > p.h, W = land ? 297 : 210, H = land ? 210 : 297;
    if (!pdf) pdf = new jsPDF({ orientation: land ? 'l' : 'p', unit: 'mm', format: 'a4', compress: true });
    else pdf.addPage('a4', land ? 'l' : 'p');
    const k = Math.min(W / p.w, H / p.h), w = p.w * k, h = p.h * k;
    pdf.addImage(await blobToDataURL(await exportImage(p)), 'JPEG', (W - w) / 2, (H - h) / 2, w, h, undefined, 'NONE');
  }
  pdf.setProperties({ title: doc.title, creator: 'ScanCoffre' });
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
$('expQ').onchange = () => { try { localStorage.setItem('exportQ', $('expQ').value); } catch {} };

// ---------- démarrage ----------
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost') && !Platform.native) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
if (!window.crypto || !crypto.subtle) {
  $('lockMsg').textContent = 'Ce navigateur ne permet pas le chiffrement (ouvrez l’application en HTTPS).';
  $('lockForm').hidden = true; show('lock');
} else initLock().catch(x => { $('lockErr').textContent = 'Stockage indisponible : ' + x.message; show('lock'); });
}
