/**
 * Sign-in page: local login, first-run admin setup, two-factor codes and SSO.
 */
import { LANGUAGES, currentLanguage, setLanguageChoice, translatePage } from './core/i18n.js';
// Arabic font, used only when the page is in Arabic
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import { t } from './core/i18n.js';

translatePage();

// Switch to the other language (shown in that language)
const langToggle = document.getElementById('lang-toggle');
const otherLanguage = currentLanguage() === 'ar' ? 'en' : 'ar';
langToggle.textContent = LANGUAGES[otherLanguage];
langToggle.lang = otherLanguage;
langToggle.addEventListener('click', () => setLanguageChoice(otherLanguage));

// Start SSO Login
document.getElementById('btn-sso-login').addEventListener('click', () => {
    window.location.href = '/api/auth/oidc/login';
});

// Check for URL Error params
const urlParams = new URLSearchParams(window.location.search);
const error = urlParams.get('error');
if (error) {
    const errorMessage = document.getElementById('error-message');
    errorMessage.textContent = error;
    errorMessage.classList.add('show');
    // Clean URL
    window.history.replaceState({}, document.title, window.location.pathname);
}

// Check if setup is required
let isSetupMode = false;

async function checkSetupRequired() {
    try {
        const response = await fetch('/api/auth/setup-required');
        if (!response.ok) throw new Error('Sign-in status unavailable');
        const data = await response.json();
        if (typeof data.setupRequired !== 'boolean') throw new Error('Invalid sign-in status');

        if (data.setupRequired) {
            isSetupMode = true;
            document.getElementById('login-subtitle').textContent = t('create_admin_account');
            document.getElementById('submit-btn').textContent = t('create_account');
            document.getElementById('setup-message').classList.add('show');
            document.getElementById('password').placeholder = t('minimum_6_characters');
            // Hide SSO in setup mode
            document.querySelector('.sso-divider').style.display = 'none';
            document.getElementById('btn-sso-login').style.display = 'none';
        }
        document.getElementById('submit-btn').disabled = false;
    } catch (err) {
        console.error('Error checking setup status:', err);
        const message = document.getElementById('error-message');
        message.textContent = t('could_not_load_sign_in_status_reload_the_page');
        message.classList.add('show');
    }
}

let pendingTempToken = null;

function showError(msg) {
    const el = document.getElementById('error-message');
    el.textContent = msg;
    el.classList.add('show');
}

function clearError() {
    const el = document.getElementById('error-message');
    el.textContent = '';
    el.classList.remove('show');
}

let usingRecoveryCode = false;

function setTotpInputMode(recovery) {
    usingRecoveryCode = recovery;
    const input = document.getElementById('totp-code');
    const label = document.getElementById('totp-code-label');
    const hint = document.getElementById('totp-hint-text');
    const link = document.getElementById('totp-use-recovery');
    if (recovery) {
        input.inputMode = 'text';
        input.removeAttribute('pattern');
        input.maxLength = 11;
        input.placeholder = t('xxxxx_xxxxx');
        input.autocomplete = 'off';
        label.textContent = t('recovery_code');
        hint.textContent = t('enter_one_of_your_single_use_recovery_codes');
        link.textContent = t('use_authenticator_app_instead');
    } else {
        input.inputMode = 'numeric';
        input.pattern = '[0-9]{6}';
        input.maxLength = 6;
        input.placeholder = t('6_digit_code');
        input.autocomplete = 'one-time-code';
        label.textContent = t('authenticator_code');
        hint.textContent = t('enter_the_code_from_your_authenticator_app');
        link.textContent = t('use_a_recovery_code');
    }
    input.value = '';
    input.focus();
}

document.getElementById('totp-use-recovery').addEventListener('click', (e) => {
    e.preventDefault();
    setTotpInputMode(!usingRecoveryCode);
});

function showTotpStep() {
    document.getElementById('login-form').style.display = 'none';
    document.querySelector('.sso-divider').style.display = 'none';
    document.getElementById('btn-sso-login').style.display = 'none';
    document.getElementById('totp-form').style.display = 'block';
    document.getElementById('login-subtitle').textContent = t('two_factor_authentication');
    setTotpInputMode(false);
}

function showLoginStep() {
    document.getElementById('login-form').style.display = 'block';
    if (!isSetupMode) {
        document.querySelector('.sso-divider').style.display = 'block';
        document.getElementById('btn-sso-login').style.display = 'flex';
    }
    document.getElementById('totp-form').style.display = 'none';
    document.getElementById('login-subtitle').textContent = isSetupMode ? t('create_admin_account') : t('sign_in_to_continue');
    pendingTempToken = null;
    usingRecoveryCode = false;
}

// Handle login form submission
document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const username = document.getElementById('username').value;
    const password = document.getElementById('password').value;
    const submitBtn = document.getElementById('submit-btn');

    clearError();
    submitBtn.disabled = true;
    submitBtn.textContent = t('please_wait');

    try {
        const endpoint = isSetupMode ? '/api/auth/setup' : '/api/auth/login';
        const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Authentication failed');
        }

        // Clear any legacy token from older versions
        localStorage.removeItem('authToken');

        if (data.requires2fa) {
            pendingTempToken = data.tempToken;
            showTotpStep();
        } else {
            window.location.replace('/');
        }
    } catch (err) {
        showError(err.message);
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = isSetupMode ? t('create_account') : t('sign_in');
    }
});

// Handle 2FA form submission
document.getElementById('totp-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const code = document.getElementById('totp-code').value.trim();
    const submitBtn = document.getElementById('totp-submit-btn');

    clearError();
    submitBtn.disabled = true;
    submitBtn.textContent = t('verifying');

    try {
        const response = await fetch('/api/auth/2fa/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tempToken: pendingTempToken, code })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Verification failed');
        }

        window.location.replace('/');
    } catch (err) {
        showError(err.message);
        document.getElementById('totp-code').value = '';
        document.getElementById('totp-code').focus();
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = t('verify');
    }
});

// Back button on 2FA step
document.getElementById('totp-back-btn').addEventListener('click', () => {
    clearError();
    showLoginStep();
});

// Check setup status on load
checkSetupRequired();
