/**
 * CastManager - discovers TVs on the LAN and plays streams on them, server-side.
 *
 * Built on two widely used libraries (from the WebTorrent ecosystem):
 *   - chromecasts : Chromecast / Google TV (mDNS + castv2)
 *   - dlnacasts   : DLNA / UPnP media renderers (most Samsung, LG, Sony smart TVs)
 *
 * The server sends the provider URL straight to the TV, so the TV never needs
 * nodecast credentials and works from any browser (including phones).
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
        this.devices.set(id, { id, name: player.name, type, host: player.host || null, player });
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

/**
 * Pick the URL and MIME type the TV should get.
 * Chromecast handles HLS best; DLNA renderers handle MPEG-TS / MP4 best.
 */
function castMedia({ deviceType, type, buildUrl, directUrl, container }) {
    if (type === 'live') {
        if (directUrl) return { url: directUrl, contentType: /\.m3u8(\?|$)/i.test(directUrl) ? 'application/x-mpegURL' : 'video/mp2t', live: true };
        return deviceType === 'chromecast'
            ? { url: buildUrl('m3u8'), contentType: 'application/x-mpegURL', live: true }
            : { url: buildUrl('ts'), contentType: 'video/mp2t', live: true };
    }
    const ext = String(container || 'mp4').toLowerCase();
    const mime = { mp4: 'video/mp4', m4v: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', ts: 'video/mp2t', avi: 'video/x-msvideo', m3u8: 'application/x-mpegURL' }[ext] || 'video/mp4';
    return { url: directUrl || buildUrl(ext), contentType: mime, live: false };
}

module.exports = { CastManager, castMedia };
