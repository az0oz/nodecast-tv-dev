const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const { CastManager, castMedia } = require('../server/services/castManager');
const CastControl = require('../public/js/components/CastControl');

function fakeBrowser(players) {
    const b = new EventEmitter();
    b.players = players;
    b.update = () => {};
    b.destroy = () => {};
    return b;
}
function fakePlayer(name, host) {
    const calls = [];
    const cb = (op) => (...args) => { calls.push([op, ...args.slice(0, -1)]); args[args.length - 1](null); };
    return { name, host, calls, play: cb('play'), pause: cb('pause'), resume: cb('resume'), stop: cb('stop'), volume: cb('volume'), seek: cb('seek') };
}

test('castMedia picks HLS for Chromecast and MPEG-TS for DLNA on live; MIME by container for VOD', () => {
    const buildUrl = (ext) => `http://p/live/u/p/1.${ext}`;
    assert.deepEqual(castMedia({ deviceType: 'chromecast', type: 'live', buildUrl }), { url: 'http://p/live/u/p/1.m3u8', contentType: 'application/x-mpegURL', live: true });
    assert.deepEqual(castMedia({ deviceType: 'dlna', type: 'live', buildUrl }), { url: 'http://p/live/u/p/1.ts', contentType: 'video/mp2t', live: true });
    assert.equal(castMedia({ deviceType: 'dlna', type: 'movie', buildUrl, container: 'mkv' }).contentType, 'video/x-matroska');
    assert.equal(castMedia({ deviceType: 'chromecast', type: 'live', directUrl: 'http://x/a.m3u8?t=1' }).contentType, 'application/x-mpegURL');
});

test('CastManager discovers devices and forwards play/control to them', async () => {
    const cc = fakePlayer('Living Room TV', '192.168.1.20');
    const tv = fakePlayer('Samsung', '192.168.1.30');
    const ccBrowser = fakeBrowser([cc]);
    const m = new CastManager({ chromecast: () => ccBrowser, dlna: () => fakeBrowser([tv]) });
    let list = m.list();
    assert.deepEqual(list.map(d => [d.name, d.type]), [['Living Room TV', 'chromecast'], ['Samsung', 'dlna']]);

    const late = fakePlayer('Bedroom', '192.168.1.40');
    ccBrowser.emit('update', late);
    assert.equal(m.list().length, 3);

    const id = list[0].id;
    await m.play(id, { url: 'http://p/1.m3u8', title: 'News', contentType: 'application/x-mpegURL', live: true, poster: 'http://img/x.png' });
    assert.deepEqual(cc.calls[0], ['play', 'http://p/1.m3u8', { title: 'News', type: 'application/x-mpegURL', streamType: 'LIVE', images: ['http://img/x.png'] }]);
    assert.equal(m.list().find(d => d.id === id).casting.title, 'News');

    await m.control(id, 'volume', 3);
    assert.deepEqual(cc.calls.at(-1), ['volume', 1]); // clamped
    await m.control(id, 'stop');
    assert.equal(m.list().find(d => d.id === id).casting, null);
    await assert.rejects(m.control(id, 'explode'), /Unknown action/);
    assert.throws(() => m.getPlayer('nope'), /Device not found/);
    m.stopDiscovery();
});

test('cast route resolves the stream URL server-side', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-cast-test-'));
    process.env.NODECAST_DATA_DIR = dir;
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({
        sources: [{ id: 1, name: 'X', type: 'xtream', enabled: true, url: 'http://panel.test', username: 'u', password: 'p' }],
        hiddenItems: [], favorites: [], users: [], settings: {}
    }));
    const express = require('express');
    const { getDb } = require('../server/db/sqlite');
    t.after(() => { getDb().close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const cc = fakePlayer('TV', '10.0.0.5');
    const router = require('../server/routes/cast');
    router.setManager(new CastManager({ chromecast: () => fakeBrowser([cc]) }));
    const app = express();
    app.use(express.json());
    app.use('/api/cast', router);
    const server = app.listen(0);
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}/api/cast`;
    const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    const [device] = await (await fetch(`${base}/devices`)).json();
    let res = await post('/play', { deviceId: device.id, sourceId: 1, streamId: '77', type: 'movie', container: 'mkv', title: 'Film', url: 'http://evil.test/x' });
    assert.equal(res.status, 200);
    assert.equal(cc.calls[0][1], 'http://panel.test/movie/u/p/77.mkv'); // client-supplied url ignored
    res = await post('/play', { deviceId: device.id, sourceId: 1, streamId: '5', type: 'live' });
    assert.equal(cc.calls[1][1], 'http://panel.test/live/u/p/5.m3u8');

    assert.equal((await post('/play', { deviceId: device.id, sourceId: 1, streamId: '5', type: 'radio' })).status, 400);
    assert.equal((await post('/play', { deviceId: 'nope', sourceId: 1, streamId: '5', type: 'live' })).status, 404);
    assert.equal((await post('/play', { deviceId: device.id, sourceId: 99, streamId: '5', type: 'live' })).status, 404);
    assert.equal((await post('/control', { deviceId: device.id, action: 'pause' })).status, 200);
});

test('CastControl describes what each player is showing', () => {
    assert.deepEqual(CastControl.describe('live', { currentChannel: { sourceId: 2, streamId: 9, name: 'News', tvgLogo: 'http://l' } }),
        { sourceId: 2, streamId: '9', type: 'live', title: 'News', poster: 'http://l' });
    assert.equal(CastControl.describe('live', { currentChannel: null }), null);
    assert.equal(CastControl.describe('vod', { content: { id: 3, type: 'movie', sourceId: 2, containerExtension: 'mp4', title: 'M' } }).type, 'movie');
    assert.equal(CastControl.describe('vod', { content: { id: 4, type: 'series', sourceId: 2 } }).type, 'series');
    assert.equal(CastControl.describe('vod', { content: { id: 'c', type: 'catchup' } }), null);
});
