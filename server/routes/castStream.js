/**
 * Public stream endpoints for TVs: /cast/:token/...
 * TVs can't log in, so the unguessable one-off token is the credential. Mounted before auth.
 * CORS is open because the Chromecast receiver fetches HLS with XHR from its own origin.
 */
const express = require('express');
const router = express.Router();
const castStreams = require('../services/castStreams');
const transcodeSession = require('../services/transcodeSession');

router.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    if (!/^[0-9a-f]{48}$/.test(req.params?.token || req.path.split('/')[1] || '')) return res.sendStatus(404);
    next();
});

const session = (token) => {
    const s = castStreams.get(token);
    return s?.sessionId ? transcodeSession.getSession(s.sessionId) : null;
};

router.get('/:token/stream.m3u8', async (req, res) => {
    const live = session(req.params.token);
    const playlist = live && await live.getPlaylist();
    if (!playlist) return res.sendStatus(404);
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(playlist);
});

router.get('/:token/stream.ts', (req, res) => {
    const s = castStreams.get(req.params.token);
    if (!s || s.kind !== 'ts') return res.sendStatus(404);
    castStreams.pipeTs(s, res);
});

router.get('/:token/:segment', async (req, res) => {
    if (!/^[\w-]+\.ts$/.test(req.params.segment)) return res.sendStatus(404);
    const live = session(req.params.token);
    const file = live && await live.getSegment(req.params.segment);
    if (!file) return res.sendStatus(404);
    res.setHeader('Content-Type', 'video/mp2t');
    res.sendFile(file);
});

module.exports = router;
