/**
 * Cast streams - what a TV actually plays.
 *
 * Raw provider URLs don't work on TVs: providers send broken redirects, no CORS headers
 * (the Chromecast receiver loads HLS with XHR) and codecs many TVs can't decode (HEVC, AC3).
 * So each cast gets nodecast's own H.264/AAC output - an HLS transcode session for Chromecast,
 * an MPEG-TS pipe for DLNA - behind a one-off unguessable token, served from the LAN address
 * the TV can reach. A stream ends when casting stops or the TV stops fetching it.
 */
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');
const dns = require('dns').promises;
const dgram = require('dgram');
const transcodeSession = require('./transcodeSession');
const { resolveStreamUrl } = require('./streamRedirect');

const IDLE_MS = 45 * 1000;          // TV stopped fetching -> end the stream
const FIRST_HIT_MS = 90 * 1000;     // TV never started fetching
const streams = new Map();          // token -> stream
let sweeper = null;

/** Should the TV get the source video as-is? Pure. */
function videoModeFor(info) {
    return String(info?.video || '').toLowerCase().includes('h264') ? 'copy' : 'encode';
}

/** Can a Chromecast play this VOD file directly (no transcode)? Pure. */
function directVodOk(info, container) {
    return /^(mp4|m4v)$/i.test(String(container || ''))
        && videoModeFor(info) === 'copy'
        && /aac|mp3/i.test(String(info?.audio || ''));
}

/** Pick the server address the TV can reach: same subnet as the TV first. Pure (interfaces injectable). */
function lanAddress(deviceHost, interfaces = os.networkInterfaces(), strict = false) {
    const toInt = (ip) => ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
    const candidates = Object.values(interfaces).flat()
        .filter(a => a && (a.family === 'IPv4' || a.family === 4) && !a.internal);
    if (deviceHost && /^\d+\.\d+\.\d+\.\d+$/.test(deviceHost)) {
        const host = toInt(deviceHost);
        const same = candidates.find(a => a.netmask && ((toInt(a.address) & toInt(a.netmask)) >>> 0) === ((host & toInt(a.netmask)) >>> 0));
        if (same) return same.address;
    }
    if (strict) return null;
    const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
    return (candidates.find(a => isPrivate(a.address)) || candidates[0])?.address || '127.0.0.1';
}

/** Local address of the default network route (no packets are sent). */
function defaultRouteAddress() {
    return new Promise((resolve) => {
        const socket = dgram.createSocket('udp4');
        socket.once('error', () => { socket.close(); resolve(null); });
        socket.connect(9, '8.8.8.8', () => {
            const { address } = socket.address();
            socket.close();
            resolve(address);
        });
    });
}

/**
 * Base URL the TV uses to reach nodecast (CAST_BASE_URL overrides, e.g. behind Docker/NAT).
 * TVs are often listed by mDNS name (xxx.local), so resolve it to match the right adapter;
 * otherwise use the default route - never a virtual adapter (WSL/Hyper-V/VPN) the TV can't reach.
 */
async function baseUrl(deviceHost, port, { lookup = (h) => dns.lookup(h, { family: 4 }), routeAddress = defaultRouteAddress } = {}) {
    if (process.env.CAST_BASE_URL) return process.env.CAST_BASE_URL.replace(/\/+$/, '');
    let ip = deviceHost;
    if (deviceHost && !/^\d+\.\d+\.\d+\.\d+$/.test(deviceHost)) {
        ip = await lookup(deviceHost).then(r => r.address).catch(() => null);
    }
    const sameSubnet = ip ? lanAddress(ip) : null;
    const matched = sameSubnet && ip && lanAddress(ip, undefined, true);
    const address = matched || await routeAddress().catch(() => null) || sameSubnet || '127.0.0.1';
    return `http://${address}:${port}`;
}

function ensureSweeper() {
    if (sweeper) return;
    sweeper = setInterval(() => sweep().catch(() => {}), 15000);
    sweeper.unref?.();
}

async function sweep(now = Date.now()) {
    for (const [token, s] of streams) {
        const quiet = s.lastHit ? now - s.lastHit > IDLE_MS : now - s.createdAt > FIRST_HIT_MS;
        if (quiet) {
            console.log(`[Cast] TV stopped fetching, ending stream for ${s.deviceId}`);
            await release(token);
        }
    }
}

const prepares = new Map(); // deviceId -> number of the latest request

/**
 * Prepare a stream for a device. Replaces any stream that device already had (zapping),
 * so a one-connection provider is never asked for two streams.
 * @returns {Promise<{token: string, path: string, contentType: string, live: boolean, direct?: string}>}
 */
