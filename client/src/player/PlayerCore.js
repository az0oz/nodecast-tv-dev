/**
 * PlayerCore - features shared by the live player (LivePlayer) and the VOD player (WatchPage).
 *
 * Both players keep their own load/remux/transcode logic; anything that is the same
 * for both lives here so it is written and fixed once:
 *   - Picture-in-Picture, quality labels
 *   - Media Session (lock screen / media keys / headset buttons)
 *   - Stream statistics overlay (Shift+S)
 *   - Playback speed (VOD) and Skip Intro (episodes)
 */

import { API } from '../core/api.js';
import { t } from '../core/i18n.js';

export const PlayerCore = {
    SPEEDS: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],

    qualityLabel(height) {
        if (height >= 2160) return '4K';
        if (height >= 1440) return '1440p';
        if (height >= 1080) return '1080p';
        if (height >= 720) return '720p';
        if (height >= 480) return '480p';
        if (height > 0) return `${height}p`;
        return null;
    },

    async togglePictureInPicture(video) {
        try {
            if (document.pictureInPictureElement) {
                await document.exitPictureInPicture();
            } else if (document.pictureInPictureEnabled && video.readyState >= 2) {
                await video.requestPictureInPicture();
            } else if (typeof video.webkitSetPresentationMode === 'function') {
                const mode = video.webkitPresentationMode;
                video.webkitSetPresentationMode(mode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
            }
        } catch (err) {
            if (err.name !== 'NotAllowedError') console.error('Picture-in-Picture error:', err);
        }
    },

    /** Copy a stream link, with brief feedback on the button. */
    async copyStreamUrl(url, button) {
        if (!url) return;
        const link = url.startsWith('/') ? window.location.origin + url : url;
        try {
            // Only available on HTTPS and localhost
            await navigator.clipboard.writeText(link);
        } catch {
            prompt(t('copy_this_url'), link);
            return;
        }
        if (!button || button.dataset.copied) return;
        const label = button.innerHTML;
        button.dataset.copied = '1';
        button.textContent = t('copied');
        setTimeout(() => {
            button.innerHTML = label;
            delete button.dataset.copied;
        }, 1500);
    },

    nextSpeed(current) {
        const i = PlayerCore.SPEEDS.indexOf(current);
        return PlayerCore.SPEEDS[(i + 1) % PlayerCore.SPEEDS.length] ?? 1;
    },

    /**
     * Collect stats for the overlay. Pure enough to unit test with fakes.
     */
    collectStats(video, hls) {
        const stats = {};
        if (video.videoWidth) stats.resolution = `${video.videoWidth}×${video.videoHeight}`;
        const quality = typeof video.getVideoPlaybackQuality === 'function' ? video.getVideoPlaybackQuality() : null;
        if (quality) stats.droppedFrames = `${quality.droppedVideoFrames} / ${quality.totalVideoFrames}`;
        const buffered = video.buffered;
        for (let i = 0; i < (buffered?.length || 0); i++) {
            if (buffered.start(i) <= video.currentTime && buffered.end(i) >= video.currentTime) {
                stats.buffer = `${(buffered.end(i) - video.currentTime).toFixed(1)} s`;
            }
        }
        if (hls) {
            const level = hls.levels?.[hls.currentLevel];
            if (level?.bitrate) stats.bitrate = `${(level.bitrate / 1e6).toFixed(2)} Mbps`;
            if (level?.videoCodec || level?.audioCodec) stats.codecs = [level.videoCodec, level.audioCodec].filter(Boolean).join(', ');
            if (hls.bandwidthEstimate) stats.bandwidth = `${(hls.bandwidthEstimate / 1e6).toFixed(1)} Mbps`;
            if (hls.latency) stats.latency = `${hls.latency.toFixed(1)} s`;
            stats.engine = 'hls.js';
        } else if (video.currentSrc) {
            stats.engine = 'native';
        }
        return stats;
    },

    /**
     * Wire shared features into a player.
     * @param {object} player - LivePlayer or WatchPage instance (needs .video, optional .hls)
     * @param {object} opts
     *   kind: 'live' | 'vod'
     *   container: element that holds the <video>
     *   controls: element to append extra buttons to (optional)
     *   before: element in controls to insert buttons before (optional)
     *   isActive(): whether this player is the one on screen
     *   getMeta(): { title, subtitle, artwork }
     *   actions: { next(), previous() } for media keys
     *   isEpisode(): whether to offer Skip Intro
     */
    attach(player, opts) {
        const video = player.video;
        if (!video || video.dataset.playerCore) return;
        video.dataset.playerCore = '1';
        const state = { opts, statsTimer: null };
        player.playerCore = state;

        // Stats overlay
        const statsEl = document.createElement('div');
        statsEl.className = 'stream-stats hidden';
        opts.container?.appendChild(statsEl);
        state.statsEl = statsEl;
        const renderStats = () => {
            const s = PlayerCore.collectStats(video, player.hls);
            statsEl.innerHTML = Object.entries(s)
                .map(([k, v]) => `<div><span>${k}</span><b>${String(v).replace(/[<>&]/g, '')}</b></div>`).join('')
                || '<div>' + t('no_stream') + '</div>';
        };
        state.toggleStats = (force) => {
            const show = force ?? statsEl.classList.contains('hidden');
            statsEl.classList.toggle('hidden', !show);
            clearInterval(state.statsTimer);
            if (show) {
                renderStats();
                state.statsTimer = setInterval(renderStats, 1000);
            }
        };

        // Speed button (VOD only)
        if (opts.kind === 'vod' && opts.controls) {
            const btn = document.createElement('button');
            btn.className = 'watch-btn speed-btn';
            btn.title = t('playback_speed');
            const apply = (rate) => {
                video.defaultPlaybackRate = rate; // survives source reloads
                video.playbackRate = rate;
                btn.textContent = `${rate}×`;
            };
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const rate = PlayerCore.nextSpeed(video.playbackRate);
                apply(rate);
                API.settings.updateUser({ playbackRate: rate }).catch(() => {});
            });
            opts.controls.insertBefore(btn, opts.before || null);
            // Re-apply after each new source (browsers reset playbackRate on load)
            video.addEventListener('loadedmetadata', () => apply(state.rate ?? 1));
            btn.textContent = '1×';
            state.speedBtn = btn;
            API.settings.get().then(s => { state.rate = s.playbackRate || 1; apply(state.rate); }).catch(() => {});
            video.addEventListener('ratechange', () => { btn.textContent = `${video.playbackRate}×`; });
            btn.addEventListener('click', () => { state.rate = video.playbackRate; });
        }

        // Skip intro (episodes, first 5 minutes)
        if (opts.kind === 'vod' && opts.container) {
            const skip = document.createElement('button');
            skip.className = 'skip-intro-btn hidden';
            skip.textContent = t('skip_intro');
            skip.addEventListener('click', (e) => {
                e.stopPropagation();
                video.currentTime = Math.min(video.currentTime + (state.skipSeconds || 85), (video.duration || Infinity) - 1);
                skip.classList.add('hidden');
                state.skipUsed = true;
            });
            opts.container.appendChild(skip);
            API.settings.get().then(s => { state.skipSeconds = s.skipIntroSeconds; }).catch(() => {});
            video.addEventListener('loadstart', () => { state.skipUsed = false; });
            video.addEventListener('timeupdate', () => {
                const show = !state.skipUsed && opts.isEpisode?.() && state.skipSeconds > 0
                    && video.currentTime > 5 && video.currentTime < 300;
                skip.classList.toggle('hidden', !show);
            });
        }

        // Media Session
        const updateSession = () => {
            if (!('mediaSession' in navigator) || !opts.isActive?.()) return;
            const meta = opts.getMeta?.() || {};
            try {
                navigator.mediaSession.metadata = new MediaMetadata({
                    title: meta.title || 'nodecast-tv',
                    artist: meta.subtitle || '',
                    artwork: meta.artwork ? [{ src: meta.artwork, sizes: '512x512' }] : []
                });
                const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* unsupported */ } };
                set('play', () => video.play());
                set('pause', () => video.pause());
                set('nexttrack', opts.actions?.next || null);
                set('previoustrack', opts.actions?.previous || null);
                set('seekbackward', opts.kind === 'vod' ? () => { video.currentTime -= 10; } : null);
                set('seekforward', opts.kind === 'vod' ? () => { video.currentTime += 10; } : null);
            } catch (err) {
                console.warn('[PlayerCore] Media Session error:', err.message);
            }
        };
        video.addEventListener('playing', updateSession);

        // Shift+S toggles stats for whichever player is on screen
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'S' || !e.shiftKey || !opts.isActive?.()) return;
            if (e.target.closest?.('input, textarea, select')) return;
            e.preventDefault();
            state.toggleStats();
        });

        API.settings.get().then(s => { if (s.showStreamStats) state.toggleStats(true); }).catch(() => {});
        return state;
    }
};
