/**
 * TMDB metadata enrichment (backdrops, plot, cast, trailer) for thin provider data.
 * Uses the public TMDB v3 API with a user-supplied key; results are cached in SQLite
 * (30 days for hits, 1 day for misses) the same way Jellyfin-style tools do.
 */
const { getDb } = require('../db/sqlite');

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p';
const HIT_TTL = 30 * 86400000;
const MISS_TTL = 86400000;

/**
 * Strip provider noise from a title: "|AR| Ray Gunn (2026) [4K]" -> { title: 'Ray Gunn', year: 2026 }
 */
function cleanTitle(raw) {
    let name = String(raw || '');
    let year = null;
    const y = name.match(/[([\s-]((?:19|20)\d{2})[)\]]?\s*$/) || name.match(/\(((?:19|20)\d{2})\)/);
    if (y) year = Number(y[1]);
    name = name
        .replace(/^\s*(\|[^|]{1,12}\||\[[^\]]{1,12}\]|[A-Z]{2,4}\s*[:|-])\s*/i, '') // |AR| / [EN] / AR: prefixes
        .replace(/\((?:19|20)\d{2}\)/g, ' ')
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/\b(4K|UHD|FHD|HD|SD|HEVC|H\.?26[45]|1080p|720p|2160p|MULTI|SUB|DUB(BED)?|VOSTFR)\b/gi, ' ')
        .replace(/\s(?:19|20)\d{2}\s*$/, ' ')
        .replace(/[._]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return { title: name, year };
}

function getApiKey(settings) {
    return process.env.TMDB_API_KEY || settings?.tmdbApiKey || '';
}

function ensureTable() {
    getDb().exec(`
        CREATE TABLE IF NOT EXISTS metadata_cache (
            key TEXT PRIMARY KEY,
            data JSON,
            fetched_at INTEGER NOT NULL
        );
    `);
}

function normalize(type, d) {
    const trailer = (d.videos?.results || []).find(v => v.site === 'YouTube' && v.type === 'Trailer')
        || (d.videos?.results || []).find(v => v.site === 'YouTube');
    return {
        tmdbId: d.id,
        type,
        title: d.title || d.name,
        overview: d.overview || '',
        year: (d.release_date || d.first_air_date || '').slice(0, 4) || null,
        rating: d.vote_average ? Math.round(d.vote_average * 10) / 10 : null,
        runtime: d.runtime || d.episode_run_time?.[0] || null,
        genres: (d.genres || []).map(g => g.name),
        poster: d.poster_path ? `${IMG}/w500${d.poster_path}` : null,
        backdrop: d.backdrop_path ? `${IMG}/w1280${d.backdrop_path}` : null,
        trailer: trailer ? `https://www.youtube.com/watch?v=${trailer.key}` : null,
        cast: (d.credits?.cast || []).slice(0, 12).map(c => ({
            name: c.name,
            character: c.character || '',
            photo: c.profile_path ? `${IMG}/w185${c.profile_path}` : null
        }))
    };
}

/**
 * @param {{type: 'movie'|'series', name: string, year?: number}} query
 * @returns {Promise<object|null>} normalized metadata or null when not found
 */
async function lookup(query, apiKey, { fetchImpl = fetch, now = Date.now() } = {}) {
    const type = query.type === 'series' ? 'series' : 'movie';
    const cleaned = cleanTitle(query.name);
    const year = Number(query.year) || cleaned.year || null;
    if (!cleaned.title) return null;

    ensureTable();
    const db = getDb();
    const key = `${type}:${cleaned.title.toLowerCase()}:${year || ''}`;
    const cached = db.prepare('SELECT data, fetched_at FROM metadata_cache WHERE key = ?').get(key);
    if (cached) {
        const data = JSON.parse(cached.data);
        if (now - cached.fetched_at < (data ? HIT_TTL : MISS_TTL)) return data;
    }

    const kind = type === 'series' ? 'tv' : 'movie';
    const get = async (path, params) => {
        const url = new URL(API + path);
        url.searchParams.set('api_key', apiKey);
        for (const [k, v] of Object.entries(params || {})) if (v != null) url.searchParams.set(k, v);
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(10000) });
        if (res.status === 401) throw Object.assign(new Error('Invalid TMDB API key'), { status: 401 });
        if (!res.ok) throw new Error(`TMDB ${res.status}`);
        return res.json();
    };

    const yearParam = kind === 'tv' ? 'first_air_date_year' : 'year';
    let search = await get(`/search/${kind}`, { query: cleaned.title, [yearParam]: year, include_adult: 'false' });
    if (!search.results?.length && year) {
        // "Blade Runner 2049": the trailing number may be part of the title, not a year
        const withNumber = cleaned.year ? `${cleaned.title} ${cleaned.year}` : cleaned.title;
        search = await get(`/search/${kind}`, { query: withNumber, include_adult: 'false' });
        if (!search.results?.length && withNumber !== cleaned.title) {
            search = await get(`/search/${kind}`, { query: cleaned.title, include_adult: 'false' });
        }
    }
    const hit = search.results?.[0];
    let result = null;
    if (hit) {
        const details = await get(`/${kind}/${hit.id}`, { append_to_response: 'videos,credits' });
        result = normalize(type, details);
    }
    db.prepare(`INSERT INTO metadata_cache (key, data, fetched_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at`)
        .run(key, JSON.stringify(result), now);
    return result;
}

module.exports = { cleanTitle, lookup, getApiKey, normalize };
