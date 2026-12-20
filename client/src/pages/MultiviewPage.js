/**
 * MultiviewPage - watch 2 or 4 live channels at once.
 * Each tile plays through TilePlayer (same probe/transcode/remux pipeline as the
 * main player) and carries the main player's control bar.
 * Audio: "Focused tile" plays one tile's sound; "All tiles" mixes every unmuted tile.
 * Cinema mode: the whole grid goes full screen, edge to edge; the toolbar floats and
 * shows only while the mouse moves. C toggles it, Esc leaves it.
 * Note: every tile is a separate provider connection (many plans allow only 1-2).
 */

import { API } from '../core/api.js';
import { PlayerCore } from '../player/PlayerCore.js';
import { TilePlayer } from '../player/TilePlayer.js';
import { escapeHtml } from '../utils/html.js';
import { t } from '../core/i18n.js';

export class MultiviewPage {
    static LAYOUTS = [2, 4];
    static AUDIO_MODES = { focus: 'Focused tile', all: 'All tiles' };
    static STORAGE_KEY = 'nodecast_multiview';

    static ICONS = {
        play: '<path d="M8 5v14l11-7z"/>',
        pause: '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>',
        stop: '<path d="M6 6h12v12H6z"/>',
        vol: '<path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>',
        muted: '<path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/>',
        pip: '<path d="M19 7h-8v6h8V7zm2-4H3c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h18c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H3V5h18v14z"/>',
        fullscreen: '<path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/>',
        swap: '<path d="M6.99 11L3 15l3.99 4v-3H14v-2H6.99v-3zM21 9l-3.99-4v3H10v2h7.01v3L21 9z"/>',
        cinema: '<path d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V4h-4z"/>',
        close: '<path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>'
    };

    constructor(app) {
        this.app = app;
        this.layout = 4;
        this.audioMode = 'focus';
        this.tiles = []; // { el, video, player, channel, volume, muted }
        this.focused = 0;
        this.root = null;
    }

