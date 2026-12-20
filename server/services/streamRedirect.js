/**
 * Repairs broken provider redirects before a stream URL reaches ffmpeg or the proxy.
 *
 * Some Xtream panels answer stream requests with a malformed Location header such as
 * "http://http//edge.example/live/…" (scheme doubled). ffmpeg, fetch and browsers then try
 * to reach a host named "http" and fail, which surfaces as "Unable to start transcoding".
 * We follow the redirect chain ourselves (headers only, body cancelled at once so the
 * provider connection is released) and hand back the repaired target. Healthy redirects
 * are left for ffmpeg to follow as before.
 */
const { validateHttpUrl } = require('./urlSecurity');

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';
const HEALTHY_TTL = 10 * 60 * 1000; // hosts whose redirects were fine: skip the extra request for a while
const healthyHosts = new Map();

/**
 * Fix a malformed Location value. Pure.
 * @returns {{url: string, repaired: boolean}}
 */
function repairLocation(location, base) {
    const raw = String(location || '').trim();
    // "http://http//host/…", "http://https//host/…", "http://http://host/…"
    const doubled = raw.match(/^https?:\/\/(https?):?\/\/(.+)$/i);
    if (doubled) return { url: `${doubled[1].toLowerCase()}://${doubled[2]}`, repaired: true };
    return { url: new URL(raw, base).href, repaired: false };
}

/**
 * Return the URL ffmpeg/the proxy should open: the original, or the repaired redirect target.
 * Never throws for network problems (the caller's own request reports those).
 */
async function resolveStreamUrl(url, { userAgent, headers = {}, signal, fetchImpl = fetch, maxHops = 5 } = {}) {
    let host;
    try { host = new URL(url).host; } catch { return url; }
    const healthyUntil = healthyHosts.get(host);
    if (healthyUntil && healthyUntil > Date.now()) return url;

    let current = url;
    try {
        for (let hop = 0; hop < maxHops; hop++) {
            const response = await fetchImpl(current, {
                redirect: 'manual',
                signal,
                headers: { 'User-Agent': userAgent || DEFAULT_UA, Accept: '*/*', ...headers }
            });
            await response.body?.cancel().catch(() => {});
            const location = response.headers.get('location');
            if (response.status < 300 || response.status >= 400 || !location) break;
            const next = repairLocation(location, current);
            if (next.repaired) {
                validateHttpUrl(next.url);
                return next.url;
            }
            current = next.url;
        }
    } catch (error) {
        if (error.name === 'AbortError') throw error;
        return url;
    }
    healthyHosts.set(host, Date.now() + HEALTHY_TTL);
    return url;
}

/**
 * fetch() that follows redirects itself and repairs malformed Location headers.
 * Used for provider API and guide downloads (the response body is read normally).
 */
async function fetchRepaired(url, options = {}, { fetchImpl = fetch, maxHops = 5 } = {}) {
    let current = url;
    for (let hop = 0; hop <= maxHops; hop++) {
        const response = await fetchImpl(current, { ...options, redirect: 'manual' });
        const location = response.headers.get('location');
        if (response.status < 300 || response.status >= 400 || !location) return response;
        await response.body?.cancel().catch(() => {});
        const next = repairLocation(location, current).url;
        validateHttpUrl(next);
        current = next;
    }
    throw new Error('Too many redirects');
}

function clear() { healthyHosts.clear(); }

module.exports = { repairLocation, resolveStreamUrl, fetchRepaired, clear };
