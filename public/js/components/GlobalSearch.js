/**
 * GlobalSearch - command-palette search across channels, movies, series and EPG.
 * Open with the navbar button, "/" or Ctrl/Cmd+K.
 */
class GlobalSearch {
    constructor(app) {
        this.app = app;
        this.results = [];
        this.activeIndex = -1;
        this.requestId = 0;
        this.debounce = null;

        this.overlay = document.getElementById('global-search');
        this.input = document.getElementById('global-search-input');
        this.list = document.getElementById('global-search-results');
        if (!this.overlay || !this.input || !this.list) return;

        document.getElementById('global-search-btn')?.addEventListener('click', (e) => {
            e.preventDefault();
            this.open();
        });
        this.overlay.addEventListener('click', (e) => {
            if (e.target === this.overlay) this.close();
        });
        this.input.addEventListener('input', () => {
            clearTimeout(this.debounce);
            this.debounce = setTimeout(() => this.search(this.input.value), 200);
        });
        this.input.addEventListener('keydown', (e) => this.onInputKey(e));
        this.list.addEventListener('click', (e) => {
            const el = e.target.closest('[data-index]');
            if (el) this.activate(Number(el.dataset.index));
        });
        document.addEventListener('keydown', (e) => this.onGlobalKey(e), true);
    }

    isOpen() {
        return !this.overlay.classList.contains('hidden');
    }

    open() {
        this.overlay.classList.remove('hidden');
        this.input.focus();
        this.input.select();
    }

    close() {
        this.overlay.classList.add('hidden');
        this.input.blur();
    }

    onGlobalKey(e) {
        if (this.isOpen()) {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                this.close();
            }
            return;
        }
        const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
        const shortcut = (e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing);
        if (shortcut) {
            e.preventDefault();
            e.stopPropagation();
            this.open();
        }
    }

    onInputKey(e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            if (!this.results.length) return;
            const step = e.key === 'ArrowDown' ? 1 : -1;
            this.setActive((this.activeIndex + step + this.results.length) % this.results.length);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (this.activeIndex >= 0) this.activate(this.activeIndex);
        }
    }

    setActive(index) {
        this.activeIndex = index;
        this.list.querySelectorAll('[data-index]').forEach(el => {
            const on = Number(el.dataset.index) === index;
            el.classList.toggle('active', on);
            if (on) el.scrollIntoView({ block: 'nearest' });
        });
    }

    async search(term) {
        const q = term.trim();
        const id = ++this.requestId;
        if (q.length < 2) {
            this.results = [];
            this.list.innerHTML = '<div class="gs-hint">Type at least 2 characters</div>';
            return;
        }
        this.list.innerHTML = '<div class="gs-hint">Searching…</div>';
        try {
            const data = await API.request('GET', `/search?q=${encodeURIComponent(q)}&limit=15`);
            if (id !== this.requestId) return; // stale response
            this.render(data);
        } catch (err) {
            if (id !== this.requestId) return;
            this.list.innerHTML = '<div class="gs-hint">Search failed</div>';
        }
    }

    render(data) {
        const groups = [
            ['Live now & upcoming', 'program', (data.programs || []).filter(p => p.channel)],
            ['Channels', 'channel', data.channels || []],
            ['Movies', 'movie', data.movies || []],
            ['Series', 'series', data.series || []]
        ];
        this.results = [];
        let html = '';
        for (const [label, kind, items] of groups) {
            if (!items.length) continue;
            html += `<div class="gs-group">${label}</div>`;
            for (const item of items) {
                const index = this.results.push({ kind, item }) - 1;
                html += this.renderItem(kind, item, index);
            }
        }
        this.list.innerHTML = html || '<div class="gs-hint">No results</div>';
        this.activeIndex = -1;
        if (this.results.length) this.setActive(0);
    }

    renderItem(kind, item, index) {
        const esc = GlobalSearch.escape;
        let icon, title, meta;
        if (kind === 'program') {
            const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            icon = item.channel.icon;
            title = item.title;
            meta = `${item.live ? '<span class="gs-live">LIVE</span> ' : ''}${esc(item.channel.name)} · ${time(item.start)}–${time(item.end)}`;
        } else {
            icon = item.icon;
            title = item.name;
            const bits = [item.sourceName, item.year, item.rating ? `★ ${Number(item.rating).toFixed(1)}` : null].filter(Boolean);
            meta = esc(bits.join(' · '));
        }
        const img = icon && /^https?:/i.test(icon) ? `/api/proxy/image?url=${encodeURIComponent(icon)}` : '/img/placeholder.png';
        return `
            <div class="gs-item gs-${kind}" data-index="${index}" role="option">
                <img class="gs-thumb" src="${img}" alt="" loading="lazy" onerror="this.onerror=null;this.src='/img/placeholder.png'">
                <div class="gs-text">
                    <div class="gs-title">${esc(title)}</div>
                    <div class="gs-meta">${meta}</div>
                </div>
            </div>`;
    }

    activate(index) {
        const entry = this.results[index];
        if (!entry) return;
        this.close();
        const { kind, item } = entry;
        const home = this.app.pages.home;
        if (kind === 'channel') {
            this.playChannel(item.sourceId, item.id);
        } else if (kind === 'program') {
            this.playChannel(item.channel.sourceId, item.channel.id);
        } else if (kind === 'movie') {
            home.playItem({
                item_type: 'movie',
                item_id: item.id,
                source_id: item.sourceId,
                name: item.name,
                stream_icon: item.icon,
                container_extension: item.containerExtension || 'mp4',
                data: {}
            });
        } else if (kind === 'series') {
            home.navigateToSeries({
                item_id: item.id,
                source_id: item.sourceId,
                name: item.name,
                stream_icon: item.icon,
                data: { year: item.year }
            });
        }
    }

    async playChannel(sourceId, streamId) {
        this.app.navigateTo('live');
        const channelList = this.app.channelList;
        // Channel list loads asynchronously on first visit; wait up to ~10s
        for (let i = 0; i < 50; i++) {
            const channel = channelList?.channels?.find(ch =>
                String(ch.sourceId) === String(sourceId) && String(ch.streamId ?? ch.id) === String(streamId)
            );
            if (channel) {
                channelList.selectChannel({
                    channelId: channel.id,
                    sourceId: channel.sourceId,
                    sourceType: channel.sourceType,
                    streamId: channel.streamId || '',
                    url: channel.url || ''
                });
                return;
            }
            await new Promise(r => setTimeout(r, 200));
        }
        console.warn('[GlobalSearch] Channel not found in list:', sourceId, streamId);
    }

    static escape(text) {
        return String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }
}

window.GlobalSearch = GlobalSearch;
