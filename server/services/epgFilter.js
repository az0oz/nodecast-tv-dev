/**
 * Keep only the guide channels of an external EPG feed that match a channel
 * the user actually has (by guide ID or normalized name). Regional feeds list
 * hundreds of channels; sending all of them would bloat the guide.
 */
const { getDb } = require('../db/sqlite');
const EpgMatch = require('../../public/js/utils/epgMatch');

const TTL_MS = 10 * 60 * 1000;
const cache = new Map(); // sourceId -> { at, ids }

/** Guide IDs and name keys of every live channel from enabled playlist sources. Pure on its input. */
function liveKeys(rows) {
    const ids = new Set();
    const keys = new Set();
    for (const r of rows) {
        if (r.epg_id) {
            ids.add(r.epg_id);
            const k = EpgMatch.normalize(r.epg_id);
            if (k.length > 1) keys.add(k);
        }
        const k = EpgMatch.normalize(r.name);
        if (k.length > 1) keys.add(k);
    }
    return { ids, keys };
}

/** Which guide channels are wanted. Pure: epgChannels [{id, name}], live from liveKeys(). */
function matchedIds(epgChannels, live) {
    const out = new Set();
    for (const ch of epgChannels) {
        if (live.ids.has(ch.id) || live.keys.has(EpgMatch.normalize(ch.id)) || live.keys.has(EpgMatch.normalize(ch.name))) {
            out.add(ch.id);
        }
    }
    return out;
}

function getMatchedIds(sourceId, enabledSourceIds, now = Date.now()) {
    const hit = cache.get(sourceId);
    if (hit && now - hit.at < TTL_MS) return hit.ids;
    const db = getDb();
    const ph = enabledSourceIds.map(() => '?').join(',') || 'NULL';
    const rows = db.prepare(`
        SELECT name, COALESCE(json_extract(data, '$.epg_channel_id'), json_extract(data, '$.tvgId')) AS epg_id
        FROM playlist_items WHERE type = 'live' AND source_id IN (${ph})`).all(...enabledSourceIds);
    const epgChannels = db.prepare(`SELECT item_id AS id, name FROM playlist_items WHERE source_id = ? AND type = 'epg_channel'`).all(sourceId);
    const ids = matchedIds(epgChannels, liveKeys(rows));
    cache.set(sourceId, { at: now, ids });
    return ids;
}

function clear(sourceId) {
    if (sourceId === undefined) cache.clear();
    else cache.delete(sourceId);
}

module.exports = { liveKeys, matchedIds, getMatchedIds, clear };
