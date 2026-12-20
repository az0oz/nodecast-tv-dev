const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const MultiviewPage = require('../public/js/pages/MultiviewPage');
const TilePlayer = require('../public/js/components/TilePlayer');

test('saved multiview state is validated and trimmed to the layout', () => {
    assert.deepEqual(MultiviewPage.parseSaved(null), { layout: 4, channels: [], audioMode: 'focus' });
    assert.deepEqual(MultiviewPage.parseSaved('not json'), { layout: 4, channels: [], audioMode: 'focus' });
    const saved = MultiviewPage.parseSaved(JSON.stringify({
        layout: 2,
        audioMode: 'all',
        channels: [{ sourceId: 2, streamId: 5, name: 'A' }, null, { sourceId: 3, streamId: 6, name: 'C' }]
    }));
    assert.equal(saved.layout, 2);
    assert.equal(saved.audioMode, 'all');
    assert.deepEqual(saved.channels, [{ sourceId: 2, streamId: '5', name: 'A', icon: null }, null]);
    assert.equal(MultiviewPage.parseSaved(JSON.stringify({ layout: 9, audioMode: 'loud' })).layout, 4);
    assert.equal(MultiviewPage.parseSaved(JSON.stringify({ audioMode: 'loud' })).audioMode, 'focus');
    assert.deepEqual(MultiviewPage.parseSaved(JSON.stringify({ layout: 4, channels: [{ name: 'no ids' }] })).channels, [null]);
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
    assert.deepEqual(TilePlayer.plan({ video: 'hevc', audio: 'aac', needsTranscode: true }), { mode: 'transcode', videoMode: 'encode' });
    assert.deepEqual(TilePlayer.plan({ video: 'h264', audio: 'ac3', needsTranscode: true }), { mode: 'transcode', videoMode: 'copy' });
    assert.deepEqual(TilePlayer.plan({ video: 'h264', needsRemux: true }), { mode: 'remux' });
    assert.deepEqual(TilePlayer.plan({ video: 'h264', compatible: true }), { mode: 'direct' });
    assert.deepEqual(TilePlayer.plan(null), { mode: 'direct' }); // probe failed
    assert.deepEqual(TilePlayer.plan(null, { forceVideoTranscode: true }), { mode: 'transcode', videoMode: 'encode' });
    assert.deepEqual(TilePlayer.plan({ video: 'h264' }, { forceRemux: true }), { mode: 'remux' });
    assert.deepEqual(TilePlayer.statusFor({ mode: 'transcode', videoMode: 'encode' }), ['transcoding', 'Transcoding (Video)']);
    assert.deepEqual(TilePlayer.statusFor({ mode: 'direct' }), ['direct', 'Direct']);
    assert.match(TilePlayer.refusal({ error: 'Server returned 403 Forbidden (access denied)' }), /refused \(403\)/);
    assert.equal(TilePlayer.refusal({ error: 'Connection timed out' }), null);
    assert.equal(TilePlayer.refusal({ video: 'h264' }), null);
    assert.equal(TilePlayer.remuxUrl('http://p/1.ts', { audioCodecs: ['aac', 'ac3'] }, 2),
        '/api/remux?url=http%3A%2F%2Fp%2F1.ts&audioCodecs=aac%2Cac3&program=2');
});

test('provider refusals are reported immediately; other non-fatal errors stay quiet', () => {
    assert.match(MultiviewPage.errorMessage({ fatal: false, response: { code: 404 } }), /connection limit/);
    assert.match(MultiviewPage.errorMessage({ fatal: true, response: { code: 458 } }), /refused \(458\)/);
    assert.equal(MultiviewPage.errorMessage({ fatal: false, details: 'bufferStalledError' }), '');
    assert.equal(MultiviewPage.errorMessage({ fatal: true, response: { code: 500 } }), 'Stream error 500');
    assert.equal(MultiviewPage.errorMessage({ fatal: true }), 'Stream error');
});

test('tile markup carries the main player controls', () => {
    const html = MultiviewPage.tileHtml();
    for (const cls of ['watch-overlay', 'watch-top-bar', 'transcode-status', 'watch-bottom-bar', 'watch-btn-lg', 'watch-volume', 'mv-mute', 'mv-pip', 'mv-fullscreen', 'mv-stop']) {
        assert.ok(html.includes(cls), cls);
    }
});

test('multiview page is registered with a nav link and scripts in order', () => {
    const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const app = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
    assert.match(html, /data-page="multiview"/);
    const idx = (s) => html.indexOf(s);
    assert.ok(idx('PlaybackProbe.js') < idx('TilePlayer.js') && idx('PlaybackSessions.js') < idx('TilePlayer.js'));
    assert.ok(idx('TilePlayer.js') < idx('/js/pages/MultiviewPage.js'));
    assert.match(app, /this\.pages\.multiview = new MultiviewPage\(this\)/);
});
