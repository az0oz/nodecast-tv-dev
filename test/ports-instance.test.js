const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { firstFreePort, isFree, listenWithFallback } = require('../server/services/ports');
const { becomeOnlyInstance, endLeftovers } = require('../desktop/instance.cjs');

const occupy = async (t, port, host) => {
    const s = net.createServer();
    await new Promise((r, j) => { s.once('error', j); s.listen({ port, host }, r); });
    t.after(() => s.close());
    return s.address().port;
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a taken port is skipped, also when the other program listens only on this PC', async t => {
    const port = await occupy(t, 0, '127.0.0.1');
    assert.equal(await isFree(port), false);
    const next = await firstFreePort(port);
    assert.notEqual(next, port);
    assert.equal(await firstFreePort(port, 1), 0, 'any port when the whole range is taken');
});

test('the server moves to another port when its port is taken at the last moment', async t => {
    const port = await occupy(t, 0);
    const server = http.createServer();
    t.after(() => server.close());
    const listening = new Promise((r, j) => { server.once('listening', r); listenWithFallback(server, port, { delay: 5, onFail: j }); });
    server.listen(port);
    await listening;
    assert.notEqual(server.address().port, port);
});

test('a port chosen by the user is never replaced', async t => {
    const port = await occupy(t, 0);
    const server = http.createServer();
    const err = await new Promise(r => { listenWithFallback(server, port, { fixed: true, delay: 5, onFail: r }); server.listen(port); });
    assert.equal(err.code, 'EADDRINUSE');
});

/** An app object sharing one lock between "copies", like Electron's. */
function fakeApp(shared) {
    const app = new EventEmitter();
    app.requestSingleInstanceLock = (data) => {
        if (!shared.owner) shared.owner = app;
        if (shared.owner !== app) shared.owner.emit('second-instance', {}, [], '', data);
        return shared.owner === app;
    };
    app.hasSingleInstanceLock = () => shared.owner === app;
    return app;
}
const setup = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodecast-instance-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return { dir, stateFile: path.join(dir, 'instance.json') };
};

test('starting the same version again shows the running window', async t => {
    const o = setup(t), shared = {};
    let shown = 0;
    assert.equal(await becomeOnlyInstance({ ...o, app: fakeApp(shared), version: '1', onShow: () => shown++, onReplaced: assert.fail }), true);
    assert.equal(await becomeOnlyInstance({ ...o, app: fakeApp(shared), version: '1' }), false);
    assert.equal(shown, 1);
});

test('another version replaces the running one', async t => {
    const o = setup(t), shared = {};
    await becomeOnlyInstance({ ...o, app: fakeApp(shared), version: '1', onShow: assert.fail, onReplaced: () => setTimeout(() => { shared.owner = null; }, 300) });
    assert.equal(await becomeOnlyInstance({ ...o, app: fakeApp(shared), version: '2' }), true);
});

test('leftovers are ended only when they belong to this app and are older', { skip: process.platform !== 'win32' }, async t => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' });
    t.after(() => child.kill());
    await new Promise(r => child.once('spawn', r));
    const { dir } = setup(t);
    const [other, newer] = await Promise.all([
        endLeftovers({ pid: child.pid, exe: 'C:\\other\\app.exe', dir, before: Date.now() + 5000 }),
        endLeftovers({ pid: child.pid, dir, before: Date.now() - 60000 })
    ]);
    assert.deepEqual([other, newer], [[], []]);
    assert.ok(alive(child.pid));
    const gone = new Promise(r => child.once('exit', r));
    assert.deepEqual(await endLeftovers({ pid: child.pid, dir, before: Date.now() + 5000 }), [`app ${child.pid}`]);
    await gone;
});
