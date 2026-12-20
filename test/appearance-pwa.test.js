const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { browserSource, clientModule, clientFile } = require('./helpers/client');
const MiniPlayer = clientModule('components/MiniPlayer.js').MiniPlayer;

const pub = (...p) => clientFile(path.join(...p));

test('mini player shows only for a playing live channel off the live/watch pages', () => {
    const playing = { currentChannel: { name: 'News' }, video: { paused: false } };
    assert.equal(MiniPlayer.shouldShow('home', playing), true);
    assert.equal(MiniPlayer.shouldShow('movies', playing), true);
    assert.equal(MiniPlayer.shouldShow('live', playing), false);
    assert.equal(MiniPlayer.shouldShow('watch', playing), false);
    assert.equal(MiniPlayer.shouldShow('home', { ...playing, video: { paused: true } }), false);
    assert.equal(MiniPlayer.shouldShow('home', { currentChannel: null, video: { paused: false } }), false);
});

test('theme and accent are applied to <html> with safe fallbacks', () => {
    const root = { dataset: {} };
    const document = { documentElement: root, querySelector: () => null };
    const window = {};
    vm.runInNewContext(browserSource('components/Appearance.js'), { window, document, getComputedStyle: () => ({ getPropertyValue: () => '' }) });
    window.Appearance.applySettings({ theme: 'oled', accentColor: 'rose' });
    assert.deepEqual({ ...root.dataset }, { theme: 'oled', accent: 'rose' });
    window.Appearance.applySettings({ theme: 'neon', accentColor: '<script>' });
    assert.deepEqual({ ...root.dataset }, { theme: 'dark', accent: 'indigo' });
});

test('every theme/accent option has CSS and matches the server schema', () => {
    const css = fs.readFileSync(pub('css/main.css'), 'utf8');
    const { USER_SETTINGS } = require('../server/config/userSettings');
    for (const t of ['oled', 'light']) assert.match(css, new RegExp(`html\\[data-theme="${t}"\\]`));
    for (const a of ['blue', 'emerald', 'rose', 'amber']) assert.match(css, new RegExp(`html\\[data-accent="${a}"\\]`));
    for (const t of ['dark', 'oled', 'light']) assert.ok(USER_SETTINGS.theme.valid(t));
    for (const a of ['indigo', 'blue', 'emerald', 'rose', 'amber']) assert.ok(USER_SETTINGS.accentColor.valid(a));
});

test('PWA: manifest is valid and linked; service worker never intercepts API or media', async () => {
    const manifest = JSON.parse(fs.readFileSync(pub('manifest.webmanifest'), 'utf8'));
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    for (const icon of manifest.icons) assert.ok(fs.existsSync(pub(icon.src)), icon.src);
    const html = fs.readFileSync(pub('index.html'), 'utf8');
    assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);

    const listeners = {};
    vm.runInNewContext(fs.readFileSync(pub('sw.js'), 'utf8'), {
        self: { addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting() {}, clients: { claim() {} } },
        fetch: () => Promise.reject(new Error('offline')), Response: class { constructor(body, init) { this.body = body; this.init = init; } }
    });
    let responded = null;
    listeners.fetch({ request: { mode: 'cors', url: '/api/search' }, respondWith: (p) => { responded = p; } });
    assert.equal(responded, null);
    listeners.fetch({ request: { mode: 'navigate', url: '/' }, respondWith: (p) => { responded = p; } });
    assert.match((await responded).body, /offline/i);
});
