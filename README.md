# Feuillo

Application web installable (PWA) pour scanner ses documents sur téléphone.

## Fonctions
- **Scanner** avec l'appareil photo, ou **importer** des photos (plusieurs pages par document).
- **Importer des fichiers d'autres applis** (PDF exportés de CamScanner, Adobe Scan…, ou images), y compris par « Partager vers Feuillo » une fois l'app installée. Le texte des PDF est repris pour la recherche.
- **Dossiers**, tri (date, nom), vue grille ou liste, sélection multiple (partager, déplacer, fusionner, supprimer), dossier automatique « Documents signés ».
- **Recadrage** : détection automatique des bords de la feuille, coins réglables au doigt, rotation, redressement de la perspective.
- **Amélioration** : filtres Original, Amélioré (supprime ombres et teinte du papier), Gris, Noir & blanc ; réglages de luminosité et de contraste.
- **Lecture du texte (OCR)** en français et en anglais, sur l'appareil (aucun envoi sur Internet). Le texte peut être copié.
- **Classement** par catégorie (Identité, Factures, Banque, Impôts, Santé, Travail, Maison, Divers, ou catégorie personnelle) et **renommage**.
- **Recherche** dans les titres, les catégories et le texte reconnu (accents ignorés).
- **Partage** en PDF ou en photo (JPEG) via le menu du téléphone : e-mail, WhatsApp, Drive… ; enregistrement du PDF.
- **Coffre chiffré** : code secret obligatoire ; images, titres et textes chiffrés en AES-256-GCM (clé dérivée par PBKDF2-SHA256, 600 000 itérations). Verrouillage automatique après 5 minutes d'inactivité.

## Limites à connaître
- **Code oublié = documents perdus.** Il n'y a pas de réinitialisation possible, c'est le prix du chiffrement.
- Les documents restent **dans ce navigateur, sur cet appareil**. Effacer les données du site ou désinstaller l'app les supprime. Pas encore de sauvegarde ni de synchronisation.
- La détection des bords marche le mieux avec une feuille claire sur un fond plus sombre. Sinon, placer les coins à la main.
- Le PDF contient des images : le texte reconnu n'y est pas encore sélectionnable.

## Essayer
L'application doit être servie en **HTTPS** (exigence du navigateur pour le chiffrement et l'installation).
- En local sur ordinateur : `python3 -m http.server 8080` dans ce dossier, puis ouvrir http://localhost:8080.
- Sur téléphone : héberger le dossier (GitHub Pages, Netlify…), ouvrir l'adresse dans Chrome (Android) ou Safari (iPhone), puis « Ajouter à l'écran d'accueil ».

## Obtenir un APK Android
1. **TWA (le plus simple)** : une fois l'app hébergée, saisir son adresse sur https://www.pwabuilder.com et télécharger le paquet Android. Rien à modifier dans le code.
2. **Capacitor (hors ligne, sans hébergement)** : `npm i @capacitor/core @capacitor/cli @capacitor/android @capacitor/filesystem @capacitor/share`, `npx cap init`, `webDir` = ce dossier, puis `npx cap add android` et `npx cap open android`. Le seul fichier qui en dépend est `js/platform.js` (partage et enregistrement) ; cette branche n'a pas encore été testée sur un vrai téléphone.

## Structure
- `index.html`, `style.css` : interface.
- `js/vault.js` : coffre chiffré (IndexedDB + Web Crypto).
- `js/imaging.js` : détection des bords, redressement, filtres.
- `js/platform.js` : partage et enregistrement de fichiers.
- `js/app.js` : écrans et logique.
- `sw.js`, `manifest.webmanifest` : fonctionnement hors ligne et installation.
- `vendor/` : jsPDF 4, Tesseract.js 7 (OCR, langues fra, eng, ara), jsQR, pdf.js 6 (lecture des PDF importés), police Manrope, hébergés localement.
