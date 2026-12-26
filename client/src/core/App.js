/**
 * App - owns the shared player, channel list and page controllers, and switches pages.
 */

import { Appearance } from '../components/Appearance.js';
import { CastControl } from '../components/CastControl.js';
import { ChannelList } from '../components/ChannelList.js';
import { EpgGuide } from '../components/EpgGuide.js';
import { GlobalSearch } from '../components/GlobalSearch.js';
import { MetadataEnhancer } from '../components/MetadataEnhancer.js';
import { MiniPlayer } from '../components/MiniPlayer.js';
import { Parental } from '../components/Parental.js';
import { DesktopAccess } from '../components/DesktopAccess.js';
import { Reminders } from '../components/Reminders.js';
import { SourceManager } from '../components/SourceManager.js';
import { GuidePage } from '../pages/GuidePage.js';
import { HomePage } from '../pages/HomePage.js';
import { LivePage } from '../pages/LivePage.js';
import { MoviesPage } from '../pages/MoviesPage.js';
import { MultiviewPage } from '../pages/MultiviewPage.js';
import { SeriesPage } from '../pages/SeriesPage.js';
import { SettingsPage } from '../pages/SettingsPage.js';
import { WatchPage } from '../pages/WatchPage.js';
import { LivePlayer } from '../player/LivePlayer.js';
import { PlayerCore } from '../player/PlayerCore.js';
import { t } from './i18n.js';

export class App {
    constructor() {
        this.currentPage = 'home';
        this.pages = {};
        this.currentUser = null;

        // Initialize components
        this.player = new LivePlayer();
        this.channelList = new ChannelList();
        this.sourceManager = new SourceManager();
        this.epgGuide = new EpgGuide();

        // Initialize page controllers
        this.pages.home = new HomePage(this);
        this.pages.live = new LivePage(this);
        this.pages.guide = new GuidePage(this);
        this.pages.movies = new MoviesPage(this);
        this.pages.series = new SeriesPage(this);
        this.pages.settings = new SettingsPage(this);
        this.pages.watch = new WatchPage(this);
        this.pages.multiview = new MultiviewPage(this);
        this.globalSearch = new GlobalSearch(this);
        this.attachPlayerCore();
        MetadataEnhancer.install(this);
        CastControl.install(this);

        this.init();
    }

