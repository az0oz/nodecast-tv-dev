const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/** Loads a desktop module with a stand-in for the electron package. */
function loadWithElectron(file, electron) {
    const originalLoad = Module._load;
    Module._load = function (request, ...rest) {
        return request === 'electron' ? electron : originalLoad.call(this, request, ...rest);
    };
    try {
        delete require.cache[require.resolve(file)];
        return require(file);
    } finally {
        Module._load = originalLoad;
    }
}

test('desktop tray text exists in English and Arabic and follows the Windows language', () => {
    const file = path.join(ROOT, 'desktop', 'strings.cjs');
    const make = (locale, preferred = []) => loadWithElectron(file, {
        app: { getLocale: () => locale, getPreferredSystemLanguages: () => preferred }
    });

    const { STRINGS } = make('en-US');
    assert.deepEqual(Object.keys(STRINGS.ar).sort(), Object.keys(STRINGS.en).sort());
    for (const value of [...Object.values(STRINGS.en), ...Object.values(STRINGS.ar)]) assert.ok(value.trim());

    assert.deepEqual(make('en-US').desktopStrings(), STRINGS.en);
    assert.deepEqual(make('ar-SA').desktopStrings(), STRINGS.ar);
    assert.deepEqual(make('en-US', ['ar-KW', 'en-US']).desktopStrings(), STRINGS.ar);
});

test('installer config packs the server and built client, not sources, tests or user data', () => {
    const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
    for (const entry of ['desktop/**', 'server/**', 'dist/**', 'package.json']) assert.match(yml, new RegExp(`- ${entry.replace(/\*/g, '\\*')}`));
    for (const excluded of ['data', 'client', 'test']) assert.doesNotMatch(yml, new RegExp(`^\\s*- ${excluded}/`, 'm'));
    assert.match(yml, /main: desktop\/main\.cjs/);
    assert.match(yml, /node_modules\/ffmpeg-static/);
    assert.match(yml, /deleteAppDataOnUninstall: false/);

    const pkg = require(path.join(ROOT, 'package.json'));
    assert.equal(pkg.main, 'server/index.js', 'server version keeps its entry point');
    for (const buildOnly of ['electron', 'electron-builder', 'i18next', '@fontsource/almarai']) {
        assert.ok(!pkg.dependencies[buildOnly], `${buildOnly} must not be shipped as a runtime dependency`);
    }
});

test('transcode cache folder can be moved out of the install folder', () => {
    const src = fs.readFileSync(path.join(ROOT, 'server', 'services', 'transcodeSession.js'), 'utf8');
    assert.match(src, /process\.env\.NODECAST_CACHE_DIR/);
    const main = fs.readFileSync(path.join(ROOT, 'desktop', 'main.cjs'), 'utf8');
    assert.match(main, /NODECAST_CACHE_DIR = path\.join\(app\.getPath\('userData'\)/);
    assert.match(main, /NODECAST_DATA_DIR = dataDir/);
});
