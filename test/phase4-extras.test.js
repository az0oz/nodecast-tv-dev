const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { clientModule } = require('./helpers/client');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-p4-test-'));
process.env.NODECAST_DATA_DIR = dir;
fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({
    sources: [
        { id: 1, name: 'Good', type: 'xtream', enabled: true, url: 'http://good.test', username: 'u', password: 'p' },
        { id: 2, name: 'Down', type: 'xtream', enabled: true, url: 'http://down.test', username: 'u', password: 'p' },
        { id: 3, name: 'List', type: 'm3u', enabled: true, url: 'http://list.test/a.m3u' }
    ],
    hiddenItems: [], favorites: [], users: [], settings: {}
}));
const { getDb } = require('../server/db/sqlite');
const health = require('../server/services/sourceHealth');
const parental = require('../server/services/parental');
const Reminders = clientModule('components/Reminders.js').Reminders;
const Parental = clientModule('components/Parental.js').Parental;
const SourceManager = clientModule('components/SourceManager.js').SourceManager;
test.after(() => { getDb().close(); fs.rmSync(dir, { recursive: true, force: true }); });

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 20, 12);

test('summarizeXtream flags expiry, inactive accounts and full connection slots', () => {
    const exp = (days) => String(Math.floor((NOW + days * DAY) / 1000));
    assert.equal(health.summarizeXtream({ status: 'Active', exp_date: exp(90), max_connections: '2', active_cons: '0' }, NOW).status, 'ok');
    const soon = health.summarizeXtream({ status: 'Active', exp_date: exp(3.5), max_connections: '1', active_cons: '0' }, NOW);
    assert.equal(soon.status, 'warn');
    assert.deepEqual(soon.notes, ['Expires in 3 days']);
    assert.equal(health.summarizeXtream({ status: 'Active', exp_date: exp(-1) }, NOW).notes[0], 'Subscription expired');
    assert.equal(health.summarizeXtream({ status: 'Banned' }, NOW).status, 'error');
    const full = health.summarizeXtream({ status: 'Active', exp_date: null, max_connections: '1', active_cons: '1' }, NOW);
    assert.equal(full.status, 'warn');
    assert.deepEqual(full.notes, ['All 1 connection in use']);
    assert.equal(full.expiresAt, null);
});

test('checkAll reports reachable, unreachable and last-sync failures', async () => {
    const db = getDb();
    db.prepare('INSERT INTO playlist_items (id, source_id, item_id, type, name) VALUES (?, ?, ?, ?, ?)').run('1:live:9', 1, '9', 'live', 'Ch');
    db.prepare('INSERT INTO sync_status (source_id, type, last_sync, status, error) VALUES (?, ?, ?, ?, ?)').run(3, 'live', NOW - 60000, 'error', 'boom');
    const fetchImpl = async (url) => {
        if (url.startsWith('http://down.test')) throw new Error('ECONNREFUSED');
        if (url.startsWith('http://good.test')) {
            return { ok: true, status: 200, json: async () => ({ user_info: { status: 'Active', exp_date: String(Math.floor((NOW + 60 * DAY) / 1000)), max_connections: '1', active_cons: '0' } }) };
        }
        return { ok: true, status: 200, body: { cancel: async () => {} } };
    };
    const { sources } = require('../server/db');
    const [good, down, list] = await health.checkAll(await sources.getAll(), { fetchImpl, now: NOW });
    assert.equal(good.status, 'ok');
    assert.equal(good.counts.live, 1);
    assert.equal(good.maxConnections, 1);
    assert.equal(down.status, 'error');
    assert.match(down.notes[0], /Unreachable: ECONNREFUSED/);
    assert.equal(list.status, 'warn');
    assert.deepEqual(list.notes, ['Last sync failed']);
    assert.equal(list.lastSync.error, 'boom');
});

test('health line reads plainly', () => {
    const text = SourceManager.healthText({
        status: 'ok', notes: [], latencyMs: 120, maxConnections: 1, activeConnections: 0, expiresAt: NOW + 60 * DAY, daysLeft: 60,
        counts: { live: 10, movie: 5, series: 2 }, lastSync: { at: NOW - 3 * 3600000 }
    }, NOW);
    assert.match(text, /^Online · 120 ms · 0\/1 connections · expires .+ · 10 channels · 5 movies · 2 series · synced 3 h ago$/);
    assert.equal(SourceManager.healthText({ status: 'error', notes: ['Unreachable: Timed out'], latencyMs: null }, NOW), 'Unreachable: Timed out');
    const { escapeHtml } = clientModule('utils/html.js');
    assert.equal(escapeHtml('<b>"x"</b>'), '&lt;b&gt;&quot;x&quot;&lt;/b&gt;');
});

