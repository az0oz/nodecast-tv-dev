/**
 * MiniPlayer - keeps a playing live channel visible in a corner while browsing
 * other pages. Pure CSS repositioning of the existing player (no second stream).
 */
const MiniPlayer = {
    init(app) {
        const container = document.getElementById('video-container');
        if (!container || document.getElementById('mini-player-bar')) return;
        const bar = document.createElement('div');
        bar.id = 'mini-player-bar';
        bar.className = 'mini-player-bar';
        bar.innerHTML = `
            <span class="mini-player-title" id="mini-player-title"></span>
            <button class="mini-player-btn" id="mini-player-expand" title="Back to Live TV">⤢</button>
            <button class="mini-player-btn" id="mini-player-close" title="Stop">✕</button>`;
        container.appendChild(bar);
        bar.querySelector('#mini-player-expand').addEventListener('click', (e) => {
            e.stopPropagation();
            app.navigateTo('live');
        });
        bar.querySelector('#mini-player-close').addEventListener('click', (e) => {
            e.stopPropagation();
            app.player.stop();
            MiniPlayer.update(app);
        });
    },

    /** Whether the mini player should show for this page and player state */
    shouldShow(pageName, player) {
        return pageName !== 'live' && pageName !== 'watch'
            && !!player?.currentChannel && !!player.video && !player.video.paused;
    },

    update(app) {
        const show = MiniPlayer.shouldShow(app.currentPage, app.player);
        document.body.classList.toggle('mini-live', show);
        const title = document.getElementById('mini-player-title');
        if (title) title.textContent = show ? (app.player.currentChannel.name || '') : '';
    }
};

if (typeof module !== 'undefined') module.exports = MiniPlayer;
if (typeof window !== 'undefined') window.MiniPlayer = MiniPlayer;
