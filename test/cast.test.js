const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const { CastManager } = require('../server/services/castManager');
const castStreams = require('../server/services/castStreams');
const { clientModule } = require('./helpers/client');
const CastControl = clientModule('components/CastControl.js').CastControl;

function fakeBrowser(players) {
    const b = new EventEmitter();
    b.players = players;
    b.update = () => {};
    b.destroy = () => {};
    return b;
}
function fakePlayer(name, host, status = null) {
    const calls = [];
    const cb = (op) => (...args) => { calls.push([op, ...args.slice(0, -1)]); args[args.length - 1](null); };
    return { name, host, calls, play: cb('play'), pause: cb('pause'), resume: cb('resume'), stop: cb('stop'), volume: cb('volume'), seek: cb('seek'),
        status: (done) => done(null, status) };
}

test('TVs get H.264 as-is and everything else (HEVC, unknown) transcoded', () => {
    assert.equal(castStreams.videoModeFor({ video: 'h264' }), 'copy');
    assert.equal(castStreams.videoModeFor({ video: 'hevc' }), 'encode');
    assert.equal(castStreams.videoModeFor(null), 'encode');
    assert.equal(castStreams.directVodOk({ video: 'h264', audio: 'aac' }, 'mp4'), true);
    assert.equal(castStreams.directVodOk({ video: 'hevc', audio: 'aac' }, 'mp4'), false);
    assert.equal(castStreams.directVodOk({ video: 'h264', audio: 'ac3' }, 'mp4'), false);
    assert.equal(castStreams.directVodOk({ video: 'h264', audio: 'aac' }, 'mkv'), false);
    const args = castStreams.tsArgs({ url: 'http://p/1.ts', info: { video: 'hevc' } });
    assert.ok(args.includes('libx264') && args.includes('aac') && args.at(-1) === 'pipe:1');
    assert.ok(castStreams.tsArgs({ url: 'http://p/1.ts', info: { video: 'h264' } }).join(' ').includes('-c:v copy'));
});

test('the TV gets the server address on its own subnet', () => {
    const ifaces = {
        vEthernet: [{ family: 'IPv4', address: '172.20.0.1', netmask: '255.255.240.0', internal: false }],
        WiFi: [{ family: 'IPv4', address: '192.168.1.15', netmask: '255.255.255.0', internal: false }],
        lo: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }]
    };
    assert.equal(castStreams.lanAddress('192.168.1.40', ifaces), '192.168.1.15');
    assert.equal(castStreams.lanAddress('10.9.9.9', ifaces), '172.20.0.1'); // no match: first private address
});

test('TVs listed by mDNS name get the address on their subnet, else the default route', async () => {
    const os = require('node:os');
    const wifi = Object.values(os.networkInterfaces()).flat().find(a => a.family === 'IPv4' && !a.internal);
    if (wifi) {
        const tvIp = wifi.address.replace(/\.\d+$/, '.250');
        const url = await castStreams.baseUrl('tv.local', 3001, { lookup: async () => ({ address: tvIp }), routeAddress: async () => '10.99.99.99' });
        assert.equal(url, `http://${castStreams.lanAddress(tvIp, undefined, true)}:3001`);
    }
    // name doesn't resolve -> default route, never a random virtual adapter
    assert.equal(await castStreams.baseUrl('gone.local', 3001, { lookup: async () => { throw new Error('ENOTFOUND'); }, routeAddress: async () => '192.168.0.215' }),
        'http://192.168.0.215:3001');
    process.env.CAST_BASE_URL = 'http://tv-proxy.lan:8080/';
    assert.equal(await castStreams.baseUrl('192.168.1.40', 3000), 'http://tv-proxy.lan:8080');
    delete process.env.CAST_BASE_URL;
});

test('streams the TV stopped fetching are ended (frees the provider connection)', async () => {
    castStreams._reset();
    const now = Date.now();
    castStreams._streams.set('a'.repeat(48), { deviceId: 'tv1', createdAt: now - 200000, lastHit: now - 60000 });
    castStreams._streams.set('b'.repeat(48), { deviceId: 'tv2', createdAt: now - 200000, lastHit: 0 });
    castStreams._streams.set('c'.repeat(48), { deviceId: 'tv3', createdAt: now - 1000, lastHit: 0 });
    castStreams._streams.set('d'.repeat(48), { deviceId: 'tv4', createdAt: now - 200000, lastHit: now - 5000 });
    await castStreams.sweep(now);
    assert.deepEqual([...castStreams._streams.values()].map(s => s.deviceId).sort(), ['tv3', 'tv4']);
    await castStreams.releaseDevice('tv3');
    assert.deepEqual([...castStreams._streams.values()].map(s => s.deviceId), ['tv4']);
    castStreams._reset();
});

