/**
 * CastControl - "Cast to TV" button for both players, a device picker,
 * and a small remote bar while something is playing on a TV.
 */
const CastControl = {
    active: null, // { deviceId, name, title }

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

    esc(t) {
        return String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    },

    addButton(kind, player, controls, before) {
        if (!controls) return;
        const btn = document.createElement('button');
        btn.className = 'watch-btn cast-btn';
        btn.title = 'Cast to TV';
        btn.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" class="icon"><path d="M21 3H3c-1.1 0-2 .9-2 2v3h2V5h18v14h-7v2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM1 18v3h3c0-1.66-1.34-3-3-3zm0-4v2c2.76 0 5 2.24 5 5h2c0-3.87-3.13-7-7-7zm0-4v2c4.97 0 9 4.03 9 9h2c0-6.08-4.93-11-11-11z"/></svg>';
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            CastControl.openPicker(kind, player);
        });
        controls.insertBefore(btn, before || null);
    },

    async openPicker(kind, player) {
        const media = CastControl.describe(kind, player);
        const modal = document.getElementById('modal');
        const title = document.getElementById('modal-title');
        const body = document.getElementById('modal-body');
        const footer = document.getElementById('modal-footer');
        title.textContent = 'Cast to TV';
        footer.innerHTML = '<button class="btn btn-ghost" id="cast-refresh">Refresh</button><button class="btn btn-secondary" id="modal-close">Close</button>';
        modal.classList.add('active');
        const close = () => { modal.classList.remove('active'); clearInterval(timer); };
        document.getElementById('modal-close').onclick = close;
        modal.querySelector('.modal-close').onclick = close;

        if (!media) {
            body.innerHTML = '<p class="hint">Start playing something first.</p>';
            return;
        }

        const render = async () => {
            let devices = [];
            try {
                devices = await API.request('GET', '/cast/devices');
            } catch (err) {
                body.innerHTML = `<p class="hint">Casting unavailable: ${CastControl.esc(err.message)}</p>`;
                return;
            }
            body.innerHTML = devices.length
                ? `<div class="cast-devices">${devices.map(d => `
                    <button class="cast-device" data-id="${CastControl.esc(d.id)}">
                        <span class="cast-device-name">${CastControl.esc(d.name)}</span>
                        <span class="cast-device-type">${d.type === 'chromecast' ? 'Chromecast' : 'Smart TV (DLNA)'}${d.casting ? ' · playing' : ''}</span>
                    </button>`).join('')}</div>`
                : '<p class="hint">Looking for TVs on your network… Make sure the TV is on and on the same Wi-Fi. In Docker, use <code>network_mode: host</code>.</p>';
            body.querySelectorAll('.cast-device').forEach(el => el.addEventListener('click', async () => {
                el.disabled = true;
                el.querySelector('.cast-device-type').textContent = 'Connecting…';
                try {
                    const res = await API.request('POST', '/cast/play', { deviceId: el.dataset.id, ...media });
                    close();
                    player.video?.pause();
                    CastControl.showBar({ deviceId: el.dataset.id, name: res.device.name, title: media.title });
                } catch (err) {
                    el.disabled = false;
                    el.querySelector('.cast-device-type').textContent = `Failed: ${err.message}`;
                }
            }));
        };
        document.getElementById('cast-refresh').onclick = async () => {
            await API.request('POST', '/cast/refresh').catch(() => {});
            setTimeout(render, 1500);
        };
        body.innerHTML = '<p class="hint">Searching…</p>';
        await render();
        const timer = setInterval(() => { if (modal.classList.contains('active')) render(); else clearInterval(timer); }, 4000);
    },

    showBar(session) {
        CastControl.active = session;
        let bar = document.getElementById('cast-bar');
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'cast-bar';
            bar.className = 'cast-bar';
            document.body.appendChild(bar);
        }
        bar.innerHTML = `
            <span class="cast-bar-text">Casting <b>${CastControl.esc(session.title)}</b> to ${CastControl.esc(session.name)}</span>
            <button class="btn btn-ghost btn-sm" data-act="pause">Pause</button>
            <button class="btn btn-ghost btn-sm" data-act="resume">Play</button>
            <button class="btn btn-secondary btn-sm" data-act="stop">Stop</button>`;
        bar.classList.remove('hidden');
        bar.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', async () => {
            const action = b.dataset.act;
            try {
                await API.request('POST', '/cast/control', { deviceId: session.deviceId, action });
            } catch (err) {
                console.warn('[Cast] Control failed:', err.message);
            }
            if (action === 'stop') {
                bar.classList.add('hidden');
                CastControl.active = null;
            }
        }));
    },

    install(app) {
        const livePip = document.getElementById('btn-pip');
        CastControl.addButton('live', app.player, livePip?.parentElement, livePip);
        const watchPip = document.getElementById('watch-pip');
        CastControl.addButton('vod', app.pages.watch, watchPip?.parentElement, watchPip);
    }
};

if (typeof module !== 'undefined') module.exports = CastControl;
if (typeof window !== 'undefined') window.CastControl = CastControl;
