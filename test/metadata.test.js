const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { clientModule } = require('./helpers/client');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-meta-test-'));
process.env.NODECAST_DATA_DIR = dir;
delete process.env.TMDB_API_KEY;
fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ sources: [], hiddenItems: [], favorites: [], users: [], settings: {} }));
const { getDb } = require('../server/db/sqlite');
const tmdb = require('../server/services/tmdb');
const MetadataEnhancer = clientModule('components/MetadataEnhancer.js').MetadataEnhancer;
test.after(() => { getDb().close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('cleanTitle strips provider noise and extracts the year', () => {
    assert.deepEqual(tmdb.cleanTitle('Ray Gunn (2026)'), { title: 'Ray Gunn', year: 2026 });
    assert.deepEqual(tmdb.cleanTitle('|AR| Dune: Part Three (2026) [4K]'), { title: 'Dune: Part Three', year: 2026 });
    assert.deepEqual(tmdb.cleanTitle('Crappy Birthday To You 2026'), { title: 'Crappy Birthday To You', year: 2026 });
    assert.deepEqual(tmdb.cleanTitle('EN: The.Office HD'), { title: 'The Office', year: null });
    assert.deepEqual(tmdb.cleanTitle('Blade Runner 2049'), { title: 'Blade Runner', year: 2049 }); // lookup retries with the number in the title
});

function fakeTmdb() {
    const calls = [];
    const fetchImpl = async (url) => {
        calls.push(url.pathname + url.search);
        const json = (body) => ({ ok: true, status: 200, json: async () => body });
        if (url.pathname.startsWith('/3/search/movie')) {
            return json({ results: url.searchParams.get('query') === 'Ray Gunn' ? [{ id: 42 }] : [] });
        }
        if (url.pathname === '/3/movie/42') {
            return json({
                id: 42, title: 'Ray Gunn', overview: 'A space detective.', release_date: '2026-03-01', vote_average: 7.94,
                runtime: 101, genres: [{ name: 'Sci-Fi' }], poster_path: '/p.jpg', backdrop_path: '/b.jpg',
                videos: { results: [{ site: 'YouTube', type: 'Teaser', key: 't1' }, { site: 'YouTube', type: 'Trailer', key: 'abc_123' }] },
                credits: { cast: [{ name: 'Ann Lee', character: 'Ray', profile_path: '/a.jpg' }] }
            });
        }
        return { ok: false, status: 404, json: async () => ({}) };
    };
    return { calls, fetchImpl };
}

test('lookup normalizes TMDB data and caches hits and misses', async () => {
    const { calls, fetchImpl } = fakeTmdb();
    const meta = await tmdb.lookup({ type: 'movie', name: 'Ray Gunn (2026)' }, 'KEY', { fetchImpl });
    assert.equal(meta.tmdbId, 42);
    assert.equal(meta.rating, 7.9);
    assert.equal(meta.backdrop, 'https://image.tmdb.org/t/p/w1280/b.jpg');
    assert.equal(meta.trailer, 'https://www.youtube.com/watch?v=abc_123');
    assert.equal(meta.cast[0].photo, 'https://image.tmdb.org/t/p/w185/a.jpg');
    assert.match(calls[0], /year=2026/);
    const before = calls.length;
    await tmdb.lookup({ type: 'movie', name: 'Ray Gunn (2026)' }, 'KEY', { fetchImpl });
    assert.equal(calls.length, before, 'second lookup served from cache');

    assert.equal(await tmdb.lookup({ type: 'movie', name: 'Nothing Here 2020' }, 'KEY', { fetchImpl }), null);
    const n = calls.length;
    assert.equal(await tmdb.lookup({ type: 'movie', name: 'Nothing Here 2020' }, 'KEY', { fetchImpl }), null);
    assert.equal(calls.length, n, 'miss is cached too');
    // Miss expires after a day
    await tmdb.lookup({ type: 'movie', name: 'Nothing Here 2020' }, 'KEY', { fetchImpl, now: Date.now() + 2 * 86400000 });
    assert.ok(calls.length > n);
});

test('a trailing number that is part of the title is retried as the title', async () => {
    const queries = [];
    const fetchImpl = async (url) => {
        queries.push([url.searchParams.get('query'), url.searchParams.get('year')]);
        const hit = url.searchParams.get('query') === 'Blade Runner 2049';
        if (url.pathname === '/3/movie/7') return { ok: true, status: 200, json: async () => ({ id: 7, title: 'Blade Runner 2049' }) };
        return { ok: true, status: 200, json: async () => ({ results: hit ? [{ id: 7 }] : [] }) };
    };
    const meta = await tmdb.lookup({ type: 'movie', name: 'Blade Runner 2049' }, 'KEY', { fetchImpl });
    assert.equal(meta.title, 'Blade Runner 2049');
    assert.deepEqual(queries.slice(0, 2), [['Blade Runner', '2049'], ['Blade Runner 2049', null]]);
});

test('metadata route reports 503 without a key; settings never leak the key to viewers', async t => {
    const express = require('express');
    const { settings } = require('../server/db');
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.user = { id: 7, role: req.headers['x-role'] }; next(); });
    app.use('/api/metadata', require('../server/routes/metadata'));
    app.use('/api/settings', require('../server/routes/settings'));
    const server = app.listen(0);
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}/api`;

    assert.equal((await fetch(`${base}/metadata?type=movie&name=X`)).status, 503);
    assert.equal((await fetch(`${base}/metadata?type=music&name=X`)).status, 400);

    await settings.update({ tmdbApiKey: 'secret-key' });
    const viewer = await (await fetch(`${base}/settings`, { headers: { 'x-role': 'viewer' } })).json();
    assert.equal(viewer.tmdbApiKey, undefined);
    assert.equal(viewer.tmdbConfigured, true);
    const admin = await (await fetch(`${base}/settings`, { headers: { 'x-role': 'admin' } })).json();
    assert.equal(admin.tmdbApiKey, 'secret-key');

    // The derived flag is never persisted
    await fetch(`${base}/settings`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-role': 'admin' }, body: JSON.stringify({ tmdbConfigured: true, quality: 'high' }) });
    const stored = await settings.get();
    assert.equal(stored.tmdbConfigured, undefined);
    assert.equal(stored.quality, 'high');
});

test('rendered extras escape TMDB text and only link real YouTube trailers', () => {
    const html = MetadataEnhancer.renderExtras({
        genres: ['<b>Drama</b>'], cast: [{ name: '<img onerror=x>', character: 'Lead', photo: null }],
        trailer: 'javascript:alert(1)'
    });
    assert.ok(!html.includes('<b>'));
    assert.ok(!html.includes('<img onerror'));
    assert.ok(!html.includes('javascript:'));
    assert.match(MetadataEnhancer.renderExtras({ trailer: 'https://www.youtube.com/watch?v=abc_123' }), /meta-trailer/);
});
