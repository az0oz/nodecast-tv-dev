/**
 * Parental lock: a PIN (scrypt-hashed in global settings) guards channels, movies
 * and series whose name or category matches the configured keywords.
 */
const crypto = require('crypto');

const DEFAULT_KEYWORDS = 'adult, xxx, 18+, porn';

function hashPin(pin) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
    return `${salt}:${hash}`;
}

function verifyPin(pin, stored) {
    if (!stored || typeof stored !== 'string' || !stored.includes(':')) return false;
    const [salt, hash] = stored.split(':');
    const candidate = crypto.scryptSync(String(pin ?? ''), salt, 32);
    const expected = Buffer.from(hash, 'hex');
    return expected.length === candidate.length && crypto.timingSafeEqual(candidate, expected);
}

function validPin(pin) {
    return typeof pin === 'string' && /^\d{4,8}$/.test(pin);
}

function parseKeywords(text) {
    return String(text ?? DEFAULT_KEYWORDS).split(',').map(k => k.trim().toLowerCase()).filter(Boolean).slice(0, 50);
}

/** True if any of the names contains a keyword (case-insensitive). */
function isLocked(names, keywords) {
    const list = Array.isArray(keywords) ? keywords : parseKeywords(keywords);
    if (!list.length) return false;
    return names.filter(Boolean).some(n => {
        const name = String(n).toLowerCase();
        return list.some(k => name.includes(k));
    });
}

/** Tiny in-memory limiter: max attempts per key per window. */
function createLimiter(max = 5, windowMs = 60000) {
    const hits = new Map();
    return (key, now = Date.now()) => {
        const recent = (hits.get(key) || []).filter(t => now - t < windowMs);
        if (recent.length >= max) {
            hits.set(key, recent);
            return false;
        }
        recent.push(now);
        hits.set(key, recent);
        return true;
    };
}

module.exports = { DEFAULT_KEYWORDS, hashPin, verifyPin, validPin, parseKeywords, isLocked, createLimiter };
