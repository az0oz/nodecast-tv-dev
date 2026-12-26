const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

// One temporary data folder for this file: modules read it when first loaded
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-stability-'));
process.env.NODECAST_DATA_DIR = dir;
process.env.NODECAST_CACHE_DIR = path.join(dir, 'transcode-cache');
process.env.ALLOW_LOCAL_MEDIA_URLS = 'true';

// A database from 2.3.2, before IDs included the type
{
    const old = new Database(path.join(dir, 'content.db'));
    old.exec(`CREATE TABLE playlist_items (id TEXT PRIMARY KEY, source_id INTEGER NOT NULL, item_id TEXT NOT NULL, type TEXT NOT NULL,
        name TEXT NOT NULL, category_id TEXT, parent_id TEXT, stream_icon TEXT, stream_url TEXT, container_extension TEXT, rating REAL,
        year TEXT, added_at TEXT, is_hidden INTEGER DEFAULT 0, is_favorite INTEGER DEFAULT 0, data JSON);
        INSERT INTO playlist_items (id, source_id, item_id, type, name, is_hidden) VALUES
            ('90:7', 90, '7', 'live', 'Hidden one', 1), ('90:epg_channel:7', 90, '7', 'epg_channel', 'Guide', 0);`);
    old.close();
}

require('../server/services/asyncErrors');
const express = require('express');
const sqlite = require('../server/db/sqlite');
const { sources } = require('../server/db');
const sync = require('../server/services/syncService');
const quiet = { log: console.log, warn: console.warn, error: console.error };
test.before(() => { console.log = console.warn = console.error = () => {}; });
test.after(() => {
    Object.assign(console, quiet);
    sync.stopSyncTimer();
    sqlite.closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
});

async function listen(t, handler) {
    const server = http.createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return `http://127.0.0.1:${server.address().port}`;
}

/** A provider whose answers can be changed: { action: data | () => data }. */
function provider(t, answers) {
    return listen(t, async (req, res) => {
        const action = new URL(req.url, 'http://x').searchParams.get('action');
        const answer = answers[action];
        const data = typeof answer === 'function' ? await answer() : answer ?? [];
        res.end(JSON.stringify(data));
    });
}
const items = (id, type) => sqlite.getDb().prepare('SELECT * FROM playlist_items WHERE source_id = ? AND type = ? ORDER BY item_id').all(id, type);
const statusOf = id => sqlite.getDb().prepare("SELECT * FROM sync_status WHERE source_id = ? AND type = 'all'").get(id);

test('existing databases get type-scoped IDs and keep hidden flags', () => {
    const rows = sqlite.getDb().prepare('SELECT id, is_hidden FROM playlist_items WHERE source_id = 90 ORDER BY id').all();
    assert.deepEqual(rows, [{ id: '90:epg_channel:7', is_hidden: 0 }, { id: '90:live:7', is_hidden: 1 }]);
});

