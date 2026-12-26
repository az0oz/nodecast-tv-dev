const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { browserSource, clientModule } = require('./helpers/client');

/** Loads browser modules into a sandbox and returns it. */
function load(files, extra = {}) {
    const window = { app: null, dispatchEvent() {}, location: { protocol: 'http:', origin: 'http://app' } };
    const context = {
        window, setTimeout, clearTimeout, URLSearchParams, Intl,
        console: { log() {}, warn() {}, error() {} },
        CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
        document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, activeElement: null },
        API: {}, Icons: new Proxy({}, { get: (_, name) => `<svg data-icon="${String(name)}">` }),
        ...extra
    };
    for (const f of files) vm.runInNewContext(browserSource(f), context);
    return context;
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('Back and Forward do not add browser history entries', () => {
    const calls = [];
    const c = load(['core/App.js'], { history: { pushState: (s) => calls.push(['push', s.page]), replaceState: (s) => calls.push(['replace', s.page]) }, MiniPlayer: { update() {} } });
    const app = Object.create(c.window.App ? c.window.App.prototype : c.App.prototype);
    Object.assign(app, { pages: { home: {}, live: {} }, currentPage: 'home' });
    app.navigateTo('live');
    assert.deepEqual(calls, [['push', 'live']]);
    app.navigateTo('home', false, { fromHistory: true });
    assert.equal(calls.length, 1);
    assert.equal(app.currentPage, 'home');
    assert.equal(app.previousPage, 'live');
});

test('fast zapping plays only the last chosen channel, whatever order the links arrive in', async () => {
    const links = { 1: deferred(), 2: deferred() };
    const played = [];
    const c = load(['components/ChannelList.js'], { API: { proxy: { xtream: { getStreamUrl: (s, id) => links[id].promise } } } });
    c.window.app = { player: { settings: {}, play: (ch) => played.push(ch.name) } };
    const list = Object.create(c.window.ChannelList.prototype);
    Object.assign(list, {
        channels: [1, 2].map(n => ({ id: `c${n}`, name: `Ch ${n}`, sourceId: 1, sourceType: 'xtream', streamId: n })),
        renderedChannels: [], container: { querySelector: () => null, querySelectorAll: () => [] }
    });
    const first = list.selectChannel({ channelId: 'c1' }), second = list.selectChannel({ channelId: 'c2' });
    links[2].resolve({ url: 'http://x/2' });
    await second;
    links[1].resolve({ url: 'http://x/1' });
    await first;
    assert.deepEqual(played, ['Ch 2']);
});

test('one failing source does not hide the channels of the others', async () => {
    const c = load(['components/ChannelList.js'], { API: { proxy: { xtream: {
        liveCategories: async () => [{ category_id: 5, category_name: 'News' }],
        liveStreams: async (id) => { if (id === 1) throw new Error('down'); return [{ stream_id: 9, name: 'Nine', category_id: '5' }]; }
    } } } });
    const list = Object.create(c.window.ChannelList.prototype);
    Object.assign(list, {
        sources: [{ id: 1, type: 'xtream', enabled: true }, { id: 2, type: 'xtream', enabled: true }],
        sourceSelect: { value: '' }, container: {}, render() {}, loadHiddenItems: async () => {}, loadFavorites: async () => {}
    });
    await list.loadChannels();
    assert.deepEqual(Array.from(list.channels, ch => [ch.id, ch.groupTitle]), [['xtream_2_9', 'News']]);
});

test('channel rows escape provider text', () => {
    const c = load(['components/ChannelList.js']);
    const list = Object.create(c.window.ChannelList.prototype);
    Object.assign(list, { isHidden: () => false, isFavorite: () => false, getProgramInfo: () => '<img src=x onerror=1>' });
    const html = list.channelItemHtml({ id: 'a"b', name: '<b>X</b>', sourceId: 1, tvgLogo: 'http://l/"onerror="1', _renderGroup: 'A "B"', _renderId: 'r' });
    assert.ok(!html.includes('<b>X'));
    assert.ok(!html.includes('<img src=x'));
    assert.ok(!html.includes('"onerror="1'));
    assert.match(html, /data-render-group="A &quot;B&quot;"/);
});

test('live player keys only work on the Live TV page', () => {
    const c = load(['player/LivePlayer.js']);
    const player = Object.create(c.window.LivePlayer.prototype);
    let zaps = 0;
    Object.assign(player, { channelUp: () => zaps++, channelDown: () => zaps++, settings: { arrowKeysChangeChannel: true }, video: { paused: true } });
    const press = (key) => player.handleKeyboard({ key, preventDefault() {}, target: {} });
    c.window.app = { currentPage: 'movies' };
    press('PageUp');
    assert.equal(zaps, 0);
    c.window.app.currentPage = 'live';
    press('PageUp');
    assert.equal(zaps, 1);
});

