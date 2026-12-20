const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const PlayerCore = require('../public/js/components/PlayerCore');

test('quality labels and speed cycling', () => {
    assert.equal(PlayerCore.qualityLabel(2160), '4K');
    assert.equal(PlayerCore.qualityLabel(1080), '1080p');
    assert.equal(PlayerCore.qualityLabel(360), '360p');
    assert.equal(PlayerCore.qualityLabel(0), null);
    assert.equal(PlayerCore.nextSpeed(1), 1.25);
    assert.equal(PlayerCore.nextSpeed(2), 0.5);
    assert.equal(PlayerCore.nextSpeed(3), 0.5); // unknown rate restarts the cycle
});

test('collectStats reads video and hls.js state', () => {
    const video = {
        videoWidth: 1920, videoHeight: 1080, currentTime: 10, currentSrc: 'blob:x',
        getVideoPlaybackQuality: () => ({ droppedVideoFrames: 3, totalVideoFrames: 900 }),
        buffered: { length: 1, start: () => 5, end: () => 14.5 }
    };
    const hls = { currentLevel: 0, levels: [{ bitrate: 4500000, videoCodec: 'avc1.640028', audioCodec: 'mp4a.40.2' }], bandwidthEstimate: 12e6, latency: 6.2 };
    const s = PlayerCore.collectStats(video, hls);
    assert.equal(s.resolution, '1920×1080');
    assert.equal(s.droppedFrames, '3 / 900');
    assert.equal(s.buffer, '4.5 s');
    assert.equal(s.bitrate, '4.50 Mbps');
    assert.equal(s.codecs, 'avc1.640028, mp4a.40.2');
    assert.equal(s.bandwidth, '12.0 Mbps');
    assert.equal(s.latency, '6.2 s');
    assert.equal(PlayerCore.collectStats({ ...video, buffered: null }, null).engine, 'native');
});

test('players delegate PiP and quality labels to PlayerCore', () => {
    for (const file of ['components/VideoPlayer.js', 'pages/WatchPage.js']) {
        const src = fs.readFileSync(path.join(__dirname, '../public/js', file), 'utf8');
        assert.match(src, /return PlayerCore\.togglePictureInPicture\(this\.video\)/, file);
        assert.match(src, /return PlayerCore\.qualityLabel\(height\)/, file);
    }
});

test('channel number maps to 1-based position in the visible list', () => {
    const window = {};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/components/VideoPlayer.js'), 'utf8'), { window, console });
    const { VideoPlayer } = window;
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    assert.equal(VideoPlayer.channelForNumber(list, 1).id, 'a');
    assert.equal(VideoPlayer.channelForNumber(list, 3).id, 'c');
    assert.equal(VideoPlayer.channelForNumber(list, 0), null);
    assert.equal(VideoPlayer.channelForNumber(list, 4), null);
    assert.equal(VideoPlayer.channelForNumber(list, NaN), null);
});
