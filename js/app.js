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
  stopCamera();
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
  if ($('idNext').open) $('idNext').close();
  if ($('doc').hidden && !(S.idcard && S.idcard.parts.length)) newDoc();
  S.queue.push(...files); nextFile();
});
function newDoc() {
  const now = Date.now();
  S.doc = { id: uid(), title: 'Scan ' + new Date(now).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }),
    cat: S.filter !== 'Tous' ? S.filter : 'Divers', created: now, updated: now, pages: [], thumb: '' };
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
$('cropCancel').onclick = () => {
  S.src = null;
  if (S.idcard && S.idcard.parts.length) { $('idSkip').click(); return; }
  S.idcard = null; nextFile();
};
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
// Clarté+ : réglage en un geste pour un texte noir et net (photos floues ou pâles).
$('tAI').onclick = () => {
  const on = $('tAI').getAttribute('aria-pressed') !== 'true';
  const v = on ? { contr: 10, blacks: 15, sharp: 70 } : {};
  for (const r of sliders) if (r.dataset.o in { contr: 1, blacks: 1, sharp: 1 }) r.value = v[r.dataset.o] || 0;
  $('tAuto').setAttribute('aria-pressed', on); $('tAI').setAttribute('aria-pressed', on);
  if (on && S.mode === 'orig') $('filters').querySelector('[data-f=magic]').click(); else renderAdjust();
};
$('tReset').onclick = () => { for (const r of sliders) r.value = 0; $('tAuto').setAttribute('aria-pressed', 'false'); $('tAI').setAttribute('aria-pressed', 'false'); renderAdjust(); };
$('adjBack').onclick = () => { show('crop'); drawCrop(); };
$('adjOk').onclick = async () => {
  busy(true, 'Enregistrement chiffré…'); await tick();
  try {
    let out = Imaging.apply(S.warped, S.mode, tuneOpts());
    S.src = S.warped = S.preview = null;
    if (S.idcard) {
      S.idcard.parts.push(out);
      if (S.idcard.parts.length < 2) { busy(false); if (S.queue.length) nextFile(); else $('idNext').showModal(); return; }
      out = composeId(S.idcard.parts); S.idcard = null;
    }
    await addPageCanvas(out);
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
};
async function storePage(out) {
  const blob = await Imaging.toBlob(out), id = uid();
  await Vault.putImage(id, blob);
  S.doc.pages.push({ id, w: out.width, h: out.height, ocr: '' });
  if (S.doc.pages.length === 1) S.doc.thumb = Imaging.thumb(out);
}
async function addPageCanvas(out) {
  busy(true, 'Enregistrement chiffré…');
  await storePage(out); await saveDoc(S.doc);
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
      await storePage(Imaging.apply(Imaging.warp(src, quad), S.mode, o));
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
  $('pages').innerHTML = doc.pages.map((p, i) => `<div class="page"><img alt="Page ${i + 1}"><span class="n">${i + 1}</span>
    <button class="x" data-i="${i}" aria-label="Supprimer la page ${i + 1}">×</button></div>`).join('');
  const imgs = $('pages').querySelectorAll('img');
  for (let i = 0; i < doc.pages.length; i++) {
    try { const u = URL.createObjectURL(await Vault.getImage(doc.pages[i].id)); S.urls.push(u); if (imgs[i]) imgs[i].src = u; } catch { /* page illisible */ }
  }
}
$('pages').onclick = async e => {
  const b = e.target.closest('.x');
  if (!b) { const pg = e.target.closest('.page'); if (pg) pageMenu([...$('pages').children].indexOf(pg)); return; }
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
  const items = [{ label: 'Pivoter d’un quart de tour', value: 'rot' }];
  if (i > 0) items.push({ label: '← Déplacer avant', value: 'left' });
  if (i < n - 1) items.push({ label: 'Déplacer après →', value: 'right' });
  items.push({ label: 'Signer cette page', value: 'sign' });
  if (n > 1) items.push({ label: 'Extraire dans un nouveau document', value: 'split' });
  items.push({ label: 'Supprimer la page', value: 'del', danger: true });
  const a = await sheet(`Page ${i + 1}`, items);
  if (!a) return;
  if (a === 'del') return $('pages').children[i].querySelector('.x').click();
  if (a === 'sign') return startSign(p);
  busy(true);
  try {
    if (a === 'rot') {
      const c = Imaging.rotate(await Imaging.load(await Vault.getImage(p.id)));
      await Vault.putImage(p.id, await Imaging.toBlob(c, 0.9));
      p.w = c.width; p.h = c.height; p.words = null;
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
    ...(others.length ? [{ label: 'Fusionner avec un autre document…', value: 'merge' }] : []),
    { label: 'Supprimer le document', value: 'del', danger: true },
  ]);
  if (a === 'del') return deleteDocAsk();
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
  ]);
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
  const out = composeId(S.idcard.parts); S.idcard = null;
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
const Cam = { stream: null, track: null, mode: 'scan', lot: false, shots: [], timer: 0, append: false, quad: null, back: 'library' };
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
async function openCamera(mode = 'scan') {
  Cam.append = !$('doc').hidden; Cam.back = Cam.append ? 'doc' : 'library';
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { (mode === 'qr' ? $('qrIn') : $('nativeCam')).click(); return; }
  setCamMode(mode); show('camera');
  try { await startStream(); }
  catch (x) {
    closeCamera();
    toast('Accès à la caméra refusé : autorisez-le dans les réglages du navigateur, ou utilisez « Importer ».', 6000);
  }
}
function closeCamera() { stopCamera(); Cam.shots = []; updateShots(); if (Cam.back === 'doc' && S.doc) show('doc'); else { renderLibrary(); show('library'); } }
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
      const q = Imaging.detect(camSmall);
      Cam.quad = q ? q.map(([x, y]) => [x / camSmall.width, y / camSmall.height]) : null;
      drawCamQuad();
    }
  }
  Cam.timer = setTimeout(camLoop, 300);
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
  Cam.shots.push(new File([blob], `prise-${Cam.shots.length + 1}.jpg`, { type: 'image/jpeg' })); updateShots();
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
  S.idcard = mode === 'id' ? { parts: [] } : null;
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
    await Vault.putImage(S.signPage.id, await Imaging.toBlob(page, 0.9));
    if (S.doc.pages[0] === S.signPage) await refreshThumb(S.doc);
    await saveDoc(S.doc); S.placePage = null; busy(false); openDoc(S.doc); toast('Page signée');
  } catch (x) { busy(false); toast('Erreur : ' + x.message); }
};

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
