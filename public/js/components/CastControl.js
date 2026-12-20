/**
 * CastControl - "Cast to TV" for both players.
 *
 * While casting, the player area turns into a "Playing on <TV>" screen with the TV's live
 * status and its controls; picking another channel switches the TV to it. On other pages a
 * slim bar keeps the same controls in reach. The local player is stopped first so a
 * one-connection provider plan is free for the TV.
 */
const CastControl = {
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
    describe(kind, player) {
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
        if (state === 'PLAYING') return { text: 'Playing on TV', playing: true };
        if (state === 'PAUSED') return { text: 'Paused', playing: false };
        if (state === 'BUFFERING') return { text: seenPlaying ? 'Buffering…' : 'Starting on TV…', playing: true };
        if (state === 'IDLE') {
            if (status.idleReason === 'ERROR') return { text: "The TV couldn't play this stream", playing: false, failed: true };
            // The receiver is briefly idle while it loads; only treat idle as "stopped" once it has played or after a while
            if (seenPlaying || elapsedMs > 30000) return { text: 'Stopped on the TV', playing: false, ended: true };
            return { text: 'Starting on TV…', playing: true };
        }
        return { text: seenPlaying ? 'Playing on TV' : 'Starting on TV…', playing: true };
    },

    esc(t) {
        return String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    },

    addButton(kind, player, controls, before) {
        if (!controls) return;
        const btn = document.createElement('button');
        btn.className = 'watch-btn cast-btn';
        btn.title = 'Cast to TV';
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
            : CastControl.describe(kind, player);
        const modal = document.getElementById('modal');
        const body = document.getElementById('modal-body');
        const footer = document.getElementById('modal-footer');
        document.getElementById('modal-title').textContent = 'Cast to TV';
        footer.innerHTML = '<button class="btn btn-ghost" id="cast-refresh">Search again</button><button class="btn btn-secondary" id="modal-close">Close</button>';
        modal.classList.add('active');
        let timer = null;
        const close = () => { modal.classList.remove('active'); clearInterval(timer); };
        document.getElementById('modal-close').onclick = close;
        modal.querySelector('.modal-close').onclick = close;

        if (!media) {
            body.innerHTML = '<p class="hint">Play a channel or video first, then cast it.</p>';
            return;
        }

        let busy = false;
        const render = async () => {
            if (busy) return;
            let devices = [];
            try {
                devices = await API.request('GET', '/cast/devices');
            } catch (err) {
                body.innerHTML = `<p class="hint">Casting unavailable: ${CastControl.esc(err.message)}</p>`;
                return;
            }
            if (busy) return;
            body.innerHTML = `<p class="cast-picker-what">${CastControl.icon('cast')} <span>${CastControl.esc(media.title || 'Current stream')}</span></p>` + (devices.length
                ? `<div class="cast-devices">${devices.map(d => `
                    <button class="cast-device${CastControl.active?.deviceId === d.id ? ' current' : ''}" data-id="${CastControl.esc(d.id)}" data-name="${CastControl.esc(d.name)}">
                        <span class="cast-device-name">${CastControl.esc(d.name)}</span>
                        <span class="cast-device-type">${d.type === 'chromecast' ? 'Chromecast / Google TV' : 'Smart TV (DLNA)'}${CastControl.active?.deviceId === d.id ? ' · casting now' : ''}</span>
                    </button>`).join('')}</div>`
                : '<p class="hint">Looking for TVs on your network… Make sure the TV is on and on the same network. In Docker, use <code>network_mode: host</code>.</p>');
            body.querySelectorAll('.cast-device').forEach(el => el.addEventListener('click', async () => {
                busy = true;
                body.querySelectorAll('.cast-device').forEach(b => { b.disabled = true; });
                el.classList.add('connecting');
                el.querySelector('.cast-device-type').textContent = 'Preparing the stream for the TV… (up to 20 s)';
                try {
                    await CastControl.start({ deviceId: el.dataset.id, name: el.dataset.name, kind, media, player });
                    close();
                } catch (err) {
                    busy = false;
                    body.querySelectorAll('.cast-device').forEach(b => { b.disabled = false; });
                    el.classList.remove('connecting');
                    el.querySelector('.cast-device-type').textContent = `Couldn't cast: ${err.message}`;
                }
            }));
        };
        document.getElementById('cast-refresh').onclick = async () => {
            await API.request('POST', '/cast/refresh').catch(() => {});
            setTimeout(render, 1500);
        };
        body.innerHTML = '<p class="hint">Searching for TVs…</p>';
        await render();
        timer = setInterval(() => { if (modal.classList.contains('active')) render(); else clearInterval(timer); }, 4000);
    },

    /** Stop local playback so the provider connection is free for the TV. */
    releaseLocal(kind, player) {
        if (kind === 'live') player?.stop?.();
        else player?.video?.pause();
    },

    async start({ deviceId, name, kind, media, player }) {
        CastControl.releaseLocal(kind, player || CastControl.playerFor(kind));
        await API.request('POST', '/cast/play', { deviceId, ...media });
        CastControl.active = { deviceId, name, kind, media, state: null, volume: null, startedAt: Date.now(), seenPlaying: false };
        CastControl.save();
        CastControl.render();
        CastControl.poll();
    },

    /** Switch the TV to another channel (zapping while casting). */
    async switchTo(media) {
        const a = CastControl.active;
        if (!a || !media) return;
        a.media = media;
        a.startedAt = Date.now();
        a.seenPlaying = false;
        a.status = { text: 'Switching channel…', playing: true };
        CastControl.save();
        CastControl.render();
        try {
            await API.request('POST', '/cast/play', { deviceId: a.deviceId, ...media });
        } catch (err) {
            a.status = { text: `Couldn't switch: ${err.message}`, playing: false, failed: true };
            CastControl.render();
        }
    },

    async control(action, value) {
        const a = CastControl.active;
        if (!a) return;
        if (action === 'stop') {
            // End locally at once: a stuck TV must never leave the user unable to stop
            CastControl.end();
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
        CastControl.poll();
    },

    end() {
        CastControl.active = null;
        clearTimeout(CastControl.pollTimer);
        sessionStorage.removeItem(CastControl.STORAGE_KEY);
        CastControl.render();
    },

    async poll() {
        clearTimeout(CastControl.pollTimer);
        const a = CastControl.active;
        if (!a) return;
        try {
            const status = await API.request('GET', `/cast/status?deviceId=${encodeURIComponent(a.deviceId)}`);
            if (CastControl.active !== a) return;
            if (status.state === 'PLAYING') a.seenPlaying = true;
            a.status = CastControl.describeStatus(status, { elapsedMs: Date.now() - a.startedAt, seenPlaying: a.seenPlaying });
            if (typeof status.volume === 'number') a.volume = status.volume;
            if (a.status.ended) return CastControl.end();
        } catch {
            a.status = { text: 'TV not reachable', playing: false, failed: true };
        }
        CastControl.render();
        CastControl.pollTimer = setTimeout(() => CastControl.poll(), 3000);
    },

    save() {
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
                    ? '<button class="btn btn-primary btn-sm" data-cast="retry">Try again</button>'
                    : `<button class="watch-btn watch-btn-lg" data-cast="${playing ? 'pause' : 'resume'}" title="${playing ? 'Pause' : 'Play'}">${CastControl.icon(playing ? 'pause' : 'play')}</button>`}
                <input type="range" class="watch-volume" data-cast="volume" min="0" max="100" value="${volume}" aria-label="TV volume" title="TV volume">
                <button class="btn btn-secondary btn-sm" data-cast="stop">${CastControl.icon('stop')} Stop casting</button>
            </div>`;
    },

    bind(root) {
        root.querySelectorAll('[data-cast]').forEach(el => {
            const action = el.dataset.cast;
            if (action === 'volume') {
                el.addEventListener('change', () => CastControl.control('volume', Number(el.value) / 100));
                el.addEventListener('click', e => e.stopPropagation());
                return;
            }
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                if (action === 'retry') {
                    const a = CastControl.active;
                    return a && CastControl.switchTo(a.media);
                }
                CastControl.control(action);
            });
        });
    },

    render() {
        const a = CastControl.active;
        CastControl.buttons.forEach(b => {
            b.classList.toggle('active', !!a);
            b.title = a ? `Casting to ${a.name}` : 'Cast to TV';
        });

        // In-player screen
        document.querySelectorAll('.cast-screen').forEach(el => el.remove());
        if (a) {
            const container = CastControl.containerFor(a.kind);
            if (container) {
                const screen = document.createElement('div');
                screen.className = 'cast-screen';
                screen.innerHTML = `
                    <div class="cast-screen-icon">${CastControl.icon('cast')}</div>
                    <div class="cast-screen-device">Playing on <b>${CastControl.esc(a.name)}</b></div>
                    <div class="cast-screen-title">${CastControl.esc(a.media.title || '')}</div>
                    <div class="cast-screen-state${a.status?.failed ? ' failed' : ''}">${CastControl.esc(a.status?.text || 'Starting on TV…')}</div>
                    ${CastControl.controlsHtml(a)}
                    ${a.kind === 'live' ? '<p class="cast-screen-hint">Pick another channel to switch the TV to it.</p>' : ''}`;
                screen.addEventListener('click', e => e.stopPropagation());
                screen.addEventListener('dblclick', e => e.stopPropagation());
                container.appendChild(screen);
                CastControl.bind(screen);
            }
        }

        // Bar on other pages
        let bar = document.getElementById('cast-bar');
        const page = window.app?.currentPage;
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
            <span class="cast-bar-text"><b>${CastControl.esc(a.media.title || '')}</b> · ${CastControl.esc(a.name)} · <span class="cast-bar-state">${CastControl.esc(a.status?.text || 'Starting on TV…')}</span></span>
            <button class="watch-btn" data-cast="${playing ? 'pause' : 'resume'}" title="${playing ? 'Pause' : 'Play'}">${CastControl.icon(playing ? 'pause' : 'play')}</button>
            <button class="watch-btn" data-cast="stop" title="Stop casting">${CastControl.icon('stop')}</button>`;
        bar.classList.remove('hidden');
        CastControl.bind(bar);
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
                    const media = CastControl.describe('live', player);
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
                CastControl.poll();
            }
        } catch { /* ignore */ }
    }
};

if (typeof module !== 'undefined') module.exports = CastControl;
if (typeof window !== 'undefined') window.CastControl = CastControl;
