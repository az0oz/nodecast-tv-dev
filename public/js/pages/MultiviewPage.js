/**
 * MultiviewPage - watch 2 or 4 live channels at once.
 * Each tile has its own hls.js instance through the stream proxy; audio follows the focused tile.
 * Note: every tile is a separate provider connection (many plans allow only 1-2).
 */
class MultiviewPage {
    static LAYOUTS = [2, 4];
    static STORAGE_KEY = 'nodecast_multiview';

    constructor(app) {
        this.app = app;
        this.layout = 4;
        this.tiles = []; // { channel, hls, video, el }
        this.focused = 0;
        this.root = null;
    }

    /** Load saved layout/channels; tolerate junk. Pure for tests. */
    static parseSaved(raw) {
        try {
            const data = JSON.parse(raw || '{}');
            const layout = MultiviewPage.LAYOUTS.includes(data.layout) ? data.layout : 4;
            const channels = Array.isArray(data.channels) ? data.channels.slice(0, layout).map(c =>
                c && c.sourceId && c.streamId ? { sourceId: c.sourceId, streamId: String(c.streamId), name: String(c.name || ''), icon: c.icon || null } : null) : [];
            return { layout, channels };
        } catch {
            return { layout: 4, channels: [] };
        }
    }

    /** Tile status text for an hls.js error (shown as soon as the provider refuses). Pure for tests. */
    static errorMessage(data) {
        const code = data?.response?.code;
        if ([401, 403, 404, 406, 429, 458, 509].includes(code)) {
            return `Provider refused (${code}) - connection limit reached?`;
        }
        return data?.fatal ? (code ? `Stream error ${code}` : 'Stream error') : '';
    }

    ensureDom() {
        if (this.root) return;
        const page = document.createElement('div');
        page.id = 'page-multiview';
        page.className = 'page';
        page.innerHTML = `
            <div class="mv-toolbar">
                <h2>Multiview</h2>
                <div class="mv-layouts">
                    ${MultiviewPage.LAYOUTS.map(n => `<button class="btn btn-sm btn-ghost" data-layout="${n}">${n} screens</button>`).join('')}
                </div>
                <span class="hint mv-hint">Click a tile for its sound · each tile uses one provider connection</span>
            </div>
            <div class="mv-grid" id="mv-grid"></div>`;
        document.querySelector('.main-content').appendChild(page);
        this.root = page;
        page.querySelectorAll('[data-layout]').forEach(b => b.addEventListener('click', () => this.setLayout(Number(b.dataset.layout))));
    }

    async show() {
        this.ensureDom();
        this.root.classList.add('active'); // created lazily, after navigateTo toggled pages
        this.app.player?.stop?.(); // free the provider connection used by Live TV
        const saved = MultiviewPage.parseSaved(localStorage.getItem(MultiviewPage.STORAGE_KEY));
        this.layout = saved.layout;
        this.render();
        saved.channels.forEach((ch, i) => { if (ch) this.playInTile(i, ch); });
    }

    hide() {
        this.tiles.forEach((_, i) => this.stopTile(i));
    }

    save() {
        localStorage.setItem(MultiviewPage.STORAGE_KEY, JSON.stringify({
            layout: this.layout,
            channels: this.tiles.map(t => t.channel || null)
        }));
    }

    setLayout(n) {
        const channels = this.tiles.map(t => t.channel);
        this.tiles.forEach((_, i) => this.stopTile(i));
        this.layout = n;
        this.render();
        channels.slice(0, n).forEach((ch, i) => { if (ch) this.playInTile(i, ch); });
        this.save();
    }

    render() {
        const grid = this.root.querySelector('#mv-grid');
        grid.dataset.layout = this.layout;
        this.root.querySelectorAll('[data-layout]').forEach(b => b.classList.toggle('active', Number(b.dataset.layout) === this.layout));
        grid.innerHTML = '';
        this.tiles = [];
        for (let i = 0; i < this.layout; i++) {
            const el = document.createElement('div');
            el.className = 'mv-tile';
            el.innerHTML = `
                <video playsinline muted></video>
                <div class="mv-empty"><button class="btn btn-primary btn-sm mv-add">+ Add channel</button></div>
                <div class="mv-label"><span class="mv-name"></span>
                    <button class="mv-icon mv-change" title="Change channel">⇄</button>
                    <button class="mv-icon mv-close" title="Remove">✕</button></div>
                <div class="mv-status"></div>`;
            el.addEventListener('click', () => this.focus(i));
            el.querySelector('.mv-add').addEventListener('click', (e) => { e.stopPropagation(); this.pick(i); });
            el.querySelector('.mv-change').addEventListener('click', (e) => { e.stopPropagation(); this.pick(i); });
            el.querySelector('.mv-close').addEventListener('click', (e) => { e.stopPropagation(); this.stopTile(i); this.tiles[i].channel = null; this.updateTile(i); this.save(); });
            grid.appendChild(el);
            this.tiles.push({ el, video: el.querySelector('video'), hls: null, channel: null });
            this.updateTile(i);
        }
        this.focus(Math.min(this.focused, this.layout - 1));
    }

