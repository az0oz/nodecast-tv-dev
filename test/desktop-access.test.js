const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { clientModule } = require('./helpers/client');

const ROOT = path.join(__dirname, '..');
const KEY = 'k'.repeat(64);

/** Starts the server the way the desktop app does (or, with desktop: false, the normal way). */
async function start(t, { db, desktop = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-desktop-'));
    if (db) fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(db));
    const boot = desktop
        ? `const a=require('./server/services/desktopAccess');a.enable('${KEY}');process.on('message',()=>process.send(a.createTicket()));a.ensureOwner().then(()=>require('./server/index.js'))`
        : `require('./server/index.js')`;
    const child = spawn(process.execPath, ['-e', boot], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: { ...process.env, PORT: '0', NODECAST_DATA_DIR: dir, NODECAST_DISABLE_BACKGROUND_JOBS: 'true', JWT_SECRET: '', SESSION_SECRET: '', OIDC_ISSUER_URL: '' } });
    t.after(async () => {
        const closed = new Promise(r => child.once('close', r));
        child.kill();
        await closed;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const base = await new Promise((resolve, reject) => {
        let out = '';
        const timer = setTimeout(() => reject(new Error(out)), 15000);
        child.stdout.on('data', c => { out += c; const m = out.match(/running on http:\/\/localhost:(\d+)/); if (m) { clearTimeout(timer); resolve(`http://127.0.0.1:${m[1]}`); } });
        child.stderr.on('data', c => { out += c; });
    });
    const call = async (url, { key, method = 'GET', body, headers = {} } = {}) => {
        const res = await fetch(base + url, { method, redirect: 'manual', body: body && JSON.stringify(body),
            headers: { 'Content-Type': 'application/json', ...(key ? { 'x-nodecast-desktop': key } : {}), ...headers } });
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* page or redirect */ }
        return { status: res.status, body: json, cookie: res.headers.getSetCookie().find(c => c.startsWith('nodecast_auth_')) };
    };
    const ticket = () => new Promise(r => { child.once('message', r); child.send('ticket'); });
    return { call, ticket };
}
const user = (id, username, role) => ({ id, username, role, passwordHash: 'x', createdAt: '2026-01-01' });

test('a new desktop install opens as the owner; everyone else is refused', async t => {
    const { call, ticket } = await start(t);
    const me = await call('/api/auth/me', { key: KEY });
    assert.equal(me.status, 200);
    assert.deepEqual([me.body.role, me.body.desktop], ['admin', { signInRequired: false, hasPassword: false, users: 1 }]);
    // phones, other browsers, wrong keys, websites
    assert.equal((await call('/api/auth/me')).status, 401);
    assert.equal((await call('/api/sources')).status, 401);
    assert.equal((await call('/api/sources', { key: 'x'.repeat(64) })).status, 401);
    assert.equal((await call('/api/sources', { key: KEY, headers: { origin: 'http://evil.example' } })).status, 403);
    // nobody on the network can claim the new install, or sign in to an account without a password
    assert.equal((await call('/api/auth/setup', { method: 'POST', body: { username: 'thief', password: 'secret12' } })).status, 400);
    assert.equal((await call('/api/auth/login', { method: 'POST', body: { username: 'owner', password: 'null' } })).status, 401);

    // sign-in needs a password first, then works for other devices and for this window
    const put = (body) => call('/api/auth/desktop', { key: KEY, method: 'PUT', body });
    assert.equal((await put({ requireSignIn: true })).status, 400);
    assert.equal((await put({ username: 'me', password: 'secret12' })).status, 200);
    const login = await call('/api/auth/login', { method: 'POST', body: { username: 'me', password: 'secret12' } });
    assert.equal(login.status, 200);
    assert.equal((await call('/api/auth/desktop', { method: 'PUT', body: { requireSignIn: false }, headers: { cookie: login.cookie.split(';')[0] } })).status, 403);

    // "Open in browser": works once
    const link = `/api/auth/desktop-open?ticket=${await ticket()}`;
    assert.ok((await call(link)).cookie);
    assert.equal((await call(link)).cookie, undefined);

    assert.equal((await put({ requireSignIn: true })).status, 200);
    assert.equal((await call('/api/auth/me', { key: KEY })).status, 401);
    assert.equal((await call(`/api/auth/desktop-open?ticket=${await ticket()}`)).cookie, undefined);
});

test('upgrading keeps the existing admin; several accounts keep signing in', async t => {
    const one = await start(t, { db: { sources: [], users: [user(7, 'sam', 'admin')], nextId: 8 } });
    assert.equal((await one.call('/api/auth/me', { key: KEY })).body.id, 7);
    const two = await start(t, { db: { sources: [], users: [user(7, 'sam', 'admin'), user(8, 'kid', 'viewer')], nextId: 9 } });
    assert.equal((await two.call('/api/auth/me', { key: KEY })).status, 401);
});

test('the server version ignores the desktop key', async t => {
    const { call } = await start(t, { desktop: false });
    assert.equal((await call('/api/auth/me', { key: KEY })).status, 401);
    assert.equal((await call('/api/auth/setup-required')).body.setupRequired, true);
});

test('provider logins are encrypted on disk, readable in the app, and never lost without the key', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-secrets-'));
    const file = path.join(dir, 'db.json');
    fs.writeFileSync(file, JSON.stringify({ sources: [{ id: 1, type: 'xtream', name: 'P', url: 'http://host', username: 'joe', password: 'pa$$' }], nextId: 2 }));
    const run = (code) => {
        const r = spawnSync(process.execPath, ['-e', `const db=require('./server/db');const flip=s=>Buffer.from(s).map(b=>b^90);
            const cipher={encrypt:s=>flip(s).toString('base64'),decrypt:s=>flip(Buffer.from(s,'base64')).toString()};
            (async()=>{${code}})().catch(e=>{console.error(e);process.exit(1)})`], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NODECAST_DATA_DIR: dir } });
        assert.equal(r.status, 0, r.stderr);
        return JSON.parse(r.stdout.trim().split('\n').pop());
    };
    const read = 'const s=await db.sources.getById(1);console.log(JSON.stringify([s.url,s.username,s.password]))';
    try {
        assert.deepEqual(run(`await db.protectSecrets(cipher);${read}`), ['http://host', 'joe', 'pa$$']);
        const stored = fs.readFileSync(file, 'utf8');
        for (const secret of ['http://host', 'joe', 'pa$$']) assert.ok(!stored.includes(secret), secret);
        assert.deepEqual(run(`await db.sources.update(1,{name:'Q'});${read}`), ['', '', ''], 'no key');
        assert.deepEqual(run(`await db.protectSecrets(cipher);${read}`), ['http://host', 'joe', 'pa$$'], 'still there with the key');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('logout and Users are hidden only without sign-in', () => {
    const { DesktopAccess } = clientModule('components/DesktopAccess.js');
    const admin = (desktop) => ({ role: 'admin', desktop });
    assert.equal(DesktopAccess.isAutomatic(admin({ signInRequired: false, users: 1 })), true);
    assert.equal(DesktopAccess.isAutomatic(admin()), false);
    assert.equal(DesktopAccess.showsUsersTab(admin({ signInRequired: false, users: 1 })), false);
    assert.equal(DesktopAccess.showsUsersTab(admin({ signInRequired: false, users: 2 })), true);
    assert.equal(DesktopAccess.showsUsersTab(admin()), true);
    assert.equal(DesktopAccess.showsUsersTab({ role: 'viewer' }), false);
});
