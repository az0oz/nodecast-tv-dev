/**
 * MetadataEnhancer - adds TMDB backdrop, plot, genres, cast and trailer to the
 * movie (WatchPage) and series detail views when the server has a TMDB key.
 * Provider data always wins; TMDB only fills gaps.
 */

import { API } from '../core/api.js';
import { escapeHtml } from '../utils/html.js';
import { t } from '../core/i18n.js';

export const MetadataEnhancer = {
    cache: new Map(),
    enabled: null,

    async fetchMetadata(type, name, year) {
        if (MetadataEnhancer.enabled === false || !name) return null;
        const key = `${type}|${name}|${year || ''}`;
        if (!MetadataEnhancer.cache.has(key)) {
            const params = new URLSearchParams({ type, name });
            if (year) params.set('year', year);
            MetadataEnhancer.cache.set(key, API.request('GET', `/metadata?${params}`).catch(err => {
                if (/not configured/i.test(err.message)) MetadataEnhancer.enabled = false;
                return null;
            }));
        }
        return MetadataEnhancer.cache.get(key);
    },

    /** Render the extra block (genres, cast, trailer). Pure: returns HTML. */
    renderExtras(meta) {
        const parts = [];
        if (meta.genres?.length) parts.push(`<div class="meta-genres">${meta.genres.map(g => `<span>${escapeHtml(g)}</span>`).join('')}</div>`);
        if (meta.trailer && /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]+$/.test(meta.trailer)) {
            parts.push(`<a class="btn btn-ghost meta-trailer" href="${meta.trailer}" target="_blank" rel="noopener noreferrer">${t('trailer')}</a>`);
        }
        if (meta.cast?.length) {
            parts.push(`<div class="meta-cast">${meta.cast.map(c => `
                <div class="meta-cast-item">
                    <img src="${c.photo ? escapeHtml(c.photo) : '/img/placeholder.png'}" alt="" loading="lazy">
                    <div class="meta-cast-name">${escapeHtml(c.name)}</div>
                    <div class="meta-cast-role">${escapeHtml(c.character)}</div>
                </div>`).join('')}</div>`);
        }
        return parts.join('');
    },

    applyToDetails({ meta, host, backdropHost, descriptionEl, yearEl, ratingEl, isCurrent }) {
        host?.querySelector('.meta-extras')?.remove();
        if (backdropHost) {
            backdropHost.style.removeProperty('--meta-backdrop');
            backdropHost.classList.remove('has-backdrop');
        }
        if (!meta || (isCurrent && !isCurrent())) return;
        if (backdropHost && meta.backdrop) {
            backdropHost.style.setProperty('--meta-backdrop', `url("${meta.backdrop.replace(/"/g, '')}")`);
            backdropHost.classList.add('has-backdrop');
        }
        if (descriptionEl && !descriptionEl.textContent.trim() && meta.overview) descriptionEl.textContent = meta.overview;
        if (yearEl && !yearEl.textContent.trim() && meta.year) yearEl.textContent = meta.year;
        if (ratingEl && !ratingEl.textContent.trim() && meta.rating) ratingEl.textContent = `★ ${meta.rating}`;
        const extras = MetadataEnhancer.renderExtras(meta);
        if (host && extras) {
            const div = document.createElement('div');
            div.className = 'meta-extras';
            div.innerHTML = extras;
            host.appendChild(div);
        }
    },

    install(app) {
        const watch = app.pages.watch;
        const origRender = watch.renderDetails.bind(watch);
        watch.renderDetails = function () {
            origRender();
            const content = watch.content;
            if (!content || !['movie', 'episode', 'series'].includes(content.type)) {
                MetadataEnhancer.applyToDetails({ meta: null, host: document.querySelector('#watch-details .watch-meta'), backdropHost: document.getElementById('watch-details') });
                return;
            }
            const type = content.type === 'movie' ? 'movie' : 'series';
            const name = type === 'series' ? (content.seriesName || content.subtitle?.split(' - ')[0] || content.title) : content.title;
            MetadataEnhancer.fetchMetadata(type, name, content.year).then(meta => MetadataEnhancer.applyToDetails({
                meta,
                host: document.querySelector('#watch-details .watch-meta'),
                backdropHost: document.getElementById('watch-details'),
                descriptionEl: document.getElementById('watch-description'),
                yearEl: document.getElementById('watch-year'),
                ratingEl: document.getElementById('watch-rating'),
                isCurrent: () => watch.content === content
            }));
        };

        const series = app.pages.series;
        const origShow = series.showSeriesDetails.bind(series);
        series.showSeriesDetails = async function (item) {
            const pending = MetadataEnhancer.fetchMetadata('series', item.name, item.year);
            const result = origShow(item);
            pending.then(meta => MetadataEnhancer.applyToDetails({
                meta,
                host: document.querySelector('#series-details .series-info'),
                backdropHost: document.getElementById('series-details'),
                descriptionEl: document.getElementById('series-plot'),
                isCurrent: () => series.currentSeries === item
            }));
            return result;
        };
    }
};