async function prepare({ deviceId, deviceType, providerUrl, live, container, ownerId, ffmpegPath, ffprobe, settings, userAgent }) {
    // Quick channel changes overlap: only the latest may keep a stream
    const turn = (prepares.get(deviceId) || 0) + 1;
    prepares.set(deviceId, turn);
    const assertLatest = () => {
        if (prepares.get(deviceId) !== turn) throw Object.assign(new Error('Another channel was chosen'), { status: 409 });
    };
    await releaseDevice(deviceId);
    ensureSweeper();
    const url = await resolveStreamUrl(providerUrl, { userAgent });
    const info = ffprobe ? await ffprobe(url).catch(() => null) : null;
    assertLatest();
    const token = crypto.randomBytes(24).toString('hex');
    const base = { token, deviceId, ownerId, url, info, live, createdAt: Date.now(), lastHit: 0, ffmpegPath, userAgent };

    // VOD that a Chromecast can already play: hand over the (repaired) file URL
    if (!live && deviceType === 'chromecast' && directVodOk(info, container)) {
        return { token: null, direct: url, contentType: 'video/mp4', live: false };
    }

    if (deviceType !== 'chromecast') {
        // DLNA renderers take one continuous MPEG-TS stream; ffmpeg starts when the TV connects
        streams.set(token, { ...base, kind: 'ts' });
        return { token, path: `/cast/${token}/stream.ts`, contentType: 'video/mp2t', live };
    }

    const session = await transcodeSession.createSession(url, {
        ownerId: `cast:${ownerId}`,
        isLive: !!live,
        ffmpegPath,
        userAgent,
        hwEncoder: settings.hwEncoder || 'software',
        maxResolution: settings.maxResolution || '1080p',
        quality: settings.quality || 'medium',
        audioMixPreset: settings.audioMixPreset || 'auto',
        videoMode: videoModeFor(info),
        videoCodec: info?.video,
        audioCodec: info?.audio,
        audioChannels: info?.audioChannels,
        videoHeight: info?.height
    });
    streams.set(token, { ...base, kind: 'hls', sessionId: session.id });
    try {
        assertLatest();
        await session.start();
        if (!await session.waitForPlaylist(20000)) throw new Error('The stream did not start in time');
        assertLatest();
    } catch (err) {
        await release(token);
        throw Object.assign(new Error(err.message || 'The stream did not start'), { status: err.status || 502 });
    }
    return { token, path: `/cast/${token}/stream.m3u8`, contentType: 'application/x-mpegURL', live };
}

/** Health of the stream a device is watching: running | starting | reconnecting | error | null. */
function streamState(deviceId) {
    for (const s of streams.values()) {
        if (s.deviceId !== deviceId) continue;
        if (s.kind !== 'hls') return 'running';
        const session = transcodeSession.getSession(s.sessionId);
        return session ? session.status : 'error';
    }
    return null;
}

function get(token) {
    const s = streams.get(token);
    if (s && !s.lastHit) console.log(`[Cast] TV connected to the stream for ${s.deviceId}`);
    if (s) s.lastHit = Date.now();
    return s || null;
}

/** ffmpeg arguments for the DLNA MPEG-TS stream. Pure. */
function tsArgs(s) {
    const encode = videoModeFor(s.info) === 'encode';
    return [
        '-hide_banner', '-loglevel', 'warning',
        '-protocol_whitelist', 'http,https,tls,tcp,hls,crypto',
        '-user_agent', s.userAgent || 'Mozilla/5.0',
        '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '10',
        '-i', s.url,
        '-map', '0:v:0', '-map', '0:a:0?',
        ...(encode ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p'] : ['-c:v', 'copy']),
        '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
        '-f', 'mpegts', 'pipe:1'
    ];
}

/** Pipe the DLNA stream into an HTTP response. */
function pipeTs(s, res) {
    s.proc?.kill('SIGKILL');
    const proc = spawn(s.ffmpegPath || 'ffmpeg', tsArgs(s), { windowsHide: true });
    s.proc = proc;
    proc.on('error', (err) => { // unhandled, a missing ffmpeg would crash the server
        console.error('[Cast] Failed to start FFmpeg:', err.message);
        if (!res.headersSent) res.sendStatus(500);
        else res.destroy();
    });
    res.setHeader('Content-Type', 'video/mp2t');
    proc.stdout.on('data', () => { s.lastHit = Date.now(); });
    proc.stdout.pipe(res);
    proc.stderr.on('data', () => {});
    res.on('close', () => { if (s.proc === proc) { proc.kill('SIGKILL'); s.proc = null; } });
}

async function release(token) {
    const s = streams.get(token);
    if (!s) return;
    streams.delete(token);
    s.proc?.kill('SIGKILL');
    if (s.sessionId) await transcodeSession.removeSession(s.sessionId).catch(() => {});
}

async function releaseDevice(deviceId) {
    for (const [token, s] of [...streams]) if (s.deviceId === deviceId) await release(token);
}

function _reset() { for (const token of [...streams.keys()]) streams.delete(token); }

module.exports = { prepare, get, streamState, release, releaseDevice, sweep, pipeTs, tsArgs, lanAddress, baseUrl, videoModeFor, directVodOk, _reset, _streams: streams };
