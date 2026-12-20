const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('global search finds visible items and live programmes across enabled sources', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-search-test-'));
    process.env.NODECAST_DATA_DIR = dir;
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({
        sources: [
            { id: 1, name: 'Alpha', type: 'xtream', enabled: true },
            { id: 2, name: 'Off', type: 'xtream', enabled: false }
        ],
        hiddenItems: [], favorites: [], users: [], settings: {}
    }));

    const express = require('express');
    const { getDb } = require('../server/db/sqlite');
    const db = getDb();
    t.after(() => {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const item = db.prepare(`INSERT INTO playlist_items (id, source_id, item_id, type, name, category_id, is_hidden, data)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    item.run('1:10', 1, '10', 'live', 'Sports One HD', 'c1', 0, JSON.stringify({ epg_channel_id: 'sports.one' }));
    item.run('1:11', 1, '11', 'live', 'Hidden Sports', 'c1', 1, '{}');
    item.run('1:12', 1, '12', 'live', 'Sports In Hidden Group', 'c2', 0, '{}');
    item.run('1:20', 1, '20', 'movie', 'The Sports Movie', 'm1', 0, '{}');
    item.run('1:21', 1, '21', 'movie', 'Sports 100%', 'm1', 0, '{}');
    item.run('2:30', 2, '30', 'series', 'Sports Disabled Source', 's1', 0, '{}');
    db.prepare(`INSERT INTO categories (id, source_id, category_id, type, name, is_hidden) VALUES (?, ?, ?, ?, ?, ?)`)
        .run('1:c2', 1, 'c2', 'live', 'Secret', 1);
    const now = Date.now();
    db.prepare(`INSERT INTO epg_programs (channel_id, source_id, start_time, end_time, title) VALUES (?, ?, ?, ?, ?)`)
        .run('sports.one', 1, now - 60000, now + 60000, 'Live Sports Final');

    const app = express();
    app.use('/api/search', require('../server/routes/search'));
    const server = app.listen(0);
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}/api/search`;

    const res = await fetch(`${base}?q=sports`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.channels.map(c => c.name), ['Sports One HD']);
    assert.equal(body.channels[0].sourceName, 'Alpha');
    assert.deepEqual(body.movies.map(m => m.name), ['Sports 100%', 'The Sports Movie']); // prefix match first
    assert.deepEqual(body.series, []);
    assert.equal(body.programs.length, 1);
    assert.equal(body.programs[0].live, true);
    assert.equal(body.programs[0].channel.id, '10');

    // LIKE wildcards are matched literally
    const pct = await (await fetch(`${base}?q=${encodeURIComponent('100%')}`)).json();
    assert.deepEqual(pct.movies.map(m => m.name), ['Sports 100%']);

    assert.equal((await fetch(`${base}?q=a`)).status, 400);

    // types=channels skips movies, series and programmes
    const only = await (await fetch(`${base}?q=sports&types=channels`)).json();
    assert.ok(only.channels.length > 0);
    assert.equal(only.movies.length + only.series.length + only.programs.length, 0);

    // Results are cached until the next sync clears them
    const searchCache = require('../server/services/searchCache');
    assert.ok(searchCache.size() > 0);
    db.prepare("UPDATE playlist_items SET name = 'Renamed' WHERE type = 'live'").run();
    const stale = await (await fetch(`${base}?q=sports&types=channels`)).json();
    assert.deepEqual(stale, only);
    searchCache.clear();
    const fresh = await (await fetch(`${base}?q=sports&types=channels`)).json();
    assert.equal(fresh.channels.length, 0);
});

test('search type parsing and cache expiry/eviction', () => {
    const { parseTypes } = require('../server/routes/search');
    assert.deepEqual([...parseTypes('channels')], ['channels']);
    assert.deepEqual([...parseTypes('channels,bogus,movies')], ['channels', 'movies']);
    assert.equal(parseTypes('').size, 4);
    assert.equal(parseTypes('bogus').size, 4);

    const cache = require('../server/services/searchCache');
    cache.clear();
    cache.set('a', 1, 0);
    assert.equal(cache.get('a', 1000), 1);
    assert.equal(cache.get('a', cache.TTL_MS + 1), undefined);
    for (let i = 0; i < cache.MAX_ENTRIES + 5; i++) cache.set('k' + i, i, 0);
    assert.equal(cache.size(), cache.MAX_ENTRIES);
    assert.equal(cache.get('k0', 1), undefined); // oldest evicted
    cache.clear();
});
