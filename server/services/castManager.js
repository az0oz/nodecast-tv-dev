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
const dnsPromises = require('dns').promises;

const IDLE_STOP_MS = 10 * 60 * 1000; // stop discovery after 10 min with no requests
const PLAY_TIMEOUT_MS = 25000;
const CONTROL_TIMEOUT_MS = 10000;

/** Run a callback-style TV call with a time limit, so an unreachable TV can't hang a request. */
function withTimeout(run, ms, message) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Object.assign(new Error(message), { status: 504 })), ms);
        run((err, value) => {
            clearTimeout(timer);
            if (err) reject(Object.assign(err, { status: err.status || 502 }));
            else resolve(value);
        });
    });
}

class CastManager extends EventEmitter {
    /**
     * @param {object} [backends] - injectable for tests: { chromecast: () => browser, dlna: () => browser }
     *   A browser is an EventEmitter emitting 'update' with players and exposing players[] and update().
     */
    constructor(backends, { lookup } = {}) {
        super();
        this.lookup = lookup || ((host) => dnsPromises.lookup(host, { family: 4 }));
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
        if (!player.__nodecast) {
            // Remember the discovered (often mDNS ".local") name: player.host may later be swapped for the IP
            player.__nodecast = { host: player.host || null, ip: null };
            // Cast libraries report connection failures as 'error' events; unhandled, they would crash the server
            player.on?.('error', (err) => {
                player.__nodecast.lastError = err;
                console.warn(`[Cast] ${CastManager.displayName(player.name)}: ${err.code || err.message}`);
            });
        }
        const host = player.__nodecast.host;
        const id = CastManager.deviceId(type, { host, name: player.name });
        this.devices.set(id, { id, name: CastManager.displayName(player.name), type, host, player });
        this.emit('devices');
    }

    /**
     * Point the player at the TV's IP. Chromecasts are discovered by mDNS name, which Windows
     * doesn't always resolve; the last good IP is kept so a flaky lookup doesn't break casting.
     */
    async ensureReachable(device) {
        const meta = device.player.__nodecast || {};
        const host = meta.host || device.player.host;
        if (!host || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return;
        try {
            const { address } = await Promise.race([
                this.lookup(host),
                new Promise((_, reject) => setTimeout(() => reject(new Error('lookup timed out')), 4000))
            ]);
            meta.ip = address;
        } catch { /* keep the last known IP */ }
        if (meta.ip) device.player.host = meta.ip;
        else throw Object.assign(new Error(`${device.name} isn't reachable. Make sure the TV is on and on the same network.`), { status: 504 });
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
        const unreachable = `${device.name} didn't respond. Make sure the TV is on and on the same network.`;
        return this.ensureReachable(device)
            .then(() => withTimeout(cb => device.player.play(media.url, opts, cb), PLAY_TIMEOUT_MS, unreachable))
            .then(() => {
                this.sessions.set(deviceId, { title: opts.title, startedAt: Date.now(), url: media.url, media });
                this.emit('devices');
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

    /** Reload the current live stream on the TV: a fresh load starts at the live edge. */
    goLive(deviceId) {
        const media = this.sessions.get(deviceId)?.media;
        if (!media) return Promise.reject(Object.assign(new Error('Nothing is casting'), { status: 409 }));
        return this.play(deviceId, media);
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
        if (action === 'stop') this.sessions.delete(deviceId); // stopping must always end our side
        return withTimeout(cb => actions[action](cb), CONTROL_TIMEOUT_MS, "The TV didn't respond");
    }
}

module.exports = { CastManager };
