/**
 * i18n - app language (English / Arabic) on top of i18next.
 *
 * - t(key, vars): translated text for code (vars fill {{name}} placeholders; `count` picks plural forms).
 * - translatePage(root): fills elements marked in HTML with data-i18n (text), data-i18n-title,
 *   data-i18n-placeholder and data-i18n-aria-label.
 * - The choice is saved per user (language setting) and in localStorage so the page starts in the
 *   right language before settings load. "auto" follows the device language.
 */

import i18next from 'i18next';
import en from '../locales/en.json' with { type: 'json' };
import ar from '../locales/ar.json' with { type: 'json' };

export const LANGUAGES = { auto: 'auto', en: 'English', ar: 'العربية' };
const RTL = new Set(['ar']);
const STORAGE_KEY = 'nodecast_language';

/** Resolve a saved choice ("auto" | "en" | "ar") to the language to show. Pure for tests. */
export function resolveLanguage(choice, deviceLanguages = []) {
    if (choice === 'en' || choice === 'ar') return choice;
    return deviceLanguages.some(l => String(l).toLowerCase().startsWith('ar')) ? 'ar' : 'en';
}

export function savedLanguageChoice() {
    try { return localStorage.getItem(STORAGE_KEY) || 'auto'; } catch { return 'auto'; }
}

const deviceLanguages = () => (typeof navigator !== 'undefined' ? navigator.languages || [navigator.language] : []);

i18next.init({
    lng: resolveLanguage(savedLanguageChoice(), deviceLanguages()),
    fallbackLng: 'en',
    resources: { en: { translation: en }, ar: { translation: ar } },
    interpolation: { escapeValue: false }, // callers escape HTML themselves (escapeHtml)
    initImmediate: false
});

export const t = (key, vars) => i18next.t(key, vars);
export const currentLanguage = () => i18next.language;
export const isRtl = () => RTL.has(i18next.language);

/** Locale for Intl/toLocale* calls: Arabic text with Western digits (123), as most Gulf apps show. */
export const dateLocale = () => (i18next.language === 'ar' ? 'ar-u-nu-latn' : undefined);

/** "11 minutes ago" / "قبل 11 دقيقة" — value is negative for the past. */
export const timeAgo = (value, unit) => new Intl.RelativeTimeFormat(dateLocale() || 'en', { numeric: 'auto' }).format(value, unit);

/** Set <html lang dir> and fill every data-i18n element under root. */
export function translatePage(root = document) {
    const html = document.documentElement;
    html.lang = i18next.language;
    html.dir = isRtl() ? 'rtl' : 'ltr';
    root.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
    for (const attr of ['title', 'placeholder', 'aria-label']) {
        root.querySelectorAll(`[data-i18n-${attr}]`).forEach(el => el.setAttribute(attr, t(el.getAttribute(`data-i18n-${attr}`))));
    }
}

/**
 * Change language. The page reloads so every page and component renders in the new language
 * (and direction) from scratch; returns false if nothing changes.
 */
export function setLanguageChoice(choice, { reload = true } = {}) {
    const previous = savedLanguageChoice();
    try { localStorage.setItem(STORAGE_KEY, choice); } catch { /* private mode */ }
    const changed = resolveLanguage(choice, deviceLanguages()) !== i18next.language;
    if (changed && reload) location.reload();
    return changed || previous !== choice;
}