test('a channel, movie and series with the same number all survive a sync; hidden and removed items are handled', async t => {
    const answers = {
        get_live_categories: [{ category_id: '1', category_name: 'News' }, { category_id: '2', category_name: 'Old' }],
        get_live_streams: [{ stream_id: 5, name: 'Channel', category_id: '1' }, { stream_id: 6, name: 'Gone', category_id: '2' }],
        get_vod_categories: { 0: { category_id: '1', category_name: 'Films' } }, // some panels number the entries
        get_vod_streams: [{ stream_id: 5, name: 'Movie', category_id: '1', rating: '5' }],
        get_series_categories: [{ category_id: '1', category_name: 'Shows' }],
        get_series: [{ series_id: 5, name: 'Series', category_id: '1' }]
    };
    const source = await sources.create({ type: 'xtream', name: 'P', url: await provider(t, answers), username: 'u', password: 'p' });
    await sync.syncSource(source.id);
    assert.equal(statusOf(source.id).status, 'success');
    assert.deepEqual(['live', 'movie', 'series'].map(type => items(source.id, type).map(i => i.name)), [['Channel', 'Gone'], ['Movie'], ['Series']]);
    const cats = () => sqlite.getDb().prepare('SELECT type, name FROM categories WHERE source_id = ? ORDER BY type, name').all(source.id).map(c => `${c.type}:${c.name}`);
    assert.deepEqual(cats(), ['live:News', 'live:Old', 'movie:Films', 'series:Shows']);

    sqlite.getDb().prepare("UPDATE playlist_items SET is_hidden = 1 WHERE source_id = ? AND type = 'live'").run(source.id);
    answers.get_live_categories.pop();
    answers.get_live_streams.pop();
    answers.get_vod_streams[0].rating = '8';
    await sync.syncSource(source.id);
    assert.deepEqual(items(source.id, 'live').map(i => [i.name, i.is_hidden]), [['Channel', 1]]);
    assert.equal(items(source.id, 'movie')[0].rating, 8, 'rating follows the provider');
    assert.deepEqual(cats(), ['live:News', 'movie:Films', 'series:Shows'], 'removed categories go away');

    // Expired login: an error, not an empty "success", and the channels stay
    answers.get_live_categories = { user_info: { auth: 0 } };
    await sync.syncSource(source.id);
    assert.equal(statusOf(source.id).status, 'error');
    assert.match(statusOf(source.id).error, /username or password/);
    assert.equal(items(source.id, 'live').length, 1);
});