test('CastManager discovers devices, forwards play/control and reports TV status', async () => {
    const cc = fakePlayer('Living Room TV', '192.168.1.20', { playerState: 'BUFFERING', volume: { level: 0.4 } });
    const tv = fakePlayer('Samsung', '192.168.1.30');
    const ccBrowser = fakeBrowser([cc]);
    const m = new CastManager({ chromecast: () => ccBrowser, dlna: () => fakeBrowser([tv]) });
    const list = m.list();
    assert.deepEqual(list.map(d => [d.name, d.type]), [['Living Room TV', 'chromecast'], ['Samsung', 'dlna']]);
    ccBrowser.emit('update', fakePlayer('Bedroom', '192.168.1.40'));
    assert.equal(m.list().length, 3);

    const id = list[0].id;
    await m.play(id, { url: 'http://10.0.0.2:3000/cast/t/stream.m3u8', title: 'News', contentType: 'application/x-mpegURL', live: true, poster: 'http://img/x.png' });
    assert.deepEqual(cc.calls[0], ['play', 'http://10.0.0.2:3000/cast/t/stream.m3u8', { title: 'News', type: 'application/x-mpegURL', streamType: 'LIVE', images: ['http://img/x.png'] }]);
    assert.equal(m.list().find(d => d.id === id).casting.title, 'News');
    assert.deepEqual(await m.status(id), { state: 'BUFFERING', idleReason: null, volume: 0.4 });

    await m.control(id, 'volume', 3);
    assert.deepEqual(cc.calls.at(-1), ['volume', 1]); // clamped
    await m.control(id, 'stop');
    assert.equal(m.list().find(d => d.id === id).casting, null);
    await assert.rejects(m.control(id, 'explode'), /Unknown action/);
    assert.throws(() => m.getPlayer('nope'), /Device not found/);
    m.stopDiscovery();
});

test('TV names drop the device id suffix Chromecast adds', () => {
    assert.equal(CastManager.displayName('Smart-TV-Pro-2dc30fa4557529dfcf9a34ace268fad1'), 'Smart-TV-Pro');
    assert.equal(CastManager.displayName('Living Room TV'), 'Living Room TV');
    assert.equal(CastManager.displayName('2dc30fa4557529dfcf9a34ace268fad1'), '2dc30fa4557529dfcf9a34ace268fad1');
});

test('TV status is normalised across Chromecast and DLNA', () => {
    assert.deepEqual(CastManager.normalizeStatus({ playerState: 'IDLE', idleReason: 'ERROR' }, true), { state: 'IDLE', idleReason: 'ERROR', volume: null });
    assert.equal(CastManager.normalizeStatus({ TransportState: 'PAUSED_PLAYBACK' }, true).state, 'PAUSED');
    assert.equal(CastManager.normalizeStatus({ TransportState: 'TRANSITIONING' }, true).state, 'BUFFERING');
    assert.equal(CastManager.normalizeStatus(null, false).state, 'IDLE');
});

test('cast route builds the TV stream server-side and ends it on stop', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-cast-test-'));
    process.env.NODECAST_DATA_DIR = dir;
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({
        sources: [{ id: 1, name: 'X', type: 'xtream', enabled: true, url: 'http://panel.test', username: 'u', password: 'p' }],
        hiddenItems: [], favorites: [], users: [], settings: {}
    }));
    const express = require('express');
    const { getDb } = require('../server/db/sqlite');
    t.after(() => { getDb().close(); fs.rmSync(dir, { recursive: true, force: true }); });

    const prepared = [], released = [];
    const cc = fakePlayer('TV', '10.0.0.5');
    const router = require('../server/routes/cast');
    router.setManager(new CastManager({ chromecast: () => fakeBrowser([cc]) }));
    router.setStreams({
        prepare: async (opts) => { prepared.push(opts); return { token: 't'.repeat(48), path: `/cast/${'t'.repeat(48)}/stream.m3u8`, contentType: 'application/x-mpegURL', live: opts.live }; },
        baseUrl: async (host, port) => `http://lan.test:${port}`,
        release: async (token) => released.push(token),
        releaseDevice: async (id) => released.push(id)
    });
    const app = express();
    app.use(express.json());
    app.use('/api/cast', router);
    const server = app.listen(0);
    t.after(() => server.close());
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/api/cast`;
    const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

    const [device] = await (await fetch(`${base}/devices`)).json();
    let res = await post('/play', { deviceId: device.id, sourceId: 1, streamId: '5', type: 'live', url: 'http://evil.test/x' });
    assert.equal(res.status, 200);
    assert.equal(prepared[0].providerUrl, 'http://panel.test/live/u/p/5.ts'); // client-supplied url ignored
    assert.equal(cc.calls[0][1], `http://lan.test:${port}/cast/${'t'.repeat(48)}/stream.m3u8`); // TV gets nodecast's stream
    res = await post('/play', { deviceId: device.id, sourceId: 1, streamId: '77', type: 'movie', container: 'mkv' });
    assert.equal(prepared[1].providerUrl, 'http://panel.test/movie/u/p/77.mkv');

    assert.equal((await post('/play', { deviceId: device.id, sourceId: 1, streamId: '5', type: 'radio' })).status, 400);
    assert.equal((await post('/play', { deviceId: 'nope', sourceId: 1, streamId: '5', type: 'live' })).status, 404);
    assert.equal((await post('/play', { deviceId: device.id, sourceId: 99, streamId: '5', type: 'live' })).status, 404);
    assert.equal((await fetch(`${base}/status?deviceId=${encodeURIComponent(device.id)}`)).status, 200);
    assert.equal((await post('/control', { deviceId: device.id, action: 'pause' })).status, 200);
    assert.equal((await post('/control', { deviceId: device.id, action: 'stop' })).status, 200);
    assert.ok(released.includes(device.id), 'stopping releases the stream');
});

