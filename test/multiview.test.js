const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const MultiviewPage = require('../public/js/pages/MultiviewPage');

test('saved multiview state is validated and trimmed to the layout', () => {
    assert.deepEqual(MultiviewPage.parseSaved(null), { layout: 4, channels: [] });
    assert.deepEqual(MultiviewPage.parseSaved('not json'), { layout: 4, channels: [] });
    const saved = MultiviewPage.parseSaved(JSON.stringify({
        layout: 2,
        channels: [{ sourceId: 2, streamId: 5, name: 'A' }, null, { sourceId: 3, streamId: 6, name: 'C' }]
    }));
    assert.equal(saved.layout, 2);
    assert.deepEqual(saved.channels, [{ sourceId: 2, streamId: '5', name: 'A', icon: null }, null]);
    assert.equal(MultiviewPage.parseSaved(JSON.stringify({ layout: 9 })).layout, 4);
    assert.deepEqual(MultiviewPage.parseSaved(JSON.stringify({ layout: 4, channels: [{ name: 'no ids' }] })).channels, [null]);
});

test('provider refusals are reported immediately; other non-fatal errors stay quiet', () => {
    assert.match(MultiviewPage.errorMessage({ fatal: false, response: { code: 404 } }), /connection limit/);
    assert.match(MultiviewPage.errorMessage({ fatal: true, response: { code: 458 } }), /refused \(458\)/);
    assert.equal(MultiviewPage.errorMessage({ fatal: false, details: 'bufferStalledError' }), '');
    assert.equal(MultiviewPage.errorMessage({ fatal: true, response: { code: 500 } }), 'Stream error 500');
    assert.equal(MultiviewPage.errorMessage({ fatal: true }), 'Stream error');
});

test('multiview page is registered with a nav link and script', () => {
    const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
    const app = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
    assert.match(html, /data-page="multiview"/);
    assert.match(html, /\/js\/pages\/MultiviewPage\.js/);
    assert.match(app, /this\.pages\.multiview = new MultiviewPage\(this\)/);
});
