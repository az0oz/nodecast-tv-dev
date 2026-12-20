/**
 * Parental - asks for the PIN before playing a locked channel, movie or episode.
 * Locked = name or category contains one of the admin's keywords.
 * One correct PIN unlocks this browser tab for an hour.
 * (A household lock, not DRM: it guards the app's players, not the raw API.)
 */
const Parental = {
    UNLOCK_MS: 60 * 60 * 1000,
    STORAGE_KEY: 'nodecast_parental_unlocked',
    state: { enabled: false, keywords: '' },
    ready: null,

    /** Same matching as the server. Pure for tests. */
    matches(names, keywords) {
        const list = String(keywords || '').split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
        return names.filter(Boolean).some(n => list.some(k => String(n).toLowerCase().includes(k)));
    },

    isUnlocked(now = Date.now()) {
        const until = Number(sessionStorage.getItem(Parental.STORAGE_KEY));
        return Number.isFinite(until) && until > now;
    },

    async refresh() {
        try {
            Parental.state = await API.request('GET', '/parental');
        } catch {
            Parental.state = { enabled: false, keywords: '' };
        }
        return Parental.state;
    },

    /**
     * Resolve true if playback may go ahead.
     * @param {{names: string[], sourceId?: number, itemId?: string}} item
     */
    async allow(item) {
        await Parental.ready;
        if (!Parental.state.enabled || Parental.isUnlocked()) return true;
        let locked = Parental.matches(item.names || [], Parental.state.keywords);
        if (!locked && item.sourceId && item.itemId) {
            const q = new URLSearchParams({ sourceId: item.sourceId, itemId: item.itemId });
            const res = await API.request('GET', `/parental/check?${q}`).catch(() => ({ locked: false }));
            locked = !!res.locked;
        }
        return locked ? Parental.askPin() : true;
    },

    askPin() {
        return new Promise((resolve) => {
            const modal = document.getElementById('modal');
            document.getElementById('modal-title').textContent = 'Parental lock';
            const body = document.getElementById('modal-body');
            body.innerHTML = `
                <p>This is locked. Enter the PIN to watch.</p>
                <input class="form-input parental-pin-input" id="parental-pin" type="password" inputmode="numeric" autocomplete="off" maxlength="8">
                <p class="hint" id="parental-error"></p>`;
            document.getElementById('modal-footer').innerHTML = '<button class="btn btn-secondary" id="parental-cancel">Cancel</button><button class="btn btn-primary" id="parental-ok">Unlock</button>';
            modal.classList.add('active');
            const input = document.getElementById('parental-pin');
            const done = (ok) => {
                modal.classList.remove('active');
                resolve(ok);
            };
            const submit = async () => {
                try {
                    await API.request('POST', '/parental/unlock', { pin: input.value });
                    sessionStorage.setItem(Parental.STORAGE_KEY, String(Date.now() + Parental.UNLOCK_MS));
                    done(true);
                } catch (err) {
                    document.getElementById('parental-error').textContent = err.message;
                    input.value = '';
                    input.focus();
                }
            };
            document.getElementById('parental-ok').onclick = submit;
            document.getElementById('parental-cancel').onclick = () => done(false);
            modal.querySelector('.modal-close').onclick = () => done(false);
            input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
            input.focus();
        });
    },

    renderSettings(isAdmin) {
        if (!isAdmin || document.getElementById('parental-settings')) return;
        const anchor = document.getElementById('appearance-settings');
        if (!anchor) return;
        const section = document.createElement('div');
        section.className = 'settings-section';
        section.id = 'parental-settings';
        const esc = (t) => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        section.innerHTML = `
            <h3>Parental lock</h3>
            <div class="setting-item">
                <div class="setting-info">
                    <span class="setting-label">PIN</span>
                    <span class="setting-hint" id="parental-status">${Parental.state.enabled ? 'On' : 'Off'} · 4-8 digits</span>
                </div>
                <div class="setting-actions">
                    <input class="setting-control setting-control-narrow" type="password" inputmode="numeric" id="parental-new-pin" maxlength="8" autocomplete="off" placeholder="${Parental.state.enabled ? 'Change PIN' : 'Set PIN'}">
                    <button class="btn btn-secondary setting-btn" id="parental-save-pin">Save</button>
                    <button class="btn btn-secondary setting-btn" id="parental-disable"${Parental.state.enabled ? '' : ' hidden'}>Turn off</button>
                </div>
            </div>
            <div class="setting-item">
                <div class="setting-info">
                    <span class="setting-label">Locked keywords</span>
                    <span class="setting-hint">Comma-separated. Matches channel, movie, series and category names</span>
                </div>
                <input class="setting-control" id="parental-keywords" value="${esc(Parental.state.keywords)}">
            </div>`;
        anchor.parentElement.insertBefore(section, anchor.nextSibling);
        const update = async (body) => {
            try {
                Parental.state = await API.request('PUT', '/parental', body);
                document.getElementById('parental-status').textContent = `${Parental.state.enabled ? 'On' : 'Off'} · 4-8 digits`;
                document.getElementById('parental-disable').hidden = !Parental.state.enabled;
                document.getElementById('parental-new-pin').value = '';
            } catch (err) {
                document.getElementById('parental-status').textContent = err.message;
            }
        };
        document.getElementById('parental-save-pin').onclick = () => update({ pin: document.getElementById('parental-new-pin').value });
        document.getElementById('parental-disable').onclick = () => update({ disable: true });
        document.getElementById('parental-keywords').addEventListener('change', (e) => update({ keywords: e.target.value }));
    },

    /** Wraps both players at once; settings come in once the state has loaded. */
    install(app, settingsReady = Promise.resolve()) {
        Parental.ready = Parental.refresh();
        const live = app.player;
        const origLive = live.play.bind(live);
        live.play = async function (channel, ...rest) {
            const ok = await Parental.allow({ names: [channel?.name, channel?.groupTitle] });
            if (!ok) return;
            return origLive(channel, ...rest);
        };
        const watch = app.pages.watch;
        const origWatch = watch.play.bind(watch);
        watch.play = async function (content, ...rest) {
            const isMovie = content?.type === 'movie';
            const ok = await Parental.allow({
                names: [content?.title, content?.seriesName, content?.subtitle],
                sourceId: content?.sourceId,
                itemId: isMovie ? content?.id : content?.seriesId
            });
            if (!ok) return;
            return origWatch(content, ...rest);
        };
        Promise.all([Parental.ready, settingsReady]).then(() => Parental.renderSettings(app.currentUser?.role === 'admin'));
    }
};

if (typeof module !== 'undefined') module.exports = Parental;
if (typeof window !== 'undefined') window.Parental = Parental;
