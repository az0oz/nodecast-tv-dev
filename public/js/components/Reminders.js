/**
 * Reminders - "Remind me" on upcoming guide programmes.
 * Kept in localStorage; a minute before start a toast (and a system
 * notification, if allowed) offers to switch to the channel.
 */
const Reminders = {
    STORAGE_KEY: 'nodecast_reminders',
    LEAD_MS: 60 * 1000,
    EXPIRE_MS: 10 * 60 * 1000,
    timer: null,

    load() {
        try {
            const list = JSON.parse(localStorage.getItem(Reminders.STORAGE_KEY) || '[]');
            return Array.isArray(list) ? list.filter(r => r && r.channelId && Number.isFinite(r.start)) : [];
        } catch {
            return [];
        }
    },

    save(list) {
        localStorage.setItem(Reminders.STORAGE_KEY, JSON.stringify(list));
    },

    key(r) {
        return `${r.channelId}|${r.start}`;
    },

    has(channelId, start) {
        return Reminders.load().some(r => Reminders.key(r) === `${channelId}|${start}`);
    },

    /** Add or remove; returns true when now set. */
    toggle(reminder) {
        const list = Reminders.load();
        const k = Reminders.key(reminder);
        const idx = list.findIndex(r => Reminders.key(r) === k);
        if (idx >= 0) list.splice(idx, 1);
        else list.push({ channelId: reminder.channelId, channelName: reminder.channelName || '', title: reminder.title || '', start: reminder.start });
        Reminders.save(list);
        if (idx < 0 && typeof Notification !== 'undefined' && Notification.permission === 'default') {
            Notification.requestPermission().catch(() => {});
        }
        return idx < 0;
    },

    /** Split into due (fire now), keep (still waiting); expired ones are dropped. Pure. */
    split(list, now = Date.now()) {
        const due = [];
        const keep = [];
        for (const r of list) {
            if (r.start + Reminders.EXPIRE_MS < now) continue;
            if (r.start - Reminders.LEAD_MS <= now) due.push(r);
            else keep.push(r);
        }
        return { due, keep };
    },

    tick() {
        const { due, keep } = Reminders.split(Reminders.load());
        if (!due.length) {
            Reminders.save(keep);
            return;
        }
        Reminders.save(keep);
        due.forEach(Reminders.fire);
    },

    fire(r) {
        const text = `${r.title || 'Your programme'} on ${r.channelName || 'TV'} ${r.start > Date.now() ? 'starts soon' : 'has started'}`;
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
            try {
                const n = new Notification('nodecast-tv', { body: text, icon: '/favicon.svg' });
                n.onclick = () => { window.focus(); Reminders.watch(r); n.close(); };
            } catch { /* some browsers only allow notifications from a service worker */ }
        }
        const toast = document.createElement('div');
        toast.className = 'reminder-toast';
        toast.innerHTML = '<span class="reminder-text"></span><button class="btn btn-primary btn-sm">Watch</button><button class="btn btn-ghost btn-sm">Dismiss</button>';
        toast.querySelector('.reminder-text').textContent = text;
        const [watchBtn, dismissBtn] = toast.querySelectorAll('button');
        watchBtn.onclick = () => { toast.remove(); Reminders.watch(r); };
        dismissBtn.onclick = () => toast.remove();
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 5 * 60 * 1000);
    },

    async watch(r) {
        const app = window.app;
        if (!app) return;
        app.navigateTo('live');
        const channel = app.channelList?.channels?.find(c => c.id === r.channelId);
        if (channel) app.channelList.selectChannel({ channelId: channel.id });
    },

    start() {
        clearInterval(Reminders.timer);
        Reminders.tick();
        Reminders.timer = setInterval(Reminders.tick, 20000);
    }
};

if (typeof module !== 'undefined') module.exports = Reminders;
if (typeof window !== 'undefined') window.Reminders = Reminders;
