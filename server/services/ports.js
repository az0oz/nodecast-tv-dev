/** Finding and keeping a port when the usual one is taken by another program. */
const net = require('net');

const RANGE = 10; // 3000-3009: predictable addresses for phones and TVs
const RETRIES = 4;

function canBind(port, host) {
    return new Promise(resolve => {
        const probe = net.createServer();
        // a computer without IPv6 can't bind "::", which doesn't mean the port is taken
        probe.once('error', err => resolve(host === '::' && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(err.code)));
        probe.listen({ port, host, exclusive: true }, () => probe.close(() => resolve(true)));
    });
}

/** Checks 127.0.0.1 too: Windows lets us share a port with a program that listens only there. */
async function isFree(port) {
    for (const host of ['127.0.0.1', '0.0.0.0', '::']) if (!await canBind(port, host)) return false;
    return true;
}

/** The first free port from preferred up, or 0 (any) when all are taken. */
async function firstFreePort(preferred, range = RANGE) {
    for (let port = preferred; port < preferred + range; port++) if (await isFree(port)) return port;
    return 0;
}

/**
 * Keeps trying when the port is taken: the same one briefly (a previous copy may be closing),
 * then the next free one. A fixed port (PORT set by the user) is never replaced.
 */
function listenWithFallback(server, port, { fixed = false, delay = 300, onFail }) {
    let attempts = 0;
    server.on('error', async err => {
        const busy = ['EADDRINUSE', 'EACCES'].includes(err.code) && !server.listening;
        if (busy && attempts++ < RETRIES) {
            setTimeout(() => server.listen(port), delay);
        } else if (busy && !fixed && attempts <= RETRIES + 3) {
            const next = await firstFreePort(port + 1);
            console.warn(`Port ${port} is used by another program, using ${next || 'any free port'} instead`);
            server.listen(next);
        } else {
            onFail(err);
        }
    });
}

module.exports = { isFree, firstFreePort, listenWithFallback };
