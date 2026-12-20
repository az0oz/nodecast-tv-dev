/**
 * Browser entry point: starts the app and shows the server version.
 */
import { App } from './core/App.js';

// Page code reaches the running app through window.app (pages, cast, mini player)
window.app = new App();

fetch('/api/version')
    .then(res => res.json())
    .then(data => {
        const badge = document.getElementById('version-badge');
        if (badge && data.version) badge.textContent = `v${data.version}`;
    })
    .catch(() => {});
