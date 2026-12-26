const express = require('express');
const router = express.Router();
const db = require('../db');
const { sources } = db;
const { getDb } = require('../db/sqlite');
const xtreamApi = require('../services/xtreamApi');
const { CastManager } = require('../services/castManager');
let castStreams = require('../services/castStreams');
const { probeStream, analyzeProbeResult } = require('./probe');

let manager = null;
const getManager = () => (manager ||= new CastManager());

const fail = (res, err) => res.status(err.status || 500).json({ error: err.message || 'Cast failed' });

/** GET /api/cast/devices - TVs found on the network (starts discovery on first call) */
router.get('/devices', (req, res) => {
    try { res.json(getManager().list()); } catch (err) { fail(res, err); }
});

/** POST /api/cast/refresh - search the network again */
router.post('/refresh', (req, res) => {
    try { getManager().refresh(); res.json({ ok: true }); } catch (err) { fail(res, err); }
});

/**
 * POST /api/cast/play
 * { deviceId, sourceId, streamId, type: 'live'|'movie'|'series', container?, title?, poster? }
 * The stream URL is resolved here from the stored source, never taken from the client.
 */
router.post('/play', async (req, res) => {
    const { deviceId, sourceId, streamId, type, container, title, poster } = req.body || {};
    if (!deviceId || !streamId || !['live', 'movie', 'series'].includes(type)) {
        return res.status(400).json({ error: 'deviceId, streamId and type are required' });
    }
    try {
        const mgr = getManager();
        const device = mgr.getPlayer(deviceId);
        const source = await sources.getById(Number(sourceId));
        if (!source || !source.enabled) return res.status(404).json({ error: 'Source not found' });

        let providerUrl = null;
        if (source.type === 'xtream') {
            const api = xtreamApi.createFromSource(source);
            const kind = { live: 'live', movie: 'vod', series: 'series' }[type];
            providerUrl = api.buildStreamUrl(String(streamId), kind, type === 'live' ? 'ts' : String(container || 'mp4'));
        } else {
            const row = getDb().prepare(`
                SELECT COALESCE(stream_url, json_extract(data, '$.stream_url')) AS stream_url
                FROM playlist_items WHERE source_id = ? AND type = ? AND item_id = ?`)
                .get(source.id, type, String(streamId));
            providerUrl = row?.stream_url;
            if (!providerUrl) return res.status(404).json({ error: 'Stream not found' });
        }

        const settings = await db.settings.get();
        const userAgent = db.getUserAgent(settings);
        const ffprobePath = req.app.locals.ffprobePath;
        const stream = await castStreams.prepare({
            deviceId, deviceType: device.type, providerUrl, live: type === 'live', container,
            ownerId: req.user?.id ?? 'anon', ffmpegPath: req.app.locals.ffmpegPath || 'ffmpeg', settings, userAgent,
            ffprobe: ffprobePath ? async (url) => analyzeProbeResult(await probeStream(url, ffprobePath, userAgent, 15000), url) : null
        });
        const url = stream.direct || (await castStreams.baseUrl(device.host, req.socket.localPort)) + stream.path;
        const safePoster = typeof poster === 'string' && /^https?:\/\//i.test(poster) ? poster : undefined;
        try {
            await mgr.play(deviceId, { url, contentType: stream.contentType, live: stream.live, title: String(title || '').slice(0, 200), poster: safePoster });
        } catch (err) {
            if (stream.token) await castStreams.release(stream.token);
            throw Object.assign(new Error(`The TV could not load the stream (${err.message})`), { status: 502 });
        }
        res.json({ ok: true, device: { id: device.id, name: device.name, type: device.type } });
    } catch (err) {
        console.warn('[Cast] Play failed:', err.message);
        fail(res, err);
    }
});

/** GET /api/cast/status?deviceId= - what the TV is doing: { state, idleReason, volume } */
router.get('/status', async (req, res) => {
    try {
        const deviceId = String(req.query.deviceId || '');
        const status = await getManager().status(deviceId);
        res.json({ ...status, stream: castStreams.streamState?.(deviceId) ?? null });
    } catch (err) { fail(res, err); }
});

/** POST /api/cast/control { deviceId, action: pause|resume|stop|volume|seek, value? } */
router.post('/control', async (req, res) => {
    const { deviceId, action, value } = req.body || {};
    try {
        if (action === 'stop') {
            // Free the provider connection first: the TV may be stuck and slow to answer
            await castStreams.releaseDevice(deviceId);
            await getManager().control(deviceId, 'stop').catch(() => {});
            return res.json({ ok: true });
        }
        if (action === 'live') {
            // Back to the live edge: reload the running stream, or rebuild it if it has ended
            const state = castStreams.streamState?.(deviceId);
            if (!['running', 'starting', 'reconnecting'].includes(state)) return res.status(409).json({ error: 'The stream has ended', restart: true });
            await getManager().goLive(deviceId);
            return res.json({ ok: true });
        }
        await getManager().control(deviceId, action, value);
        res.json({ ok: true });
    } catch (err) {
        fail(res, err);
    }
});

// Tests inject a manager with fake devices and a fake stream builder
router.setManager = (m) => { manager = m; };
router.setStreams = (s) => { castStreams = s; };

module.exports = router;
