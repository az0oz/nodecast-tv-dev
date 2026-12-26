/**
 * CastControl - "Cast to TV" for both players.
 *
 * While casting, the player area turns into a "Playing on <TV>" screen with the TV's live
 * status and its controls; picking another channel switches the TV to it. On other pages a
 * slim bar keeps the same controls in reach. The local player is stopped first so a
 * one-connection provider plan is free for the TV.
 */

import { API } from '../core/api.js';
import { escapeHtml } from '../utils/html.js';
import { t } from '../core/i18n.js';

export const CastControl = {
    active: null, // { deviceId, name, kind, media, state, volume, startedAt, seenPlaying }
    buttons: [],
    pollTimer: null,
    STORAGE_KEY: 'nodecast_cast',

    ICONS: {
        cast: '<path d="M21 3H3c-1.1 0-2 .9-2 2v3h2V5h18v14h-7v2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM1 18v3h3c0-1.66-1.34-3-3-3zm0-4v2c2.76 0 5 2.24 5 5h2c0-3.87-3.13-7-7-7zm0-4v2c4.97 0 9 4.03 9 9h2c0-6.08-4.93-11-11-11z"/>',
        play: '<path d="M8 5v14l11-7z"/>',
        pause: '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>',
        stop: '<path d="M6 6h12v12H6z"/>'
    },

    icon(name, cls = '') {
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="icon ${cls}">${CastControl.ICONS[name]}</svg>`;
    },

    /** What the given player is showing, in the shape /api/cast/play expects (or null). Pure. */
    describeMedia(kind, player) {
        if (kind === 'live') {
            const ch = player?.currentChannel;
            if (!ch) return null;
            return { sourceId: ch.sourceId, streamId: String(ch.streamId ?? ch.id), type: 'live', title: ch.name, poster: ch.tvgLogo };
        }
        const c = player?.content;
        if (!c || !c.id || c.type === 'catchup') return null;
        const type = c.type === 'movie' ? 'movie' : (c.type === 'series' || c.type === 'episode') ? 'series' : null;
        if (!type) return null;
        return { sourceId: c.sourceId, streamId: String(c.id), type, container: c.containerExtension, title: c.title, poster: c.poster };
    },

    /**
     * Turn the TV's status into what the user sees. Pure.
     * @param {{state: string, idleReason?: string}} status
     * @param {{elapsedMs: number, seenPlaying: boolean}} ctx
     * @returns {{text: string, playing: boolean, failed?: boolean, ended?: boolean}}
     */
    describeStatus(status, { elapsedMs = 0, seenPlaying = false } = {}) {
        const state = String(status?.state || 'UNKNOWN').toUpperCase();
        if (state === 'PLAYING') return { text: t('playing_on_tv'), playing: true };
        if (state === 'PAUSED') return { text: t('paused'), playing: false };
        if (state === 'BUFFERING') return { text: seenPlaying ? t('buffering') : t('starting_on_tv'), playing: true };
        if (state === 'IDLE') {
            if (status.idleReason === 'ERROR') return { text: t('the_tv_couldn_t_play_this_stream'), playing: false, failed: true };
            // The receiver is briefly idle while it loads; only treat idle as "stopped" once it has played or after a while
            if (seenPlaying || elapsedMs > 30000) return { text: t('stopped_on_the_tv'), playing: false, ended: true };
            return { text: t('starting_on_tv'), playing: true };
        }
        return { text: seenPlaying ? t('playing_on_tv') : t('starting_on_tv'), playing: true };
    },

    addButton(kind, player, controls, before) {
        if (!controls) return;
        const btn = document.createElement('button');
        btn.className = 'watch-btn cast-btn';
        btn.title = t('cast_to_tv');
        btn.innerHTML = CastControl.icon('cast');
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            CastControl.openPicker(kind, player);
        });
        controls.insertBefore(btn, before || null);
        CastControl.buttons.push(btn);
    },

    async openPicker(kind, player) {
        const media = CastControl.active && CastControl.active.kind === kind
            ? CastControl.active.media
            : CastControl.describeMedia(kind, player);
        const modal = document.getElementById('modal');
        // Own container: the dialog may show something else by the time a search answers
        const body = document.createElement('div');
        document.getElementById('modal-body').replaceChildren(body);
        const footer = document.getElementById('modal-footer');
        document.getElementById('modal-title').textContent = t('cast_to_tv');
        footer.innerHTML = '<button class="btn btn-ghost" id="cast-refresh">' + t('search_again') + '</button><button class="btn btn-secondary" id="modal-close">' + t('close') + '</button>';
        modal.classList.add('active');
        let timer = null;
        const close = () => { modal.classList.remove('active'); clearInterval(timer); };
        document.getElementById('modal-close').onclick = close;
        modal.querySelector('.modal-close').onclick = close;

        if (!media) {
            body.innerHTML = '<p class="hint">' + t('play_a_channel_or_video_first_then_cast_it') + '</p>';
            return;
        }

        let busy = false;
        const render = async () => {
            if (busy || !body.isConnected) return;
            let devices = [];
            try {
                devices = await API.request('GET', '/cast/devices');
            } catch (err) {
                body.innerHTML = `<p class="hint">${t('casting_unavailable_value', { value: escapeHtml(err.message) })}</p>`;
                return;
            }
            if (busy) return;
            body.innerHTML = `<p class="cast-picker-what">${CastControl.icon('cast')} <span>${escapeHtml(media.title || t('current_stream'))}</span></p>` + (devices.length
                ? `<div class="cast-devices">${devices.map(d => `
                    <button class="cast-device${CastControl.active?.deviceId === d.id ? ' current' : ''}" data-id="${escapeHtml(d.id)}" data-name="${escapeHtml(d.name)}">
                        <span class="cast-device-name">${escapeHtml(d.name)}</span>
                        <span class="cast-device-type">${d.type === 'chromecast' ? 'Chromecast / Google TV' : t('smart_tv_dlna')}${CastControl.active?.deviceId === d.id ? ` · ${t('casting_now')}` : ''}</span>
                    </button>`).join('')}</div>`
                : '<p class="hint">' + t('looking_for_tvs_on_your_network_make_sure_the') + ' <code>' + t('network_mode_host') + '</code>.</p>');
            body.querySelectorAll('.cast-device').forEach(el => el.addEventListener('click', async () => {
                busy = true;
                body.querySelectorAll('.cast-device').forEach(b => { b.disabled = true; });
                el.classList.add('connecting');
                el.querySelector('.cast-device-type').textContent = t('preparing_the_stream_for_the_tv_up_to_20_s');
                try {
                    await CastControl.startCast({ deviceId: el.dataset.id, name: el.dataset.name, kind, media, player });
                    close();
                } catch (err) {
                    busy = false;
                    body.querySelectorAll('.cast-device').forEach(b => { b.disabled = false; });
                    el.classList.remove('connecting');
                    el.querySelector('.cast-device-type').textContent = t('couldn_t_cast_message', { message: err.message });
                }
            }));
        };
        document.getElementById('cast-refresh').onclick = async () => {
            await API.request('POST', '/cast/refresh').catch(() => {});
            setTimeout(render, 1500);
        };
        body.innerHTML = '<p class="hint">' + t('searching_for_tvs') + '</p>';
        await render();
        timer = setInterval(() => { if (body.isConnected && modal.classList.contains('active')) render(); else clearInterval(timer); }, 4000);
    },

    /** Stop local playback so the provider connection is free for the TV. */
    releaseLocalPlayer(kind, player) {
        if (kind === 'live') player?.stop?.();
        else player?.video?.pause();
    },

    async startCast({ deviceId, name, kind, media, player }) {
        CastControl.releaseLocalPlayer(kind, player || CastControl.playerFor(kind));
        await API.request('POST', '/cast/play', { deviceId, ...media });
        CastControl.active = { deviceId, name, kind, media, state: null, volume: null, startedAt: Date.now(), seenPlaying: false };
        CastControl.saveState();
        CastControl.render();
        CastControl.pollStatus();
    },

    /** Switch the TV to another channel (zapping while casting). */
    async switchTo(media) {
        const a = CastControl.active;
        if (!a || !media) return;
        a.media = media;
        a.startedAt = Date.now();
        a.seenPlaying = false;
        a.status = { text: t('switching_channel'), playing: true };
        CastControl.saveState();
        CastControl.render();
        try {
            await API.request('POST', '/cast/play', { deviceId: a.deviceId, ...media });
        } catch (err) {
            // Stopped, or another channel was picked meanwhile: that one decides what is shown
            if (CastControl.active !== a || a.media !== media) return;
            a.status = { text: t('couldn_t_switch_message', { message: err.message }), playing: false, failed: true };
            CastControl.render();
        }
    },

    async sendCommand(action, value) {
        const a = CastControl.active;
        if (!a) return;
        if (action === 'stop') {
            // End locally at once: a stuck TV must never leave the user unable to stop
            CastControl.endCast();
            API.request('POST', '/cast/control', { deviceId: a.deviceId, action }).catch(err => console.warn('[Cast] Stop failed:', err.message));
            return;
        }
        // Live TV: Play jumps back to the live edge instead of resuming where it was paused
        if (action === 'resume' && a.kind === 'live') action = 'live';
        try {
            await API.request('POST', '/cast/control', { deviceId: a.deviceId, action, value });
        } catch (err) {
            console.warn('[Cast] Control failed:', err.message);
            // Stream ended or the TV is stuck (e.g. provider connection taken by another device): rebuild it
            if (action === 'live' || action === 'resume') return CastControl.switchTo(a.media);
        }
        CastControl.pollStatus();
    },

    endCast() {
        CastControl.active = null;
        clearTimeout(CastControl.pollTimer);
        sessionStorage.removeItem(CastControl.STORAGE_KEY);
        CastControl.render();
    },

    async pollStatus() {
        clearTimeout(CastControl.pollTimer);
        const a = CastControl.active;
        if (!a) return;
        try {
            const status = await API.request('GET', `/cast/status?deviceId=${encodeURIComponent(a.deviceId)}`);
            if (CastControl.active !== a) return;
            if (status.state === 'PLAYING') a.seenPlaying = true;
            a.status = CastControl.describeStatus(status, { elapsedMs: Date.now() - a.startedAt, seenPlaying: a.seenPlaying });
            if (typeof status.volume === 'number') a.volume = status.volume;
            if (a.status.ended) return CastControl.endCast();
        } catch {
            a.status = { text: t('tv_not_reachable'), playing: false, failed: true };
        }
        CastControl.render();
        CastControl.pollTimer = setTimeout(() => CastControl.pollStatus(), 3000);
    },

    saveState() {
        const a = CastControl.active;
        if (a) sessionStorage.setItem(CastControl.STORAGE_KEY, JSON.stringify({ deviceId: a.deviceId, name: a.name, kind: a.kind, media: a.media }));
    },

    playerFor(kind) {
        return kind === 'live' ? window.app?.player : window.app?.pages?.watch;
    },

    /** Player container that shows the "Playing on TV" screen for a kind. */
    containerFor(kind) {
        return kind === 'live' ? document.getElementById('video-container') : document.querySelector('.watch-video-section');
    },

    controlsHtml(a) {
        const playing = a.status?.playing !== false;
        const failed = a.status?.failed;
        const volume = Math.round((a.volume ?? 0.5) * 100);
        return `
            <div class="cast-controls">
                ${failed
                    ? '<button class="btn btn-primary btn-sm" data-cast="retry">' + t('try_again') + '</button>'
                    : `<button class="watch-btn watch-btn-lg" data-cast="${playing ? 'pause' : 'resume'}" title="${playing ? t('pause') : t('play')}">${CastControl.icon(playing ? 'pause' : 'play')}</button>`}
                <input type="range" class="watch-volume" data-cast="volume" min="0" max="100" value="${volume}" aria-label="${t('tv_volume')}" title="${t('tv_volume')}">
                <button class="btn btn-secondary btn-sm" data-cast="stop">${t('value_stop_casting', { value: CastControl.icon('stop') })}</button>
            </div>`;
    },

    bindControls(root) {
        root.querySelectorAll('[data-cast]').forEach(el => {
            const action = el.dataset.cast;
            if (action === 'volume') {
                el.addEventListener('change', () => CastControl.sendCommand('volume', Number(el.value) / 100));
                el.addEventListener('click', e => e.stopPropagation());
                return;
            }
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                if (action === 'retry') {
                    const a = CastControl.active;
                    return a && CastControl.switchTo(a.media);
                }
                CastControl.sendCommand(action);
            });
        });
    },

    render() {
        const a = CastControl.active;
        CastControl.buttons.forEach(b => {
            b.classList.toggle('active', !!a);
            b.title = a ? t('casting_to_name', { name: a.name }) : t('cast_to_tv');
        });

        // The status poll renders every 3 seconds: only touch the page when something changed,
        // and never while the volume slider is being dragged
        const page = window.app?.currentPage;
        const view = a && JSON.stringify([a.name, a.kind, a.media, a.status, a.volume, page]);
        if (a && view === CastControl.view && document.querySelector('.cast-screen')) return;
        if (a && document.querySelector('.cast-screen [data-cast="volume"]:active, .cast-bar [data-cast]:active')) return;
        CastControl.view = view;

        // In-player screen
        document.querySelectorAll('.cast-screen').forEach(el => el.remove());
        if (a) {
            const container = CastControl.containerFor(a.kind);
            if (container) {
                const screen = document.createElement('div');
                screen.className = 'cast-screen';
                screen.innerHTML = `
                    <div class="cast-screen-icon">${CastControl.icon('cast')}</div>
                    <div class="cast-screen-device">${t('playing_on')} <b>${escapeHtml(a.name)}</b></div>
                    <div class="cast-screen-title">${escapeHtml(a.media.title || '')}</div>
                    <div class="cast-screen-state${a.status?.failed ? ' failed' : ''}">${escapeHtml(a.status?.text || t('starting_on_tv'))}</div>
                    ${CastControl.controlsHtml(a)}
                    ${a.kind === 'live' ? '<p class="cast-screen-hint">' + t('pick_another_channel_to_switch_the_tv_to_it') + '</p>' : ''}`;
                screen.addEventListener('click', e => e.stopPropagation());
                screen.addEventListener('dblclick', e => e.stopPropagation());
                container.appendChild(screen);
                CastControl.bindControls(screen);
            }
        }

        // Bar on other pages
        let bar = document.getElementById('cast-bar');
        const onPlayerPage = a && ((a.kind === 'live' && page === 'live') || (a.kind !== 'live' && page === 'watch'));
        if (!a || onPlayerPage) {
            bar?.classList.add('hidden');
            return;
        }
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'cast-bar';
            bar.className = 'cast-bar';
            document.body.appendChild(bar);
        }
        const playing = a.status?.playing !== false;
        bar.innerHTML = `
            <span class="cast-bar-icon">${CastControl.icon('cast')}</span>
            <span class="cast-bar-text"><b>${escapeHtml(a.media.title || '')}</b> · ${escapeHtml(a.name)} · <span class="cast-bar-state">${escapeHtml(a.status?.text || t('starting_on_tv'))}</span></span>
            <button class="watch-btn" data-cast="${playing ? 'pause' : 'resume'}" title="${playing ? t('pause') : t('play')}">${CastControl.icon(playing ? 'pause' : 'play')}</button>
            <button class="watch-btn" data-cast="stop" title="${t('stop_casting')}">${CastControl.icon('stop')}</button>`;
        bar.classList.remove('hidden');
        CastControl.bindControls(bar);
    },

    install(app) {
        const livePip = document.getElementById('btn-pip');
        CastControl.addButton('live', app.player, livePip?.parentElement, livePip);
        const watchPip = document.getElementById('watch-pip');
        CastControl.addButton('vod', app.pages.watch, watchPip?.parentElement, watchPip);

        // Zapping while casting: send the new channel to the TV instead of playing it here
        const player = app.player;
        if (player && !player.__castWrapped) {
            const play = player.play.bind(player);
            player.play = (channel, streamUrl) => {
                const a = CastControl.active;
                if (a?.kind === 'live' && channel) {
                    player.currentChannel = channel;
                    const media = CastControl.describeMedia('live', player);
                    if (media) return CastControl.switchTo(media);
                }
                return play(channel, streamUrl);
            };
            player.__castWrapped = true;
        }

        // Keep the bar/screen in step with navigation
        const navigateTo = app.navigateTo.bind(app);
        app.navigateTo = (...args) => { const r = navigateTo(...args); CastControl.render(); return r; };

        // Survive a page reload: pick the cast back up and ask the TV how it's doing
        try {
            const saved = JSON.parse(sessionStorage.getItem(CastControl.STORAGE_KEY) || 'null');
            if (saved?.deviceId && saved.media) {
                CastControl.active = { ...saved, state: null, volume: null, startedAt: Date.now(), seenPlaying: true };
                CastControl.render();
                CastControl.pollStatus();
            }
        } catch { /* ignore */ }
    }
};
