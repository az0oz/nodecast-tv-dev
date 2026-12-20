const express = require('express');
const router = express.Router();
const { settings } = require('../db');
const tmdb = require('../services/tmdb');

/**
 * GET /api/metadata?type=movie|series&name=...&year=...
 * 200 metadata | 404 not found | 503 TMDB not configured
 */
router.get('/', async (req, res) => {
    const { type, name, year } = req.query;
    if (!['movie', 'series'].includes(type) || !name || String(name).length > 200) {
        return res.status(400).json({ error: 'type (movie|series) and name are required' });
    }
    const apiKey = tmdb.getApiKey(await settings.get());
    if (!apiKey) return res.status(503).json({ error: 'TMDB not configured' });
    try {
        const data = await tmdb.lookup({ type, name, year }, apiKey);
        if (!data) return res.status(404).json({ error: 'No match' });
        res.set('Cache-Control', 'private, max-age=86400');
        res.json(data);
    } catch (err) {
        console.warn('[Metadata] TMDB lookup failed:', err.message);
        res.status(err.status === 401 ? 503 : 502).json({ error: err.message });
    }
});

module.exports = router;
