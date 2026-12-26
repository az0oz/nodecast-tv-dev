/**
 * Desktop app without sign-in. The app gives its own window a random key at every start
 * (sent as a header); requests with that key act as the owner. Everything else - phones,
 * other PCs, other browsers and websites on this PC - signs in as usual.
 * The server/Docker version never enables this.
 */
const crypto = require('crypto');
const db = require('../db');

const HEADER = 'x-nodecast-desktop';
const TICKET_MS = 60 * 1000;
let key = null;
const tickets = new Map(); // one-time links for "Open in browser" -> expiry

const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();

/** Called by the desktop app before the server starts. */
function enable(secret) {
    if (typeof secret !== 'string' || secret.length < 32) throw new Error('Desktop key is too short');
    key = digest(secret);
}

function isDesktopWindow(req) {
    const sent = key && req.get(HEADER);
    return !!sent && crypto.timingSafeEqual(digest(sent), key);
}

/** Several accounts mean someone set up restrictions: those keep signing in until an admin turns it off. */
function signInRequired(data) {
    return data.settings.desktopRequireSignIn ?? data.users.length > 1;
}

function findOwner({ settings, users }) {
    const admins = users.filter(u => u.role === 'admin');
    return admins.find(u => u.id === settings.desktopOwnerId) || admins[0] || null;
}

/** A new install gets its owner without asking; the account has no password until one is set. */
async function ensureOwner() {
    if ((await db.checkHealth()).users.length) return;
    await db.users.create({ username: 'owner', role: 'admin' }, { initialSetup: true });
}

/** The owner when sign-in is off, else null. */
async function automaticUser() {
    const data = await db.checkHealth();
    if (signInRequired(data)) return null;
    const owner = findOwner(data);
    return owner && { id: owner.id, username: owner.username, role: owner.role };
}

async function status(userId) {
    const data = await db.checkHealth();
    return {
        signInRequired: signInRequired(data),
        hasPassword: !!data.users.find(u => u.id === userId)?.passwordHash,
        users: data.users.length
    };
}

function createTicket() {
    const ticket = crypto.randomBytes(32).toString('base64url');
    tickets.set(ticket, Date.now() + TICKET_MS);
    return ticket;
}

function useTicket(ticket) {
    const expires = tickets.get(ticket);
    tickets.delete(ticket);
    return !!expires && expires > Date.now();
}

module.exports = { HEADER, enable, isDesktopWindow, ensureOwner, automaticUser, status, createTicket, useTicket };
