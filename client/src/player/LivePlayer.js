/**
 * Video Player Component
 * Handles HLS video playback with custom controls
 */

import Hls from 'hls.js';
import { API } from '../core/api.js';
import { CaptionTracks } from './CaptionTracks.js';
import { HlsAudioRecovery } from './HlsAudioRecovery.js';
import { PlaybackProbe } from './PlaybackProbe.js';
import { PlaybackSessions } from './PlaybackSessions.js';
import { PlayerCore } from './PlayerCore.js';
import { PlayerFullscreen } from './PlayerFullscreen.js';
import { dateLocale, t } from '../core/i18n.js';

// Check if device is mobile
function isMobile() {
    return /Mobi|Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
}

// iPadOS reports a desktop Safari user agent, so also check for touch support
function isIOS() {
    const nav = globalThis.navigator || {};
    return /iP(hone|ad|od)/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
}

export class LivePlayer {
    constructor() {
        this.video = document.getElementById('video-player');

        // iOS: ensure inline playback (not fullscreen by default)
        if (this.video) {
            this.video.setAttribute('playsinline', '');
            this.video.setAttribute('webkit-playsinline', '');
        }

        this.container = document.querySelector('.video-container');
        this.overlay = document.getElementById('player-overlay');
        this.nowPlaying = document.getElementById('now-playing');
        this.hls = null;
        this.currentChannel = null;
        this.overlayTimer = null;
        this.overlayDuration = 5000; // 5 seconds
        this.isUsingProxy = false;
        this.currentUrl = null;
        this.settingsLoaded = false;

        // Settings - start with defaults, load from server async
        this.settings = this.getDefaultSettings();

        // Load settings from server, then init
        this.loadSettingsFromServer().then(() => {
            this.init();
        });
    }

    /**
     * Default settings
     */
    getDefaultSettings() {
        return {
            arrowKeysChangeChannel: true,
            overlayDuration: 5,
            defaultVolume: 80,
            rememberVolume: true,
            lastVolume: 80,
            autoPlayNextEpisode: false,
            forceProxy: false,
            forceTranscode: false,
            forceRemux: false,
            autoTranscode: true,
            streamFormat: 'm3u8',
            epgRefreshInterval: '24'
        };
    }

    /**
     * Load settings from server API
     */
    async loadSettingsFromServer() {
        try {
            const serverSettings = await API.settings.get();
            this.settings = { ...this.getDefaultSettings(), ...serverSettings };
            this.savedSettings = { ...this.settings };
            this.settingsLoaded = true;
            console.log('[Player] Settings loaded from server');
        } catch (err) {
            console.warn('[Player] Failed to load settings from server, using defaults:', err.message);
            // Fall back to localStorage for backwards compatibility
            try {
                const saved = localStorage.getItem('nodecast_tv_player_settings');
                if (saved) {
                    this.settings = { ...this.getDefaultSettings(), ...JSON.parse(saved) };
                    console.log('[Player] Settings loaded from localStorage (fallback)');
                }
            } catch (localErr) {
                console.error('[Player] Error loading localStorage settings:', localErr);
            }
        }
    }

