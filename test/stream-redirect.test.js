const test = require('node:test');
const assert = require('node:assert/strict');
const { repairLocation, resolveStreamUrl, clear } = require('../server/services/streamRedirect');

const reply = (status, location) => ({
    status,
    headers: new Headers(location ? { location } : {}),
    body: { cancel: async () => {} }
});

test('doubled schemes in Location are repaired; normal ones are resolved as-is', () => {
    assert.deepEqual(repairLocation('http://http//edge.example/live/a/b/1.ts', 'http://p.example/live/u/p/1.ts'),
        { url: 'http://edge.example/live/a/b/1.ts', repaired: true });
    assert.deepEqual(repairLocation('http://https//edge.example/1.ts', 'http://p.example/'),
        { url: 'https://edge.example/1.ts', repaired: true });
    assert.deepEqual(repairLocation('http://http://edge.example/1.ts', 'http://p.example/'),
        { url: 'http://edge.example/1.ts', repaired: true });
    assert.deepEqual(repairLocation('http://edge.example/1.ts', 'http://p.example/'),
        { url: 'http://edge.example/1.ts', repaired: false });
    assert.deepEqual(repairLocation('/live/1.ts', 'http://p.example/x/y.ts'),
        { url: 'http://p.example/live/1.ts', repaired: false });
});

test('a broken provider redirect is followed and repaired (Falcon case)', async () => {
    clear();
    const calls = [];
    const fetchImpl = async (url, opts) => {
        calls.push(url);
        assert.equal(opts.redirect, 'manual');
        return reply(302, 'http://http//ue121.example/live/t1/t2/212313.ts');
    };
    const out = await resolveStreamUrl('http://falcon.example/live/u/p/212313.ts', { fetchImpl });
    assert.equal(out, 'http://ue121.example/live/t1/t2/212313.ts');
    assert.equal(calls.length, 1);
});

test('healthy streams keep their URL and the host is not re-checked for a while', async () => {
    clear();
    let calls = 0;
    const fetchImpl = async (url) => {
        calls++;
        return url.includes('edge') ? reply(200) : reply(302, 'http://edge.example/1.ts');
    };
    const url = 'http://ok.example/live/u/p/1.ts';
    assert.equal(await resolveStreamUrl(url, { fetchImpl }), url); // ffmpeg follows healthy redirects itself
    assert.equal(calls, 2);
    assert.equal(await resolveStreamUrl(url, { fetchImpl }), url);
    assert.equal(calls, 2); // cached as healthy
});

test('network errors fall back to the original URL; aborts propagate', async () => {
    clear();
    const url = 'http://down.example/1.ts';
    assert.equal(await resolveStreamUrl(url, { fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }), url);
    clear();
    await assert.rejects(resolveStreamUrl(url, {
        fetchImpl: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }
    }), { name: 'AbortError' });
});

