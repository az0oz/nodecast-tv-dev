/**
 * Small in-memory cache for search results: repeated or retyped queries
 * return instantly. Cleared after every sync so results never go stale.
 */
const TTL_MS = 60 * 1000;
const MAX_ENTRIES = 300;
const store = new Map(); // key -> { at, value }, oldest first

function get(key, now = Date.now()) {
    const hit = store.get(key);
    if (!hit) return undefined;
    if (now - hit.at > TTL_MS) {
        store.delete(key);
        return undefined;
    }
    store.delete(key); // refresh recency
    store.set(key, hit);
    return hit.value;
}

function set(key, value, now = Date.now()) {
    store.delete(key);
    store.set(key, { at: now, value });
    while (store.size > MAX_ENTRIES) store.delete(store.keys().next().value);
}

function clear() {
    store.clear();
}

module.exports = { get, set, clear, TTL_MS, MAX_ENTRIES, size: () => store.size };
