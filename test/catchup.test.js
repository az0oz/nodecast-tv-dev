const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { buildTimeshiftUrl, formatStart, validateWindow } = require('../server/services/catchup');
const { browserSource } = require('./helpers/client');

const HOUR = 3600000;

test('timeshift URL follows the Xtream format', () => {
    const start = Date.UTC(2026, 11, 20, 18, 5);
    const source = { url: 'http://panel.test:8080/', username: 'u s', password: 'p@ss' };
    assert.equal(buildTimeshiftUrl(source, '123', start, start + 90 * 60000),
        'http://panel.test:8080/timeshift/u%20s/p%40ss/90/2026-12-20:18-05/123.ts');
    assert.equal(formatStart(start, 180), '2026-12-20:21-05'); // panel at UTC+3
    assert.equal(buildTimeshiftUrl({ ...source, catchupOffsetMinutes: -60 }, 9, start, start + 1000).split('/').slice(-3).join('/'),
        '1/2026-12-20:17-05/9.ts');
});

test('archive window validation', () => {
    const now = Date.UTC(2026, 11, 20, 12);
    const ch = { tvArchive: 1, tvArchiveDuration: 3 };
    assert.equal(validateWindow(ch, now - 2 * HOUR, now - HOUR, now), null);
    assert.match(validateWindow({ tvArchive: 0 }, now - 2 * HOUR, now - HOUR, now), /no catch-up/);
    assert.match(validateWindow(ch, now + HOUR, now + 2 * HOUR, now), /not started/);
    assert.match(validateWindow(ch, now - 4 * 24 * HOUR, now - 4 * 24 * HOUR + HOUR, now), /older/);
    assert.match(validateWindow(ch, now - HOUR, now - 2 * HOUR, now), /Invalid/);
    assert.match(validateWindow(ch, now - 13 * HOUR, now, now), /too long/);
});

test('catch-up route returns URLs only for archive channels', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-catchup-test-'));
    process.env.NODECAST_DATA_DIR = dir;
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({
        sources: [{ id: 1, name: 'X', type: 'xtream', enabled: true, url: 'http://panel.test', username: 'u', password: 'p' }],
        hiddenItems: [], favorites: [], users: [], settings: {}
    }));
    const express = require('express');
    const { getDb } = require('../server/db/sqlite');
    const db = getDb();
    t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const ins = db.prepare(`INSERT INTO playlist_items (id, source_id, item_id, type, name, data) VALUES (?, 1, ?, 'live', ?, ?)`);
    ins.run('1:5', '5', 'Archive', JSON.stringify({ tv_archive: 1, tv_archive_duration: 2 }));
    ins.run('1:6', '6', 'Plain', JSON.stringify({ tv_archive: 0 }));

    const app = express();
    app.use('/api/catchup', require('../server/routes/catchup'));
    const server = app.listen(0);
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}/api/catchup/1`;
    const now = Date.now();

    let res = await fetch(`${base}/5?start=${now - 2 * HOUR}&end=${now - HOUR}`);
    assert.equal(res.status, 200);
    assert.match((await res.json()).url, /^http:\/\/panel\.test\/timeshift\/u\/p\/60\/\d{4}-\d\d-\d\d:\d\d-\d\d\/5\.ts$/);

    // Start over: end is capped at now
    res = await fetch(`${base}/5?start=${now - 30 * 60000}&end=${now + HOUR}`);
    const body = await res.json();
    assert.ok(body.end <= Date.now());

    assert.equal((await fetch(`${base}/6?start=${now - 2 * HOUR}&end=${now - HOUR}`)).status, 400);
    assert.equal((await fetch(`${base}/404?start=${now - 2 * HOUR}&end=${now - HOUR}`)).status, 404);
});

test('guide offers replay / start over only when the archive covers the programme', () => {
    const window = {};
    vm.runInNewContext(browserSource('components/EpgGuide.js'), { window, document: {}, console });
    const { catchupMode } = window.EpgGuide;
    const now = Date.now();
    const ch = { tvArchive: true, tvArchiveDuration: 1, sourceType: 'xtream' };
    assert.equal(catchupMode(ch, now - 2 * HOUR, now - HOUR, now), 'replay');
    assert.equal(catchupMode(ch, now - HOUR, now + HOUR, now), 'startover');
    assert.equal(catchupMode(ch, now + HOUR, now + 2 * HOUR, now), null);
    assert.equal(catchupMode(ch, now - 30 * HOUR, now - 29 * HOUR, now), null);
    assert.equal(catchupMode({ ...ch, tvArchive: false }, now - 2 * HOUR, now - HOUR, now), null);
    assert.equal(catchupMode({ ...ch, sourceType: 'm3u' }, now - 2 * HOUR, now - HOUR, now), null);
    assert.equal(catchupMode(undefined, now - 2 * HOUR, now - HOUR, now), null);
});