test('PIN hashing, validation and keyword matching', () => {
    const stored = parental.hashPin('1234');
    assert.ok(!stored.includes('1234'));
    assert.ok(parental.verifyPin('1234', stored));
    assert.ok(!parental.verifyPin('4321', stored));
    assert.ok(!parental.verifyPin('1234', 'garbage'));
    assert.ok(parental.validPin('0000') && parental.validPin('12345678'));
    assert.ok(!parental.validPin('123') && !parental.validPin('12a4') && !parental.validPin(1234));
    assert.ok(parental.isLocked(['Movies', 'XXX Night'], 'adult, xxx'));
    assert.ok(!parental.isLocked(['Kids', null], 'adult, xxx'));
    assert.ok(!parental.isLocked(['anything'], ''));
    const limit = parental.createLimiter(2, 1000);
    assert.ok(limit('a', 0) && limit('a', 1) && !limit('a', 2) && limit('a', 1500));
    // Client matches the same way
    assert.ok(Parental.isLockedByKeywords(['ADULT Movies'], 'adult'));
    assert.ok(!Parental.isLockedByKeywords(['News'], 'adult, 18+'));
});

test('parental routes: admin sets PIN, hash never leaks, unlock is checked and rate limited', async t => {
    const express = require('express');
    const { settings } = require('../server/db');
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.user = { id: Number(req.headers['x-id'] || 1), role: req.headers['x-role'] || 'viewer' }; next(); });
    app.use('/api/parental', require('../server/routes/parental'));
    app.use('/api/settings', require('../server/routes/settings'));
    const server = app.listen(0);
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const call = (method, p, body, headers = {}) => fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    const admin = { 'x-role': 'admin' };

    assert.equal((await call('PUT', '/parental', { pin: '1234' })).status, 403);
    assert.equal((await call('PUT', '/parental', { pin: '12' }, admin)).status, 400);
    const on = await (await call('PUT', '/parental', { pin: '2468', keywords: 'Adult,  KIDS-NO ' }, admin)).json();
    assert.deepEqual(on, { enabled: true, keywords: 'adult, kids-no' });

    const s = await (await call('GET', '/settings', null, admin)).json();
    assert.equal(s.parentalPinHash, undefined);
    await call('PUT', '/settings', { parentalPinHash: 'x:y' }, admin);
    assert.notEqual((await settings.get()).parentalPinHash, 'x:y');

    assert.equal((await call('POST', '/parental/unlock', { pin: '0000' }, { 'x-id': '5' })).status, 403); // never 401 (would log out)
    assert.equal((await call('POST', '/parental/unlock', { pin: '2468' }, { 'x-id': '5' })).status, 200);
    for (let i = 0; i < 3; i++) await call('POST', '/parental/unlock', { pin: '0000' }, { 'x-id': '5' });
    assert.equal((await call('POST', '/parental/unlock', { pin: '2468' }, { 'x-id': '5' })).status, 429);

    const db = getDb();
    db.prepare('INSERT INTO categories (id, source_id, category_id, type, name) VALUES (?, ?, ?, ?, ?)').run('1:77', 1, '77', 'movie', 'Adult Films');
    db.prepare('INSERT INTO playlist_items (id, source_id, item_id, type, name, category_id) VALUES (?, ?, ?, ?, ?, ?)').run('1:movie:5', 1, '5', 'movie', 'Harmless Title', '77');
    assert.deepEqual(await (await call('GET', '/parental/check?sourceId=1&itemId=5')).json(), { locked: true });
    assert.deepEqual(await (await call('GET', '/parental/check?sourceId=1&itemId=404&name=Cartoons')).json(), { locked: false });

    await call('PUT', '/parental', { disable: true }, admin);
    assert.deepEqual(await (await call('GET', '/parental/check?sourceId=1&itemId=5')).json(), { locked: false });
});

test('reminders fire a minute early and expire ten minutes after start', () => {
    const at = (min) => NOW + min * 60000;
    const list = [
        { channelId: 'a', start: at(5) },
        { channelId: 'b', start: at(0.5) },
        { channelId: 'c', start: at(-3) },
        { channelId: 'd', start: at(-11) }
    ];
    const { due, keep } = Reminders.split(list, NOW);
    assert.deepEqual(due.map(r => r.channelId), ['b', 'c']);
    assert.deepEqual(keep.map(r => r.channelId), ['a']);
    assert.equal(Reminders.reminderKey({ channelId: 'x', start: 1 }), 'x|1');
});

test('connection limits per Xtream source are read once and cached', async () => {
    health.clearLimits();
    let calls = 0;
    const fetchImpl = async () => {
        calls++;
        return { ok: true, json: async () => ({ user_info: { max_connections: '1' } }) };
    };
    const sources = [
        { id: 2, name: 'Falcon', type: 'xtream', enabled: true, url: 'http://p.example', username: 'u', password: 'p' },
        { id: 4, name: 'EPG', type: 'epg', enabled: true, url: 'http://e.example' },
        { id: 5, name: 'Off', type: 'xtream', enabled: false, url: 'http://o.example', username: 'u', password: 'p' }
    ];
    assert.deepEqual(await health.connectionLimits(sources, { fetchImpl }), [{ id: 2, name: 'Falcon', maxConnections: 1 }]);
    await health.connectionLimits(sources, { fetchImpl });
    assert.equal(calls, 1);
    health.clearLimits();
    const down = await health.connectionLimits(sources, { fetchImpl: async () => { throw new Error('down'); } });
    assert.deepEqual(down, [{ id: 2, name: 'Falcon', maxConnections: null }]); // unknown never blocks playback
});