test('TV stream links are token-gated with open CORS', async t => {
    const express = require('express');
    const app = express();
    app.use('/cast', require('../server/routes/castStream'));
    const server = app.listen(0);
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}/cast`;
    const res = await fetch(`${base}/${'0'.repeat(48)}/stream.m3u8`);
    assert.equal(res.status, 404); // unknown token
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal((await fetch(`${base}/short/stream.m3u8`)).status, 404);
    assert.equal((await fetch(`${base}/${'0'.repeat(48)}/stream.m3u8`, { method: 'OPTIONS' })).status, 204);
});

test('CastControl describes what each player is showing', () => {
    assert.deepEqual(CastControl.describeMedia('live', { currentChannel: { sourceId: 2, streamId: 9, name: 'News', tvgLogo: 'http://l' } }),
        { sourceId: 2, streamId: '9', type: 'live', title: 'News', poster: 'http://l' });
    assert.equal(CastControl.describeMedia('live', { currentChannel: null }), null);
    assert.equal(CastControl.describeMedia('vod', { content: { id: 3, type: 'movie', sourceId: 2, containerExtension: 'mp4', title: 'M' } }).type, 'movie');
    assert.equal(CastControl.describeMedia('vod', { content: { id: 4, type: 'series', sourceId: 2 } }).type, 'series');
    assert.equal(CastControl.describeMedia('vod', { content: { id: 'c', type: 'catchup' } }), null);
});

test('the cast screen explains what the TV is doing', () => {
    const d = (state, ctx, idleReason) => CastControl.describeStatus({ state, idleReason }, ctx);
    assert.equal(d('BUFFERING', { seenPlaying: false }).text, 'Starting on TV…');
    assert.equal(d('BUFFERING', { seenPlaying: true }).text, 'Buffering…');
    assert.deepEqual(d('PLAYING', {}), { text: 'Playing on TV', playing: true });
    assert.equal(d('PAUSED', {}).playing, false);
    assert.equal(d('IDLE', { elapsedMs: 2000 }).text, 'Starting on TV…'); // receiver still loading
    assert.equal(d('IDLE', { elapsedMs: 2000 }, 'ERROR').failed, true);
    assert.equal(d('IDLE', { seenPlaying: true }).ended, true); // stopped from the TV remote
    assert.equal(d('IDLE', { elapsedMs: 40000 }).ended, true);
});

test('a TV that errors or never answers cannot crash or hang the server', async () => {
    const tv = new EventEmitter();
    Object.assign(tv, { name: 'Smart-TV-Pro-2dc30fa4557529dfcf9a34ace268fad1', host: 'tv-id.local', calls: [] });
    tv.play = (url, opts, cb) => { tv.calls.push(tv.host); tv.emit('error', Object.assign(new Error('getaddrinfo ENOTFOUND tv-id.local'), { code: 'ENOTFOUND' })); }; // never calls back
    tv.stop = () => {};
    let lookups = 0;
    const m = new CastManager({ chromecast: () => fakeBrowser([tv]) }, {
        lookup: async () => { lookups++; if (lookups > 1) throw new Error('ENOTFOUND'); return { address: '192.168.0.170' }; }
    });
    const [device] = m.list();
    assert.equal(device.host, 'tv-id.local');
    // 'error' events are handled (an unhandled one would throw here and crash the process)
    assert.doesNotThrow(() => tv.emit('error', new Error('boom')));

    const realSetTimeout = global.setTimeout;
    global.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, Math.min(ms, 20), ...rest); // fast-forward the time limits
    try {
        await assert.rejects(m.play(device.id, { url: 'http://x/1.m3u8', live: true }), /didn't respond/);
        assert.equal(tv.calls[0], '192.168.0.170'); // connected by IP, not the flaky .local name
        await assert.rejects(m.play(device.id, { url: 'http://x/1.m3u8', live: true }), /didn't respond/);
        assert.equal(tv.calls[1], '192.168.0.170'); // second lookup failed: last good IP reused
        await assert.rejects(m.control(device.id, 'stop'), /didn't respond/);
        assert.equal(m.list()[0].id, device.id); // id stable after the host swap
    } finally {
        global.setTimeout = realSetTimeout;
        m.stopDiscovery();
    }
});

test('a TV that was never resolved reports itself unreachable', async () => {
    const tv = fakePlayer('Bedroom', 'bedroom.local');
    const m = new CastManager({ chromecast: () => fakeBrowser([tv]) }, { lookup: async () => { throw new Error('ENOTFOUND'); } });
    const [device] = m.list();
    await assert.rejects(m.play(device.id, { url: 'http://x/1.m3u8' }), /isn't reachable/);
    assert.equal(tv.calls.length, 0);
    m.stopDiscovery();
});