    updateTile(i, status = '') {
        const t = this.tiles[i];
        t.el.classList.toggle('empty', !t.channel);
        t.el.querySelector('.mv-name').textContent = t.channel?.name || '';
        t.el.querySelector('.mv-status').textContent = status;
    }

    focus(i) {
        this.focused = i;
        this.tiles.forEach((t, idx) => {
            t.el.classList.toggle('focused', idx === i);
            t.video.muted = idx !== i;
        });
    }

    async pick(i) {
        const modal = document.getElementById('modal');
        document.getElementById('modal-title').textContent = 'Add channel';
        const body = document.getElementById('modal-body');
        body.innerHTML = '<input class="form-input mv-search" type="search" placeholder="Search channels…" autocomplete="off"><div class="mv-results"></div>';
        document.getElementById('modal-footer').innerHTML = '<button class="btn btn-secondary" id="modal-close">Close</button>';
        modal.classList.add('active');
        const close = () => modal.classList.remove('active');
        document.getElementById('modal-close').onclick = close;
        modal.querySelector('.modal-close').onclick = close;
        const input = body.querySelector('.mv-search');
        const results = body.querySelector('.mv-results');
        let timer;
        let requestId = 0;
        input.addEventListener('input', () => {
            clearTimeout(timer);
            timer = setTimeout(async () => {
                const id = ++requestId;
                if (input.value.trim().length < 2) { results.innerHTML = ''; return; }
                results.innerHTML = '<p class="hint">Searching…</p>';
                // Channels only: skips movies, series and the guide (much faster)
                const data = await API.search(input.value, { limit: 20, types: 'channels' }).catch(() => ({ channels: [] }));
                if (id !== requestId) return; // a newer search is on its way
                results.innerHTML = (data.channels || []).map((c, idx) =>
                    `<button class="mv-result" data-idx="${idx}">${GlobalSearch.escape(c.name)} <span class="hint">${GlobalSearch.escape(c.sourceName || '')}</span></button>`).join('')
                    || '<p class="hint">No channels</p>';
                results.querySelectorAll('.mv-result').forEach(b => b.addEventListener('click', () => {
                    const c = data.channels[Number(b.dataset.idx)];
                    close();
                    this.playInTile(i, { sourceId: c.sourceId, streamId: String(c.id), name: c.name, icon: c.icon });
                    this.save();
                }));
            }, 200);
        });
        input.focus();
    }

    stopTile(i) {
        const t = this.tiles[i];
        if (!t) return;
        t.hls?.destroy();
        t.hls = null;
        t.video.removeAttribute('src');
        t.video.load();
    }

    async playInTile(i, channel) {
        const t = this.tiles[i];
        if (!t) return;
        this.stopTile(i);
        t.channel = channel;
        this.updateTile(i, 'Loading…');
        try {
            const { url } = await API.request('GET', `/proxy/xtream/${channel.sourceId}/stream/${encodeURIComponent(channel.streamId)}/live?container=m3u8`);
            const src = `/api/proxy/stream?url=${encodeURIComponent(url)}`;
            if (window.Hls?.isSupported()) {
                const hls = new Hls({ enableWorker: true, startFragPrefetch: true, maxBufferLength: 10, liveSyncDurationCount: 3 });
                t.hls = hls;
                hls.on(Hls.Events.ERROR, (ev, data) => {
                    if (t.hls !== hls) return;
                    const message = MultiviewPage.errorMessage(data);
                    if (message) this.updateTile(i, message);
                    if (data.fatal) {
                        hls.destroy();
                        t.hls = null;
                    }
                });
                hls.loadSource(src);
                hls.attachMedia(t.video);
            } else {
                t.video.src = src;
            }
            t.video.onplaying = () => this.updateTile(i);
            await t.video.play().catch(() => {});
        } catch (err) {
            this.updateTile(i, `Unavailable: ${err.message}`);
        }
    }
}

if (typeof module !== 'undefined') module.exports = MultiviewPage;
if (typeof window !== 'undefined') window.MultiviewPage = MultiviewPage;
