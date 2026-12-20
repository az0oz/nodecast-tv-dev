/**
 * Appearance - per-user theme/accent and the extra player preferences
 * (stream stats, skip-intro length). Adds its own section to Settings.
 */

import { MetadataEnhancer } from './MetadataEnhancer.js';
import { API } from '../core/api.js';
import { LANGUAGES, savedLanguageChoice, setLanguageChoice } from '../core/i18n.js';
import { t } from '../core/i18n.js';

export const Appearance = {
    THEMES: { dark: 'Dark', oled: 'OLED Black', light: 'Light' },
    ACCENTS: { indigo: 'Indigo', blue: 'Blue', emerald: 'Emerald', rose: 'Rose', amber: 'Amber' },

    applySettings(settings) {
        const root = document.documentElement;
        root.dataset.theme = Appearance.THEMES[settings.theme] ? settings.theme : 'dark';
        root.dataset.accent = Appearance.ACCENTS[settings.accentColor] ? settings.accentColor : 'indigo';
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.content = getComputedStyle(root).getPropertyValue('--color-bg-primary').trim() || '#0a0a0f';
    },

    async init() {
        try {
            const settings = await API.settings.get();
            // The account's language wins over this device's last choice (reloads if it differs)
            if (settings.language && settings.language !== savedLanguageChoice() && setLanguageChoice(settings.language)) return;
            Appearance.applySettings(settings);
            Appearance.renderSettings(settings);
        } catch (err) {
            console.warn('[Appearance] Could not load settings:', err.message);
        }
    },

    /** Translated option labels: { dark: t('theme_dark'), ... } */
    labels(map, prefix) {
        return Object.fromEntries(Object.keys(map).map(value => [value, t(`${prefix}_${value}`)]));
    },

    optionsHtml(map, selected) {
        return Object.entries(map)
            .map(([value, label]) => `<option value="${value}"${value === selected ? ' selected' : ''}>${label}</option>`).join('');
    },

    renderSettings(settings) {
        if (document.getElementById('appearance-settings')) return;
        const anchor = document.getElementById('playback-settings');
        if (!anchor) return;
        const section = document.createElement('div');
        section.className = 'settings-section';
        section.id = 'appearance-settings';
        section.innerHTML = `
            <h3>${t('appearance_and_player')}</h3>
            <div class="setting-item">
                <div class="setting-info"><span class="setting-label">${t('language')}</span></div>
                <select class="setting-control" id="setting-language">${Appearance.optionsHtml({ ...LANGUAGES, auto: t('language_auto') }, settings.language || 'auto')}</select>
            </div>
            <div class="setting-item">
                <div class="setting-info"><span class="setting-label">${t('theme')}</span></div>
                <select class="setting-control" id="setting-theme">${Appearance.optionsHtml(Appearance.labels(Appearance.THEMES, 'theme'), settings.theme)}</select>
            </div>
            <div class="setting-item">
                <div class="setting-info"><span class="setting-label">${t('accent_colour')}</span></div>
                <select class="setting-control" id="setting-accent">${Appearance.optionsHtml(Appearance.labels(Appearance.ACCENTS, 'accent'), settings.accentColor)}</select>
            </div>
            <div class="setting-item">
                <label class="setting-toggle">
                    <input type="checkbox" id="setting-stream-stats"${settings.showStreamStats ? ' checked' : ''}>
                    <span class="toggle-slider"></span>
                </label>
                <div class="setting-info">
                    <span class="setting-label">${t('show_stream_stats')}</span>
                    <span class="setting-hint">${t('resolution_bitrate_buffer_and_dropped_frames')}</span>
                </div>
            </div>
            <div class="setting-item">
                <div class="setting-info">
                    <span class="setting-label">${t('skip_intro_length_seconds')}</span>
                    <span class="setting-hint">${t('0_hides_the_skip_intro_button_on_episodes')}</span>
                </div>
                <input class="setting-control" type="number" id="setting-skip-intro" min="0" max="600" step="5" value="${Number(settings.skipIntroSeconds) || 0}">
            </div>${'tmdbApiKey' in settings ? `
            <div class="setting-item">
                <div class="setting-info">
                    <span class="setting-label">${t('tmdb_api_key_admin')}</span>
                    <span class="setting-hint">${t('adds_backdrops_plots_cast_and_trailers_free_key')}</span>
                </div>
                <input class="setting-control" type="password" id="setting-tmdb-key" autocomplete="off" placeholder="${settings.tmdbConfigured ? t('configured') : t('not_set')}">
            </div>` : ''}`;
        anchor.parentElement.insertBefore(section, anchor);

        const save = async (patch) => {
            try {
                Appearance.applySettings(await API.settings.updateUser(patch));
            } catch (err) {
                console.error('[Appearance] Save failed:', err);
            }
        };
        section.querySelector('#setting-tmdb-key')?.addEventListener('change', async e => {
            try {
                await API.request('PUT', '/settings', { tmdbApiKey: e.target.value.trim() });
                e.target.value = '';
                e.target.placeholder = t('saved');
                MetadataEnhancer.enabled = null;
                MetadataEnhancer.cache.clear();
            } catch (err) {
                e.target.placeholder = t('save_failed');
            }
        });
        section.querySelector('#setting-language').addEventListener('change', async e => {
            await save({ language: e.target.value });
            setLanguageChoice(e.target.value);
        });
        section.querySelector('#setting-theme').addEventListener('change', e => save({ theme: e.target.value }));
        section.querySelector('#setting-accent').addEventListener('change', e => save({ accentColor: e.target.value }));
        section.querySelector('#setting-stream-stats').addEventListener('change', e => {
            save({ showStreamStats: e.target.checked });
            for (const p of [window.app?.player, window.app?.pages?.watch]) p?.playerCore?.toggleStats(e.target.checked);
        });
        section.querySelector('#setting-skip-intro').addEventListener('change', e => {
            const v = Math.max(0, Math.min(600, parseInt(e.target.value, 10) || 0));
            e.target.value = v;
            save({ skipIntroSeconds: v });
            for (const p of [window.app?.pages?.watch]) if (p?.playerCore) p.playerCore.skipSeconds = v;
        });
    }
};