    async init() {
        // Check authentication first
        if (!await this.checkAuth()) return;
        const appearanceReady = Appearance.init();
        Parental.install(this, appearanceReady);
        DesktopAccess.renderSettings(this.currentUser);
        Reminders.start();
        MiniPlayer.init(this);
        if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

        // Mobile menu toggle
        const mobileMenuToggle = document.getElementById('mobile-menu-toggle');
        const navbarMenu = document.getElementById('navbar-menu');

        if (mobileMenuToggle && navbarMenu) {
            mobileMenuToggle.addEventListener('click', () => {
                mobileMenuToggle.classList.toggle('active');
                navbarMenu.classList.toggle('active');
            });

            // Close menu when a nav link is clicked
            document.querySelectorAll('.nav-link').forEach(link => {
                link.addEventListener('click', () => {
                    mobileMenuToggle.classList.remove('active');
                    navbarMenu.classList.remove('active');
                });
            });

            // Close menu when clicking outside
            document.addEventListener('click', (e) => {
                if (!e.target.closest('.navbar')) {
                    mobileMenuToggle.classList.remove('active');
                    navbarMenu.classList.remove('active');
                }
            });
        }

        // Channel drawer toggle (mobile)
        const channelToggleBtn = document.getElementById('channel-toggle-btn');
        const channelSidebar = document.getElementById('channel-sidebar');
        const channelOverlay = document.getElementById('channel-sidebar-overlay');

        if (channelToggleBtn && channelSidebar && channelOverlay) {
            const toggleChannelDrawer = () => {
                channelSidebar.classList.toggle('active');
                channelOverlay.classList.toggle('active');
            };

            channelToggleBtn.addEventListener('click', toggleChannelDrawer);
            channelOverlay.addEventListener('click', toggleChannelDrawer);

            // Close drawer when a channel is selected
            channelSidebar.addEventListener('click', (e) => {
                if (e.target.closest('.channel-item')) {
                    // Small delay to let the channel selection happen
                    setTimeout(() => {
                        channelSidebar.classList.remove('active');
                        channelOverlay.classList.remove('active');
                    }, 300);
                }
            });
        }

        // Desktop sidebar collapse toggle
        const sidebarCollapseBtn = document.getElementById('sidebar-collapse-btn');
        const sidebarExpandBtn = document.getElementById('sidebar-expand-btn');
        const homeLayout = document.querySelector('.home-layout');

        const toggleSidebarCollapse = () => {
            channelSidebar?.classList.toggle('collapsed');
            homeLayout?.classList.toggle('sidebar-collapsed');

            // Persist preference
            const isCollapsed = channelSidebar?.classList.contains('collapsed');
            localStorage.setItem('sidebarCollapsed', isCollapsed ? 'true' : 'false');
        };

        sidebarCollapseBtn?.addEventListener('click', toggleSidebarCollapse);
        sidebarExpandBtn?.addEventListener('click', toggleSidebarCollapse);

        // Restore sidebar state from localStorage
        if (localStorage.getItem('sidebarCollapsed') === 'true') {
            channelSidebar?.classList.add('collapsed');
            homeLayout?.classList.add('sidebar-collapsed');
        }

        // Navigation handling
        document.querySelectorAll('.nav-link[data-page]').forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                this.navigateTo(link.dataset.page);
            });
        });

        // Now Playing indicator
        const nowPlayingBtn = document.getElementById('now-playing-indicator');
        if (nowPlayingBtn) {
            nowPlayingBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.navigateTo('watch');
            });
        }

        // Toggle groups button
        document.getElementById('toggle-groups').addEventListener('click', () => {
            this.channelList.toggleAllGroups();
        });

        // Search clear buttons (global handler for all)
        document.querySelectorAll('.search-clear').forEach(btn => {
            btn.addEventListener('click', () => {
                const wrapper = btn.closest('.search-wrapper');
                const input = wrapper?.querySelector('.search-input');
                if (input) {
                    input.value = '';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.focus();
                }
            });
        });

        // Handle browser back/forward buttons
        window.addEventListener('popstate', (e) => {
            const page = e.state?.page || 'home';
            this.navigateTo(this.pages[page] ? page : 'home', false, { fromHistory: true });
        });

        // Initialize home page first (it's needed for channel list)
        await this.pages.home.init();

        // Preload EPG data in background (non-blocking)
        // This ensures EPG info is available on Live TV page without visiting Guide first
        this.epgGuide.loadEpg().catch(err => {
            console.warn('Background EPG load failed:', err.message);
        });

        // Navigate to the page from URL hash, or default to home
        const hash = window.location.hash.slice(1); // Remove #
        const initialPage = hash && this.pages[hash] ? hash : 'home';
        this.navigateTo(initialPage, true); // true = replace history (don't add)

        console.log('NodeCast TV initialized');
    }

    async checkAuth() {
        const token = localStorage.getItem('authToken');

        try {
            if (token) {
                const migrated = await fetch('/api/auth/session', { method: 'POST',
                    headers: { Authorization: `Bearer ${token}` } });
                localStorage.removeItem('authToken');
                if (!migrated.ok) throw new Error('Please sign in again');
            }
            const response = await fetch('/api/auth/me', { credentials: 'same-origin' });

            if (!response.ok) {
                throw new Error('Invalid token');
            }

            this.currentUser = await response.json();

            // Hide settings for viewers
            if (this.currentUser.role === 'viewer') {
                const settingsLink = document.querySelector('.nav-link[data-page="settings"]');
                if (settingsLink) {
                    settingsLink.style.display = 'none';
                }
            }

            // Add logout button to navbar
            if (!DesktopAccess.isAutomatic(this.currentUser)) this.addLogoutButton();
            return true;

        } catch (err) {
            console.error('Authentication error:', err);
            localStorage.removeItem('authToken');
            window.location.replace('/login.html');
            return false;
        }
    }

    addLogoutButton() {
        const navbar = document.querySelector('.navbar-menu');
        if (!navbar || document.getElementById('logout-btn')) return;

        const logoutLink = document.createElement('a');
        logoutLink.href = '#';
        logoutLink.className = 'nav-link';
        logoutLink.id = 'logout-btn';
        logoutLink.title = t('logout');
        logoutLink.innerHTML = `
            <span class="nav-icon"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="icon">
                <path d="M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z"/>
            </svg></span>
            <span>${t('logout')}</span>
        `;

        logoutLink.addEventListener('click', async (e) => {
            e.preventDefault();

            this.player.stop();
            this.pages.watch.stop();
            await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});

            localStorage.removeItem('authToken');
            window.location.replace('/login.html');
        });

        navbar.appendChild(logoutLink);
    }

    attachPlayerCore() {
        const live = this.player;
        PlayerCore.attach(live, {
            kind: 'live',
            container: live.video?.parentElement,
            isActive: () => this.currentPage === 'live',
            getMeta: () => ({
                title: live.currentChannel?.name,
                subtitle: live.currentChannel?.groupTitle,
                artwork: live.currentChannel?.tvgLogo
            }),
            actions: { next: () => live.channelDown(), previous: () => live.channelUp() }
        });
        const watch = this.pages.watch;
        const pip = document.getElementById('watch-pip');
        PlayerCore.attach(watch, {
            kind: 'vod',
            container: watch.video?.parentElement,
            controls: pip?.parentElement,
            before: pip,
            isActive: () => this.currentPage === 'watch',
            isEpisode: () => watch.content?.type === 'episode' || watch.content?.type === 'series',
            getMeta: () => ({
                title: watch.content?.title,
                subtitle: watch.content?.subtitle,
                artwork: watch.content?.poster
            }),
            actions: { next: () => { if (watch.getNextEpisode?.()) watch.playNextEpisode(); } }
        });
    }

    /** Sources or their content changed: reload what every page keeps in memory. */
    async refreshLibrary() {
        this.pages.movies?.invalidate();
        this.pages.series?.invalidate();
        await this.channelList.loadSources();
        await this.channelList.loadChannels();
        await this.epgGuide.loadEpg();
    }

    navigateTo(pageName, replaceHistory = false, { fromHistory = false } = {}) {
        if (!pageName) return;
        // Don't navigate if already on this page
        if (this.currentPage === pageName && !replaceHistory) {
            return;
        }

        // Update browser history
        if (fromHistory) {
            // Back/Forward: the browser already moved to this entry
        } else if (replaceHistory) {
            // Replace current history entry (used on initial load)
            history.replaceState({ page: pageName }, '', `#${pageName}`);
        } else {
            // Add new history entry
            history.pushState({ page: pageName }, '', `#${pageName}`);
        }

        // Update nav
        document.querySelectorAll('.nav-link').forEach(link => {
            link.classList.toggle('active', link.dataset.page === pageName);
        });

        // Update pages
        document.querySelectorAll('.page').forEach(page => {
            page.classList.toggle('active', page.id === `page-${pageName}`);
        });

        // Notify page controllers
        if (this.pages[this.currentPage]?.hide) {
            this.pages[this.currentPage].hide();
        }

        if (this.currentPage !== pageName) this.previousPage = this.currentPage;
        this.currentPage = pageName;

        if (this.pages[pageName]?.show) {
            this.pages[pageName].show();
        }

        MiniPlayer.update(this);
    }
}
