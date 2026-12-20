const express = require('express');
const router = express.Router();
const { sources } = require('../db');
const { getDb } = require('../db/sqlite');

const TYPES = { live: 'channels', movie: 'movies', series: 'series' };
const MAX_LIMIT = 50;

function escapeLike(value) {
    return value.replace(/[\\%_]/g, ch => '\\' + ch);
}

/**
 * GET /api/search?q=term&limit=20
 * Searches channels, movies, series (by name) and upcoming EPG programmes (by title)
 * across all enabled sources. Results that start with the term rank first.
 */
router.get('/', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.status(400).json({ error: 'Query must be at least 2 characters' });
    if (q.length > 100) return res.status(400).json({ error: 'Query too long' });
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), MAX_LIMIT);

    try {
        const allSources = await sources.getAll();
        const enabled = allSources.filter(s => s.enabled);
        const sourceIds = enabled.map(s => s.id);
        const sourceNames = Object.fromEntries(enabled.map(s => [s.id, s.name]));
        const result = { channels: [], movies: [], series: [], programs: [] };
        if (!sourceIds.length) return res.json(result);

        const db = getDb();
        const placeholders = sourceIds.map(() => '?').join(',');
        const contains = `%${escapeLike(q)}%`;
        const prefix = `${escapeLike(q)}%`;

        const itemStmt = db.prepare(`
            SELECT i.source_id, i.item_id, i.name, i.stream_icon, i.category_id,
                   i.container_extension, i.rating, i.year, i.data
            FROM playlist_items i
            LEFT JOIN categories c
              ON c.source_id = i.source_id AND c.category_id = i.category_id AND c.type = i.type
            WHERE i.type = ? AND i.source_id IN (${placeholders})
              AND i.is_hidden = 0 AND COALESCE(c.is_hidden, 0) = 0
              AND i.name LIKE ? ESCAPE '\\'
            ORDER BY (i.name LIKE ? ESCAPE '\\') DESC, length(i.name) ASC
            LIMIT ?
        `);

        for (const [type, key] of Object.entries(TYPES)) {
            result[key] = itemStmt.all(type, ...sourceIds, contains, prefix, limit).map(row => {
                const data = JSON.parse(row.data || '{}');
                return {
                    sourceId: row.source_id,
                    sourceName: sourceNames[row.source_id],
                    id: row.item_id,
                    name: row.name,
                    icon: row.stream_icon || data.cover || null,
                    categoryId: row.category_id,
                    containerExtension: row.container_extension,
                    rating: row.rating,
                    year: row.year,
                    epgChannelId: data.epg_channel_id || data.tvgId || null,
                    streamUrl: data.stream_url || null
                };
            });
        }

        // Programmes airing now or in the next 24h
        const now = Date.now();
        const programs = db.prepare(`
            SELECT channel_id, source_id, start_time, end_time, title, description
            FROM epg_programs
            WHERE source_id IN (${placeholders}) AND end_time > ? AND start_time < ?
              AND title LIKE ? ESCAPE '\\'
            ORDER BY start_time ASC
            LIMIT ?
        `).all(...sourceIds, now, now + 24 * 3600 * 1000, contains, limit);

        // Attach the first visible live channel that carries each EPG id (EPG may come from another source)
        const epgIds = [...new Set(programs.map(p => p.channel_id))];
        const channelByEpg = new Map();
        if (epgIds.length) {
            const idPh = epgIds.map(() => '?').join(',');
            const rows = db.prepare(`
                SELECT source_id, item_id, name, stream_icon,
                       COALESCE(json_extract(data, '$.epg_channel_id'), json_extract(data, '$.tvgId')) AS epg_id
                FROM playlist_items
                WHERE type = 'live' AND is_hidden = 0 AND source_id IN (${placeholders})
                  AND COALESCE(json_extract(data, '$.epg_channel_id'), json_extract(data, '$.tvgId')) IN (${idPh})
            `).all(...sourceIds, ...epgIds);
            for (const r of rows) if (!channelByEpg.has(r.epg_id)) channelByEpg.set(r.epg_id, r);
        }

        result.programs = programs.map(p => {
            const ch = channelByEpg.get(p.channel_id);
            return {
                title: p.title,
                description: p.description,
                start: p.start_time,
                end: p.end_time,
                live: p.start_time <= now && p.end_time > now,
                channel: ch ? {
                    sourceId: ch.source_id,
                    id: ch.item_id,
                    name: ch.name,
                    icon: ch.stream_icon
                } : null
            };
        });

        res.json(result);
    } catch (err) {
        console.error('[Search] Error:', err);
        res.status(500).json({ error: 'Search failed' });
    }
});

module.exports = router;
