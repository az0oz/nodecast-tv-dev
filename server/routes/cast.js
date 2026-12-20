const express = require('express');
const router = express.Router();
const { sources } = require('../db');
const { getDb } = require('../db/sqlite');
const xtreamApi = require('../services/xtreamApi');
const { CastManager, castMedia } = require('../services/castManager');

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

        let buildUrl = null;
        let directUrl = null;
        if (source.type === 'xtream') {
            const api = xtreamApi.createFromSource(source);
            const kind = { live: 'live', movie: 'vod', series: 'series' }[type];
            buildUrl = (ext) => api.buildStreamUrl(String(streamId), kind, ext);
        } else {
            const row = getDb().prepare(`SELECT stream_url FROM playlist_items WHERE source_id = ? AND item_id = ?`)
                .get(source.id, String(streamId));
            directUrl = row?.stream_url;
            if (!directUrl) return res.status(404).json({ error: 'Stream not found' });
        }

        const media = castMedia({ deviceType: device.type, type, buildUrl, directUrl, container });
        const safePoster = typeof poster === 'string' && /^https?:\/\//i.test(poster) ? poster : undefined;
        await mgr.play(deviceId, { ...media, title: String(title || '').slice(0, 200), poster: safePoster });
        res.json({ ok: true, device: { id: device.id, name: device.name, type: device.type } });
    } catch (err) {
        console.warn('[Cast] Play failed:', err.message);
        fail(res, err);
    }
});

/** POST /api/cast/control { deviceId, action: pause|resume|stop|volume|seek, value? } */
router.post('/control', async (req, res) => {
    const { deviceId, action, value } = req.body || {};
    try {
        await getManager().control(deviceId, action, value);
        res.json({ ok: true });
    } catch (err) {
        fail(res, err);
    }
});

// Tests inject a manager with fake devices
router.setManager = (m) => { manager = m; };

module.exports = router;
