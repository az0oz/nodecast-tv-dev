const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { ROOT, clientModule } = require('./helpers/client');

const en = require('../client/src/locales/en.json');
const ar = require('../client/src/locales/ar.json');
const placeholders = text => (text.match(/\{\{\w+\}\}/g) || []).sort().join(',');

const walk = dir => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(js|html)$/.test(e.name) ? [path.join(dir, e.name)] : []);
const clientSources = [...walk(path.join(ROOT, 'client', 'src')), path.join(ROOT, 'client', 'index.html'), path.join(ROOT, 'client', 'login.html')];

test('Arabic has every English key, with the same placeholders', () => {
    // Arabic may have extra plural forms (_zero, _two, _few, _many); every English key must exist
    const base = key => key.replace(/_(zero|one|two|few|many|other)$/, '');
    const englishBases = new Set(Object.keys(en).map(base));
    for (const key of Object.keys(en)) assert.ok(key in ar, `Arabic is missing "${key}"`);
    for (const key of Object.keys(ar)) assert.ok(englishBases.has(base(key)), `Arabic has unknown key "${key}"`);
    for (const key of Object.keys(en)) {
        // plural forms may spell the number out (شاشة واحدة), so they can drop {{count}}
        const arVars = placeholders(ar[key]), enVars = placeholders(en[key]);
        if (/_(one|two|zero)$/.test(key)) assert.ok(enVars.includes(arVars), `placeholders differ for "${key}"`);
        else assert.strictEqual(arVars, enVars, `placeholders differ for "${key}"`);
        assert.ok(ar[key].trim(), `empty Arabic text for "${key}"`);
    }
});

test('every key used in code and HTML exists in en.json', () => {
    const missing = [];
    for (const file of clientSources) {
        const src = fs.readFileSync(file, 'utf8');
        const keys = [
            ...[...src.matchAll(/\bt\('([a-z0-9_]+)'/g)].map(m => m[1]),
            ...[...src.matchAll(/data-i18n(?:-[a-z-]+)?="([a-z0-9_]+)"/g)].map(m => m[1])
        ];
        for (const key of keys) if (!(key in en) && !(`${key}_other` in en)) missing.push(`${path.relative(ROOT, file)}: ${key}`);
    }
    assert.deepStrictEqual(missing, []);
});

test('resolveLanguage: saved choice wins, "auto" follows the device', () => {
    const { resolveLanguage } = clientModule('core/i18n.js');
    assert.strictEqual(resolveLanguage('ar', ['en-US']), 'ar');
    assert.strictEqual(resolveLanguage('en', ['ar-SA']), 'en');
    assert.strictEqual(resolveLanguage('auto', ['ar-SA', 'en']), 'ar');
    assert.strictEqual(resolveLanguage('auto', ['en-GB']), 'en');
    assert.strictEqual(resolveLanguage(undefined, []), 'en');
});

test('t() fills placeholders and falls back to English', () => {
    const { t } = clientModule('core/i18n.js');
    assert.strictEqual(t('casting_to_name', { name: 'Living room' }), 'Casting to Living room');
    assert.strictEqual(t('home'), 'Home');
});

test('language is a per-user setting', () => {
    const { USER_SETTINGS } = require('../server/config/userSettings');
    const spec = USER_SETTINGS?.language;
    assert.ok(spec, 'language setting missing');
    assert.strictEqual(spec.default, 'auto');
});
