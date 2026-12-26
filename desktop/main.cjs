/**
 * nodecast-tv desktop app (Windows).
 *
 * Runs the normal nodecast server inside the app and shows the web UI in a window.
 * - Data (sources, users, databases) lives in %APPDATA%\nodecast-tv\data.
 * - The server listens on the whole network (port 3000 when free), so TVs can cast
 *   from it. This window needs no sign-in (server/services/desktopAccess.js); phones and other
 *   PCs sign in, exactly like the server version.
 * - Closing the window keeps nodecast running in the tray; "Quit" in the tray stops it.
 */
const { app, BrowserWindow, Menu, Tray, dialog, shell, nativeImage, safeStorage, screen, session } = require('electron');
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { desktopStrings } = require('./strings.cjs');

const ROOT = path.join(__dirname, '..');
const PREFERRED_PORT = 3000;
const ICON = path.join(__dirname, 'icon.png');

let mainWindow = null;
let tray = null;
let quitting = false;
let serverUrl = null;

// ---------------------------------------------------------------------------
// One app at a time: a second launch focuses the running one.
// ---------------------------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => showWindow());
    start();
}

function start() {
    app.setAppUserModelId('tv.nodecast.desktop');
    // Channels start playing without a click, as in the browser version after login
    app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

    const userData = app.getPath('userData');
    const logFile = setupLogging(path.join(userData, 'logs'));
    trackChildProcesses();

    app.whenReady().then(async () => {
        Menu.setApplicationMenu(null);
        const loadingScreen = createWindow();
        try {
            serverUrl = await startServer(path.join(userData, 'data'));
        } catch (err) {
            console.error('Server failed to start:', err);
            dialog.showErrorBox('nodecast-tv', `${desktopStrings().startFailed}\n\n${err.message}\n\n${logFile}`);
            quit();
            return;
        }
        createTray();
        // A fresh install starts the server in well under a second: let the loading screen
        // finish first, or opening the app cancels it mid-load (ERR_ABORTED).
        await loadingScreen;
        await openApp();
    });

    app.on('window-all-closed', () => { /* keep running in the tray */ });
    app.on('before-quit', () => { quitting = true; });
    app.on('will-quit', stopChildProcesses);
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
async function startServer(dataDir) {
    const port = await firstFreePort(PREFERRED_PORT);
    process.env.PORT = String(port);
    process.env.NODECAST_DATA_DIR = dataDir;
    // Temporary transcode files go next to the data, never into Program Files
    process.env.NODECAST_CACHE_DIR = path.join(app.getPath('userData'), 'transcode-cache');
    process.chdir(app.getPath('userData'));

    const access = require(path.join(ROOT, 'server', 'services', 'desktopAccess.js'));
    const desktopKey = crypto.randomBytes(32).toString('hex');
    access.enable(desktopKey);
    await access.ensureOwner();
    await protectProviderLogins();

    const { server } = require(path.join(ROOT, 'server', 'index.js'));
    // Wait on this server's own events: another program on the same port must not count
    await new Promise((resolve, reject) => {
        if (server.listening) return resolve();
        server.once('listening', resolve);
        server.once('error', reject);
    });

    const url = `http://127.0.0.1:${server.address().port}`;
    await waitForServer(url, 60000);
    // Only this app's window sends the key, and only to its own server
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${url}/*`] }, ({ requestHeaders }, callback) => {
        callback({ requestHeaders: { ...requestHeaders, [access.HEADER]: desktopKey } });
    });
    console.log(`[desktop] nodecast ready at ${url} (data: ${dataDir})`);
    return url;
}

/** Encrypts the stored provider logins with the Windows account (DPAPI). */
async function protectProviderLogins() {
    try {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('not available');
        await require(path.join(ROOT, 'server', 'db.js')).protectSecrets({
            encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
            decrypt: (text) => safeStorage.decryptString(Buffer.from(text, 'base64'))
        });
    } catch (err) {
        console.warn('[desktop] provider logins are not encrypted:', err.message);
    }
}

/** The normal browser doesn't have the window's key: it gets a one-time link instead. */
function openInDefaultBrowser() {
    const { createTicket } = require(path.join(ROOT, 'server', 'services', 'desktopAccess.js'));
    shell.openExternal(`${serverUrl}/api/auth/desktop-open?ticket=${createTicket()}`);
}

/** Port 3000 when free (stable address for phones and TVs), otherwise any free port. */
function firstFreePort(preferred) {
    const tryPort = (port) => new Promise((resolve) => {
        const probe = net.createServer().once('error', () => resolve(null)).once('listening', () => {
            const free = probe.address().port;
            probe.close(() => resolve(free));
        });
        // no host: same dual-stack (IPv4 + IPv6) binding the server uses
        probe.listen(port);
    });
    return tryPort(preferred).then(port => port ?? tryPort(0));
}

async function waitForServer(url, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${url}/api/version`);
            if (res.ok) return;
        } catch { /* not listening yet */ }
        await new Promise(r => setTimeout(r, 250));
    }
    throw new Error(`No response from ${url} after ${timeoutMs / 1000}s`);
}

// ---------------------------------------------------------------------------
// Child processes (ffmpeg / ffprobe)
// Windows does not end child processes with their parent, and a GUI app would flash a
// console window for each ffmpeg. Every spawn is hidden and stopped when the app quits.
// ---------------------------------------------------------------------------
const children = new Set();

function trackChildProcesses() {
    for (const name of ['spawn', 'execFile']) {
        const original = childProcess[name];
        childProcess[name] = function (file, args, options, ...rest) {
            // normalise (file, options) and (file, args, options)
            if (args && !Array.isArray(args) && typeof args === 'object') { options = args; args = undefined; }
            const opts = { ...(typeof options === 'object' && options ? options : {}), windowsHide: true };
            const child = args === undefined
                ? original.call(this, file, opts, ...(typeof options === 'function' ? [options, ...rest] : rest))
                : original.call(this, file, args, opts, ...(typeof options === 'function' ? [options, ...rest] : rest));
            children.add(child);
            child.once('exit', () => children.delete(child));
            return child;
        };
    }
}

function stopChildProcesses() {
    for (const child of children) {
        try { child.kill(); } catch { /* already gone */ }
    }
    children.clear();
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------
/** Compares origins: "http://127.0.0.1:3000.example.com" only starts like our address. */
function isOwnPage(url) {
    try { return !!serverUrl && new URL(url).origin === new URL(serverUrl).origin; } catch { return false; }
}

/** Only web links: file: or app links from provider data must not start programs. */
function openInBrowser(url) {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

function createWindow() {
    const state = loadWindowState();
    mainWindow = new BrowserWindow({
        width: state.width || 1366,
        height: state.height || 820,
        x: state.x,
        y: state.y,
        minWidth: 800,
        minHeight: 560,
        backgroundColor: '#0b0b0f',
        icon: ICON,
        title: 'nodecast-tv',
        show: false,
        autoHideMenuBar: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    if (state.maximized) mainWindow.maximize();

    const loadingScreen = mainWindow.loadFile(path.join(__dirname, 'loading.html')).catch(() => {});
    mainWindow.once('ready-to-show', () => mainWindow.show());

    // Links to other sites (TMDB, provider pages) open in the normal browser
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (!isOwnPage(url)) openInBrowser(url);
        return { action: 'deny' };
    });
    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (serverUrl && !isOwnPage(url)) {
            event.preventDefault();
            openInBrowser(url);
        }
    });

    // Keyboard: F11 full screen, Ctrl+R / F5 reload, Ctrl+Shift+I developer tools
    mainWindow.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return;
        const key = input.key.toLowerCase();
        if (key === 'f11') mainWindow.setFullScreen(!mainWindow.isFullScreen());
        else if (key === 'f5' || (input.control && key === 'r')) mainWindow.webContents.reload();
        else if (input.control && input.shift && key === 'i') mainWindow.webContents.toggleDevTools();
        else return;
        event.preventDefault();
    });

    mainWindow.on('close', (event) => {
        saveWindowState();
        if (quitting) return;
        // Keep the server running for casting and phones; hide to the tray
        event.preventDefault();
        mainWindow.hide();
        notifyStillRunning();
    });
    return loadingScreen;
}

/**
 * Shows the interface. ERR_ABORTED only means another navigation took over (the start
 * page sends a new install to the sign-up page), so it is not an error; real failures
 * are retried before giving up.
 */
async function openApp(attempt = 1) {
    try {
        await mainWindow.loadURL(serverUrl);
    } catch (err) {
        if (err.code === 'ERR_ABORTED' || err.errno === -3) return;
        console.warn(`[desktop] opening the interface failed (attempt ${attempt}):`, err.message);
        if (attempt >= 3) {
            dialog.showErrorBox('nodecast-tv', `${desktopStrings().startFailed}\n\n${err.message}`);
            return;
        }
        await new Promise(r => setTimeout(r, 500));
        await openApp(attempt + 1);
    }
}

function showWindow() {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
}

function quit() {
    quitting = true;
    app.quit();
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------
function createTray() {
    const s = desktopStrings();
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
    tray.setToolTip('nodecast-tv');
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: s.open, click: showWindow },
        { label: s.openInBrowser, click: openInDefaultBrowser },
        { type: 'separator' },
        { label: s.quit, click: quit }
    ]));
    tray.on('click', showWindow);
}

let notified = false;
function notifyStillRunning() {
    if (notified || !tray) return;
    notified = true;
    const s = desktopStrings();
    tray.displayBalloon?.({ iconType: 'info', title: 'nodecast-tv', content: s.stillRunning });
}

// ---------------------------------------------------------------------------
// Window size and position between launches
// ---------------------------------------------------------------------------
function windowStateFile() {
    return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
    let state;
    try { state = JSON.parse(fs.readFileSync(windowStateFile(), 'utf8')) || {}; } catch { return {}; }
    // The monitor it was on may be gone: let Windows place the window then
    const visible = screen.getAllDisplays().some(({ workArea: a }) =>
        state.x < a.x + a.width - 100 && state.x + state.width > a.x + 100 && state.y >= a.y - 10 && state.y < a.y + a.height - 50);
    if (!visible) { delete state.x; delete state.y; }
    return state;
}

function saveWindowState() {
    if (!mainWindow) return;
    const maximized = mainWindow.isMaximized();
    const bounds = maximized ? loadWindowState() : mainWindow.getBounds();
    try {
        fs.writeFileSync(windowStateFile(), JSON.stringify({ ...bounds, maximized }));
    } catch { /* not important */ }
}

// ---------------------------------------------------------------------------
// Log file (the app has no console): %APPDATA%\nodecast-tv\logs\main.log
// ---------------------------------------------------------------------------
function setupLogging(dir) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'main.log');
    try { if (fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, `${file}.old`); } catch { /* new file */ }
    const stream = fs.createWriteStream(file, { flags: 'a' });
    for (const level of ['log', 'info', 'warn', 'error']) {
        const original = console[level].bind(console);
        console[level] = (...args) => {
            original(...args);
            const text = args.map(a => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
            stream.write(`${new Date().toISOString()} [${level}] ${text}\n`);
        };
    }
    process.on('uncaughtException', err => console.error('Uncaught:', err));
    process.on('unhandledRejection', err => console.error('Unhandled rejection:', err));
    return file;
}
