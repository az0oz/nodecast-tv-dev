/**
 * TilePlayer - one live stream in a Multiview tile, using the same pipeline as
 * the main player: probe the stream, then transcode (e.g. HEVC or AC3, which
 * browsers can't play), remux (raw .ts) or play directly with hls.js.
 * Each tile has its own probe and transcode lease, so tiles don't cancel each other.
 */
class TilePlayer {
    /**
     * @param {HTMLVideoElement} video
     * @param {{onStatus?: (mode: string, text: string) => void, onInfo?: (info: object) => void, onError?: (msg: string) => void}} hooks
     */
    constructor(video, hooks = {}) {
        this.video = video;
        this.hooks = hooks;
        this.hls = null;
        this.generation = 0;
        this.stopped = true; // nothing playing: Play must start the stream again
        this.probe = typeof PlaybackProbe !== 'undefined' ? new PlaybackProbe(fetch) : null;
        this.sessions = typeof PlaybackSessions !== 'undefined' ? new PlaybackSessions(true) : null;
    }

    /**
     * Decide how to play a probed stream. Mirrors VideoPlayer's live logic. Pure.
     * @param {object|null} info - /api/probe result (null if probing failed or is off)
     * @param {object} settings - player settings (autoTranscode, forceVideoTranscode, forceRemux)
     * @returns {{mode: 'transcode', videoMode: 'copy'|'encode'} | {mode: 'remux'} | {mode: 'direct'}}
     */
    static plan(info, settings = {}) {
        if (settings.forceVideoTranscode) return { mode: 'transcode', videoMode: 'encode' };
        if (info?.needsTranscode) {
            return { mode: 'transcode', videoMode: String(info.video || '').includes('h264') ? 'copy' : 'encode' };
        }
        if (info?.needsRemux || settings.forceRemux) return { mode: 'remux' };
        return { mode: 'direct' };
    }

    /**
     * Provider refusal found by the probe (e.g. 403 when the plan's connection is in use),
     * as tile text; null when the stream is reachable. Pure.
     */
    static refusal(info) {
        const code = String(info?.error || '').match(/\b(401|403|404|406|429|458|509)\b/)?.[1];
        return code ? `Provider refused (${code}) - connection limit reached?` : null;
    }

    static statusFor(plan) {
        if (plan.mode === 'transcode') {
            return plan.videoMode === 'copy' ? ['transcoding', 'Transcoding (Audio)'] : ['transcoding', 'Transcoding (Video)'];
        }
        if (plan.mode === 'remux') return ['remuxing', 'Remux'];
        return ['direct', 'Direct'];
    }

    static remuxUrl(url, info, program = null) {
        const codecs = info?.audioCodecs || (info?.audio ? [info.audio] : []);
        const selection = program == null ? '' : '&program=' + encodeURIComponent(program);
        return `/api/remux?url=${encodeURIComponent(url)}&audioCodecs=${encodeURIComponent(codecs.join(','))}${selection}`;
    }

    settings() {
        return (typeof window !== 'undefined' && window.app?.player?.settings) || { autoTranscode: true };
    }

    /** @param {{sourceId: number, streamId: string, program?: string}} channel */
    async play(channel) {
        this.stop();
        this.stopped = false;
        const gen = ++this.generation;
        const settings = this.settings();
        const format = settings.streamFormat || 'm3u8';
        const { url } = await API.request('GET',
            `/proxy/xtream/${channel.sourceId}/stream/${encodeURIComponent(channel.streamId)}/live?container=${format}`);
        if (gen !== this.generation) return;

        let info = null;
        if (settings.autoTranscode !== false && this.probe) {
            this.hooks.onStatus?.('probing', 'Checking stream…');
            try {
                info = await this.probe.read(url, { program: channel.program });
            } catch (err) {
                if (err.name === 'AbortError') return;
                console.warn('[Multiview] Probe failed, playing directly:', err.message);
            }
            if (gen !== this.generation) return;
            if (info) this.hooks.onInfo?.(info);
            const refused = TilePlayer.refusal(info);
            if (refused) {
                this.hooks.onStatus?.('probing', '');
                this.hooks.onError?.(refused);
                return; // don't start a transcode that can only retry against a 403
            }
        }

        const plan = TilePlayer.plan(info, settings);
        this.hooks.onStatus?.(...TilePlayer.statusFor(plan));

        if (plan.mode === 'transcode') {
            const session = await this.sessions.create(url, {
                program: channel.program || null,
                videoMode: plan.videoMode,
                videoCodec: info?.video,
                audioCodec: info?.audio,
                audioChannels: info?.audioChannels,
                videoHeight: info?.height
            });
            if (gen !== this.generation) return;
            this.playHls(session.playlistUrl, gen);
        } else if (plan.mode === 'remux') {
            this.video.src = TilePlayer.remuxUrl(url, info, channel.program);
        } else {
            this.playHls(`/api/proxy/stream?url=${encodeURIComponent(url)}`, gen);
        }
        await this.video.play().catch(() => {});
    }

    playHls(src, gen) {
        if (!(window.Hls?.isSupported())) {
            this.video.src = src;
            return;
        }
        const hls = new Hls({ enableWorker: true, startFragPrefetch: true, maxBufferLength: 10, liveSyncDurationCount: 3 });
        this.hls = hls;
        hls.on(Hls.Events.ERROR, (ev, data) => {
            if (this.hls !== hls || gen !== this.generation) return;
            const message = MultiviewPage.errorMessage(data);
            if (message) this.hooks.onError?.(message);
            if (data.fatal) {
                hls.destroy();
                this.hls = null;
                this.stopped = true; // Play retries the stream
            }
        });
        hls.loadSource(src);
        hls.attachMedia(this.video);
    }

    stop() {
        this.stopped = true;
        this.generation++;
        this.probe?.cancel();
        this.sessions?.stop();
        this.hls?.destroy();
        this.hls = null;
        this.video.removeAttribute('src');
        this.video.load();
    }
}

if (typeof module !== 'undefined') module.exports = TilePlayer;
if (typeof window !== 'undefined') window.TilePlayer = TilePlayer;
