/**
 * TilePlayer - one live stream in a Multiview tile, using the same pipeline as
 * the main player: probe the stream, then transcode (e.g. HEVC or AC3, which
 * browsers can't play), remux (raw .ts) or play directly with hls.js.
 * Each tile has its own probe and transcode lease, so tiles don't cancel each other.
 */

import Hls from 'hls.js';
import { API } from '../core/api.js';
import { PlaybackProbe } from './PlaybackProbe.js';
import { PlaybackSessions } from './PlaybackSessions.js';
import { t } from '../core/i18n.js';

export class TilePlayer {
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
        this.probe = new PlaybackProbe(fetch);
        this.sessions = new PlaybackSessions(true);
        // Remuxed streams report failures only on the video element
        video.addEventListener?.('error', () => {
            if (this.stopped || this.hls || !video.error || !video.getAttribute('src')) return;
            this.onRemuxError();
        });
    }

    /** The browser can't decode the original audio: play it once more with converted audio. */
    async onRemuxError() {
        const gen = this.generation, retry = this.retryRemux;
        this.retryRemux = null;
        try {
            if (!retry) throw new Error('stream failed');
            // Release the provider's connection first: many allow only one
            this.video.removeAttribute('src');
            this.video.load();
            await retry();
        } catch (err) {
            if (gen !== this.generation) return;
            this.stopped = true;
            this.hooks.onError?.(t('stream_interrupted_retry'));
        }
    }

    /** Tile status text for an hls.js error (shown as soon as the provider refuses). Pure for tests. */
    static errorMessage(data) {
        const code = data?.response?.code;
        const url = String(data?.frag?.url || data?.context?.url || data?.url || '');
        if (url.includes('/api/transcode/')) {
            return data?.fatal ? t('stream_interrupted_retry') : '';
        }
        if ([401, 403, 404, 406, 429, 458, 509].includes(code)) {
            return t('provider_refused', { code });
        }
        return data?.fatal ? (code ? t('stream_error_code', { code }) : t('stream_error')) : '';
    }

    /**
     * Decide how to play a probed stream. Mirrors LivePlayer's live logic. Pure.
     * @param {object|null} info - /api/probe result (null if probing failed or is off)
     * @param {object} settings - player settings (autoTranscode, forceVideoTranscode, forceRemux)
     * @returns {{mode: 'transcode', videoMode: 'copy'|'encode'} | {mode: 'remux'} | {mode: 'direct'}}
     */
    static choosePlaybackMode(info, settings = {}) {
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
        return code ? t('provider_refused', { code }) : null;
    }

    static statusFor(plan) {
        if (plan.mode === 'transcode') {
            return plan.videoMode === 'copy' ? ['transcoding', t('status_transcoding_audio')] : ['transcoding', t('status_transcoding_video')];
        }
        if (plan.mode === 'remux') return ['remuxing', t('status_remux')];
        return ['direct', t('direct')];
    }

    static remuxUrl(url, info, program = null) {
        const codecs = info?.audioCodecs || (info?.audio ? [info.audio] : []);
        const selection = program == null ? '' : '&program=' + encodeURIComponent(program);
        return `/api/remux?url=${encodeURIComponent(url)}&audioCodecs=${encodeURIComponent(codecs.join(','))}${selection}`;
    }

    loadPlayerSettings() {
        return (typeof window !== 'undefined' && window.app?.player?.settings) || { autoTranscode: true };
    }

    /** @param {{sourceId: number, streamId: string, program?: string}} channel */
    async play(channel) {
        this.stop();
        this.stopped = false;
        const gen = ++this.generation;
        try {
            await this.start(channel, gen);
        } catch (err) {
            if (gen !== this.generation) return; // stopped or switched meanwhile
            this.stopped = true; // Play starts the stream again
            throw err;
        }
    }

    async start(channel, gen) {
        const settings = this.loadPlayerSettings();
        const format = settings.streamFormat || 'm3u8';
        const { url } = await API.request('GET',
            `/proxy/xtream/${channel.sourceId}/stream/${encodeURIComponent(channel.streamId)}/live?container=${format}`);
        if (gen !== this.generation) return;

        let info = null;
        if (settings.autoTranscode !== false && this.probe) {
            this.hooks.onStatus?.('probing', t('checking_stream'));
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
                this.stopped = true; // holds no provider connection; Play tries again
                return; // don't start a transcode that can only retry against a 403
            }
        }

        const plan = TilePlayer.choosePlaybackMode(info, settings);
        this.retryRemux = plan.mode === 'remux'
            ? () => this.playPlan({ mode: 'transcode', videoMode: 'copy' }, url, info, channel, gen) : null;
        await this.playPlan(plan, url, info, channel, gen);
    }

    async playPlan(plan, url, info, channel, gen) {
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
        if (!(Hls?.isSupported())) {
            this.video.src = src;
            return;
        }
        const hls = new Hls({ enableWorker: true, startFragPrefetch: true, maxBufferLength: 10, liveSyncDurationCount: 3 });
        this.hls = hls;
        hls.on(Hls.Events.ERROR, (ev, data) => {
            if (this.hls !== hls || gen !== this.generation) return;
            const message = TilePlayer.errorMessage(data);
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