    /**
     * Save changed settings to the server, shortly after the last change. Only what changed here is
     * sent: this copy may be older than changes made on another page or device.
     */
    saveSettings() {
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => this.saveChangedSettings(), 400);
    }

    async saveChangedSettings() {
        const changed = Object.fromEntries(Object.entries(this.settings)
            .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(this.savedSettings?.[key])));
        if (!Object.keys(changed).length) return;
        try {
            await API.settings.update(changed);
            this.savedSettings = { ...this.savedSettings, ...changed };
            console.log('[Player] Settings saved to server');
        } catch (err) {
            console.error('[Player] Error saving settings to server:', err);
            // Also save to localStorage as backup
            try {
                localStorage.setItem('nodecast_tv_player_settings', JSON.stringify(this.settings));
            } catch (localErr) {
                console.error('[Player] Error saving to localStorage:', localErr);
            }
        }
    }

    /**
     * Legacy sync method for compatibility - calls async version
     */
    loadSettings() {
        return this.settings;
    }

    /**
     * Get HLS.js configuration with buffer settings optimized for stable playback
     */
    getHlsConfig() {
        return {
            enableWorker: true,
            startFragPrefetch: true,       // Fetch the first fragment while the manifest is parsed (faster zapping)
            // Buffer settings to prevent underruns during background tab throttling
            maxBufferLength: 30,           // Buffer up to 30 seconds of content
            maxMaxBufferLength: 60,        // Absolute max buffer 60 seconds
            maxBufferSize: 60 * 1000 * 1000, // 60MB max buffer size
            maxBufferHole: 1.0,            // Allow 1s holes in buffer (helps with discontinuities)
            // Live stream settings - stay further from live edge for stability
            liveSyncDurationCount: 3,      // Stay 3 segments behind live
            liveMaxLatencyDurationCount: 10, // Allow up to 10 segments behind before catching up
            liveBackBufferLength: 30,      // Keep 30s of back buffer for seeking
            // Audio discontinuity handling (fixes garbled audio during ad transitions)
            stretchShortVideoTrack: true,  // Stretch short segments to avoid gaps
            forceKeyFrameOnDiscontinuity: true, // Force keyframe sync on discontinuity
            // Audio settings - prevent glitches during stream transitions
            // Higher drift tolerance = less aggressive correction = fewer glitches
            maxAudioFramesDrift: 8,        // Allow ~185ms audio drift before correction (was 4)
            // Disable progressive/streaming mode for stability with discontinuities
            progressive: false,
            // Stall recovery settings
            nudgeOffset: 0.2,              // Larger nudge steps for recovery (default 0.1)
            nudgeMaxRetry: 6,              // More retry attempts (default 3)
            // Faster recovery from errors
            levelLoadingMaxRetry: 4,
            manifestLoadingMaxRetry: 4,
            fragLoadingMaxRetry: 6,
            // Low latency mode off for more stable audio
            lowLatencyMode: false,
            // Caption/Subtitle settings
            enableCEA708Captions: true,    // Enable CEA-708 closed captions
            enableWebVTT: true,            // Enable WebVTT subtitles
            renderTextTracksNatively: false // CaptionTracks owns removable browser tracks
        };
    }

    /**
     * Initialize custom video controls for mobile
     */
    /**
     * Initialize custom video controls
     */
    initCustomControls() {
        // Elements
        this.controlsOverlay = document.getElementById('player-controls-overlay');
        this.loadingSpinner = document.getElementById('player-loading');

        // iOS Safari: detect and compensate for floating bottom toolbar
        const updateIosUiBottom = () => {
            let uiBottom = 0;
            if (window.visualViewport) {
                const vv = window.visualViewport;
                uiBottom = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
            }
            document.documentElement.style.setProperty('--ios-ui-bottom', uiBottom + 'px');
        };

        updateIosUiBottom();

        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', updateIosUiBottom);
            window.visualViewport.addEventListener('scroll', updateIosUiBottom);
        } else {
            window.addEventListener('resize', updateIosUiBottom);
        }

        // iOS: use custom --vh unit to avoid 100vh issues with dynamic toolbar
        if (isIOS() && this.container) {
            const vh = window.innerHeight * 0.01;
            document.documentElement.style.setProperty('--vh', `${vh}px`);
            this.container.style.height = 'calc(var(--vh) * 100)';
        }

        // Apply safe area + iOS toolbar padding to controls overlay
        if (this.controlsOverlay) {
            this.controlsOverlay.style.paddingBottom = 'calc(env(safe-area-inset-bottom, 0px) + var(--ios-ui-bottom, 0px) + 12px)';
        }

        const btnPlay = document.getElementById('btn-play');
        const btnMute = document.getElementById('btn-mute');
        const btnFullscreen = document.getElementById('btn-fullscreen');
        const volumeSlider = document.getElementById('player-volume');
        const channelNameEl = document.getElementById('player-channel-name');

        if (!this.controlsOverlay) return;

        // Disable native controls
        this.video.controls = false;

        // Initial State: Hide all overlay elements until content is loaded
        this.loadingSpinner?.classList.remove('show');
        this.controlsOverlay?.classList.add('hidden');

        // Play/Pause toggle
        const togglePlay = () => {
            if (this.video.paused) {
                this.video.play()?.catch?.(() => {}); // nothing loaded yet
            } else {
                this.video.pause();
            }
        };

        btnPlay?.addEventListener('click', (e) => {
            e.stopPropagation();
            togglePlay();
        });

        // Stop button (ends playback and the server-side transcode session)
        document.getElementById('btn-stop')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.stop();
        });

        // Center play button (large button shown when paused)
        const centerPlayBtn = document.getElementById('player-center-play');
        centerPlayBtn?.addEventListener('click', (e) => {
            e.stopPropagation();
            togglePlay();
        });

        // Click on video to toggle play/pause
        this.video?.addEventListener('click', (e) => {
            e.stopPropagation();
            togglePlay();
        });

        // Update play/pause UI
        const updatePlayUI = () => {
            const isPaused = this.video.paused;
            const hasVideo = this.video.src && this.video.src !== '' && this.video.readyState > 0;

            // Bottom bar button
            const iconPlay = btnPlay?.querySelector('.icon-play');
            const iconPause = btnPlay?.querySelector('.icon-pause');

            if (iconPlay && iconPause) {
                iconPlay.classList.toggle('hidden', !isPaused);
                iconPause.classList.toggle('hidden', isPaused);
            }

            // Center play button - show only when paused AND video is loaded
            if (centerPlayBtn) {
                centerPlayBtn.classList.toggle('show', isPaused && hasVideo);
            }
        };

        this.video.addEventListener('play', updatePlayUI);
        this.video.addEventListener('pause', updatePlayUI);

        // Loading spinner
        this.video.addEventListener('waiting', () => {
            this.loadingSpinner?.classList.add('show');
        });

        this.video.addEventListener('canplay', () => {
            this.loadingSpinner?.classList.remove('show');
        });

        // Mute/Volume
        const updateVolumeUI = () => {
            const isMuted = this.video.muted || this.video.volume === 0;
            const iconVol = btnMute?.querySelector('.icon-vol');
            const iconMuted = btnMute?.querySelector('.icon-muted');

            if (iconVol && iconMuted) {
                iconVol.classList.toggle('hidden', isMuted);
                iconMuted.classList.toggle('hidden', !isMuted);
            }

            if (volumeSlider) {
                volumeSlider.value = this.video.muted ? 0 : Math.round(this.video.volume * 100);
            }
        };

        btnMute?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (this.video.muted) {
                this.video.muted = false;
                this.video.volume = (parseInt(volumeSlider?.value || 80) / 100) || 0.8;
            } else {
                this.video.muted = true;
            }
            updateVolumeUI();
        });

        volumeSlider?.addEventListener('input', (e) => {
            e.stopPropagation();
            const val = parseInt(e.target.value);
            this.video.volume = val / 100;
            this.video.muted = val === 0;
            updateVolumeUI();
        });

        this.video.addEventListener('volumechange', updateVolumeUI);

        // Captions
        this.captionsBtn = document.getElementById('player-captions-btn');
        this.captionsMenu = document.getElementById('player-captions-menu');
        this.captionsList = document.getElementById('player-captions-list');
        this.captionsMenuOpen = false;

        this.captionsBtn?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggleCaptionsMenu();
        });

        // Close captions menu when clicking outside
        document.addEventListener('click', (e) => {
            if (this.captionsMenuOpen &&
                !this.captionsMenu.contains(e.target) &&
                !this.captionsBtn.contains(e.target)) {
                this.closeCaptionsMenu();
            }
        });

        // Fullscreen
        btnFullscreen?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggleFullscreen();
        });

        // Picture-in-Picture
        const btnPip = document.getElementById('btn-pip');
        btnPip?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.togglePictureInPicture();
        });

        // Overflow Menu
        const btnOverflow = document.getElementById('btn-overflow');
        const overflowMenu = document.getElementById('player-overflow-menu');

        btnOverflow?.addEventListener('click', (e) => {
            e.stopPropagation();
            overflowMenu?.classList.toggle('hidden');
        });

        // Copy Stream URL
        const btnCopyUrl = document.getElementById('btn-copy-url');
        btnCopyUrl?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.copyStreamUrl();
            overflowMenu?.classList.add('hidden');
        });

        // Close overflow menu when clicking outside
        document.addEventListener('click', (e) => {
            if (overflowMenu && !overflowMenu.classList.contains('hidden') &&
                !overflowMenu.contains(e.target) && e.target !== btnOverflow) {
                overflowMenu.classList.add('hidden');
            }
        });

        this.container.addEventListener('dblclick', () => this.toggleFullscreen());

        // Overlay Auto-hide Logic
        let overlayTimeout;
        const sidebarExpandBtn = document.getElementById('sidebar-expand-btn');

        const showOverlay = () => {
            this.controlsOverlay.classList.remove('hidden');
            this.container.style.cursor = 'default';
            sidebarExpandBtn?.classList.add('visible');
            resetOverlayTimer();
        };

        const hideOverlay = () => {
            if (!this.video.paused) {
                this.controlsOverlay.classList.add('hidden');
                this.container.style.cursor = 'none';
                sidebarExpandBtn?.classList.remove('visible');
            }
        };

        const resetOverlayTimer = () => {
            clearTimeout(overlayTimeout);
            if (!this.video.paused) {
                overlayTimeout = setTimeout(hideOverlay, 3000);
            }
        };

        this.container.addEventListener('mousemove', showOverlay);
        this.container.addEventListener('click', (e) => {
            showOverlay();
            // Only toggle play if clicking directly on video or container (not controls)
            if (e.target === this.video || e.target === this.container || e.target.classList.contains('watch-overlay')) {
                togglePlay();
            }
        });
        this.container.addEventListener('touchstart', showOverlay);

        this.video.addEventListener('play', resetOverlayTimer);
        this.video.addEventListener('pause', showOverlay);

        // Update Title when channel changes
        window.addEventListener('channelChanged', (e) => {
            if (channelNameEl && e.detail) {
                channelNameEl.textContent = e.detail.name || e.detail.tvgName || t('live_tv');
            }
            showOverlay();
        });

        // Initial state
        updatePlayUI();
        updateVolumeUI();
    }

    /**
     * Toggle fullscreen mode (cross-browser including Safari)
     */
    toggleFullscreen() {
        return PlayerFullscreen.toggle(this.video, this.container, document);
    }

    /**
     * Toggle Picture-in-Picture mode (cross-browser including Safari)
     */
    togglePictureInPicture() {
        return PlayerCore.togglePictureInPicture(this.video);
    }

    /**
     * Copy current stream URL to clipboard
     */
    copyStreamUrl() {
        PlayerCore.copyStreamUrl(this.currentUrl, document.getElementById('btn-copy-url'));
    }


    /**
     * Toggle captions menu visibility
     */
    toggleCaptionsMenu() {
        if (!this.captionsMenu) return;

        this.captionsMenuOpen = !this.captionsMenuOpen;

        if (this.captionsMenuOpen) {
            this.updateCaptionsTracks();
            this.captionsMenu.classList.remove('hidden');
        } else {
            this.captionsMenu.classList.add('hidden');
        }
    }

    /**
     * Close captions menu
     */
    closeCaptionsMenu() {
        if (!this.captionsMenu) return;
        this.captionsMenuOpen = false;
        this.captionsMenu.classList.add('hidden');
    }

    /**
     * Update available caption tracks in the menu
     */
    getCaptionTracks() {
        if (!this.captionTracks) {
            this.captionTracks = new CaptionTracks(this.video, () => this.updateCaptionsTracks());
        }
        return this.captionTracks;
    }

    updateCaptionsTracks() {
        if (!this.captionsList || !this.video) return;
        this.getCaptionTracks().render(this.captionsList, () => this.closeCaptionsMenu());
    }

    init() {
        // Apply default/remembered volume
        const volume = this.settings.rememberVolume ? this.settings.lastVolume : this.settings.defaultVolume;
        this.video.volume = volume / 100;

        // Save volume changes
        this.video.addEventListener('volumechange', () => {
            if (this.settings.rememberVolume) {
                this.settings.lastVolume = Math.round(this.video.volume * 100);
                this.saveSettings();
            }
        });

        // Setup custom video controls
        this.initCustomControls();

        // Detect video resolution when metadata loads (works for all streams)
        this.video.addEventListener('loadedmetadata', () => {
            if (this.video.videoHeight > 0) {
                this.currentStreamInfo = {
                    width: this.video.videoWidth,
                    height: this.video.videoHeight
                };
                this.updateQualityBadge();
            }
        });

        // A remuxed stream that fails (undecodable audio, provider refused) reports it only here
        this.video.addEventListener('error', () => {
            if (this.video.error && !this.hls && (this.video.getAttribute('src') || '').startsWith('/api/remux')) this.onRemuxError();
        });

        // Keyboard controls
        document.addEventListener('keydown', (e) => this.handleKeyboard(e));

        // Click on video shows overlay
        this.video.addEventListener('click', () => this.showNowPlayingOverlay());
    }

    /**
     * Show the now playing overlay briefly
     */
    showNowPlayingOverlay() {
        if (!this.currentChannel) return;

        // Clear existing timer
        if (this.overlayTimer) {
            clearTimeout(this.overlayTimer);
        }

        // Show overlay
        this.nowPlaying.classList.remove('hidden');

        // Hide after duration
        this.overlayTimer = setTimeout(() => {
            this.nowPlaying.classList.add('hidden');
        }, this.settings.overlayDuration * 1000);
    }

    /**
     * Shows the channel's name right away, before its stream has loaded (channel up/down,
     * clicks), so switching never looks like nothing happened. The guide info follows
     * once playback starts.
     */
    announceChannel(channel) {
        if (!channel) return;
        this.updateNowPlaying(channel);
        clearTimeout(this.overlayTimer);
        this.nowPlaying.classList.remove('hidden');
        this.overlayTimer = setTimeout(() => this.nowPlaying.classList.add('hidden'), this.settings.overlayDuration * 1000);
        window.dispatchEvent(new CustomEvent('channelChanged', { detail: channel })); // top bar title
    }

    /**
     * Hide the now playing overlay
     */
    hideNowPlayingOverlay() {
        if (this.overlayTimer) {
            clearTimeout(this.overlayTimer);
        }
        this.nowPlaying.classList.add('hidden');
    }

    /**
     * Start a HLS transcode session
     */
    async startTranscodeSession(url, options = {}) {
        const generation = this.playbackGeneration;
        this.playbackSessions ||= new PlaybackSessions(true);
        const sessionOptions = options;
        try {
            const session = await this.playbackSessions.create(url, sessionOptions);
            if (generation !== this.playbackGeneration) return null;
            this.currentSessionId = session.sessionId;

            return session.playlistUrl;
        } catch (error) {
            if (error.name !== 'AbortError' && generation === this.playbackGeneration) {
                this.stopTranscodeSession();
                console.error('Unable to start playback:', error.message);
                this.showError(t('unable_to_start_transcoding_please_try_again'));
            }
            return null;
        }
    }

    stopTranscodeSession() {
        this.playbackSessions?.stop();
        this.currentSessionId = null;

    }

    /**
     * Play a channel
     */
    async play(channel, streamUrl) {
        try {
            // Stop any WatchPage playback (movies/series) before starting Live TV
            window.app?.pages?.watch?.stop?.();

            // Stop current playback
            this.stop();
            this.announceChannel(channel); // stop() hid the overlay: name the new channel now
            const playbackGeneration = this.playbackGeneration;
            if (channel?.zapBeforeStreaming) {
                const controller = this.zapController = new AbortController();
                await this.zapBeforeStreaming(channel, streamUrl, controller.signal);
                if (this.playbackGeneration !== playbackGeneration) return;
                this.zapController = null;
            }
            if (this.playbackGeneration !== playbackGeneration) return;
            if (this.currentChannel && this.currentChannel.id !== channel.id) {
                this.previousChannelId = this.currentChannel.id; // Backspace jumps back
            }
            this.currentChannel = channel;
            let probeInfo = null;
            this.updateTranscodeStatus('hidden');

            // Hide "select a channel" overlay
            this.overlay.classList.add('hidden');

            // Show custom controls overlay
            this.controlsOverlay?.classList.remove('hidden');
            this.loadingSpinner?.classList.add('show');

            // Determine if HLS or direct stream
            this.currentUrl = streamUrl;

            // CHECK: Auto Transcode (Smart) - probe first, then decide
            if (this.settings.autoTranscode) {
                console.log('[Player] Auto Transcode enabled. Probing stream...');
                try {
                    const info = await (this.playbackProbe ||= new PlaybackProbe(fetch)).read(streamUrl, { program: channel?.program });
                    if (this.playbackGeneration !== playbackGeneration) return;
                    probeInfo = info;
                    console.log(`[Player] Probe result: video=${info.video}, audio=${info.audio}, ${info.width}x${info.height}, compatible=${info.compatible}`);

                    // Store probe result for quality badge display
                    this.currentStreamInfo = info;
                    this.updateQualityBadge();

                    this.getCaptionTracks().setProbe(info, streamUrl);

                    if (info.needsTranscode || this.settings.upscaleEnabled) {
                        // Incompatible audio (AC3/EAC3/DTS) or Upscaling enabled - use transcode session
                        console.log(`[Player] Auto: Using HLS transcode session (${this.settings.upscaleEnabled ? t('upscaling') : 'Incompatible audio/video'})`);

                        // Heuristic: If video is h264, it's likely compatible, so only copy video (audio transcode only)
                        // BUT: If upscaling is enabled, we MUST encode.
                        const videoMode = (info.video && info.video.includes('h264') && !this.settings.upscaleEnabled) ? 'copy' : 'encode';
                        const statusText = videoMode === 'copy' ? t('status_transcoding_audio') : (this.settings.upscaleEnabled ? t('upscaling') : t('status_transcoding_video'));
                        const statusMode = this.settings.upscaleEnabled ? 'upscaling' : 'transcoding';

                        this.updateTranscodeStatus(statusMode, statusText);
                        if (this.playbackGeneration !== playbackGeneration) return;
                        const playlistUrl = await this.startTranscodeSession(streamUrl, {
                            program: channel?.program || null,
                            videoMode,
                            videoCodec: info.video,
                            audioCodec: info.audio,
                            audioChannels: info.audioChannels,
                            videoHeight: info.height
                        });
                        if (!playlistUrl || this.playbackGeneration !== playbackGeneration) return;
                        this.currentUrl = playlistUrl; // Update currentUrl for HLS reload

                        this.playHls(playlistUrl);

                        this.updateNowPlaying(channel);
                        this.showNowPlayingOverlay();
                        this.fetchEpgData(channel);
                        window.dispatchEvent(new CustomEvent('channelChanged', { detail: channel }));
                        return;
                    } else if (info.needsRemux) {
                        // Raw .ts container - use remux
                        console.log('[Player] Auto: Using remux (.ts container)');
                        this.updateTranscodeStatus('remuxing', t('status_remux_auto'));
                        if (!await this.playRemux(streamUrl, info, channel, playbackGeneration)) return;
                        this.updateNowPlaying(channel);
                        this.showNowPlayingOverlay();
                        this.fetchEpgData(channel);
                        window.dispatchEvent(new CustomEvent('channelChanged', { detail: channel }));
                        return;
                    }
                    // Compatible - fall through to normal HLS.js path
                    console.log('[Player] Auto: Using HLS.js (compatible)');
                } catch (err) {
                    if (err.name === 'AbortError') return;
                    console.warn('[Player] Probe failed, using normal playback:', err.message);
                    // Continue with normal playback on probe failure
                }
            }

            if (this.playbackGeneration !== playbackGeneration) return;
            // CHECK: Force Video Transcode (Full) or Upscaling
            if (this.settings.forceVideoTranscode || this.settings.upscaleEnabled) {
                const statusText = this.settings.upscaleEnabled ? t('upscaling') : t('status_transcoding_video');
                const statusMode = this.settings.upscaleEnabled ? 'upscaling' : 'transcoding';
                console.log(`[Player] ${statusText} enabled. Starting session (encode)...`);
                this.updateTranscodeStatus(statusMode, statusText);
                if (this.playbackGeneration !== playbackGeneration) return;
                const playlistUrl = await this.startTranscodeSession(streamUrl, { program: channel?.program || null, videoMode: 'encode' });
                if (!playlistUrl || this.playbackGeneration !== playbackGeneration) return;
                this.currentUrl = playlistUrl;

                this.playHls(playlistUrl);
                this.updateNowPlaying(channel);
                this.showNowPlayingOverlay();
                this.fetchEpgData(channel);
                window.dispatchEvent(new CustomEvent('channelChanged', { detail: channel }));
                return;
            }

            // CHECK: Force Audio Transcode (Copy Video) - legacy forceTranscode setting
            if (this.settings.forceTranscode) {
                console.log('[Player] Force Audio Transcode enabled. Starting session (copy)...');
                this.updateTranscodeStatus('transcoding', t('status_transcoding_audio'));

                // Probe to get video codec for HEVC tag handling
                let videoCodec = 'unknown';
                try {
                    const info = await (this.playbackProbe ||= new PlaybackProbe(fetch)).read(streamUrl, { program: channel?.program });
                    if (this.playbackGeneration !== playbackGeneration) return;
                videoCodec = info.video;
                } catch (e) { if (e.name === 'AbortError') return; console.warn('Probe failed for force audio, assuming h264'); }

                if (this.playbackGeneration !== playbackGeneration) return;
                const playlistUrl = await this.startTranscodeSession(streamUrl, { program: channel?.program || null, videoMode: 'copy', videoCodec });
                if (!playlistUrl || this.playbackGeneration !== playbackGeneration) return;
                this.currentUrl = playlistUrl;

                console.log('[Player] Playing transcoded HLS stream:', playlistUrl);
                this.playHls(playlistUrl);

                // Update UI and dispatch events
                this.updateNowPlaying(channel);
                this.showNowPlayingOverlay();
                this.fetchEpgData(channel);
                window.dispatchEvent(new CustomEvent('channelChanged', { detail: channel }));
                return; // Exit early
            }

            // Proactively use proxy for:
            // 1. User enabled "Force Proxy" in settings
            // 2. Known CORS-restricted domains (like Pluto TV)
            // Note: Xtream sources are NOT auto-proxied because many providers IP-lock streams
            const proxyRequiredDomains = ['pluto.tv'];
            const needsProxy = this.settings.forceProxy || proxyRequiredDomains.some(domain => streamUrl.includes(domain));

            this.isUsingProxy = needsProxy;
            const finalUrl = needsProxy ? this.getProxiedUrl(streamUrl) : streamUrl;

            // Detect if this is likely an HLS stream (has .m3u8 in URL)
            const looksLikeHls = finalUrl.includes('.m3u8') || finalUrl.includes('m3u8');

            // Check if this looks like a raw stream (no HLS manifest, no common video extensions)
            // This includes .ts files AND extension-less URLs that might be TS streams
            const isRawTs = finalUrl.includes('.ts') && !finalUrl.includes('.m3u8');
            const isExtensionless = !finalUrl.includes('.m3u8') &&
                !finalUrl.includes('.mp4') &&
                !finalUrl.includes('.mkv') &&
                !finalUrl.includes('.avi') &&
                !finalUrl.includes('.ts');

            // Force Remux: Route through FFmpeg for container conversion
            // Applies to: 1) .ts streams when detected, or 2) ALL non-HLS streams when enabled
            if ((this.settings.forceRemux || channel?.program != null) && (isRawTs || isExtensionless)) {
                console.log('[Player] Force Remux enabled. Routing through FFmpeg remux...');
                console.log('[Player] Stream type:', isRawTs ? 'Raw TS' : 'Extension-less (assumed TS)');
                this.updateTranscodeStatus('remuxing', this.settings.forceRemux ? t('status_remux_force') : t('status_remux_program'));
                if (!probeInfo) {
                    try {
                        probeInfo = await (this.playbackProbe ||= new PlaybackProbe(fetch)).read(streamUrl, { program: channel?.program });
                    } catch (error) {
                        if (error.name === 'AbortError') return;
                        console.warn('[Player] Remux probe failed:', error.message);
                    }
                }
                if (this.playbackGeneration !== playbackGeneration) return;
                if (!await this.playRemux(streamUrl, probeInfo, channel, playbackGeneration)) return;

                // Update UI and dispatch events
                this.updateNowPlaying(channel);
                this.showNowPlayingOverlay();
                this.fetchEpgData(channel);
                window.dispatchEvent(new CustomEvent('channelChanged', { detail: channel }));
                return;
            }

            // If raw TS detected without Force Remux enabled, show error
            if (isRawTs && !this.settings.forceRemux) {
                console.warn('[Player] Raw MPEG-TS stream detected. Browsers cannot play .ts files directly.');
                this.showError(
                    t('raw_ts_unsupported') + '<br><br>' +
                    '<strong>' + t('to_fix_this') + '</strong><br>' +
                    '1. ' + t('enable') + ' <strong>' + t('force_remux_2') + '</strong> ' + t('in_settings_streaming') + '<br>' +
                    '2. ' + t('or_configure_source_hls')
                );
                return;
            }

            // Priority 1: Use HLS.js for HLS streams on browsers that support it
            if (looksLikeHls && Hls.isSupported()) {
                this.updateTranscodeStatus('direct', t('status_direct_hls'));

                this.playHls(finalUrl);
            } else if (this.video.canPlayType('application/vnd.apple.mpegurl') === 'probably' ||
                this.video.canPlayType('application/vnd.apple.mpegurl') === 'maybe') {
                // Priority 2: Native HLS support (Safari on iOS/macOS where HLS.js may not work)
                this.updateTranscodeStatus('direct', t('status_direct_native'));
                this.getCaptionTracks().useNative({ allowProbe: !looksLikeHls });
                this.video.src = finalUrl;
                this.video.play().catch(e => {
                    if (e.name === 'AbortError') return; // Ignore interruption by new load
                    console.log('Autoplay prevented, trying proxy if CORS error:', e);
                    if (!this.isUsingProxy) {
                        this.isUsingProxy = true;
                        this.video.src = this.getProxiedUrl(streamUrl);
                        this.video.play().catch(err => {
                            if (err.name !== 'AbortError') console.error('Proxy play failed:', err);
                        });
                    }
                });
            } else {
                // Priority 3: Try direct playback for non-HLS streams
                this.updateTranscodeStatus('direct', t('status_direct_play'));
                this.getCaptionTracks().useNative();
                this.video.src = finalUrl;
                this.video.play().catch(e => {
                    if (e.name !== 'AbortError') console.log('Autoplay prevented:', e);
                });
            }

            // Update now playing info
            this.updateNowPlaying(channel);

            // Show the now playing overlay
            this.showNowPlayingOverlay();

            // Fetch EPG data for this channel
            this.fetchEpgData(channel);

            // Dispatch event
            window.dispatchEvent(new CustomEvent('channelChanged', { detail: channel }));

        } catch (err) {
            if (err.name === 'AbortError') return;
            console.error('Error playing channel:', err);
            this.showError(t('failed_to_play_channel'));
        }
    }

    /**
     * Helper to play HLS stream (reduces duplication)
     */
    playHls(url) {
        if (this.hls) {
            this.hls.destroy();
        }

        this.hls = null;
        this.audioRecovery?.dispose();
        this.audioRecovery = null;
        if (typeof Hls.isSupported === 'function' && !Hls.isSupported() &&
            this.video.canPlayType('application/vnd.apple.mpegurl')) {
            this.getCaptionTracks().useNative({ allowProbe: false });
            this.video.src = url;
            this.video.play().catch(error => {
                if (error.name !== 'AbortError') console.log('[Player] Native HLS autoplay prevented:', error);
            });
            return;
        }

        this.hls = new Hls(this.getHlsConfig());
        const hls = this.hls, generation = this.playbackGeneration;
        this.audioRecovery?.dispose();
        this.audioRecovery = new HlsAudioRecovery(hls, this.video, Hls.Events,
            () => this.hls === hls && this.playbackGeneration === generation,
            { beforeRecovery: () => this.getCaptionTracks().prepareMediaRecovery() });
        this.getCaptionTracks().bindHls(hls, Hls.Events);
        this.hls.loadSource(url);
        this.hls.attachMedia(this.video);

        this.hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (this.hls !== hls || this.playbackGeneration !== generation) return;
            this.video.play().catch(e => {
                if (e.name !== 'AbortError') console.log('Autoplay prevented:', e);
            });
        });

        hls.on(Hls.Events.ERROR, (event, data) => {
            if (this.hls !== hls || this.playbackGeneration !== generation) return;
            const mediaError = data.type === Hls.ErrorTypes.MEDIA_ERROR;
            const needsRecovery = mediaError && (data.fatal || ['bufferAppendError', 'bufferAppendingError', 'fragParsingError'].includes(data.details));
            if (needsRecovery && this.audioRecovery.requestRecovery('media error')) return;
            if (!data.fatal) return;
            const networkError = data.type === Hls.ErrorTypes.NETWORK_ERROR;
            if (networkError && !this.isUsingProxy && !url.startsWith('/api/')) {
                this.isUsingProxy = true;
                hls.loadSource(this.getProxiedUrl(url));
                hls.startLoad();
                return;
            }
            console.error('Fatal HLS error:', data.details);
            this.audioRecovery.dispose();
            hls.destroy();
            this.hls = null;
            this.stopTranscodeSession();
            this.showError(t('playback_failed_try_selecting_the_channel_again'));
        });
    }

    async updateTranscodeStatus(mode, text) {
        const el = document.getElementById('player-transcode-status');
        if (!el) return;

        el.className = 'transcode-status'; // Reset classes

        if (mode === 'hidden') {
            el.classList.add('hidden');
            return;
        }

        el.textContent = text || mode;
        el.classList.add(mode);

        // Ensure it's visible
        el.classList.remove('hidden');
    }

    /**
     * Get quality label from video height
     */
    getQualityLabel(height) {
        return PlayerCore.qualityLabel(height);
    }

    /**
     * Update quality badge display
     */
    updateQualityBadge() {
        const badge = document.getElementById('player-quality-badge');
        if (!badge) return;

        if (this.currentStreamInfo?.height > 0) {
            badge.textContent = this.getQualityLabel(this.currentStreamInfo.height);
            badge.classList.remove('hidden');
        } else {
            badge.classList.add('hidden');
        }
    }

    /**
     * Fetch EPG data for current channel
     */
    async fetchEpgData(channel) {
        if (!channel || (!channel.tvgId && !channel.epg_id)) {
            this.updateNowPlaying(channel, null);
            return;
        }
        try {
            // First, try to use the centralized EpgGuide data (already loaded)
            if (window.app && window.app.epgGuide && window.app.epgGuide.programmes) {
                const epgGuide = window.app.epgGuide;

                // Get current program from EpgGuide
                const currentProgram = epgGuide.getCurrentProgram(channel.tvgId, channel.name);

                if (currentProgram) {
                    // Find upcoming programs from the guide's data
                    const epgChannel = epgGuide.findEpgChannel(channel.tvgId, channel.name);

                    let upcoming = [];
                    if (epgChannel) {
                        const now = Date.now();
                        upcoming = epgGuide.programmesFor(epgChannel)
                            .filter(p => new Date(p.start).getTime() > now)
                            .slice(0, 5)
                            .map(p => ({
                                title: p.title,
                                start: new Date(p.start),
                                stop: new Date(p.stop),
                                description: p.description || ''
                            }));
                    }

                    this.updateNowPlaying(channel, {
                        current: {
                            title: currentProgram.title,
                            start: new Date(currentProgram.start),
                            stop: new Date(currentProgram.stop),
                            description: currentProgram.description || ''
                        },
                        upcoming
                    });
                    return; // Success, exit early
                }
            }

            // Fallback: Try to get EPG from Xtream API if available
            if (channel.sourceType === 'xtream' && channel.streamId) {
                const epgData = await API.proxy.xtream.shortEpg(channel.sourceId, channel.streamId);
                if (this.currentChannel !== channel) return; // switched meanwhile
                if (epgData && epgData.epg_listings && epgData.epg_listings.length > 0) {
                    const listings = epgData.epg_listings;
                    const now = Math.floor(Date.now() / 1000);

                    // Find current program
                    const current = listings.find(p => {
                        const start = parseInt(p.start_timestamp);
                        const end = parseInt(p.stop_timestamp);
                        return start <= now && end > now;
                    });

                    // Get upcoming programs
                    const upcoming = listings
                        .filter(p => parseInt(p.start_timestamp) > now)
                        .slice(0, 5)
                        .map(p => ({
                            title: this.decodeBase64(p.title),
                            start: new Date(parseInt(p.start_timestamp) * 1000),
                            stop: new Date(parseInt(p.stop_timestamp) * 1000),
                            description: this.decodeBase64(p.description)
                        }));

                    if (current) {
                        this.updateNowPlaying(channel, {
                            current: {
                                title: this.decodeBase64(current.title),
                                start: new Date(parseInt(current.start_timestamp) * 1000),
                                stop: new Date(parseInt(current.stop_timestamp) * 1000),
                                description: this.decodeBase64(current.description)
                            },
                            upcoming
                        });
                    }
                }
            }
        } catch (err) {
            console.log('EPG data not available:', err.message);
        }
    }

    /**
     * Get proxied URL for a stream
     */
    getProxiedUrl(url) {
        return `/api/proxy/stream?url=${encodeURIComponent(url)}`;
    }

    /**
     * Get transcoded URL for a stream (audio transcoding for browser compatibility)
     */
    getTranscodeUrl(url) {
        return `/api/transcode?url=${encodeURIComponent(url)}`;
    }

    /**
     * Get remuxed URL for a stream (container conversion only, no re-encoding)
     * Used for raw .ts streams that browsers can't play directly
     */
    getRemuxUrl(url, audioCodecs = [], program = null) {
        const selection = program == null ? '' : '&program=' + encodeURIComponent(program);
        return `/api/remux?url=${encodeURIComponent(url)}&audioCodecs=${encodeURIComponent(audioCodecs.join(','))}${selection}`;
    }

    /** HLS session that keeps the video as it is and converts only the audio. */
    async playCopySession(streamUrl, info, channel, generation) {
        const playlistUrl = await this.startTranscodeSession(streamUrl, {
            program: channel?.program || null,
            videoMode: 'copy',
            videoCodec: info?.video,
            audioCodec: info?.audio,
            audioChannels: info?.audioChannels,
            videoHeight: info?.height
        });
        if (!playlistUrl || this.playbackGeneration !== generation) return false;
        this.currentUrl = playlistUrl;
        this.playHls(playlistUrl);
        return true;
    }

    /** Some browsers can't decode a channel's original audio (e.g. HE-AAC): play it once more with converted audio. */
    async onRemuxError() {
        const failed = this.remux;
        this.remux = null;
        if (!failed || failed.generation !== this.playbackGeneration) {
            return this.showError(t('playback_failed_try_selecting_the_channel_again'));
        }
        console.warn('[Player] Remuxed stream failed, converting the audio:', this.video.error?.message);
        // Release the provider's connection first: many allow only one
        this.video.removeAttribute('src');
        this.video.load();
        this.updateTranscodeStatus('transcoding', t('status_transcoding_audio'));
        await this.playCopySession(failed.streamUrl, failed.info, failed.channel, failed.generation);
    }

    /**
     * Play a raw TS stream without re-encoding.
     * iOS cannot play the open-ended fMP4 pipe from /api/remux, so it gets a
     * copy-mode HLS session instead. Returns false if playback did not start.
     */
    async playRemux(streamUrl, info, channel, generation) {
        this.getCaptionTracks().setProbe(info, streamUrl);
        if (isIOS()) return this.playCopySession(streamUrl, info, channel, generation);
        this.remux = { streamUrl, info, channel, generation };
        const remuxUrl = this.getRemuxUrl(streamUrl, info?.audioCodecs || (info?.audio ? [info.audio] : []), channel?.program);
        this.currentUrl = remuxUrl;
        this.getCaptionTracks().useNative();
        this.video.src = remuxUrl;
        this.video.play().catch(e => {
            if (e.name !== 'AbortError') console.log('[Player] Autoplay prevented:', e);
        });
        return true;
    }

    /**
     * Decode base64 EPG data
     */
    decodeBase64(str) {
        if (!str) return '';
        try {
            return decodeURIComponent(escape(atob(str)));
        } catch {
            return str;
        }
    }

    /**
     * Stop playback
     */
    stop() {
        this.playbackProbe?.cancel();
        this.zapController?.abort();
        this.zapController = null;
        this.playbackGeneration = (this.playbackGeneration || 0) + 1;
        this.audioRecovery?.dispose();
        this.audioRecovery = null;
        // Stop any running transcode session first
        this.stopTranscodeSession();

        if (this.hls) {
            this.hls.destroy();
            this.hls = null;
        }
        this.getCaptionTracks().reset();
        this.closeCaptionsMenu();
        this.video.pause();
        this.video.src = '';
        this.video.load();

        // Reset UI to idle state
        const message = this.overlay.querySelector?.('.overlay-content'); // may still show an old error
        if (message) message.innerHTML = `<p>${t('select_a_channel_to_start_watching')}</p>`;
        this.overlay.classList.remove('hidden'); // Show "Select a channel"
        this.controlsOverlay?.classList.add('hidden'); // Hide controls
        this.loadingSpinner?.classList.remove('show');
        this.nowPlaying.classList.add('hidden');

        // Hide quality badge
        this.currentStreamInfo = null;
        const badge = document.getElementById('player-quality-badge');
        if (badge) badge.classList.add('hidden');
    }

    /**
     * Update now playing display
     */
    updateNowPlaying(channel, epgData = null) {
        const channelName = this.nowPlaying.querySelector('.channel-name');
        const programTitle = this.nowPlaying.querySelector('.program-title');
        const programTime = this.nowPlaying.querySelector('.program-time');
        const upNextList = document.getElementById('up-next-list');

        channelName.textContent = channel.name || channel.tvgName || t('unknown_channel');

        if (epgData && epgData.current) {
            programTitle.textContent = epgData.current.title;
            const start = new Date(epgData.current.start).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
            const end = new Date(epgData.current.stop).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
            programTime.textContent = `${start} - ${end}`;
        } else {
            programTitle.textContent = '';
            programTime.textContent = '';
        }

        // Update up next
        upNextList.innerHTML = '';
        if (epgData && epgData.upcoming) {
            epgData.upcoming.slice(0, 3).forEach(prog => {
                const li = document.createElement('li');
                const time = new Date(prog.start).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' });
                li.textContent = `${time} - ${prog.title}`;
                upNextList.appendChild(li);
            });
        }
    }

    /**
     * Show error overlay
     */
    showError(message) {
        this.loadingSpinner?.classList.remove('show');
        this.overlay.classList.remove('hidden');
        this.overlay.querySelector('.overlay-content').innerHTML = `<p style="color: var(--color-error);">${message}</p>`;
    }

    /**
     * Handle keyboard shortcuts
     */
    handleKeyboard(e) {
        // On other pages these keys belong to that page (PageDown must not start a channel there)
        if (window.app?.currentPage && window.app.currentPage !== 'live') return;
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        // Number entry: type a channel number (position in the visible list)
        if (/^[0-9]$/.test(e.key) && window.app?.currentPage === 'live') {
            e.preventDefault();
            this.enterChannelDigit(e.key);
            return;
        }
        if (e.key === 'Backspace' && window.app?.currentPage === 'live' && this.previousChannelId) {
            e.preventDefault();
            this.recallPreviousChannel();
            return;
        }

        switch (e.key) {
            case ' ':
            case 'k':
                e.preventDefault();
                if (this.video.paused) this.video.play()?.catch?.(() => {});
                else this.video.pause();
                break;
            case 'f':
                e.preventDefault();
                this.toggleFullscreen();
                break;
            case 'm':
                e.preventDefault();
                this.video.muted = !this.video.muted;
                break;
            case 'ArrowUp':
                if (!this.settings.arrowKeysChangeChannel) {
                    e.preventDefault();
                    this.video.volume = Math.min(1, this.video.volume + 0.1);
                }
                // If arrowKeysChangeChannel is true, let HomePage handle it
                break;
            case 'ArrowDown':
                if (!this.settings.arrowKeysChangeChannel) {
                    e.preventDefault();
                    this.video.volume = Math.max(0, this.video.volume - 0.1);
                }
                // If arrowKeysChangeChannel is true, let HomePage handle it
                break;
            case 'ArrowLeft':
                e.preventDefault();
                // Volume down when arrow keys are for channels
                if (this.settings.arrowKeysChangeChannel) {
                    this.video.volume = Math.max(0, this.video.volume - 0.1);
                }
                break;
            case 'ArrowRight':
                e.preventDefault();
                // Volume up when arrow keys are for channels
                if (this.settings.arrowKeysChangeChannel) {
                    this.video.volume = Math.min(1, this.video.volume + 0.1);
                }
                break;
            case 'PageUp':
            case 'ChannelUp':
                e.preventDefault();
                this.channelUp();
                break;
            case 'PageDown':
            case 'ChannelDown':
                e.preventDefault();
                this.channelDown();
                break;
            case 'i':
                // Show/hide info overlay
                e.preventDefault();
                if (this.nowPlaying.classList.contains('hidden')) {
                    this.showNowPlayingOverlay();
                } else {
                    this.hideNowPlayingOverlay();
                }
                break;
        }
    }

    /**
     * Accumulate digits, then tune after a short pause (like a TV remote)
     */
    enterChannelDigit(digit) {
        this.channelNumberBuffer = ((this.channelNumberBuffer || '') + digit).slice(0, 5);
        let el = document.getElementById('channel-number-entry');
        if (!el) {
            el = document.createElement('div');
            el.id = 'channel-number-entry';
            el.className = 'channel-number-entry';
            this.video.parentElement?.appendChild(el);
        }
        el.textContent = this.channelNumberBuffer;
        el.classList.remove('hidden');
        clearTimeout(this.channelNumberTimer);
        this.channelNumberTimer = setTimeout(() => {
            const n = parseInt(this.channelNumberBuffer, 10);
            this.channelNumberBuffer = '';
            el.classList.add('hidden');
            const channels = window.app?.channelList?.getVisibleChannels() || [];
            const target = LivePlayer.channelForNumber(channels, n);
            if (target) window.app.channelList.selectChannel({ channelId: target.id });
        }, 1200);
    }

    /** 1-based position in the visible list; null if out of range */
    static channelForNumber(channels, n) {
        if (!Number.isInteger(n) || n < 1 || n > channels.length) return null;
        return channels[n - 1];
    }

    recallPreviousChannel() {
        const id = this.previousChannelId;
        if (id && window.app?.channelList) window.app.channelList.selectChannel({ channelId: id });
    }

    /**
     * Go to previous channel
     */
    channelUp() {
        if (!window.app?.channelList) return;
        const channels = window.app.channelList.getVisibleChannels();
        if (channels.length === 0) return;

        const currentIdx = this.currentChannel
            ? channels.findIndex(c => c.id === this.currentChannel.id)
            : -1;

        const prevIdx = currentIdx <= 0 ? channels.length - 1 : currentIdx - 1;
        window.app.channelList.selectChannel({ channelId: channels[prevIdx].id });
    }

    /**
     * Go to next channel
     */
    channelDown() {
        if (!window.app?.channelList) return;
        const channels = window.app.channelList.getVisibleChannels();
        if (channels.length === 0) return;

        const currentIdx = this.currentChannel
            ? channels.findIndex(c => c.id === this.currentChannel.id)
            : -1;

        const nextIdx = currentIdx >= channels.length - 1 ? 0 : currentIdx + 1;
        window.app.channelList.selectChannel({ channelId: channels[nextIdx].id });
    }

    async zapBeforeStreaming(channel, streamUrl, signal) {
        if (!channel?.zapBeforeStreaming) return;
        if (!channel?.streamId || !streamUrl) return;

        const requestedDelay = Number(channel.zapDelay ?? 1500);
        const delay = Number.isFinite(requestedDelay) ? Math.max(0, Math.min(10000, requestedDelay)) : 1500;
        signal?.throwIfAborted();

        try {
            console.log('[ZAP] before streaming:', {
                channel: channel.name,
                serviceRef: channel.streamId,
                delay
            });

            // The server resolves the receiver from the configured source
            const res = await fetch('/api/openwebif/zap', {
                signal,
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sourceId: channel.sourceId,
                    streamId: channel.streamId
                })
            });

            if (!res.ok) {
                console.warn('[ZAP] backend returned:', res.status);
            }

            await new Promise((resolve, reject) => {
                const abort = () => { clearTimeout(timer); reject(Object.assign(new Error('Playback was superseded'), { name: 'AbortError' })); };
                const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, delay);
                signal?.addEventListener('abort', abort, { once: true });
                if (signal?.aborted) abort();
            });
        } catch (err) {
            if (signal?.aborted || err.name === 'AbortError') throw err;
            console.warn('[ZAP] failed, continuing stream:', err);
        }
    }

}
