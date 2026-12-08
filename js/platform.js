// Partage et enregistrement de fichiers.
// Seul fichier à adapter pour un APK Capacitor : la branche « native » utilise
// les modules @capacitor/filesystem et @capacitor/share s'ils sont installés.
'use strict';
const Platform = (() => {
  const cap = window.Capacitor;
  const native = !!(cap && cap.isNativePlatform && cap.isNativePlatform());

  async function toBase64(blob) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  }
  async function nativeWrite(file, directory) {
    const { Filesystem } = cap.Plugins;
    const r = await Filesystem.writeFile({ path: file.name, data: await toBase64(file), directory, recursive: true });
    return r.uri;
  }

  return {
    native,
    // Partage via la feuille de partage du système (mail, WhatsApp, Drive…).
    async share(files, title) {
      if (native) {
        const uris = [];
        for (const f of files) uris.push(await nativeWrite(f, 'CACHE'));
        await cap.Plugins.Share.share({ title, files: uris });
        return 'shared';
      }
      if (navigator.canShare && navigator.canShare({ files })) {
        try { await navigator.share({ files, title }); return 'shared'; }
        catch (e) { if (e.name === 'AbortError') return 'cancel'; }
      }
      for (const f of files) await this.save(f);
      return 'saved';
    },
    // Enregistre une copie hors du coffre (dossier Téléchargements / Documents).
    async save(file) {
      if (native) { await nativeWrite(file, 'DOCUMENTS'); return; }
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    },
  };
})();