test('saving player settings sends only what changed', async () => {
    const sent = [];
    const c = load(['player/LivePlayer.js'], { API: { settings: { update: async (s) => { sent.push({ ...s }); } } } });
    const player = Object.create(c.window.LivePlayer.prototype);
    Object.assign(player, { savedSettings: { lastVolume: 50, quality: 'high' }, settings: { lastVolume: 70, quality: 'high' } });
    await player.saveChangedSettings();
    await player.saveChangedSettings();
    assert.deepEqual(sent, [{ lastVolume: 70 }]);
});

test('guide rows with overlapping programmes never exceed the row or go negative', () => {
    const c = load(['components/EpgGuide.js']);
    const guide = Object.create(c.window.EpgGuide.prototype);
    Object.assign(guide, { pixelsPerHour: 100 });
    const at = (h) => new Date(Date.UTC(2026, 0, 1, h));
    const html = guide.renderProgrammes([
        { start: at(0).toISOString(), stop: at(2).toISOString(), title: 'A "quoted" <b>' },
        { start: at(1).toISOString(), stop: at(2).toISOString(), title: 'inside' },
        { start: at(1).toISOString(), stop: at(3).toISOString(), title: 'C' }
    ], at(0), at(4), 100);
    const widths = [...html.matchAll(/width: (-?[\d.]+)px/g)].map(m => Number(m[1]));
    assert.ok(widths.every(w => w > 0), String(widths));
    assert.ok(!html.includes('inside'));
    assert.ok(!html.includes('<b>'));
});

test('a movie category of one source does not load the full list of the others', async () => {
    const asked = [];
    const c = load(['pages/MoviesPage.js'], { VodDuration: {}, API: { proxy: { xtream: { vodStreams: async (id, cat) => { asked.push([id, cat]); return [{ stream_id: 1 }]; } } } } });
    const page = Object.create(c.window.MoviesPage.prototype);
    Object.assign(page, { container: {}, sources: [{ id: 2 }, { id: 3 }], sourceSelect: { value: '' }, categorySelect: { value: '3:77' }, hiddenCategoryIds: new Set(), filterAndRender() {} });
    await page.loadMovies();
    assert.deepEqual(asked, [[3, '77']]);
    assert.equal(page.movies.length, 1);
});

test('a finished sync is noticed once', () => {
    const { SourceManager } = clientModule('components/SourceManager.js');
    const m = Object.create(SourceManager.prototype);
    m.lastSyncs = new Map();
    const row = (status, last_sync) => [{ source_id: 2, type: 'all', status, last_sync }];
    assert.equal(m.trackFinishedSyncs(row('success', 1)), false);
    assert.equal(m.trackFinishedSyncs(row('syncing', 1)), false);
    assert.equal(m.syncing, true);
    assert.equal(m.trackFinishedSyncs(row('success', 2)), true);
    assert.equal(m.trackFinishedSyncs(row('success', 2)), false);
});

test('Multiview asks for the PIN before a locked channel', async () => {
    const { Parental } = clientModule('components/Parental.js');
    const played = [];
    const app = { currentPage: 'multiview', player: { play() {} }, pages: { watch: { play() {} }, multiview: { tiles: [{}], saveLayout() {}, playInTile: async (i, ch) => { played.push(ch.name); } } } };
    const original = { refresh: Parental.refreshSettings, prompt: Parental.promptForPin, render: Parental.renderSettings };
    global.sessionStorage = { getItem: () => null };
    Parental.state = { enabled: true, keywords: 'adult' };
    Parental.refreshSettings = async () => Parental.state;
    Parental.promptForPin = async () => false;
    Parental.renderSettings = () => {};
    try {
        Parental.install(app);
        await app.pages.multiview.playInTile(0, { name: 'Adult TV' });
        await app.pages.multiview.playInTile(0, { name: 'News' });
        assert.deepEqual(played, ['News']);
    } finally {
        Object.assign(Parental, { refreshSettings: original.refresh, promptForPin: original.prompt, renderSettings: original.render });
        delete global.sessionStorage;
    }
});

test('a remuxed channel the browser cannot decode is played once more with converted audio', async () => {
    const c = load(['player/LivePlayer.js']);
    const player = Object.create(c.window.LivePlayer.prototype);
    const sessions = [], errors = [];
    Object.assign(player, {
        playbackGeneration: 3, remux: { streamUrl: 'http://x/1.ts', info: { video: 'h264', audio: 'aac' }, channel: {}, generation: 3 },
        video: { removeAttribute() { sessions.push('released'); }, load() {} },
        updateTranscodeStatus() {}, playHls(url) { this.playing = url; }, showError: (m) => errors.push(m),
        startTranscodeSession: async (url, o) => { sessions.push(o.videoMode); return '/session.m3u8'; }
    });
    await player.onRemuxError();
    assert.deepEqual(sessions, ['released', 'copy']);
    assert.equal(player.playing, '/session.m3u8');
    await player.onRemuxError();
    assert.equal(errors.length, 1, 'a second failure is shown instead of retried forever');
});
