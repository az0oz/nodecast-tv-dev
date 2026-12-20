const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { browserSource } = require('./helpers/client');

test('switching channels names the new channel before its stream link is fetched', async () => {
    const events = [];
    const classes = new Set(['hidden']);
    const nowPlaying = { classList: { add: c => classes.add(c), remove: c => classes.delete(c) } };
    const window = {
        dispatchEvent: (e) => events.push(`event:${e.type}:${e.detail.name}`),
        app: null
    };
    const context = {
        window, console, setTimeout: () => 0, clearTimeout: () => {},
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
        document: { getElementById: () => null, querySelectorAll: () => [] },
        API: { proxy: { xtream: { getStreamUrl: async () => { events.push('fetch-stream-url'); return { url: 'http://x/1.m3u8' }; } } } }
    };
    vm.runInNewContext(browserSource('player/LivePlayer.js'), context);
    vm.runInNewContext(browserSource('components/ChannelList.js'), context);

    const player = Object.create(window.LivePlayer.prototype);
    Object.assign(player, {
        settings: { overlayDuration: 5 },
        nowPlaying,
        updateNowPlaying: (ch) => events.push(`name:${ch.name}`),
        play: (ch) => events.push(`play:${ch.name}`)
    });
    window.app = { player };

    const list = Object.create(window.ChannelList.prototype);
    Object.assign(list, {
        channels: [{ id: '7', name: 'beIN Sports 2', sourceId: 1, sourceType: 'xtream', streamId: 7 }],
        container: { querySelector: () => null, querySelectorAll: () => [] },
        renderedChannels: []
    });

    await list.selectChannel({ channelId: '7' });
    assert.deepEqual(events.slice(0, 3), ['name:beIN Sports 2', 'event:channelChanged:beIN Sports 2', 'fetch-stream-url']);
    assert.equal(events.at(-1), 'play:beIN Sports 2');
    assert.ok(!classes.has('hidden'), 'now-playing overlay is shown');
});
