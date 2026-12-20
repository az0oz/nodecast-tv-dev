/**
 * Episode labels in the current language.
 * Saved history keeps the English form ("S1 E2 - Title", "Movie"), so text read back from
 * history goes through localizeSubtitle() before it is shown.
 */
import { t } from '../core/i18n.js';

export const episodeCode = (season, episode) => t('episode_code', { season, episode });
export const episodeShort = (episode) => t('episode_short', { episode });
export const episodeName = (episode) => t('episode_n', { episode });

export function localizeSubtitle(text) {
    if (!text) return text;
    if (text === 'Movie') return t('movie');
    if (text === 'Series') return t('series_one');
    return String(text)
        .replace(/^S(\d+) E(\d+)/, (m, season, episode) => episodeCode(season, episode))
        .replace(/\bEpisode (\d+)$/, (m, episode) => episodeName(episode));
}
