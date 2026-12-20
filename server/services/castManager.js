/**
 * CastManager - discovers TVs on the LAN and plays streams on them, server-side.
 *
 * Built on two widely used libraries (from the WebTorrent ecosystem):
 *   - chromecasts : Chromecast / Google TV (mDNS + castv2)
 *   - dlnacasts   : DLNA / UPnP media renderers (most Samsung, LG, Sony smart TVs)
 *
 * The TV gets nodecast's own H.264/AAC stream through a one-off link (see castStreams.js),
 * so it never needs nodecast credentials and works from any browser (including phones).
 * Docker: discovery needs `network_mode: host`.
 */
const EventEmitter = require('events');

const IDLE_STOP_MS = 10 * 60 * 1000; // stop discovery after 10 min with no requests

class CastManager extends EventEmitter {
    /**
     * @param {object} [backends] - injectable for tests: { chromecast: () => browser, dlna: () => browser }
     *   A browser is an EventEmitter emitting 'update' with players and exposing players[] and update().
     */
    constructor(backends) {
        super();
        this.backends = backends || {
            chromecast: () => require('chromecasts')(),
            dlna: () => require('dlnacasts')()
        };
        this.browsers = {};
        this.devices = new Map(); // id -> { id, name, type, host, player }
        this.sessions = new Map(); // deviceId -> { title, startedAt, url }
        this.idleTimer = null;
    }

    /** "Smart-TV-Pro-2dc30fa4557529dfcf9a34ace268fad1" -> "Smart-TV-Pro". Pure. */
    static displayName(name) {
        const clean = String(name || '').replace(/[-_ ]?[0-9a-f]{32}$/i, '').trim();
        return clean || String(name || '');
    }

    static deviceId(type, player) {
        return `${type}:${player.host || ''}:${player.name || ''}`.replace(/\s+/g, '_');
    }

    start() {
        for (const [type, create] of Object.entries(this.backends)) {
            if (this.browsers[type]) continue;
            try {
                const browser = create();
                browser.on('update', (player) => this.addDevice(type, player));
                browser.on?.('error', (err) => console.warn(`[Cast] ${type} discovery error:`, err.message));
                (browser.players || []).forEach(p => this.addDevice(type, p));
                this.browsers[type] = browser;
            } catch (err) {
                console.warn(`[Cast] ${type} discovery unavailable:`, err.message);
            }
        }
        this.touch();
    }

    touch() {
        clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => this.stopDiscovery(), IDLE_STOP_MS);
        this.idleTimer.unref?.();
    }

    stopDiscovery() {
        for (const browser of Object.values(this.browsers)) {
            try { browser.destroy?.(); } catch { /* ignore */ }
        }
        this.browsers = {};
    }

    addDevice(type, player) {
        if (!player?.name) return;
        const id = CastManager.deviceId(type, player);
        this.devices.set(id, { id, name: CastManager.displayName(player.name), type, host: player.host || null, player });
        this.emit('devices');
    }

    refresh() {
        this.start();
        for (const browser of Object.values(this.browsers)) {
            try { browser.update?.(); } catch { /* ignore */ }
        }
    }

    list() {
        this.start();
        return [...this.devices.values()].map(({ id, name, type, host }) => ({
            id, name, type, host, casting: this.sessions.get(id) || null
        }));
    }

    getPlayer(deviceId) {
        const device = this.devices.get(deviceId);
        if (!device) throw Object.assign(new Error('Device not found'), { status: 404 });
        this.touch();
        return device;
    }

    /**
     * @param {string} deviceId
     * @param {{url: string, title?: string, contentType?: string, poster?: string, live?: boolean}} media
     */
    play(deviceId, media) {
        const device = this.getPlayer(deviceId);
        const opts = {
            title: media.title || 'nodecast-tv',
            type: media.contentType,
            streamType: media.live ? 'LIVE' : 'BUFFERED'
        };
        if (media.poster) opts.images = [media.poster];
        return new Promise((resolve, reject) => {
            device.player.play(media.url, opts, (err) => {
                if (err) return reject(Object.assign(err, { status: 502 }));
                this.sessions.set(deviceId, { title: opts.title, startedAt: Date.now(), url: media.url });
                this.emit('devices');
                resolve();
            });
        });
    }

    /** Normalised playback state from the TV. */
    status(deviceId) {
        const { player } = this.getPlayer(deviceId);
        return new Promise((resolve) => {
            if (typeof player.status !== 'function') return resolve({ state: 'UNKNOWN' });
            const timer = setTimeout(() => resolve({ state: 'UNKNOWN' }), 5000);
            player.status((err, status) => {
                clearTimeout(timer);
                resolve(CastManager.normalizeStatus(err ? null : status, this.sessions.has(deviceId)));
            });
        });
    }

    /** Chromecast media status or DLNA status -> { state, idleReason, volume }. Pure. */
    static normalizeStatus(status, casting) {
        if (!status) return { state: casting ? 'UNKNOWN' : 'IDLE' };
        const state = String(status.playerState || status.TransportState || 'UNKNOWN').toUpperCase()
            .replace('PAUSED_PLAYBACK', 'PAUSED').replace('STOPPED', 'IDLE').replace('TRANSITIONING', 'BUFFERING');
        const volume = status.volume?.level ?? status.volume ?? null;
        return { state, idleReason: status.idleReason || null, volume: typeof volume === 'number' ? volume : null };
    }

    control(deviceId, action, value) {
        const { player } = this.getPlayer(deviceId);
        const actions = {
            pause: (cb) => player.pause(cb),
            resume: (cb) => player.resume(cb),
            stop: (cb) => player.stop(cb),
            volume: (cb) => player.volume(Math.max(0, Math.min(1, Number(value))), cb),
            seek: (cb) => player.seek(Math.max(0, Number(value) || 0), cb)
        };
        if (!actions[action]) return Promise.reject(Object.assign(new Error('Unknown action'), { status: 400 }));
        return new Promise((resolve, reject) => {
            actions[action]((err) => {
                if (err) return reject(Object.assign(err, { status: 502 }));
                if (action === 'stop') this.sessions.delete(deviceId);
                resolve();
            });
        });
    }
}

module.exports = { CastManager };
