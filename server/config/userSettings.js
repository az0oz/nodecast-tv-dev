/**
 * Per-user preference schema. Anything listed here is stored per user
 * (SQLite user_settings) and may be changed by any signed-in user.
 * Everything else in settings stays server-wide and admin-only.
 */
const bool = (v) => typeof v === 'boolean';
const num = (min, max) => (v) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const oneOf = (...values) => (v) => values.includes(v);

const USER_SETTINGS = {
    arrowKeysChangeChannel: { default: true, valid: bool },
    overlayDuration: { default: 5, valid: num(1, 60) },
    defaultVolume: { default: 80, valid: num(0, 100) },
    rememberVolume: { default: true, valid: bool },
    lastVolume: { default: 80, valid: num(0, 100) },
    autoPlayNextEpisode: { default: false, valid: bool },
    playbackRate: { default: 1, valid: num(0.25, 3) },
    theme: { default: 'dark', valid: oneOf('dark', 'oled', 'light') },
    accentColor: { default: 'indigo', valid: oneOf('indigo', 'blue', 'emerald', 'rose', 'amber') },
    showStreamStats: { default: false, valid: bool },
    skipIntroSeconds: { default: 85, valid: num(0, 600) },
    language: { default: 'auto', valid: oneOf('auto', 'en', 'ar') } // auto = follow the device
};

const USER_SETTING_KEYS = Object.keys(USER_SETTINGS);

function getUserDefaults() {
    return Object.fromEntries(USER_SETTING_KEYS.map(k => [k, USER_SETTINGS[k].default]));
}

/**
 * Validate a partial update. Returns { values, errors }.
 * Unknown keys are reported as errors so callers can reject them.
 */
function validateUserSettings(patch) {
    const values = {};
    const errors = [];
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return { values, errors: ['Body must be an object'] };
    }
    for (const [key, value] of Object.entries(patch)) {
        const spec = USER_SETTINGS[key];
        if (!spec) errors.push(`Unknown setting: ${key}`);
        else if (!spec.valid(value)) errors.push(`Invalid value for ${key}`);
        else values[key] = value;
    }
    return { values, errors };
}

module.exports = { USER_SETTINGS, USER_SETTING_KEYS, getUserDefaults, validateUserSettings };
