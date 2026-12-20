const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { browserSource, clientModule, clientFile } = require('./helpers/client');
const MultiviewPage = clientModule('pages/MultiviewPage.js').MultiviewPage;
const TilePlayer = clientModule('player/TilePlayer.js').TilePlayer;

test('saved multiview state is validated and trimmed to the layout', () => {
    assert.deepEqual(MultiviewPage.parseSaved(null), { layout: 4, channels: [], audioMode: 'focus', orientation: 'side' });
    assert.deepEqual(MultiviewPage.parseSaved('not json'), { layout: 4, channels: [], audioMode: 'focus', orientation: 'side' });
    const saved = MultiviewPage.parseSaved(JSON.stringify({
        layout: 2,
        audioMode: 'all',
        orientation: 'stacked',
        channels: [{ sourceId: 2, streamId: 5, name: 'A' }, null, { sourceId: 3, streamId: 6, name: 'C' }]
    }));
    assert.equal(saved.layout, 2);
    assert.equal(saved.audioMode, 'all');
    assert.equal(saved.orientation, 'stacked');
    assert.equal(MultiviewPage.parseSaved(JSON.stringify({ orientation: 'diagonal' })).orientation, 'side');
    assert.deepEqual(saved.channels, [{ sourceId: 2, streamId: '5', name: 'A', icon: null }, null]);
    assert.equal(MultiviewPage.parseSaved(JSON.stringify({ layout: 9, audioMode: 'loud' })).layout, 4);
    assert.equal(MultiviewPage.parseSaved(JSON.stringify({ audioMode: 'loud' })).audioMode, 'focus');
    assert.deepEqual(MultiviewPage.parseSaved(JSON.stringify({ layout: 4, channels: [{ name: 'no ids' }] })).channels, [null]);
});

test('moving a tile swaps places without restarting any stream, and focus follows the tile', () => {
    const page = new MultiviewPage({});
    const tile = (name) => ({ name, player: { stop: () => { throw new Error(name + ' restarted'); }, play: () => { throw new Error(name + ' restarted'); } } });
    const [a, b, c] = [tile('A'), tile('B'), tile('C')];
    page.tiles = [a, b, c];
    page.focused = 0;
    let saves = 0;
    page.applyArrangement = () => {};
    page.applyAudio = () => {};
    page.saveLayout = () => { saves++; };

    page.moveTile(0, 1);
    assert.deepEqual(page.tiles.map(t => t.name), ['B', 'A', 'C']);
    assert.equal(page.focused, 1, 'focus stays on tile A');
    page.moveTile(1, 2);
    assert.deepEqual(page.tiles.map(t => t.name), ['B', 'C', 'A']);
    page.moveTile(2, 3); // past the end: nothing happens
    page.moveTile(0, -1);
    assert.deepEqual(page.tiles.map(t => t.name), ['B', 'C', 'A']);
    assert.equal(saves, 2);
});

test('audio: focused tile only, or every unmuted tile together', () => {
    const tiles = [
        { channel: {}, muted: false },
        { channel: {}, muted: false },
        { channel: {}, muted: true },
        { channel: null, muted: false }
    ];
    assert.deepEqual(MultiviewPage.audible('focus', 1, tiles), [false, true, false, false]);
    assert.deepEqual(MultiviewPage.audible('all', 1, tiles), [true, true, false, false]);
    assert.deepEqual(MultiviewPage.audible('focus', 2, tiles), [false, false, false, false]); // focused but muted
});

test('tiles use the main player pipeline: transcode HEVC/AC3, remux raw TS, else direct', () => {
    assert.deepEqual(TilePlayer.choosePlaybackMode({ video: 'hevc', audio: 'aac', needsTranscode: true }), { mode: 'transcode', videoMode: 'encode' });
    assert.deepEqual(TilePlayer.choosePlaybackMode({ video: 'h264', audio: 'ac3', needsTranscode: true }), { mode: 'transcode', videoMode: 'copy' });
    assert.deepEqual(TilePlayer.choosePlaybackMode({ video: 'h264', needsRemux: true }), { mode: 'remux' });
    assert.deepEqual(TilePlayer.choosePlaybackMode({ video: 'h264', compatible: true }), { mode: 'direct' });
    assert.deepEqual(TilePlayer.choosePlaybackMode(null), { mode: 'direct' }); // probe failed
    assert.deepEqual(TilePlayer.choosePlaybackMode(null, { forceVideoTranscode: true }), { mode: 'transcode', videoMode: 'encode' });
    assert.deepEqual(TilePlayer.choosePlaybackMode({ video: 'h264' }, { forceRemux: true }), { mode: 'remux' });
    assert.deepEqual(TilePlayer.statusFor({ mode: 'transcode', videoMode: 'encode' }), ['transcoding', 'Transcoding (Video)']);
    assert.deepEqual(TilePlayer.statusFor({ mode: 'direct' }), ['direct', 'Direct']);
    assert.match(TilePlayer.refusal({ error: 'Server returned 403 Forbidden (access denied)' }), /refused \(403\)/);
    assert.equal(TilePlayer.refusal({ error: 'Connection timed out' }), null);
    assert.equal(TilePlayer.refusal({ video: 'h264' }), null);
    assert.equal(TilePlayer.remuxUrl('http://p/1.ts', { audioCodecs: ['aac', 'ac3'] }, 2),
        '/api/remux?url=http%3A%2F%2Fp%2F1.ts&audioCodecs=aac%2Cac3&program=2');
});

