/**
 * Reminders - "Remind me" on upcoming guide programmes.
 * Kept in localStorage; a minute before start a toast (and a system
 * notification, if allowed) offers to switch to the channel.
 */

import { t } from '../core/i18n.js';
export const Reminders = {
    STORAGE_KEY: 'nodecast_reminders',
    LEAD_MS: 60 * 1000,
    EXPIRE_MS: 10 * 60 * 1000,
    timer: null,

    loadReminders() {
        try {
            const list = JSON.parse(localStorage.getItem(Reminders.STORAGE_KEY) || '[]');
            return Array.isArray(list) ? list.filter(r => r && r.channelId && Number.isFinite(r.start)) : [];
        } catch {
            return [];
        }
    },

    saveReminders(list) {
        localStorage.setItem(Reminders.STORAGE_KEY, JSON.stringify(list));
    },

    reminderKey(r) {
        return `${r.channelId}|${r.start}`;
    },

    isReminderSet(channelId, start) {
        return Reminders.loadReminders().some(r => Reminders.reminderKey(r) === `${channelId}|${start}`);
    },

    /** Add or remove; returns true when now set. */
    toggle(reminder) {
        const list = Reminders.loadReminders();
        const k = Reminders.reminderKey(reminder);
        const idx = list.findIndex(r => Reminders.reminderKey(r) === k);
        if (idx >= 0) list.splice(idx, 1);
        else list.push({ channelId: reminder.channelId, channelName: reminder.channelName || '', title: reminder.title || '', start: reminder.start });
        Reminders.saveReminders(list);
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

    checkDueReminders() {
        const { due, keep } = Reminders.split(Reminders.loadReminders());
        if (!due.length) {
            Reminders.saveReminders(keep);
            return;
        }
        Reminders.saveReminders(keep);
        due.forEach(Reminders.notifyReminder);
    },

    notifyReminder(r) {
        const vars = { title: r.title || t('your_programme'), channel: r.channelName || t('tv') };
        const text = r.start > Date.now() ? t('reminder_starts_soon', vars) : t('reminder_has_started', vars);
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
            try {
                const n = new Notification('nodecast-tv', { body: text, icon: '/favicon.svg' });
                n.onclick = () => { window.focus(); Reminders.watchReminder(r); n.close(); };
            } catch { /* some browsers only allow notifications from a service worker */ }
        }
        const toast = document.createElement('div');
        toast.className = 'reminder-toast';
        toast.innerHTML = '<span class="reminder-text"></span><button class="btn btn-primary btn-sm">' + t('watch') + '</button><button class="btn btn-ghost btn-sm">' + t('dismiss') + '</button>';
        toast.querySelector('.reminder-text').textContent = text;
        const [watchBtn, dismissBtn] = toast.querySelectorAll('button');
        watchBtn.onclick = () => { toast.remove(); Reminders.watchReminder(r); };
        dismissBtn.onclick = () => toast.remove();
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 5 * 60 * 1000);
    },

    async watchReminder(r) {
        const app = window.app;
        if (!app) return;
        app.navigateTo('live');
        await app.channelList?.ensureLoaded?.();
        const channel = app.channelList?.channels?.find(c => c.id === r.channelId);
        if (channel) app.channelList.selectChannel({ channelId: channel.id });
    },

    start() {
        clearInterval(Reminders.timer);
        Reminders.checkDueReminders();
        Reminders.timer = setInterval(Reminders.checkDueReminders, 20000);
    }
};
