/**
 * DesktopAccess - Settings section shown only in the desktop app's window, which opens
 * without sign-in. Turns sign-in back on and sets the login phones and other PCs use.
 */
import { API } from '../core/api.js';
import { t } from '../core/i18n.js';
import { escapeHtml } from '../utils/html.js';

export const DesktopAccess = {
    /** Opened without sign-in: nothing to log out of. */
    isAutomatic(user) {
        return !!user?.desktop && !user.desktop.signInRequired;
    },

    /** One person without sign-in has no accounts to manage. */
    showsUsersTab(user) {
        return user?.role === 'admin' && !(DesktopAccess.isAutomatic(user) && user.desktop.users <= 1);
    },

    renderSettings(user) {
        if (!user?.desktop || user.role !== 'admin' || document.getElementById('desktop-access-settings')) return;
        const anchor = document.getElementById('playback-settings');
        if (!anchor) return;
        const section = document.createElement('div');
        section.className = 'settings-section';
        section.id = 'desktop-access-settings';
        section.innerHTML = `
            <h3>${t('sign_in')}</h3>
            <div class="setting-item">
                <label class="setting-toggle">
                    <input type="checkbox" id="desktop-require-sign-in"${user.desktop.signInRequired ? ' checked' : ''}>
                    <span class="toggle-slider"></span>
                </label>
                <div class="setting-info">
                    <span class="setting-label">${t('desktop_require_sign_in')}</span>
                    <span class="setting-hint">${t('desktop_require_sign_in_hint')}</span>
                </div>
            </div>
            <div class="setting-item">
                <div class="setting-info">
                    <span class="setting-label">${t('desktop_other_devices')}</span>
                    <span class="setting-hint" id="desktop-access-status">${user.desktop.hasPassword ? t('desktop_password_set') : t('desktop_password_missing')}</span>
                </div>
                <div class="setting-actions">
                    <input class="setting-control setting-control-narrow" id="desktop-username" maxlength="64" autocomplete="off" aria-label="${t('username')}" value="${escapeHtml(user.username)}">
                    <input class="setting-control setting-control-narrow" type="password" id="desktop-password" maxlength="72" autocomplete="new-password" placeholder="${t('new_password')}">
                    <button class="btn btn-secondary setting-btn" id="desktop-save-login">${t('save')}</button>
                </div>
            </div>`;
        anchor.parentElement.insertBefore(section, anchor);

        const status = section.querySelector('#desktop-access-status');
        const update = async (body) => {
            const result = await API.request('PUT', '/auth/desktop', body);
            user.username = result.username;
            status.textContent = result.hasPassword ? t('desktop_password_set') : t('desktop_password_missing');
        };
        section.querySelector('#desktop-save-login').onclick = async () => {
            const password = section.querySelector('#desktop-password');
            try {
                await update({ username: section.querySelector('#desktop-username').value.trim(), password: password.value });
                password.value = '';
            } catch (err) {
                status.textContent = err.message;
            }
        };
        section.querySelector('#desktop-require-sign-in').addEventListener('change', async (e) => {
            try {
                await update({ requireSignIn: e.target.checked });
                window.location.reload();
            } catch (err) {
                e.target.checked = !e.target.checked;
                status.textContent = err.message === 'Set a password first' ? t('desktop_set_password_first') : err.message;
            }
        });
    }
};
