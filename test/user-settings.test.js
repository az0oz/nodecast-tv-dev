const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('playback preferences are per user; server settings stay global', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-usersettings-test-'));
    process.env.NODECAST_DATA_DIR = dir;
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({
        sources: [], hiddenItems: [], favorites: [], users: [], settings: { lastVolume: 40, hwEncoder: 'software' }
    }));

    const express = require('express');
    const { getDb } = require('../server/db/sqlite');
    t.after(() => {
        getDb().close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = { id: Number(req.headers['x-user']), role: req.headers['x-role'] };
        next();
    });
    app.use('/api/settings', require('../server/routes/settings'));
    const server = app.listen(0);
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}/api/settings`;
    const call = (method, url, user, body) => fetch(base + url, {
        method,
        headers: { 'content-type': 'application/json', 'x-user': String(user), 'x-role': user === 1 ? 'admin' : 'viewer' },
        body: body && JSON.stringify(body)
    });

    // Legacy global value acts as default; new keys get schema defaults
    let s = await (await call('GET', '/', 2)).json();
    assert.equal(s.lastVolume, 40);
    assert.equal(s.theme, 'dark');
    assert.equal(s.hwEncoder, 'software');

    // Viewer saves own prefs
    let res = await call('PUT', '/user', 2, { lastVolume: 15, theme: 'oled' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).theme, 'oled');

    // Admin is unaffected
    s = await (await call('GET', '/', 1)).json();
    assert.equal(s.lastVolume, 40);
    assert.equal(s.theme, 'dark');

    // Validation
    assert.equal((await call('PUT', '/user', 2, { theme: 'neon' })).status, 400);
    assert.equal((await call('PUT', '/user', 2, { hwEncoder: 'nvenc' })).status, 400);
    assert.equal((await call('PUT', '/user', 2, { lastVolume: 101 })).status, 400);

    // Admin PUT splits: server keys global, pref keys to admin only
    res = await call('PUT', '/', 1, { hwEncoder: 'nvenc', playbackRate: 1.5 });
    assert.equal(res.status, 200);
    s = await (await call('GET', '/', 2)).json();
    assert.equal(s.hwEncoder, 'nvenc');
    assert.equal(s.playbackRate, 1);
    assert.equal(s.lastVolume, 15);

    // Reset own prefs
    s = await (await call('DELETE', '/user', 2)).json();
    assert.equal(s.theme, 'dark');
    assert.equal(s.lastVolume, 40);
});

test('admin gate lets any user reach /settings/user only', () => {
    const src = fs.readFileSync(path.join(__dirname, '../server/index.js'), 'utf8');
    const adminRe = /^\/(sources|channels|settings|proxy\/cache)(\/|$)/;
    const userRe = /^\/settings\/user\/?$/;
    assert.ok(src.includes('!/^\\/settings\\/user\\/?$/.test(req.path)'));
    const gated = p => adminRe.test(p) && !userRe.test(p);
    assert.equal(gated('/settings'), true);
    assert.equal(gated('/settings/user'), false);
    assert.equal(gated('/settings/userx'), true);
});
