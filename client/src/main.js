/**
 * Browser entry point: starts the app and shows the server version.
 */
import { App } from './core/App.js';
import { translatePage } from './core/i18n.js';
// Arabic font, used only when the page is in Arabic
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';

// Static page text and direction (dir="rtl" for Arabic) before any page renders
translatePage();

// Page code reaches the running app through window.app (pages, cast, mini player)
window.app = new App();

fetch('/api/version')
    .then(res => res.json())
    .then(data => {
        const badge = document.getElementById('version-badge');
        if (badge && data.version) badge.textContent = `v${data.version}`;
    })
    .catch(() => {});
