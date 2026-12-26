// NovaWatch service worker
//
// Scope intentionally kept small:
//   - Makes the app installable (browsers require a fetch handler + manifest).
//   - Caches the app shell (this HTML page, plus its own CSS/JS - see below)
//     so a repeat visit still loads something if the network briefly drops.
//   - Handles taps on notifications so they focus/open the app.
//
// It deliberately does NOT cache TMDB/Firebase API responses or images —
// that data changes constantly and should always come from the network.
//
// NOTE: this file alone does not enable "notify me even when the app/tab
// is fully closed" - that's what OneSignal is for (see the ONESIGNAL block
// in app.js and OneSignalSDKWorker.js at the site root, which combines
// OneSignal's own service worker with this one via importScripts once
// ONESIGNAL_APP_ID is configured). Once that's set up, OneSignalSDKWorker.js
// - not this file directly - is what actually gets registered; see the
// conditional registration logic at the bottom of app.js for why.

const CACHE_NAME = "novawatch-shell-v275";
// Long-lived copies of files that never change at the same address: the
// pinned Firebase SDK, Google Fonts and NovaWatch's own images. Kept across
// releases so the Home Screen app can open with no connection.
const RUNTIME_CACHE = "novawatch-runtime-v2"; // v2: drops any broken picture an older version kept
function isRuntimeAsset(url) {
    return url.startsWith("https://www.gstatic.com/firebasejs/") ||
        url.startsWith("https://fonts.googleapis.com/") ||
        url.startsWith("https://fonts.gstatic.com/") ||
        /\/images\/[^?]+\.(png|svg|jpg|webp)$/.test(url);
}

self.addEventListener("install", (event) => {
    // self.registration.scope is the actual folder this worker controls
    // (e.g. https://www.novawatch.site/) rather than a hardcoded "/",
    // so this keeps working whether the app lives at the domain root or
    // in a subfolder.
    const appShellUrl = self.registration.scope;
    // The HTML used to be a single self-contained file - now that its CSS
    // and JS live in their own files, the offline fallback below only
    // works if those come along too. Without this, a network failure
    // would still serve the cached HTML shell, but that shell references
    // external files this worker never cached, leaving the page unstyled
    // and non-functional instead of the working fallback it used to be.
    const urlsToCache = [
        appShellUrl,
        appShellUrl + "styles/tokens.css",
        appShellUrl + "styles/app.css",
        appShellUrl + "styles/desk.css",
        appShellUrl + "scripts/app.js"
    ];
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(urlsToCache))
    );
    self.skipWaiting();
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys
                    .filter((key) => key !== CACHE_NAME && key !== RUNTIME_CACHE)
                    .map((key) => caches.delete(key))
            )
        )
    );
    self.clients.claim();
});

self.addEventListener("fetch", (event) => {
    if (event.request.method === "GET" && isRuntimeAsset(event.request.url)) {
        event.respondWith(
            caches.open(RUNTIME_CACHE).then((cache) =>
                cache.match(event.request).then((hit) => {
                    const net = fetch(event.request).then((res) => {
                        // Only a picture that really loaded is kept; this site's own
                        // pictures are never kept from a failed or redirected answer.
                        const sameSite = new URL(event.request.url).origin === self.location.origin;
                        if (res && (res.ok || (!sameSite && res.type === "opaque"))) cache.put(event.request, res.clone());
                        return res;
                    }).catch(() => hit);
                    return hit || net;
                })
            )
        );
        return;
    }
    const isShellAsset = [
        "styles/tokens.css",
        "styles/app.css",
        "styles/desk.css",
        "scripts/app.js"
    ].some((path) => event.request.url.endsWith(path));

    // Only ever serve from cache as a fallback when the network fails - for
    // navigation requests (the HTML shell itself) or this app's own CSS/JS
    // (cached above, so the shell doesn't come back unstyled and
    // non-functional when offline) - never for API calls, images, or
    // anything else.
    if (event.request.mode !== "navigate" && !isShellAsset) return;

    // cache:"reload" bypasses the browser's HTTP cache (GitHub Pages sends
    // max-age=600), so a new release is picked up immediately.
    const fresh = event.request.url;
    event.respondWith(
        fetch(fresh, { cache: "reload" }).catch(() =>
            event.request.mode === "navigate"
                ? caches.match(self.registration.scope)
                : caches.match(event.request)
        )
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(
        self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
            for (const client of clients) {
                if ("focus" in client) return client.focus();
            }
            if (self.clients.openWindow) return self.clients.openWindow(self.registration.scope);
        })
    );
});
