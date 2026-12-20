const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { clientModule } = require('./helpers/client');

test('hidden summary counts hidden and total live channels per source', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-hidden-test-'));
    process.env.NODECAST_DATA_DIR = dir;
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ sources: [], hiddenItems: [], favorites: [], users: [], settings: {} }));
    const express = require('express');
    const { getDb } = require('../server/db/sqlite');
    const db = getDb();
    t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const ins = db.prepare(`INSERT INTO playlist_items (id, source_id, item_id, type, name, is_hidden) VALUES (?, ?, ?, ?, ?, ?)`);
    ins.run('2:1', 2, '1', 'live', 'A', 1);
    ins.run('2:2', 2, '2', 'live', 'B', 1);
    ins.run('3:1', 3, '1', 'live', 'C', 0);
    ins.run('3:2', 3, '2', 'live', 'D', 1);
    ins.run('2:m', 2, 'm', 'movie', 'Film', 0);

    const app = express();
    app.use('/api/channels', require('../server/routes/channels'));
    const server = app.listen(0);
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}/api/channels/hidden/summary`;

    const live = (await (await fetch(`${base}?type=live`)).json()).sort((a, b) => a.sourceId - b.sourceId);
    assert.deepEqual(live, [{ sourceId: 2, total: 2, hidden: 2 }, { sourceId: 3, total: 2, hidden: 1 }]);
    assert.deepEqual(await (await fetch(`${base}?type=movie`)).json(), [{ sourceId: 2, total: 1, hidden: 0 }]);
    assert.equal((await (await fetch(`${base}?type=drop table`)).json()).length, 2, 'unknown types fall back to live');
});

test('Live TV flags only enabled playlist sources whose channels are all hidden', () => {
    const { ChannelList } = clientModule('components/ChannelList.js');
    const sources = [
        { id: 2, name: 'Falcon', type: 'xtream', enabled: true },
        { id: 3, name: 'Smarters', type: 'xtream', enabled: true },
        { id: 4, name: 'Off', type: 'm3u', enabled: false },
        { id: 5, name: 'Guide', type: 'epg', enabled: true }
    ];
    const summary = [
        { sourceId: 2, total: 15817, hidden: 15817 },
        { sourceId: 3, total: 5910, hidden: 12 },
        { sourceId: 4, total: 10, hidden: 10 },
        { sourceId: 5, total: 3, hidden: 3 },
        { sourceId: 9, total: 1, hidden: 1 } // source no longer exists
    ];
    assert.deepEqual(ChannelList.fullyHiddenSources(summary, sources).map(s => s.source.name), ['Falcon']);
    assert.deepEqual(ChannelList.fullyHiddenSources(summary, sources, 3), [], 'filtered to another source');
    assert.equal(ChannelList.fullyHiddenSources(summary, sources, 2)[0].total, 15817);
    assert.deepEqual(ChannelList.fullyHiddenSources(undefined, sources), []);
    assert.deepEqual(ChannelList.fullyHiddenSources([{ sourceId: 2, total: 0, hidden: 0 }], sources), [], 'empty source is not "hidden"');
});
