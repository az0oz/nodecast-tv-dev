/**
 * Serves the web client.
 * - Production (default): the built files in dist/ (run `npm run build` first).
 * - Development (`npm run dev`, i.e. --dev): Vite compiles client/ on the fly with live reload.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const isDev = process.argv.includes('--dev') || process.env.NODECAST_DEV === 'true';

/** Static files and modules: mount where express.static used to be. */
function staticMiddleware() {
    if (!isDev) {
        return express.static(DIST, {
            index: false,
            setHeaders(res, file) {
                // Built bundles have content hashes in their names, so they never change: cache for a year.
                // Everything else (icons, manifest, service worker) is checked on each visit.
                res.setHeader('Cache-Control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
            }
        });
    }
    let vite = null;
    const ready = import('vite').then(({ createServer }) => createServer({
        configFile: path.join(ROOT, 'vite.config.mjs'),
        server: { middlewareMode: true },
        appType: 'custom'
    })).then(server => { vite = server; return server; });
    const middleware = (req, res, next) => (vite ? vite.middlewares(req, res, next) : ready.then(() => vite.middlewares(req, res, next), next));
    middleware.vite = () => ready;
    return middleware;
}

/** Send one of the HTML pages (index.html or login.html). */
async function sendPage(staticMw, page, req, res, next) {
    try {
        if (!isDev) {
            const file = path.join(DIST, page);
            if (!fs.existsSync(file)) return res.status(503).send('Web client not built. Run "npm run build".');
            // Always revalidate pages so a new build's bundle names are picked up
            return res.sendFile(file, { headers: { 'Cache-Control': 'no-cache' } });
        }
        const vite = await staticMw.vite();
        const html = await vite.transformIndexHtml(req.originalUrl, fs.readFileSync(path.join(ROOT, 'client', page), 'utf8'));
        res.type('html').send(html);
    } catch (err) {
        next(err);
    }
}

module.exports = { staticMiddleware, sendPage, isDev };
