/**
 * Only one nodecast runs at a time.
 *
 * Starting it again shows the running window. If the running copy is another version it
 * closes itself for the new one; if it no longer answers it is ended. Leftovers of a crashed
 * copy (its process, ffmpeg) are ended too. Only programs from this app's own folder are
 * ever touched, and only ones started before this copy.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const ANSWER_MS = 10000;
const wait = (ms) => new Promise(r => setTimeout(r, ms));

function readState(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; }
}

function writeState(file, state) {
    try { fs.writeFileSync(file, JSON.stringify(state)); } catch { /* only used to recover */ }
}

function isAlive(pid) {
    try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

// Paths travel as environment variables, so no quoting can go wrong
const CLEANUP = `
$before = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$env:NC_BEFORE).LocalDateTime
$old = Get-Process -Id ([int]$env:NC_PID) -ErrorAction SilentlyContinue
if ($old -and $old.Path -eq $env:NC_EXE -and $old.StartTime -lt $before) { taskkill /PID $old.Id /T /F | Out-Null; "app $($old.Id)" }
Get-Process ffmpeg, ffprobe -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -and $_.Path.StartsWith($env:NC_DIR, 'OrdinalIgnoreCase') -and $_.StartTime -lt $before } |
  ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue; "$($_.ProcessName) $($_.Id)" }
exit 0`;

/** Ends leftovers of an earlier copy. Resolves to a list like ["app 123", "ffmpeg 456"]. */
function endLeftovers({ pid = 0, exe = process.execPath, dir, before }) {
    if (process.platform !== 'win32') return Promise.resolve([]);
    return new Promise(resolve => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CLEANUP], {
            windowsHide: true, timeout: 20000,
            env: { ...process.env, NC_PID: String(Number(pid) || 0), NC_EXE: exe, NC_DIR: dir + path.sep, NC_BEFORE: String(Math.floor(before)) }
        }, (err, stdout) => {
            if (err) console.warn('[desktop] could not check for leftover processes:', err.message);
            resolve(String(stdout || '').split(/\r?\n/).filter(Boolean));
        });
    });
}

/**
 * Becomes the only running copy. Resolves true when this copy should start, false when the
 * running one was shown instead.
 */
async function becomeOnlyInstance({ app, stateFile, dir, version, onShow, onReplaced, answerMs = ANSWER_MS }) {
    const startedAt = Date.now() - process.uptime() * 1000;
    const lock = () => app.requestSingleInstanceLock({ version });
    const asked = Date.now();

    if (!lock()) {
        const deadline = asked + answerMs;
        let answered = false;
        while (Date.now() < deadline) {
            await wait(250);
            const state = readState(stateFile);
            if (!state.pid) return false; // 2.3.2 or older: it shows its own window
            if (state.seen >= asked && !state.closing) return false;
            if (state.seen >= asked) answered = true;
            // closing for this version, or it ended by itself
            if ((answered || !isAlive(state.pid)) && lock()) break;
        }
        if (!app.hasSingleInstanceLock()) {
            const { pid } = readState(stateFile);
            console.warn(`[desktop] the running copy (${pid}) doesn't answer, ending it`);
            await endLeftovers({ pid, dir, before: startedAt });
            for (let i = 0; i < 20 && !lock(); i++) await wait(250);
            if (!app.hasSingleInstanceLock()) return false;
        }
    }

    const previous = readState(stateFile);
    writeState(stateFile, { pid: process.pid, version });
    app.on('second-instance', (event, argv, cwd, data) => {
        const closing = !!data?.version && data.version !== version;
        writeState(stateFile, { pid: process.pid, version, seen: Date.now(), closing });
        if (closing) onReplaced();
        else onShow();
    });

    const cleanup = endLeftovers({ pid: previous.pid === process.pid ? 0 : previous.pid, dir, before: startedAt })
        .then(ended => { if (ended.length) console.warn('[desktop] ended leftovers of an earlier copy:', ended.join(', ')); });
    // Its port and database must be free before this copy starts; otherwise don't delay the start
    if (previous.pid && previous.pid !== process.pid && isAlive(previous.pid)) await cleanup;
    return true;
}

module.exports = { becomeOnlyInstance, endLeftovers };
