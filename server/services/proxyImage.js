/**
 * Image proxy for channel logos and posters (avoids mixed content on HTTPS pages).
 * GET /api/proxy/image?url=...
 */
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { fetchRepaired } = require('./streamRedirect');

const TIMEOUT_MS = 20000;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

async function proxyImage(req, res) {
    const { url } = req.query;
    if (!url) return res.status(400).json({ error: 'URL required' });

    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, TIMEOUT_MS);
    res.once('close', abort);
    try {
        const response = await fetchRepaired(url, {
            signal: controller.signal,
            headers: { 'User-Agent': USER_AGENT, Accept: 'image/*,*/*;q=0.8' }
        });
        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            return res.status(response.status).send('Failed to fetch image');
        }
        // Many providers label images wrongly or not at all, but a page must never be served as one
        const type = response.headers.get('content-type') || 'image/png';
        if (/html|javascript|xml(?!.*svg)/i.test(type) && !/^image\//i.test(type)) {
            await response.body?.cancel().catch(() => {});
            return res.status(415).send('Not an image');
        }
        res.set({
            'Content-Type': type,
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=86400',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox"
        });
        if (!response.body) return res.end();
        // pipeline (not pipe): a provider dropping the connection must not crash the server
        await pipeline(Readable.fromWeb(response.body), res);
    } catch (err) {
        if (res.headersSent || res.destroyed) return res.destroy();
        console.error('Image proxy error:', err.message);
        res.status(502).send('Image proxy error');
    } finally {
        clearTimeout(timer);
        res.off('close', abort);
    }
}

module.exports = proxyImage;
