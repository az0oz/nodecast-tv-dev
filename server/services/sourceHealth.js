/**
 * Source health: is each provider reachable, is the account active, when does it
 * expire, how many connections are allowed/in use, and how did the last sync go.
 */
const { getDb } = require('../db/sqlite');
const { XtreamApi } = require('./xtreamApi');
const { fetchRepaired } = require('./streamRedirect');

const TIMEOUT_MS = 10000;
const EXPIRY_WARN_DAYS = 7;

function withTimeout(fetchImpl, ms) {
    return (url) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), ms);
        return fetchImpl(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
    };
}

/** Summarise an Xtream user_info block. Pure for tests. */
function summarizeXtream(userInfo, now = Date.now()) {
    const expSec = Number(userInfo?.exp_date);
    const expiresAt = Number.isFinite(expSec) && expSec > 0 ? expSec * 1000 : null;
    const daysLeft = expiresAt ? Math.floor((expiresAt - now) / 86400000) : null;
    const max = Number(userInfo?.max_connections);
    const active = Number(userInfo?.active_cons);
    const accountStatus = String(userInfo?.status || '');

    let status = 'ok';
    const notes = [];
    if (accountStatus && accountStatus.toLowerCase() !== 'active') {
        status = 'error';
        notes.push(`Account ${accountStatus.toLowerCase()}`);
    } else if (expiresAt && expiresAt <= now) {
        status = 'error';
        notes.push('Subscription expired');
    } else if (daysLeft !== null && daysLeft < EXPIRY_WARN_DAYS) {
        status = 'warn';
        notes.push(`Expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`);
    }
    if (Number.isFinite(max) && max > 0 && Number.isFinite(active) && active >= max) {
        if (status === 'ok') status = 'warn';
        notes.push(`All ${max} connection${max === 1 ? '' : 's'} in use`);
    }
    return {
        status,
        notes,
        expiresAt,
        daysLeft,
        maxConnections: Number.isFinite(max) ? max : null,
        activeConnections: Number.isFinite(active) ? active : null
    };
}

function lastSync(sourceId) {
    const rows = getDb().prepare('SELECT type, last_sync, status, error FROM sync_status WHERE source_id = ?').all(sourceId);
    if (!rows.length) return null;
    const failed = rows.filter(r => r.status === 'error');
    return {
        at: Math.max(...rows.map(r => r.last_sync)),
        status: failed.length ? 'error' : rows.some(r => r.status === 'syncing') ? 'syncing' : 'success',
        error: failed[0]?.error || null
    };
}

function itemCounts(sourceId) {
    const counts = { live: 0, movie: 0, series: 0 };
    for (const r of getDb().prepare('SELECT type, COUNT(*) AS n FROM playlist_items WHERE source_id = ? GROUP BY type').all(sourceId)) {
        if (r.type in counts) counts[r.type] = r.n;
    }
    return counts;
}

async function checkSource(source, { fetchImpl = fetchRepaired, now = Date.now() } = {}) {
    const started = Date.now();
    const base = { id: source.id, name: source.name, type: source.type, enabled: !!source.enabled };
    const extra = { lastSync: lastSync(source.id), counts: itemCounts(source.id) };
    const timed = withTimeout(fetchImpl, TIMEOUT_MS);
    try {
        if (source.type === 'xtream') {
            const api = new XtreamApi(source.url, source.username, source.password);
            const res = await timed(api.buildApiUrl(null));
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            if (!data?.user_info) throw new Error('Invalid credentials');
            const summary = summarizeXtream(data.user_info, now);
            if (summary.status === 'ok' && extra.lastSync?.status === 'error') {
                summary.status = 'warn';
                summary.notes.push('Last sync failed');
            }
            return { ...base, ...extra, ...summary, latencyMs: Date.now() - started };
        }
        const res = await timed(source.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await res.body?.cancel?.();
        const notes = extra.lastSync?.status === 'error' ? ['Last sync failed'] : [];
        return { ...base, ...extra, status: notes.length ? 'warn' : 'ok', notes, latencyMs: Date.now() - started };
    } catch (err) {
        const message = err.name === 'AbortError' ? 'Timed out' : err.message;
        return { ...base, ...extra, status: 'error', notes: [`Unreachable: ${message}`], latencyMs: null };
    }
}

async function checkAll(sources, opts) {
    return Promise.all(sources.map(s => checkSource(s, opts)));
}

const LIMIT_TTL = 10 * 60 * 1000;
const limitCache = new Map(); // sourceId -> { max, until }

/**
 * How many simultaneous streams each enabled Xtream source allows (null = unknown).
 * Cached so Multiview can ask often without hitting the provider.
 */
async function connectionLimits(sources, { fetchImpl = fetchRepaired, now = Date.now() } = {}) {
    const timed = withTimeout(fetchImpl, TIMEOUT_MS);
    return Promise.all(sources.filter(s => s.enabled && s.type === 'xtream').map(async source => {
        const cached = limitCache.get(source.id);
        if (cached && cached.until > now) return { id: source.id, name: source.name, maxConnections: cached.max };
        let max = null;
        try {
            const api = new XtreamApi(source.url, source.username, source.password);
            const res = await timed(api.buildApiUrl(null));
            if (res.ok) {
                const value = Number((await res.json())?.user_info?.max_connections);
                max = Number.isFinite(value) && value > 0 ? value : null;
            }
        } catch { /* unknown: don't block the user */ }
        limitCache.set(source.id, { max, until: now + (max === null ? 60000 : LIMIT_TTL) });
        return { id: source.id, name: source.name, maxConnections: max };
    }));
}

function clearLimits() { limitCache.clear(); }

module.exports = { summarizeXtream, checkSource, checkAll, connectionLimits, clearLimits };
