/**
 * Xtream catch-up (timeshift) URLs.
 *
 * De-facto format used by Xtream Codes / XUI panels and clients such as Kodi pvr.iptvsimple,
 * TiviMate and the community specs (uniplayer catch-up spec, crispy-catchup):
 *   {base}/timeshift/{user}/{pass}/{durationMinutes}/{YYYY-MM-DD:HH-MM}/{streamId}.ts
 *
 * The start time is in the panel's local time. Panels differ, so each source may set
 * `catchupOffsetMinutes` (minutes east of UTC); the default 0 means UTC.
 */

const pad = (n) => String(n).padStart(2, '0');

function formatStart(startMs, offsetMinutes = 0) {
    const d = new Date(startMs + offsetMinutes * 60000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}:${pad(d.getUTCHours())}-${pad(d.getUTCMinutes())}`;
}

function buildTimeshiftUrl(source, streamId, startMs, endMs, ext = 'ts') {
    const base = String(source.url || '').replace(/\/+$/, '');
    const minutes = Math.max(1, Math.ceil((endMs - startMs) / 60000));
    const start = formatStart(startMs, Number(source.catchupOffsetMinutes) || 0);
    const user = encodeURIComponent(source.username);
    const pass = encodeURIComponent(source.password);
    return `${base}/timeshift/${user}/${pass}/${minutes}/${start}/${encodeURIComponent(streamId)}.${ext}`;
}

/**
 * Check a request against the channel's archive window.
 * @returns {string|null} error message or null when allowed
 */
function validateWindow({ tvArchive, tvArchiveDuration }, startMs, endMs, now = Date.now()) {
    if (Number(tvArchive) !== 1) return 'Channel has no catch-up archive';
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 'Invalid time range';
    if (startMs >= now) return 'Programme has not started yet';
    if (endMs - startMs > 12 * 3600 * 1000) return 'Range too long';
    const days = Number(tvArchiveDuration) || 0;
    if (days > 0 && startMs < now - days * 86400000) return 'Programme is older than the archive';
    return null;
}

module.exports = { buildTimeshiftUrl, formatStart, validateWindow };