    static icon(name, extra = '') {
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="icon ${extra}">${MultiviewPage.ICONS[name]}</svg>`;
    }

    /** Load saved layout/channels/audio; tolerate junk. Pure for tests. */
    static parseSaved(raw) {
        try {
            const data = JSON.parse(raw || '{}');
            const layout = MultiviewPage.LAYOUTS.includes(data.layout) ? data.layout : 4;
            const audioMode = data.audioMode in MultiviewPage.AUDIO_MODES ? data.audioMode : 'focus';
            const channels = Array.isArray(data.channels) ? data.channels.slice(0, layout).map(c =>
                c && c.sourceId && c.streamId ? { sourceId: c.sourceId, streamId: String(c.streamId), name: String(c.name || ''), icon: c.icon || null } : null) : [];
            return { layout, channels, audioMode };
        } catch {
            return { layout: 4, channels: [], audioMode: 'focus' };
        }
    }

    /**
     * Which tiles are audible. Pure for tests.
     * focus: only the focused tile (unless the user muted it); all: every tile the user hasn't muted.
     */
    static audible(mode, focused, tiles) {
        return tiles.map((t, i) => !!t.channel && !t.muted && (mode === 'all' || i === focused));
    }

    /**
     * Would starting this channel in tile `index` exceed its source's stream limit? Pure.
     * @returns {string|null} message for the tile, or null when it may start
     */
    static limitMessage(tiles, index, channel, limits) {
        const limit = (limits || []).find(l => l.id === channel?.sourceId);
        if (!limit?.maxConnections) return null;
        // Only tiles that are actually streaming hold a connection (not blocked, failed or stopped ones)
        const used = tiles.filter((t, i) => i !== index && t.channel && t.channel.sourceId === channel.sourceId && !t.player?.stopped);
        if (used.length < limit.maxConnections) return null;
        const where = used.map(t => tiles.indexOf(t) + 1).join(', ');
        const n = limit.maxConnections;
        return t('stream_limit_message', { name: limit.name, count: n, tiles: where });
    }

    ensureDom() {
        if (this.root) return;
        const page = document.createElement('div');
        page.id = 'page-multiview';
        page.className = 'page';
        page.innerHTML = `
            <div class="mv-toolbar">
                <h2>${t('multiview')}</h2>
                <div class="mv-segment" role="group" aria-label="${t('layout')}">
                    ${MultiviewPage.LAYOUTS.map(n => `<button class="btn btn-ghost" data-layout="${n}">${t('n_screens', { count: n })}</button>`).join('')}
                </div>
                <div class="mv-segment" role="group" aria-label="${t('audio')}">
                    <span class="mv-segment-label">${t('audio')}</span>
                    ${Object.entries(MultiviewPage.AUDIO_MODES).map(([k, v]) => `<button class="btn btn-ghost" data-audio="${k}">${t(`audio_mode_${k}`)}</button>`).join('')}
                </div>
                <span class="hint mv-hint">${t('each_tile_uses_one_provider_connection')}</span>
                <button class="btn btn-primary mv-cinema-btn" title="${t('cinema_mode_hint')}">
                    <svg class="icon" viewBox="0 0 24 24" fill="currentColor">${MultiviewPage.ICONS.cinema}</svg>
                    <span class="mv-cinema-enter">${t('cinema_mode')}</span>
                    <span class="mv-cinema-exit">${t('exit_cinema_mode')}</span>
                </button>
            </div>
            <div class="mv-grid" id="mv-grid"></div>`;
        document.querySelector('.main-content').appendChild(page);
        this.root = page;
        page.querySelectorAll('[data-layout]').forEach(b => b.addEventListener('click', () => this.setLayout(Number(b.dataset.layout))));
        page.querySelectorAll('[data-audio]').forEach(b => b.addEventListener('click', () => this.setAudioMode(b.dataset.audio)));
        page.querySelector('.mv-cinema-btn').addEventListener('click', () => this.toggleCinema());
        this.bindCinema();
    }

    // ---- Cinema mode -----------------------------------------------------------------

    get inCinema() {
        return this.root?.classList.contains('mv-cinema') ?? false;
    }

    toggleCinema() {
        if (this.inCinema) this.exitCinema();
        else this.enterCinema();
    }

    enterCinema() {
        this.root.classList.add('mv-cinema');
        // Only the full-screen element is visible: bring the shared dialog (Add channel, PIN) inside it
        const modal = document.getElementById('modal');
        if (modal && modal.parentElement !== this.root) {
            this.modalHome = { parent: modal.parentElement, next: modal.nextSibling };
            this.root.appendChild(modal);
        }
        this.revealCinemaUi();
        this.root.requestFullscreen?.().catch(() => { /* still edge to edge inside the window */ });
    }

    exitCinema() {
        if (!this.inCinema) return;
        this.root.classList.remove('mv-cinema', 'mv-ui-visible');
        clearTimeout(this.cinemaUiTimer);
        if (this.modalHome) {
            this.modalHome.parent.insertBefore(document.getElementById('modal'), this.modalHome.next);
            this.modalHome = null;
        }
        if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    }

    /** Shows the floating toolbar and cursor, then hides them after 3s without movement. */
    revealCinemaUi() {
        if (!this.inCinema) return;
        this.root.classList.add('mv-ui-visible');
        clearTimeout(this.cinemaUiTimer);
        this.cinemaUiTimer = setTimeout(() => {
            // keep it while the pointer is on the toolbar
            if (!this.root.querySelector('.mv-toolbar:hover')) this.root.classList.remove('mv-ui-visible');
        }, 3000);
    }

    bindCinema() {
        this.root.addEventListener('mousemove', () => this.revealCinemaUi());
        document.addEventListener('fullscreenchange', () => {
            // Esc (or the browser) left full screen: leave cinema too, unless a single
            // tile went full screen on top of the cinema view and just came back.
            if (!document.fullscreenElement && this.inCinema) this.exitCinema();
        });
        document.addEventListener('keydown', (e) => {
            if (!this.root.classList.contains('active') || e.ctrlKey || e.altKey || e.metaKey) return;
            if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
            if (e.key === 'c' || e.key === 'C') { e.preventDefault(); this.toggleCinema(); }
        });
    }

    async show() {
        this.ensureDom();
        this.root.classList.add('active'); // created lazily, after navigateTo toggled pages
        this.app.player?.stop?.(); // free the provider connection used by Live TV
        const saved = MultiviewPage.parseSaved(localStorage.getItem(MultiviewPage.STORAGE_KEY));
        this.layout = saved.layout;
        this.audioMode = saved.audioMode;
        this.renderTiles();
        await this.loadLimits();
        saved.channels.forEach((ch, i) => { if (ch) this.playInTile(i, ch); });
    }

    async loadLimits() {
        this.limits = await API.request('GET', '/sources/limits').catch(() => []);
    }

    hide() {
        this.exitCinema();
        this.tiles.forEach((_, i) => this.stopTile(i));
    }

    saveLayout() {
        localStorage.setItem(MultiviewPage.STORAGE_KEY, JSON.stringify({
            layout: this.layout,
            audioMode: this.audioMode,
            channels: this.tiles.map(t => t.channel || null)
        }));
    }

    setLayout(n) {
        const channels = this.tiles.map(t => t.channel);
        this.tiles.forEach((_, i) => this.stopTile(i));
        this.layout = n;
        this.renderTiles();
        channels.slice(0, n).forEach((ch, i) => { if (ch) this.playInTile(i, ch); });
        this.saveLayout();
    }

    setAudioMode(mode) {
        this.audioMode = mode in MultiviewPage.AUDIO_MODES ? mode : 'focus';
        this.applyAudio();
        this.saveLayout();
    }

    renderTiles() {
        const grid = this.root.querySelector('#mv-grid');
        grid.dataset.layout = this.layout;
        this.root.querySelectorAll('[data-layout]').forEach(b => b.classList.toggle('active', Number(b.dataset.layout) === this.layout));
        grid.innerHTML = '';
        this.tiles = [];
        const defaultVolume = (this.app.player?.settings?.defaultVolume ?? 80) / 100;
        for (let i = 0; i < this.layout; i++) {
            const el = document.createElement('div');
            el.className = 'mv-tile';
            el.innerHTML = MultiviewPage.tileHtml();
            grid.appendChild(el);
            const video = el.querySelector('video');
            const tile = { el, video, channel: null, volume: defaultVolume, muted: false, hideTimer: null };
            tile.player = new TilePlayer(video, {
                onStatus: (mode, text) => this.setBadge(i, mode, text),
                onInfo: (info) => this.setQuality(i, info),
                onError: (msg) => this.setStatus(i, msg)
            });
            this.tiles.push(tile);
            this.bindTile(i);
            this.updateTile(i);
        }
        this.focusTile(Math.min(this.focused, this.layout - 1));
    }

    static tileHtml() {
        const I = MultiviewPage.icon;
        return `
            <video playsinline></video>
            <div class="mv-empty"><button class="btn btn-primary mv-add">${t('add_channel')}</button></div>
            <div class="watch-overlay mv-overlay">
                <div class="watch-top-bar live-header">
                    <h2 class="watch-title-overlay mv-name"></h2>
                    <div class="player-badges">
                        <div class="transcode-status hidden mv-badge"></div>
                        <div class="quality-badge hidden mv-quality"></div>
                        <button class="watch-btn mv-change" title="${t('change_channel')}">${I('swap')}</button>
                        <button class="watch-btn mv-close" title="${t('remove_from_tile')}">${I('close')}</button>
                    </div>
                </div>
                <div class="watch-loading mv-loading"><div class="loading-spinner"></div></div>
                <div class="watch-bottom-bar">
                    <div class="watch-controls">
                        <button class="watch-btn watch-btn-lg mv-play" title="${t('play_pause')}">${I('play', 'icon-play hidden')}${I('pause', 'icon-pause')}</button>
                        <div class="watch-spacer"></div>
                        <button class="watch-btn mv-mute" title="${t('mute')}">${I('vol', 'icon-vol')}${I('muted', 'icon-muted hidden')}</button>
                        <input type="range" class="watch-volume mv-volume" min="0" max="100" value="80" aria-label="${t('volume')}">
                        <button class="watch-btn mv-pip" title="${t('picture_in_picture')}">${I('pip')}</button>
                        <button class="watch-btn mv-fullscreen" title="${t('fullscreen')}">${I('fullscreen')}</button>
                    </div>
                </div>
            </div>
            <div class="mv-status"></div>`;
    }

    bindTile(i) {
        const t = this.tiles[i];
        const $ = (sel) => t.el.querySelector(sel);
        const overlay = $('.mv-overlay');
        const stop = (fn) => (e) => { e.stopPropagation(); fn(e); };

        // Same auto-hide behaviour as the main player
        const showOverlay = () => {
            overlay.classList.remove('hidden');
            clearTimeout(t.hideTimer);
            if (!t.video.paused) t.hideTimer = setTimeout(() => { if (!t.video.paused) overlay.classList.add('hidden'); }, 3000);
        };
        t.el.addEventListener('mousemove', showOverlay);
        t.el.addEventListener('touchstart', showOverlay, { passive: true });
        t.el.addEventListener('click', (e) => {
            showOverlay();
            this.focusTile(i);
            if (e.target === t.video || e.target === overlay) this.togglePlay(i);
        });
        t.el.addEventListener('dblclick', () => this.toggleFullscreen(i));

        $('.mv-add').addEventListener('click', stop(() => this.pickChannelForTile(i)));
        $('.mv-change').addEventListener('click', stop(() => this.pickChannelForTile(i)));
        $('.mv-close').addEventListener('click', stop(() => { this.stopTile(i); t.channel = null; this.updateTile(i); this.saveLayout(); }));
        $('.mv-play').addEventListener('click', stop(() => this.togglePlay(i)));
        $('.mv-mute').addEventListener('click', stop(() => this.toggleMute(i)));
        $('.mv-volume').addEventListener('input', (e) => {
            t.volume = Number(e.target.value) / 100;
            t.muted = t.volume === 0;
            if (!t.muted && this.audioMode === 'focus') this.focused = i;
            this.applyAudio();
        });
        $('.mv-volume').addEventListener('click', (e) => e.stopPropagation());
        $('.mv-pip').addEventListener('click', stop(() => PlayerCore.togglePictureInPicture(t.video).catch?.(() => {})));
        $('.mv-fullscreen').addEventListener('click', stop(() => this.toggleFullscreen(i)));

        t.video.addEventListener('playing', () => { this.setStatus(i, ''); this.setLoading(i, false); this.syncPlayIcon(i); showOverlay(); });
        t.video.addEventListener('waiting', () => this.setLoading(i, true));
        t.video.addEventListener('pause', () => { this.syncPlayIcon(i); overlay.classList.remove('hidden'); });
        t.video.addEventListener('volumechange', () => this.syncVolumeUi(i));
    }

    togglePlay(i) {
        const t = this.tiles[i];
        if (!t.channel) return;
        if (t.player.stopped) return this.playInTile(i, t.channel); // after an error or refusal
        if (t.video.paused) t.video.play().catch(() => {});
        else t.video.pause();
    }

    toggleMute(i) {
        const t = this.tiles[i];
        const audible = MultiviewPage.audible(this.audioMode, this.focused, this.tiles)[i];
        if (audible) {
            t.muted = true;
        } else {
            t.muted = false;
            if (t.volume === 0) t.volume = 0.5;
            if (this.audioMode === 'focus') this.focused = i;
        }
        this.applyAudio();
    }

    toggleFullscreen(i) {
        const el = this.tiles[i].el;
        // In cinema mode the grid itself is full screen: a tile goes full screen on top of
        // it and returns to the grid, instead of leaving cinema mode.
        if (document.fullscreenElement === el) document.exitFullscreen?.();
        else if (document.fullscreenElement && !this.inCinema) document.exitFullscreen?.();
        else el.requestFullscreen?.().catch(() => {});
    }

    syncPlayIcon(i) {
        const t = this.tiles[i];
        const playing = !t.video.paused && !t.player.stopped;
        t.el.querySelector('.mv-play .icon-play').classList.toggle('hidden', playing);
        t.el.querySelector('.mv-play .icon-pause').classList.toggle('hidden', !playing);
    }

    syncVolumeUi(i) {
        const t = this.tiles[i];
        const silent = t.video.muted || t.video.volume === 0;
        t.el.querySelector('.mv-mute .icon-vol').classList.toggle('hidden', silent);
        t.el.querySelector('.mv-mute .icon-muted').classList.toggle('hidden', !silent);
        t.el.querySelector('.mv-volume').value = String(Math.round((silent ? 0 : t.video.volume) * 100));
        t.el.classList.toggle('audible', !silent);
    }

    applyAudio() {
        const audible = MultiviewPage.audible(this.audioMode, this.focused, this.tiles);
        this.tiles.forEach((t, i) => {
            t.video.volume = Math.max(0, Math.min(1, t.volume));
            t.video.muted = !audible[i];
            t.el.classList.toggle('focused', i === this.focused);
            this.syncVolumeUi(i);
        });
        this.root?.querySelectorAll('[data-audio]').forEach(b => b.classList.toggle('active', b.dataset.audio === this.audioMode));
    }

    focusTile(i) {
        this.focused = i;
        this.applyAudio();
    }

    setBadge(i, mode, text) {
        const badge = this.tiles[i]?.el.querySelector('.mv-badge');
        if (!badge) return;
        badge.className = `transcode-status mv-badge ${mode}`;
        badge.textContent = text;
        badge.classList.toggle('hidden', mode === 'probing');
        if (text) this.setLoading(i, true);
    }

    setQuality(i, info) {
        const el = this.tiles[i]?.el.querySelector('.mv-quality');
        if (!el) return;
        const label = PlayerCore.qualityLabel(info?.height);
        el.textContent = label || '';
        el.classList.toggle('hidden', !label);
    }

    setLoading(i, on) {
        this.tiles[i]?.el.querySelector('.mv-loading')?.classList.toggle('show', on);
    }

    setStatus(i, text) {
        const el = this.tiles[i]?.el.querySelector('.mv-status');
        if (el) el.textContent = text;
        if (text) this.setLoading(i, false);
    }

    updateTile(i, status = '') {
        const t = this.tiles[i];
        t.el.classList.toggle('empty', !t.channel);
        t.el.querySelector('.mv-name').textContent = t.channel?.name || '';
        if (!t.channel) {
            t.el.querySelector('.mv-badge').classList.add('hidden');
            t.el.querySelector('.mv-quality').classList.add('hidden');
            this.setLoading(i, false);
        }
        this.setStatus(i, status);
        this.syncPlayIcon(i);
    }

    async pickChannelForTile(i) {
        const modal = document.getElementById('modal');
        document.getElementById('modal-title').textContent = t('add_channel_2');
        const body = document.getElementById('modal-body');
        body.innerHTML = '<input class="form-input mv-search" type="search" placeholder="' + t('search_channels') + '" autocomplete="off"><div class="mv-results"></div>';
        document.getElementById('modal-footer').innerHTML = '<button class="btn btn-secondary" id="modal-close">' + t('close') + '</button>';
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
                results.innerHTML = '<p class="hint">' + t('searching') + '</p>';
                // Channels only: skips movies, series and the guide (much faster)
                const data = await API.search(input.value, { limit: 20, types: 'channels' }).catch(() => ({ channels: [] }));
                if (id !== requestId) return; // a newer search is on its way
                const full = (c) => !!MultiviewPage.limitMessage(this.tiles, i, { sourceId: c.sourceId }, this.limits);
                results.innerHTML = (data.channels || []).map((c, idx) =>
                    `<button class="mv-result${full(c) ? ' mv-result-full' : ''}" data-idx="${idx}">${escapeHtml(c.name)} <span class="hint">${escapeHtml(c.sourceName || '')}${full(c) ? ' · stream limit reached' : ''}</span></button>`).join('')
                    || '<p class="hint">' + t('no_channels') + '</p>';
                results.querySelectorAll('.mv-result').forEach(b => b.addEventListener('click', () => {
                    const c = data.channels[Number(b.dataset.idx)];
                    close();
                    this.playInTile(i, { sourceId: c.sourceId, streamId: String(c.id), name: c.name, icon: c.icon });
                    this.saveLayout();
                }));
            }, 200);
        });
        input.focus();
    }

    stopTile(i) {
        this.tiles[i]?.player.stop();
    }

    async playInTile(i, channel) {
        const t = this.tiles[i];
        if (!t) return;
        const blocked = MultiviewPage.limitMessage(this.tiles, i, channel, this.limits);
        if (blocked) {
            t.player.stop();
            t.channel = channel;
            this.updateTile(i, blocked);
            return;
        }
        t.channel = channel;
        this.updateTile(i);
        this.setLoading(i, true);
        this.applyAudio();
        try {
            await t.player.play(channel);
        } catch (err) {
            if (err.name !== 'AbortError') this.setStatus(i, t('unavailable_message', { message: err.message }));
        }
    }
}