test('deleting a source during its sync leaves nothing behind', async t => {
    let release, reached;
    const waiting = new Promise(r => { reached = r; });
    const gate = new Promise(r => { release = r; });
    const url = await provider(t, {
        get_live_streams: [{ stream_id: 1, name: 'A', category_id: '1' }],
        get_vod_streams: async () => { reached(); await gate; return [{ stream_id: 2, name: 'B', category_id: '1' }]; }
    });
    const source = await sources.create({ type: 'xtream', name: 'Del', url, username: 'u', password: 'p' });
    sqlite.favorites.add(1, source.id, '1');
    const running = sync.syncSource(source.id);
    await waiting;
    const app = express();
    app.use((req, res, next) => { req.user = { id: 1, role: 'admin' }; next(); });
    app.use('/s', require('../server/routes/sources'));
    const base = await listen(t, app);
    assert.equal((await fetch(`${base}/s/${source.id}`, { method: 'DELETE' })).status, 200);
    release();
    await running;
    for (const table of ['playlist_items', 'categories', 'sync_status', 'favorites']) {
        assert.equal(sqlite.getDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE source_id = ?`).get(source.id).n, 0, table);
    }
});

test('editing a source while it syncs syncs again with the new details', async t => {
    let release, reached;
    const waiting = new Promise(r => { reached = r; });
    const gate = new Promise(r => { release = r; });
    const before = await provider(t, { get_live_streams: async () => { reached(); await gate; return [{ stream_id: 1, name: 'Old', category_id: '1' }]; } });
    const after = await provider(t, { get_live_streams: [{ stream_id: 2, name: 'New', category_id: '1' }] });
    const source = await sources.create({ type: 'xtream', name: 'Edit', url: before, username: 'u', password: 'p' });
    const running = sync.syncSource(source.id);
    await waiting;
    await sources.update(source.id, { url: after });
    await sync.syncSource(source.id, { changed: true });
    release();
    await running;
    assert.deepEqual(items(source.id, 'live').map(i => i.name), ['New']);
});

test('startup syncs only what is due; "manual only" means manual', async t => {
    const { refreshIntervalMs, isStale } = sync;
    assert.equal(refreshIntervalMs('0'), 0);
    assert.equal(refreshIntervalMs('2'), 2 * 3600000);
    assert.equal(refreshIntervalMs(undefined), 24 * 3600000);
    const now = 1e12, day = 24 * 3600000;
    assert.equal(isStale({ status: 'success', last_sync: now - 1000 }, day, now), false);
    assert.equal(isStale({ status: 'success', last_sync: now - day }, day, now), true);
    assert.equal(isStale({ status: 'syncing', last_sync: now - 1000 }, day, now), true, 'interrupted');
    assert.equal(isStale({ status: 'error', last_sync: now - 1000 }, day, now), true);
    assert.equal(isStale({ status: 'success', last_sync: 0 }, 0, now), false, 'manual only');
    assert.equal(isStale(undefined, 0, now), true, 'never synced');

    let hits = 0;
    const url = await listen(t, (req, res) => { hits++; res.end('[]'); });
    for (const s of await sources.getAll()) await sources.delete(s.id);
    const source = await sources.create({ type: 'xtream', name: 'S', url, username: 'u', password: 'p' });
    await sync.syncAll({ onlyStale: true });
    const first = hits;
    assert.ok(first > 0);
    await sync.syncAll({ onlyStale: true });
    assert.equal(hits, first, 'recently synced: skipped');
    await sync.syncAll();
    assert.ok(hits > first, 'manual sync always runs');
    assert.ok(Date.now() - sync.getLastSyncTime().getTime() < 60000);
    assert.equal(statusOf(source.id).status, 'success');
});

test('a logo that breaks off mid-download cannot crash the server, and pages are not served as images', async t => {
    const upstream = await listen(t, (req, res) => {
        if (req.url === '/page') { res.setHeader('Content-Type', 'text/html'); return res.end('<script>1</script>'); }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': 100000 });
        res.write('partial');
        setTimeout(() => (req.url === '/broken' ? res.destroy() : res.end(Buffer.alloc(100000 - 7))), 50);
    });
    const app = express();
    app.get('/image', require('../server/services/proxyImage'));
    app.get('/rejects', async () => { throw new Error('boom'); });
    app.use((err, req, res, next) => res.status(500).json({ error: 'handled' })); // eslint-disable-line no-unused-vars
    const base = await listen(t, app);
    const image = p => fetch(`${base}/image?url=${encodeURIComponent(upstream + p)}`);
    await assert.rejects(image('/broken').then(r => r.arrayBuffer()));
    assert.equal((await (await image('/ok')).arrayBuffer()).byteLength, 100000);
    assert.equal((await image('/page')).status, 415);
    assert.equal((await fetch(`${base}/rejects`)).status, 500, 'async route errors reach the error handler');
});

test('provider logins are only shown to admins; search forgets hidden items at once', async t => {
    const source = await sources.create({ type: 'xtream', name: 'Secret', url: 'http://p.test', username: 'me', password: 'pw', zapDelay: 1 });
    let role = 'viewer';
    const app = express();
    app.use(express.json(), (req, res, next) => { req.user = { id: 1, role }; next(); });
    app.use('/s', require('../server/routes/sources'));
    app.use('/c', require('../server/routes/channels'));
    const base = await listen(t, app);
    const get = async p => (await fetch(base + p)).json();
    for (const body of [await get(`/s/${source.id}`), (await get('/s')).find(s => s.id === source.id), (await get('/s/type/xtream')).find(s => s.id === source.id)]) {
        assert.equal(body.name, 'Secret');
        assert.equal(body.zapDelay, 1);
        for (const key of ['url', 'username', 'password']) assert.equal(key in body, false, key);
    }
    role = 'admin';
    assert.equal((await get(`/s/${source.id}`)).password, 'pw');

    const searchCache = require('../server/services/searchCache');
    searchCache.set('q', { hit: true });
    await fetch(`${base}/c/hide`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceId: source.id, itemType: 'channel', itemId: 5 }) });
    assert.equal(searchCache.get('q'), undefined);
});

test('stream URLs stay valid when the login has special characters', () => {
    const { XtreamApi } = require('../server/services/xtreamApi');
    const plain = new XtreamApi('http://p.test/', 'user@x', 'p@ss_1');
    assert.equal(plain.buildStreamUrl('9', 'movie', 'mkv'), 'http://p.test/movie/user@x/p@ss_1/9.mkv');
    const odd = new XtreamApi('http://p.test', 'a b', 'x#y?z/&');
    assert.equal(odd.buildStreamUrl(9), 'http://p.test/live/a%20b/x%23y%3Fz%2F&/9.ts');
    assert.equal(new URL(odd.getXmltvUrl()).searchParams.get('password'), 'x#y?z/&');
});

test('playlists keep every version of a channel and full names; M3U channels can be cast', async t => {
    const text = ['#EXTM3U',
        '#EXTINF:-1 tvg-id="bein1" group-title="Sports, HD",beIN 1 HD', 'http://p.test/1',
        '#EXTINF:-1 tvg-id="bein1" group-title="Sports, HD",beIN 1 FHD', 'http://p.test/2',
        '#EXTINF:-1 tvg-id="bein1" group-title="Sports, HD",beIN 1 FHD', 'http://p.test/3',
        '#EXTINF:-1 tvg-id="m",Me, Myself & I', 'http://p.test/4'].join('\n');
    const parsed = (await require('../server/services/m3uParser').parse(text)).channels;
    assert.equal(parsed[0].id, 'bein1', 'the first keeps its ID, so favourites still work');
    assert.equal(new Set(parsed.map(c => c.id)).size, 4);
    assert.equal(parsed[3].name, 'Me, Myself & I');

    const source = await sources.create({ type: 'm3u', name: 'List', url: await listen(t, (req, res) => res.end(text)) });
    await sync.syncSource(source.id);
    assert.equal(items(source.id, 'live').length, 4);
    const cast = require('../server/routes/cast');
    let asked;
    cast.setManager({ getPlayer: () => ({ id: 'd', name: 'TV', type: 'dlna', host: '127.0.0.1' }), play: async () => {} });
    cast.setStreams({ prepare: async o => { asked = o.providerUrl; return { token: 't', path: '/x', contentType: 'video/mp2t', live: true }; }, baseUrl: async () => 'http://me' });
    const app = express();
    app.use(express.json());
    app.use('/cast', cast);
    const base = await listen(t, app);
    const res = await fetch(`${base}/cast/play`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: 'd', sourceId: source.id, streamId: 'bein1', type: 'live' }) });
    assert.equal(res.status, 200);
    assert.equal(asked, 'http://p.test/1');
});

test('leftover segments are removed, recent and foreign folders are kept', async () => {
    const cache = process.env.NODECAST_CACHE_DIR;
    const old = path.join(cache, 'a'.repeat(16)), recent = path.join(cache, 'b'.repeat(16)), other = path.join(cache, 'my-files');
    for (const d of [old, recent, other]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'seg0001.ts'), 'x'); }
    const past = new Date(Date.now() - 5 * 3600000);
    fs.utimesSync(old, past, past);
    fs.utimesSync(other, past, past);
    assert.equal(await require('../server/services/transcodeSession').removeOrphans(), 1);
    assert.deepEqual([old, recent, other].map(d => fs.existsSync(d)), [false, true, true]);
});

test('FFmpeg is not started for a viewer who already left', async t => {
    const cp = require('node:child_process');
    let release, reached, spawned = 0;
    const waiting = new Promise(r => { reached = r; });
    const gate = new Promise(r => { release = r; });
    const upstream = await listen(t, async (req, res) => { reached(); await gate; res.end(); });
    const original = cp.spawn;
    cp.spawn = (...args) => { spawned++; return original(...args); };
    delete require.cache[require.resolve('../server/routes/remux')];
    const remux = require('../server/routes/remux');
    cp.spawn = original;
    const app = express();
    app.locals.ffmpegPath = process.execPath;
    app.use('/remux', remux);
    const base = await listen(t, app);
    const viewer = new AbortController();
    const request = fetch(`${base}/remux?url=${encodeURIComponent(upstream + '/live.ts')}`, { signal: viewer.signal });
    await waiting;
    viewer.abort();
    await assert.rejects(request);
    await new Promise(r => setTimeout(r, 100));
    release();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(spawned, 0);
});
