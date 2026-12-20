const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('./helpers/client');

const walk = d => fs.readdirSync(d, { withFileTypes: true })
    .flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []);
const clientFiles = walk(path.join(ROOT, 'client', 'src'));
const sharedFiles = walk(path.join(ROOT, 'shared'));

/**
 * Code only: drops imports, comments and string text, but keeps ${...} expressions inside
 * template literals (that is where HTML-building code calls helpers like escapeHtml).
 */
function codeOf(src) {
    src = src.replace(/^import .*$/gm, '');
    let out = '';
    let i = 0;
    const stack = []; // open template literals; each entry is the brace depth of its current ${...}
    while (i < src.length) {
        const c = src[i];
        const next = src[i + 1];
        if (stack.length && stack[stack.length - 1] === 0) { // inside template text
            if (c === '\\') { i += 2; continue; }
            if (c === '`') { stack.pop(); out += '""'; i++; continue; }
            if (c === '$' && next === '{') { stack[stack.length - 1] = 1; out += ' '; i += 2; continue; }
            i++;
            continue;
        }
        if (c === '/' && next === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
        if (c === '/' && next === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 2; continue; }
        if (c === "'" || c === '"') {
            i++;
            while (i < src.length && src[i] !== c && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1;
            out += '""';
            i++;
            continue;
        }
        if (c === '`') { stack.push(0); i++; continue; }
        if (stack.length && (c === '{' || c === '}')) {
            stack[stack.length - 1] += c === '{' ? 1 : -1;
            if (stack[stack.length - 1] === 0) { out += ' '; i++; continue; } // end of ${...}: back to template text
        }
        out += c;
        i++;
    }
    return out;
}

test('every client module imports what it uses from other modules', () => {
    const exportedBy = {};
    for (const f of [...clientFiles, ...sharedFiles]) {
        for (const m of fs.readFileSync(f, 'utf8').matchAll(/^export (?:class|const|function) ([\w$]+)/gm)) exportedBy[m[1]] = f;
    }
    const problems = [];
    for (const f of clientFiles) {
        const src = fs.readFileSync(f, 'utf8');
        const imported = new Set([
            ...[...src.matchAll(/^import \{([^}]*)\}/gm)].flatMap(m => m[1].split(',').map(x => x.trim())),
            ...[...src.matchAll(/^import ([\w$]+) from/gm)].map(m => m[1])
        ]);
        const code = codeOf(src);
        const uses = (name) => new RegExp(`(?<![\\w$])(?<![^.]\\.)${name.replace('$', '\\$')}\\b`).test(code);
        for (const [name, owner] of Object.entries(exportedBy)) {
            if (owner !== f && !imported.has(name) && uses(name)) problems.push(`${path.basename(f)} uses ${name} without importing it`);
        }
        if (uses('Hls') && !imported.has('Hls')) problems.push(`${path.basename(f)} uses Hls without importing it`);
        for (const name of imported) if (!uses(name)) problems.push(`${path.basename(f)} imports ${name} but never uses it`);
    }
    assert.deepEqual(problems, []);
});

test('client modules no longer publish browser globals', () => {
    for (const f of clientFiles) {
        const src = fs.readFileSync(f, 'utf8');
        assert.doesNotMatch(src, /^\s*window\.[A-Z]\w* = /m, `${path.basename(f)} assigns a window global`);
        assert.doesNotMatch(src, /module\.exports/, `${path.basename(f)} uses CommonJS exports`);
    }
});
