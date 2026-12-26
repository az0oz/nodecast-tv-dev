const express = require('express');
const router = express.Router();
const { settings } = require('../db');
const { getDb } = require('../db/sqlite');
const parental = require('../services/parental');

const limiter = parental.createLimiter(5, 60000);

async function state() {
    const s = await settings.get();
    return {
        enabled: !!s.parentalPinHash,
        keywords: s.parentalKeywords ?? parental.DEFAULT_KEYWORDS,
        hash: s.parentalPinHash || null
    };
}

/** GET /api/parental - is the lock on, and which keywords */
router.get('/', async (req, res) => {
    const { enabled, keywords } = await state();
    res.json({ enabled, keywords });
});

/** PUT /api/parental (admin) { pin?, keywords?, disable? } */
router.put('/', async (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { pin, keywords, disable } = req.body || {};
    const update = {};
    if (disable) {
        update.parentalPinHash = null;
    } else if (pin !== undefined) {
        if (!parental.validPin(pin)) return res.status(400).json({ error: 'PIN must be 4-8 digits' });
        update.parentalPinHash = parental.hashPin(pin);
    }
    if (keywords !== undefined) {
        update.parentalKeywords = parental.parseKeywords(keywords).join(', ');
    }
    await settings.update(update);
    const { enabled, keywords: kw } = await state();
    res.json({ enabled, keywords: kw });
});

/** POST /api/parental/unlock { pin } - rate limited per user */
router.post('/unlock', async (req, res) => {
    const key = `u${req.user?.id ?? req.ip}`;
    if (!limiter(key)) return res.status(429).json({ error: 'Too many attempts, wait a minute' });
    const { enabled, hash } = await state();
    if (!enabled) return res.json({ ok: true });
    // 403, not 401: the client treats 401 as an expired session and logs out
    if (!parental.verifyPin(req.body?.pin, hash)) return res.status(403).json({ error: 'Wrong PIN' });
    res.json({ ok: true });
});

/** GET /api/parental/check?sourceId&itemId[&name] - is this item locked (by its name or category)? */
router.get('/check', async (req, res) => {
    const { enabled, keywords } = await state();
    if (!enabled) return res.json({ locked: false });
    const names = [req.query.name];
    if (req.query.sourceId && req.query.itemId) {
        const row = getDb().prepare(`
            SELECT p.name, c.name AS category FROM playlist_items p
            LEFT JOIN categories c ON c.source_id = p.source_id AND c.category_id = p.category_id AND c.type = p.type
            WHERE p.source_id = ? AND p.item_id = ? AND p.type = COALESCE(?, p.type) LIMIT 1`)
            .get(Number(req.query.sourceId), String(req.query.itemId), req.query.type ? String(req.query.type) : null);
        if (row) names.push(row.name, row.category);
    }
    res.json({ locked: parental.isLocked(names, keywords) });
});

module.exports = router;
