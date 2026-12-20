import { t } from './i18n.js';

/**
 * API Client - Frontend API wrapper for NodeCast TV
 */

export const API = {
    /**
     * Make API request
     */
    async request(method, endpoint, data = null) {
        const options = {
            method,
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json'
            }
        };

        if (data) {
            options.body = JSON.stringify(data);
        }

        const response = await fetch(`/api${endpoint}`, options);

        let result;
        const contentType = response.headers.get('content-type');
        if (contentType && contentType.includes('application/json')) {
            result = await response.json();
        } else {
            const text = await response.text();
            result = { error: text || t('api_request_failed') };
        }

        if (!response.ok) {
            // If unauthorized, redirect to login
            if (response.status === 401) {
                localStorage.removeItem('authToken');
                window.location.href = '/login.html';
                throw new Error('Authentication required');
            }
            throw new Error(result.error || t('server_responded_with', { status: response.status }));
        }

        return result;
    },

    // Sources
    sources: {
        getAll: () => API.request('GET', '/sources'),
        getByType: (type) => API.request('GET', `/sources/type/${type}`),
        getById: (id) => API.request('GET', `/sources/${id}`),
        create: (data) => API.request('POST', '/sources', data),
        update: (id, data) => API.request('PUT', `/sources/${id}`, data),
        delete: (id) => API.request('DELETE', `/sources/${id}`),
        toggle: (id) => API.request('POST', `/sources/${id}/toggle`),
        test: (id) => API.request('POST', `/sources/${id}/test`),
        sync: (id) => API.request('POST', `/sources/${id}/sync`), // Manual sync
        getStatus: () => API.request('GET', '/sources/status'), // Get all statuses
        estimate: (id) => API.request('GET', `/sources/${id}/estimate`), // Estimate M3U size
        estimateByUrl: (url, type) => API.request('POST', '/sources/estimate', { url, type }), // Estimate by URL (before creation)
    },

    // Channels (hidden items)
    channels: {
        hiddenSummary: (type = 'live') => API.request('GET', `/channels/hidden/summary?type=${type}`),
        getHidden: (sourceId = null) => API.request('GET', `/channels/hidden${sourceId ? `?sourceId=${sourceId}` : ''}`),
        hide: (sourceId, itemType, itemId) => API.request('POST', '/channels/hide', { sourceId, itemType, itemId }),
        show: (sourceId, itemType, itemId) => API.request('POST', '/channels/show', { sourceId, itemType, itemId }),
        isHidden: (sourceId, itemType, itemId) => API.request('GET', `/channels/hidden/check?sourceId=${sourceId}&itemType=${itemType}&itemId=${itemId}`),
        bulkHide: (items) => API.request('POST', '/channels/hide/bulk', { items }),
        bulkShow: (items) => API.request('POST', '/channels/show/bulk', { items }),
        // Fast bulk operations - single SQL statement
        showAll: (sourceId, contentType) => API.request('POST', '/channels/show/all', { sourceId, contentType }),
        hideAll: (sourceId, contentType) => API.request('POST', '/channels/hide/all', { sourceId, contentType })
    },

    // Favorites
    favorites: {
        getAll: (sourceId = null, itemType = null) => {
            let url = '/favorites';
            const params = [];
            if (sourceId) params.push(`sourceId=${sourceId}`);
            if (itemType) params.push(`itemType=${itemType}`);
            if (params.length) url += '?' + params.join('&');
            return API.request('GET', url);
        },
        add: (sourceId, itemId, itemType = 'channel') =>
            API.request('POST', '/favorites', { sourceId, itemId, itemType }),
        remove: (sourceId, itemId, itemType = 'channel') =>
            API.request('DELETE', '/favorites', { sourceId, itemId, itemType }),
        check: (sourceId, itemId, itemType = 'channel') =>
            API.request('GET', `/favorites/check?sourceId=${sourceId}&itemId=${itemId}&itemType=${itemType}`)
    },

    // Proxy
    proxy: {
        // Xtream
        xtream: {
            auth: (sourceId) => API.request('GET', `/proxy/xtream/${sourceId}/auth`),
            liveCategories: (sourceId, options = {}) => {
                const params = options.includeHidden ? '?includeHidden=true' : '';
                return API.request('GET', `/proxy/xtream/${sourceId}/live_categories${params}`);
            },
            liveStreams: (sourceId, categoryId = null, options = {}) => {
                const params = [];
                if (categoryId) params.push(`category_id=${categoryId}`);
                if (options.includeHidden) params.push('includeHidden=true');
                const query = params.length ? `?${params.join('&')}` : '';
                return API.request('GET', `/proxy/xtream/${sourceId}/live_streams${query}`);
            },
            vodCategories: (sourceId, options = {}) => {
                const params = options.includeHidden ? '?includeHidden=true' : '';
                return API.request('GET', `/proxy/xtream/${sourceId}/vod_categories${params}`);
            },
            vodStreams: (sourceId, categoryId = null, options = {}) => {
                const params = [];
                if (categoryId) params.push(`category_id=${categoryId}`);
                if (options.includeHidden) params.push('includeHidden=true');
                const query = params.length ? `?${params.join('&')}` : '';
                return API.request('GET', `/proxy/xtream/${sourceId}/vod_streams${query}`);
            },
            seriesCategories: (sourceId, options = {}) => {
                const params = options.includeHidden ? '?includeHidden=true' : '';
                return API.request('GET', `/proxy/xtream/${sourceId}/series_categories${params}`);
            },
            series: (sourceId, categoryId = null, options = {}) => {
                const params = [];
                if (categoryId) params.push(`category_id=${categoryId}`);
                if (options.includeHidden) params.push('includeHidden=true');
                const query = params.length ? `?${params.join('&')}` : '';
                return API.request('GET', `/proxy/xtream/${sourceId}/series${query}`);
            },
            seriesInfo: (sourceId, seriesId) =>
                API.request('GET', `/proxy/xtream/${sourceId}/series_info?series_id=${seriesId}`),
            shortEpg: (sourceId, streamId) => API.request('GET', `/proxy/xtream/${sourceId}/short_epg?stream_id=${streamId}`),
            getStreamUrl: (sourceId, streamId, type = 'live', container = 'm3u8') =>
                API.request('GET', `/proxy/xtream/${sourceId}/stream/${streamId}/${type}?container=${container}`)
        },

        // EPG
        epg: {
            get: (sourceId) => API.request('GET', `/proxy/epg/${sourceId}`),
            getForChannels: (sourceId, channelIds) => API.request('POST', `/proxy/epg/${sourceId}/channels`, { channelIds })
        },

        // Cache management
        cache: {
            clear: (sourceId) => API.request('DELETE', `/proxy/cache/${sourceId}`)
        }
    },

    // Settings
    settings: {
        get: () => API.request('GET', '/settings'),
        // Per-user keys go to /settings/user (any role); the rest are admin-only server settings
        USER_KEYS: ['arrowKeysChangeChannel', 'overlayDuration', 'defaultVolume', 'rememberVolume', 'lastVolume',
            'autoPlayNextEpisode', 'playbackRate', 'theme', 'accentColor', 'showStreamStats', 'skipIntroSeconds'],
        update: async (data) => {
            const user = {}, global = {};
            for (const [k, v] of Object.entries(data || {})) (API.settings.USER_KEYS.includes(k) ? user : global)[k] = v;
            let result;
            if (Object.keys(global).length && window.app?.currentUser?.role === 'admin') {
                result = await API.request('PUT', '/settings', global);
            }
            if (Object.keys(user).length) result = await API.request('PUT', '/settings/user', user);
            return result || API.request('GET', '/settings');
        },
        updateUser: (data) => API.request('PUT', '/settings/user', data),
        reset: () => API.request('DELETE', '/settings'),
        getDefaults: () => API.request('GET', '/settings/defaults')
    },

    // Users (admin only)
    users: {
        getAll: () => API.request('GET', '/auth/users'),
        create: (data) => API.request('POST', '/auth/users', data),
        update: (id, data) => API.request('PUT', `/auth/users/${id}`, data),
        delete: (id) => API.request('DELETE', `/auth/users/${id}`)
    },

    // Two-factor authentication (TOTP)
    auth: {
        totp: {
            status: () => API.request('GET', '/auth/2fa/status'),
            setup: () => API.request('GET', '/auth/2fa/setup'),
            enable: (code) => API.request('POST', '/auth/2fa/enable', { code }),
            disable: (password) => API.request('POST', '/auth/2fa/disable', { password }),
            // Admin: manage 2FA for any user
            adminStatus: (userId) => API.request('GET', `/auth/users/${userId}/2fa/status`),
            adminSetup: (userId) => API.request('GET', `/auth/users/${userId}/2fa/setup`),
            adminEnable: (userId, code) => API.request('POST', `/auth/users/${userId}/2fa/enable`, { code }),
            adminDisable: (userId) => API.request('DELETE', `/auth/users/${userId}/2fa`),
            adminReset: (userId) => API.request('POST', `/auth/users/${userId}/2fa/reset`)
        }
    },

    /**
     * Search with a short browser-side cache: retyping or backspacing is instant.
     * @param {string} q
     * @param {{limit?: number, types?: string}} [opts] types e.g. 'channels'
     */
    async search(q, { limit = 20, types = '' } = {}) {
        const key = `${types}|${limit}|${q.trim().toLowerCase()}`;
        const hit = API._searchCache.get(key);
        if (hit && Date.now() - hit.at < 60000) return hit.value;
        const params = new URLSearchParams({ q: q.trim(), limit: String(limit) });
        if (types) params.set('types', types);
        const value = await API.request('GET', `/search?${params}`);
        API._searchCache.set(key, { at: Date.now(), value });
        if (API._searchCache.size > 100) API._searchCache.delete(API._searchCache.keys().next().value);
        return value;
    },
    _searchCache: new Map()
};

// Make API available globally
