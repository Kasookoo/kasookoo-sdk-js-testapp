/**
 * Kasookoo SDK — Firebase messaging service worker.
 *
 * Installed automatically into your app's public/static folder as
 * `kasookoo-messaging-sw.js` (served from your site root), or manually with:
 *
 *   npx kasookoo-sdk install-worker --out <your-public-dir>
 *
 * Its name is unique to Kasookoo, so it never overwrites or replaces your own
 * Firebase `firebase-messaging-sw.js`; the SDK registers it under its own
 * scope (`/kasookoo-push/`) so the two workers run side by side.
 *
 * It is required by browser push: the FCM device token cannot be created
 * without a service worker, and it displays notifications for pushes that
 * arrive while your app's tab is closed or in the background.
 *
 * The Firebase config below is Kasookoo's public web config — do not replace
 * it with your own Firebase project.
 */

importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

firebase.initializeApp({
    apiKey: "AIzaSyDTDZBk0Zjolfb_qBbXJfRTAsAn44AdZ-w",
    authDomain: "kasookoo-sdk-f7f3f.firebaseapp.com",
    databaseURL: "https://kasookoo-sdk-f7f3f-default-rtdb.europe-west1.firebasedatabase.app",
    projectId: "kasookoo-sdk-f7f3f",
    storageBucket: "kasookoo-sdk-f7f3f.firebasestorage.app",
    messagingSenderId: "385695188894",
    appId: "1:385695188894:web:55b70c7f9ae91e37f4b88f",
    measurementId: "G-QVD0JRWHK0"
});

// Where a click on a message notification goes when no tab of the app is open
// (`KasookooConfig.notificationClickUrl`). Stored, because the browser stops idle
// workers and the click may come long after the page told us.
const CONFIG_CACHE = 'kasookoo-push';
const CLICK_URL_KEY = '/kasookoo-push/click-url';

// Notifications the page asks for carry no data, only a tag, so remember which
// conversation each recent push belongs to.
const recentPushes = new Map();

self.addEventListener('push', (event) => {
    let payload;
    try {
        payload = event.data?.json();
    } catch {
        return;
    }
    const data = payload?.data;
    if (!data?.conversation_id || data.silent === 'true') return;
    for (const key of [payload.fcmMessageId, data.message_id, data.conversation_id]) {
        if (key) recentPushes.set(key, data);
    }
    while (recentPushes.size > 100) recentPushes.delete(recentPushes.keys().next().value);
});

async function openConversation(data) {
    const cache = await caches.open(CONFIG_CACHE);
    const saved = await cache.match(CLICK_URL_KEY);
    const url = new URL(saved ? await saved.text() : '/', self.location.origin);
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = clients.find((c) => new URL(c.url).pathname === url.pathname) || clients[0];
    if (!client) {
        url.searchParams.set('kasookoo_conversation', data.conversation_id);
        return self.clients.openWindow(url.href);
    }
    await client.focus();
    client.postMessage({ source: 'kasookoo-sdk', type: 'notification_click', data });
}

// Registered BEFORE firebase.messaging() on purpose: for notifications Firebase
// displays itself, its own click handler closes them and stops here when no link
// is set, so the app would never be focused. Listeners run in registration order,
// so ours goes first and stops Firebase's from running.
self.addEventListener('notificationclick', (event) => {
    event.stopImmediatePropagation();
    event.notification.close();
    // Firebase nests the data of the notifications it displays itself.
    const stored = event.notification.data;
    const data = stored?.FCM_MSG?.data ?? stored;
    if (data?.conversation_id && data.action !== 'receive_call') {
        event.waitUntil(openConversation(data));
        return;
    }
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
            for (const client of clients) {
                if ('focus' in client) return client.focus();
            }
            return self.clients.openWindow('/');
        })
    );
});

const messaging = firebase.messaging();

// Bumped whenever this file changes, so the SDK can warn about a stale copy.
const KASOOKOO_SW_VERSION = 8;

// Take over from any running copy straight away, so the version the SDK checks
// is the one actually running.
self.addEventListener('install', () => self.skipWaiting());

// Fires only when no page of your app is visible — a minimised browser, or the
// user on another tab. The page itself is still alive in both cases, so hand it
// the payload as well as showing the notification: that is what lets the SDK
// raise the call window and emit message events while you are away.
messaging.onBackgroundMessage(async (payload) => {
    const data = payload.data || {};
    const title = payload.notification?.title || data.title || 'Kasookoo';
    const body = payload.notification?.body || data.body || '';

    // Firebase keeps the push event alive until this callback settles.
    await self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clients) => {
            for (const client of clients) {
                client.postMessage({
                    source: 'kasookoo-sdk',
                    version: KASOOKOO_SW_VERSION,
                    type: 'push',
                    data,
                });
            }
        })
        .catch(() => {
            // Best effort — the notification below is still shown either way.
        });

    // Events marked silent (read receipts, deleted messages, ...) are only for the page,
    // so they are never shown. Browsers want every push to end in a visible
    // notification, so while no page is visible Chrome may show its own generic one in
    // its place.
    if (data.silent === 'true') return;

    // When the push carries a `notification` block, the Firebase SDK has already
    // displayed it before this handler runs; showing it again made it appear twice.
    if (payload.notification) return;

    await self.registration.showNotification(title, {
        body,
        tag: (data.action === 'receive_call' && data.room_name) ||
            payload.messageId || data.message_id || data.conversation_id,
        data,
    });
});

self.addEventListener('message', (event) => {
    const message = event.data;
    if (message?.source !== 'kasookoo-sdk') return;

    // Version handshake — lets the SDK detect an out-of-date copy of this file.
    if (message.type === 'ping') {
        const reply = { source: 'kasookoo-sdk', version: KASOOKOO_SW_VERSION, type: 'pong' };
        if (event.source) event.source.postMessage(reply);
    }

    if (message.type === 'config') {
        event.waitUntil(
            caches.open(CONFIG_CACHE).then((cache) => cache.put(CLICK_URL_KEY, new Response(message.notificationClickUrl)))
        );
    }

    if (message.type === 'unfocused_notification') {
        // Firebase can send the same push to several tabs. Check focus across
        // all of them and reuse the tag so the same push shares one notification.
        event.waitUntil(
            self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
                if (clients.some((client) => client.focused && client.visibilityState === 'visible')) return;
                return self.registration.showNotification(message.title, {
                    body: message.body,
                    tag: message.tag,
                    renotify: false,
                    data: recentPushes.get(message.tag),
                });
            })
        );
    }
});
