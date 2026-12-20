const express = require('express');
const router = express.Router();
const { sources } = require('../db');
const { getDb } = require('../db/sqlite');
const { buildTimeshiftUrl, validateWindow } = require('../services/catchup');

/**
 * GET /api/catchup/:sourceId/:streamId?start=<ms>&end=<ms>
 * Returns { url } for replaying a past programme from the provider's archive.
 * In-progress programmes ("start over") are capped at now.
 */
router.get('/:sourceId/:streamId', async (req, res) => {
    try {
        const sourceId = Number(req.params.sourceId);
        const { streamId } = req.params;
        const start = Number(req.query.start);
        const now = Date.now();
        const end = Math.min(Number(req.query.end), now);

        const source = await sources.getById(sourceId);
        if (!source || !source.enabled || source.type !== 'xtream') {
            return res.status(404).json({ error: 'Xtream source not found' });
        }
        const row = getDb().prepare(`
            SELECT json_extract(data, '$.tv_archive') AS tvArchive,
                   json_extract(data, '$.tv_archive_duration') AS tvArchiveDuration
            FROM playlist_items WHERE source_id = ? AND type = 'live' AND item_id = ?
        `).get(sourceId, String(streamId));
        if (!row) return res.status(404).json({ error: 'Channel not found' });

        const error = validateWindow(row, start, end, now);
        if (error) return res.status(400).json({ error });

        res.json({ url: buildTimeshiftUrl(source, streamId, start, end), start, end });
    } catch (err) {
        console.error('[Catchup] Error:', err);
        res.status(500).json({ error: 'Catch-up failed' });
    }
});

module.exports = router;