test('a source is never asked for more streams than its plan allows', () => {
    const limits = [{ id: 2, name: 'Falcon', maxConnections: 1 }, { id: 3, name: 'Smarters', maxConnections: 2 }, { id: 9, name: 'Unknown', maxConnections: null }];
    const tiles = [{ channel: { sourceId: 2 } }, { channel: null }, { channel: { sourceId: 3 } }, { channel: null }];
    assert.match(MultiviewPage.limitMessage(tiles, 1, { sourceId: 2 }, limits), /Falcon allows 1 stream at a time \(in use by tile 1\)/);
    assert.equal(MultiviewPage.limitMessage(tiles, 0, { sourceId: 2 }, limits), null); // replacing the tile's own channel
    assert.equal(MultiviewPage.limitMessage(tiles, 1, { sourceId: 3 }, limits), null); // 1 of 2 used
    assert.equal(MultiviewPage.limitMessage(tiles, 1, { sourceId: 9 }, limits), null); // unknown limit: allow
    assert.equal(MultiviewPage.limitMessage(tiles, 1, { sourceId: 2 }, []), null); // limits not loaded yet
    const idle = [{ channel: { sourceId: 2 }, player: { stopped: true } }, { channel: null }];
    assert.equal(MultiviewPage.limitMessage(idle, 1, { sourceId: 2 }, limits), null); // a blocked/failed tile holds no connection
});

test('provider refusals are reported immediately; other non-fatal errors stay quiet', () => {
    assert.match(TilePlayer.errorMessage({ fatal: false, response: { code: 404 } }), /connection limit/);
    assert.match(TilePlayer.errorMessage({ fatal: true, response: { code: 458 } }), /refused \(458\)/);
    assert.equal(TilePlayer.errorMessage({ fatal: false, details: 'bufferStalledError' }), '');
    assert.equal(TilePlayer.errorMessage({ fatal: true, response: { code: 500 } }), 'Stream error 500');
    assert.equal(TilePlayer.errorMessage({ fatal: true }), 'Stream error');
    // nodecast's own transcode segments are not provider refusals
    assert.equal(TilePlayer.errorMessage({ fatal: false, response: { code: 404 }, frag: { url: 'http://localhost/api/transcode/abc/seg5.ts' } }), '');
    assert.match(TilePlayer.errorMessage({ fatal: true, response: { code: 404 }, frag: { url: 'http://localhost/api/transcode/abc/seg5.ts' } }), /press Play to retry/);
});

test('tile markup carries the main player controls', () => {
    const html = MultiviewPage.tileHtml();
    for (const cls of ['watch-overlay', 'watch-top-bar', 'transcode-status', 'watch-bottom-bar', 'watch-btn-lg', 'watch-volume', 'mv-mute', 'mv-pip', 'mv-fullscreen']) {
        assert.ok(html.includes(cls), cls);
    }
    assert.ok(!html.includes('mv-stop'), 'tiles have no Stop button (✕ ends the stream)');
});

test('multiview page is registered with a nav link and its modules', () => {
    const html = fs.readFileSync(clientFile('index.html'), 'utf8');
    const app = browserSource('core/App.js');
    assert.match(html, /data-page="multiview"/);
    const tile = fs.readFileSync(clientFile('player/TilePlayer.js'), 'utf8');
    assert.match(tile, /import \{ PlaybackProbe \} from '.\/PlaybackProbe.js'/);
    assert.match(tile, /import \{ PlaybackSessions \} from '.\/PlaybackSessions.js'/);
    assert.match(fs.readFileSync(clientFile('core/App.js'), 'utf8'), /import \{ MultiviewPage \} from '..\/pages\/MultiviewPage.js'/);
    assert.match(html, /<script type="module" src="\/src\/main.js">/);
    assert.match(app, /this\.pages\.multiview = new MultiviewPage\(this\)/);
});
