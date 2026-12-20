const express = require('express');
const router = express.Router();
const { settings, getDefaultSettings } = require('../db');
const syncService = require('../services/syncService');
const { userSettings } = require('../db/sqlite');
const { USER_SETTING_KEYS, getUserDefaults, validateUserSettings } = require('../config/userSettings');

// Global settings, then the user's own preferences on top.
// Older installs kept playback prefs globally; those act as the user's defaults.
async function getMergedSettings(userId, role) {
    const { tmdbApiKey, parentalPinHash, ...global } = await settings.get(); // eslint-disable-line no-unused-vars
    const merged = { ...getUserDefaults(), ...global, ...userSettings.get(userId) };
    merged.tmdbConfigured = !!(process.env.TMDB_API_KEY || tmdbApiKey);
    if (role === 'admin') merged.tmdbApiKey = tmdbApiKey || ''; // secret: admins only
    return merged;
}

function splitUpdates(updates) {
    const user = {};
    const global = {};
    for (const [key, value] of Object.entries(updates || {})) {
        (USER_SETTING_KEYS.includes(key) ? user : global)[key] = value;
    }
    return { user, global };
}

/**
 * Update the signed-in user's own preferences (any role)
 * PUT /api/settings/user
 */
router.put('/user', (req, res) => {
    const { values, errors } = validateUserSettings(req.body);
    if (errors.length) return res.status(400).json({ error: errors.join('; ') });
    try {
        userSettings.update(req.user.id, values);
        getMergedSettings(req.user.id, req.user.role).then(merged => res.json(merged));
    } catch (err) {
        console.error('Error updating user settings:', err);
        res.status(500).json({ error: 'Failed to save settings' });
    }
});

/**
 * Reset the signed-in user's preferences
 * DELETE /api/settings/user
 */
router.delete('/user', async (req, res) => {
    userSettings.reset(req.user.id);
    res.json(await getMergedSettings(req.user.id, req.user.role));
});

/**
 * Get all settings
 * GET /api/settings
 */
router.get('/', async (req, res) => {
    try {
        res.json(await getMergedSettings(req.user.id, req.user.role));
    } catch (err) {
        console.error('Error getting settings:', err);
        res.status(500).json({ error: err.message });
    }
});

/**
 * Update settings (partial update)
 * PUT /api/settings
 */
router.put('/', async (req, res) => {
    try {
        // tmdbConfigured is derived; the PIN hash only changes through /api/parental
        const { tmdbConfigured, parentalPinHash, ...updates } = req.body || {}; // eslint-disable-line no-unused-vars
        const split = splitUpdates(updates);
        const { values, errors } = validateUserSettings(split.user);
        if (errors.length) return res.status(400).json({ error: errors.join('; ') });
        if (Object.keys(split.global).length) await settings.update(split.global);
        if (Object.keys(values).length) userSettings.update(req.user.id, values);
        const updatedSettings = await getMergedSettings(req.user.id, req.user.role);

        // If sync interval changed, restart the server-side sync timer
        if (updates.epgRefreshInterval !== undefined) {
            syncService.restartSyncTimer().catch(console.error);
        }

        res.json(updatedSettings);
    } catch (err) {
        console.error('Error updating settings:', err);
        res.status(500).json({ error: err.message });
    }
});

/**
 * Reset settings to defaults
 * DELETE /api/settings
 */
router.delete('/', async (req, res) => {
    try {
        const defaultSettings = await settings.reset();
        res.json(defaultSettings);
    } catch (err) {
        console.error('Error resetting settings:', err);
        res.status(500).json({ error: err.message });
    }
});

/**
 * Get default settings (for reference)
 * GET /api/settings/defaults
 */
router.get('/defaults', (req, res) => {
    res.json(getDefaultSettings());
});

/**
 * Get sync status (last sync time)
 * GET /api/settings/sync-status
 */
router.get('/sync-status', (req, res) => {
    const lastSyncTime = syncService.getLastSyncTime();
    res.json({
        lastSyncTime: lastSyncTime ? lastSyncTime.toISOString() : null
    });
});

/**
 * Get hardware capabilities (GPU acceleration support)
 * GET /api/settings/hw-info
 */
router.get('/hw-info', async (req, res) => {
    try {
        const hwDetect = require('../services/hwDetect');
        let capabilities = hwDetect.getCapabilities();

        // If not yet detected, run detection now
        if (!capabilities) {
            capabilities = await hwDetect.detect(req.app.locals.ffmpegPath || 'ffmpeg');
        }

        res.json(capabilities);
    } catch (err) {
        console.error('Error getting hardware info:', err);
        res.status(500).json({ error: err.message });
    }
});

/**
 * Refresh hardware detection (re-probe GPUs)
 * POST /api/settings/hw-info/refresh
 */
router.post('/hw-info/refresh', async (req, res) => {
    try {
        const hwDetect = require('../services/hwDetect');
        const capabilities = await hwDetect.refresh(req.app.locals.ffmpegPath || 'ffmpeg');
        res.json(capabilities);
    } catch (err) {
        console.error('Error refreshing hardware info:', err);
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;

