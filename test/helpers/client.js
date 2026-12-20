/**
 * Test helpers for the web client (client/), which is written as ES modules.
 *
 * - clientModule(path): the real module, loaded by Node (imports resolved).
 * - browserSource(path): the module's code as a plain script for vm sandboxes, so a test can
 *   inject fakes (window, document, Hls, API...) as globals. Pure helpers it imports
 *   (utils/*, shared/*) are inlined; its exports become globals (and window.X when window exists).
 * - clientFile(path): path to any client file (html, css, public assets).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = path.join(ROOT, 'client', 'src');

/** Resolve a client path: "player/LivePlayer.js", "src/pages/WatchPage.js", "index.html", "sw.js"... */
function clientFile(rel) {
    rel = String(rel).replace(/^\/+/, '');
    const candidates = [
        path.join(ROOT, 'client', rel),
        path.join(SRC, rel),
        path.join(ROOT, 'client', 'public', rel),
        path.join(ROOT, rel)
    ];
    const found = candidates.find(p => fs.existsSync(p)) || findByName(rel);
    if (!found) throw new Error(`No client file "${rel}"`);
    return found;
}

const RENAMED = { 'VideoPlayer.js': 'LivePlayer.js', 'Guide.js': 'GuidePage.js', 'Settings.js': 'SettingsPage.js', 'app.js': 'App.js' };
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);

/** Old layout paths (public/js/components/X.js) still name the module by its file name. */
function findByName(rel) {
    const base = path.basename(rel);
    const name = RENAMED[base] || base;
    return walk(SRC).find(p => path.basename(p) === name) || null;
}

function clientModule(rel) {
    return require(clientFile(rel));
}

const PURE = (file) => file.includes(`${path.sep}utils${path.sep}`) || file.startsWith(path.join(ROOT, 'shared'));
const IMPORT = /^import\s+(?:([\w$]+)|\{([^}]*)\})\s+from\s+'([^']+)';?\s*$/gm;

/** English-only stand-in for core/i18n.js (i18next is not loaded in sandboxes). */
const I18N_STUB = `const __en = ${fs.readFileSync(path.join(ROOT, 'client', 'src', 'locales', 'en.json'), 'utf8')};
const t = (key, vars = {}) => String(__en[key] ?? key).replace(/\\{\\{(\\w+)\\}\\}/g, (m, name) => vars[name] ?? '');
const dateLocale = () => undefined;
const timeAgo = (value, unit) => new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(value, unit);
const LANGUAGES = { auto: 'auto', en: 'English', ar: 'العربية' };
const savedLanguageChoice = () => 'auto';
const setLanguageChoice = () => false;
const translatePage = () => {};
const currentLanguage = () => 'en';
const isRtl = () => false;`;

/** Module code as a function body: imports removed (pure ones inlined), export keywords dropped. */
function moduleBody(file, seen) {
    let src = fs.readFileSync(file, 'utf8');
    const inlined = [];
    src = src.replace(IMPORT, (line, def, named, spec) => {
        if (!spec.startsWith('.')) return '';
        const dep = path.resolve(path.dirname(file), spec);
        if (dep.endsWith(path.join('core', 'i18n.js'))) {
            if (!seen.has(dep)) { seen.add(dep); inlined.push(I18N_STUB); }
            return '';
        }
        if (PURE(dep) && !seen.has(dep)) {
            seen.add(dep);
            inlined.push(moduleBody(dep, seen).code);
        }
        return '';
    });
    const names = [...src.matchAll(/^export (?:class|const|let|function|async function) ([\w$]+)/gm)].map(m => m[1]);
    src = src.replace(/^export (?=class|const|let|function|async function)/gm, '');
    return { code: inlined.join('\n') + '\n' + src, names };
}

function browserSource(rel) {
    const file = clientFile(rel);
    const { code, names } = moduleBody(file, new Set([file]));
    const publish = names.map(n => `globalThis.${n} = ${n}; if (typeof window !== 'undefined' && window) window.${n} = ${n};`).join('\n');
    return `(function () {\n${code}\n${publish}\n})();\n`;
}

module.exports = { clientFile, clientModule, browserSource, ROOT };
