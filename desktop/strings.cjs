/**
 * Tray and dialog text. Follows the Windows display language (Arabic or English);
 * the window itself uses the language chosen in Settings.
 */
const { app } = require('electron');

const STRINGS = {
    en: {
        open: 'Open nodecast-tv',
        openInBrowser: 'Open in browser',
        quit: 'Quit',
        stillRunning: 'nodecast-tv is still running so TVs and phones can use it. Right-click the tray icon to quit.',
        startFailed: 'nodecast-tv could not start.'
    },
    ar: {
        open: 'فتح nodecast-tv',
        openInBrowser: 'فتح في المتصفح',
        quit: 'إنهاء',
        stillRunning: 'ما زال nodecast-tv يعمل ليتمكن التلفاز والهاتف من استخدامه. انقر بزر الفأرة الأيمن على أيقونته لإنهائه.',
        startFailed: 'تعذّر تشغيل nodecast-tv.'
    }
};

function desktopStrings() {
    const languages = [app.getLocale(), ...(app.getPreferredSystemLanguages?.() || [])];
    return languages.some(l => String(l).toLowerCase().startsWith('ar')) ? STRINGS.ar : STRINGS.en;
}

module.exports = { desktopStrings, STRINGS };
