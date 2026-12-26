/* =========================================================
   FIREBASE CONFIG & INITIALIZATION
========================================================= */
const firebaseConfig = {
    apiKey: "AIzaSyCzUprsMVHt_-YHvLImvanTlTXsyQ9sqOU",
    authDomain: "novawatch-b3ccd.firebaseapp.com",
    projectId: "novawatch-b3ccd",
    storageBucket: "novawatch-b3ccd.firebasestorage.app",
    messagingSenderId: "836164657360",
    appId: "1:836164657360:web:b3de1169942816d0d27ed5",
    measurementId: "G-H6TMK6C7D0"
};

let db = null;
let auth = null;
let currentUser = null;
// Unsubscribe handle for the live Firestore library listener registered in
// proceedToApp() - without this, signing out and back in within the same
// tab (the normal flow) would register a brand-new onSnapshot listener on
// top of any still-active one from a prior sign-in, since nothing ever
// tore the old one down. Each stacked listener independently re-derives
// state.library from its own snapshot and calls refreshActivePage() on
// every change - not corrupting (all listeners see the same underlying
// data), but wasteful, and it compounds by one on every sign-in/sign-out
// cycle for as long as the tab stays open. Detached in both places a
// session actually ends: handleSignOut's explicit sign-out and
// onAuthStateChanged's signed-out branch (covers session expiry/other
// tabs signing out too).
let libraryListenerUnsub = null;

try {
    if (firebaseConfig.apiKey !== "YOUR_FIREBASE_API_KEY") {
        firebase.initializeApp(firebaseConfig);
        auth = firebase.auth();
        db = firebase.firestore();

        // Safely set persistence with fallback for restricted browsers/incognito mode
        auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch((err) => {
            console.warn("Local persistence failed, attempting session persistence:", err);
            return auth.setPersistence(firebase.auth.Auth.Persistence.SESSION).catch(() => {
                console.warn("Session storage inaccessible. Falling back to in-memory persistence.");
                return auth.setPersistence(firebase.auth.Auth.Persistence.NONE);
            });
        });
    }
} catch (e) {
    console.warn("Firebase initialization failed.", e);
}

/* =========================================================
   APP STATE & CONFIG
========================================================= */
const TMDB_API_KEY = "c8dc4239290060d91afd45c40d8182b7";
// The single source of truth for the version shown in Settings > About
// (see the "Version" row wired up in DOMContentLoaded below) and in
// manifest.json. This is NovaWatch's first stable release - bump this
// and manifest.json's own "version" field together whenever a future
// release is cut. Displayed with a "v" prefix in Settings (see below) -
// full semver-style "1.0.0" rather than a bare major version, since that
// reads as the more polished, deliberate release number it's meant to be.
const APP_VERSION = "1.2.1";
// Computers (1024px and wider) can split Library and Explore into shows or films.
const LIB_SPLIT_MQ = window.matchMedia ? window.matchMedia("(min-width: 1024px)") : null;
// Derived from the page's actual current origin rather than hardcoded, so
// this can never silently mismatch whatever domain/subdomain variant the
// site is really being served from (e.g. bare novawatch.site vs
// www.novawatch.site - GitHub Pages' CNAME typically serves the bare
// apex domain). A mismatch here isn't cosmetic: history.pushState() throws
// a hard SecurityError if the URL you push doesn't share the document's
// exact current origin, and that exception happens BEFORE the code that
// actually shows the page overlay - so a wrong hardcoded domain here
// silently broke the Privacy & Terms button entirely, with
// no visible error unless you had the console open.
const NOVAWATCH_APP_URL = window.location.origin + "/";

let state = {
    library: [],
    profiles: [
        {
            id: "profile-guest",
            name: "Guest",
            initials: "G",
            avatarId: null,
            unlockedAchievements: []
        }
    ],
    activeProfileId: "profile-guest",
    // User-search privacy switches, see PEOPLE near the end of this file.
    // null until someone changes one: everyone starts private.
    privacy: null,
    // ISO 3166-1 country code (e.g. "ZA") used for TMDB/JustWatch "where to
    // watch" lookups. null until detectDefaultRegion() runs on first sign-in
    // or an existing profile doc is loaded - see proceedToApp().
    region: null,
    notificationsEnabled: false,
    // Current consecutive-days-watched run. Computed by renderDashboard
    // and no longer displayed anywhere (the Home streak badge was
    // removed) - kept because it is real tracked data and ships in the
    // data export. Achievements use longestStreak instead, which
    // computeAchievementStats derives separately.
    currentStreak: 0
};

/* =========================================================
   AVATAR PICKER
   A curated set of hosted images rather than a photo upload - letting
   someone upload their own image needs Cloud Storage, which Firebase
   removed from the free Spark plan (as of Feb 2026, it requires Blaze).
   This keeps the feature entirely on Firestore: just one small string
   field (profiles[0].avatarId) synced through the existing
   saveUserProfile(), no new storage/billing dependency of its own - these
   images are served from novawatch.site directly, same as the app icon.
========================================================= */
// v1.0.0 (Hanu: the red picture showed as a broken image): the pictures load
// from this site's own address, with ?v=2 so no device keeps an old broken
// copy, and each has its colour to fall back on if a picture can't load.
// v1.1.0 (Hanu): new profile pictures, a mix of faces, watching things,
// critters and space, in white on a bright colour.
const AVATAR_OPTIONS = [
    { id: 'avatar-1', src: 'images/Avatar_1.png?v=3', color: '#E0123A' },
    { id: 'avatar-2', src: 'images/Avatar_2.png?v=3', color: '#FF6420' },
    { id: 'avatar-3', src: 'images/Avatar_3.png?v=3', color: '#E99A00' },
    { id: 'avatar-4', src: 'images/Avatar_4.png?v=3', color: '#17B565' },
    { id: 'avatar-5', src: 'images/Avatar_5.png?v=3', color: '#2FA3DE' },
    { id: 'avatar-6', src: 'images/Avatar_6.png?v=3', color: '#8636EE' },
    { id: 'avatar-7', src: 'images/Avatar_7.png?v=3', color: '#EE3F98' },
    { id: 'avatar-8', src: 'images/Avatar_8.png?v=3', color: '#3B6CF6' }
];

// If a profile picture can't load, try once more with a fresh address, and
// if that fails too, show its colour - never the browser's broken-image icon.
document.addEventListener("error", (e) => {
    const img = e.target;
    if (!img || img.tagName !== "IMG") return;
    const m = (img.getAttribute("src") || "").match(/images\/Avatar_(\d)\.png/);
    if (!m) return;
    if (!img.dataset.nvRetry) {
        img.dataset.nvRetry = "1";
        img.src = `images/Avatar_${m[1]}.png?v=3&r=${Date.now()}`;
        return;
    }
    const opt = AVATAR_OPTIONS.find(o => o.id === "avatar-" + m[1]);
    if (img.parentElement && opt) img.parentElement.style.setProperty("background", opt.color, "important");
    img.style.visibility = "hidden";
}, true);

// Used to give each new profile a random starting look instead of
// everyone beginning with plain initials - still fully changeable via the
// picker afterward, this just picks where they start from.
function randomAvatarId() {
    return AVATAR_OPTIONS[Math.floor(Math.random() * AVATAR_OPTIONS.length)].id;
}

// v1.12.8: every account always has one of the 8 avatars. Returns true
// when it had to assign one (missing, or not one of the 8), so the caller
// can save it.
function isValidAvatarId(id) {
    return AVATAR_OPTIONS.some(a => a.id === id);
}
function ensureValidAvatar() {
    if (!state.profiles || !state.profiles[0]) return false;
    if (isValidAvatarId(state.profiles[0].avatarId)) return false;
    // v1.0.3: the avatar this device last saw chosen comes first, so a
    // profile that lost its avatar gets the same one back, not a new one.
    let remembered = null;
    try { if (auth && auth.currentUser) remembered = localStorage.getItem(AVATAR_MEMO_PREFIX + auth.currentUser.uid); } catch (e) {}
    state.profiles[0].avatarId = isValidAvatarId(remembered) ? remembered : randomAvatarId();
    return true;
}

function getSelectedAvatar() {
    const id = state.profiles && state.profiles[0] ? state.profiles[0].avatarId : null;
    if (!id) return null;
    return AVATAR_OPTIONS.find(a => a.id === id) || null;
}

// Renders either the chosen curated avatar or the initials fallback into a
// .large-avatar element - shared by the Home hero avatar and the Settings
// sheet avatar, called from updateHomeUI() so both always stay in sync.
function renderAvatarInto(el, initial) {
    if (!el) return;
    const avatar = getSelectedAvatar();
    if (avatar) {
        el.style.background = '';
        el.innerHTML = `<img src="${avatar.src}" alt="" decoding="async" style="width: 100%; height: 100%; object-fit: cover; border-radius: inherit;">`;
    } else {
        el.style.background = '';
        el.textContent = initial;
    }
}

/* =========================================================
   CACHED IDENTITY SNAPSHOT
   Firebase Auth restores its own signed-in user fast on reload, but the
   richer profile data (the real chosen avatar, the username, a display
   name that differs from Auth's own) only ever arrives after an actual
   Firestore round trip - proceedToApp()'s initial fast render only has
   Auth's own displayName/email to work with, so until that round trip
   resolves, the real avatar shows as a plain initial letter and the
   username line doesn't show at all. This caches the last-known real
   values locally so the very next app open can paint them immediately -
   before Firebase Auth has even restored its session, let alone before
   Firestore responds - rather than a brief flash of the wrong avatar/no
   username. Purely a faster first paint: whatever's cached gets
   overwritten within moments by updateHomeUI() running on the real,
   authoritative data the same way it always has, so a stale cache can
   never linger meaningfully or show incorrect data for long.
========================================================= */
const IDENTITY_CACHE_KEY = "novawatch-cachedIdentity";

function cacheIdentitySnapshot(displayName, avatarId, username) {
    try {
        localStorage.setItem(IDENTITY_CACHE_KEY, JSON.stringify({ displayName, avatarId, username }));
    } catch (e) {
        // Non-fatal - worst case the next app open just doesn't have a
        // cache to restore from, same as today.
    }
}

function clearCachedIdentitySnapshot() {
    try {
        localStorage.removeItem(IDENTITY_CACHE_KEY);
        clearCachedLibrary();
    } catch (e) { /* non-fatal */ }
}

/* Library snapshot cache: the last library this device saw, kept in
   IndexedDB (no 5 MB limit, so big libraries fit too) and keyed by
   account. On open it paints instantly, before Firebase has even
   restored the session; the live server copy replaces it moments later. */
const LIBRARY_CACHE_KEY = "novawatch-cachedLibrary"; // legacy localStorage key
const LAST_UID_KEY = "novawatch-lastUid";
let libraryCacheTimer = null;
// One shared connection for the whole session. Opening a new one on
// every read/write (and never closing it) piled up open handles.
let nvIdbPromise = null;
function nvIdb() {
    if (nvIdbPromise) return nvIdbPromise;
    nvIdbPromise = new Promise((resolve, reject) => {
        if (!("indexedDB" in window)) return reject(new Error("no idb"));
        const req = indexedDB.open("novawatch", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onsuccess = () => {
            const db = req.result;
            db.onversionchange = () => { db.close(); nvIdbPromise = null; };
            db.onclose = () => { nvIdbPromise = null; };
            resolve(db);
        };
        req.onerror = () => { nvIdbPromise = null; reject(req.error); };
    });
    return nvIdbPromise;
}
async function nvIdbGet(key) {
    const db = await nvIdb();
    return new Promise((resolve) => {
        const r = db.transaction("kv", "readonly").objectStore("kv").get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => resolve(undefined);
    });
}
async function nvIdbSet(key, value) {
    const db = await nvIdb();
    return new Promise((resolve) => {
        const tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put(value, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
    });
}
function cacheLibrarySnapshot(uid) {
    clearTimeout(libraryCacheTimer);
    libraryCacheTimer = setTimeout(() => {
        try { localStorage.setItem(LAST_UID_KEY, uid); } catch (e) {}
        nvIdbSet("library", { uid, at: Date.now(), library: state.library || [] }).catch(() => {});
    }, 800);
}
async function readCachedLibraryAsync(uid) {
    try {
        const data = await nvIdbGet("library");
        if (!data || data.uid !== uid || !Array.isArray(data.library)) return null;
        return data.library;
    } catch (e) { return null; }
}
function clearCachedLibrary() {
    try { localStorage.removeItem(LIBRARY_CACHE_KEY); localStorage.removeItem(LAST_UID_KEY); } catch (e) {}
    nvIdbSet("library", null).catch(() => {});
}

// Paints the app straight away for someone who was signed in last time,
// from the cached library, instead of a blank screen while Firebase loads.
let authResolvedOnce = false;
let serverLibraryArrived = false;
let bootedFromCacheUid = null;
async function bootFromCache() {
    let uid = null;
    try { uid = localStorage.getItem(LAST_UID_KEY); } catch (e) {}
    if (!uid) return;
    const lib = await readCachedLibraryAsync(uid);
    if (authResolvedOnce) return; // Firebase already answered - it wins.
    const mainApp = document.querySelector(".app");
    const authScreen = document.getElementById("authScreen");
    if (authScreen) authScreen.style.display = "none";
    if (mainApp) mainApp.style.display = "block";
    if (lib && lib.length) {
        state.library = lib;
        libraryLoaded = true;
        bootedFromCacheUid = uid;
    }
    try { showPage('home'); } catch (e) {}
}

// Called as the very first thing on boot, before Firebase Auth or
// Firestore have had any chance to respond - a pure, optimistic "paint
// what we last knew" pass. Deliberately doesn't touch anything that
// depends on actually being signed in (the settings-entry-btn, tab
// content, etc.) - just the identity bits shown on Home and in
// Settings, which is exactly what would otherwise flash incorrectly.
function restoreCachedIdentitySnapshot() {
    let cached = null;
    try {
        const raw = localStorage.getItem(IDENTITY_CACHE_KEY);
        if (raw) cached = JSON.parse(raw);
    } catch (e) {
        return; // Nothing to restore.
    }
    if (!cached || !cached.displayName) return;

    const initial = cached.displayName.replace(/^@/, "").charAt(0).toUpperCase() || "G";
    const avatar = cached.avatarId ? AVATAR_OPTIONS.find(a => a.id === cached.avatarId) : null;
    const avatarHtml = avatar
        ? `<img src="${avatar.src}" alt="" decoding="async" style="width: 100%; height: 100%; object-fit: cover; border-radius: inherit;">`
        : null;

    const homeNameEl = document.getElementById("homeName");
    if (homeNameEl) homeNameEl.textContent = cached.displayName;

    const settingsNameEl = document.getElementById("settingsName");
    if (settingsNameEl) settingsNameEl.textContent = cached.displayName;

    [document.getElementById("largeAvatar"), document.getElementById("settingsAvatar")].forEach(el => {
        if (!el) return;
        if (avatarHtml) {
            el.innerHTML = avatarHtml;
        } else {
            el.textContent = initial;
        }
    });

    if (cached.username) {
        const settingsUsernameSub = document.getElementById("settingsUsernameSubtitle");
        if (settingsUsernameSub) {
            settingsUsernameSub.style.display = "";
            settingsUsernameSub.textContent = `@${cached.username}`;
        }
    }
}

function renderAvatarPickerGrid() {
    const grid = document.getElementById('avatarPickerGrid');
    if (!grid) return;
    const currentId = state.profiles && state.profiles[0] ? state.profiles[0].avatarId : null;
    grid.innerHTML = AVATAR_OPTIONS.map(avatar => `
        <button class="avatar-picker-option ${avatar.id === currentId ? 'selected' : ''}" onclick="selectAvatar('${avatar.id}')" aria-label="Select avatar">
            <img src="${avatar.src}" alt="" loading="lazy" decoding="async" style="width: 100%; height: 100%; object-fit: cover; border-radius: inherit;">
        </button>
    `).join('');
}

// v1.0.19 (Hanu): your Profile backdrop - search any film or show, pick any
// of its backdrops. Stored on your own profile (only you can read it).
const BACKDROP_PATH_RE = /^\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/;
let backdropSearchTimer = null, backdropSearchToken = 0;
function profileBackdropPath() {
    const p = state.profiles && state.profiles[0] && state.profiles[0].profileBackdrop;
    return p && BACKDROP_PATH_RE.test(p) ? p : null;
}
// v1.1.0 (Hanu): Edit profile redesign. The backdrop part shows the backdrop
// your profile uses right now as a big picture, and with nothing typed in
// the search it offers the shows and movies in your library to pick from.
function profileBackdropNow() {
    const own = profileBackdropPath();
    if (own) return { url: `https://image.tmdb.org/t/p/w1280${own}`, own: true };
    const lib = (state.library || []).filter(i => i.backdrop || i.poster);
    const last = lib.slice().sort((a, b) => (libItemLastWatched(b) || 0) - (libItemLastWatched(a) || 0))[0];
    const pic = last && (last.backdrop || last.poster);
    return pic ? { url: String(tmdbThumb(pic, 'w1280')), own: false, title: last.title || "" } : null;
}
function renderBackdropCurrent() {
    const box = document.getElementById("profileBackdropCurrent");
    if (!box) return;
    const now = profileBackdropNow();
    const head = now && now.own ? "Your backdrop" : (now && now.title ? escapeHTML(now.title) : "No backdrop yet");
    const sub = now && now.own ? "You picked this one." : "Your last watched show is shown until you pick a backdrop.";
    box.innerHTML = `<div class="ap-bd-hero">${now ? `<img src="${escapeHTML(now.url)}" alt="" decoding="async">` : ""}<span class="ap-bd-hero-text"><b>${head}</b><span>${sub}</span></span>${now && now.own ? `<button class="ap-bd-reset" type="button" onclick="setProfileBackdrop(null)">Use last watched</button>` : ""}</div>`;
    const out = document.getElementById("backdropResults");
    const input = document.getElementById("backdropSearchInput");
    if (out && !(input && input.value.trim()) && !out.querySelector(".ap-bd-grid")) renderBackdropLibraryPicks();
}
// The shows and movies in your library, latest watched first, as picks.
function renderBackdropLibraryPicks() {
    const out = document.getElementById("backdropResults");
    if (!out) return;
    backdropSearchToken++;
    const items = (state.library || []).filter(i => i.backdrop && i.tmdbId && (i.type === "tv" || i.type === "movie"))
        .sort((a, b) => (libItemLastWatched(b) || 0) - (libItemLastWatched(a) || 0)).slice(0, 8);
    out.innerHTML = items.length ? `<div class="ap-bd-list">${items.map(i => backdropTitleTile(i.type, i.tmdbId, i.title, String(tmdbThumb(i.backdrop, 'w300')), i.year)).join("")}</div>` : "";
}
function backdropTitleTile(type, id, title, img, year) {
    return `<button class="ap-bd-title" type="button" onclick="showTitleBackdrops('${type}', ${Number(id)}, this.dataset.title)" data-title="${escapeHTML(title || "")}">
                <img src="${escapeHTML(img)}" alt="" loading="lazy" decoding="async">
                <span class="ap-bd-title-text"><b>${escapeHTML(title || "")}</b><span>${[String(year || "").slice(0, 4), type === "movie" ? "Movie" : "Show"].filter(Boolean).join(" · ")}</span></span>
            </button>`;
}
function backdropBack() {
    const q = (document.getElementById("backdropSearchInput") || {}).value || "";
    if (q.trim()) searchBackdropTitles(q.trim()); else renderBackdropLibraryPicks();
}
function onBackdropSearchInput(value) {
    clearTimeout(backdropSearchTimer);
    const box = document.getElementById("backdropSearchInput");
    if (box && box.parentElement) box.parentElement.classList.toggle("has-text", !!String(value || "").length);
    const q = String(value || "").trim();
    if (!q) { renderBackdropLibraryPicks(); return; }
    backdropSearchTimer = setTimeout(() => searchBackdropTitles(q), 250);
}
async function searchBackdropTitles(q) {
    const out = document.getElementById("backdropResults");
    if (!out) return;
    const token = ++backdropSearchToken;
    try {
        const d = await tmdbJSON(`search/multi?query=${encodeURIComponent(q)}&include_adult=false`);
        if (token !== backdropSearchToken) return;
        const items = (d.results || []).filter(x => (x.media_type === "tv" || x.media_type === "movie") && x.backdrop_path).slice(0, 12);
        out.innerHTML = items.length ? `<div class="ap-bd-list">${items.map(x => {
            const title = x.media_type === "movie" ? x.title : x.name;
            const year = (x.media_type === "movie" ? x.release_date : x.first_air_date) || "";
            return backdropTitleTile(x.media_type, x.id, title, `https://image.tmdb.org/t/p/w300${x.backdrop_path}`, year);
        }).join("")}</div>` : `<p class="ap-bd-note">Nothing matches. Try another title.</p>`;
    } catch (e) {
        if (token === backdropSearchToken) out.innerHTML = `<p class="ap-bd-note">Couldn't search right now. Check your connection and try again.</p>`;
    }
}
async function showTitleBackdrops(type, id, title) {
    const out = document.getElementById("backdropResults");
    if (!out || !/^(tv|movie)$/.test(type)) return;
    const token = ++backdropSearchToken;
    out.innerHTML = `<div class="ap-bd-grid">${Array.from({ length: window.innerWidth >= 1024 ? 8 : 6 }, () => `<div class="skeleton ap-bd-skel"></div>`).join("")}</div>`;
    try {
        const d = await tmdbJSON(`${type}/${Number(id)}/images?include_image_language=null,en,xx`);
        if (token !== backdropSearchToken) return;
        const list = (d.backdrops || []).filter(b => b.file_path && BACKDROP_PATH_RE.test(b.file_path))
            .sort((a, b) => (b.vote_average || 0) - (a.vote_average || 0)).slice(0, 30);
        const current = profileBackdropPath();
        out.innerHTML = `<button class="br-back ap-bd-back" type="button" onclick="backdropBack()"><svg class="icon" viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>${escapeHTML(title || "Results")}</button>`
            + (list.length ? `<div class="ap-bd-grid">${list.map(b => `<button class="ap-bd-pick ${b.file_path === current ? "selected" : ""}" type="button" onclick="setProfileBackdrop('${b.file_path}')" aria-label="Use this backdrop"><img src="https://image.tmdb.org/t/p/w300${b.file_path}" alt="" loading="lazy" decoding="async"></button>`).join("")}</div>`
                : `<p class="ap-bd-note">This title has no backdrops yet.</p>`);
    } catch (e) {
        if (token === backdropSearchToken) out.innerHTML = `<p class="ap-bd-note">Couldn't load backdrops right now. Check your connection and try again.</p>`;
    }
}
async function setProfileBackdrop(path) {
    if (path && !BACKDROP_PATH_RE.test(path)) return;
    if (!state.profiles || !state.profiles[0]) return;
    if (path) state.profiles[0].profileBackdrop = path;
    else delete state.profiles[0].profileBackdrop;
    document.querySelectorAll(".ap-bd-pick").forEach(b => b.classList.toggle("selected", !!path && b.getAttribute("onclick").includes(path)));
    renderBackdropCurrent();
    try { applyProfileBackdrop(); } catch (e) {}
    try { await saveUserProfile(); } catch (e) {}
}
function applyProfileBackdrop() {
    const glow = document.getElementById("settingsBackdrop");
    if (!glow) return;
    const own = profileBackdropPath();
    let url;
    if (own) url = `url("https://image.tmdb.org/t/p/w1280${own}")`;
    else {
        const lib = (state.library || []).filter(i => i.backdrop || i.poster);
        const last = lib.slice().sort((a, b) => (libItemLastWatched(b) || 0) - (libItemLastWatched(a) || 0))[0];
        const pic = last && (last.backdrop || last.poster);
        url = pic ? `url("${String(tmdbThumb(pic, 'w780')).replace(/"/g, "")}")` : "none";
    }
    if (glow.style.backgroundImage !== url) glow.style.backgroundImage = url;
}

// v1.0.26 (Hanu): Profile's five top buttons are tabs. The open tab's part
// shows under the top; the others are hidden. Edit profile and Awards used
// to open windows of their own and now open here too.
const PROFILE_TABS = ["edit", "people", "awards", "app", "account"];
// v1.0.27 (Hanu): Profile always opens on Account & about. Only a link
// straight to another tab (like a new follow request opening People) opens
// on that tab instead.
let profileTab = "account";
let profileTabAsked = false;
function applyProfileTab() {
    const page = document.getElementById("settingsModal");
    if (!page) return;
    page.querySelectorAll("[data-svtab]").forEach(b => {
        const on = b.dataset.svtab === profileTab;
        b.classList.toggle("primary", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
    });
    const changed = page.dataset.svtab !== profileTab;
    page.querySelectorAll("[data-svpane]").forEach(p => { p.hidden = p.dataset.svpane !== profileTab; });
    page.dataset.svtab = profileTab;
    // v1.0.28: a new tab eases in, with the same timing as the popups.
    if (changed && document.documentElement.classList.contains("nv-motion") && page.classList.contains("active")) {
        page.querySelectorAll("[data-svpane]:not([hidden])").forEach(p => {
            if (p.animate) p.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 300, easing: "cubic-bezier(.22,1,.36,1)" });
        });
    }
    if (profileTab === "edit") { renderAvatarPickerGrid(); renderBackdropCurrent(); }
    if (profileTab === "app") renderShareWidgetSwitch();
    if (profileTab === "awards") renderAchievementsList();
}
function setProfileTab(tab, opts = {}) {
    if (!PROFILE_TABS.includes(tab)) return;
    profileTab = tab;
    const page = document.getElementById("settingsModal");
    const onPage = page && page.classList.contains("active");
    if (!onPage) { profileTabAsked = true; showPage("settings"); profileTabAsked = false; applyProfileTab(); return; }
    applyProfileTab();
    // When you've scrolled down past the buttons, bring the buttons back into
    // view so the tab you picked starts right under them.
    const bar = page.querySelector(".sv-top-actions");
    if (bar && (opts.scroll || bar.getBoundingClientRect().top < 0)) {
        const y = Math.max(0, bar.getBoundingClientRect().top + window.scrollY - 24);
        window.scrollTo({ top: y, behavior: "smooth" });
    }
}
function openAvatarPicker() { setProfileTab("edit"); }
// Kept for older callers: Edit profile is a tab now, so there is nothing to close.
function closeAvatarPicker() {}

async function selectAvatar(avatarId) {
    if (!state.profiles || !state.profiles[0]) return;
    if (!isValidAvatarId(avatarId)) return;
    // saveUserProfile() resolves to false (never throws) on a failed
    // Firestore write, so the previous version here always optimistically
    // closed the picker and moved on even when nothing was actually saved -
    // the change would then silently revert on the next reload with no
    // indication anything went wrong. Roll back and surface the failure
    // instead.
    const previousAvatarId = state.profiles[0].avatarId;
    state.profiles[0].avatarId = avatarId;
    const saved = await saveUserProfile();
    if (!saved) {
        state.profiles[0].avatarId = previousAvatarId;
        showErrorToast("Couldn't save your avatar. Please try again.");
        return;
    }
    updateHomeUI();
    renderAvatarPickerGrid();
    schedulePublicProfileSync(300);
}

/* =========================================================
   ACHIEVEMENTS
   Computed client-side from state.library every time refreshActivePage()
   runs (see checkAchievements()) rather than tracked as their own synced
   Firestore records - everything they need (watched flags, dates,
   rewatchCount) is data the app is already holding in memory, so this
   costs nothing extra against Firestore's free-tier read/write quota.
   Only the small unlockedAchievements ID array on the profile is written,
   so a milestone doesn't re-trigger its unlock toast on every reload.

   One flat list - everyone can unlock every achievement here, no tiers.

   Each entry's `icon` is the inner content of a standard 24x24 stroke
   icon (see renderAchievementsList) - grouped so entries about the same
   kind of thing share a shape (every movie-count milestone reuses
   ICON_FILM, every streak reuses ICON_FLAME, etc.), while genuinely
   different achievements get a shape that actually fits what they're
   about, rather than one identical medal icon for all of them.
========================================================= */
const ICON_FILM = '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18"/><path d="M17 3v18"/><path d="M3 7.5h4"/><path d="M17 7.5h4"/><path d="M3 12h18"/><path d="M3 16.5h4"/><path d="M17 16.5h4"/>';
const ICON_TV = '<rect x="2" y="7" width="20" height="15" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/>';
const ICON_FLAME = '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>';
const ICON_REPEAT = '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>';
const ICON_PLAY = '<circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8"/>';
const ICON_SHUFFLE = '<path d="m18 14 4 4-4 4"/><path d="m18 2 4 4-4 4"/><path d="M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22"/><path d="M2 6h1.972a4 4 0 0 1 3.6 2.2"/><path d="M22 18h-6.041a4 4 0 0 1-3.3-1.7l-.359-.5"/>';
const ICON_MOON = '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>';
const ICON_LIBRARY = '<path d="m16 6 4 14"/><path d="M12 6v14"/><path d="M8 8v12"/><path d="M4 4v16"/>';
const ICON_LAYERS = '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>';
const ICON_CHECK = '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>';
const ICON_ZAP = '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>';
const ICON_TIMER = '<line x1="10" y1="2" x2="14" y2="2"/><line x1="12" y1="14" x2="15" y2="11"/><circle cx="12" cy="14" r="8"/>';
const ICON_ROWS = '<rect x="3" y="3" width="18" height="4" rx="1"/><rect x="3" y="10" width="18" height="4" rx="1"/><rect x="3" y="17" width="18" height="4" rx="1"/>';
const ICON_UNDO = '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11"/>';

const ACHIEVEMENTS = [
    { id: 'movies_10', title: '10 movies watched', description: 'Watch 10 movies.', icon: ICON_FILM, check: (s) => s.moviesWatched >= 10 },
    { id: 'movies_50', title: '50 movies watched', description: 'Watch 50 movies.', icon: ICON_FILM, check: (s) => s.moviesWatched >= 50 },
    { id: 'movies_100', title: '100 movies watched', description: 'Watch 100 movies.', icon: ICON_FILM, check: (s) => s.moviesWatched >= 100 },
    { id: 'movies_500', title: '500 movies watched', description: 'Watch 500 movies.', icon: ICON_FILM, check: (s) => s.moviesWatched >= 500 },
    { id: 'shows_10', title: '10 shows completed', description: 'Finish watching 10 shows.', icon: ICON_TV, check: (s) => s.showsCompleted >= 10 },
    { id: 'shows_50', title: '50 shows completed', description: 'Finish watching 50 shows.', icon: ICON_TV, check: (s) => s.showsCompleted >= 50 },
    { id: 'shows_100', title: '100 shows completed', description: 'Finish watching 100 shows.', icon: ICON_TV, check: (s) => s.showsCompleted >= 100 },
    { id: 'episodes_100', title: '100 episodes watched', description: 'Watch 100 episodes, across any shows.', icon: ICON_PLAY, check: (s) => s.totalEpisodesWatched >= 100 },
    { id: 'episodes_500', title: '500 episodes watched', description: 'Watch 500 episodes, across any shows.', icon: ICON_PLAY, check: (s) => s.totalEpisodesWatched >= 500 },
    { id: 'streak_7', title: '7-day streak', description: 'Watch something 7 days in a row.', icon: ICON_FLAME, check: (s) => s.longestStreak >= 7 },
    { id: 'streak_30', title: '30-day streak', description: 'Watch something 30 days in a row.', icon: ICON_FLAME, check: (s) => s.longestStreak >= 30 },
    { id: 'first_rewatch', title: 'First rewatch', description: 'Log your first rewatch.', icon: ICON_REPEAT, check: (s) => s.totalRewatches >= 1 },
    { id: 'rewatch_regular', title: 'Rewatch regular', description: 'Log 10 total rewatches.', icon: ICON_REPEAT, check: (s) => s.totalRewatches >= 10 },
    { id: 'season_rewatch', title: 'Rewatched a full season', description: 'Rewatch every episode in a full season at least once.', icon: ICON_LAYERS, check: (s) => s.rewatchedFullSeason },
    { id: 'well_rounded', title: 'Well-rounded viewer', description: 'Watch a movie and finish a whole show.', icon: ICON_SHUFFLE, check: (s) => s.wellRounded },
    { id: 'night_owl', title: 'Night owl', description: 'Watch something between midnight and 4 AM.', icon: ICON_MOON, check: (s) => s.nightOwlWatch },
    { id: 'collector_25', title: 'Collector', description: 'Have 25 movies or shows in your library at once.', icon: ICON_LIBRARY, check: (s) => s.libraryCollector },
    { id: 'cleared_watchlist', title: 'Cleared your watchlist', description: 'Watch everything currently in your library.', icon: ICON_CHECK, check: (s) => s.clearedWatchlist },
    { id: 'same_week_finish', title: 'Binge finisher', description: 'Finish a show within a week of starting it.', icon: ICON_ZAP, check: (s) => s.sameWeekFinish },
    { id: 'speed_run', title: 'Speed run', description: 'Finish a show within 48 hours of adding it to your library.', icon: ICON_TIMER, check: (s) => s.speedRunShow },
    { id: 'big_binge', title: 'Big binge', description: 'Finish a show with 20 or more episodes.', icon: ICON_ROWS, check: (s) => s.bigBinge },
    { id: 'comeback', title: 'The comeback', description: 'Return to watching after a break of 30 days or more.', icon: ICON_UNDO, check: (s) => s.comebackAfterGap }
];

// Whether a run of consecutive watch-days is still "live" right now -
// distinct from computeAchievementStats()'s longestStreak, which is an
// all-time record that never resets even after the streak itself has
// long since broken. This is the Home tab's "Current Streak" stat
// instead - 0 the moment a day gets missed, same UTC-calendar-day
// slicing as watchedAt/lastWatchedAt use everywhere else (see
// setEpisodeWatched, computeAchievementStats' longestStreak) so this
// and the streak achievement always agree on where a day boundary
// falls.
function getCurrentWatchStreak(watchedDates) {
    if (!watchedDates || watchedDates.size === 0) return 0;

    const sortedDates = [...watchedDates].sort();
    const mostRecent = sortedDates[sortedDates.length - 1];
    const todayStr = new Date().toISOString().slice(0, 10);
    const dayGap = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);

    // Nothing watched today or yesterday - the streak is broken, not
    // just "old".
    if (dayGap(mostRecent, todayStr) > 1) return 0;

    let streak = 1;
    for (let i = sortedDates.length - 1; i > 0; i--) {
        if (dayGap(sortedDates[i - 1], sortedDates[i]) === 1) {
            streak++;
        } else {
            break;
        }
    }
    return streak;
}

// True if this stored watched/rewatch timestamp (watchedAt/lastWatchedAt,
// stored as a UTC ISO string via new Date().toISOString()) falls between
// local midnight and 4 AM for whoever's evaluating it right now - the
// same "read a UTC timestamp in the viewer's own local time" approach
// used everywhere else timestamps like this are displayed.
function isNightOwlHour(isoTimestamp) {
    const hour = new Date(isoTimestamp).getHours();
    return hour >= 0 && hour < 4;
}

function computeAchievementStats() {
    let moviesWatched = 0;
    let showsCompleted = 0;
    let totalRewatches = 0;
    let rewatchedFullSeason = false;
    let sameWeekFinish = false;
    let clearedWatchlist = true;
    let anyItems = false;
    let totalEpisodesWatched = 0;
    let nightOwlWatch = false;
    let speedRunShow = false;
    let bigBinge = false;
    const watchedDates = new Set();

    state.library.forEach(item => {
        if (item.type === 'movie') {
            anyItems = true;
            if (item.watched) {
                moviesWatched++;
                totalRewatches += (item.rewatchCount || 0);
                if (item.lastWatchedAt) {
                    watchedDates.add(item.lastWatchedAt.slice(0, 10));
                    if (isNightOwlHour(item.lastWatchedAt)) nightOwlWatch = true;
                }
            } else {
                clearedWatchlist = false;
            }
        } else if (item.episodes && item.episodes.length > 0) {
            anyItems = true;
            const releasedEps = getAvailableEpisodes(item);
            const watchedEps = releasedEps.filter(ep => ep.watched);
            totalEpisodesWatched += watchedEps.length;
            if (releasedEps.length > 0 && watchedEps.length === releasedEps.length) {
                showsCompleted++;
                const timestamps = watchedEps.filter(ep => ep.watchedAt).map(ep => new Date(ep.watchedAt).getTime());
                if (timestamps.length > 1 && (Math.max(...timestamps) - Math.min(...timestamps)) <= 7 * 24 * 60 * 60 * 1000) {
                    sameWeekFinish = true;
                }
                // A long-running show finished in full - 20 is comfortably
                // more than a typical single season (usually 8-13
                // episodes), so this means multiple seasons or a long one,
                // not just "watched one normal-length season".
                if (releasedEps.length >= 20) bigBinge = true;
                // Every released episode watched within 48 hours of the
                // show being added - catches someone who added an already-
                // finished show and binged the whole backlog fast, not
                // just someone who's been slowly watching a new one as it
                // airs (which would spread watchedAt timestamps out over
                // the show's real release schedule instead).
                if (item.addedAt && timestamps.length > 0) {
                    const addedMs = new Date(item.addedAt).getTime();
                    if (Math.max(...timestamps) - addedMs <= 48 * 60 * 60 * 1000) speedRunShow = true;
                }
            }
            if (watchedEps.length < releasedEps.length) clearedWatchlist = false;

            item.episodes.forEach(ep => {
                if (ep.watched) {
                    totalRewatches += (ep.rewatchCount || 0);
                    if (ep.watchedAt) {
                        watchedDates.add(ep.watchedAt.slice(0, 10));
                        if (isNightOwlHour(ep.watchedAt)) nightOwlWatch = true;
                    }
                }
            });

            // Only released episodes count toward "a full season rewatched" -
            // using item.episodes directly here would wrongly require an
            // unaired future episode to also be rewatched before this could
            // ever unlock for a season with one still pending.
            const seasons = [...new Set(releasedEps.map(ep => ep.season))];
            seasons.forEach(s => {
                const seasonEps = releasedEps.filter(ep => ep.season === s);
                if (seasonEps.length > 0 && seasonEps.every(ep => (ep.rewatchCount || 0) > 0)) rewatchedFullSeason = true;
            });
        }
    });

    if (!anyItems) clearedWatchlist = false;

    // Longest streak = longest run of consecutive calendar days with at
    // least one watch/rewatch logged, from the set of distinct dates above.
    // The same pass also flags a "comeback": a 30+ day gap somewhere in
    // the watch history followed by picking it back up again, rather than
    // someone who's simply never gone quiet for that long.
    const sortedDates = [...watchedDates].sort();
    let longestStreak = 0, currentStreak = 0, prevDate = null, comebackAfterGap = false;
    sortedDates.forEach(dateStr => {
        const d = new Date(dateStr + 'T00:00:00Z');
        if (prevDate) {
            const gapDays = Math.round((d - prevDate) / 86400000);
            if (gapDays === 1) {
                currentStreak++;
            } else {
                if (gapDays >= 30) comebackAfterGap = true;
                currentStreak = 1;
            }
        } else {
            currentStreak = 1;
        }
        longestStreak = Math.max(longestStreak, currentStreak);
        prevDate = d;
    });

    const wellRounded = moviesWatched >= 1 && showsCompleted >= 1;
    const libraryCollector = state.library.length >= 25;

    return {
        moviesWatched, showsCompleted, totalRewatches, longestStreak,
        rewatchedFullSeason, clearedWatchlist, sameWeekFinish,
        totalEpisodesWatched, nightOwlWatch, wellRounded, libraryCollector,
        speedRunShow, bigBinge, comebackAfterGap
    };
}

// Called from refreshActivePage() after any watched/rewatch-changing
// action - but refreshActivePage() itself fires from ~24 different call
// sites across the app (far more than just watch-state changes), so this
// needed two guards to avoid re-scanning the whole library on every single
// UI update:
//   1. Once every currently-active achievement is already unlocked,
//      there's nothing left to check - skip immediately, no scan at all.
//   2. Otherwise, debounce the actual scan so a burst of refreshActivePage()
//      calls (e.g. several state updates in quick succession) collapses
//      into one computeAchievementStats() pass instead of running it once
//      per call, which was blocking the main thread often enough to read
//      as general app lag.
let achievementsCheckTimer = null;

function checkAchievements() {
    if (!state.profiles || !state.profiles[0]) return;
    clearTimeout(achievementsCheckTimer);
    achievementsCheckTimer = setTimeout(runAchievementsCheck, 400);
}

// Bidirectional: an achievement can be revoked, not just earned. If someone
// accidentally logs a rewatch (unlocking "First Rewatch") and then removes
// it, the achievement should stop being true, same as it never happened -
// achievements reflect current state, not a one-way ratchet.
function runAchievementsCheck() {
    if (!state.profiles || !state.profiles[0]) return;
    const profile = state.profiles[0];
    if (!profile.unlockedAchievements) profile.unlockedAchievements = [];
    const stats = computeAchievementStats();

    let changed = false;
    ACHIEVEMENTS.forEach(ach => {
        const isUnlocked = profile.unlockedAchievements.includes(ach.id);
        const meetsCondition = ach.check(stats);

        if (!isUnlocked && meetsCondition) {
            profile.unlockedAchievements.push(ach.id);
            changed = true;
        } else if (isUnlocked && !meetsCondition) {
            // Revoked quietly - losing an achievement isn't a moment worth
            // interrupting someone for, unlike earning one (which is also
            // silent now - see the removed showAchievementToast, no in-app
            // notification exists anymore for either direction).
            profile.unlockedAchievements = profile.unlockedAchievements.filter(id => id !== ach.id);
            changed = true;
        }
    });

    if (changed) {
        saveUserProfile();
    }
    // Moved outside the `if (changed)` guard - the bug reported ("shows no
    // achievements until you open the Achievements screen") happened
    // precisely because this only ran when something changed THIS
    // specific check. On a normal app reload, achievements already
    // unlocked in an earlier session still meet their condition and
    // aren't newly unlocked OR revoked - nothing "changes" - so this
    // never ran at all, leaving the Settings row on whatever blank/zero
    // default was in the HTML until renderAchievementsList() (a totally
    // separate function, only called when the modal itself opens)
    // happened to populate it. Running this every time regardless of
    // `changed` is what makes it reflect the real current state on
    // first load, not just after something newly happens.
    updateAchievementsRowSub();
}

// Shared by runAchievementsCheck (background unlocks/revokes, modal not
// necessarily open) and renderAchievementsList (modal open) so both stay
// in sync from one place rather than duplicating this line.
function updateAchievementsRowSub() {
    const rowSub = document.getElementById('achievementsRowSub');
    if (!rowSub) return;
    const profile = state.profiles && state.profiles[0] ? state.profiles[0] : null;
    const count = profile && profile.unlockedAchievements ? profile.unlockedAchievements.length : 0;
    rowSub.textContent = `${count} unlocked`;
}

function renderAchievementsList() {
    const container = document.getElementById('achievementsList');
    if (!container) return;
    const profile = state.profiles && state.profiles[0] ? state.profiles[0] : null;
    const unlocked = profile && profile.unlockedAchievements ? profile.unlockedAchievements : [];

    // Unlocked first, then locked - each group keeping ACHIEVEMENTS' own
    // order internally (so the movie/show/episode tiers still read as
    // ascending ladders rather than being shuffled). Rendered in
    // definition order, the list opened on four consecutive locked movie
    // tiers, so the first screenful was entirely things NOT achieved -
    // which reads as a to-do list rather than a record of what you've
    // done. sort() is stable in every engine this targets, so equal
    // entries keep their relative positions.
    const ordered = [...ACHIEVEMENTS].sort((a, b) => {
        const aUnlocked = unlocked.includes(a.id) ? 0 : 1;
        const bUnlocked = unlocked.includes(b.id) ? 0 : 1;
        return aUnlocked - bUnlocked;
    });

    const total = ACHIEVEMENTS.length;
    const got = ACHIEVEMENTS.filter(a => unlocked.includes(a.id)).length;
    const pct = total ? Math.round(got / total * 100) : 0;
    container.innerHTML = `
        <div class="ach-summary">
            <div class="ach-summary-count"><strong>${got}</strong> of ${total} unlocked</div>
            <div class="ach-summary-track"><div style="width:${pct}%"></div></div>
        </div>
    ` + ordered.map(ach => {
        const isUnlocked = unlocked.includes(ach.id);
        return `
            <div class="flat-row ach-row ${isUnlocked ? 'unlocked' : 'locked'}">
                <div class="settings-row-icon ach-icon">
                    <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ach.icon}</svg>
                </div>
                <div class="settings-row-text">
                    <div class="settings-row-title">${escapeHTML(ach.title)}</div>
                    <div class="settings-row-sub">${escapeHTML(ach.description)}</div>
                </div>
                <span class="ach-state">${isUnlocked ? 'Unlocked' : 'Locked'}</span>
            </div>
        `;
    }).join('');

    updateAchievementsRowSub();
}

function openAchievementsModal() { setProfileTab("awards"); }
// Kept for older callers: Awards is a Profile tab now.
function closeAchievementsModal() {}

/* =========================================================
   LIBRARY DISPLAY PREFERENCES (show/hide Finished & Stopped)
   Same device-level storage pattern as notification preferences and
   the theme setting - purely a display filter on the TV Library's
   category blocks (see renderLibrarySection), never touches the
   underlying watched/stopped data itself.
========================================================= */
const LIBRARY_VISIBILITY_KEY = "novawatch-libraryVisibility";
const DEFAULT_LIBRARY_VISIBILITY = { showFinished: true, showStopped: true, showUnwatched: true };

function getLibraryVisibilityPrefs() {
    // v1.0.19: Library display setting removed - every group always shows.
    try { localStorage.removeItem(LIBRARY_VISIBILITY_KEY); } catch (e) {}
    return { ...DEFAULT_LIBRARY_VISIBILITY };
}

function setLibraryVisibilityPref(key, value) {
    const prefs = getLibraryVisibilityPrefs();
    prefs[key] = value;
    try {
        localStorage.setItem(LIBRARY_VISIBILITY_KEY, JSON.stringify(prefs));
    } catch (e) {
        // Non-fatal - worst case the preference doesn't stick this session.
    }
    renderLibraryDisplayModal();
    // Re-render the TV Library immediately if it's the active page, so
    // toggling this actually shows/hides the category right away instead
    // of waiting for the next unrelated refresh.
    if (document.getElementById("libraryPage").classList.contains("active")) {
        renderLibrarySection();
    }
}

const LIBRARY_VISIBILITY_CATEGORIES = [
    { key: 'showFinished', title: 'Finished', sub: 'Shows that have ended or been cancelled.' },
    { key: 'showUnwatched', title: 'Unwatched', sub: 'Shows you haven\'t started watching yet.' },
    { key: 'showStopped', title: 'Stopped watching', sub: 'Shows you\'ve chosen to stop watching.' }
];

function renderLibraryDisplayModal() {
    try { if (document.getElementById('settingsLibDisplaySub')) renderSettingsExtras(); } catch (e) {}
    const container = document.getElementById('libraryDisplayList');
    if (!container) return;
    const prefs = getLibraryVisibilityPrefs();

    container.innerHTML = LIBRARY_VISIBILITY_CATEGORIES.map(cat => {
        const isOn = !!prefs[cat.key];
        // Same on/off pill classes as Notification Types and the
        // notification-permission button - see
        // .hero-pill-btn.pill-on/.pill-off in app.css.
        return `
            <div class="flat-row">
                <div class="settings-row-text">
                    <div class="settings-row-title">${escapeHTML(cat.title)}</div>
                    <div class="settings-row-sub">${escapeHTML(cat.sub)}</div>
                </div>
                <button class="nv-switch ${isOn ? 'on' : ''}" role="switch" aria-checked="${isOn}" aria-label="${escapeHTML(cat.title)}" onclick="setLibraryVisibilityPref('${cat.key}', ${!isOn})"><span></span></button>
            </div>
        `;
    }).join('');
}

function openLibraryDisplayModal() {
    const modal = document.getElementById('libraryDisplayModal');
    renderLibraryDisplayModal();
    if (modal.classList.contains('open')) return;
    modal.classList.add('open');
    lockBodyScroll('libraryDisplayModal');
}

function closeLibraryDisplayModal() {
    document.getElementById('libraryDisplayModal').classList.remove('open');
    unlockBodyScroll('libraryDisplayModal');
}

function closeLibraryDisplayModalOutside(event) {
    if (event.target.id === 'libraryDisplayModal') closeLibraryDisplayModal();
}

// True once the signed-in user's library has been fetched at least once
// this session - lets Home/Library tell "genuinely empty" apart from
// "still loading" and show a skeleton instead of a misleading empty
// state (e.g. "You're All Caught Up") while the initial fetch is in
// flight. Reset to false on sign-out.
let libraryLoaded = false;

let currentItem = null;
let currentEpisode = null;
let rewatchPopupEpId = null;
let selectedSeason = 1;
// Set right before a fresh modal open so the episode list scrolls straight
// to the next-up episode once, without re-scrolling on every later
// re-render (season switches, watched toggles, background TMDB refreshes).
let scrollToNextEpisodeOnRender = false;
let currentSearchType = 'tv';
let currentAuthMode = 'signin';
let currentLibraryView = 'tv';
let searchDebounceTimer = null;
let libSearchDebounceTimers = {};

/* =========================================================
   NOTIFICATIONS SYSTEM
   OneSignal is the only notification delivery mechanism in the app now -
   real push, delivered by OneSignal's own infrastructure, reaching a
   device even when the app/browser is fully closed. There is no
   separate client-side "while the tab is open" notification path
   anymore (there used to be one - it fired notifications locally via
   the Notification API while the app was open or recently
   backgrounded, entirely separate from OneSignal - removed in favor of
   OneSignal being the single source of truth for both delivery and
   scheduling, rather than two parallel systems that could disagree or
   double-notify).
========================================================= */
/* =========================================================
   ONESIGNAL (real push notifications, even when the app is fully closed)
   This only handles the DEVICE side (subscribing, and tying this device
   to the signed-in account via OneSignal's "external ID" so a server
   can target it). It does NOT decide what to send or when - that's a
   separate, small scheduled server-side job (not part of this client
   code, since a browser tab can't run on a schedule while closed - see
   the accompanying server script) that reads each account's library and
   timezone (synced via saveUserProfile) and calls OneSignal's REST API.

   Every function here checks isOneSignalConfigured() first. Until
   ONESIGNAL_APP_ID is set to a real value, subscribing simply does
   nothing - there is no fallback notification path anymore, so no
   notifications of any kind go out until this is configured.
========================================================= */
// Replace with the real App ID from OneSignal's dashboard (Settings ->
// Keys & IDs) once the account exists.
const ONESIGNAL_APP_ID = "754197a4-aa86-4c1a-bde1-f287f98547a5";

function isOneSignalConfigured() {
    return !!ONESIGNAL_APP_ID && ONESIGNAL_APP_ID !== "YOUR_ONESIGNAL_APP_ID";
}

// OneSignal's own queuing mechanism - the SDK script tag loads with
// `defer`, so window.OneSignal isn't guaranteed to exist yet wherever
// this is called from. Every OneSignal call in this app goes through
// this same queue rather than assuming window.OneSignal is ready.
function withOneSignal(callback) {
    if (!isOneSignalConfigured()) return;
    window.OneSignalDeferred = window.OneSignalDeferred || [];
    window.OneSignalDeferred.push(callback);
}

function initOneSignal() {
    withOneSignal(async (OneSignal) => {
        await OneSignal.init({ appId: ONESIGNAL_APP_ID });

        // Keeps the "Stay in the loop" button (checkNotificationPermissionState)
        // in sync with OneSignal's own subscription state, since that's
        // the real source of truth for whether push can reach this
        // device once OneSignal is configured.
        OneSignal.User.PushSubscription.addEventListener("change", () => {
            checkNotificationPermissionState();
            syncNotificationsEnabledFlag();
        });

        // If someone's already signed in by the time this finishes
        // initializing (e.g. a fast reload), tie this device to their
        // account right away rather than waiting for the next sign-in.
        if (auth && auth.currentUser) oneSignalLogin(auth.currentUser.uid);
    });
}

/* =========================================================
   NOTIFICATION SUBSCRIPTION MIRROR
   OneSignal is the real source of truth for whether push can reach a
   device - but only OneSignal knows it, and the nightly server job
   (send-release-notifications.js) runs against Firestore, not OneSignal.
   Without a copy of that state in Firestore, that job has no way to tell
   a subscribed account from an unsubscribed one, so it had to read EVERY
   account's ENTIRE library on every run just to find the few that might
   need a push.

   That is the single biggest scaling cost in the whole project: at a
   ~120-item library it's ~120 document reads per account per run, twice
   daily, which exhausts Firestore's free-tier 50k daily read quota at
   roughly 200 accounts - before anyone even opens the app. Mirroring the
   flag here turns that job from O(all accounts) into O(subscribed
   accounts), since it can skip the library read entirely for anyone
   who'd never be sent anything anyway.

   Deliberately best-effort and non-blocking: this is an optimisation
   hint for the server, never the thing that decides whether a push
   actually gets delivered (OneSignal still decides that on its own). A
   failure here costs an unnecessary library read on the next run, which
   is exactly the status quo before this existed - so it must never
   surface an error or block the real subscription flow.
========================================================= */
function syncNotificationsEnabledFlag() {
    if (!isOneSignalConfigured()) return;
    if (!auth || !auth.currentUser) return;
    if (!window.OneSignal || !window.OneSignal.User) return;

    let optedIn;
    try {
        optedIn = !!window.OneSignal.User.PushSubscription.optedIn;
    } catch (e) {
        return;
    }

    // Nothing changed - skip the write entirely rather than burning a
    // Firestore write on every subscription-state event (this listener
    // also fires on ordinary page loads, not just real opt-in changes).
    if (state.notificationsEnabled === optedIn) return;

    state.notificationsEnabled = optedIn;
    saveUserProfile().catch(() => {});
}

// Associates this device's push subscription with the signed-in
// person's Firebase uid (OneSignal's "external ID") - this is what lets
// the server-side push job target a specific NovaWatch account rather
// than just an anonymous device.
function oneSignalLogin(uid) {
    if (!uid) return;
    withOneSignal(async (OneSignal) => {
        try {
            await OneSignal.login(uid);
        } catch (e) {
            console.warn("OneSignal login failed:", e);
        }
    });
}

function oneSignalLogout() {
    withOneSignal(async (OneSignal) => {
        try {
            await OneSignal.logout();
        } catch (e) {
            console.warn("OneSignal logout failed:", e);
        }
    });
}

async function checkNotificationPermissionState() {
    const btn = document.getElementById("notificationBtn");
    if (!btn) return;

    // Same on/off pill classes as Notification Types and Library
    // Display - see .hero-pill-btn.pill-on/.pill-off/.pill-neutral in
    // app.css. "Unsupported" is neither on nor off (the device simply
    // can't), so it gets the neutral variant instead of red - red
    // should mean "you turned this off," not "this can't work here."
    btn.classList.remove("pill-on", "pill-off", "pill-neutral");

    if (!("Notification" in window)) {
        btn.textContent = "Unsupported";
        btn.classList.add("pill-neutral");
        btn.disabled = true;
        return;
    }

    // Once OneSignal is actually configured (see ONESIGNAL_APP_ID), its
    // own push-subscription state is the real source of truth - it's
    // what actually determines whether a real push can reach this
    // device, not just whether the browser's raw permission is granted.
    // Falls through to the plain Notification API check below until
    // then, or if this read fails for any reason.
    if (isOneSignalConfigured() && window.OneSignal && window.OneSignal.User) {
        try {
            if (window.OneSignal.User.PushSubscription.optedIn) {
                btn.textContent = "Enabled";
                btn.classList.add("pill-on");
                btn.disabled = true;
                return;
            }
        } catch (e) {
            // Fall through to the Notification API check below.
        }
    }

    if (Notification.permission === "granted") {
        btn.textContent = "Enabled";
        btn.classList.add("pill-on");
        btn.disabled = true;
    } else if (Notification.permission === "denied") {
        btn.textContent = "Blocked";
        btn.classList.add("pill-off");
        btn.disabled = true;
    } else {
        btn.textContent = "Enable";
        btn.disabled = false;
    }
}

// requestNotificationPermission() below drives both the browser's own
// permission prompt AND (once configured) OneSignal's push subscription -
// still needed even though this app no longer fires any notifications of
// its own locally. Actual notification delivery is entirely OneSignal's
// job now (see the ONESIGNAL block above and send-release-notifications.js) -
// nothing in this file calls the Notification API or
// registration.showNotification() directly anymore.
async function requestNotificationPermission() {
    if (!("Notification" in window)) {
        showErrorToast("Notifications not supported on this browser/device.");
        return;
    }
    try {
        if (isOneSignalConfigured() && window.OneSignal && window.OneSignal.Notifications) {
            // OneSignal's own requestPermission() drives the same native
            // browser prompt, then additionally registers the real push
            // subscription the server-side job needs to actually reach
            // this device - the plain Notification.requestPermission()
            // below only gets the prompt, nothing to deliver a closed-app
            // push through.
            await window.OneSignal.Notifications.requestPermission();
        } else {
            await Notification.requestPermission();
        }

        checkNotificationPermissionState();
        if (Notification.permission === "granted") {
            // No confirmation notification here on purpose - a notification
            // whose entire content is "you'll get notifications now" is
            // pure noise. The toast below is confirmation enough.
            showToast("Notifications enabled successfully!", "success");
        } else {
            showErrorToast("Notification permission denied.");
        }
    } catch (err) {
        console.error("Error requesting notification permission:", err);
        showErrorToast("Could not enable notifications.");
    }
}

/* =========================================================
   UTILITY HELPERS
========================================================= */
function escapeHTML(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// Requests a smaller TMDB image size for small on-screen thumbnails than
// the size actually stored on the item (poster/backdrop URLs are stored
// at w500/w780 because that same stored value is also used in bigger
// contexts, like the details modal's hero image). A ~126px-wide library
// grid card or an 80px-wide Continue Watching poster doesn't need
// anywhere near that much source resolution - this is a real bandwidth
// and decode-time saving, multiplied across every poster/still on screen
// at once in Library/Continue Watching/Upcoming/episode lists. Falls
// back to the URL unchanged for anything that isn't a recognizable TMDB
// image URL (a custom-picked poster could in principle point elsewhere).
function tmdbThumb(url, size) {
    if (!url) return url;
    return url.replace(/\/t\/p\/(w\d+|original)\//, `/t/p/${size}/`);
}

// Toast notifications, and later the in-app notifications log built to
// replace them, were both removed entirely - success/confirmation
// messages stay silent for good reason (they usually accompany a
// visible state change of their own already), so this stays a no-op
// for those specifically. showToast(msg, "error") call sites were all
// converted to showErrorToast(msg) below instead - the one category
// that genuinely needs to be visible, since a silent failure with zero
// feedback is a real problem, not a cosmetic one.
function showToast(message, type = null) {}

let errorToastTimer = null;

// The single, deliberately-reintroduced case toasts still cover -
// see the ERROR TOAST block in index.html/app.css for the rest of the
// reasoning (why this, why not success messages too, why it's
// positioned where it is). A new error replaces whatever's currently
// showing and resets the timer, rather than queueing multiple - errors
// are rare enough now (this only ever fires for the ~39 real failure
// paths across the app, not everything) that a simple single-slot
// toast is enough; a queue would be complexity this doesn't need.
function showErrorToast(message) {
    const toast = document.getElementById("errorToast");
    if (!toast) return;
    const msgEl = document.getElementById("errorToastMessage");
    if (msgEl) msgEl.textContent = message;
    toast.classList.add("show");
    clearTimeout(errorToastTimer);
    errorToastTimer = setTimeout(() => {
        toast.classList.remove("show");
    }, 4500);
}

function hideErrorToast() {
    const toast = document.getElementById("errorToast");
    if (toast) toast.classList.remove("show");
    clearTimeout(errorToastTimer);
}

/* =========================================================
   DORMANT SHOW NUDGE
   A TV show that's been sitting in the library, still incomplete, with
   zero activity in a long time - easy to lose track of entirely once
   it's not fresh in Continue Watching's "just aired" ordering anymore.
   Surfaced as one small dismissible card at the top of Continue
   Watching (see renderContinueWatching), not a toast - this isn't tied
   to an action that just happened the way a milestone is, so it needs
   its own quiet moment rather than piggybacking on one.
========================================================= */
const DORMANT_SHOW_THRESHOLD_MS = 60 * 24 * 60 * 60 * 1000; // 60 days

// The most recent moment this show was actually touched - the latest
// watchedAt among its episodes, or when it was added if nothing's been
// watched yet at all (added-but-never-started is exactly as dormant as
// started-then-abandoned, just with no watch to date from). null only
// if even addedAt is somehow missing.
function getLastShowActivity(show) {
    let latest = null;
    if (show.episodes) {
        show.episodes.forEach(ep => {
            if (!ep.watchedAt) return;
            const d = new Date(ep.watchedAt);
            if (!latest || d > latest) latest = d;
        });
    }
    if (!latest && show.addedAt) latest = new Date(show.addedAt);
    return latest;
}

// Dismissing "Still Watching" for a show only silences it for the rest
// of this session (a plain in-memory Set, nothing persisted) - it's a
// soft, low-stakes nudge, not a notification that demands a permanent
// decision, so it's fine for it to quietly resurface on a later visit
// if the show is still genuinely untouched by then.
const dormantNudgeDismissedThisSession = new Set();

// Picks at most one show to nudge about - the single most dormant one,
// not every qualifying show at once, so this never turns into a wall of
// "are you still watching" cards. Excludes anything already stopped
// (already dealt with) and anything fully watched (isTVUpToDate or
// isTVFinished - nothing left to be dormant about).
function getDormantShowToNudge() {
    const candidates = state.library.filter(show =>
        show.type !== 'movie' &&
        !show.isStopped &&
        !isTVUpToDate(show) &&
        !isTVFinished(show) &&
        !dormantNudgeDismissedThisSession.has(show.id)
    );

    let mostDormant = null;
    let oldestActivity = null;
    candidates.forEach(show => {
        const activity = getLastShowActivity(show);
        if (!activity) return;
        if (Date.now() - activity.getTime() < DORMANT_SHOW_THRESHOLD_MS) return;
        if (!oldestActivity || activity < oldestActivity) {
            oldestActivity = activity;
            mostDormant = show;
        }
    });
    return mostDormant;
}

function dismissDormantNudge(id) {
    dormantNudgeDismissedThisSession.add(id);
    renderContinueWatching(); try { renderHomeHeroArt(); } catch (e) {}
}

async function stopFromDormantNudge(id) {
    dormantNudgeDismissedThisSession.add(id);
    await markShowStoppedById(id);
}

function clearSearch(inputId) {
    const input = document.getElementById(inputId);
    if (!input) return;
    input.value = "";
    input.parentElement.classList.remove("has-text");
    if (inputId === "onlineSearchInput") {
        // A search typed just before clearing must not land afterwards.
        clearTimeout(searchDebounceTimer);
        peopleSearchToken++;
        const list = document.getElementById("searchResultsList");
        if (list) list.classList.remove("nv-searching");
        reloadDiscoverCategory();
    }
    if (inputId === "librarySearchInput") {
        clearTimeout(libSearchDebounceTimers.library);
        nvSearchTypedAt = performance.now();
        nvFlipSwap(document.getElementById("libraryCategories"), NV_LIB_SWAP, () => renderLibrarySection());
    }
    if (inputId === "regionSearchInput") filterRegionOptions("");
    if (inputId === "backdropSearchInput") onBackdropSearchInput("");
    if (inputId === "upcomingSearchInput") onUpcomingSearchInput("");
}

document.addEventListener("DOMContentLoaded", () => {
    // Absolute first thing, before theme sync or anything else - a pure
    // optimistic paint from whatever was cached last time, before
    // Firebase Auth has even had a chance to restore its own session,
    // let alone before Firestore responds. See CACHED IDENTITY SNAPSHOT
    // above for the full reasoning.
    restoreCachedIdentitySnapshot();
    bootFromCache();


    initOneSignal();

    const versionLabel = document.getElementById("appVersionLabel");
    if (versionLabel) versionLabel.textContent = `v${APP_VERSION}`;

    const searchInputs = ['onlineSearchInput', 'librarySearchInput', 'regionSearchInput'];
    
    searchInputs.forEach(id => {
        const input = document.getElementById(id);
        if (!input) return;

        input.addEventListener("input", (e) => {
            const val = e.target.value;
            if (val.trim().length > 0) {
                input.parentElement.classList.add("has-text");
            } else {
                input.parentElement.classList.remove("has-text");
            }
        });

        // Works around a still-current iOS Safari bug (WebKit #191204):
        // when the on-screen keyboard opens and the page has nothing
        // left to scroll (an empty search results list, a library with
        // only a few items, a short country list), iOS falls back to
        // scrolling the raw document instead of absorbing the keyboard's
        // own gesture internally - and while that fallback is active,
        // position:fixed elements briefly "unstick" and the text caret
        // gets computed against a desynced layout viewport, landing in
        // the wrong place. Not the same bug as the backdrop-filter-
        // related one already fixed on .search-box itself (that was a
        // compositing quirk, always reproducible); this one is content-
        // length dependent, which is exactly why it read as "not always"
        // wrong rather than consistently wrong. Giving the page guaranteed
        // extra scroll room only while a search field is actually
        // focused (see .keyboard-scroll-safety in app.css) means iOS
        // never needs that broken fallback in the first place, without
        // permanently changing how a short page's own scroll height
        // looks the rest of the time.
        input.addEventListener("focus", () => {
            document.body.classList.add("keyboard-scroll-safety");
        });
        input.addEventListener("blur", () => {
            document.body.classList.remove("keyboard-scroll-safety");
        });
    });

    // Enforces lowercase-only, [a-z0-9._] usernames live as the person
    // types, on both places a username is ever entered (signup's Join
    // form and the Choose Username screen) - see sanitizeUsernameInput().
    ['authUsername', 'chooseUsernameInput'].forEach(id => {
        const input = document.getElementById(id);
        if (!input) return;
        input.addEventListener("input", () => sanitizeUsernameInput(input));
    });

    // Live availability feedback for the Choose Username screen - see
    // wireUsernameAvailabilityCheck(). Registered after the sanitizer
    // above so it always reads the already-lowercased/filtered value.
    // Scoped to this screen only for now (not the Join form's username
    // field, which lacks a status slot of its own in its compact
    // two-column row) - the submit-time check there still applies.
    wireUsernameAvailabilityCheck('chooseUsernameInput', 'chooseUsernameStatus');

    // Filters the region picker's rows as you type - separate from the
    // has-text toggle above, which only handles the clear button's visibility.
    const regionSearchInput = document.getElementById("regionSearchInput");
    if (regionSearchInput) {
        regionSearchInput.addEventListener("input", (e) => {
            filterRegionOptions(e.target.value);
        });
    }

    // Restore the library's saved filter/sort before anything renders, so
    // the first paint already reflects the person's choice rather than
    // flashing defaults and then correcting itself.
    loadLibraryPrefs();
    initSearchPage();
    setAuthMode('signin');
    checkNotificationPermissionState();
    populateRegionOptions();

    // The installed PWA's manifest uses launch_handler.client_mode:
    // "navigate-existing" (see manifest.json) - reusing the already-open
    // window instead of opening a new one when the app icon is tapped
    // again. That's good (no duplicate windows), but it means normal
    // page-load logic never re-runs in that case: auth state hasn't
    // changed, so onAuthStateChanged/proceedToApp - the thing that
    // otherwise puts the app on Home - never fires either, leaving
    // whichever tab was open before still showing. The Launch Handler
    // API's launchQueue exists specifically for this: its consumer
    // fires on every launch, including a reused-window one, so this is
    // what actually makes "opening NovaWatch always lands on Home" true
    // for an already-running installed app, not just a fresh load.
    if ("launchQueue" in window) {
        window.launchQueue.setConsumer(() => {
            showPage("home");
        });
    }

    // Catches the moment something crosses into "released" for anyone who
    // leaves the app open across it, without needing a network call -
    // isReleased() is now an exact timestamp check (see above), so this
    // re-renders whichever tab is open so Upcoming/Continue Watching/Home
    // actually reflect the change within this window instead of staying
    // stale until the next navigation or data sync happens to touch them.
    // Only a display refresh now - notification delivery is entirely
    // OneSignal's job (see the ONESIGNAL block above), not something this
    // client-side timer triggers anymore.
    setInterval(() => {
        refreshActivePage();
    }, 5 * 60 * 1000);

    // Automatic background TMDB sync: keeps every library item's metadata
    // current without the user ever having to refresh, remove, or re-add
    // anything. Runs periodically while the app is open, and again whenever
    // the user returns to a backgrounded tab if it's been a while.
    setInterval(() => {
        if (auth && auth.currentUser) {
            checkLibraryForUpdates();
        }
    }, AUTO_SYNC_INTERVAL_MS);

    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;

        // Runs immediately on every return-to-foreground, regardless of
        // how long the tab was backgrounded - cheap and local-only (no
        // network), and mobile browsers throttle setInterval heavily once
        // a tab is backgrounded, so the 5-minute timer above can't be
        // trusted alone to keep Upcoming/Continue Watching/Home current
        // for something that released while this tab was out of view.
        refreshActivePage();

        if (!auth || !auth.currentUser) return;

        const last = getLastLibraryCheck();
        const staleEnough = !last || (now() - last) > AUTO_SYNC_INTERVAL_MS;
        if (staleEnough) {
            checkLibraryForUpdates();
        }
    });
});

/* =========================================================
   DATE HELPERS
========================================================= */
function now() {
    return new Date();
}

// Local time, not UTC - this is purely a warm "how the day is going" cue
// on Home, not tied to any tracked/stored data (unlike the UTC-based
// release-date logic below), so using the device's own clock is correct.
function getTimeOfDayGreeting() {
    const hour = new Date().getHours();
    if (hour < 5) return "Good Night";
    if (hour < 12) return "Good Morning";
    if (hour < 18) return "Good Afternoon";
    return "Good Evening";
}

// TMDB only ever gives us a calendar date (e.g. "2026-08-15"), never a real
// release time. We parse/store that as UTC midnight, so all date logic below
// reads it back out by its UTC calendar components rather than letting the
// browser reinterpret it in the viewer's local timezone (which used to shift
// the displayed day earlier/later depending on where the user is).
function getDateOnlyParts(value) {
    const d = new Date(value);
    // Local (not UTC) calendar day - this must match the reference frame
    // getLocalTodayParts() below uses, since daysUntil() compares the
    // two directly. Extracting the UTC day here while comparing against
    // a local "today" was a real bug: for any timezone ahead of UTC (a
    // release at, say, 2pm UTC is already the next calendar day in a
    // timezone like SAST or NZST), the countdown could be off by a full
    // day - the same category of "different reference frames silently
    // disagreeing" bug as formatDateWithReleaseTime() used to have.
    return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
}

function getLocalTodayParts() {
    const n = now();
    return { y: n.getFullYear(), m: n.getMonth(), d: n.getDate() };
}

// Whole calendar days between a stored release date and the viewer's local
// "today" - used for the countdown display ("Tomorrow", "In 3 days") only.
// Deliberately NOT what gates whether something is actually released (see
// isReleased() below, which does an exact timestamp check instead) - this
// is allowed to be an approximation since a friendly countdown doesn't
// need hour-level precision the way "is it actually out yet" does.
function daysUntil(date) {
    const r = getDateOnlyParts(date);
    const releaseLocalMidnight = new Date(r.y, r.m, r.d);
    const t = getLocalTodayParts();
    const todayLocalMidnight = new Date(t.y, t.m, t.d);
    return Math.round((releaseLocalMidnight.getTime() - todayLocalMidnight.getTime()) / 86400000);
}

// The actual release gate - true once the real release instant (00:00
// Pacific time on the release date, per getPacificMidnightUTC/
// tmdbDateToISO above) has passed for THIS viewer, in their own
// timezone. This used to just compare calendar days in the viewer's
// local time, which meant something could show as "released" as much as
// a full day before it had actually dropped anywhere for anyone east of
// Pacific time (or, less obviously, still show as unreleased for a
// while after it actually had for anyone west of it) - an exact instant
// comparison is correct for every timezone at once, not tied to
// whichever one happens to be closest to Pacific.
function isReleased(date) {
    if (!date) return true;
    return Date.now() >= new Date(date).getTime();
}

// TMDB gives date-only strings (e.g. "2026-08-14"), which JS would
// otherwise parse as UTC midnight - not when content actually becomes
// available. Generalized so it can anchor to any wall-clock time in any
// IANA timezone on a given date (see getPacificMidnightUTC/
// getBroadcastPrimetimeUTC below, which are just this called with
// specific arguments) - DST-aware via Intl's own timezone database
// rather than this hardcoding an offset or guessing at DST date ranges.
function getTimezoneAnchorUTC(dateStr, timeZone, hour, minute, fallbackOffsetHours) {
    const [year, month, day] = dateStr.split('-').map(Number);

    // Formatted at noon UTC on the target date (not the anchor time
    // itself) specifically to stay safely clear of the DST transition
    // instant, which lands in the very early morning local time - using
    // noon avoids ever landing exactly on that boundary and reading the
    // wrong side of it.
    const referenceInstant = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    const offsetPart = new Intl.DateTimeFormat("en-US", {
        timeZone,
        timeZoneName: "longOffset"
    }).formatToParts(referenceInstant).find(p => p.type === "timeZoneName");

    // Falls back to a fixed standard-time (non-DST) offset if the browser
    // doesn't support "longOffset" (older WebKit) or the parse ever comes
    // back in an unexpected shape - wrong for roughly half the year (DST
    // season) but still a real anchor in the right timezone, not an
    // unrelated fixed UTC time.
    let offsetHours = fallbackOffsetHours;
    const match = offsetPart && offsetPart.value.match(/GMT([+-])(\d{2}):(\d{2})/);
    if (match) {
        const sign = match[1] === "-" ? -1 : 1;
        offsetHours = sign * (parseInt(match[2], 10) + parseInt(match[3], 10) / 60);
    }

    // A wall-clock time in a timezone at UTC offset X corresponds to
    // (that time - X) in UTC - e.g. Pacific at UTC-8 means 00:00 PT =
    // 08:00 UTC; Eastern at UTC-4 means 20:00 ET = 00:00 UTC next day.
    return Date.UTC(year, month - 1, day, hour, minute, 0) - offsetHours * 3600000;
}

// DST-aware, since a broadcast station's schedule grid IS tied to real
// civil clock time).
// The real-world convention movies use: everything drops at once, at
// midnight in the civil America/Los_Angeles timezone - genuinely
// DST-aware (Netflix's own stated policy for streaming releases is
// "12:01 AM Pacific Time", meaning the actual civil Pacific clock, which
// shifts between PST/UTC-8 in winter and PDT/UTC-7 in summer, exactly
// like every other Pacific-time civil clock does).
function getPacificMidnightUTC(dateStr) {
    return getTimezoneAnchorUTC(dateStr, "America/Los_Angeles", 0, 0, -8);
}

// Anchors a movie's release date - always the streaming/midnight-Pacific
// convention, movies have no broadcast/cable concept. Also reused below
// (see getEpisodeReleaseDate) as the streaming-default anchor for TV
// episodes that aren't on a real broadcast/cable schedule.
function tmdbDateToISO(dateStr) {
    if (!dateStr) return null;
    return new Date(getPacificMidnightUTC(dateStr)).toISOString();
}

/* =========================================================
   TV EPISODE RELEASE TIMING
   Real per-episode release instants, timezone-correct for every viewer.
   TV episode timing was fully removed at one point (a long saga: real
   TVmaze-sourced airtimes -> repeated validation tightening as new edge
   cases kept surfacing -> pure TMDB-date+convention math -> a manual
   correction feature -> two abandoned admin-correction systems -> full
   removal). Brought back deliberately differently this time: rather
   than trying to force one computed formula to cover every show, this
   splits by what TVmaze itself says it actually knows -

     - A show TVmaze lists under a real `network` (broadcast/cable) has
       a genuinely reliable, network-announced local airtime - used
       as-is (see buildBroadcastTimingMap).
     - Everything else (a TVmaze `webChannel` entry, or no TVmaze match
       at all) falls back to the same midnight-Pacific streaming
       convention movies already use. TVmaze itself does NOT store a
       trustworthy per-episode time for global streaming shows (their
       own API returns a fixed noon-UTC placeholder for those) - so
       there's nothing worth reading from TVmaze for that case, and
       midnight Pacific is the latest time in the range real streaming
       platforms actually use (official Netflix/Disney+ policy; most
       others release earlier in the evening PT). That means this can
       under-promise (show "not released yet" for a few extra hours on
       an early-release platform) but never over-promise (claim
       something's out before it verifiably is, anywhere).

   Only the calendar DATE this produces is meant to be trusted per
   viewer timezone - not treated as a promise of the exact hour.
========================================================= */
const TVMAZE_API_BASE = "https://api.tvmaze.com";

// Resolves a show's TVmaze record (with its full embedded episode list),
// caching the result on the item itself (`tvmazeId`) so a show only ever
// gets searched for once. `undefined` = never attempted, `null` =
// attempted and not found (or TVmaze unreachable) - both simply mean
// this show stays on the streaming-midnight-Pacific default, same as
// every TV show did before this feature existed. Never a hard failure -
// a network error or a show TVmaze doesn't have is a normal outcome
// here, not something to surface to the user.
async function resolveTVmazeShow(item, showData, imdbId) {
    if (item.tvmazeId === null) return null;

    if (typeof item.tvmazeId === 'number') {
        try {
            const res = await fetch(`${TVMAZE_API_BASE}/shows/${item.tvmazeId}?embed=episodes`);
            if (!res.ok) return null;
            return await res.json();
        } catch (e) {
            return null;
        }
    }

    try {
        let tvmazeShow = null;
        if (imdbId) {
            const res = await fetch(`${TVMAZE_API_BASE}/lookup/shows?imdb=${imdbId}`);
            if (res.ok) tvmazeShow = await res.json();
        }
        // Fallback is a best-effort name search - only reachable when
        // there's no IMDB id to do an exact lookup with. A loose name
        // match occasionally being wrong just means that one show keeps
        // the streaming-default date instead of a real broadcast one -
        // never worse than the "no TV timing at all" baseline this is
        // replacing.
        if (!tvmazeShow) {
            const res = await fetch(`${TVMAZE_API_BASE}/singlesearch/shows?q=${encodeURIComponent(showData.name || item.title)}`);
            if (res.ok) tvmazeShow = await res.json();
        }
        if (!tvmazeShow || !tvmazeShow.id) {
            item.tvmazeId = null;
            return null;
        }
        item.tvmazeId = tvmazeShow.id;
        const epRes = await fetch(`${TVMAZE_API_BASE}/shows/${tvmazeShow.id}?embed=episodes`);
        if (!epRes.ok) return null;
        return await epRes.json();
    } catch (e) {
        item.tvmazeId = null;
        return null;
    }
}

// A `season+episode -> real anchor instant` lookup, populated only when
// TVmaze has this show under a real broadcast/cable `network` (not a
// streaming `webChannel` - see the block comment above for why that
// half is deliberately never trusted for per-episode time). Empty map
// for any show that doesn't qualify, which getEpisodeReleaseDate below
// treats the same as "TVmaze doesn't have this show" - falls straight
// through to the streaming default.
function buildBroadcastTimingMap(tvmazeShow) {
    const map = new Map();
    if (!tvmazeShow || !tvmazeShow.network) return map;
    const episodes = tvmazeShow._embedded && tvmazeShow._embedded.episodes;
    if (!episodes) return map;
    const timeZone = tvmazeShow.network.country && tvmazeShow.network.country.timezone;
    if (!timeZone) return map;

    episodes.forEach(ep => {
        if (!ep.airdate) return;
        const timeStr = ep.airtime || (tvmazeShow.schedule && tvmazeShow.schedule.time) || '20:00';
        const parts = timeStr.split(':').map(Number);
        const hour = Number.isFinite(parts[0]) ? parts[0] : 20;
        const minute = Number.isFinite(parts[1]) ? parts[1] : 0;
        // -5 (US Eastern standard time) as the fallback offset if the
        // browser's Intl support falls through - matches getPacificMidnightUTC's
        // pattern of a safe fixed guess for the rare non-DST-aware path.
        const anchor = getTimezoneAnchorUTC(ep.airdate, timeZone, hour, minute, -5);
        map.set(`s${ep.season}e${ep.number}`, new Date(anchor).toISOString());
    });
    return map;
}

// The one place a TV episode's release date gets anchored. Real
// broadcast time when the show qualifies for one (see
// buildBroadcastTimingMap), otherwise the same streaming convention
// movies use, applied to TMDB's own per-episode air_date.
function getEpisodeReleaseDate(tmdbEp, seasonNumber, broadcastTimingMap) {
    const key = `s${seasonNumber}e${tmdbEp.episode_number}`;
    if (broadcastTimingMap && broadcastTimingMap.has(key)) {
        return { releaseDate: broadcastTimingMap.get(key), timingSource: 'broadcast' };
    }
    if (!tmdbEp.air_date) return { releaseDate: null, timingSource: null };
    return { releaseDate: tmdbDateToISO(tmdbEp.air_date), timingSource: 'streaming' };
}

// A season's episode fetch, retried once before giving up on it - a
// single transient failure (a network blip, a rate limit) on the very
// first load of a show could otherwise silently ship it with a season
// missing entirely, never retried, never surfaced as an error.
async function fetchTMDBSeason(tmdbId, seasonNumber, fresh = false) {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const r = await fetch(`https://api.themoviedb.org/3/tv/${tmdbId}/season/${seasonNumber}?api_key=${TMDB_API_KEY}`, fresh ? { cache: "no-cache" } : undefined);
            if (!r.ok) continue;
            const data = await r.json();
            if (data && data.episodes) return data;
        } catch (e) {
            // fall through and retry, or give up after the 2nd attempt
        }
    }
    return null;
}

// Builds one standardized episode object from a single TMDB episode.
// `broadcastTimingMap` is optional (omit/pass null for contexts that
// deliberately skip TVmaze - see the preview-fetch call site) - every
// episode still gets a streaming-default releaseDate either way, as
// long as TMDB itself has an air_date for it.
function buildEpisodeFields(seasonNumber, ep, broadcastTimingMap) {
    const timing = getEpisodeReleaseDate(ep, seasonNumber, broadcastTimingMap);
    return {
        id: `s${seasonNumber}e${ep.episode_number}`,
        season: seasonNumber,
        number: ep.episode_number,
        title: ep.name || `Episode ${ep.episode_number}`,
        overview: ep.overview || '',
        still: ep.still_path ? `https://image.tmdb.org/t/p/w780${ep.still_path}` : '',
        runtime: ep.runtime ? `${ep.runtime} min` : "45 min",
        releaseDate: timing.releaseDate,
        timingSource: timing.timingSource,
        watched: false,
        watchedAt: null
    };
}

// Turns a batch of already-fetched TMDB season payloads into the full,
// flat episode list for a show. `seasonsData` and `validSeasons` must be
// the same length and in the same order (index i of one corresponds to
// index i of the other) - every call site builds them that way via
// Promise.all over a validSeasons.map(...) list.
//
// existingEpisodes (optional) is the item's own already-stored episode
// list - a season whose fetch still failed even after
// fetchTMDBSeason()'s retry falls back to that season's EXISTING
// episodes, completely untouched, instead of being silently dropped (a
// real, confirmed bug this once caused: a single transient season
// failure wiping that season's watched history on the very next sync).
function buildEpisodesFromSeasons(validSeasons, seasonsData, existingEpisodes = null, broadcastTimingMap = null) {
    const episodes = [];
    validSeasons.forEach((season, i) => {
        const seasonData = seasonsData[i];
        if (seasonData && seasonData.episodes) {
            seasonData.episodes.forEach(ep => {
                episodes.push(buildEpisodeFields(seasonData.season_number, ep, broadcastTimingMap));
            });
        } else if (existingEpisodes && existingEpisodes.length > 0) {
            episodes.push(...existingEpisodes.filter(ep => ep.season === season.season_number));
        }
    });
    return episodes;
}

function getCountdown(date) {
    if (!date) return "TBA";
    // isReleased() is the precise gate (see above) - checked first so
    // this never says "Available now" a few hours early just because
    // daysUntil()'s calendar-day math alone would call it "today", nor
    // keeps counting down after the real release instant has actually
    // passed.
    if (isReleased(date)) return "Available now";

    const days = daysUntil(date);
    if (days <= 0) return "Today";
    if (days === 1) return "Tomorrow";
    if (days <= 7) return `In ${days} days`;
    if (days <= 13) return "Next week";
    const weeks = Math.round(days / 7);
    return `In ${weeks} weeks`;
}

// Plain calendar-day formatting of a release instant, in the viewer's own
// local timezone - the DATE is what's meant to be trusted (see the TV
// EPISODE RELEASE TIMING block near tmdbDateToISO), not necessarily the
// exact hour, so this deliberately never displays a time component even
// though the name is kept for the callers that already reference it.
function formatDateWithReleaseTime(dateStr) {
    if (!dateStr) return 'TBA';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return 'TBA';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

// Combines the exact calendar date with a friendly relative countdown for
// anything that hasn't released yet - "Aug 14, 2026 · In 3 days" instead
// of a bare date that leaves the person doing the "how soon is that?" math
// themselves, or a bare countdown with no real date to anchor it to. Once
// something has actually released, this is just the plain date again - a
// countdown adds nothing once "how soon" isn't the question anymore.
// Used anywhere a release date is shown as part of a longer meta line
// (the movie/episode details modals); getCountdown() alone is still the
// right call for a standalone badge or caption that already has other
// context around it (the Upcoming tab's cards, the episode list rows).
function formatReleaseDescription(dateStr) {
    if (!dateStr) return 'TBA';
    const formatted = formatDateWithReleaseTime(dateStr);
    if (formatted === 'TBA') return 'TBA';
    if (isReleased(dateStr)) return formatted;
    return formatReleaseDayLine(dateStr, { weekday: false });
}

// v1.12.8: one release-date line everywhere a date shows with how soon it
// is - "Saturday 19 December | Tomorrow", or "1 January 2027 | In 2
// weeks" (the year only shows when it isn't this year). Replaces the big
// separate "Tomorrow" badge on the Upcoming hero.
function formatReleaseDayLine(dateStr, opts = {}) {
    if (!dateStr) return 'Date to be announced';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return 'Date to be announced';
    const fmt = { day: 'numeric', month: opts.shortMonth ? 'short' : 'long' };
    if (opts.weekday !== false) fmt.weekday = 'long';
    if (d.getFullYear() !== new Date().getFullYear()) fmt.year = 'numeric';
    const date = d.toLocaleDateString(undefined, fmt);
    const n = daysUntil(dateStr);
    const rel = n <= 0 ? (isReleased(dateStr) ? 'Out now' : 'Today') : getCountdown(dateStr);
    return `${date} | ${rel}`;
}

// Same plain local-calendar-day formatting, for a non-release timestamp
// (e.g. when something was watched) - separate name from the above
// purely so each call site reads clearly for what it's formatting.
function formatDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/* =========================================================
   LAST-CHECKED TRACKING (for the Upcoming tab's refresh control)
========================================================= */
const LAST_LIBRARY_CHECK_KEY = "novawatch_lastLibraryCheck";

// How often the app automatically re-checks TMDB for every library item.
const AUTO_SYNC_INTERVAL_MS = 20 * 60 * 1000; // 20 minutes

function getLastLibraryCheck() {
    try {
        const raw = localStorage.getItem(LAST_LIBRARY_CHECK_KEY);
        return raw ? new Date(raw) : null;
    } catch (e) {
        return null;
    }
}

function setLastLibraryCheck(date) {
    try {
        localStorage.setItem(LAST_LIBRARY_CHECK_KEY, date.toISOString());
    } catch (e) {
        // Non-fatal.
    }
}

/* =========================================================
   FIREBASE CLOUD SYNC & AUTHENTICATION
========================================================= */
// Returns true only if the write actually reached Firestore - callers that
// show a "Saved"/"Updated" toast should check this rather than assuming
// success just because saveItem() didn't throw past them. Previously this
// swallowed every failure (offline, permission error, etc.) into a
// console.error only, so callers like the poster/backdrop picker were
// showing a success toast even when nothing was actually saved.
async function saveItem(item) {
    try {
        if (!auth || !auth.currentUser || !db || !item || !item.id) {
            return false;
        }

        // Belt-and-suspenders: a shared/searched item opened before being
        // explicitly added ("preview") should never reach Firestore, no
        // matter which caller passes it in. Every call site is already
        // supposed to check isCurrentItemInLibrary() first, but guarding
        // it here too means a future caller forgetting that check can't
        // silently write a placeholder doc into someone's library.
        if (item.isPreview || item.id.startsWith('preview-')) {
            console.warn(`Refused to save preview item "${item.id}" - it isn't in the library yet.`);
            return false;
        }

        await db.collection("users")
            .doc(auth.currentUser.uid)
            .collection("library")
            .doc(item.id)
            .set(item, { merge: true });
        return true;
    } catch (err) {
        console.error(`Firestore save item ${item.id} FAILED`, err);
        return false;
    }
}

// v1.0.3: the uid whose saved profile has been read this session. Until
// then a save must not write profiles, region or settings, or it would
// overwrite the real ones with the signed-out defaults - that is what kept
// giving accounts a new random avatar (an early save from the
// notifications or achievements check wiped the chosen one).
let profileLoadedUid = null;
function markProfileLoaded() {
    if (auth && auth.currentUser) profileLoadedUid = auth.currentUser.uid;
}
const AVATAR_MEMO_PREFIX = "nv-avatar-";
function rememberAvatarLocally() {
    try {
        const id = state.profiles && state.profiles[0] && state.profiles[0].avatarId;
        if (auth && auth.currentUser && isValidAvatarId(id)) localStorage.setItem(AVATAR_MEMO_PREFIX + auth.currentUser.uid, id);
    } catch (e) {}
}

async function saveUserProfile() {
    try {
        if (!auth || !auth.currentUser || !db) return false;
        if (profileLoadedUid !== auth.currentUser.uid) {
            // Not loaded yet: keep only what can't harm the saved profile.
            const early = { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
            if (state.username) early.username = state.username;
            await db.collection("users").doc(auth.currentUser.uid).set(early, { merge: true });
            return true;
        }
        rememberAvatarLocally();
        const payload = {
            profiles: state.profiles,
            activeProfileId: state.activeProfileId,
            region: state.region,
            notificationsEnabled: state.notificationsEnabled,
            // The server-side push job has no browser to infer "today"
            // from the way daysUntil()/getLocalTodayParts() do here - it
            // needs each account's real IANA timezone to compute their
            // own local "today" correctly (the whole point of the TV
            // timing work is that this differs by viewer). Cheap to
            // compute, no permission needed, so this is refreshed on
            // every save rather than asked for once and left to go stale
            // if someone moves/travels.
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
        };
        // Only ever written once state.username is actually known - a
        // blind `username: state.username || null` here would overwrite
        // (i.e. wipe) an already-reserved username on any call site that
        // runs before the profile's been loaded into state yet.
        if (state.username) payload.username = state.username;
        // Privacy switches for user search (v1.12.5). Only written once
        // someone has actually changed one, so older accounts stay as
        // they are: private.
        payload.privacy = { ...PRIVACY_DEFAULTS };
        // v1.2.0: "Share to widget" in Profile > Your app. Off unless turned on.
        payload.shareWidget = state.shareWidget === true;
        await db.collection("users")
            .doc(auth.currentUser.uid)
            .set(payload, { merge: true });
        return true;
    } catch (err) {
        console.error("Firestore user profile save FAILED", err);
        return false;
    }
}

/* =========================================================
   USERNAMES
   Every account gets a unique, reserved username - either chosen at
   signup (the Join form's username field, see handleSignUp) or, for
   Google sign-in and any pre-existing account from before this was
   required, via the blocking #chooseUsernameScreen (see
   showChooseUsernameScreen/submitChosenUsername below).

   Reservation is a top-level `usernames/{lowercased-username}` doc
   (`{uid, username}`) - a separate collection rather than a field on
   `users/{uid}`, so checking/claiming a name never needs to know who
   already owns it. Stored lowercased for a case-insensitive uniqueness
   check (so "Alex" and "alex" can't both be taken); the doc itself keeps
   the original casing the person typed for display.

   isUsernameAvailable() is a plain read - fast, good enough for instant
   UI feedback, but NOT what actually prevents two people claiming the
   same name at once (a plain read-then-write has a race window).
   claimUsername() is the real enforcement: a Firestore transaction that
   re-reads the doc and only writes if it's still free (or already owned
   by this same uid, so re-running it for an already-claimed name is a
   harmless no-op). Every caller must be ready for claimUsername() to
   throw and handle the conflict - see handleSignUp/submitChosenUsername.
========================================================= */
const USERNAME_REGEX = /^[a-z0-9._]{3,20}$/;

function isValidUsernameFormat(username) {
    return USERNAME_REGEX.test(username);
}

// Names nobody can take (v1.12.5): anything that reads as NovaWatch
// itself once dots and underscores are ignored, e.g. novawatch,
// nova.watch, novawatch_ or novawatch.official. The Firestore rules
// refuse the same names, so a modified app can't claim one either.
function isReservedUsername(username) {
    return String(username || "").toLowerCase().replace(/[._]/g, "").includes("novawatch");
}
const RESERVED_USERNAME_MESSAGE = "That username is reserved. Please choose another.";

// Lowercases and strips any character outside [a-z0-9._] as the person
// types, on any input using the "username-input" marker class - so
// usernames are enforced as lowercase-only live, not just rejected with
// an error after the fact. See the DOMContentLoaded wiring below.
function sanitizeUsernameInput(input) {
    const cleaned = input.value.toLowerCase().replace(/[^a-z0-9._]/g, "");
    if (cleaned !== input.value) input.value = cleaned;
}

async function isUsernameAvailable(username) {
    if (!db) return true; // Best-effort if Firestore isn't configured.
    const doc = await db.collection("usernames").doc(username.toLowerCase()).get();
    if (!doc.exists) return true;
    // v1.12.2: a name you already hold yourself isn't "taken" - typing your
    // own username back in used to be refused as taken by someone else.
    const me = auth && auth.currentUser ? auth.currentUser.uid : null;
    return !!me && doc.data() && doc.data().uid === me;
}

// v1.12.2: before ever asking a signed-in account to choose a username,
// look for the one it already holds. The reservation in usernames/ is the
// real record, so a profile that came back without its username field
// (the cause of the "choose a username" screen showing up again after an
// update) gets it restored instead of asking. Checks the name this device
// last showed for this same account first (one direct read), then looks
// the reservation up by account.
// Looks hard for an account's username before NovaWatch ever asks for
// one again (v1.0.0, Hanu kept being asked after updates). In order:
// a fresh server read of the profile (the first read can come from an
// old offline copy), the public profile (every account with a username
// has one since v1.13.0), then this device's saved name. Each is only
// trusted when the usernames record says it belongs to this account.
let usernameLookupReachedServer = false;
async function findExistingUsername(uid) {
    usernameLookupReachedServer = false;
    if (!db || !uid) return null;
    const owns = async (name) => {
        if (!name) return null;
        try {
            const doc = await db.collection("usernames").doc(String(name).toLowerCase()).get();
            if (doc.exists && doc.data() && doc.data().uid === uid) return doc.data().username || name;
        } catch (e) {}
        return null;
    };
    try {
        const fresh = await db.collection("users").doc(uid).get({ source: "server" });
        usernameLookupReachedServer = true;
        const name = fresh.exists && fresh.data() ? fresh.data().username : null;
        if (name) return name;
    } catch (e) { console.warn("Fresh profile read failed:", e && e.code); }
    try {
        const pub = await db.collection("publicProfiles").doc(uid).get();
        if (pub.exists && pub.data()) {
            const found = await owns(pub.data().username);
            if (found) return found;
        }
    } catch (e) { console.warn("Public profile read failed:", e && e.code); }
    try {
        let cachedName = null, lastUid = null;
        try {
            lastUid = localStorage.getItem(LAST_UID_KEY);
            const raw = localStorage.getItem(IDENTITY_CACHE_KEY);
            if (raw) cachedName = (JSON.parse(raw) || {}).username || null;
        } catch (e) {}
        if (cachedName && lastUid === uid) {
            const found = await owns(cachedName);
            if (found) return found;
        }
    } catch (e) { console.warn("Cached username check failed:", e); }
    // Listing usernames is blocked by the Firestore rules on purpose. The
    // choose-username screen still accepts the person's own reserved name
    // (see isUsernameAvailable).
    return null;
}

async function claimUsername(uid, username) {
    const ref = db.collection("usernames").doc(username.toLowerCase());
    await db.runTransaction(async (tx) => {
        const doc = await tx.get(ref);
        if (doc.exists && doc.data().uid !== uid) {
            throw new Error("USERNAME_TAKEN");
        }
        tx.set(ref, { uid: uid, username: username });
    });
}

// Debounced "is this available?" feedback while typing a username -
// previously availability was only ever discovered at submit time,
// after already finishing the rest of the form. Purely informational:
// the actual enforcement is still claimUsername()'s transaction at
// submit, since availability can change again in the gap between
// typing and submitting - this is a convenience, not a guarantee.
let usernameCheckTimer = null;
let usernameCheckToken = 0;

function wireUsernameAvailabilityCheck(inputId, statusId) {
    const input = document.getElementById(inputId);
    const statusEl = document.getElementById(statusId);
    if (!input || !statusEl) return;

    input.addEventListener("input", () => {
        const value = input.value.trim();
        clearTimeout(usernameCheckTimer);

        if (!value || !isValidUsernameFormat(value)) {
            statusEl.textContent = "";
            statusEl.className = "username-check-status";
            return;
        }
        if (isReservedUsername(value)) {
            statusEl.textContent = "Reserved";
            statusEl.className = "username-check-status taken";
            return;
        }

        statusEl.textContent = "Checking availability...";
        statusEl.className = "username-check-status checking";

        const myToken = ++usernameCheckToken;
        usernameCheckTimer = setTimeout(async () => {
            const available = await isUsernameAvailable(value);
            // A newer check has since started (more typing happened), or
            // the field's live value has since changed some other way
            // (e.g. cleared and retyped) - either way this result is
            // stale and shouldn't overwrite whatever's more current.
            if (myToken !== usernameCheckToken) return;
            if (input.value.trim() !== value) return;

            statusEl.textContent = available ? "Username is available" : "Username is already taken";
            statusEl.className = `username-check-status ${available ? 'available' : 'taken'}`;
        }, 500);
    });
}

/* =========================================================
   CHOOSE USERNAME SCREEN
   A full-screen blocking overlay, same tier as #authScreen/#verifyScreen -
   shown whenever a signed-in account doesn't have a reserved username on
   file yet (triggered from proceedToApp's profile load below).
========================================================= */
function showChooseUsernameScreen(user) {
    const screen = document.getElementById("chooseUsernameScreen");
    if (!screen) return;
    screen.style.display = "flex";
    const input = document.getElementById("chooseUsernameInput");
    if (input) {
        // Pre-filled as a starting suggestion from their Google name/email
        // - still fully editable, and still has to pass the exact same
        // availability check as anything else typed in here. Lowercased
        // and filtered the same way sanitizeUsernameInput() enforces live
        // typing, so the suggestion itself is never something the person
        // couldn't have typed themselves.
        const suggestion = (user.displayName || (user.email ? user.email.split('@')[0] : ""))
            .toLowerCase()
            .replace(/[^a-z0-9._]/g, "")
            .slice(0, 20);
        input.value = suggestion;
        setTimeout(() => input.focus(), 50);
    }
}

function hideChooseUsernameScreen() {
    const screen = document.getElementById("chooseUsernameScreen");
    if (screen) screen.style.display = "none";
}

function clearChooseUsernameError() {
    const errEl = document.getElementById("chooseUsernameError");
    if (errEl) {
        errEl.textContent = "";
        errEl.classList.remove("show");
    }
    const input = document.getElementById("chooseUsernameInput");
    if (input) input.classList.remove("input-error");
}

function showChooseUsernameError(message) {
    const errEl = document.getElementById("chooseUsernameError");
    if (errEl) {
        errEl.textContent = message;
        errEl.classList.add("show");
    }
    const input = document.getElementById("chooseUsernameInput");
    if (input) input.classList.add("input-error");
}

function handleChooseUsernameKeydown(event) {
    if (event.key === "Enter") submitChosenUsername();
}

async function submitChosenUsername() {
    if (!auth || !auth.currentUser) return;

    const input = document.getElementById("chooseUsernameInput");
    const username = input ? input.value.trim() : "";

    if (!username) {
        showChooseUsernameError("Please enter a username.");
        return;
    }

    if (!isValidUsernameFormat(username)) {
        showChooseUsernameError("3-20 characters: lowercase letters, numbers, dots, and underscores only.");
        return;
    }
    if (isReservedUsername(username)) {
        showChooseUsernameError(RESERVED_USERNAME_MESSAGE);
        return;
    }

    const btn = document.getElementById("chooseUsernameBtn");
    if (btn) {
        btn.disabled = true;
        btn.textContent = "Saving...";
    }

    try {
        const available = await isUsernameAvailable(username);
        if (!available) {
            showChooseUsernameError("That username is already taken.");
            return;
        }

        await claimUsername(auth.currentUser.uid, username);

        if (!state.profiles || state.profiles.length === 0) {
            state.profiles = [{ id: "profile-main", name: username, initials: username.charAt(0).toUpperCase(), avatarId: randomAvatarId() }];
        } else if (!state.profiles[0].name) {
            // Only default the display name to the username if one isn't
            // already set - an existing account (e.g. a pre-username
            // Google sign-in, which already has its Google name sitting
            // in profiles[0].name from proceedToApp) already has a real
            // display name, and claiming a username here shouldn't
            // clobber it with the handle instead.
            state.profiles[0].name = username;
            state.profiles[0].initials = username.charAt(0).toUpperCase();
        }
        // Defensive - proceedToApp already assigns one for a first-time
        // Google sign-in before this screen is ever shown, but this
        // covers any account that somehow reached here without one
        // (e.g. one created before that fix existed).
        if (state.profiles && state.profiles[0] && !isValidAvatarId(state.profiles[0].avatarId)) {
            state.profiles[0].avatarId = randomAvatarId();
        }
        state.username = username;
        // claimUsername()'s transaction is idempotent for the same uid (a
        // retry here just re-confirms the same reservation, it won't throw
        // "taken"), so it's safe to fail here and let the person try again
        // rather than proceeding as if the profile write succeeded when
        // saveUserProfile() resolved to false.
        const saved = await saveUserProfile();
        if (!saved) {
            state.username = null;
            showChooseUsernameError("Couldn't save right now. Please try again.");
            return;
        }

        // Best-effort sync of the resolved display name (not necessarily
        // the username itself - see above) into Firebase Auth's own
        // displayName field. Not load-bearing: updateHomeUI() reads
        // state.profiles[0].name as the real source of truth now.
        auth.currentUser.updateProfile({ displayName: state.profiles[0].name }).catch(() => {});

        hideChooseUsernameScreen();
        updateHomeUI();
        showToast("Username saved!", "success");
        try { if (window.nvMaybeWelcome) window.nvMaybeWelcome(auth.currentUser); } catch (e) {}
    } catch (err) {
        // A transaction conflict (someone else claimed it a moment ago)
        // lands here same as any other failure - re-check-and-retry is
        // on the person, not automatic, since the name they wanted is
        // simply gone either way.
        console.error("Username claim FAILED", err);
        showChooseUsernameError("That username was just taken. Try another.");
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = "Continue";
        }
    }
}

async function handleGoogleSignIn() {
    if (!auth) {
        showAuthMessage("Cloud sync not configured yet.");
        return;
    }

    // Only gated in Join mode - a returning user signing back in via
    // Google shouldn't be blocked by a consent checkbox they already
    // agreed to the first time (see setAuthMode, which hides this same
    // row outside of Join mode). This can't perfectly distinguish a
    // brand-new Google account started from the Sign In tab, but Join
    // is the explicit, labeled path for creating an account.
    if (currentAuthMode === 'signup') {
        const termsCheckbox = document.getElementById("authTermsCheckbox");
        if (termsCheckbox && !termsCheckbox.checked) {
            showAuthMessage("Please agree to the Terms of Service & Privacy Notice to continue.");
            return;
        }
    }

    clearAuthMessage();

    try {
        const provider = new firebase.auth.GoogleAuthProvider();
        await auth.signInWithPopup(provider);
        showToast("Signed in with Google!", "success");
    } catch (err) {
        console.error("Google Sign-In Error:", err);
        showAuthMessage(err.message || "Failed to sign in with Google.");
    }
}

/* =========================================================
   AUTH MODE (SIGN IN vs CREATE ACCOUNT)
========================================================= */
function setAuthMode(mode) {
    currentAuthMode = mode;

    const tabSignIn = document.getElementById("authTabSignIn");
    const tabSignUp = document.getElementById("authTabSignUp");
    if (tabSignIn) tabSignIn.classList.toggle("active", mode === 'signin');
    if (tabSignUp) tabSignUp.classList.toggle("active", mode === 'signup');

    // Username is only needed when creating a new account.
    const usernameInput = document.getElementById("authUsername");
    if (usernameInput) {
        usernameInput.style.display = mode === 'signup' ? '' : 'none';
    }

    // Same for the Terms/Privacy consent row - only relevant when actually
    // creating an account, not on a routine returning-user sign-in.
    const termsRow = document.getElementById("authTermsRow");
    if (termsRow) {
        // Hidden with a class rather than display:none, so the row keeps
        // occupying its space in Sign In mode. display:none removed it
        // from flow and made the whole screen 32px shorter than Join,
        // which meant everything above it - logo, title, the toggle -
        // shifted vertically every time you switched tabs. Reserving the
        // space keeps the two modes identical in size and stops the jump.
        termsRow.classList.toggle("is-reserved", mode !== 'signup');
        termsRow.style.display = '';
    }
    // v1.0.23: Forgot password? takes the terms line's place on Sign In.
    const forgotLink = document.getElementById("authForgotLink");
    if (forgotLink) forgotLink.hidden = mode === 'signup';

    const actionBtn = document.getElementById("authSignInBtn");
    if (actionBtn) {
        actionBtn.textContent = mode === 'signup' ? 'Join' : 'Sign In';
        actionBtn.onclick = mode === 'signup' ? handleSignUp : handleSignIn;
    }

    // The password field is shared between both modes (toggled via the
    // same input) - autocomplete="new-password" vs "current-password"
    // is what tells a password manager whether to offer generating/
    // saving a new password or filling the existing one, so it has to
    // switch with the mode rather than being set once and forgotten.
    const passwordInput = document.getElementById("authPassword");
    if (passwordInput) {
        passwordInput.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
    }

    clearPasswordError();
}

// Lets the mobile keyboard's Go/Done key (or a desktop Enter press) submit
// the form from any of its fields, the same as tapping the Sign In/Join
// button - there's no <form> element here to get native submit-on-Enter
// for free, and #authSignInBtn's onclick is already kept pointed at
// whichever handler is currently active by setAuthMode above, so this
// just triggers that same button rather than duplicating the mode logic.
// Enter advances to the next field instead of always submitting - Join
// mode chains username -> email -> password, Sign In chains email ->
// password; only the last field in whichever chain is active actually
// submits. Matches each field's enterkeyhint ("next"/"next"/"go" - see
// the HTML) so the on-screen keyboard's own action button does the same
// thing the physical Enter key does.
function handleAuthKeydown(event) {
    if (event.key !== 'Enter') return;
    event.preventDefault();

    const fieldOrder = currentAuthMode === 'signup'
        ? ['authUsername', 'authEmail', 'authPassword']
        : ['authEmail', 'authPassword'];
    const currentIndex = fieldOrder.indexOf(event.target.id);
    const nextField = currentIndex >= 0 ? fieldOrder[currentIndex + 1] : null;

    if (nextField) {
        const nextEl = document.getElementById(nextField);
        if (nextEl) {
            nextEl.focus();
            return;
        }
    }

    const btn = document.getElementById("authSignInBtn");
    if (btn && !btn.disabled) btn.click();
}

async function handleSignIn() {
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPassword").value;

    if (!auth) {
        showAuthMessage("Cloud sync not configured yet.");
        return;
    }

    clearPasswordError();
    clearAuthMessage();

    if (!email) {
        showAuthMessage("Please enter your email address.");
        return;
    }

    if (!password) {
        showAuthMessage("Please enter your password.");
        return;
    }

    const signInBtn = document.getElementById("authSignInBtn");
    if (signInBtn) {
        signInBtn.disabled = true;
        signInBtn.textContent = "Signing In...";
    }

    try {
        await auth.signInWithEmailAndPassword(email, password);
        showToast("Welcome back!", "success");
    } catch (err) {
        console.error("Sign-In Error:", err);

        if (err.code === "auth/wrong-password" || err.code === "auth/invalid-credential") {
            showPasswordError("Incorrect password. Please try again.");
        } else if (err.code === "auth/user-not-found") {
            showAuthMessage("No account found with that email address.");
        } else if (err.code === "auth/invalid-email") {
            showAuthMessage("Please enter a valid email address.");
        } else if (err.code === "auth/too-many-requests") {
            showAuthMessage("Too many attempts. Please try again later.");
        } else if (err.code === "auth/user-disabled") {
            showAuthMessage("This account has been disabled.");
        } else {
            showAuthMessage(err.message || "Unable to sign in.");
        }
    } finally {
        if (signInBtn) {
            signInBtn.disabled = false;
            signInBtn.textContent = "Sign In";
        }
    }
}

function showPasswordError(message) {
    const passwordInput = document.getElementById("authPassword");
    const passwordError = document.getElementById("authPasswordError");

    if (!passwordInput || !passwordError) return;

    passwordError.textContent = message;
    passwordError.classList.add("show");
    passwordInput.classList.add("input-error");
}

// General-purpose version of the same message slot, for anything in the
// auth flow that isn't specifically about the password field (a missing
// email, a failed account creation, a sign-in error) - showPasswordError
// above additionally reddens the password input's own border, which
// would be misleading for an error that has nothing to do with what's
// typed there. This is what most of the auth flow's error/success
// feedback runs through now - showToast() alone stopped being enough
// once toasts were removed, since it only logs silently and a sign-in
// error with zero immediate visible feedback is a real problem, not a
// cosmetic one. Shares its underlying implementation (showInlineMessage
// below) with any other confirmation/error slot elsewhere in the app
// that has the same need - see confirmDeleteAccount, for one.
function showInlineMessage(elementId, message, type = 'error') {
    const el = document.getElementById(elementId);
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('success', type === 'success');
    el.classList.add("show");
}

function clearInlineMessage(elementId) {
    const el = document.getElementById(elementId);
    if (!el) return;
    el.textContent = "";
    el.classList.remove("show", "success");
}

function showAuthMessage(message, type = 'error') {
    showInlineMessage("authPasswordError", message, type);
}

function clearAuthMessage() {
    clearInlineMessage("authPasswordError");
}

async function handleForgotPassword() {
    if (!auth) {
        showAuthMessage("Cloud sync not configured yet.");
        return;
    }

    const emailInput = document.getElementById("authEmail");
    const email = emailInput ? emailInput.value.trim() : "";

    clearAuthMessage();

    // Deliberately no window.prompt() fallback here - native browser
    // dialogs (prompt/alert/confirm) are unreliable and often silently do
    // nothing inside an installed standalone PWA on mobile, which is this
    // app's primary context. Asking in-app instead is the reliable path.
    if (!email) {
        showAuthMessage("Enter your email address above first.");
        if (emailInput) emailInput.focus();
        return;
    }

    try {
        await auth.sendPasswordResetEmail(email);
        // This action has no screen transition to confirm it worked the
        // way sign-in/sign-up do (see showAuthMessage's own comment) -
        // the person stays right here, so this needs to actually say so
        // rather than relying on the silent notifications log alone.
        showAuthMessage(`Password reset email sent to ${email}.`, 'success');
    } catch (err) {
        console.error("Password Reset Error:", err);

        if (err.code === "auth/user-not-found") {
            // Deliberately vague to avoid confirming which emails have accounts.
            showAuthMessage("If that email has an account, a reset link has been sent.", 'success');
        } else if (err.code === "auth/invalid-email") {
            showAuthMessage("Please enter a valid email address.");
        } else if (err.code === "auth/too-many-requests") {
            showAuthMessage("Too many attempts. Please try again later.");
        } else {
            showAuthMessage(err.message || "Couldn't send reset email right now.");
        }
    }
}

async function handleSignUp() {
    const username = document.getElementById("authUsername").value.trim();
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPassword").value;

    if (!auth) {
        showAuthMessage("Cloud sync not configured yet.");
        return;
    }

    clearPasswordError();
    clearAuthMessage();

    // Username validation
    if (!username) {
        showAuthMessage("Please enter a username to register.");
        return;
    }

    if (!isValidUsernameFormat(username)) {
        showAuthMessage("Usernames must be 3-20 characters: lowercase letters, numbers, dots, and underscores only.");
        return;
    }
    if (isReservedUsername(username)) {
        showAuthMessage(RESERVED_USERNAME_MESSAGE);
        return;
    }

    if (!email) {
        showAuthMessage("Please enter your email address.");
        return;
    }

    // Password validation
    if (!password) {
        showAuthMessage("Please enter a password.");
        return;
    }

    // Password must be at least 6 characters
    if (password.length < 6) {
        showPasswordError("Password is too short. It must be at least 6 characters.");
        return;
    }

    const termsCheckbox = document.getElementById("authTermsCheckbox");
    if (termsCheckbox && !termsCheckbox.checked) {
        showAuthMessage("Please agree to the Terms of Service & Privacy Notice to continue.");
        return;
    }

    const signUpBtn = document.getElementById("authSignInBtn");
    if (signUpBtn) {
        signUpBtn.disabled = true;
        signUpBtn.textContent = "Joining...";
    }

    try {
        // Quick preflight check so an already-taken username is caught
        // before an auth account even exists, in the common (non-race)
        // case. This alone doesn't stop two people claiming the same
        // name at the exact same moment - the transaction below does.
        const available = await isUsernameAvailable(username);
        if (!available) {
            showAuthMessage("That username is already taken. Please choose another.");
            return;
        }

        const userCredential = await auth.createUserWithEmailAndPassword(
            email,
            password
        );

        // Reserve the username now that there's a uid to attach it to.
        // If someone else claimed it in the gap between the check above
        // and here, back the whole signup out - a half-created account
        // with no valid username isn't a state worth leaving behind.
        try {
            await claimUsername(userCredential.user.uid, username);
        } catch (claimErr) {
            console.error("Username claim FAILED", claimErr);
            try {
                await userCredential.user.delete();
            } catch (deleteErr) {
                console.error("Rollback after failed username claim also failed:", deleteErr);
            }
            showAuthMessage("That username was just taken by someone else. Please choose another.");
            return;
        }

        await userCredential.user.updateProfile({
            displayName: username
        });
        markProfileLoaded(); // a new account: this is its first profile

        if (!state.profiles || state.profiles.length === 0) {
            state.profiles = [{
                id: "profile-main",
                name: username,
                initials: username.charAt(0).toUpperCase(),
                avatarId: randomAvatarId()
            }];
        } else {
            state.profiles[0].name = username;
            state.profiles[0].initials = username.charAt(0).toUpperCase();
            // state.profiles always already has a default guest profile
            // by this point (set up before sign-in), so this branch is
            // actually the one that runs for every real signup - the one
            // above is effectively dead code. Without this, a brand new
            // account's avatarId stayed null (the guest default),
            // getSelectedAvatar() had nothing to return, and
            // renderAvatarInto() fell back to showing initials instead
            // of one of the 8 curated avatars - not just on first paint,
            // permanently, since nothing else in the app ever assigns
            // one afterward on its own.
            if (!isValidAvatarId(state.profiles[0].avatarId)) {
                state.profiles[0].avatarId = randomAvatarId();
            }
        }
        state.username = username;

        // Retry once: a profile saved without its username is what made
        // NovaWatch ask existing accounts to choose one again.
        if (!(await saveUserProfile())) await saveUserProfile();

        // Fire-and-forget: verification email shouldn't block account
        // creation from succeeding if sending it fails for some reason.
        userCredential.user.sendEmailVerification().catch((err) => {
            console.warn("Failed to send verification email:", err);
        });

        showToast("Account created! Check your inbox to verify your email.", "success");

    } catch (err) {
        console.error("Registration Error:", err);

        if (err.code === "auth/weak-password") {
            showPasswordError("Password is too short. It must be at least 6 characters.");
        } else if (err.code === "auth/email-already-in-use") {
            showAuthMessage("This email address is already registered.");
        } else if (err.code === "auth/invalid-email") {
            showAuthMessage("Please enter a valid email address.");
        } else {
            showAuthMessage(err.message || "Unable to create your account.");
        }
    } finally {
        if (signUpBtn) {
            signUpBtn.disabled = false;
            signUpBtn.textContent = "Join";
        }
    }
}

/* =========================================================
   DATA EXPORT
   Someone with a few thousand tracked episodes has real investment in
   this library, and until now there was no way to get any of it back
   out - only account deletion, which destroys it. Exports the full
   library (including per-episode watched flags, dates and rewatch
   counts) plus profile-level settings as a single JSON file.

   Entirely client-side and reads nothing new from Firestore -
   state.library is already fully in memory (the onSnapshot listener in
   proceedToApp keeps it there), so this costs zero additional document
   reads no matter how large the library is.
========================================================= */
function exportLibraryData() {
    if (!state.library || state.library.length === 0) {
        showErrorToast("There's nothing in your library to export yet.");
        return;
    }

    try {
        const profile = (state.profiles && state.profiles[0]) || {};
        const payload = {
            // Versioned from the start so a future importer can tell which
            // shape it's reading rather than having to guess.
            exportFormatVersion: 1,
            exportedAt: new Date().toISOString(),
            app: "NovaWatch",
            appVersion: APP_VERSION,
            account: {
                username: state.username || null,
                displayName: profile.name || null,
                region: state.region || null,
                // Computed the same way saveUserProfile does rather than
                // read from state - it's never stored there, so
                // state.timeZone would silently export null.
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
                unlockedAchievements: profile.unlockedAchievements || [],
                currentStreak: state.currentStreak || 0
            },
            // The library exactly as stored, not a flattened summary - the
            // point of an export is that it's complete enough to actually
            // restore or migrate from, not just readable.
            library: state.library
        };

        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `novawatch-export-${getLocalTodayISODate()}.json`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        // Revoking immediately can cancel the download in some browsers -
        // a short delay lets it start first, then frees the memory.
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (err) {
        console.error("Data export failed", err);
        showErrorToast("Couldn't export your data. Please try again.");
    }
}

async function handleSignOut() {
    if (!auth) return;
    try {
        await auth.signOut();
        if (libraryListenerUnsub) {
            libraryListenerUnsub();
            libraryListenerUnsub = null;
        }
        state.library = [];
        state.privacy = null;
        publicLibCache = null;
        clearTimeout(publicSyncTimer);
        stopFollowListeners();
        hideChooseUsernameScreen();
        // Explicitly reset to Home on sign-out, not just relying on
        // proceedToApp's own showPage('home') on the NEXT sign-in - if
        // anything ever shows the auth screen without going through a
        // fresh proceedToApp call, the page DOM underneath would
        // otherwise still be sitting on whatever tab was active when
        // Sign Out was tapped, visible the moment the auth screen closes
        // again.
        showPage('home');
        refreshActivePage();
        showToast("Signed out successfully.", "success");
    } catch (err) {
        showErrorToast(err.message);
    }
}

/* =========================================================
   EMAIL VERIFICATION
   Password accounts are gated behind #verifyScreen (a full-screen overlay,
   same tier as #authScreen) until confirmed - verification is required
   right at account creation rather than being a banner discovered later
   inside the app. Google sign-in accounts skip this entirely since
   Google has already verified that address.
========================================================= */
function showVerifyScreen(user) {
    const authScreen = document.getElementById("authScreen");
    const mainApp = document.querySelector(".app");
    const verifyScreen = document.getElementById("verifyScreen");
    if (authScreen) authScreen.style.display = "none";
    if (mainApp) mainApp.style.display = "none";
    if (verifyScreen) {
        verifyScreen.style.display = "flex";
        const emailEl = document.getElementById("verifyEmailAddress");
        if (emailEl) emailEl.textContent = user.email;
    }
}

function hideVerifyScreen() {
    const verifyScreen = document.getElementById("verifyScreen");
    if (verifyScreen) verifyScreen.style.display = "none";
}

// Reloading the user only refreshes the cached emailVerified flag locally -
// it does not re-fire onAuthStateChanged - so a successful check has to
// hand off into proceedToApp itself rather than waiting on that listener.
// silent=true is used for the automatic check on tab-focus below, so
// coming back from the email link doesn't need a manual tap, but a
// still-unverified state doesn't nag with an error toast either.
async function checkVerificationStatus(silent = false) {
    if (!auth || !auth.currentUser) return;
    const btn = document.getElementById("verifyContinueBtn");
    if (btn && !silent) {
        btn.disabled = true;
        btn.textContent = "Checking...";
    }
    try {
        await auth.currentUser.reload();
        if (auth.currentUser.emailVerified) {
            hideVerifyScreen();
            const authScreen = document.getElementById("authScreen");
            const mainApp = document.querySelector(".app");
            await proceedToApp(auth.currentUser, authScreen, mainApp);
            showToast("Email verified - welcome to NovaWatch!", "success");
        } else if (!silent) {
            showErrorToast("Not verified yet - tap the link in your email first.");
        }
    } catch (err) {
        console.error("Failed to refresh verification status:", err);
        if (!silent) showErrorToast("Couldn't check verification status. Please try again.");
    } finally {
        if (btn && !silent) {
            btn.disabled = false;
            btn.textContent = "I've Verified, Continue";
        }
    }
}

// Coming back to the tab (e.g. after tapping the link in a mail app) is
// the most common way people actually verify - check automatically rather
// than making them remember to tap "Continue" themselves.
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    const verifyScreen = document.getElementById("verifyScreen");
    if (verifyScreen && verifyScreen.style.display !== "none") {
        checkVerificationStatus(true);
    }
});

async function resendVerificationEmail() {
    if (!auth || !auth.currentUser) return;
    const btn = document.getElementById("resendVerifyBtn");
    if (btn) btn.disabled = true;
    try {
        await auth.currentUser.sendEmailVerification();
        showToast("Verification email sent - check your inbox.", "success");
    } catch (err) {
        console.error("Failed to resend verification email:", err);
        if (err.code === "auth/too-many-requests") {
            showErrorToast("Please wait a bit before requesting another email.");
        } else {
            showErrorToast("Couldn't send verification email. Please try again.");
        }
    } finally {
        if (btn) btn.disabled = false;
    }
}

/* =========================================================
   SELF-SERVICE ACCOUNT DELETION
   Deletes the person's Firestore library data and their Firebase Auth
   account itself - no manual/email-support step required. Firebase
   requires a *recent* sign-in for an operation this sensitive, so if the
   session is older than a few minutes this re-prompts for credentials
   (password re-entry for email/password accounts, a fresh Google popup
   for Google accounts) and retries once.
========================================================= */
async function reauthenticateCurrentUser(user) {
    const isGoogleAccount = user.providerData.some(p => p.providerId === 'google.com');
    try {
        if (isGoogleAccount) {
            const provider = new firebase.auth.GoogleAuthProvider();
            await user.reauthenticateWithPopup(provider);
        } else {
            const password = prompt("For your security, please re-enter your password to confirm account deletion:");
            if (!password) return false;
            const credential = firebase.auth.EmailAuthProvider.credential(user.email, password);
            await user.reauthenticateWithCredential(credential);
        }
        return true;
    } catch (err) {
        console.error("Reauthentication failed:", err);
        return false;
    }
}

/* =========================================================
   BODY SCROLL LOCK (while any modal/sheet is open)
   A counter rather than a plain boolean, because modals can nest -
   the episode-details sheet opens on top of the show-details modal,
   and closing the inner one shouldn't unlock scroll while the outer
   one is still open. Saves/restores scroll position via body's
   top offset rather than plain `overflow: hidden`, since iOS Safari
   is notorious for letting background touch-scroll leak through a
   fixed-position overlay unless the body itself is also pinned.
========================================================= */
let bodyScrollLockCount = 0;
let savedScrollY = 0;
// Every modal that currently holds a lock, keyed by its element id. This is
// the actual fix for the recurring "scroll stops working" bug: previously
// each open function had to remember to check classList.contains('open')
// itself before calling lockBodyScroll(), and several places (found across
// two separate bug-fix passes) didn't - each such miss meant one unmatched
// extra lock that nothing would ever balance back out. Keying the lock by
// modal id here makes a duplicate lock call for the same modal a no-op
// automatically, regardless of whether the call site remembered to guard
// itself - so a future modal that forgets the check can't reintroduce this
// bug class.
let activeScrollLocks = new Set();

function lockBodyScroll(modalId) {
    if (modalId) {
        if (activeScrollLocks.has(modalId)) return;
        activeScrollLocks.add(modalId);
    }
    if (bodyScrollLockCount === 0) {
        savedScrollY = window.scrollY;
        document.body.style.position = "fixed";
        document.body.style.top = `-${savedScrollY}px`;
        document.body.style.width = "100%";
    }
    bodyScrollLockCount++;
}

function unlockBodyScroll(modalId) {
    if (modalId) {
        if (!activeScrollLocks.has(modalId)) return;
        activeScrollLocks.delete(modalId);
    }
    bodyScrollLockCount = Math.max(0, bodyScrollLockCount - 1);
    if (bodyScrollLockCount === 0) {
        document.body.style.position = "";
        document.body.style.top = "";
        document.body.style.width = "";
        window.scrollTo(0, savedScrollY);
    }
}

// Settings sheet - account actions (Sign Out / Delete Account) and
// preferences (notifications, streaming region), reached from the gear
// icon on Home's hero card rather than sitting permanently on Home.
// v1.0.0: Settings is a page like Home and Library (Hanu), not a window.
// The element keeps its old id so its styles still apply.
function openSettingsSheet() {
    showPage("settings");
}
// v1.0.17 (Hanu): People lives in Profile - open Profile and go to it.
function openProfilePeople() {
    setProfileTab("people", { scroll: true });
}

function prepareSettingsPage() {
    const page = document.getElementById("settingsModal");
    if (!page) return;
    try { renderSettingsExtras(); } catch (e) { console.warn("Settings extras:", e); }
    try { placePeopleUI("profile"); peopleWatching = null; markAcceptsSeen(); renderPeople(); } catch (e) { console.warn("Profile people:", e); }
    // v1.0.5: like Home, the picture of a show you watched last glows
    // behind the top.
    try {
        applyProfileBackdrop();
        const handleAccent = document.getElementById("settingsHandleAccent");
        if (handleAccent) handleAccent.textContent = profileSinceAccent();
    } catch (e) {}
    const acct = document.querySelector(".sidebar-account");
    if (acct) acct.classList.add("active");
    try { applyProfileTab(); } catch (e) {}
}

function closeSettingsSheet() {
    const page = document.getElementById("settingsModal");
    if (page && page.classList.contains("active")) showPage("home");
}

// Kept, but it can no longer fire in practice: .modal-sheet fills
// #settingsModal edge to edge, so there is no backdrop left to tap. It
// stays as a harmless guard rather than being removed, because the
// onclick is still on the element and dropping one without the other
// leaves an unresolved handler.
function closeSettingsOutside(event) {
    if (event.target.id === "settingsModal") closeSettingsSheet();
}





// Privacy & Terms is built into the app (v1.12) - it used to be a separate
// page loaded in an iframe. Opening it adds #privacy to the address, so the
// browser back button closes it and novawatch.site/#privacy (or the old
// /privacy-terms/ address, which forwards here) opens it directly. The path
// argument is kept so the existing callers don't need to change.
const LEGAL_HASH = "#privacy";
let legalPushedHistory = false;

function showLegalModal() {
    const modal = document.getElementById("pageOverlayModal");
    const body = document.getElementById("legalBody");
    if (body) body.scrollTop = 0;
    if (modal.classList.contains("open")) return;
    modal.classList.add("open");
    lockBodyScroll("pageOverlayModal");
}

function openPageOverlay(path) {
    showLegalModal();
    if (location.hash === LEGAL_HASH) return;
    try {
        history.pushState({ novawatchOverlay: "privacy" }, "", LEGAL_HASH);
        legalPushedHistory = true;
    } catch (err) {
        console.error("pushState failed while opening Privacy & Terms:", err);
    }
}

// fromPopstate is true when this is called in response to the browser's
// back button (history already moved) - in that case there's nothing
// left to pop, so calling history.back() again would skip an extra entry.
function closePageOverlay(fromPopstate = false) {
    document.getElementById("pageOverlayModal").classList.remove("open");
    unlockBodyScroll("pageOverlayModal");
    if (fromPopstate) { legalPushedHistory = false; return; }
    if (legalPushedHistory) {
        legalPushedHistory = false;
        history.back();
    } else if (location.hash === LEGAL_HASH) {
        // Opened straight from a #privacy link: there's no app entry to go
        // back to, so just drop the hash instead of leaving the site.
        try { history.replaceState(null, "", location.pathname + location.search); } catch (err) {}
    }
}

window.addEventListener("popstate", () => {
    const isOpen = document.getElementById("pageOverlayModal").classList.contains("open");
    if (location.hash === LEGAL_HASH) {
        if (!isOpen) showLegalModal();
    } else if (isOpen) {
        closePageOverlay(true);
    }
});

// novawatch.site/#privacy (and the old /privacy-terms/ address, which
// forwards to it) opens Privacy & Terms on load, signed in or not.
if (location.hash === LEGAL_HASH) {
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", showLegalModal, { once: true });
    } else {
        setTimeout(showLegalModal, 0);
    }
}

// Opens the themed confirmation dialog instead of a native browser
// confirm() - the actual deletion only runs from confirmDeleteAccount()
// below, once the person taps "Delete" inside it.
// The one account that must not be deletable. Checked in BOTH entry
// points below rather than just the confirm step: opening a "this cannot
// be undone" dialog you're not allowed to complete is a worse experience
// than never opening it.
//
// This is a UX guard, not a security boundary - anything enforced only in
// the browser can be bypassed by calling the SDK directly from a console.
// The real protection is the matching Firestore rule (see
// firestore-rules.md), which refuses to delete this account's documents
// server-side no matter where the request comes from.
// How long a deleted account can still be recovered. After this, the
// scheduled purge job removes the Firestore data, releases the username
// and deletes the Auth account for real.
const ACCOUNT_GRACE_DAYS = 30;

/* =========================================================
   ACCOUNT RECOVERY
   Deleting an account is a soft delete (see confirmDeleteAccount): the
   data stays put and the profile is stamped with deletedAt/purgeAfter.
   Signing back in during the grace period lands here instead of the app,
   with the choice to restore or to go ahead and delete now.
========================================================= */

// Returns { deletedAt, purgeAfter, daysLeft } if this account is pending
// deletion, otherwise null. Reads the profile doc directly rather than
// going through loadUserProfile(), because that populates app state for a
// session this account shouldn't be starting yet.
// v1.12.11: quicker sign-in. The profile doc and the library are asked
// for the moment someone is signed in, at the same time as the
// pending-deletion check, instead of one after the other. proceedToApp()
// then uses those same answers rather than asking Firestore again.
let signInPrefetch = null;
function startSignInPrefetch(uid) {
    if (signInPrefetch && signInPrefetch.uid === uid && (Date.now() - signInPrefetch.at) < 30000) return signInPrefetch;
    const userDoc = db.collection("users").doc(uid).get();
    const library = db.collection("users").doc(uid).collection("library").get();
    userDoc.catch(() => {}); library.catch(() => {});
    signInPrefetch = { uid, at: Date.now(), userDoc, library };
    return signInPrefetch;
}
function takeSignInPrefetch(uid) {
    const p = signInPrefetch;
    signInPrefetch = null;
    return (p && p.uid === uid && (Date.now() - p.at) < 30000) ? p : null;
}

async function getPendingDeletion(uid) {
    try {
        const pre = signInPrefetch && signInPrefetch.uid === uid ? signInPrefetch : null;
        const snap = await (pre ? pre.userDoc : db.collection("users").doc(uid).get());
        if (!snap.exists) return null;
        const data = snap.data() || {};
        if (!data.deletedAt) return null;

        const purgeAfter = data.purgeAfter
            ? new Date(data.purgeAfter)
            : new Date(new Date(data.deletedAt).getTime() + ACCOUNT_GRACE_DAYS * 86400000);
        const msLeft = purgeAfter.getTime() - Date.now();
        return {
            deletedAt: data.deletedAt,
            purgeAfter: purgeAfter.toISOString(),
            // Ceil, so the last partial day still reads as "1 day left"
            // rather than "0 days left" while recovery is genuinely still
            // possible.
            daysLeft: Math.max(0, Math.ceil(msLeft / 86400000))
        };
    } catch (err) {
        // A read failure here must NOT silently let the account through to
        // the app as if nothing were pending - but it also shouldn't lock
        // someone out of their own account over a transient network error.
        // Returning null favours access; the purge job is the backstop.
        console.warn("Couldn't check deletion status:", err);
        return null;
    }
}

function showRecoveryScreen(user, pending) {
    const screen = document.getElementById("recoveryScreen");
    if (!screen) return;
    document.getElementById("authScreen").style.display = "none";
    document.querySelector(".app").style.display = "none";

    let days = Number(pending && pending.daysLeft);
    if (!Number.isFinite(days)) {
        const ms = pending && pending.purgeAfter ? new Date(pending.purgeAfter).getTime() - Date.now() : NaN;
        days = Number.isFinite(ms) ? Math.max(0, Math.ceil(ms / 86400000)) : ACCOUNT_GRACE_DAYS;
    }
    document.getElementById("recoveryDays").textContent =
        days === 1 ? "1 day left" : `${days} days left`;
    document.getElementById("recoveryBody").textContent =
        `This account is scheduled for deletion. Everything is still here - your library, watch history and achievements - and restoring it puts it all back exactly as it was. After that it's permanently deleted and can't be recovered.`;
    clearInlineMessage("recoveryError");
    screen.style.display = "flex";
}

async function restoreAccount() {
    const btn = document.getElementById("restoreAccountBtn");
    if (btn) { btn.disabled = true; btn.textContent = "Restoring..."; }
    clearInlineMessage("recoveryError");
    try {
        const user = auth.currentUser;
        if (!user) throw new Error("no user");
        // Deleting the fields rather than setting them to null, so a
        // restored account is indistinguishable from one that was never
        // deleted - the purge job looks for the presence of deletedAt.
        await db.collection("users").doc(user.uid).update({
            deletedAt: firebase.firestore.FieldValue.delete(),
            purgeAfter: firebase.firestore.FieldValue.delete()
        });
        document.getElementById("recoveryScreen").style.display = "none";
        // Full reload rather than calling proceedToApp directly: the
        // session was never initialised (no listeners, no library), and a
        // reload is the one path already known to set all of that up
        // correctly rather than a second partial copy of it.
        window.location.reload();
    } catch (err) {
        console.error("Restore failed:", err);
        showInlineMessage("recoveryError", "Couldn't restore your account. Please try again.", "error");
        if (btn) { btn.disabled = false; btn.textContent = "Restore My Account"; }
    }
}

function signOutFromRecovery() {
    document.getElementById("recoveryScreen").style.display = "none";
    auth.signOut();
}


const PROTECTED_USERNAME = "novawatch";

function isProtectedAccount() {
    return (state.username || "").toLowerCase() === PROTECTED_USERNAME;
}

function handleDeleteAccount() {
    if (!auth || !auth.currentUser) return;
    if (isProtectedAccount()) {
        showErrorToast("This account is protected and can't be deleted.");
        return;
    }
    const modal = document.getElementById("deleteAccountModal");
    if (modal.classList.contains("open")) return;
    clearInlineMessage("deleteAccountError");
    modal.classList.add("open");
    lockBodyScroll("deleteAccountModal");
}

function closeDeleteAccountModal() {
    document.getElementById("deleteAccountModal").classList.remove("open");
    unlockBodyScroll("deleteAccountModal");
}

function closeDeleteAccountModalOutside(event) {
    if (event.target.id === "deleteAccountModal") closeDeleteAccountModal();
}

async function confirmDeleteAccount() {
    if (!auth || !auth.currentUser) return;
    // Re-checked here too. handleDeleteAccount() already blocks opening
    // the dialog, but this is the function that actually destroys data -
    // it shouldn't rely on a caller elsewhere having checked first.
    if (isProtectedAccount()) {
        showInlineMessage("deleteAccountError", "This account is protected and can't be deleted.", "error");
        return;
    }

    const user = auth.currentUser;
    const btn = document.getElementById("confirmDeleteBtn");
    if (btn) {
        btn.disabled = true;
        btn.textContent = "Deleting...";
    }
    clearInlineMessage("deleteAccountError");

    // SOFT delete. Nothing is destroyed here - the profile doc is stamped
    // with deletedAt and the person is signed out. A scheduled job
    // (purge-deleted-accounts.js) does the real deletion once the grace
    // period has passed.
    //
    // Three things must deliberately NOT happen yet:
    //   1. The Firebase Auth account stays alive. Deleting it is what makes
    //      the old flow irreversible - with no account there is nothing to
    //      sign in to, so there is no way to ask for a restore.
    //   2. The username stays reserved. Releasing it immediately would let
    //      someone else claim it during the grace period, and recovery
    //      would then land on an account whose name is gone.
    //   3. Library and archivedShows are untouched, which is the entire
    //      point - that is the data being recovered.
    async function attemptDelete() {
        // Take the user-search profile down straight away, so nobody can
        // find the account during the recovery window. Restoring the
        // account brings it back from the saved privacy switches.
        try { await removePublicProfile(user.uid); } catch (e) { console.warn("Couldn't remove public profile:", e); }
        try { await deleteWidgetFeed(); } catch (e) {}
        await deleteMyFollowDocs(user.uid);
        await db.collection("users").doc(user.uid).set({
            deletedAt: new Date().toISOString(),
            // Stored so the purge job and the recovery screen agree on the
            // deadline even if ACCOUNT_GRACE_DAYS is changed later - an
            // account already in the grace period keeps the window it was
            // given, rather than silently gaining or losing days.
            purgeAfter: new Date(Date.now() + ACCOUNT_GRACE_DAYS * 86400000).toISOString()
        }, { merge: true });
        await auth.signOut();
    }

    try {
        await attemptDelete();
        closeDeleteAccountModal();
        showToast("Your account has been scheduled for deletion.", "success");
    } catch (err) {
        if (err.code === "auth/requires-recent-login") {
            const reauthed = await reauthenticateCurrentUser(user);
            if (!reauthed) {
                // The modal stays open here (reauthentication was
                // cancelled, not the deletion itself failing) - needs to
                // actually say so, since nothing else about the screen
                // changes to indicate it.
                showInlineMessage("deleteAccountError", "Account deletion cancelled - please try again.");
            } else {
                try {
                    await attemptDelete();
                    closeDeleteAccountModal();
                    showToast("Your account has been scheduled for deletion.", "success");
                } catch (err2) {
                    console.error("Account deletion failed after reauthentication:", err2);
                    showInlineMessage("deleteAccountError", "Couldn't delete your account. Please try again.");
                }
            }
        } else {
            console.error("Account deletion failed:", err);
            showInlineMessage("deleteAccountError", "Couldn't delete your account. Please try again.");
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = "Delete";
        }
    }
}

// Only touches the DOM if the newly-generated HTML actually differs from
// what's already there. A periodic background sync calling a render
// function every few minutes (see refreshActivePage below) was rebuilding
// every poster/thumbnail <img> from scratch each time it ran, EVEN WHEN
// NOTHING had actually changed - which is what was causing posters to
// visibly flash app-wide every sync cycle: destroying and recreating an
// image element forces a fresh load/paint cycle even when the browser
// serves the identical image instantly from its own cache. Used by every
// render function that can be re-triggered by something other than a
// direct user action (a sync, a periodic refresh), not just the ones
// wired to a button tap.
// Compares against the last string this function wrote rather than
// reading el.innerHTML back, which forces the browser to re-serialize the
// whole subtree (slow on a big library grid).
const lastWrittenHTML = new WeakMap();
// v1.0.29 (Hanu): search results slide in one after another and swap
// smoothly as you type. Results that stay glide to their new spot, new ones
// slide up in sequence, and ones that drop out fade away where they were,
// instead of the whole list flashing. Only what's on screen is animated.
const NV_EASE = "cubic-bezier(.22,1,.36,1)";
function nvMotionOn() {
    return document.documentElement.classList.contains("nv-motion") && !!window.Element.prototype.animate
        && !(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
}
function nvFlipKey(el) {
    const k = el.getAttribute("data-flip-key") || el.getAttribute("data-uid") || el.getAttribute("onclick") || el.id || el.getAttribute("data-id");
    if (k) return k;
    // Headings and empty messages are known by their own words.
    if (el.matches(".category-title, .empty-state")) return el.className + ":" + ((el.firstElementChild || el).textContent || "").trim();
    return null;
}
function nvFlipSwap(container, itemSel, mutate) {
    if (!container || !nvMotionOn()) { mutate(); return; }
    const vh = window.innerHeight || 800;
    const shown = el => !el.hidden && !el.closest("[hidden]") && !el.classList.contains("nv-ghost");
    const isSkel = el => el.classList.contains("skeleton") || !!el.querySelector(".skeleton, [class*='sk-']") || !!el.closest(".sk-grid");
    const before = new Map();
    container.querySelectorAll(itemSel).forEach(el => {
        if (!shown(el) || isSkel(el)) return;
        const k = nvFlipKey(el); if (!k) return;
        const r = el.getBoundingClientRect(); if (!r.width) return;
        before.set(k, { r, el, parent: el.parentElement });
    });
    mutate();
    const seenKeys = new Set();
    let n = 0;
    container.querySelectorAll(itemSel).forEach(el => {
        if (!shown(el) || isSkel(el)) return;
        const r = el.getBoundingClientRect(); if (!r.width) return;
        const k = nvFlipKey(el);
        if (k) seenKeys.add(k);
        if (r.bottom < 0 || r.top > vh) return;
        const b = k && before.get(k);
        if (b) {
            const dx = b.r.left - r.left, dy = b.r.top - r.top;
            if (Math.abs(dx) + Math.abs(dy) > 1) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 340, easing: NV_EASE });
        } else {
            el.animate([{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }],
                { duration: 360, delay: Math.min(n++, 12) * 32, easing: NV_EASE, fill: "backwards" });
        }
    });
    // Results that dropped out fade where they stood, inside their own list.
    let g = 0;
    before.forEach((b, k) => {
        if (seenKeys.has(k) || g >= 12) return;
        const parent = b.parent;
        if (!parent || !parent.isConnected || b.r.bottom < 0 || b.r.top > vh) return;
        g++;
        const ghost = b.el.cloneNode(true);
        ghost.removeAttribute("onclick"); ghost.removeAttribute("id"); ghost.removeAttribute("data-id");
        ghost.hidden = false; ghost.classList.add("nv-ghost"); ghost.setAttribute("aria-hidden", "true");
        if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
        const pr = parent.getBoundingClientRect();
        Object.assign(ghost.style, { position: "absolute", left: (b.r.left - pr.left + parent.scrollLeft) + "px", top: (b.r.top - pr.top + parent.scrollTop) + "px",
            width: b.r.width + "px", height: b.r.height + "px", margin: "0", pointerEvents: "none", zIndex: "0" });
        parent.appendChild(ghost);
        const kill = () => { if (ghost.isConnected) ghost.remove(); };
        const a = ghost.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.94)" }], { duration: 200, easing: "ease-out", fill: "forwards" });
        a.onfinish = kill; setTimeout(kill, 500);
    });
}
const NV_LIB_SWAP = ".card, .empty-state, .category-block > .category-title";
// True for a short while after someone types in a search bar, so only the
// results of typing slide, not every redraw of the list.
let nvSearchTypedAt = 0;
function nvSearchRecent() { return performance.now() - nvSearchTypedAt < 6000; }
document.addEventListener("input", e => {
    const t = e.target;
    if (t && (t.id === "onlineSearchInput" || t.id === "librarySearchInput" || t.id === "upcomingSearchInput")) nvSearchTypedAt = performance.now();
}, true);

function setInnerHTMLIfChanged(el, html) {
    if (!el) return false;
    if (lastWrittenHTML.get(el) === html && el.childElementCount + el.childNodes.length > 0) return false;
    // v1.0.27 (Hanu): update only what changed instead of redrawing the whole
    // block, so marking something watched doesn't make the page flash or a
    // row you scrolled along jump back to its start.
    const wasLoading = !!el.querySelector(".skeleton, .is-skel, [class*='sk-'], .mq-skel");
    if (el.childNodes.length) {
        try {
            const tpl = document.createElement("template");
            tpl.innerHTML = html;
            // Rows that scroll sideways keep exactly where you left them (the
            // browser would otherwise nudge them as tiles move around).
            const rails = [...el.querySelectorAll(".mq-rail, .ex-rail, [data-keep-scroll]")].map(r => [r, r.scrollLeft]);
            morphChildren(el, tpl.content);
            rails.forEach(([r, x]) => { if (r.isConnected && r.scrollLeft !== x) r.scrollLeft = x; });
        } catch (e) { el.innerHTML = html; }
    } else {
        el.innerHTML = html;
    }
    lastWrittenHTML.set(el, html);
    // v1.0.28: when loading placeholders give way to the real content, it
    // fades in softly instead of popping in.
    if (wasLoading && el.animate && document.documentElement.classList.contains("nv-motion")
        && !el.querySelector(".skeleton, .is-skel, [class*='sk-'], .mq-skel")) {
        el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 280, easing: "cubic-bezier(.22,1,.36,1)" });
    }
    return true;
}

// Things the page sets on its own after drawing, which a redraw keeps.
const MORPH_KEEP_ATTRS = new Set(["data-placed", "data-swipe-ready"]);
function morphKey(n) {
    if (n.nodeType !== 1) return null;
    return n.id || n.getAttribute("data-id") || n.getAttribute("data-uid") || n.getAttribute("onclick") || null;
}
function morphAttrs(from, to) {
    for (const a of [...from.attributes]) {
        // A picture that failed to load hides itself with a style; keep that.
        if (!to.hasAttribute(a.name) && !MORPH_KEEP_ATTRS.has(a.name) && !(a.name === "open" && from.tagName === "DETAILS")
            && !(a.name === "style" && from.tagName === "IMG")
            // v1.2.1: keep what makes a clickable poster or row reachable by keyboard.
            && !((a.name === "tabindex" || a.name === "role") && to.hasAttribute("onclick"))) from.removeAttribute(a.name);
    }
    for (const a of [...to.attributes]) {
        if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
    }
}
function morphNode(from, to) {
    if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) {
        from.replaceWith(to.cloneNode(true));
        return;
    }
    if (from.nodeType !== 1) {
        if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
        return;
    }
    morphAttrs(from, to);
    if (from.tagName === "TEXTAREA") return;
    morphChildren(from, to);
}
function morphChildren(fromParent, toParent) {
    const olds = [...fromParent.childNodes];
    const keyed = new Map();
    olds.forEach(n => { const k = morphKey(n); if (k && !keyed.has(k)) keyed.set(k, n); });
    const used = new Set();
    let free = 0;
    const takeFree = (name) => {
        for (let i = free; i < olds.length; i++) {
            const n = olds[i];
            if (used.has(n) || morphKey(n)) continue;
            if (n.nodeName === name) { if (i === free) free++; return n; }
        }
        return null;
    };
    let ref = fromParent.firstChild;
    for (const nn of [...toParent.childNodes]) {
        const k = morphKey(nn);
        let match = k ? keyed.get(k) : takeFree(nn.nodeName);
        if (match && used.has(match)) match = null;
        if (match) {
            used.add(match);
            if (match !== ref) fromParent.insertBefore(match, ref);
            else ref = ref.nextSibling;
            const before = match.previousSibling;
            morphNode(match, nn);
            // morphNode may have swapped the node for a new one.
            const cur = before ? before.nextSibling : fromParent.firstChild;
            used.add(cur);
            ref = cur.nextSibling;
        } else {
            const node = nn.cloneNode(true);
            fromParent.insertBefore(node, ref);
            used.add(node);
        }
    }
    olds.forEach(n => { if (!used.has(n) && n.parentNode === fromParent) n.remove(); });
}

function refreshActivePage() {
    if (document.getElementById("libraryPage").classList.contains("active")) {
        renderLibrarySection();
    }
    if (document.getElementById("homePage").classList.contains("active")) renderHomeTab();
    if (document.getElementById("upcomingPage").classList.contains("active")) {
        renderUpcomingSection();
    }
    updateHomeUI();
    checkAchievements();
}

/* =========================================================
   AUTOMATIC TV SHOW, MOVIE & EPISODE UPDATES & RELEASE ALERTS
========================================================= */
// Guards against overlapping passes (e.g. the periodic timer firing while a
// manual refresh, or the post-sign-in check, is still in flight).
let isSyncingLibrary = false;

// Tracks which items currently have a TMDB refresh in flight (keyed by
// item.id), each holding the in-progress promise. Prevents redundant
// duplicate network calls when the periodic background sync and an
// on-open modal refresh happen to land on the same item at the same time.
const itemRefreshesInFlight = new Map();

// v1.0.24 (Hanu): a show's poster follows its current season - the
// newest season that has started airing and has a poster of its own -
// falling back to the show's main poster. Films keep TMDB's main poster.
// A poster you picked yourself is never replaced (see customPoster).
function tmdbShowPosterPath(showData) {
    if (!showData) return null;
    const today = new Date().toISOString().slice(0, 10);
    const started = (showData.seasons || [])
        .filter(s => s && s.season_number > 0 && s.poster_path && s.air_date && s.air_date <= today)
        .sort((a, b) => b.season_number - a.season_number);
    return started.length ? started[0].poster_path : (showData.poster_path || null);
}

function refreshItemFromTMDB(item, fresh = false) {
    if (!item.tmdbId) return Promise.resolve({ changed: false, failed: false });

    if (itemRefreshesInFlight.has(item.id)) {
        return itemRefreshesInFlight.get(item.id);
    }

    const promise = refreshItemFromTMDBInternal(item, fresh).finally(() => {
        itemRefreshesInFlight.delete(item.id);
    });

    itemRefreshesInFlight.set(item.id, promise);
    return promise;
}

// Comprehensive background sync: refreshes EVERY TMDB-sourced field on every
// library item (title, year, poster, backdrop, description, status, rating,
// season/episode counts, next-air date, full episode list, streaming
// providers/cinema status) while always preserving user-specific data
// (watched flags, favourites, stop/finished state, lastWatchedAt, etc).
// Only items whose TMDB data actually changed are written back to Firebase
// (saveItem uses merge:true), so unaffected library entries cost nothing.
// Items refreshed within this window are skipped by the automatic pass
// (the details page still refreshes its own title the moment it opens).
// A manual refresh from Settings passes force=true to do everything.
const ITEM_REFRESH_MIN_AGE_MS = 6 * 60 * 60 * 1000;
const ITEM_REFRESH_LOG_KEY = "novawatch-itemRefreshLog";
function readItemRefreshLog() {
    try { return JSON.parse(localStorage.getItem(ITEM_REFRESH_LOG_KEY) || "{}") || {}; } catch (e) { return {}; }
}
function writeItemRefreshLog(log) {
    try { localStorage.setItem(ITEM_REFRESH_LOG_KEY, JSON.stringify(log)); } catch (e) {}
}

// v1.12.11: returns what happened ({ checked, updated, failed }) so the
// Settings refresh can say so. A forced refresh that lands while the
// automatic pass is running used to return straight away and report "Up
// to date" without refreshing anything - it now waits for that pass and
// then does its own full one.
let librarySyncPromise = null;
async function checkLibraryForUpdates(force = false) {
    const stats = { checked: 0, updated: 0, failed: 0 };
    if (!state.library || state.library.length === 0) return stats;
    if (isSyncingLibrary) {
        if (!force) return stats;
        try { await librarySyncPromise; } catch (e) {}
        if (isSyncingLibrary) return stats;
    }
    isSyncingLibrary = true;
    let resolveSync;
    librarySyncPromise = new Promise(r => { resolveSync = r; });
    let updated = false;

    try {
        const log = readItemRefreshLog();
        const t = now();
        const queue = state.library.filter(item => item.tmdbId && (force || !log[item.id] || (t - log[item.id]) > ITEM_REFRESH_MIN_AGE_MS));
        // A few titles at a time instead of one by one - several times
        // faster on a big library, without flooding TMDB's rate limit.
        const CONCURRENCY = 4;
        let index = 0;
        const worker = async () => {
            while (index < queue.length) {
                const item = queue[index++];
                try {
                    const result = await refreshItemFromTMDB(item, force);
                    stats.checked++;
                    if (result.changed) { updated = true; stats.updated++; }
                    if (result.failed) stats.failed++;
                    else log[item.id] = now();
                } catch (e) { stats.failed++; /* skip this one, keep going */ }
            }
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
        writeItemRefreshLog(log);

        if (updated) {
            refreshActivePage();
        }

        setLastLibraryCheck(now());
    } finally {
        isSyncingLibrary = false;
        resolveSync();
    }
    return stats;
}

// Refreshes a single library item's TMDB-sourced fields (and watch
// availability) in place, preserving user-specific data (watched flags,
// stop/finished state, lastWatchedAt, etc). Returns true if anything
// actually changed (and was saved), false otherwise. Shared by the
// periodic background sync above and by the details modal below, which
// calls this the moment it opens so info is never stale even if the last
// background pass hasn't run recently.
async function refreshItemFromTMDBInternal(item, fresh = false) {
    if (!item.tmdbId) return { changed: false, failed: false };
    // A manual refresh skips the browser's copy of TMDB's answers, so it
    // really gets TMDB's latest data.
    const fetchOpts = fresh ? { cache: "no-cache" } : undefined;
    let changed = false;
    let failed = false;

    try {
                if (item.type === 'movie') {
                    const res = await fetch(`https://api.themoviedb.org/3/movie/${item.tmdbId}?api_key=${TMDB_API_KEY}`, fetchOpts);
                    // A TMDB error (rate limit, outage) used to count as
                    // "checked, nothing new" and was skipped for 6 hours.
                    if (!res.ok) return { changed: false, failed: true };
                    const movieData = await res.json();
                    if (!movieData || !movieData.id) return { changed: false, failed: true };

                    const newTitle = movieData.title || item.title;
                    const newYear = movieData.release_date ? movieData.release_date.substring(0, 4) : item.year;
                    // A custom poster/backdrop (picked via long-press) is never
                    // overwritten by this background refresh - only TMDB's own
                    // "primary" image gets auto-updated.
                    const newPoster = item.customPoster ? item.poster : (movieData.poster_path ? `https://image.tmdb.org/t/p/w500${movieData.poster_path}` : item.poster);
                    const newBackdrop = item.customBackdrop ? item.backdrop : (movieData.backdrop_path ? `https://image.tmdb.org/t/p/w780${movieData.backdrop_path}` : item.backdrop);
                    const newDescription = movieData.overview || item.description;
                    const newRuntime = movieData.runtime ? `${movieData.runtime} min` : item.runtime;
                    const newReleaseDate = movieData.release_date ? tmdbDateToISO(movieData.release_date) : item.releaseDate;
                    const newStatus = movieData.status || item.status || '';
                    const newRating = (typeof movieData.vote_average === 'number' && movieData.vote_average > 0)
                        ? movieData.vote_average.toFixed(1)
                        : (item.rating || '');
                    const newCollectionName = movieData.belongs_to_collection ? movieData.belongs_to_collection.name : (item.collectionName || null);
                    if (movieData.belongs_to_collection && !item.collectionId) item.collectionId = movieData.belongs_to_collection.id;

                    if (
                        item.title !== newTitle ||
                        item.year !== newYear ||
                        item.poster !== newPoster ||
                        item.backdrop !== newBackdrop ||
                        item.description !== newDescription ||
                        item.runtime !== newRuntime ||
                        item.releaseDate !== newReleaseDate ||
                        item.status !== newStatus ||
                        item.rating !== newRating ||
                        (item.collectionName || null) !== newCollectionName
                    ) {
                        item.title = newTitle;
                        item.year = newYear;
                        item.poster = newPoster;
                        item.backdrop = newBackdrop;
                        item.description = newDescription;
                        item.runtime = newRuntime;
                        item.releaseDate = newReleaseDate;
                        item.status = newStatus;
                        item.rating = newRating;
                        item.collectionName = newCollectionName;
                        item.collectionId = movieData.belongs_to_collection ? movieData.belongs_to_collection.id : null;

                        await saveItem(item);
                        changed = true;
                    }
                } else {
                    // TV Shows: refresh show-level metadata AND the full episode/season list.
                    // external_ids appended so resolveTVmazeShow() below has an
                    // IMDB id for an exact TVmaze lookup, without a second round-trip.
                    const res = await fetch(`https://api.themoviedb.org/3/tv/${item.tmdbId}?api_key=${TMDB_API_KEY}&append_to_response=external_ids`, fetchOpts);
                    if (!res.ok) return { changed: false, failed: true };
                    const showData = await res.json();
                    if (!showData || !showData.seasons) return { changed: false, failed: true };
                    const validSeasons = showData.seasons.filter(s => s.season_number > 0);
                    const seasonsData = await Promise.all(validSeasons.map(season => fetchTMDBSeason(item.tmdbId, season.season_number, fresh)));
                    if (validSeasons.length && seasonsData.some(d => !d)) failed = true;

                    // Real per-episode timing (see the TV EPISODE RELEASE TIMING
                    // block near tmdbDateToISO) - resolved every sync so a show
                    // that only just got picked up by a network TVmaze tracks
                    // (or one whose schedule changed) picks that up here, not
                    // just at add time. resolveTVmazeShow() mutates item.tvmazeId
                    // as a caching side effect - captured before/after so that
                    // first-time resolution gets saved even on a sync where
                    // nothing else about the show happened to change (otherwise
                    // it'd never persist and every sync would re-search TVmaze
                    // from scratch, forever).
                    const prevTvmazeId = item.tvmazeId;
                    const tvmazeShow = await resolveTVmazeShow(item, showData, showData.external_ids && showData.external_ids.imdb_id);
                    const broadcastTimingMap = buildBroadcastTimingMap(tvmazeShow);
                    const tvmazeIdChanged = item.tvmazeId !== prevTvmazeId;

                    // BUG FIX (shared logic - see buildEpisodesFromSeasons()):
                    // a season whose fetch still failed even after
                    // fetchTMDBSeason()'s retry falls back to that season's
                    // EXISTING episodes, completely untouched, instead of being
                    // silently dropped. This is the actual cause of a
                    // previously-watched season disappearing on its own: without
                    // the fallback, newEpisodes wholesale-replaces item.episodes
                    // further down as long as ANY season succeeded, so one
                    // transient failure for one season out of several used to be
                    // enough to permanently wipe that season's episodes - watched
                    // history included - with no error shown anywhere.
                    const newEpisodes = buildEpisodesFromSeasons(validSeasons, seasonsData, item.episodes, broadcastTimingMap);

                    // Merge against the existing episode list: keep each episode's
                    // watched flag (and the date it was watched on - see
                    // setEpisodeWatched), but pick up any TMDB/TVmaze edit (renamed
                    // episode, fixed synopsis/still/air date/runtime/release timing).
                    // This runs on every periodic background sync, so skipping the
                    // watchedAt carryover here would quietly erase every
                    // per-episode watch date shortly after it was first set.
                    // Deliberately NOT sending a "new episode" notification from
                    // here - a new entry in TMDB's season data can (and usually
                    // does) mean an episode TMDB knows about well before it's
                    // actually released, not an episode that just dropped. The
                    // server-side push job (see send-release-notifications.js) is
                    // what actually gates real, on-the-day release notifications
                    // now that episodes carry a real releaseDate again.
                    let episodesChanged = false;
                    if (item.episodes && item.episodes.length > 0) {
                        const epMap = new Map();
                        item.episodes.forEach(ep => epMap.set(ep.id, ep));

                        newEpisodes.forEach(newEp => {
                            if (epMap.has(newEp.id)) {
                                const existing = epMap.get(newEp.id);
                                newEp.watched = existing.watched;
                                newEp.watchedAt = existing.watchedAt || null;
                                newEp.rewatchCount = existing.rewatchCount || 0;
                                newEp.rewatchedAt = existing.rewatchedAt || null;
                                if (
                                    existing.title !== newEp.title ||
                                    existing.overview !== newEp.overview ||
                                    existing.still !== newEp.still ||
                                    existing.runtime !== newEp.runtime ||
                                    existing.releaseDate !== newEp.releaseDate
                                ) {
                                    episodesChanged = true;
                                }
                            } else {
                                episodesChanged = true;
                            }
                        });

                        if (newEpisodes.length !== item.episodes.length) episodesChanged = true;
                    } else if (newEpisodes.length > 0) {
                        episodesChanged = true;
                    }

                    // Show-level metadata — refreshed the same way movies are above,
                    // plus TV-specific fields (status, season/episode counts, next air date).
                    const newTitle = showData.name || item.title;
                    const newYear = showData.first_air_date ? showData.first_air_date.substring(0, 4) : item.year;
                    // Same custom-image guard as the movie branch above.
                    const showPosterPath = tmdbShowPosterPath(showData);
                    const newPoster = item.customPoster ? item.poster : (showPosterPath ? `https://image.tmdb.org/t/p/w500${showPosterPath}` : item.poster);
                    const newBackdrop = item.customBackdrop ? item.backdrop : (showData.backdrop_path ? `https://image.tmdb.org/t/p/w780${showData.backdrop_path}` : item.backdrop);
                    const newDescription = showData.overview || item.description;
                    const newReleaseDate = showData.first_air_date ? tmdbDateToISO(showData.first_air_date) : item.releaseDate;
                    const newStatus = showData.status || item.status || '';
                    const newRating = (typeof showData.vote_average === 'number' && showData.vote_average > 0)
                        ? showData.vote_average.toFixed(1)
                        : (item.rating || '');
                    const newSeasonCount = (typeof showData.number_of_seasons === 'number') ? showData.number_of_seasons : item.numberOfSeasons;
                    const newEpisodeCount = (typeof showData.number_of_episodes === 'number') ? showData.number_of_episodes : item.numberOfEpisodes;

                    const metadataChanged = (
                        item.title !== newTitle ||
                        item.year !== newYear ||
                        item.poster !== newPoster ||
                        item.backdrop !== newBackdrop ||
                        item.description !== newDescription ||
                        item.releaseDate !== newReleaseDate ||
                        item.status !== newStatus ||
                        item.rating !== newRating ||
                        item.numberOfSeasons !== newSeasonCount ||
                        item.numberOfEpisodes !== newEpisodeCount
                    );

                    if (episodesChanged || metadataChanged || tvmazeIdChanged) {
                        if (newEpisodes.length > 0) item.episodes = newEpisodes;
                        item.title = newTitle;
                        item.year = newYear;
                        item.poster = newPoster;
                        item.backdrop = newBackdrop;
                        item.description = newDescription;
                        item.releaseDate = newReleaseDate;
                        item.status = newStatus;
                        item.rating = newRating;
                        item.numberOfSeasons = newSeasonCount;
                        item.numberOfEpisodes = newEpisodeCount;
                        // item.tvmazeId was already set in place by resolveTVmazeShow().

                        await saveItem(item);
                        changed = true;
                    }
                }
            } catch (err) {
                console.error(`Failed to check updates for item ${item.title}:`, err);
                failed = true;
            }

            try {
                const availability = await fetchWatchAvailability(item.tmdbId, item.type);
                const providersChanged = JSON.stringify(item.watchProviders || []) !== JSON.stringify(availability.providers);
                const cinemaChanged = !!item.inCinemas !== !!availability.inCinemas;
                const linkChanged = (item.watchLink || '') !== (availability.link || '');
                const ratingChanged = (item.contentRating || '') !== (availability.contentRating || '');

                if (providersChanged || cinemaChanged || linkChanged || ratingChanged) {
                    item.watchProviders = availability.providers;
                    item.inCinemas = availability.inCinemas;
                    item.watchLink = availability.link;
                    item.contentRating = availability.contentRating;
                    await saveItem(item);
                    changed = true;
                }
            } catch (availErr) {
                console.error(`Failed to refresh availability for ${item.title}:`, availErr);
            }

    return { changed, failed };
}

/* =========================================================
   WATCH ON (STREAMING AVAILABILITY & CINEMA STATUS)

   Where-to-watch data is region-specific - the same title can have a
   completely different set of providers (or none at all) depending on
   the country TMDB/JustWatch are asked about. This used to be a single
   hardcoded priority list (ZA, then US, then GB) applied to every user
   regardless of where they actually are, which meant anyone outside
   those three countries could silently see another country's catalog.

   That priority-list approach had a second, worse problem even after
   being made per-user: when TMDB has no data at all for someone's own
   region, falling through to the next region in the list doesn't mean
   "no info" - it means showing that OTHER country's providers (or, for
   cinema release dates, literally whichever country happened to be
   first in TMDB's response) as if it were the user's own. That's
   exactly the bug reported: streaming services that aren't actually
   available in the person's own country. getUserRegion() below is
   deliberately a single lookup, not a priority chain - if there's
   nothing for the user's own region, the honest result is nothing
   shown, not another country's answer.

   Each signed-in user has their own state.region (an ISO 3166-1
   country code), auto-detected once - via the browser's real
   Geolocation API when available/granted, reverse-geocoded to a
   country through a free client-side lookup, falling back to a
   locale-string guess when geolocation isn't available, is denied, or
   the reverse-geocode lookup fails for any reason - and editable any
   time from the "Streaming region" control on Home. See
   detectDefaultRegion(), selectRegion(), and the region-detection
   calls inside proceedToApp().
========================================================= */

// The full ISO 3166-1 list of populated countries/territories (sovereign
// states plus commonly-recognized territories with their own streaming
// catalogs, e.g. Hong Kong, Puerto Rico, Taiwan) - not everyone here will
// have TMDB/JustWatch provider data for every title, but that's now
// handled honestly: getUserRegion() only ever shows a region's own real
// data or nothing at all, never another country's data standing in for it
// (see the comment block above), so there's no harm in listing a region
// even where coverage is thin.
const SUPPORTED_REGIONS = [
    'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AR', 'AS', 'AT', 'AU',
    'AW', 'AZ', 'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BM',
    'BN', 'BO', 'BR', 'BS', 'BT', 'BW', 'BY', 'BZ', 'CA', 'CD', 'CF', 'CG',
    'CH', 'CI', 'CK', 'CL', 'CM', 'CN', 'CO', 'CR', 'CU', 'CV', 'CW', 'CY',
    'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE', 'EG', 'ER', 'ES',
    'ET', 'FI', 'FJ', 'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF', 'GG',
    'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GT', 'GU', 'GW', 'GY',
    'HK', 'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IQ', 'IR',
    'IS', 'IT', 'JE', 'JM', 'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN',
    'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS',
    'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK',
    'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW',
    'MX', 'MY', 'MZ', 'NA', 'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP',
    'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM',
    'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW', 'SA',
    'SB', 'SC', 'SD', 'SE', 'SG', 'SI', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR',
    'SS', 'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TG', 'TH', 'TJ', 'TL',
    'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'US', 'UY',
    'UZ', 'VA', 'VC', 'VE', 'VG', 'VI', 'VN', 'VU', 'WS', 'XK', 'YE', 'YT',
    'ZA', 'ZM', 'ZW'
];

const REGION_NAMES = {
    AD: 'Andorra', AE: 'United Arab Emirates', AF: 'Afghanistan',
    AG: 'Antigua and Barbuda', AI: 'Anguilla', AL: 'Albania', AM: 'Armenia',
    AO: 'Angola', AR: 'Argentina', AS: 'American Samoa', AT: 'Austria',
    AU: 'Australia', AW: 'Aruba', AZ: 'Azerbaijan',
    BA: 'Bosnia and Herzegovina', BB: 'Barbados', BD: 'Bangladesh',
    BE: 'Belgium', BF: 'Burkina Faso', BG: 'Bulgaria', BH: 'Bahrain',
    BI: 'Burundi', BJ: 'Benin', BM: 'Bermuda', BN: 'Brunei', BO: 'Bolivia',
    BR: 'Brazil', BS: 'Bahamas', BT: 'Bhutan', BW: 'Botswana', BY: 'Belarus',
    BZ: 'Belize', CA: 'Canada', CD: 'DR Congo',
    CF: 'Central African Republic', CG: 'Congo', CH: 'Switzerland',
    CI: 'Ivory Coast', CK: 'Cook Islands', CL: 'Chile', CM: 'Cameroon',
    CN: 'China', CO: 'Colombia', CR: 'Costa Rica', CU: 'Cuba',
    CV: 'Cape Verde', CW: 'Curacao', CY: 'Cyprus', CZ: 'Czech Republic',
    DE: 'Germany', DJ: 'Djibouti', DK: 'Denmark', DM: 'Dominica',
    DO: 'Dominican Republic', DZ: 'Algeria', EC: 'Ecuador', EE: 'Estonia',
    EG: 'Egypt', ER: 'Eritrea', ES: 'Spain', ET: 'Ethiopia', FI: 'Finland',
    FJ: 'Fiji', FM: 'Micronesia', FO: 'Faroe Islands', FR: 'France',
    GA: 'Gabon', GB: 'United Kingdom', GD: 'Grenada', GE: 'Georgia',
    GF: 'French Guiana', GG: 'Guernsey', GH: 'Ghana', GI: 'Gibraltar',
    GL: 'Greenland', GM: 'Gambia', GN: 'Guinea', GP: 'Guadeloupe',
    GQ: 'Equatorial Guinea', GR: 'Greece', GT: 'Guatemala', GU: 'Guam',
    GW: 'Guinea-Bissau', GY: 'Guyana', HK: 'Hong Kong', HN: 'Honduras',
    HR: 'Croatia', HT: 'Haiti', HU: 'Hungary', ID: 'Indonesia',
    IE: 'Ireland', IL: 'Israel', IM: 'Isle of Man', IN: 'India', IQ: 'Iraq',
    IR: 'Iran', IS: 'Iceland', IT: 'Italy', JE: 'Jersey', JM: 'Jamaica',
    JO: 'Jordan', JP: 'Japan', KE: 'Kenya', KG: 'Kyrgyzstan', KH: 'Cambodia',
    KI: 'Kiribati', KM: 'Comoros', KN: 'Saint Kitts and Nevis',
    KP: 'North Korea', KR: 'South Korea', KW: 'Kuwait', KY: 'Cayman Islands',
    KZ: 'Kazakhstan', LA: 'Laos', LB: 'Lebanon', LC: 'Saint Lucia',
    LI: 'Liechtenstein', LK: 'Sri Lanka', LR: 'Liberia', LS: 'Lesotho',
    LT: 'Lithuania', LU: 'Luxembourg', LV: 'Latvia', LY: 'Libya',
    MA: 'Morocco', MC: 'Monaco', MD: 'Moldova', ME: 'Montenegro',
    MF: 'Saint Martin', MG: 'Madagascar', MH: 'Marshall Islands',
    MK: 'North Macedonia', ML: 'Mali', MM: 'Myanmar', MN: 'Mongolia',
    MO: 'Macau', MP: 'Northern Mariana Islands', MQ: 'Martinique',
    MR: 'Mauritania', MS: 'Montserrat', MT: 'Malta', MU: 'Mauritius',
    MV: 'Maldives', MW: 'Malawi', MX: 'Mexico', MY: 'Malaysia',
    MZ: 'Mozambique', NA: 'Namibia', NC: 'New Caledonia', NE: 'Niger',
    NF: 'Norfolk Island', NG: 'Nigeria', NI: 'Nicaragua', NL: 'Netherlands',
    NO: 'Norway', NP: 'Nepal', NR: 'Nauru', NU: 'Niue', NZ: 'New Zealand',
    OM: 'Oman', PA: 'Panama', PE: 'Peru', PF: 'French Polynesia',
    PG: 'Papua New Guinea', PH: 'Philippines', PK: 'Pakistan', PL: 'Poland',
    PM: 'Saint Pierre and Miquelon', PR: 'Puerto Rico', PS: 'Palestine',
    PT: 'Portugal', PW: 'Palau', PY: 'Paraguay', QA: 'Qatar', RE: 'Reunion',
    RO: 'Romania', RS: 'Serbia', RU: 'Russia', RW: 'Rwanda',
    SA: 'Saudi Arabia', SB: 'Solomon Islands', SC: 'Seychelles', SD: 'Sudan',
    SE: 'Sweden', SG: 'Singapore', SI: 'Slovenia', SK: 'Slovakia',
    SL: 'Sierra Leone', SM: 'San Marino', SN: 'Senegal', SO: 'Somalia',
    SR: 'Suriname', SS: 'South Sudan', ST: 'Sao Tome and Principe',
    SV: 'El Salvador', SX: 'Sint Maarten', SY: 'Syria', SZ: 'Eswatini',
    TC: 'Turks and Caicos Islands', TD: 'Chad', TG: 'Togo', TH: 'Thailand',
    TJ: 'Tajikistan', TL: 'Timor-Leste', TM: 'Turkmenistan', TN: 'Tunisia',
    TO: 'Tonga', TR: 'Turkey', TT: 'Trinidad and Tobago', TV: 'Tuvalu',
    TW: 'Taiwan', TZ: 'Tanzania', UA: 'Ukraine', UG: 'Uganda',
    US: 'United States', UY: 'Uruguay', UZ: 'Uzbekistan', VA: 'Vatican City',
    VC: 'Saint Vincent and the Grenadines', VE: 'Venezuela',
    VG: 'British Virgin Islands', VI: 'U.S. Virgin Islands', VN: 'Vietnam',
    VU: 'Vanuatu', WS: 'Samoa', XK: 'Kosovo', YE: 'Yemen', YT: 'Mayotte',
    ZA: 'South Africa', ZM: 'Zambia', ZW: 'Zimbabwe'
};

// Ultimate fallback when the browser's locale can't be read at all (very
// old/locked-down browsers) rather than a completely unlocalized default.
const FALLBACK_REGION = 'ZA';

// Best-effort guess from the browser's own locale (e.g. "en-ZA" -> "ZA").
// This is the FALLBACK path now (see detectDefaultRegion below) - only
// reached when real device geolocation isn't available, was denied, or
// its reverse-geocode lookup failed. Still only ever a starting point -
// it can easily be wrong (a device left on "en-US" while physically in
// another country is common) - which is exactly why the result is
// stored as an editable, persisted preference rather than re-detected
// and silently overridden every session.
function detectDefaultRegionFromLocale() {
    try {
        const locales = (navigator.languages && navigator.languages.length)
            ? navigator.languages
            : [navigator.language].filter(Boolean);

        for (const locale of locales) {
            const parts = String(locale).split('-');
            if (parts.length > 1) {
                const region = parts[1].toUpperCase();
                if (SUPPORTED_REGIONS.includes(region)) return region;
            }
        }
    } catch (e) {
        // Ignore - fall through to the static default below.
    }
    return FALLBACK_REGION;
}

// The real, device-location-based detection path. Uses the browser's own
// Geolocation API (a permission prompt, same as any site asking for
// location) rather than just guessing from locale - genuinely knows
// where the device physically is rather than what language it's set to,
// which is exactly the case (a device left on the wrong locale) the
// locale guess above couldn't handle. Country-level accuracy is all
// that's needed here, so a coarse/network-based fix is fine - no reason
// to request high-accuracy GPS for this.
//
// Reverse-geocoded to a country via BigDataCloud's free client-side
// reverse-geocode endpoint (no API key, designed for exactly this
// client-only "coordinates -> country" use case). Every failure mode -
// no Geolocation API support, the person denies the permission prompt,
// a timeout, the reverse-geocode call itself failing, or the returned
// country not being one NovaWatch's region list supports - falls back
// to the locale guess rather than ever blocking sign-in on this.
function detectDefaultRegionViaGeolocation() {
    return new Promise((resolve) => {
        if (!("geolocation" in navigator)) {
            resolve(detectDefaultRegionFromLocale());
            return;
        }

        navigator.geolocation.getCurrentPosition(
            async (position) => {
                try {
                    const { latitude, longitude } = position.coords;
                    const res = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${latitude}&longitude=${longitude}&localityLanguage=en`);
                    const data = await res.json();
                    const code = data && data.countryCode ? String(data.countryCode).toUpperCase() : null;
                    resolve((code && SUPPORTED_REGIONS.includes(code)) ? code : detectDefaultRegionFromLocale());
                } catch (e) {
                    resolve(detectDefaultRegionFromLocale());
                }
            },
            () => {
                // Permission denied, position unavailable, or timed out -
                // never block sign-in on this, just fall back.
                resolve(detectDefaultRegionFromLocale());
            },
            { enableHighAccuracy: false, timeout: 8000, maximumAge: 3600000 }
        );
    });
}

// The single entry point every call site uses - tries real device
// geolocation first, falls back to the locale guess for anything that
// doesn't pan out. Async because the geolocation path is (the prompt
// and reverse-geocode lookup both take a moment); every call site is
// already inside an async context, so this is just one more `await`.
async function detectDefaultRegion() {
    return await detectDefaultRegionViaGeolocation();
}

// The single region every TMDB "watch/providers" and cinema-release lookup
// uses. Deliberately not a priority list - see the comment block above for
// why falling back to a different country's data was the actual bug.
function getUserRegion() {
    return (state.region || FALLBACK_REGION).toUpperCase();
}

// Builds the picker's row list once on DOMContentLoaded, same as the poster
// picker's grid - the option set itself never changes per-session, only
// which row is marked .selected (see syncRegionUI).
function populateRegionOptions() {
    const list = document.getElementById("regionOptionsList");
    if (!list) return;

    const sortedCodes = [...SUPPORTED_REGIONS].sort((a, b) =>
        REGION_NAMES[a].localeCompare(REGION_NAMES[b])
    );

    list.innerHTML = sortedCodes.map(code => `
        <div class="region-option-row" data-region-code="${code}" data-region-name="${REGION_NAMES[code]}" onclick="selectRegion('${code}')">
            <span>${REGION_NAMES[code]}</span>
            <svg class="icon icon-small region-option-check" viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>
        </div>
    `).join('');
}

// All 231 rows already exist in the DOM from populateRegionOptions - typing
// a query just toggles which are visible rather than re-rendering the list.
function filterRegionOptions(query) {
    const normalized = query.trim().toLowerCase();
    document.querySelectorAll("#regionOptionsList .region-option-row").forEach(row => {
        const name = (row.dataset.regionName || "").toLowerCase();
        row.style.display = name.includes(normalized) ? "" : "none";
    });
}

// Keeps the pill button's label and the picker's checkmark in sync with
// state.region - called once proceedToApp() has resolved a value (detected,
// loaded, or defaulted).
function syncRegionUI() {
    if (!state.region) return;

    const pillBtn = document.getElementById("regionPillBtn");
    if (pillBtn) pillBtn.textContent = REGION_NAMES[state.region] || state.region;

    document.querySelectorAll("#regionOptionsList .region-option-row").forEach(row => {
        row.classList.toggle("selected", row.dataset.regionCode === state.region);
    });
}

function openRegionPicker() {
    // Always open to the full, unfiltered list rather than wherever a
    // previous search was left - avoids "why can't I see all countries"
    // confusion from a forgotten filter.
    const modal = document.getElementById("regionPickerModal");
    const searchInput = document.getElementById("regionSearchInput");
    if (searchInput) {
        searchInput.value = "";
        searchInput.parentElement.classList.remove("has-text");
    }
    filterRegionOptions("");
    if (modal.classList.contains("open")) return;
    modal.classList.add("open");
    lockBodyScroll("regionPickerModal");
}

function closeRegionPicker() {
    document.getElementById("regionPickerModal").classList.remove("open");
    unlockBodyScroll("regionPickerModal");
}

function closeRegionPickerOutside(event) {
    if (event.target.id === "regionPickerModal") closeRegionPicker();
}

// Fired by tapping a row in the picker. A manual choice always wins over
// auto-detection from here on for this account.
async function selectRegion(newRegion) {
    if (!SUPPORTED_REGIONS.includes(newRegion)) return;
    const previousRegion = state.region;
    state.region = newRegion;
    syncRegionUI();
    closeRegionPicker();

    const saved = await saveUserProfile();
    if (!saved) {
        // Roll back so the UI doesn't keep showing a region that never
        // actually made it to Firestore - it'd revert on the next reload
        // anyway, so better to be upfront about it now.
        state.region = previousRegion;
        syncRegionUI();
        showErrorToast("Couldn't save region - check your connection and try again.");
        return;
    }

    showToast(`Streaming region set to ${REGION_NAMES[newRegion]}.`, "success");
    // Deliberately not force-refreshing every library item's stored watch
    // providers here - that's a TMDB call per item, which doesn't scale to
    // a large library. Existing items pick up the new region on their next
    // regular background sync (see checkLibraryForUpdates); new searches
    // and newly-added items use it immediately.
}

// Content rating (PG-13, TV-MA, etc.) is a separate per-region TMDB
// endpoint - not part of the base movie/show detail response, the same
// way watch/providers isn't. Tries the viewer's own region first (same
// getUserRegion() used everywhere else content is region-specific),
// falls back to US since that's the rating convention most universally
// recognized even outside the US, rather than showing nothing at all
// for a region TMDB doesn't have data for.
async function fetchContentRating(tmdbId, mediaType) {
    try {
        if (mediaType === 'movie') {
            const res = await fetch(`https://api.themoviedb.org/3/movie/${tmdbId}/release_dates?api_key=${TMDB_API_KEY}`);
            const data = await res.json();
            const entries = data.results || [];
            const regionEntry = entries.find(e => e.iso_3166_1 === getUserRegion()) || entries.find(e => e.iso_3166_1 === 'US') || null;
            const dates = regionEntry ? (regionEntry.release_dates || []) : [];
            const withCert = dates.find(d => d.certification && d.certification.trim() !== '');
            return withCert ? withCert.certification : '';
        } else {
            const res = await fetch(`https://api.themoviedb.org/3/tv/${tmdbId}/content_ratings?api_key=${TMDB_API_KEY}`);
            const data = await res.json();
            const entries = data.results || [];
            const regionEntry = entries.find(e => e.iso_3166_1 === getUserRegion()) || entries.find(e => e.iso_3166_1 === 'US') || null;
            return (regionEntry && regionEntry.rating) ? regionEntry.rating : '';
        }
    } catch (err) {
        console.error('Error fetching content rating:', err);
        return '';
    }
}

async function fetchWatchAvailability(tmdbId, type) {
    const availability = { providers: [], inCinemas: false, link: '', contentRating: '' };
    if (!tmdbId) return availability;

    const mediaType = type === 'movie' ? 'movie' : 'tv';

    try {
        // Content rating fetched alongside (not after) the providers
        // request, so it doesn't add its own sequential delay on top of
        // an already-network-bound function.
        const [res, contentRating] = await Promise.all([
            fetch(`https://api.themoviedb.org/3/${mediaType}/${tmdbId}/watch/providers?api_key=${TMDB_API_KEY}`),
            fetchContentRating(tmdbId, mediaType)
        ]);
        availability.contentRating = contentRating;
        const data = await res.json();
        if (!res.ok) {
            console.warn(`TMDB watch/providers request failed (${res.status}):`, data?.status_message || data);
        }
        const byRegion = data.results || {};

        // Only the user's own region - see the comment block above
        // getUserRegion() for why substituting a different country's data
        // here was the actual bug being fixed.
        const regionData = byRegion[getUserRegion()] || null;

        let hasDigitalAvailability = false;

        if (regionData) {
            availability.link = regionData.link || '';

            const streaming = [
                ...(regionData.flatrate || []),
                ...(regionData.free || []),
                ...(regionData.ads || [])
            ];
            const rentBuy = [...(regionData.rent || []), ...(regionData.buy || [])];
            hasDigitalAvailability = streaming.length > 0 || rentBuy.length > 0;

            // Prefer subscription/free sources for the main chips; fall back to rent/buy
            const source = streaming.length > 0 ? streaming : rentBuy;
            const seen = new Set();

            availability.providers = source
                .filter(p => {
                    if (seen.has(p.provider_id)) return false;
                    seen.add(p.provider_id);
                    return true;
                })
                .sort((a, b) => (a.display_priority ?? 99) - (b.display_priority ?? 99))
                .map(p => ({
                    id: p.provider_id,
                    name: p.provider_name,
                    logo: p.logo_path ? `https://image.tmdb.org/t/p/w92${p.logo_path}` : ''
                }));
        }

        if (mediaType === 'movie') {
            availability.inCinemas = await checkNowInCinemas(tmdbId, hasDigitalAvailability);
        }
    } catch (err) {
        console.error('Error fetching watch availability:', err);
    }

    return availability;
}

async function checkNowInCinemas(tmdbId, hasDigitalAvailability) {
    // If it's already available digitally (streaming/rent/buy), don't call it "in cinemas" anymore.
    if (hasDigitalAvailability) return false;

    try {
        const res = await fetch(`https://api.themoviedb.org/3/movie/${tmdbId}/release_dates?api_key=${TMDB_API_KEY}`);
        const data = await res.json();
        if (!res.ok) {
            console.warn(`TMDB release_dates request failed (${res.status}):`, data?.status_message || data);
        }
        const entries = data.results || [];

        // Only the user's own region - the old entries[0] fallback meant
        // "in cinemas" could be based on literally whichever country
        // happened to be first in TMDB's response, unrelated to the user.
        const regionEntry = entries.find(e => e.iso_3166_1 === getUserRegion()) || null;
        const dates = regionEntry ? regionEntry.release_dates : [];
        const nowTime = now().getTime();

        // TMDB release_dates "type": 1 Premiere, 2 Theatrical (limited), 3 Theatrical, 4 Digital, 5 Physical, 6 TV
        const hasTheatrical = dates.some(d => (d.type === 2 || d.type === 3) && new Date(d.release_date).getTime() <= nowTime);
        const hasDigitalRelease = dates.some(d => d.type === 4 && new Date(d.release_date).getTime() <= nowTime);

        return hasTheatrical && !hasDigitalRelease;
    } catch (err) {
        console.error('Error checking cinema release status:', err);
        return false;
    }
}

function renderWatchOnSection(item) {
    const section = document.getElementById("modalWatchOn");
    const providersContainer = document.getElementById("modalWatchProviders");
    const attribution = document.getElementById("modalWatchAttribution");
    if (!section || !providersContainer || !attribution) return;

    if (!item) {
        section.style.display = "none";
        return;
    }

    const providers = item.watchProviders || [];
    const inCinemas = !!item.inCinemas;

    if (providers.length === 0 && !inCinemas) {
        section.style.display = "none";
        providersContainer.innerHTML = "";
        attribution.style.display = "none";
        return;
    }

    let chipsHTML = "";

    let cinemaHTML = "";
    if (inCinemas) {
        // v1.12.2: a flat "now showing" line with a ticket mark, in place of
        // the old boxed icon chip.
        let where = "";
        try {
            if (state.region) where = new Intl.DisplayNames(["en"], { type: "region" }).of(state.region) || "";
        } catch (e) {}
        cinemaHTML = `
            <div class="nv-cinema" title="Now in cinemas">
                <svg class="nv-cinema-ticket" viewBox="0 0 48 32" aria-hidden="true">
                    <defs><linearGradient id="nvTicketG" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8FB4FF"/><stop offset="1" stop-color="#B78CFF"/></linearGradient></defs>
                    <path d="M4 4h40v8a4 4 0 0 0 0 8v8H4v-8a4 4 0 0 0 0-8z" fill="none" stroke="url(#nvTicketG)" stroke-width="2.2" stroke-linejoin="round"/>
                    <path d="M32 6v20" stroke="url(#nvTicketG)" stroke-width="2" stroke-dasharray="2.5 3" stroke-linecap="round"/>
                    <path d="M14 11.5v9l8-4.5z" fill="url(#nvTicketG)"/>
                </svg>
                <div class="nv-cinema-text">
                    <div class="nv-cinema-title">Now in cinemas</div>
                    <div class="nv-cinema-sub"><span class="nv-live-dot"></span>showing now${where ? ` in ${escapeHTML(where)}` : ""}</div>
                </div>
            </div>
        `;
    }

    providers.forEach(p => {
        chipsHTML += `
            <div class="watch-provider-chip" title="${escapeHTML(p.name)}">
                ${p.logo
                    ? `<img class="watch-provider-logo" src="${p.logo}" alt="${escapeHTML(p.name)}" loading="lazy" decoding="async">`
                    : `<div class="watch-provider-logo watch-provider-fallback">${escapeHTML((p.name || '?').charAt(0))}</div>`
                }
                <span class="watch-provider-name">${escapeHTML(p.name)}</span>
            </div>
        `;
    });

    providersContainer.innerHTML = cinemaHTML + (chipsHTML ? `<div class="watch-on-chips">${chipsHTML}</div>` : "");
    section.style.display = "block";

    if (providers.length > 0) {
        attribution.style.display = "inline-block";
        if (item.watchLink) {
            attribution.href = item.watchLink;
            attribution.style.pointerEvents = "auto";
        } else {
            attribution.removeAttribute("href");
            attribution.style.pointerEvents = "none";
        }
    } else {
        attribution.style.display = "none";
    }
}

async function loadWatchAvailability(item) {
    if (!item || !item.tmdbId) return;

    const availability = await fetchWatchAvailability(item.tmdbId, item.type);
    item.watchProviders = availability.providers;
    item.inCinemas = availability.inCinemas;
    item.watchLink = availability.link;
    item.contentRating = availability.contentRating;

    // Only re-render if the modal is still showing this same item
    if (currentItem === item) {
        renderWatchOnSection(item);
        // Content rating lives in the modal's metadata line, not the
        // watch-on section renderWatchOnSection() covers - re-running the
        // full render is what actually surfaces it once it's arrived,
        // same "fill in behind the already-open modal" pattern episodes
        // already use.
        updateModalContent();
    }
}

// Defensive cleanup for a couple of data-integrity issues that leave
// broken-looking entries in the library:
//   1. A "preview" item (opened via search or a shared link, before ever
//      being added) that ended up persisted as its own doc alongside the
//      real entry - a duplicate, since it shares the same tmdbId as the
//      real item but a different doc id ("preview-tv-123" vs "tv-some-show").
//   2. A stub document missing fields the app's own add flow always fills
//      in (type, description, an episodes array for TV) - these render as
//      the generic placeholder icon and, when type is missing, even get
//      miscategorized into the wrong (TV vs Movie) library section. The
//      current add flow never produces a doc shaped like this, so seeing
//      one is a reliable sign it's leftover junk, never a real add.
// Both categories get stripped from what's shown and permanently deleted
// from Firestore so they don't keep coming back on future loads.
function dedupeAndCleanLibrary(rawLibrary, uid) {
    const seen = new Set();
    const cleaned = [];
    const staleIds = [];

    rawLibrary.forEach(item => {
        if (!item || !item.id) return;

        if (item.isPreview || item.id.startsWith('preview-')) {
            staleIds.push(item.id);
            return;
        }

        const isBrokenStub = !item.type
            || item.title === undefined
            || item.description === undefined
            || (item.type !== 'movie' && item.episodes === undefined)
            // Same idea, but for a doc that has these fields present, just
            // left empty rather than missing outright - no poster, no
            // season/episode data, and (for TV) no episodes at all. A show
            // genuinely still tracked by TMDB always has at least season
            // counts even before it premieres, so an entry with none of
            // that is stale junk, not a real "hasn't aired yet" title.
            || (item.type !== 'movie' && Array.isArray(item.episodes) && item.episodes.length === 0 && !item.numberOfSeasons && !item.poster)
            || (item.type === 'movie' && !item.poster && !item.backdrop && !item.runtime);

        if (isBrokenStub) {
            staleIds.push(item.id);
            return;
        }

        const key = `${item.type}-${item.tmdbId}`;
        if (item.tmdbId && seen.has(key)) {
            staleIds.push(item.id);
            return;
        }

        if (item.tmdbId) seen.add(key);
        cleaned.push(item);
    });

    // The Firestore cleanup below is a nice-to-have side effect, never part
    // of the critical path - anything that goes wrong here (a malformed
    // legacy doc id Firestore's .doc() rejects, a permission error, etc.)
    // must never stop the library itself from loading, so it's fully
    // isolated in its own try/catch rather than letting an exception
    // escape into the caller.
    try {
        // .doc() throws synchronously for ids that aren't valid single path
        // segments (empty, containing "/", etc.) - skip anything that could
        // trip that rather than letting one bad legacy id abort the batch.
        const deletableIds = staleIds.filter(id => typeof id === 'string' && id.length > 0 && !id.includes('/'));

        if (deletableIds.length > 0 && uid && db) {
            const batch = db.batch();
            deletableIds.forEach(id => {
                batch.delete(db.collection("users").doc(uid).collection("library").doc(id));
            });
            batch.commit().catch(err => console.error("Failed to clean up stale library entries:", err));
        }
    } catch (err) {
        console.error("Skipped stale library cleanup due to an error:", err);
    }

    return cleaned;
}

if (auth) {
    auth.onAuthStateChanged(async (user) => {
        authResolvedOnce = true;
        currentUser = user;
        const authScreen = document.getElementById("authScreen");
        const mainApp = document.querySelector(".app");

        if (user) {
            // Password accounts must confirm their email before the app
            // opens at all - verification happens as part of account
            // creation itself, not as a banner discovered later once
            // already inside. Google sign-in accounts are pre-verified
            // by Google, so they skip straight through.
            const isPasswordAccount = user.providerData.some(p => p.providerId === 'password');
            if (isPasswordAccount && !user.emailVerified) {
                showVerifyScreen(user);
                return;
            }

            hideVerifyScreen();

            // Checked BEFORE proceedToApp, so a pending-deletion account
            // never reaches the app. If it did, the person would be using
            // a library that a scheduled job is about to erase, with no
            // indication anything was wrong.
            startSignInPrefetch(user.uid);
            const pending = await getPendingDeletion(user.uid);
            if (pending) {
                showRecoveryScreen(user, pending);
                return;
            }

            oneSignalLogin(user.uid);
            await proceedToApp(user, authScreen, mainApp);
            // Backfill for accounts that subscribed before this flag
            // existed - runs after proceedToApp so state.notificationsEnabled
            // holds the saved value first, otherwise this would compare
            // against the default and write on every single sign-in.
            syncNotificationsEnabledFlag();
        } else {
            hideVerifyScreen();
            hideChooseUsernameScreen();
            oneSignalLogout();
            if (libraryListenerUnsub) {
                libraryListenerUnsub();
                libraryListenerUnsub = null;
            }
            // A shared/public device shouldn't show whoever was signed in
            // before flashing briefly on the next person's first paint -
            // see restoreCachedIdentitySnapshot(), which is exactly what
            // this cache exists to feed.
            clearCachedIdentitySnapshot();

            // Both places libraryLoaded is set true live inside
            // proceedToApp (the signed-in path), so a signed-out session
            // left it false forever - and every render that gates on it
            // (Continue Watching, Library, Upcoming) sat on its loading
            // skeleton permanently instead of showing its real empty
            // state. There is no library to wait for when nobody is
            // signed in, so it is "loaded" by definition here.
            libraryLoaded = true;
            state.library = [];

            // User is logged out: Show Auth Screen, Hide Main App
            authScreen.style.display = "flex";
            mainApp.style.display = "none";

            // Clear local state. libraryLoaded stays true (set above):
            // there is no library to wait for while signed out, and
            // proceedToApp resets it on the next sign-in.
            state.library = [];
            document.getElementById("homeName").textContent = "Guest";
            const homeEmailSubtitleEl = document.getElementById("homeEmailSubtitle");
            if (homeEmailSubtitleEl) {
                homeEmailSubtitleEl.style.display = "";
                homeEmailSubtitleEl.textContent = "Please sign in";
            }
            const settingsNameEl = document.getElementById("settingsName");
            if (settingsNameEl) settingsNameEl.textContent = "Guest";
            const settingsEmailSubtitleEl = document.getElementById("settingsEmailSubtitle");
            if (settingsEmailSubtitleEl) {
                settingsEmailSubtitleEl.style.display = "";
                settingsEmailSubtitleEl.textContent = "Please sign in";
            }
        }
    });
}

// Everything involved in actually entering the app once a user is signed
// in AND verified (or on a provider that never needed verification) -
// factored out so both the normal auth listener above and a successful
// in-app verification check (checkVerificationStatus) land in the same
// place instead of duplicating this logic.
async function proceedToApp(user, authScreen, mainApp) {
            // Hide Auth Screen, Show Main App
            authScreen.style.display = "none";
            mainApp.style.display = "block";

            // Set UI Profile Details
            const displayName = user.displayName || user.email.split('@')[0];
            const initial = displayName.charAt(0).toUpperCase();
            
            document.getElementById("homeName").textContent = displayName;
            // Previously showed the raw account email here as a subtitle under
            // the username - hidden now so the email itself is never on
            // screen, only the username above it.
            const homeEmailSubtitleEl = document.getElementById("homeEmailSubtitle");
            if (homeEmailSubtitleEl) homeEmailSubtitleEl.style.display = "none";
            
            const largeAvatar = document.getElementById("largeAvatar");
            renderAvatarInto(largeAvatar, initial);

            const settingsNameEl = document.getElementById("settingsName");
            if (settingsNameEl) settingsNameEl.textContent = displayName;
            const settingsEmailSubtitleEl = document.getElementById("settingsEmailSubtitle");
            if (settingsEmailSubtitleEl) settingsEmailSubtitleEl.style.display = "none";
            const settingsAvatarEl = document.getElementById("settingsAvatar");
            renderAvatarInto(settingsAvatarEl, initial);

            // Always land on Home on load/refresh, regardless of whichever
            // tab the user was last on. Keeps a cached library that's
            // already on screen instead of flashing back to skeletons.
            serverLibraryArrived = false;
            if (!(bootedFromCacheUid === user.uid && state.library && state.library.length)) libraryLoaded = false;
            showPage('home');
            updateNavIndicator(false);

            // Handle a shared show/movie link immediately, in parallel with
            // the personal library load below rather than after it - a
            // shared link only needs its own TMDB fetch to open, so there's
            // no reason to make the recipient wait on their whole library
            // syncing first (which can be the slower of the two).
            const openedSharedItem = openSharedItemFromURL();
            if (!openedSharedItem) openShortcutTabFromURL();

            // Paint the library this device saw last, straight away (if
            // bootFromCache didn't already).
            if (!(bootedFromCacheUid === user.uid && state.library && state.library.length)) {
                readCachedLibraryAsync(user.uid).then(cached => {
                    if (cached && cached.length && !serverLibraryArrived) {
                        state.library = cached;
                        libraryLoaded = true;
                        refreshActivePage();
                    }
                });
            }

            try {
                // The profile doc and the library collection are independent
                // reads - fetching them in parallel rather than one after
                // the other roughly halves the wait before Home has real
                // data to show, instead of paying for two round trips
                // back to back.
                const prefetched = takeSignInPrefetch(user.uid);
                const profilePromise = (async () => {
                    let userDoc;
                    try {
                        userDoc = await (prefetched ? prefetched.userDoc : db.collection("users").doc(user.uid).get());
                    } catch (e) {
                        userDoc = await db.collection("users").doc(user.uid).get();
                    }
                    // v1.0.3: a "no profile" answer from the device's cache
                    // isn't proof the account is new - ask the server.
                    if (!userDoc.exists && userDoc.metadata && userDoc.metadata.fromCache) {
                        try { userDoc = await db.collection("users").doc(user.uid).get({ source: "server" }); } catch (e) { return; }
                    }
                    if (userDoc.exists) {
                        const userData = userDoc.data();
                        if (userData) {
                            state = { ...state, ...userData };
                        }
                        // Only now is the real profile in state, so saves
                        // may write it (see saveUserProfile).
                        if (userData && Array.isArray(userData.profiles) && userData.profiles.length) {
                            markProfileLoaded();
                            rememberAvatarLocally();
                        } else {
                            markProfileLoaded();
                        }
                        // Existing account from before the region field
                        // existed - detect once now and persist it, rather
                        // than falling back to the default priority list on
                        // every single lookup for the rest of this account's
                        // life.
                        // Not awaited (v1.12.11): asking for the location can
                        // wait on a permission prompt, and Home shouldn't.
                        if (!state.region) {
                            detectDefaultRegion().then(region => {
                                if (!state.region) state.region = region;
                                saveUserProfile();
                                try { syncRegionUI(); } catch (e) {}
                            }).catch(() => {});
                        }
                        // Accounts saved without one of the 8 avatars
                        // (older sign-ups, or an id that isn't one of the
                        // 8) get one now and keep it.
                        if (ensureValidAvatar()) {
                            saveUserProfile().then(() => schedulePublicProfileSync(3000));
                        }
                    } else {
                        // Confirmed by the server: a brand new account.
                        markProfileLoaded();
                        if (user.displayName && state.profiles && state.profiles[0]) {
                            state.profiles[0].name = user.displayName;
                            state.profiles[0].initials = initial;
                        }
                        // Same missing-avatarId gap as the email/password
                        // signup path (see handleSignUp) - without this, a
                        // first-time Google sign-in kept the guest default's
                        // null avatarId forever, falling back to initials
                        // instead of one of the 8 curated avatars.
                        if (state.profiles && state.profiles[0] && !isValidAvatarId(state.profiles[0].avatarId)) {
                            state.profiles[0].avatarId = randomAvatarId();
                        }
                        await saveUserProfile();
                        // Region found after Home is up (v1.12.11).
                        detectDefaultRegion().then(region => {
                            if (!state.region) state.region = region;
                            saveUserProfile();
                            try { syncRegionUI(); } catch (e) {}
                        }).catch(() => {});
                    }
                    syncRegionUI();

                    // Every account needs a reserved, unique username.
                    // Google sign-in never asks for one up front (that
                    // only happens in the Join form's own username
                    // field), and accounts created before this was
                    // required won't have one on file either - gate on
                    // it here rather than silently keeping whatever
                    // display name Google/Firebase happened to supply.
                    if (!state.username) {
                        const existing = await findExistingUsername(user.uid);
                        if (existing && auth.currentUser && auth.currentUser.uid === user.uid) {
                            state.username = existing;
                            saveUserProfile();
                            try { updateHomeUI(); } catch (e) {}
                        } else if (auth.currentUser && auth.currentUser.uid === user.uid) {
                            // Only ask when the server itself says there's no
                            // username. Offline or a failed read is never a
                            // reason to ask; look again once back online.
                            if (usernameLookupReachedServer) {
                                showChooseUsernameScreen(user);
                            } else {
                                const retry = async () => {
                                    window.removeEventListener("online", retry);
                                    if (state.username || !auth.currentUser || auth.currentUser.uid !== user.uid) return;
                                    const again = await findExistingUsername(user.uid);
                                    if (again) { state.username = again; saveUserProfile(); try { updateHomeUI(); } catch (e) {} }
                                    else if (usernameLookupReachedServer && auth.currentUser && auth.currentUser.uid === user.uid) showChooseUsernameScreen(user);
                                };
                                if (navigator.onLine) setTimeout(retry, 8000); else window.addEventListener("online", retry);
                            }
                        }
                    }
                })();

                const libraryPromise = (async () => {
                    // Fetch Personal Library with error handling
                    let cloudLibrary = [];
                    try {
                        const librarySnapshot = await (prefetched ? prefetched.library : db.collection("users")
                            .doc(user.uid)
                            .collection("library")
                            .get());

                        librarySnapshot.forEach(doc => {
                            if (doc.exists) cloudLibrary.push(doc.data());
                        });
                    } catch (fetchErr) {
                        console.warn("Could not fetch library from server, trying cache:", fetchErr);
                        // Attempt to fetch from local firestore cache if offline
                        try {
                            const cachedSnapshot = await db.collection("users")
                                .doc(user.uid)
                                .collection("library")
                                .get({ source: 'cache' });
                            cachedSnapshot.forEach(doc => {
                                if (doc.exists) cloudLibrary.push(doc.data());
                            });
                        } catch (cacheErr) {
                            console.error("Cache fetch also failed:", cacheErr);
                        }
                    }
                    return cloudLibrary;
                })();

                const [, cloudLibrary] = await Promise.all([profilePromise, libraryPromise]);

                let dedupedLibrary = cloudLibrary;
                try {
                    dedupedLibrary = dedupeAndCleanLibrary(cloudLibrary, user.uid);
                } catch (dedupeErr) {
                    console.error("Library dedupe/cleanup failed, using library as-is:", dedupeErr);
                }
                state.library = dedupedLibrary;
                serverLibraryArrived = true;
               
                if (!state.profiles || state.profiles.length === 0) {
                    state.profiles = [{ id: "profile-main", name: displayName, initials: initial, avatarId: randomAvatarId() }];
                    saveUserProfile();
                }
                
                libraryLoaded = true;
                refreshActivePage();

                // If this session was opened via a shared show/movie link,
                // it was already handled above, in parallel with this fetch -
                // skip the generic welcome toast so it doesn't talk over it.
                if (!openedSharedItem) {
                    showToast("Welcome back!", "success");
                }

                cacheLibrarySnapshot(user.uid);
                renderPrivacySettings();
                renderShareWidgetSwitch();
                schedulePublicProfileSync(6000);
                refreshWidgetFeedIfStale();
                startFollowListeners();

                // TMDB metadata refresh runs in the background shortly
                // after the app is up - it used to be awaited here, which
                // held back the live listener (and kept the device busy)
                // for as long as it took to re-fetch every title.
                setTimeout(() => { checkLibraryForUpdates(); }, 4000);

                // Listen for real-time changes. Tear down any listener left
                // over from a prior sign-in in this same tab first - see
                // libraryListenerUnsub's declaration for why this matters.
                if (libraryListenerUnsub) {
                    libraryListenerUnsub();
                    libraryListenerUnsub = null;
                }
                libraryListenerUnsub = db.collection("users")
                    .doc(user.uid)
                    .collection("library")
                    .onSnapshot((snapshot) => {
                        let updatedLibrary = [...state.library];

                        snapshot.docChanges().forEach((change) => {
                            const itemData = change.doc.data();
                            if (!itemData || !itemData.id) return;

                            // Never let a stray "preview" doc, or a broken
                            // stub missing fields the real add flow always
                            // sets, back into the live library - see
                            // dedupeAndCleanLibrary above.
                            const isBrokenStub = !itemData.type
                                || itemData.title === undefined
                                || itemData.description === undefined
                                || (itemData.type !== 'movie' && itemData.episodes === undefined)
                                || (itemData.type !== 'movie' && Array.isArray(itemData.episodes) && itemData.episodes.length === 0 && !itemData.numberOfSeasons && !itemData.poster)
                                || (itemData.type === 'movie' && !itemData.poster && !itemData.backdrop && !itemData.runtime);
                            if (itemData.isPreview || itemData.id.startsWith('preview-') || isBrokenStub) return;

                            const index = updatedLibrary.findIndex(i => i.id === itemData.id);

                            if (change.type === "added" || change.type === "modified") {
                                if (index !== -1) updatedLibrary[index] = itemData;
                                else updatedLibrary.push(itemData);
                            } else if (change.type === "removed") {
                                if (index !== -1) updatedLibrary.splice(index, 1);
                            }
                        });

                        // Dedupe by type+tmdbId, the same key
                        // dedupeAndCleanLibrary uses on load. The matching
                        // above is by document ID alone, which is not
                        // enough: two docs can hold the SAME show under
                        // different ids - a TV slug is derived from the
                        // show's name, so a TMDB rename produces a new
                        // slug, and two devices adding at once can each
                        // pass their own local "already added?" check
                        // before either write lands. Without this the
                        // listener pushed both and the show appeared twice
                        // until the next full reload.
                        const seenKeys = new Set();
                        updatedLibrary = updatedLibrary.filter(it => {
                            if (!it || !it.tmdbId) return true;
                            const key = `${it.type}-${it.tmdbId}`;
                            if (seenKeys.has(key)) return false;
                            seenKeys.add(key);
                            return true;
                        });

                        state.library = updatedLibrary;
                        cacheLibrarySnapshot(user.uid);
                        schedulePublicProfileSync();

                        // Re-point currentItem/currentEpisode at the FRESH
                        // objects. Both hold direct references into
                        // state.library, and the loop above replaces
                        // changed entries with brand-new objects from
                        // Firestore - so after a sync triggered anywhere
                        // else (another device, the release-notification
                        // job) an open details or episode modal was still
                        // reading the old object. It showed stale values,
                        // and worse, a save from that modal would have
                        // written the stale copy straight back over the
                        // newer data.
                        if (currentItem) {
                            const fresh = state.library.find(i => i.id === currentItem.id);
                            if (fresh) {
                                currentItem = fresh;
                                if (currentEpisode) {
                                    // Same problem one level down - the
                                    // episode is a member of the item's
                                    // own (also replaced) episodes array.
                                    const freshEp = (fresh.episodes || []).find(e => e.id === currentEpisode.id);
                                    if (freshEp) currentEpisode = freshEp;
                                }
                                // Repaint whichever modal is actually open,
                                // so what's on screen matches what was just
                                // synced rather than waiting for a close and
                                // reopen.
                                const detailsOpen = document.getElementById("detailsModal").classList.contains("open");
                                const episodeOpen = document.getElementById("episodeDetailsModal").classList.contains("open");
                                if (detailsOpen) updateModalContent();
                                if (episodeOpen) refreshEpisodeModalMeta();
                            }
                        }

                        refreshActivePage();
                    });
            } catch (err) {
                console.error("Error fetching cloud data:", err);
                showErrorToast("Couldn't load your latest library. Showing what's saved on this device.");
                // Stop showing the loading skeleton even though the fetch
                // failed - otherwise Home/Library would be stuck looking
                // like they're still loading forever instead of falling
                // back to their normal (if inaccurately "empty") state.
                libraryLoaded = true;
                refreshActivePage();
            }

            // A couple seconds after the app is actually visible, not the
            // instant it loads - competing with everything else settling in
            // (the library fetch above, the initial render) for attention
            // right at the moment someone opens the app is exactly how a
            // prompt like this starts feeling naggy rather than helpful.
            setTimeout(maybeShowAddToHomeScreenPrompt, 2500);
            // v1.0.31: a brand new account gets the welcome animation once.
            setTimeout(() => { try { if (window.nvMaybeWelcome) window.nvMaybeWelcome(user); } catch (e) {} }, 400);
}
/* =========================================================
   TMDB SEARCH & DISCOVER
========================================================= */
/* =========================================================
   DISCOVER CATEGORIES
   With the TV/Movies toggle gone, this tab had nothing to browse - it
   showed "For You" or your own search results and nothing else. These
   chips give it a browsing mode. "For You" stays the default and first
   chip so the tab still opens on personalised recommendations.

   Each category is just a TMDB endpoint plus a heading. Mixed-type
   categories set media_type on their results by hand, because the
   trending/popular endpoints (unlike /search/multi) don't include it and
   renderSearchResults needs it to label and route each row correctly.
========================================================= */
const DISCOVER_CATEGORIES = [
    { id: 'foryou',   label: 'For you' },
    { id: 'browse',   label: 'Browse' },
    { id: 'people',   label: 'People', phoneOnly: true },
    { id: 'trending', label: 'Trending',      path: 'trending/all/week',       mixed: true },
    { id: 'tv',       label: 'Popular shows',    path: 'tv/popular',              type: 'tv' },
    { id: 'movies',   label: 'Popular movies', path: 'movie/popular',           type: 'movie' },
    { id: 'toptv',    label: 'Top rated shows',  path: 'tv/top_rated',            type: 'tv' },
    { id: 'topmovies',label: 'Top rated movies', path: 'movie/top_rated',        type: 'movie' }
];

let currentDiscoverCategory = 'home'; // v1.0.9: Explore is one page

function renderDiscoverCategories() {
    const row = document.getElementById("discoverCategories");
    if (!row) return;
    row.innerHTML = DISCOVER_CATEGORIES.map(c => `
        <button class="category-chip${c.id === currentDiscoverCategory ? ' active' : ''}${c.phoneOnly ? ' disc-phone-only' : ''}"
                data-category="${c.id}"
                onclick="selectDiscoverCategory('${c.id}')">${c.label}${c.id === 'people' ? '<span class="nav-count ppl-badge" hidden></span>' : ''}</button>
    `).join('');
    try { onFollowBadges(); } catch (e) {}
}

/* v1.0.7: a page-top title is one line of name (cut with "..." when
   it's long) and its light-blue line, so every top keeps one size. */
function splitTopTitles() {
    document.querySelectorAll(".home-hero .home-un-title").forEach(t => {
        [...t.childNodes].forEach(n => {
            if (n.nodeType === 3 && n.textContent.trim()) {
                const span = document.createElement("span");
                span.className = "nv-t1";
                span.textContent = n.textContent;
                t.replaceChild(span, n);
            }
        });
    });
}
(function watchTopTitles() {
    let queued = false;
    const run = () => { if (queued) return; queued = true; Promise.resolve().then(() => { queued = false; try { splitTopTitles(); } catch (e) {} }); };
    const start = () => { run(); new MutationObserver(run).observe(document.body, { childList: true, subtree: true, characterData: true }); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();

/* v1.0.7: the strip under the page on an iPhone Home Screen app (by the
   home bar) takes the page's theme colour, not the window's. So while a
   darker window is open (the trailer, a yes/no question) the theme colour
   follows it, and goes back to the page colour when it closes. */
const NV_THEME_PAGE = "#151A29";
function syncThemeColor() {
    const meta = document.getElementById("metaThemeColor") || document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    let c = NV_THEME_PAGE;
    if (document.querySelector(".nv-trailer.open")) c = "#07090F";
    else if (document.querySelector(".confirm-overlay.open")) c = "#0E121C";
    else if (document.getElementById("nvBootFail") && getComputedStyle(document.getElementById("nvBootFail")).display !== "none") c = "#0B0F1C";
    if (meta.getAttribute("content") !== c) meta.setAttribute("content", c);
    // The page's own background shows there too on some iPhones, so it
    // follows the same colour while the window is open.
    const root = document.documentElement;
    if (c === NV_THEME_PAGE) { root.classList.remove("nv-under-dark"); root.style.removeProperty("--nv-under"); }
    else { root.classList.add("nv-under-dark"); root.style.setProperty("--nv-under", c); }
}
(function watchThemeColor() {
    let queued = false;
    const run = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; try { syncThemeColor(); } catch (e) {} }); };
    const start = () => { run(); new MutationObserver(run).observe(document.body, { attributes: true, attributeFilter: ["class"], subtree: true }); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();

/* v1.0.6 (Hanu): on phones Explore and People are one place - People is
   a tab of Explore. The search box and list of People move between the
   People page (computers) and this tab (phones), so there's one copy. */
function isPhoneLayout() { return window.innerWidth < 1024; }
// v1.0.7 fix: clearing Explore's search went back to "For you" even when
// another tab (Browse, Trending, People...) was underlined. It now shows
// the tab that's selected.
function reloadDiscoverCategory() {
    // v1.0.9: Explore is one page, so clearing the search goes back to it.
    renderExploreHome();
    return;
    const heading = document.getElementById("searchResultsHeading");
    const id = currentDiscoverCategory;
    if (id === 'people') { if (isPhoneLayout()) { showDiscoverPeople(); return; } currentDiscoverCategory = 'foryou'; renderDiscoverCategories(); }
    setDiscoverPeopleShown(false);
    if (currentDiscoverCategory === 'browse') { renderBrowseHome(); return; }
    const cat = DISCOVER_CATEGORIES.find(c => c.id === currentDiscoverCategory);
    if (!cat || cat.id === 'foryou') { if (heading) heading.textContent = "For you"; fetchForYou(); return; }
    fetchDiscoverCategory(cat);
}
function placePeopleUI(where) {
    const toolbar = document.querySelector("#peopleSearchInput") ? document.querySelector("#peopleSearchInput").closest(".library-toolbar") : null;
    const body = document.getElementById("peopleBody");
    if (!body) return;
    if (where === "explore" || where === "profile") {
        // v1.0.17 (Hanu): People sits in Profile on every screen.
        const target = document.getElementById("profilePeople");
        if (!target) return;
        if (body.parentElement !== target) target.appendChild(body);
        if (toolbar && toolbar.nextElementSibling !== body) target.insertBefore(toolbar, body);

    } else {
        // Computers: the search sits in the People top, the list below it.
        const top = document.getElementById("peopleTopBox");
        const pageBody = document.querySelector("#peoplePage .ppl-body");
        if (toolbar && top && toolbar.parentElement !== top) top.appendChild(toolbar);
        if (pageBody && body.parentElement !== pageBody) pageBody.appendChild(body);
    }
}
function setDiscoverPeopleShown(on) {
    const box = document.getElementById("discoverPeople");
    const list = document.getElementById("searchResultsList");
    if (box) box.hidden = !on;
    if (list) list.hidden = !!on;
}
function showDiscoverPeople() {
    openProfilePeople(); return;
    // v1.0.9: People is the last part of the one Explore page on phones.
    renderExploreHome().then(() => {
        const box = document.getElementById("discoverPeople");
        if (box) window.scrollTo({ top: Math.max(0, box.getBoundingClientRect().top + window.scrollY - 20), behavior: "smooth" });
    });
    return;
    currentDiscoverCategory = 'people';
    renderDiscoverCategories();
    const heading = document.getElementById("searchResultsHeading");
    if (heading) heading.textContent = "";
    placePeopleUI("explore");
    setDiscoverPeopleShown(true);
    peopleWatching = null;
    markAcceptsSeen();
    renderPeople();
}

async function selectDiscoverCategory(id) {
    const cat = DISCOVER_CATEGORIES.find(c => c.id === id);
    if (!cat) return;
    if (id === 'people') { showDiscoverPeople(); return; }
    currentDiscoverCategory = id;
    renderDiscoverCategories();
    setDiscoverPeopleShown(false);

    // Picking a category is a browse action, so it clears any active
    // query - otherwise the heading would say "Popular TV" while the list
    // still showed search results, and the search box would still be full.
    const input = document.getElementById("onlineSearchInput");
    if (input && input.value) {
        input.value = "";
        input.parentElement.classList.remove("has-text");
    }

    if (id === 'foryou') {
        fetchForYou();
        return;
    }
    if (id === 'browse') {
        renderBrowseHome();
        return;
    }
    fetchDiscoverCategory(cat);
}

/* =========================================================
   v1.0.5 BROWSE BY GENRE, NETWORK, STUDIO AND TOPIC
   Hanu picked this from the TMDB extras list. Every name shown comes
   from TMDB itself (genre lists, /network/{id}, /company/{id},
   /search/keyword), so spelling is always TMDB's official one; the ids
   below only pick which networks, studios and topics to offer.
========================================================= */
const BROWSE_NETWORK_IDS = [213, 49, 2552, 2739, 1024, 453, 3186, 4330, 3353, 174, 88, 67, 4, 6, 16, 19, 2];
const BROWSE_STUDIO_IDS = [420, 3, 1, 2, 174, 33, 41077, 10342, 521, 3172, 923, 4, 5, 25];
const BROWSE_TOPIC_NAMES = ["time travel", "superhero", "based on novel or book", "heist", "based on true story",
    "dystopia", "zombie", "christmas", "anime", "serial killer", "space", "coming of age"];
const BROWSE_CACHE_KEY = "nv-browse-v1";
let browseData = null;      // { genres, networks, studios, topics, at }
let browseToken = 0;
let browseLoading = null;

function browseChip(kind, id, name, extra = "") {
    return `<button class="br-chip" type="button" onclick="openBrowse('${kind}', '${escapeHTML(String(id))}', this.dataset.name)" data-name="${escapeHTML(name)}"${extra}>${escapeHTML(name)}</button>`;
}

async function tmdbJSON(path) {
    const sep = path.includes("?") ? "&" : "?";
    const response = await fetch(`https://api.themoviedb.org/3/${path}${sep}api_key=${TMDB_API_KEY}`);
    if (!response.ok) throw new Error(`TMDB ${response.status}`);
    return response.json();
}

async function loadBrowseData() {
    if (browseData) return browseData;
    try {
        const cached = JSON.parse(localStorage.getItem(BROWSE_CACHE_KEY) || "null");
        if (cached && Date.now() - cached.at < 7 * 24 * 3600 * 1000 && cached.genres && cached.genres.length) {
            browseData = cached;
            return browseData;
        }
    } catch (e) {}
    if (browseLoading) return browseLoading;
    browseLoading = (async () => {
        const settle = p => p.then(v => v, () => null);
        const [tvG, movieG, networks, studios, topics] = await Promise.all([
            settle(tmdbJSON("genre/tv/list")),
            settle(tmdbJSON("genre/movie/list")),
            Promise.all(BROWSE_NETWORK_IDS.map(id => settle(tmdbJSON(`network/${id}`)))),
            Promise.all(BROWSE_STUDIO_IDS.map(id => settle(tmdbJSON(`company/${id}`)))),
            Promise.all(BROWSE_TOPIC_NAMES.map(q => settle(tmdbJSON(`search/keyword?query=${encodeURIComponent(q)}`))))
        ]);
        // One genre list for both kinds: TV and film genres share most
        // names but not ids, so each name keeps both ids.
        const genres = new Map();
        (movieG?.genres || []).forEach(g => genres.set(g.name, { name: g.name, movie: g.id }));
        (tvG?.genres || []).forEach(g => {
            const hit = genres.get(g.name) || { name: g.name };
            hit.tv = g.id;
            genres.set(g.name, hit);
        });
        const data = {
            at: Date.now(),
            genres: [...genres.values()].sort((a, b) => a.name.localeCompare(b.name)),
            networks: networks.filter(n => n && n.id && n.name).map(n => ({ id: n.id, name: n.name })),
            studios: studios.filter(c => c && c.id && c.name).map(c => ({ id: c.id, name: c.name })),
            topics: topics.map((res, i) => {
                const list = res?.results || [];
                const want = BROWSE_TOPIC_NAMES[i];
                const k = list.find(r => (r.name || "").toLowerCase() === want) || null;
                return k ? { id: k.id, name: k.name } : null;
            }).filter(Boolean)
        };
        if (data.genres.length) {
            browseData = data;
            try { localStorage.setItem(BROWSE_CACHE_KEY, JSON.stringify(data)); } catch (e) {}
        }
        browseLoading = null;
        return data;
    })();
    return browseLoading;
}

const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

async function renderBrowseHome() {
    const listContainer = document.getElementById("searchResultsList");
    const heading = document.getElementById("searchResultsHeading");
    if (!listContainer) return;
    const token = ++browseToken;
    setDiscoverPeopleShown(false);
    // The Browse tab is already underlined, so no second "Browse" label.
    if (heading) heading.textContent = "";
    if (!browseData) listContainer.innerHTML = `<div class="br-wrap">${["Genres", "Networks", "Studios"].map(l => `<section class="br-sec"><div class="up-label br-label">${l}</div><div class="br-chips">${Array.from({ length: 8 }, () => `<span class="skeleton br-skel"></span>`).join("")}</div></section>`).join("")}</div>`;
    const data = await loadBrowseData();
    if (token !== browseToken || currentDiscoverCategory !== 'browse' || document.getElementById("onlineSearchInput").value.trim()) return;
    if (!data.genres.length) {
        listContainer.innerHTML = emptyState("Couldn't load Browse", "TMDB didn't answer. Check your connection and try again.", null, 'search');
        return;
    }
    const sec = (label, help, chips) => chips ? `
        <section class="br-sec">
            <div class="up-label br-label">${label}</div>
            <p class="br-help">${help}</p>
            <div class="br-chips">${chips}</div>
        </section>` : "";
    listContainer.innerHTML = `<div class="br-wrap">
        ${sec("Genres", "Shows and movies of one kind.", data.genres.map(g => browseChip("genre", `${g.tv || ""}:${g.movie || ""}`, g.name)).join(""))}
        ${sec("Networks", "Shows from one channel or streaming service.", data.networks.map(n => browseChip("network", n.id, n.name)).join(""))}
        ${sec("Studios", "Movies and shows from one studio.", data.studios.map(c => browseChip("studio", c.id, c.name)).join(""))}
        ${sec("Topics", "Search above to find more topics.", data.topics.map(k => browseChip("keyword", k.id, cap(k.name))).join(""))}
    </div>`;
}

/* =========================================================
   v1.0.9 (Hanu): EXPLORE IS ONE PAGE
   No tabs. Under the search: For you, Trending, Popular TV, Popular
   films, Top rated TV and Top rated films as rows of posters (each with
   See all), then Browse (genres, networks, studios, topics), and on
   phones People at the end.
========================================================= */
var exploreSubview = false;
var exploreHomeData = null;
let exploreHomeToken = 0;
const EXPLORE_ROWS = [
    { id: 'foryou',    label: 'For you' },
    { id: 'trending',  label: 'Trending' },
    { id: 'tv',        label: 'Popular shows' },
    { id: 'movies',    label: 'Popular movies' },
    { id: 'toptv',     label: 'Top rated shows' },
    { id: 'topmovies', label: 'Top rated movies' }
];
function exploreBackHTML() {
    return `<button class="br-back" type="button" onclick="renderExploreHome(true)"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>Explore</button>`;
}
async function getForYouList() {
    const owned = new Set((state.library || []).map(i => i.tmdbId));
    const seeds = getForYouSeeds('tv');
    const scored = new Map();
    const lists = await Promise.all(seeds.map(seed => tmdbJSON(`tv/${seed.tmdbId}/recommendations`).catch(() => ({ results: [] }))));
    lists.forEach(d => (d.results || []).forEach(item => {
        if (owned.has(item.id)) return;
        const hit = scored.get(item.id);
        if (hit) hit.hits += 1; else scored.set(item.id, { item, hits: 1 });
    }));
    let ranked = [...scored.values()].sort((a, b) => (b.hits - a.hits) || ((b.item.vote_average || 0) - (a.item.vote_average || 0))).map(e => ({ ...e.item, media_type: 'tv' })).slice(0, 20);
    if (ranked.length < 12) {
        const t = await tmdbJSON('trending/tv/week').catch(() => ({ results: [] }));
        const have = new Set(ranked.map(r => r.id));
        ranked = ranked.concat((t.results || []).filter(r => !owned.has(r.id) && !have.has(r.id)).map(r => ({ ...r, media_type: 'tv' })).slice(0, 12 - ranked.length));
    }
    return ranked;
}
async function loadExploreHome() {
    if (exploreHomeData && Date.now() - exploreHomeData.at < 10 * 60 * 1000) return exploreHomeData;
    const lists = {};
    await Promise.all(EXPLORE_ROWS.map(async row => {
        try {
            if (row.id === 'foryou') { lists.foryou = await getForYouList(); return; }
            const cat = DISCOVER_CATEGORIES.find(c => c.id === row.id);
            // v1.0.14: two pages per list, so the grid stays full once
            // titles already in your library are left out.
            const pages = await Promise.all([1, 2].map(n => tmdbJSON(`${cat.path}?page=${n}`).catch(() => ({ results: [] }))));
            let r = pages.flatMap(d => d.results || []);
            r = cat.mixed ? r.filter(x => x.media_type === 'tv' || x.media_type === 'movie') : r.map(x => ({ ...x, media_type: cat.type }));
            lists[row.id] = r;
        } catch (e) { lists[row.id] = []; }
    }));
    exploreHomeData = { at: Date.now(), lists };
    return exploreHomeData;
}
// v1.0.12 (Hanu): Explore is one grid of films and shows mixed together,
// listed underneath each other - no separate rows and no sideways scrolling.
// The lists are taken in turn (For you, Trending, Popular TV, Popular films,
// Top rated TV, Top rated films) so films and shows stay mixed.
const EXPLORE_GRID_MAX = 60;
function exploreInLibrary(x) {
    const isMovie = x.media_type === 'movie';
    const slug = isMovie ? `movie-${x.id}` : "tv-" + (x.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
    return (state.library || []).some(s => s.id === slug || (s.tmdbId === x.id && (s.type === 'movie') === isMovie));
}
function exploreMixedList(data) {
    const lists = EXPLORE_ROWS.map(row => (data.lists[row.id] || []).filter(x => x.poster_path && (x.media_type === 'tv' || x.media_type === 'movie') && exploreTypeKeep(x)));
    const seen = new Set();
    const out = [];
    for (let i = 0; out.length < EXPLORE_GRID_MAX && lists.some(l => i < l.length); i++) {
        for (const l of lists) {
            const x = l[i];
            if (!x) continue;
            const key = x.media_type + ':' + x.id;
            if (seen.has(key)) continue;
            // v1.0.14 (Hanu): nothing that's already in your library.
            if (exploreInLibrary(x)) { seen.add(key); continue; }
            seen.add(key);
            out.push(x);
            if (out.length >= EXPLORE_GRID_MAX) break;
        }
    }
    // Whole rows only: a multiple of 15 fills rows of 3 and rows of 5.
    return out.length >= 15 ? out.slice(0, Math.floor(out.length / 15) * 15) : out;
}
function exploreHomeHTML(data) {
    const items = exploreMixedList(data);
    if (!items.length) return `<div class="ex-home">${emptyState("Nothing to show yet", "Check your connection and try again.", { label: "Try again", onclick: "exploreHomeData = null; renderExploreHome(false)" }, 'search')}</div>`;
    // v1.0.19 (Hanu): a heading above the grid, like "Continue watching" on Home and Library.
    return `<div class="ex-home"><div class="up-label home-label ex-label">Find something new</div><div class="ex-grid" role="list">${items.map(exploreTileHTML).join("")}</div></div>`;
}
async function renderExploreHome(scrollTop) {
    const list = document.getElementById("searchResultsList");
    const heading = document.getElementById("searchResultsHeading");
    if (!list) return;
    const token = ++exploreHomeToken;
    browseToken++;
    // v1.0.16 fix (Hanu): clearing the search always brings Explore back.
    // A search writes the list directly, so forget what was written last,
    // and drop any search still on its way.
    peopleSearchToken++;
    lastWrittenHTML.delete(list);
    currentDiscoverCategory = 'home';
    exploreSubview = false;
    if (heading) heading.textContent = "";
    if (list.hidden) list.hidden = false;
    // On phones, People sits at the end of Explore.
    // v1.0.17 (Hanu): People moved to Profile; Explore is films and shows.
    { const box = document.getElementById("discoverPeople"); if (box) box.hidden = true; }
    if (exploreHomeData && Date.now() - exploreHomeData.at < 10 * 60 * 1000) {
        setInnerHTMLIfChanged(list, exploreHomeHTML(exploreHomeData));
    } else {
        if (!list.querySelector(".ex-home")) list.innerHTML = `<div class="ex-home"><div class="up-label home-label ex-label">Find something new</div>${skeletonExploreGrid()}</div>`;
        const data = await loadExploreHome();
        if (token !== exploreHomeToken || currentDiscoverCategory !== 'home' || document.getElementById("onlineSearchInput").value.trim()) return;
        setInnerHTMLIfChanged(list, exploreHomeHTML(data));
    }
    // (People renders in Profile now.)
    if (scrollTop) {
        const top = document.querySelector("#discoverPage .disc-body");
        if (top && window.scrollY > top.offsetTop) window.scrollTo({ top: Math.max(0, top.offsetTop - 20), behavior: "auto" });
    }
}
async function openExploreSection(id) {
    const row = EXPLORE_ROWS.find(r => r.id === id);
    if (!row) return;
    exploreHomeToken++;
    exploreSubview = true;
    currentDiscoverCategory = id;
    const box = document.getElementById("discoverPeople");
    if (box) box.hidden = true;
    const heading = document.getElementById("searchResultsHeading");
    if (heading) heading.textContent = row.label;
    const data = await loadExploreHome();
    if (currentDiscoverCategory !== id) return;
    const list = (data.lists[id] || []);
    if (!list.length) { document.getElementById("searchResultsList").innerHTML = exploreBackHTML() + emptyState("Nothing here yet", "TMDB has no titles in this list right now.", null, 'search'); return; }
    renderSearchResults(list, { featuredLabel: row.label });
    const top = document.querySelector("#discoverPage .disc-body");
    if (top) window.scrollTo({ top: Math.max(0, top.offsetTop - 20), behavior: "auto" });
}

async function openBrowse(kind, id, name) {
    const listContainer = document.getElementById("searchResultsList");
    const heading = document.getElementById("searchResultsHeading");
    if (!listContainer) return;
    const token = ++browseToken;
    setDiscoverPeopleShown(false);
    const fromSearch = !!document.getElementById("onlineSearchInput").value.trim();
    currentDiscoverCategory = 'browse';
    renderDiscoverCategories();
    const input = document.getElementById("onlineSearchInput");
    if (input && input.value) { input.value = ""; input.parentElement.classList.remove("has-text"); }
    discoverShown = { cat: 'browse', at: Date.now() };
    if (heading) heading.textContent = name;
    exploreHomeToken++;
    exploreSubview = false;
    const pbox = document.getElementById("discoverPeople");
    if (pbox) pbox.hidden = true;
    const back = exploreBackHTML();
    listContainer.innerHTML = back + skeletonExploreGrid();
    const sort = "sort_by=popularity.desc&include_adult=false";
    const jobs = [];
    if (kind === "genre") {
        const [tv, movie] = String(id).split(":");
        if (tv) jobs.push(["tv", `discover/tv?with_genres=${tv}&${sort}`]);
        if (movie) jobs.push(["movie", `discover/movie?with_genres=${movie}&${sort}`]);
    } else if (kind === "network") {
        jobs.push(["tv", `discover/tv?with_networks=${id}&${sort}`]);
    } else if (kind === "studio") {
        jobs.push(["movie", `discover/movie?with_companies=${id}&${sort}`]);
        jobs.push(["tv", `discover/tv?with_companies=${id}&${sort}`]);
    } else {
        jobs.push(["movie", `discover/movie?with_keywords=${id}&${sort}`]);
        jobs.push(["tv", `discover/tv?with_keywords=${id}&${sort}`]);
    }
    try {
        const lists = await Promise.all(jobs.map(([type, path]) => tmdbJSON(path).then(d => (d.results || []).map(r => ({ ...r, media_type: type })), () => [])));
        if (token !== browseToken) return;
        // Take turns between TV and film so neither crowds the other out,
        // most popular first within each.
        const merged = [];
        const longest = Math.max(0, ...lists.map(l => l.length));
        for (let i = 0; i < longest; i++) lists.forEach(l => { if (l[i] && l[i].poster_path) merged.push(l[i]); });
        if (!merged.length) {
            listContainer.innerHTML = back + emptyState("Nothing here yet", `TMDB has no titles for ${escapeHTML(name)} right now.`, null, 'search');
            return;
        }
        renderSearchResults(merged, { featuredLabel: name });
        listContainer.insertAdjacentHTML("afterbegin", back);
        window.scrollTo({ top: 0, behavior: fromSearch ? "auto" : "smooth" });
    } catch (e) {
        if (token !== browseToken) return;
        listContainer.innerHTML = back + emptyState("Couldn't load " + escapeHTML(name), "You might be offline. Check your connection and try again.", null, 'search');
    }
}

// A network or studio tapped on a show or film page opens its list in
// Explore.
function browseFromDetails(kind, id, name) {
    closeAllOverlays();
    currentDiscoverCategory = 'browse';
    discoverShown = { cat: 'browse', at: Date.now() };
    const input = document.getElementById("onlineSearchInput");
    if (input && input.value) { input.value = ""; input.parentElement.classList.remove("has-text"); }
    showPage('discover');
    openBrowse(kind, id, name);
}

// Topics that match what someone typed, shown above search results.
async function searchTopics(query) {
    if (!query || query.startsWith("@") || query.length < 3) return [];
    try {
        const d = await tmdbJSON(`search/keyword?query=${encodeURIComponent(query)}`);
        return (d.results || []).slice(0, 6);
    } catch (e) { return []; }
}

async function fetchDiscoverCategory(cat) {
    const listContainer = document.getElementById("searchResultsList");
    const heading = document.getElementById("searchResultsHeading");
    if (!listContainer) return;

    if (heading) heading.textContent = cat.label;
    listContainer.innerHTML = (exploreSubview ? exploreBackHTML() : "") + skeletonExploreGrid();

    try {
        const response = await fetch(`https://api.themoviedb.org/3/${cat.path}?api_key=${TMDB_API_KEY}`);
        const data = await response.json();
        if (currentDiscoverCategory !== cat.id || document.getElementById("onlineSearchInput").value.trim()) return;
        if (!response.ok) {
            listContainer.innerHTML = emptyState("Couldn't load " + cat.label, "TMDB didn't answer. Check your connection and try again.", null, 'search');
            return;
        }

        let results = data.results || [];
        if (cat.mixed) {
            // trending/all returns people too - drop them, and keep the
            // media_type TMDB already supplied.
            results = results.filter(r => r.media_type === 'tv' || r.media_type === 'movie');
        } else {
            // Single-type endpoints omit media_type entirely; stamp it so
            // each card knows what it is without relying on a global.
            results = results.map(r => ({ ...r, media_type: cat.type }));
        }

        if (results.length === 0) {
            listContainer.innerHTML = emptyState("Nothing here yet", "TMDB has no titles in this list right now.", null, 'search');
            return;
        }
        renderSearchResults(results, { featuredLabel: cat.label });
    } catch (error) {
        console.error("Error fetching category:", error);
        listContainer.innerHTML = emptyState("Couldn't load " + cat.label, "You might be offline. Check your connection and try again.", null, 'search');
    }
}

function updateDiscoverSearchPlaceholder() {
    const input = document.getElementById("onlineSearchInput");
    if (!input) return;
    const isMovies = currentSearchType === 'movie';
    input.placeholder = "Search shows, movies and @people";
    input.setAttribute("aria-label", "Search shows, movies and people");
}

function initSearchPage() {
    const searchInput = document.getElementById("onlineSearchInput");
    if (!searchInput) return;
    updateDiscoverSearchPlaceholder();

    searchInput.addEventListener("input", (e) => {
        clearTimeout(searchDebounceTimer);
        const query = e.target.value.trim();

        if (!query) {
            // A search still on its way must not land after the bar was cleared.
            peopleSearchToken++;
            const list = document.getElementById("searchResultsList");
            if (list) list.classList.remove("nv-searching");
            reloadDiscoverCategory();
            return;
        }

        searchDebounceTimer = setTimeout(() => {
            performTMDBSearch(query);
        }, 200);
    });

    const libInput = document.getElementById("librarySearchInput");
    if (libInput) {
        libInput.addEventListener("input", () => {
            debounceLibraryFilter("library", () => nvFlipSwap(document.getElementById("libraryCategories"), NV_LIB_SWAP, () => renderLibrarySection()));
        });
    }
    fetchForYou();
}

// Rebuilding a categorized poster grid on every single keystroke can feel
// janky with a larger library, so local (already-in-memory) filtering gets
// the same lightweight debounce treatment as the network-bound TMDB search.
function debounceLibraryFilter(key, renderFn) {
    clearTimeout(libSearchDebounceTimers[key]);
    libSearchDebounceTimers[key] = setTimeout(renderFn, 120);
}

// Picks the library items most worth seeding recommendations from: highest
// TMDB rating first (a proxy for "titles the person actually likes"), most
// recently added as the tiebreaker. Capped at 5 seeds to keep this to a
// handful of parallel requests rather than one per library item.
function getForYouSeeds(type) {
    return state.library
        .filter(item => item.type === type && item.tmdbId)
        .sort((a, b) => {
            const ratingA = parseFloat(a.rating) || 0;
            const ratingB = parseFloat(b.rating) || 0;
            if (ratingB !== ratingA) return ratingB - ratingA;
            return new Date(b.addedAt || 0) - new Date(a.addedAt || 0);
        })
        .slice(0, 5);
}

async function fetchTrending() {
    const listContainer = document.getElementById("searchResultsList");
    const heading = document.getElementById("searchResultsHeading");

    const mediaLabel = currentSearchType === 'movie' ? 'Movies' : 'Shows';
    if (heading) heading.textContent = `Trending ${mediaLabel}`;
    listContainer.innerHTML = skeletonExploreGrid();

    const endpoint = currentSearchType === 'movie' 
        ? `https://api.themoviedb.org/3/trending/movie/week?api_key=${TMDB_API_KEY}`
        : `https://api.themoviedb.org/3/trending/tv/week?api_key=${TMDB_API_KEY}`;

    try {
        const response = await fetch(endpoint);
        const data = await response.json();

        if (!response.ok) {
            console.warn(`TMDB trending request failed (${response.status}):`, data?.status_message || data);
            listContainer.innerHTML = emptyState("Couldn't load Trending", "TMDB didn't answer. Check your connection and try again.", null, 'search');
            return;
        }

        renderSearchResults(data.results || []);
    } catch (error) {
        console.error("Error fetching trending media:", error);
        listContainer.innerHTML = emptyState("Couldn't load Trending", "You might be offline. Check your connection and try again.", null, 'search');
    }
}

// Discover's default (no search query) view. Seeds TMDB's per-title
// /recommendations endpoint from a handful of the person's own
// highest-rated/most-recent library items, merges and ranks the results by
// how many seeds recommended them (then by TMDB popularity), and drops
// anything already in the library. Falls back to plain Trending when the
// library has nothing of this type yet to seed from.
async function fetchForYou() {
    const listContainer = document.getElementById("searchResultsList");
    const heading = document.getElementById("searchResultsHeading");
    const mediaLabel = currentSearchType === 'movie' ? 'Movies' : 'Shows';

    const seeds = getForYouSeeds(currentSearchType);
    if (seeds.length === 0) {
        return fetchTrending();
    }

    if (heading) heading.textContent = `For you`;
    listContainer.innerHTML = skeletonExploreGrid();

    const endpointFor = (tmdbId) => currentSearchType === 'movie'
        ? `https://api.themoviedb.org/3/movie/${tmdbId}/recommendations?api_key=${TMDB_API_KEY}`
        : `https://api.themoviedb.org/3/tv/${tmdbId}/recommendations?api_key=${TMDB_API_KEY}`;

    try {
        const responses = await Promise.all(
            seeds.map(seed =>
                fetch(endpointFor(seed.tmdbId))
                    .then(res => res.ok ? res.json() : { results: [] })
                    .catch(() => ({ results: [] }))
            )
        );
        if (currentDiscoverCategory !== 'foryou' || document.getElementById("onlineSearchInput").value.trim()) return;

        const libraryTmdbIds = new Set(state.library.map(item => item.tmdbId));
        const scored = new Map();

        for (const data of responses) {
            for (const item of (data.results || [])) {
                if (libraryTmdbIds.has(item.id)) continue;
                if (scored.has(item.id)) {
                    scored.get(item.id).hits += 1;
                } else {
                    scored.set(item.id, { item, hits: 1 });
                }
            }
        }

        let ranked = [...scored.values()]
            .sort((a, b) => {
                if (b.hits !== a.hits) return b.hits - a.hits;
                return (b.item.vote_average || 0) - (a.item.vote_average || 0);
            })
            .map(entry => entry.item)
            .slice(0, 20);

        // A large library can genuinely exhaust its own recommendations -
        // if most of what TMDB would suggest for your top-rated shows is
        // already something you've added, there's only a handful of
        // actually-new picks left, which reads as a mostly-empty page
        // rather than a personalized one. Padding out with current
        // trending titles (deduped against both the library and what's
        // already in `ranked`) keeps the page properly full without
        // pretending the padding is personalized - it's a real fallback,
        // the same one already used above when there are no seeds to
        // recommend from at all, just applied when there aren't ENOUGH
        // results instead of none.
        const MIN_FOR_YOU_RESULTS = 12;
        if (ranked.length < MIN_FOR_YOU_RESULTS) {
            try {
                const trendingEndpoint = currentSearchType === 'movie'
                    ? `https://api.themoviedb.org/3/trending/movie/week?api_key=${TMDB_API_KEY}`
                    : `https://api.themoviedb.org/3/trending/tv/week?api_key=${TMDB_API_KEY}`;
                const trendingRes = await fetch(trendingEndpoint);
                const trendingData = trendingRes.ok ? await trendingRes.json() : { results: [] };
                const rankedIds = new Set(ranked.map(item => item.id));
                const padding = (trendingData.results || []).filter(item =>
                    !libraryTmdbIds.has(item.id) && !rankedIds.has(item.id)
                );
                ranked = ranked.concat(padding.slice(0, MIN_FOR_YOU_RESULTS - ranked.length));
            } catch (err) {
                // Padding is a nice-to-have, not essential - the original,
                // shorter `ranked` list is still a perfectly valid result
                // on its own, so a failed trending fetch here just means
                // no padding rather than losing the real recommendations.
                console.warn("Couldn't pad out For You with trending titles:", err);
            }
        }

        if (ranked.length === 0) {
            listContainer.innerHTML = emptyState("Nothing new to suggest yet", `Add a few more ${/^show/i.test(mediaLabel) ? 'shows' : 'movies'} you like and check back for personalized picks.`);
            return;
        }

        renderSearchResults(ranked);
    } catch (error) {
        console.error("Error fetching For You recommendations:", error);
        listContainer.innerHTML = emptyState("Couldn't load your picks", "You might be offline. Check your connection and try again.", null, 'search');
    }
}

async function performTMDBSearch(query) {
    const listContainer = document.getElementById("searchResultsList");
    const heading = document.getElementById("searchResultsHeading");

    const token = ++peopleSearchToken;
    // v1.0.16 (Hanu): no "Results for" label.
    if (heading) heading.textContent = "";
    setDiscoverPeopleShown(false);
    // v1.0.29: while results are already showing, they stay (slightly
    // dimmed) until the new ones arrive and swap in, instead of the whole
    // list flashing back to loading placeholders on every letter.
    const SWAP_SEL = ".ex-tile, .person-row, .empty-state";
    const put = html => {
        listContainer.classList.remove("nv-searching");
        if (nvSearchRecent()) nvFlipSwap(listContainer, SWAP_SEL, () => { lastWrittenHTML.delete(listContainer); setInnerHTMLIfChanged(listContainer, html); });
        else listContainer.innerHTML = html;
    };
    const showing = !!listContainer.querySelector(".ex-tile, .person-row, .empty-state") && !listContainer.querySelector(".sk-grid, .sk-plist");
    if (showing && nvSearchRecent()) listContainer.classList.add("nv-searching");
    else listContainer.innerHTML = (query.startsWith("@") ? `<div class="sk-plist">${skPersonRow().repeat(4)}</div>` : skeletonExploreGrid());
    discoverShown = null; // the list now holds search results, not a category

    // People who've chosen to be findable, searched alongside TMDB. A
    // query starting with "@" searches people only.
    const topicsPromise = Promise.resolve([]);
    // v1.0.17 (Hanu): people show up only when the search starts with @.
    const peoplePromise = (query.startsWith("@") ? searchPeople(query) : Promise.resolve([])).catch(err => {
        console.warn("People search failed:", err);
        return [];
    });
    if (query.startsWith("@")) {
        const people = await peoplePromise;
        if (token !== peopleSearchToken) return;
        put(people.length
            ? peopleResultsHTML(people)
            : emptyState("No people found", `Nobody who shares their profile matches "${escapeHTML(query)}".`, null, 'search'));
        return;
    }

    // /search/multi rather than /search/tv or /search/movie - one query
    // across both, which is the whole point of the combined tab.
    const endpoint = `https://api.themoviedb.org/3/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(query)}`;

    try {
        const response = await fetch(endpoint);
        const data = await response.json();

        if (!response.ok) {
            console.warn(`TMDB search request failed (${response.status}):`, data?.status_message || data);
            if (token !== peopleSearchToken) return;
            put(emptyState("Couldn't search right now", "TMDB didn't answer. Check your connection and try again.", null, 'search'));
            return;
        }

        // /search/multi also returns `person` results, which nothing in
        // this list can render or add - filtered out before the empty
        // check so a query matching only actors reports "no results"
        // rather than rendering a row of blanks.
        const usable = (data.results || []).filter(r => r.media_type === 'tv' || r.media_type === 'movie');
        const people = await peoplePromise;
        if (token !== peopleSearchToken) return;

        if (usable.length === 0 && people.length) {
            put(peopleResultsHTML(people));
            return;
        }
        if (usable.length === 0) {
            put(emptyState("No matches", `Nothing matches "${escapeHTML(query)}". Check the spelling or try another title.`, null, 'search'));
            return;
        }

        renderSearchResults(usable, { typed: true });
        if (people.length) listContainer.insertAdjacentHTML("afterbegin", peopleResultsHTML(people));
        const topics = await topicsPromise;
        if (token !== peopleSearchToken) return;
        if (false && topics.length) { // v1.0.16 (Hanu): no Topics row in search
            const grid = listContainer.querySelector(".ex-grid");
            const html = `<section class="br-sec br-sec-search"><div class="up-label br-label">Topics</div><div class="br-chips">${topics.map(k => browseChip("keyword", k.id, cap(k.name))).join("")}</div></section>`;
            if (grid) grid.insertAdjacentHTML("beforebegin", html);
        }
    } catch (error) {
        console.error("Error searching TMDB:", error);
        if (token !== peopleSearchToken) return;
        put(emptyState("Couldn't search right now", "TMDB didn't answer. Check your connection and try again.", null, 'search'));
    }
}

// v1.0.21 (Hanu): Explore gets the same Shows and Movies buttons as Library,
// on computers only. Tapping the lit one shows both again.
let exploreTypeFilterValue = 'all';
let lastSearchRender = null;
function exploreTypeFilter() { return libSplitAllowed() ? exploreTypeFilterValue : 'all'; }
function exploreTypeKeep(x) {
    const f = exploreTypeFilter();
    if (f === 'all' || !x || !x.media_type || (x.media_type !== 'tv' && x.media_type !== 'movie')) return true;
    return x.media_type === f;
}
function markExploreTypeButtons() {
    const f = exploreTypeFilter();
    const tv = document.getElementById("exBtnTv"), mv = document.getElementById("exBtnMovie");
    if (tv) { tv.classList.toggle("primary", f === 'tv'); tv.setAttribute("aria-pressed", f === 'tv' ? "true" : "false"); }
    if (mv) { mv.classList.toggle("primary", f === 'movie'); mv.setAttribute("aria-pressed", f === 'movie' ? "true" : "false"); }
}
function toggleExploreType(id) {
    if (!libSplitAllowed()) return;
    exploreTypeFilterValue = exploreTypeFilterValue === id ? 'all' : id;
    markExploreTypeButtons();
    const input = document.getElementById("onlineSearchInput");
    const list = document.getElementById("searchResultsList");
    if (list) lastWrittenHTML.delete(list);
    if (currentDiscoverCategory === 'home' && !(input && input.value.trim())) renderExploreHome();
    else if (lastSearchRender) renderSearchResults(lastSearchRender.results, lastSearchRender.opts);
}
if (LIB_SPLIT_MQ) {
    const onExSplit = () => { try { markExploreTypeButtons(); if (exploreTypeFilterValue !== 'all') { const list = document.getElementById("searchResultsList"); if (list) lastWrittenHTML.delete(list); if (currentDiscoverCategory === 'home') renderExploreHome(); else if (lastSearchRender) renderSearchResults(lastSearchRender.results, lastSearchRender.opts); } } catch (e) {} };
    if (LIB_SPLIT_MQ.addEventListener) LIB_SPLIT_MQ.addEventListener("change", onExSplit); else if (LIB_SPLIT_MQ.addListener) LIB_SPLIT_MQ.addListener(onExSplit);
}

function renderSearchResults(results, opts = {}) {
    const listContainer = document.getElementById("searchResultsList");
    lastSearchRender = { results, opts };
    if (results && results.length) {
        const kept = results.filter(exploreTypeKeep);
        if (!kept.length) {
            listContainer.innerHTML = emptyState(exploreTypeFilter() === 'movie' ? "No movies here" : "No shows here", "Tap the lit button to see both again.");
            return;
        }
        results = kept;
    }

    if (!results || results.length === 0) {
        listContainer.innerHTML = emptyState("Nothing to show yet", "Try another list or search for a title.");
        return;
    }

    // Browsing a category leads with its top title as a big banner (the
    // same spotlight look Home uses), then the rest as cards.
    let featuredHTML = "";
    if (opts.featuredLabel) {
        // v1.0.5: the top title's picture glows behind Explore's top, the
        // same way Home and Upcoming do, instead of a big banner here.
        // v1.0.7: Explore's top picture is now a random show you don't
        // have yet, picked once each time the app opens (see pickExploreLead).
        pickExploreLead();
    }

    // v1.0.2: posters in a grid, the same size as Library and Home, with
    // the add button on the poster's corner.
    // v1.0.9: a "See all" list starts with a way back to Explore.
    const backHTML = exploreSubview ? exploreBackHTML() : "";
    const html = backHTML + featuredHTML + `<div class="nv-grid ex-grid" role="list">` + results.map(exploreTileHTML).join("") + `</div>`;
    listContainer.classList.remove("nv-searching");
    if (opts.typed && nvSearchRecent()) {
        nvFlipSwap(listContainer, ".ex-tile, .pp-row, .empty-state", () => { lastWrittenHTML.delete(listContainer); setInnerHTMLIfChanged(listContainer, html); });
    } else {
        listContainer.innerHTML = html;
    }
}

function exploreTileHTML(item) {
        // Type comes from the ITEM (combined search returns TV and movies
        // together), falling back to currentSearchType for single-type lists.
        const itemType = item.media_type === 'movie' || item.media_type === 'tv'
            ? item.media_type
            : currentSearchType;
        const isMovie = itemType === 'movie';
        const title = isMovie ? item.title : item.name;
        const posterUrl = item.poster_path ? `https://image.tmdb.org/t/p/w342${item.poster_path}` : '';
        const airDate = isMovie ? item.release_date : item.first_air_date;
        const year = airDate ? airDate.substring(0, 4) : '';
        const slug = isMovie ? `movie-${item.id}` : "tv-" + (item.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const isAdded = state.library.some(s => s.id === slug || (s.tmdbId === item.id && (s.type === 'movie') === isMovie));
        return `
            <div class="mq-tile ex-tile" role="listitem" tabindex="0" onclick="openSearchResultDetails(${item.id}, '${itemType}')" aria-label="${escapeHTML(title)}">
                <div class="mq-pw">
                    ${posterUrl ? `<img class="mq-poster" src="${posterUrl}" alt="" draggable="false" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'">` : `<div class="mq-poster mq-noposter">${escapeHTML(title)}</div>`}
                    ${isAdded ? `
                        <button class="search-add-btn added" onclick="event.stopPropagation();" disabled aria-label="In library">
                            <svg class="icon icon-small" viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>
                        </button>` : `
                        <button class="search-add-btn" onclick="event.stopPropagation(); importMediaData(${item.id}, '${itemType}', this)" aria-label="Add ${escapeHTML(title)} to library">
                            <svg class="icon icon-small" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>
                        </button>`}
                </div>
                <b class="mq-title">${escapeHTML(title)}</b>
                <span class="mq-meta">${year ? `${year} · ` : ''}${isMovie ? 'Movie' : 'Show'}</span>
            </div>`;
}


function createFeaturedBanner(item, label, kicker = null) {
    const itemType = item.media_type === 'movie' || item.media_type === 'tv' ? item.media_type : currentSearchType;
    const isMovie = itemType === 'movie';
    const title = isMovie ? item.title : item.name;
    const airDate = isMovie ? item.release_date : item.first_air_date;
    const year = airDate ? airDate.substring(0, 4) : '';
    const slug = isMovie ? `movie-${item.id}` : "tv-" + (item.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const isAdded = state.library.some(s => s.id === slug || (s.tmdbId === item.id && (s.type === 'movie') === isMovie));
    const rating = item.vote_average ? ` · ★ ${Number(item.vote_average).toFixed(1)}` : '';
    const poster = item.poster_path ? `https://image.tmdb.org/t/p/w342${item.poster_path}` : '';
    return `
        <div class="spotlight spotlight-featured" onclick="openSearchResultDetails(${item.id}, '${itemType}')" role="button" tabindex="0">
            <div class="spotlight-shade"></div>
            ${poster ? `<img class="spotlight-poster" src="${poster}" alt="" loading="lazy" decoding="async" onerror="this.style.display='none'">` : ''}
            <div class="spotlight-body">
                <div class="spotlight-kicker">${escapeHTML(kicker || `#1 in ${label}`)}</div>
                <div class="spotlight-title">${escapeHTML(title || '')}</div>
                <div class="spotlight-meta">${escapeHTML(year)}${year ? ' · ' : ''}${isMovie ? 'Movie' : 'Show'}${rating}</div>
                <div class="spotlight-overview">${escapeHTML(item.overview || '')}</div>
                <div class="spotlight-actions">
                    ${isAdded
                        ? `<button class="spotlight-btn primary" disabled onclick="event.stopPropagation()"><svg class="icon icon-small" viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>In library</button>`
                        : `<button class="spotlight-btn primary" onclick="event.stopPropagation(); addFeaturedToLibrary(${item.id}, '${itemType}', this)"><svg class="icon icon-small" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>Add to library</button>`}
                    <button class="spotlight-btn" onclick="event.stopPropagation(); openSearchResultDetails(${item.id}, '${itemType}')">Details</button>
                </div>
            </div>
        </div>
    `;
}

async function addFeaturedToLibrary(id, type, btn) {
    btn.disabled = true;
    btn.textContent = "Adding…";
    const proxy = document.createElement("button");
    try { await importMediaData(id, type, proxy); } catch (e) {}
    if (proxy.classList.contains("added") || state.library.some(s => s.tmdbId === id && (s.type === 'movie') === (type === 'movie'))) {
        btn.innerHTML = `<svg class="icon icon-small" viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>In library`;
    } else {
        btn.disabled = false;
        btn.innerHTML = `<svg class="icon icon-small" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>Add to library`;
    }
}

// v1.0.23 (Hanu): a title that isn't in your library opens straight away
// as a skeleton of its page - the same picture, title, buttons, cast,
// episodes and similar titles, as grey shapes - and fills in when TMDB
// answers, instead of nothing happening until then on a slow connection.
let detailsLoadToken = 0;
function showDetailsSkeleton(type) {
    const modal = document.getElementById("detailsModal");
    if (!modal) return;
    const sheet = modal.querySelector(".modal-sheet");
    currentItem = null;
    modal.classList.add("is-skel");
    modal.classList.remove("modal-compact");
    if (sheet) sheet.classList.remove("modal-sheet-compact");
    const head = document.getElementById("modalBackdropHeader");
    if (head) {
        head.style.backgroundImage = "none";
        head.classList.remove("is-poster-fill");
        if (!head.querySelector(".nv-head-skel")) head.insertAdjacentHTML("afterbegin", `<span class="skeleton sk-fill nv-head-skel" aria-hidden="true"></span>`);
    }
    const hp = document.getElementById("modalHeroPoster");
    if (hp) hp.style.display = "none";
    const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; return el; };
    set("modalTitle", skText("min(300px, 70vw)"));
    set("modalMeta", skText("52%"));
    const extra = document.getElementById("modalExtraInfo"); if (extra) { extra.innerHTML = ""; extra.style.display = "none"; }
    const watchOn = document.getElementById("modalWatchOn"); if (watchOn) watchOn.style.display = "none";
    set("modalDescription", `${skText("100%")}<br>${skText("74%")}`);
    const row = (labels, cls = "modal-actions-row movie-actions-grid", style = "") => `<div class="${cls}"${style ? ` style="${style}"` : ""}>${labels.map(([l, p]) => skBtn(l, "action-button", p)).join("")}</div>`;
    set("modalActions", type === "movie"
        ? row([["Watch", true], ["Remove"]]) + `<div style="margin-top: 10px;">${skBtn("Add to library", "action-button", true).replace('class="action-button', 'style="width:100%" class="action-button')}</div>`
        : row([["Next: S1 E1", true], ["Remove"]]) + row([["Stop watching"], ["Add to library", true]], "modal-actions-row", "grid-template-columns: repeat(2, 1fr); margin-top: 10px;"));
    const cast = set("modalCast", skeletonCast()); if (cast) { cast.hidden = false; cast.dataset.castKey = ""; }
    set("modalEpisodes", type === "movie" ? "" : skeletonEpisodes(5));
    const sim = set("modalSimilar", skeletonSimilar()); if (sim) { sim.hidden = false; sim.dataset.key = ""; }
    const rev = set("modalReviews", ""); if (rev) { rev.hidden = true; rev.dataset.key = ""; }
    if (!modal.classList.contains("open")) {
        modal.classList.add("open");
        lockBodyScroll("detailsModal");
    }
    if (sheet) sheet.scrollTop = 0;
}

async function openSearchResultDetails(tmdbId, type) {
    const slug = type === 'movie' ? `movie-${tmdbId}` : null;
    let existingItem = state.library.find(s => (s.tmdbId === tmdbId && (s.type === 'movie') === (type === 'movie')) || (slug && s.id === slug));

    if (existingItem) {
        openDetails(existingItem.id);
        return;
    }

    const loadToken = ++detailsLoadToken;
    showDetailsSkeleton(type);
    // Closed, or another title opened, while TMDB was answering.
    const stillWanted = () => loadToken === detailsLoadToken && document.getElementById("detailsModal").classList.contains("is-skel");

    try {
        if (type === 'movie') {
            const movieRes = await fetch(`https://api.themoviedb.org/3/movie/${tmdbId}?api_key=${TMDB_API_KEY}`);
            const movieData = await movieRes.json();
            if (!stillWanted()) return;

            // TMDB returns 200 with a {success:false, status_message:...}
            // body for things like an invalid/expired API key - res.ok alone
            // wouldn't catch that, so check the data shape itself too.
            if (!movieRes.ok || !movieData || !movieData.id) {
                throw new Error(`TMDB movie lookup failed: ${movieData?.status_message || movieRes.status}`);
            }

            currentItem = {
                id: `preview-movie-${movieData.id}`,
                tmdbId: movieData.id,
                type: 'movie',
                title: movieData.title,
                year: movieData.release_date ? movieData.release_date.substring(0, 4) : "N/A",
                poster: movieData.poster_path ? `https://image.tmdb.org/t/p/w500${movieData.poster_path}` : "",
                backdrop: movieData.backdrop_path ? `https://image.tmdb.org/t/p/w780${movieData.backdrop_path}` : "",
                description: movieData.overview || "No description available.",
                runtime: movieData.runtime ? `${movieData.runtime} min` : "120 min",
                releaseDate: movieData.release_date ? tmdbDateToISO(movieData.release_date) : new Date().toISOString(),
                status: movieData.status || '',
                rating: (typeof movieData.vote_average === 'number' && movieData.vote_average > 0) ? movieData.vote_average.toFixed(1) : '',
                collectionName: movieData.belongs_to_collection ? movieData.belongs_to_collection.name : null,
                collectionId: movieData.belongs_to_collection ? movieData.belongs_to_collection.id : null,
                isPreview: true,
                watched: false,
                lastWatchedAt: null
            };

            updateModalContent();
            const detailsModalMovie = document.getElementById("detailsModal");
            if (!detailsModalMovie.classList.contains("open")) {
                detailsModalMovie.classList.add("open");
                lockBodyScroll("detailsModal");
            }
            loadWatchAvailability(currentItem);
            return;
        }

        // TV: open the modal the moment the show's own info is back, then
        // fill episodes in behind it. Fetching every season is the slow
        // part (one request per season) and previously blocked the modal
        // from appearing at all until every single one had returned.
        const showRes = await fetch(`https://api.themoviedb.org/3/tv/${tmdbId}?api_key=${TMDB_API_KEY}`);
        const showData = await showRes.json();
        if (!stillWanted()) return;

        if (!showRes.ok || !showData || !showData.id) {
            throw new Error(`TMDB show lookup failed: ${showData?.status_message || showRes.status}`);
        }

        const previewId = `preview-tv-${showData.id}`;

        currentItem = {
            id: previewId,
            tmdbId: showData.id,
            type: 'tv',
            title: showData.name,
            year: showData.first_air_date ? showData.first_air_date.substring(0, 4) : "N/A",
            poster: tmdbShowPosterPath(showData) ? `https://image.tmdb.org/t/p/w500${tmdbShowPosterPath(showData)}` : "",
            backdrop: showData.backdrop_path ? `https://image.tmdb.org/t/p/w780${showData.backdrop_path}` : "",
            description: showData.overview || "No description available.",
            releaseDate: showData.first_air_date ? tmdbDateToISO(showData.first_air_date) : null,
            status: showData.status || '',
            rating: (typeof showData.vote_average === 'number' && showData.vote_average > 0) ? showData.vote_average.toFixed(1) : '',
            numberOfSeasons: (typeof showData.number_of_seasons === 'number') ? showData.number_of_seasons : null,
            numberOfEpisodes: (typeof showData.number_of_episodes === 'number') ? showData.number_of_episodes : null,
            isFinished: false,
            isStopped: false,
            isPreview: true,
            episodes: [],
            episodesLoading: true
        };

        selectedSeason = 1;
        updateModalContent();
        const detailsModalTV = document.getElementById("detailsModal");
        if (!detailsModalTV.classList.contains("open")) {
            detailsModalTV.classList.add("open");
            lockBodyScroll("detailsModal");
        }
        loadWatchAvailability(currentItem);

        let episodes = [];

        if (showData.seasons && showData.seasons.length > 0) {
            const validSeasons = showData.seasons.filter(s => s.season_number > 0);
            const seasonsData = await Promise.all(validSeasons.map(season => fetchTMDBSeason(tmdbId, season.season_number)));
            episodes = buildEpisodesFromSeasons(validSeasons, seasonsData);
        }

        // The person may have closed the modal or moved on to something
        // else while the season data was in flight - only apply it if
        // they're still looking at this same preview.
        if (currentItem && currentItem.id === previewId) {
            currentItem.episodes = episodes;
            currentItem.episodesLoading = false;
            scrollToNextEpisodeOnRender = true;
            updateModalContent();
        }

    } catch (err) {
        console.error("Error opening preview details:", err);
        if (stillWanted()) closeModal();
        showErrorToast(err?.message?.startsWith("TMDB") ? err.message : "Unable to load details.");
    }
}

// TMDB ids currently mid-add. The duplicate checks inside importMediaData
// read state.library, which isn't updated until the network round-trip
// finishes - so two quick taps on the same Add button (or the same show
// reached from two different cards) could BOTH pass the check before
// either one pushed, and add it twice. This closes that window.
const pendingAdds = new Set();

async function importMediaData(id, type, buttonElement) {
    if (!auth || !auth.currentUser) {
        showErrorToast("Please sign in to add items to your library.");
        return;
    }

    if (buttonElement) {
        buttonElement.disabled = true;
    }

    try {
        if (type === 'movie') {
            const availabilityPromise = fetchWatchAvailability(id, 'movie');
            const movieRes = await fetch(`https://api.themoviedb.org/3/movie/${id}?api_key=${TMDB_API_KEY}`);
            const movieData = await movieRes.json();

            if (!movieRes.ok || !movieData || !movieData.id) {
                throw new Error(`TMDB movie lookup failed: ${movieData?.status_message || movieRes.status}`);
            }

            const slug = `movie-${movieData.id}`;
            if (state.library.some(s => s.id === slug || (s.tmdbId === movieData.id && s.type === 'movie'))) {
                return;
            }
            if (pendingAdds.has(`movie-${movieData.id}`)) return;
            pendingAdds.add(`movie-${movieData.id}`);

            const availability = await availabilityPromise;

            const newMovie = {
                id: slug,
                tmdbId: movieData.id,
                type: 'movie',
                ownerId: state.activeProfileId,
                title: movieData.title,
                year: movieData.release_date ? movieData.release_date.substring(0, 4) : "N/A",
                poster: movieData.poster_path ? `https://image.tmdb.org/t/p/w500${movieData.poster_path}` : "",
                backdrop: movieData.backdrop_path ? `https://image.tmdb.org/t/p/w780${movieData.backdrop_path}` : "",
                description: movieData.overview || "No description available.",
                runtime: movieData.runtime ? `${movieData.runtime} min` : "120 min",
                releaseDate: movieData.release_date ? tmdbDateToISO(movieData.release_date) : new Date().toISOString(),
                status: movieData.status || '',
                rating: (typeof movieData.vote_average === 'number' && movieData.vote_average > 0) ? movieData.vote_average.toFixed(1) : '',
                watched: false,
                lastWatchedAt: null,
                addedAt: new Date().toISOString(),
                watchProviders: availability.providers,
                inCinemas: availability.inCinemas,
                watchLink: availability.link,
                contentRating: availability.contentRating,
                collectionName: movieData.belongs_to_collection ? movieData.belongs_to_collection.name : null,
                collectionId: movieData.belongs_to_collection ? movieData.belongs_to_collection.id : null
            };

            state.library.push(newMovie);
            const savedMovie = await saveItem(newMovie);
            if (!savedMovie) {
                state.library = state.library.filter(i => i.id !== newMovie.id);
                showErrorToast("Couldn't add to your library right now. Please try again.");
                if (buttonElement) {
                    buttonElement.disabled = false;
                    buttonElement.textContent = "Add to library";
                }
                return;
            }

            if (buttonElement) {
                buttonElement.className = "search-add-btn added";
                buttonElement.innerHTML = `<svg class="icon icon-small" viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>`;
            }
            // No "you'll be notified when it releases" confirmation
            // notification here on purpose - see the matching note on the
            // TV add flow below for why.

        } else {
            const availabilityPromise = fetchWatchAvailability(id, 'tv');
            // external_ids appended for the TVmaze lookup below (an exact
            // IMDB-id match beats the name-search fallback).
            const showRes = await fetch(`https://api.themoviedb.org/3/tv/${id}?api_key=${TMDB_API_KEY}&append_to_response=external_ids`);
            const showData = await showRes.json();

            if (!showRes.ok || !showData || !showData.id || !showData.name) {
                throw new Error(`TMDB show lookup failed: ${showData?.status_message || showRes.status}`);
            }

            const slug = "tv-" + showData.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
            if (state.library.some(s => s.id === slug || (s.tmdbId === showData.id && s.type !== 'movie'))) {
                return;
            }
            if (pendingAdds.has(`tv-${showData.id}`)) return;
            pendingAdds.add(`tv-${showData.id}`);

            // A previous removal may have archived this exact show's watch
            // history (see removeLibraryItem) under this same slug - check
            // for it now so a re-add can restore watched episodes instead
            // of starting the show over from scratch.
            let archivedShow = null;
            if (auth && auth.currentUser && db) {
                try {
                    const archivedDoc = await db.collection("users").doc(auth.currentUser.uid).collection("archivedShows").doc(slug).get();
                    if (archivedDoc.exists) archivedShow = archivedDoc.data();
                } catch (err) {
                    console.warn("Failed to check for archived watch history:", err);
                }
            }

            let episodes = [];
            // Stays undefined (not null) unless a TVmaze resolution is
            // actually attempted below - matches resolveTVmazeShow()'s own
            // undefined/null distinction, so a show added with no seasons
            // yet still gets a real attempt on its first background sync
            // rather than being permanently treated as "already tried".
            let tvmazeId;

            if (showData.seasons && showData.seasons.length > 0) {
                const validSeasons = showData.seasons.filter(s => s.season_number > 0);
                const seasonsData = await Promise.all(validSeasons.map(season => fetchTMDBSeason(id, season.season_number)));

                // Real per-episode timing, resolved once up front so the show
                // enters the library with accurate dates immediately instead
                // of waiting for the first background sync (see the TV
                // EPISODE RELEASE TIMING block near tmdbDateToISO).
                const timingContext = { title: showData.name };
                const tvmazeShow = await resolveTVmazeShow(timingContext, showData, showData.external_ids && showData.external_ids.imdb_id);
                tvmazeId = timingContext.tvmazeId;
                const broadcastTimingMap = buildBroadcastTimingMap(tvmazeShow);

                episodes = buildEpisodesFromSeasons(validSeasons, seasonsData, null, broadcastTimingMap);
            }

            // Carry watched flags (and the date each was watched on - see
            // setEpisodeWatched) over from the archived copy, matched by each
            // episode's stable "sXeY" id - the freshly-fetched list may
            // include newer episodes the archive never saw, which is fine,
            // they just stay unwatched like any other new episode.
            if (archivedShow && Array.isArray(archivedShow.episodes)) {
                const watchedMap = new Map(archivedShow.episodes.map(ep => [ep.id, { watched: ep.watched, watchedAt: ep.watchedAt || null, rewatchCount: ep.rewatchCount || 0, rewatchedAt: ep.rewatchedAt || null }]));
                episodes.forEach(ep => {
                    const archived = watchedMap.get(ep.id);
                    if (archived && archived.watched) {
                        ep.watched = true;
                        ep.watchedAt = archived.watchedAt;
                        ep.rewatchCount = archived.rewatchCount;
                        ep.rewatchedAt = archived.rewatchedAt;
                    }
                });
            }

            const availability = await availabilityPromise;

            const newShow = {
                id: slug,
                tmdbId: showData.id,
                type: 'tv',
                ownerId: state.activeProfileId,
                title: showData.name,
                year: showData.first_air_date ? showData.first_air_date.substring(0, 4) : "N/A",
                poster: tmdbShowPosterPath(showData) ? `https://image.tmdb.org/t/p/w500${tmdbShowPosterPath(showData)}` : "",
                backdrop: showData.backdrop_path ? `https://image.tmdb.org/t/p/w780${showData.backdrop_path}` : "",
                description: showData.overview || "No description available.",
                releaseDate: showData.first_air_date ? tmdbDateToISO(showData.first_air_date) : null,
                status: showData.status || '',
                rating: (typeof showData.vote_average === 'number' && showData.vote_average > 0) ? showData.vote_average.toFixed(1) : '',
                numberOfSeasons: (typeof showData.number_of_seasons === 'number') ? showData.number_of_seasons : null,
                numberOfEpisodes: (typeof showData.number_of_episodes === 'number') ? showData.number_of_episodes : null,
                isFinished: false,
                isStopped: archivedShow ? !!archivedShow.isStopped : false,
                addedAt: new Date().toISOString(),
                episodes: episodes,
                watchProviders: availability.providers,
                inCinemas: availability.inCinemas,
                watchLink: availability.link,
                contentRating: availability.contentRating
            };
            // Only set when a TVmaze resolution was actually attempted above -
            // an omitted key (rather than an explicit `undefined` value) is
            // what keeps this field out of the Firestore write entirely,
            // consistent with resolveTVmazeShow()'s own undefined/null
            // distinction (see its comment).
            if (typeof tvmazeId !== 'undefined') newShow.tvmazeId = tvmazeId;

            state.library.push(newShow);
            const savedShow = await saveItem(newShow);
            if (!savedShow) {
                state.library = state.library.filter(i => i.id !== newShow.id);
                showErrorToast("Couldn't add to your library right now. Please try again.");
                if (buttonElement) {
                    buttonElement.disabled = false;
                    buttonElement.textContent = "Add to library";
                }
                return;
            }

            // The restore is complete now that the show is back in the
            // live library - clear the archive entry so it doesn't linger
            // as a stale duplicate of what's now the real item.
            if (archivedShow && auth && auth.currentUser && db) {
                try {
                    await db.collection("users").doc(auth.currentUser.uid).collection("archivedShows").doc(slug).delete();
                } catch (err) {
                    console.warn("Failed to clear archived watch history after restore:", err);
                }
            }

            if (buttonElement) {
                buttonElement.className = "search-add-btn added";
                buttonElement.innerHTML = `<svg class="icon icon-small" viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>`;
            }
            if (archivedShow) {
                showToast(`Welcome back! Your watch history for "${showData.name}" was restored.`, "success");
            }
            // No "you'll be notified..." confirmation notification here on
            // purpose - a notification whose entire content is "you will get
            // a notification later" is just noise. The button's own added-
            // state (checkmark) and the toast above (restore case) already
            // confirm the add.
        }
    } catch (error) {
        console.error("Error adding media:", error);
        showErrorToast(error?.message?.startsWith("TMDB") ? error.message : "Failed to add item.");
        if (buttonElement) {
            buttonElement.disabled = false;
            buttonElement.textContent = "Add to library";
        }
    } finally {
        // MUST run on every exit, including the early returns and the
        // error path above. Without this the key stays in pendingAdds
        // forever, and removing a show then adding it back would silently
        // do nothing - the in-flight guard would reject it as already
        // being added. Both key shapes are cleared because only one of
        // them was ever set, and deleting a key that isn't there is a
        // no-op.
        pendingAdds.delete(`movie-${id}`);
        pendingAdds.delete(`tv-${id}`);
    }
}

/* =========================================================
   DATA HELPERS & SORTING
========================================================= */
function getItem(id) {
    return state.library.find(item => item.id === id);
}

// "Available" means "released" again now that TV episodes carry a real
// releaseDate (see the TV EPISODE RELEASE TIMING block near
// tmdbDateToISO). isReleased() already treats a missing/null date as
// released, so an episode NovaWatch couldn't get any timing data for at
// all still behaves the same safe way it did before this feature
// existed, rather than silently vanishing from "available" lists.
function getAvailableEpisodes(show) {
    if (!show.episodes) return [];
    return show.episodes.filter(ep => isReleased(ep.releaseDate));
}

// Only ever returns a released episode - an aired-but-unwatched one, not
// a future one still waiting on its release date. This is what "Next:
// SxEy", Continue Watching, and the up-next highlight in the episode
// list all key off, so none of them can ever offer to mark a future
// episode watched.
function getNextUnwatchedEpisode(show) {
    if (!show.episodes || show.episodes.length === 0) return null;
    const sortedEps = getAvailableEpisodes(show)
        .sort((a, b) => {
            if (a.season !== b.season) return a.season - b.season;
            return a.number - b.number;
        });
    return sortedEps.find(ep => !ep.watched) || null;
}

// Every released-but-unwatched episode that airs strictly before the given
// one - what toggleCurrentEpisodeWatched() uses to detect a "jumped ahead"
// mark-watched (opening S2E6 and marking it watched while S2E1-E5 are
// still sitting unwatched), so it can offer to catch those up in the same
// action instead of silently leaving a gap in the watch history.
function getEarlierUnwatchedEpisodes(show, episode) {
    if (!show.episodes) return [];
    return getAvailableEpisodes(show).filter(ep => {
        if (ep.watched) return false;
        return ep.season < episode.season || (ep.season === episode.season && ep.number < episode.number);
    });
}

// Which season the details modal should land on when a show is opened, so
// it always reflects where the user actually is in the show rather than
// whichever season happened to be selected last (which might belong to a
// different show entirely, or just be stale).
function getCurrentSeasonForShow(show) {
    if (!show.episodes || show.episodes.length === 0) return 1;

    const availableSeasons = [...new Set(show.episodes.map(ep => ep.season))].sort((a, b) => a - b);
    if (availableSeasons.length === 0) return 1;

    // A released-but-unwatched episode is the clearest signal of "the
    // season you're on" — land right on it, same as a "continue watching" row would.
    const nextEp = getNextUnwatchedEpisode(show);
    if (nextEp) return nextEp.season;

    // Otherwise everything released has been watched (or nothing has aired
    // yet) — use the season of the most recently watched episode, so a
    // caught-up show reopens where you left off instead of jumping back to
    // Season 1.
    const watchedSeasons = show.episodes.filter(ep => ep.watched).map(ep => ep.season);
    if (watchedSeasons.length > 0) return Math.max(...watchedSeasons);

    return availableSeasons[0];
}

function getTVProgress(show) {
    if (show.type === 'movie') {
        return {
            total: 1,
            watched: show.watched ? 1 : 0,
            percentage: show.watched ? 100 : 0,
            nextEpisode: null
        };
    }

    const available = getAvailableEpisodes(show);
    const watched = available.filter(episode => episode.watched);
    const nextEpisode = available.find(episode => !episode.watched);

    return {
        total: available.length,
        watched: watched.length,
        percentage: available.length ? Math.round((watched.length / available.length) * 100) : 0,
        nextEpisode: nextEpisode
    };
}

// "Up to date" (all known episodes watched, but the show is still
// actively producing more) vs "finished" (all episodes watched, show
// has ended) - now driven by TMDB's own `status` field ("Returning
// Series" vs "Ended"/"Canceled"/etc.) instead of an "any upcoming
// episodes" date check. This is a genuinely more reliable signal than
// per-episode dates ever were here, not just a fallback made necessary
// by removing them - a show's production status doesn't depend on any
// per-title timing data being accurate at all.
function isTVUpToDate(show) {
    if (show.type === 'movie' || show.isStopped) return false;
    const progress = getTVProgress(show);
    return (
        progress.total > 0 &&
        progress.watched === progress.total &&
        show.status === 'Returning Series'
    );
}

function isTVFinished(show) {
    if (show.type === 'movie') return show.watched;
    if (show.isStopped) return false;
    const progress = getTVProgress(show);
    return (
        progress.total > 0 &&
        progress.watched === progress.total &&
        show.status !== 'Returning Series'
    );
}

// Sorts by each show's most recently released episode - real air-date
// based now that episodes carry a genuine releaseDate again (see the TV
// EPISODE RELEASE TIMING block near tmdbDateToISO). This used to be a
// "most recently watched" substitute back when TV episodes didn't carry
// a release date at all - that substitute is gone now that the real
// thing is available again. Descending (newest first, oldest last).
function getLatestAiredEpisodeDate(show) {
    if (!show.episodes || show.episodes.length === 0) return 0;
    const released = show.episodes.filter(ep => ep.releaseDate && isReleased(ep.releaseDate));
    if (released.length === 0) return 0;
    return Math.max(...released.map(ep => new Date(ep.releaseDate).getTime()));
}

function sortTVShowsByLatestAired(shows) {
    return shows.sort((a, b) => getLatestAiredEpisodeDate(b) - getLatestAiredEpisodeDate(a));
}

function sortMoviesByWatchedDate(movies) {
    return movies.sort((a, b) => {
        const timeA = a.lastWatchedAt ? new Date(a.lastWatchedAt).getTime() : 0;
        const timeB = b.lastWatchedAt ? new Date(b.lastWatchedAt).getTime() : 0;
        return timeB - timeA;
    });
}

/* =========================================================
   TAB NAVIGATION
========================================================= */
// Closes every open modal or sheet, top-most first, each through its own
// close function so scroll locks, history and state are tidied the same
// way as when the user closes it by hand.
const OVERLAY_CLOSERS = [
    ["trailerModal", () => closeTrailer()],
    ["faqModal", () => closeFaq()],
    ["rewatchCountModal", () => closeRewatchPopup()],
    ["markPreviousEpisodesModal", () => closeMarkPreviousEpisodesModal()],
    ["episodeDetailsModal", () => closeEpisodeModal()],
    ["posterPickerModal", () => closePosterPicker()],
    ["libraryDisplayModal", () => closeLibraryDisplayModal()],
    ["regionPickerModal", () => closeRegionPicker()],
    ["editDisplayNameModal", () => closeEditDisplayNameModal()],
    ["deleteAccountModal", () => closeDeleteAccountModal()],
    ["addToHomeScreenModal", () => closeAddToHomeScreenModal()],
    ["pageOverlayModal", () => closePageOverlay()],
    ["detailsModal", () => closeModal()],
    ["collectionModal", () => closeCollection()],
    ["userProfileModal", () => closeUserProfile()],
];
function closeAllOverlays() {
    OVERLAY_CLOSERS.forEach(([id, close]) => {
        const m = document.getElementById(id);
        if (!m || !m.classList.contains("open")) return;
        try { close(); } catch (e) {
            m.classList.remove("open");
            try { unlockBodyScroll(id); } catch (e2) {}
        }
    });
}

// If the page is actually scrolling, the scroll-safety padding has already
// done its job and is now just empty space at the bottom of the list - the
// whole reason it exists is to give a SHORT page something to scroll. Drop
// it as soon as there's real scrolling, which is exactly when the leftover
// gap would otherwise become visible.
window.addEventListener("scroll", () => {
    if (window.scrollY > 40 && document.body.classList.contains("keyboard-scroll-safety")) {
        document.body.classList.remove("keyboard-scroll-safety");
    }
}, { passive: true });

// v1.0.5: this listener used to sit inside showPage, so every tab switch
// added one more copy of it. It now runs once.

var discoverShown = null;
// v1.0.7 (Hanu): the picture behind Explore's top is a random popular
// show that isn't in your library, picked once per app open like Home's.
var exploreLead = null, exploreLeadLoading = false;
async function pickExploreLead() {
    const glow = document.getElementById("exploreBackdrop");
    const paint = () => { if (glow && exploreLead) { const url = `url("https://image.tmdb.org/t/p/w780${exploreLead.backdrop_path}")`; if (glow.style.backgroundImage !== url) glow.style.backgroundImage = url; } };
    if (exploreLead) { paint(); return; }
    if (exploreLeadLoading) return;
    exploreLeadLoading = true;
    try {
        const pages = await Promise.all([1, 2].map(n => tmdbJSON(`tv/popular?page=${n}`).catch(() => ({ results: [] }))));
        const owned = new Set((state.library || []).map(i => i.tmdbId));
        const pool = pages.flatMap(p => p.results || []).filter(r => r.backdrop_path && !owned.has(r.id));
        if (pool.length) exploreLead = pool[Math.floor(Math.random() * pool.length)];
    } catch (e) {}
    exploreLeadLoading = false;
    paint();
}
function showPage(page, subType = null, focusSearch = false) {
    // Picking a tab while any modal is open closes it and goes there
    // (v1.12.1: every modal, not only Settings and its own pages).
    closeAllOverlays();

    // v1.0.6: on phones People is a tab inside Explore.
    if (page === "people") {
        openProfilePeople();
        return;
    }

    // v1.0.5 smooth switching: tapping the tab you're already on glides
    // back to the top instead of jumping, and the page isn't faded in again.
    const targetId = page === "settings" ? "settingsModal" : `${page}Page`;
    const current = document.querySelector(".page.active");
    const samePage = !!(current && current.id === targetId);

    // Defensive fix for a real bug: switching tabs while a search input is
    // still focused could leave body.keyboard-scroll-safety's 60vh bottom
    // padding stuck on forever (see its own comment in app.css) - a short
    // page (few results, a small library) then shows a huge empty gap of
    // real scrollable space below its actual content, on every device,
    // worse on whichever tab happens to have the least content. The
    // browser doesn't always reliably fire an input's blur event just
    // because its container gets hidden via display:none a moment later
    // (rather than removed from the DOM outright), so waiting on that
    // alone isn't enough. Blurring the focused search input directly here
    // fires blur immediately and reliably, and removing the class
    // unconditionally right after is a second guarantee that holds even
    // if something else focused it without going through the tracked
    // search inputs' own focus handler in the first place.
    if (document.activeElement && document.activeElement.tagName === 'INPUT') {
        document.activeElement.blur();
    }
    document.body.classList.remove("keyboard-scroll-safety");

    if (!samePage) document.querySelectorAll(".page").forEach(element => element.classList.remove("active"));

    const target = document.getElementById(targetId);
    const acct = document.querySelector(".sidebar-account");
    if (acct) acct.classList.remove("active");
    if (target) {
        target.classList.add("active");
    }
    // Scroll after the swap, in the same frame, so the old page never
    // visibly jumps to the top before it disappears.
    if (samePage) window.scrollTo({ top: 0, behavior: "smooth" });
    else window.scrollTo(0, 0);

    document.querySelectorAll(".nav-button").forEach(button => button.classList.remove("active"));

    // People has no tab of its own on phones; it lives under Explore there.
    const navPage = page === "people" && window.innerWidth < 1024 ? "discover"
        : page === "settings" ? (window.innerWidth < 1024 ? "profile" : "") : page;
    const navId = `nav${navPage.charAt(0).toUpperCase()}${navPage.slice(1)}`;
    const nav = document.getElementById(navId);
    if (nav) {
        nav.classList.add("active");
    }

    updateNavIndicator();

    if (page === "library" && !samePage) libraryGroupView = null;
    if (page === "library") setLibraryView(subType === 'tv' || subType === 'movie' ? subType : null);
    if (page === "discover") {
        pickExploreLead();
        // subType used to pick TV vs Movies here; the combined tab has no
        // type to pick, so every entry point behaves the same - keep any
        // active query, otherwise show the current category. Callers still
        // pass 'tv'/'movie' (from Library's empty-state CTAs) and it's now
        // harmlessly ignored rather than needing every call site changed.
        renderDiscoverCategories();
        const query = document.getElementById("onlineSearchInput").value.trim();
        if (!query && (currentDiscoverCategory === 'home' || currentDiscoverCategory === 'people' || currentDiscoverCategory === 'foryou')) {
            renderExploreHome();
        } else if (!query && !exploreSubview && currentDiscoverCategory !== 'browse') {
            renderExploreHome();
        } else if (false) {
            // v1.0.5: coming back to Explore keeps what's already on screen
            // for 10 minutes instead of flashing loading placeholders and
            // fetching the same list again.
            const list = document.getElementById("searchResultsList");
            const fresh = discoverShown && discoverShown.cat === currentDiscoverCategory
                && Date.now() - discoverShown.at < 10 * 60 * 1000
                && list && list.children.length && !list.querySelector(".skeleton, .empty-state");
            if (!fresh) {
                const cat = DISCOVER_CATEGORIES.find(c => c.id === currentDiscoverCategory);
                if (!cat || cat.id === 'foryou') fetchForYou();
                else if (cat.id === 'browse') renderBrowseHome();
                else fetchDiscoverCategory(cat);
                discoverShown = { cat: currentDiscoverCategory, at: Date.now() };
            }
        }

        // Only auto-focus when the person actually tapped their way to
        // Discover (focusSearch=true from the nav button) — never on the
        // programmatic tab restore on load, which would pop the mobile
        // keyboard unexpectedly the moment the app opens.
        if (focusSearch) {
            const input = document.getElementById("onlineSearchInput");
            if (input && false) {
                // v1.0.14 (Hanu): the keyboard opens only when the search bar itself is tapped.
                setTimeout(() => input.focus(), 150);
            }
        }
    }
    if (page === "home") renderHomeTab();
    if (page === "upcoming") { renderUpcomingSection(); scrollUpcomingToNow(samePage); }
    if (page === "home") requestAnimationFrame(() => { try { scrollAiringToNext(); } catch (e) {} });
    if (page === "settings") {
        if (!samePage && !profileTabAsked) profileTab = "account";
        prepareSettingsPage();
    }
    if (page === "people") {
        placePeopleUI("page");
        // The picture behind the top: whatever you watched last.
        try {
            const lead = [...(state.library || [])].sort((a, b) => libItemLastWatched(b) - libItemLastWatched(a))[0];
            const glow = document.getElementById("peopleBackdrop");
            const pic = lead && (lead.backdrop || lead.poster);
            if (glow) glow.style.backgroundImage = pic ? `url("${String(tmdbThumb(pic, 'w780')).replace(/"/g, "")}")` : "none";
        } catch (e) {}
        peopleWatching = null;
        markAcceptsSeen();
        renderPeople();
        const input = document.getElementById("peopleSearchInput");
        // v1.0.14 (Hanu): no automatic focus on the search bar.
    }
}

// Slides the shared glass capsule under whichever nav button is active,
// measuring the button's actual box so it works regardless of tab count
// or viewport width. animate=false snaps instantly (first paint, resize).
function updateNavIndicator(animate = true) {
    const nav = document.querySelector(".bottom-nav");
    const indicator = document.getElementById("navIndicator");
    const activeBtn = nav ? nav.querySelector(".nav-button.active") : null;
    if (!nav || !indicator || !activeBtn) return;

    if (!animate) {
        indicator.style.transition = "none";
    }

    positionNavIndicatorAt(activeBtn);

    if (!animate) {
        // Force layout before restoring the transition so the snap doesn't
        // itself animate from whatever the width/transform previously were.
        indicator.getBoundingClientRect();
        indicator.style.transition = "";
    }
}

// Shared positioning math for the pill - targets whichever button element
// is passed in, rather than always reading .nav-button.active, so the
// drag-to-switch gesture below can live-preview the indicator sliding
// under the finger without changing which tab is actually active yet
// (that only happens once the gesture is released).
function positionNavIndicatorAt(btn) {
    const nav = document.querySelector(".bottom-nav");
    const indicator = document.getElementById("navIndicator");
    if (!nav || !indicator || !btn) return;

    const navRect = nav.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    indicator.style.width = `${btnRect.width}px`;
    indicator.style.transform = `translateX(${btnRect.left - navRect.left}px)`;
}

window.addEventListener("resize", () => updateNavIndicator(false));

// Lets a finger land anywhere on the bar and drag across to the desired
// tab - the pill tracks the raw finger position continuously, in real
// time (every pointermove, not just when crossing into a new button),
// so the motion is genuinely visible throughout the whole gesture rather
// than the pill sitting still and then jumping. It keeps a fixed width
// while dragging and only resizes/settles into the target button's exact
// bounds once released, with a slight spring overshoot. A plain tap (no
// meaningful horizontal movement) is left completely alone.
function initNavBarDragToSwitch() {
    const nav = document.querySelector(".bottom-nav");
    const indicator = document.getElementById("navIndicator");
    if (!nav || !indicator) return;

    // Raised from an earlier, twitchier 10px - a normal tap's natural
    // finger wobble (especially common on touchscreens) could cross a
    // threshold that low on its own, accidentally engaging drag mode for
    // what was meant as a simple tap on a nav button. 22px requires more
    // deliberate, intentional horizontal movement before switching into
    // drag behavior, closer to typical native mobile drag-initiation
    // thresholds.
    const DRAG_THRESHOLD = 22;
    let startX = 0, startY = 0, dragging = false, pointerId = null, dragWidth = 0;
    let suppressNextClick = false, suppressClickTimer = null;

    // Belt-and-suspenders: swallow whatever click event follows a drag,
    // whichever element the browser decides to target it at. Navigation
    // itself is driven directly by finishDrag() below via showPage(), not
    // by this click at all - this listener exists purely to stop a
    // second, possibly-conflicting native click (a real risk once
    // setPointerCapture is involved) from firing right after and
    // silently reverting the tab that was just switched to. The timer
    // guarantees this flag can never get stuck true forever (e.g. if the
    // browser never actually fires a click at all after preventDefault on
    // pointerup) and end up silently eating some later, unrelated tap.
    nav.addEventListener("click", (e) => {
        if (suppressNextClick) {
            e.preventDefault();
            e.stopPropagation();
            suppressNextClick = false;
            clearTimeout(suppressClickTimer);
        }
    }, true);

    nav.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        startX = e.clientX;
        startY = e.clientY;
        dragging = false;
        pointerId = e.pointerId;
    });

    nav.addEventListener("pointermove", (e) => {
        if (e.pointerId !== pointerId) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        if (!dragging) {
            // Require the movement to actually be horizontal - an
            // accidental vertical wobble on a tap shouldn't hijack it.
            if (Math.abs(dx) < DRAG_THRESHOLD || Math.abs(dx) < Math.abs(dy)) return;
            dragging = true;
            nav.setPointerCapture(pointerId);
            // Zero transition lag during the drag itself - the pill has
            // to track the finger in real time for the motion to actually
            // read as continuous dragging rather than snapping between
            // rest points. The spring settle transition is restored in
            // finishDrag() below, once, for the release animation only.
            indicator.style.transition = "none";
            indicator.classList.add("dragging");
            dragWidth = indicator.getBoundingClientRect().width;
        }

        // This is the ONLY thing pointermove does now - purely visual,
        // no hit-testing. Which button counts as the target is decided
        // exactly once, synchronously, at release (see finishDrag) - not
        // guessed at here. An earlier version tried to track the
        // hovered button during the drag itself via a throttled
        // elementFromPoint() check, but that check could lag behind the
        // real finger position by up to a frame, or - for a fast flick -
        // never get a chance to run at all before release. Both were
        // real bugs: the pill would visually reach a tab but release
        // would revert to the start, or land on the wrong one.
        const navRect = nav.getBoundingClientRect();
        const rawX = e.clientX - navRect.left - (dragWidth / 2);
        const clampedX = Math.max(0, Math.min(rawX, navRect.width - dragWidth));
        indicator.style.width = `${dragWidth}px`;
        indicator.style.transform = `translateX(${clampedX}px)`;
    });

    function finishDrag(e) {
        if (pointerId === null || e.pointerId !== pointerId) return;

        if (dragging) {
            indicator.classList.remove("dragging");
            // Restore the default CSS transition (the spring/bounce
            // easing defined on .nav-indicator itself) now that the raw
            // 1:1 tracking is done - this is what animates the pill's
            // final settle, for both the success path below and the
            // released-outside-the-bar fallback.
            indicator.style.transition = "";

            // Nearest-button snapping, not a strict "is the release point
            // literally inside a button's own box" hit-test. The previous
            // version used document.elementFromPoint(), which only counts
            // as a hit when the finger is precisely over a .nav-button
            // element - releasing in the small gaps BETWEEN buttons (easy
            // to do with a thumb, especially mid-swipe, since there's a
            // real gap plus the bar's own padding around each button) fell
            // through to "outside any button" and reverted, even though
            // the release was clearly closer to one tab than any other.
            // This is what "doesn't switch unless you're fully on the
            // tab" actually was. Picking whichever button's horizontal
            // center the release point is nearest to - as long as the
            // release is still within the bar's own bounds at all -
            // matches how native tab bars feel: close enough commits, it
            // isn't all-or-nothing pixel precision.
            const navRect = nav.getBoundingClientRect();
            const withinBar = e.clientX >= navRect.left && e.clientX <= navRect.right
                && e.clientY >= navRect.top && e.clientY <= navRect.bottom;

            let releaseButton = null;
            if (withinBar) {
                let closestDist = Infinity;
                nav.querySelectorAll(".nav-button").forEach((btn) => {
                    const r = btn.getBoundingClientRect();
                    if (!r.width) return; // hidden on this screen size
                    const dist = Math.abs(e.clientX - (r.left + r.width / 2));
                    if (dist < closestDist) {
                        closestDist = dist;
                        releaseButton = btn;
                    }
                });
            }

            if (releaseButton) {
                e.preventDefault();
                suppressNextClick = true;
                clearTimeout(suppressClickTimer);
                suppressClickTimer = setTimeout(() => { suppressNextClick = false; }, 400);
                // Calls showPage() directly rather than
                // releaseButton.click() - after setPointerCapture, the
                // browser's own native click synthesis isn't guaranteed
                // to target the same element this resolved to, and that
                // mismatch was an earlier cause of navigation
                // intermittently reverting right after it committed.
                const targetPage = releaseButton.id.replace(/^nav/, "").toLowerCase();
                showPage(targetPage);
            } else {
                // Released outside the bar entirely - snap back to
                // wherever the actually-active tab is, undoing the live
                // preview.
                updateNavIndicator(true);
            }
        }

        dragging = false;
        pointerId = null;
    }

    nav.addEventListener("pointerup", finishDrag);
    nav.addEventListener("pointercancel", finishDrag);
}

document.addEventListener("DOMContentLoaded", initNavBarDragToSwitch);

// Switches between the TV Shows / Movies sub-views inside the Library
// tab, toggling the segmented control and showing/hiding each sub-view's
// container rather than re-rendering the whole page.
// Kept because showPage() and several empty-state CTAs still pass a
// subType ('tv'/'movie') when navigating here. There is no view to switch
// any more, so the argument is ignored and the one combined list renders.
function setLibraryView(type) {
    // v1.0.6 (Hanu): TV shows and films together in one Library again.
    currentLibraryFilter = 'all';
    renderLibraryControls();
    renderLibrarySection();
    markLibraryNav();
}

// Which menu item is lit on computers depends on the half of the library
// that's open.
function markLibraryNav() {
    const onLib = document.getElementById("libraryPage") && document.getElementById("libraryPage").classList.contains("active");
    const tv = document.getElementById("navLibraryTv");
    const mv = document.getElementById("navLibraryMovies");
    if (tv) tv.classList.toggle("active", !!onLib && currentLibraryFilter !== 'movie');
    if (mv) mv.classList.toggle("active", !!onLib && currentLibraryFilter === 'movie');
}


/* =========================================================
   HOME TAB RENDER
========================================================= */
function renderHomeTab() {
    updateHomeUI();

    // Only counts shows/movies that have actually been watched - these
    // two used to just count everything sitting in the library
    // (added-but-unwatched included), which inflated the tiles above
    // what "Viewing Analytics" should mean. Episodes below was already
    // correct (filtered to watchedEps) - these two are now consistent
    // with it.
    const totalShows = state.library.filter(i => i.type !== 'movie' && i.episodes && i.episodes.some(ep => ep.watched)).length;
    const totalMovies = state.library.filter(i => i.type === 'movie' && i.watched).length;
    
    let totalWatchedEpisodes = 0;
    let totalMinutes = 0;
    let totalRewatches = 0;
    const watchedDates = new Set();

    state.library.forEach(item => {
        if (item.type === 'movie') {
            if (item.watched) {
                const match = (item.runtime || "").match(/(\d+)/);
                const mins = match ? parseInt(match[1], 10) : 120;
                const rewatches = item.rewatchCount || 0;
                // The original watch plus every logged rewatch each count
                // their own pass at the runtime toward total watch time -
                // rewatch time folds into this total rather than getting
                // its own separate stat.
                totalMinutes += mins * (1 + rewatches);
                totalRewatches += rewatches;
                if (item.lastWatchedAt) watchedDates.add(item.lastWatchedAt.slice(0, 10));
            }
        } else if (item.episodes) {
            let watchedEps = item.episodes.filter(ep => ep.watched);
            totalWatchedEpisodes += watchedEps.length;
            
            watchedEps.forEach(ep => {
                const match = (ep.runtime || "").match(/(\d+)/);
                const mins = match ? parseInt(match[1], 10) : 45;
                const rewatches = ep.rewatchCount || 0;
                totalMinutes += mins * (1 + rewatches);
                totalRewatches += rewatches;
                if (ep.watchedAt) watchedDates.add(ep.watchedAt.slice(0, 10));
            });
        }
    });

    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    
    document.getElementById("totalWatchTime").textContent = `${days} days, ${hours} hours, ${minutes} minutes`;

    // Still computed and kept on state, just no longer shown anywhere. The
    // badge was removed from Home, but the streak itself is real tracked
    // data: the 7-day and 30-day achievements read longestStreak out of
    // computeAchievementStats (which derives it independently), and this
    // current-run figure stays available for the data export and for
    // anything that wants it later without having to recompute it.
    state.currentStreak = getCurrentWatchStreak(watchedDates);

    // Same flat stat strip Library and Upcoming use (no tiles).
    const statCell = (v, k) => `<div class="sv-stat"><span class="sv-stat-v">${v}</span><span class="sv-stat-k">${k}</span></div>`;
    // v1.0.0: numbers you can act on, not lifetime totals.
    const hs = computeHomeNow();
    setInnerHTMLIfChanged(document.getElementById("dashboardStats"),
        statCell(hs.waiting, hs.waiting === 1 ? "episode waiting" : "episodes waiting") +
        statCell(hs.inProgress, hs.inProgress === 1 ? "show in progress" : "shows in progress") +
        statCell(hs.today, "out today") +
        statCell(hs.week, "out in 7 days"));

    renderContinueWatching();
    try { renderHomeHeroArt(); } catch (e) {}
}

// v1.0.1: numbers for the top of Home. Only things that don't depend on
// when you ticked episodes off (a library added in one go would make
// "watched this week" count everything you've ever watched).
function computeHomeNow() {
    const lib = state.library || [];
    let waiting = 0, today = 0, week = 0, inProgress = 0;
    lib.forEach(item => {
        if (item.type === 'movie') {
            if (!item.watched && item.releaseDate && isReleased(item.releaseDate)) waiting++;
            if (item.releaseDate) { const n = daysUntil(item.releaseDate); if (n === 0) today++; if (n >= 0 && n < 7) week++; }
            return;
        }
        if (item.isStopped) return;
        let w = 0, seen = 0;
        (item.episodes || []).forEach(ep => {
            if (ep.watched) seen++;
            if (!ep.watched && ep.releaseDate && isReleased(ep.releaseDate)) { waiting++; w++; }
            if (ep.releaseDate) { const n = daysUntil(ep.releaseDate); if (n === 0) today++; if (n >= 0 && n < 7) week++; }
        });
        if (w && seen) inProgress++;
    });
    return { waiting, today, week, inProgress };
}

// v1.0.0: the top of Home is about what to watch next: the newest
// episode waiting for you, with Mark watched one tap away, its poster on
// the right on computers and its picture glowing softly behind the top.
let homeLeadId = null;
function renderHomeHeroArt() {
    const hero = document.querySelector("#homePage .home-hero");
    const box = document.getElementById("homeUpNext");
    if (!hero || !box) return;
    let art = hero.querySelector(".home-art");
    let glow = hero.querySelector(".home-backdrop");
    let data = { tvItems: [], movieItems: [] };
    if (libraryLoaded) { try { data = getContinueWatchingItems(); } catch (e) {} }
    const list = [
        ...data.tvItems.map(e => ({ item: e.show, ep: e.episode, type: 'tv' })),
        ...data.movieItems.map(m => ({ item: m, ep: null, type: 'movie' }))
    ].filter(x => x.item)
        // v1.0.7 fix: a film that isn't out yet can't be the one to watch
        // next (its Mark watched button only said it wasn't released).
        .filter(x => x.type !== 'movie' || isReleased(x.item.releaseDate));
    if (!libraryLoaded) {
        if (art) art.remove();
        if (glow) glow.remove();
        hero.classList.remove("has-art");
        setInnerHTMLIfChanged(box, skPageTop("up next", { buttons: ["Mark watched", "Episode details"] }));
        return;
    }
    if (!list.length) {
        if (art) art.remove();
        if (glow) glow.remove();
        hero.classList.remove("has-art");
        setInnerHTMLIfChanged(box, `
            <div class="up-kicker">up next</div>
            <h2 class="home-un-title">All caught up<span class="nv-accent">Nothing is waiting.</span></h2>
            <div class="home-un-sub">New episodes from your library will show up here.</div>
            <div class="home-un-actions"><button class="home-un-btn primary" type="button" onclick="showPage('discover', null, true)">Find something new</button></div>`);
        return;
    }
    // v1.0.4: a different show from Continue watching each time NovaWatch
    // opens, kept the same while it stays open (and while it's still in
    // Continue watching).
    let lead = list.find(x => x.item.id === homeLeadId);
    if (!lead) {
        lead = list[Math.floor(Math.random() * list.length)];
        homeLeadId = lead.item.id;
    }
    const epId = lead.ep ? lead.ep.id : '';
    const out = lead.type === 'tv' && lead.ep && lead.ep.releaseDate ? (() => {
        const n = daysUntil(lead.ep.releaseDate);
        // v1.0.4: plain words for how long it has been waiting.
        return n === 0 ? "out today" : n === -1 ? "out yesterday" : n >= -6 ? `out ${-n} days ago` : "ready when you are";
    })() : "ready when you are";
    const sub = lead.type === 'tv' && lead.ep
        ? `S${lead.ep.season} · E${lead.ep.number}${lead.ep.title ? ` · ${escapeHTML(lead.ep.title)}` : ""}`
        : `${escapeHTML(lead.item.year || "")} · Movie`;
    setInnerHTMLIfChanged(box, `
        <div class="up-kicker">up next</div>
        <h2 class="home-un-title" role="button" tabindex="0" onclick="openDetails('${lead.item.id}')">${escapeHTML(lead.item.title)}${out ? `<span class="nv-accent">${out.charAt(0).toUpperCase() + out.slice(1)}.</span>` : ""}</h2>
        <div class="home-un-sub">${sub}</div>
        <div class="home-un-actions">
            <button class="home-un-btn primary" type="button" onclick="markContinueItemWatched('${lead.type}', '${lead.item.id}', '${epId}')">
                <svg class="icon" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>Mark watched</button>
            <button class="home-un-btn" type="button" onclick="${lead.type === 'tv' && epId ? `openDetails('${lead.item.id}'); setTimeout(() => openEpisodeDetails('${epId}'), 250)` : `openDetails('${lead.item.id}')`}">${lead.type === 'tv' ? 'Episode details' : 'Details'}</button>
        </div>`);

    if (!glow) {
        glow = document.createElement("div");
        glow.className = "home-backdrop";
        glow.setAttribute("aria-hidden", "true");
        hero.insertBefore(glow, hero.firstChild);
    }
    const bg = (lead.ep && lead.ep.still) || lead.item.backdrop || lead.item.poster;
    const bgUrl = bg ? `url("${String(tmdbThumb(bg, 'w780')).replace(/"/g, "")}")` : "none";
    if (glow.style.backgroundImage !== bgUrl) glow.style.backgroundImage = bgUrl;
    // v1.0.1: no second poster of the same show on the right. The top of
    // Home is the one place the Up next show appears; Continue watching
    // below starts with the show after it.
    if (art) art.remove();
    hero.classList.add("has-art");
}

/* =========================================================
   LIBRARY FILTER & SORT
   Both persist to localStorage rather than resetting each visit - the way
   someone wants their own library ordered is a standing preference, not a
   per-session one, and having it snap back to defaults on every open is
   exactly the kind of thing that makes a control feel not worth using.
   Same storage approach as the Library Display visibility prefs.
========================================================= */
const LIBRARY_FILTER_KEY = "novawatch-library-filter";

// v1.13.2: TV shows and movies are kept apart (Hanu). Phones switch
// between them at the top of Library; computers have a menu item each.
const LIBRARY_FILTERS = [
    { id: 'tv',    label: 'Shows' },
    { id: 'movie', label: 'Movies' }
];

let currentLibraryFilter = 'all';

function loadLibraryPrefs() {
    try {
        const f = localStorage.getItem(LIBRARY_FILTER_KEY);
        currentLibraryFilter = 'all'; // v1.0.6: one list for shows and films
    } catch (e) {
        // Private mode / storage disabled - the default is fine.
    }
}

function renderLibraryControls() {
    renderLibrarySortControl();
    const filterRow = document.getElementById("libraryFilterRow");
    if (!filterRow) return;
    filterRow.innerHTML = LIBRARY_FILTERS.map(f => `
        <button class="category-chip${f.id === currentLibraryFilter ? ' active' : ''}"
                onclick="setLibraryFilter('${f.id}')">${f.label}</button>
    `).join('');
}

// v1.0.19 (Hanu): on computers, Shows and Movies buttons beside the Library
// search show just one kind; tapping the lit one shows both again. Phones
// always show shows and films together.
function libSplitAllowed() { return !!(LIB_SPLIT_MQ && LIB_SPLIT_MQ.matches); }
function libraryTypeFilter() { return libSplitAllowed() ? currentLibraryFilter : 'all'; }
function markLibraryTypeButtons() {
    const f = libraryTypeFilter();
    const tv = document.getElementById("libBtnTv"), mv = document.getElementById("libBtnMovie");
    if (tv) { tv.classList.toggle("primary", f === 'tv'); tv.setAttribute("aria-pressed", f === 'tv' ? "true" : "false"); }
    if (mv) { mv.classList.toggle("primary", f === 'movie'); mv.setAttribute("aria-pressed", f === 'movie' ? "true" : "false"); }
}
if (LIB_SPLIT_MQ) {
    const onLibSplit = () => { try { markLibraryTypeButtons(); if (typeof renderLibrarySection === "function" && document.getElementById("libraryPage")) renderLibrarySection(); } catch (e) {} };
    if (LIB_SPLIT_MQ.addEventListener) LIB_SPLIT_MQ.addEventListener("change", onLibSplit); else if (LIB_SPLIT_MQ.addListener) LIB_SPLIT_MQ.addListener(onLibSplit);
}
function toggleLibraryType(id) {
    if (!libSplitAllowed()) return;
    currentLibraryFilter = currentLibraryFilter === id ? 'all' : id;
    markLibraryTypeButtons();
    renderLibrarySection();
}

function setLibraryFilter(id) {
    currentLibraryFilter = 'all';
    try { localStorage.setItem(LIBRARY_FILTER_KEY, currentLibraryFilter); } catch (e) {}
    renderLibraryControls();
    renderLibrarySection();
    markLibraryNav();
}


/* Library sort. Applied AFTER items are bucketed into categories, so it
   reorders within each block rather than flattening the categories away.
   Remembered per account on this device (falls back to the last choice
   made by anyone on the device, then A to Z). */
const LIBRARY_SORT_KEY = "novawatch-library-sort";
const LIBRARY_SORTS = [
    { id: 'az',       label: 'A to Z' },
    { id: 'za',       label: 'Z to A' },
    { id: 'recent',   label: 'Recently watched' },
    { id: 'finished', label: 'Latest finished' },
    { id: 'release',  label: 'Release date' },
    { id: 'added',    label: 'Recently added' },
    { id: 'progress', label: 'Most watched' }
];
// v1.0.6 (Hanu): no sort choice any more - the Library is always in the
// order you last watched things, most recent first.
let currentLibrarySort = 'recent';
function librarySortKey() {
    const uid = (typeof auth !== "undefined" && auth.currentUser) ? auth.currentUser.uid : "";
    return uid ? `${LIBRARY_SORT_KEY}:${uid}` : LIBRARY_SORT_KEY;
}
function loadLibrarySortPref() {
    try {
        const v = localStorage.getItem(librarySortKey()) || localStorage.getItem(LIBRARY_SORT_KEY);
        currentLibrarySort = 'recent';
    } catch (e) { currentLibrarySort = 'recent'; }
}
function setLibrarySort(id) {
    if (!LIBRARY_SORTS.some(x => x.id === id)) return;
    currentLibrarySort = 'recent';
    librarySortLoadedFor = librarySortKey();
    try { localStorage.setItem(librarySortKey(), id); localStorage.setItem(LIBRARY_SORT_KEY, id); } catch (e) {}
    renderLibrarySortControl();
    renderLibrarySection();
}
// The saved sort is per account, and the account is only known once
// Firebase has signed in, so re-read it whenever the account changes.
let librarySortLoadedFor = null;
function renderLibrarySortControl() {
    const who = librarySortKey();
    if (who !== librarySortLoadedFor) { librarySortLoadedFor = who; loadLibrarySortPref(); }
    const sel = document.getElementById("librarySortSelect");
    if (!sel) return;
    if (!sel.options.length) sel.innerHTML = LIBRARY_SORTS.map(o => `<option value="${o.id}">${o.label}</option>`).join("");
    sel.value = currentLibrarySort;
}
const libTimeOf = (iso) => { const t = iso ? new Date(iso).getTime() : 0; return isNaN(t) ? 0 : t; };
// Last time you watched anything of it.
function libItemLastWatched(item) {
    if (item.type === 'movie') return libTimeOf(item.lastWatchedAt);
    let t = 0;
    (item.episodes || []).forEach(ep => { if (ep.watched) t = Math.max(t, libTimeOf(ep.watchedAt)); });
    return t;
}
// When you finished it: a watched film's watch date, or the date you
// watched the last released episode of a finished/up-to-date show.
// Anything not finished counts as 0 so it sorts after the finished ones.
function libItemFinishedAt(item) {
    if (item.type === 'movie') return item.watched ? libTimeOf(item.lastWatchedAt) || 1 : 0;
    const p = getTVProgress(item);
    if (!p.total || p.watched < p.total) return 0;
    return libItemLastWatched(item) || 1;
}
// A film's release date; for a show, when its latest episode came out
// (or its first one, if nothing has aired yet).
function libItemReleaseTime(item) {
    if (item.type === 'movie') return libTimeOf(item.releaseDate);
    const latest = getLatestAiredEpisodeDate(item);
    if (latest) return latest;
    const dates = (item.episodes || []).map(ep => libTimeOf(ep.releaseDate)).filter(Boolean);
    return dates.length ? Math.min(...dates) : 0;
}
function libItemProgress(item) {
    if (item.type === 'movie') return item.watched ? 100 : 0;
    const p = getTVProgress(item);
    return p.total ? (p.watched / p.total) * 100 : 0;
}
function applyLibrarySort(items) {
    // numeric so "Season 2" precedes "Season 10"; sensitivity 'base' so
    // accented and cased titles collate naturally.
    const byTitle = (a, b) => (a.title || '').localeCompare(b.title || '', undefined, { numeric: true, sensitivity: 'base' });
    const desc = (fn) => (a, b) => (fn(b) - fn(a)) || byTitle(a, b);
    const cmp = {
        az: byTitle,
        za: (a, b) => byTitle(b, a),
        recent: desc(libItemLastWatched),
        finished: desc(libItemFinishedAt),
        release: desc(libItemReleaseTime),
        added: desc(i => libTimeOf(i.addedAt)),
        progress: desc(libItemProgress)
    }[currentLibrarySort] || byTitle;
    return [...items].sort(cmp);
}


/* One combined library renderer, replacing the separate TV and movie
   ones. Categories merge by MEANING rather than by media type: a finished
   show and a watched film are the same idea to someone scanning their
   library, so they share a block. TV-only concepts (In Progress, Up to
   Date, Stopped Watching) simply have no movie members, which is fine -
   empty blocks are never rendered. */
function renderLibraryHero() {
    const lib = state.library || [];
    const shows = lib.filter(i => i.type !== 'movie');
    const movies = lib.filter(i => i.type === 'movie');
    const inProg = shows.filter(i => { if (i.isStopped) return false; const p = getTVProgress(i); return p.watched > 0 && p.watched < p.total; }).length;
    const done = shows.filter(i => !i.isStopped && isTVFinished(i)).length + movies.filter(i => i.watched).length;
    const upToDate = shows.filter(i => !i.isStopped && !isTVFinished(i) && (() => { const p = getTVProgress(i); return p.total > 0 && p.watched === p.total; })()).length;
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    // v1.0.6: built like Home and Upcoming - a small label, the title,
    // a light-blue second line, one line of numbers, then two buttons.
    const title = document.getElementById("libTitle");
    // v1.0.23: grey bars, not "0 shows", while the library is still loading.
    if (!libraryLoaded && !lib.length) {
        if (title) setInnerHTMLIfChanged(title, `${skText("62%")}<span class="nv-accent">${skText("46%")}</span>`);
        setInnerHTMLIfChanged(document.getElementById("libStats"), skText("40%"));
        return;
    }
    if (title) setInnerHTMLIfChanged(title, `${plural(shows.length, 'show', 'shows')}<span class="nv-accent">and ${plural(movies.length, 'movie', 'movies')}.</span>`);
    const bits = [`${inProg} in progress`, `${upToDate} up to date`, `${done} finished`];
    setInnerHTMLIfChanged(document.getElementById("libStats"), bits.join(" · "));
    // The picture behind the top, and the second button: whatever you
    // watched last.
    const lead = [...lib].sort((a, b) => libItemLastWatched(b) - libItemLastWatched(a))[0];
    const actions = document.getElementById("libActions");
    if (actions) setInnerHTMLIfChanged(actions, `
        <button class="home-un-btn primary" type="button" onclick="showPage('discover', null, true)">Find something new</button>
        ${lead && libItemLastWatched(lead) ? `<button class="home-un-btn" type="button" onclick="openDetails('${escapeHTML(lead.id)}')">Last watched</button>` : ""}`);
    const glow = document.getElementById("libBackdrop");
    if (glow) {
        const pic = lead && (lead.backdrop || lead.poster);
        const url = pic ? `url("${String(tmdbThumb(pic, 'w780')).replace(/"/g, "")}")` : "none";
        if (glow.style.backgroundImage !== url) glow.style.backgroundImage = url;
    }
}

function renderLibrarySection(containerId = "libraryCategories", inputId = "librarySearchInput") {
    if (containerId === "libraryCategories") { try { renderLibraryHero(); } catch (e) {} }
    const container = document.getElementById(containerId);
    const searchInput = document.getElementById(inputId);
    const query = searchInput ? searchInput.value.trim().toLowerCase() : "";

    let items = state.library;
    const typeFilter = libraryTypeFilter();
    if (typeFilter === 'tv') items = items.filter(i => i.type === 'tv' || !i.type);
    else if (typeFilter === 'movie') items = items.filter(i => i.type === 'movie');
    if (query) {
        items = items.filter(item => item.title.toLowerCase().includes(query));
    }

    // Same "still loading, not actually empty" guard as renderContinueWatching.
    if (!items.length && !libraryLoaded) {
        setInnerHTMLIfChanged(container, skeletonLibrary());
        return;
    }

    if (!items.length) {
        // Query-aware: "your library is empty" is simply false when there
        // ARE titles and the search just didn't match any of them.
        if (query) {
            setInnerHTMLIfChanged(container, emptyState("No matches", "Nothing in your library matches that search."));
        } else if (typeFilter === 'tv' || typeFilter === 'movie') {
            // Distinguishes "you have no movies" from "your library is
            // empty" - claiming the whole library is empty while a filter
            // is hiding 119 shows would be plainly wrong.
            const label = typeFilter === 'movie' ? 'movies' : 'shows';
            setInnerHTMLIfChanged(container, emptyState(`No ${label} yet`, `You haven't added any ${label} to your library.`, { label: "Browse Explore", onclick: "showPage('discover', null, true)" }));
        } else {
            setInnerHTMLIfChanged(container, emptyState("Your library is empty", "Shows and movies you add will show up here.", { label: "Browse Explore", onclick: "showPage('discover', null, true)" }));
        }
        return;
    }

    const shows = items.filter(i => i.type === 'tv' || !i.type);
    const movies = items.filter(i => i.type === 'movie');

    const inProgress = sortTVShowsByLatestAired(shows.filter(item => {
        if (item.isStopped) return false;
        const p = getTVProgress(item);
        return p.watched > 0 && p.watched < p.total;
    }));

    const upToDate = sortTVShowsByLatestAired(shows.filter(item => !item.isStopped && isTVUpToDate(item)));

    // Finished shows and watched films - the same idea, one block.
    const finished = [
        ...sortTVShowsByLatestAired(shows.filter(item => !item.isStopped && isTVFinished(item))),
        ...sortMoviesByWatchedDate(movies.filter(item => item.watched))
    ];

    // Nothing watched yet, and available to watch.
    const unwatched = [
        ...sortTVShowsByLatestAired(shows.filter(item => {
            if (item.isStopped) return false;
            const p = getTVProgress(item);
            return p.total > 0 && p.watched === 0;
        })),
        ...movies.filter(item => !item.watched && isReleased(item.releaseDate))
    ];

    // Nothing to watch yet - a show with no aired episodes, or an unreleased film.
    const comingSoon = [
        ...sortTVShowsByLatestAired(shows.filter(item => {
            if (item.isStopped) return false;
            return getTVProgress(item).total === 0;
        })),
        ...movies.filter(item => !item.watched && !isReleased(item.releaseDate))
    ];

    const stopped = sortTVShowsByLatestAired(shows.filter(item => item.isStopped));

    const visPrefs = getLibraryVisibilityPrefs();

    // v1.0.21 (Hanu): Stopped watching comes right after Up to date, and
    // Finished and Coming soon are each split into films and shows.
    const isMv = i => i.type === 'movie';
    function libraryGroupsInOrder() {
        return {
            "Continue watching": inProgress,
            "Up to date": upToDate,
            "Stopped watching": stopped,
            "Finished | Movies": finished.filter(isMv),
            "Finished | Shows": finished.filter(i => !isMv(i)),
            // v1.0.0 (Hanu): Not started is split into films and shows too.
            "Not started | Movies": unwatched.filter(isMv),
            "Not started | Shows": unwatched.filter(i => !isMv(i)),
            "Coming soon | Movies": comingSoon.filter(isMv),
            "Coming soon | Shows": comingSoon.filter(i => !isMv(i))
        };
    }
    // v1.0.8 (Hanu): shows and films stay together, grouped by where you
    // are with them again, each group a grid with the last watched first.
    let html = "";
    // v1.0.24 (Hanu): both Coming soon groups list the soonest release
    // first; a title with no date yet goes last.
    const soonTime = (i) => { const d = getCardReleaseDate(i); const t = d ? new Date(d).getTime() : NaN; return isNaN(t) ? Infinity : t; };
    const S = (list, title) => (title && title.startsWith("Coming soon"))
        ? [...list].sort((a, b) => (soonTime(a) - soonTime(b)) || String(a.title || "").localeCompare(String(b.title || "")))
        : applyLibrarySort(list);
    if (containerId === "libraryCategories" && libraryGroupView) {
        const groups = libraryGroupsInOrder();
        const list = groups[libraryGroupView];
        if (list && list.length) {
            setInnerHTMLIfChanged(container, `<button class="br-back" type="button" onclick="closeLibraryGroup()"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>Library</button>` + renderCategoryBlock(libraryGroupView, S(list, libraryGroupView)));
            return;
        }
        libraryGroupView = null;
    }
    Object.entries(libraryGroupsInOrder()).forEach(([title, list]) => { if (list.length > 0) html += renderCategoryBlock(title, S(list, title)); });

    if (!html) {
        // Everything the query matched is inside a category the person has
        // hidden in Library Display - so say that, rather than "nothing
        // matched", which would send them looking for a typo.
        html = emptyState("Nothing to show", "Nothing in your library matches this yet.");
    }

    setInnerHTMLIfChanged(container, html);
}

// v1.0.9 (Hanu): each Library group shows its latest 9, with View all
// beside the heading to see the whole group.
var libraryGroupView = null;
// v1.0.11 (Hanu): a Library group shows whole rows only - 9 on phones
// (3 rows of 3) and 10 on bigger screens (2 rows of 5).
const LIB_WIDE_MQ = window.matchMedia ? window.matchMedia("(min-width: 600px)") : null;
function libraryGroupLimit() { return LIB_WIDE_MQ && LIB_WIDE_MQ.matches ? 10 : 9; }
if (LIB_WIDE_MQ) {
    const onLibWidth = () => { try { if (document.getElementById("libraryPage") && document.getElementById("libraryPage").classList.contains("active")) renderLibrarySection(); } catch (e) {} };
    if (LIB_WIDE_MQ.addEventListener) LIB_WIDE_MQ.addEventListener("change", onLibWidth); else if (LIB_WIDE_MQ.addListener) LIB_WIDE_MQ.addListener(onLibWidth);
}
function renderCategoryBlock(title, items) {
    const open = libraryGroupView === title;
    const limit = libraryGroupLimit();
    const shown = open ? items : items.slice(0, limit);
    const more = !open && items.length > limit;
    return `
        <div class="category-block">
            <div class="category-title">
                <span>${escapeHTML(title)}</span>
                <span class="category-count">${items.length}</span>
                ${more ? `<button class="mq-all lib-view-all" type="button" data-group="${escapeHTML(title)}" onclick="openLibraryGroup(this.dataset.group)">View all</button>` : ""}
            </div>
            <div class="library-grid">
                ${shown.map(item => createCard(item)).join("")}
            </div>
        </div>
    `;
}
function openLibraryGroup(title) {
    libraryGroupView = title;
    renderLibrarySection();
    // v1.0.24: the whole list opens from the top of the page, so the
    // Library top and its search bar aren't cut off.
    window.scrollTo({ top: 0, behavior: "auto" });
}
function closeLibraryGroup() {
    libraryGroupView = null;
    renderLibrarySection();
}

// Only meaningful for a not-yet-released item - the earliest date
// something in this card could actually be watched. Movies have one
// releaseDate; a TV show's own "release" is really its earliest
// not-yet-aired episode (getTVProgress's `total` only counts released
// ones - see the "Coming Soon" bucket above - so a show with zero
// released episodes still has real future ones stored on it worth
// surfacing here).
function getCardReleaseDate(item) {
    if (item.type === 'movie') return item.releaseDate || null;
    if (!item.episodes || item.episodes.length === 0) return null;
    const futureDates = item.episodes.map(ep => ep.releaseDate).filter(Boolean).sort();
    return futureDates.length > 0 ? futureDates[0] : null;
}

/* =========================================================
   CARDS
========================================================= */
function createCard(item) {
    const hasPoster = item.poster && item.poster.trim() !== "";

    let progressBarHTML = '';
    if (item.type !== 'movie') {
        const prog = getTVProgress(item);
        if (prog.total > 0 && prog.watched > 0) {
            let barColor = 'var(--blue)';
            if (item.isStopped) {
                barColor = 'var(--text-muted)';
            } else if (isTVFinished(item)) {
                barColor = 'var(--danger)';
            } else if (isTVUpToDate(item)) {
                barColor = 'var(--success)';
            }
            progressBarHTML = `
                <div class="card-progress" style="position: absolute; bottom: 0; left: 0; right: 0; height: 4px; background: rgba(0,0,0,0.2); z-index: 2;">
                    <div class="card-progress-fill" style="width: ${prog.percentage}%; height: 100%; background: ${barColor};"></div>
                </div>
            `;
        }
    }

    const placeholderIcon = item.type === 'movie'
        ? `<svg class="icon" viewBox="0 0 24 24"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M2 7l4-4h3l-4 4H2z"/><path d="M11 7l4-4h3l-4 4h-3z"/><line x1="2" y1="12" x2="22" y2="12"/></svg>`
        : `<svg class="icon" viewBox="0 0 24 24"><rect x="2" y="7" width="20" height="13" rx="2"/><path d="M17 2l-5 5-5-5"/></svg>`;

    // A Coming Soon card (movie or TV) otherwise shows nothing about
    // when it's actually expected - no caption, not even on hover - so
    // someone browsing Library has to open it just to find out. A title
    // attribute is enough to surface that without adding a visible badge
    // over the poster (the Upcoming tab's cards already have room for a
    // real caption underneath; a Library grid card doesn't, and adding
    // one here would mean every card in the grid growing to fit it, not
    // just the handful of unreleased ones).
    const cardReleaseDate = getCardReleaseDate(item);
    const releaseTitleAttr = (cardReleaseDate && !isReleased(cardReleaseDate))
        ? ` title="${escapeHTML(formatReleaseDescription(cardReleaseDate))}"`
        : '';

    return `
        <div class="card" onclick="handleCardClick(event, '${item.id}')" data-id="${item.id}"${releaseTitleAttr}>
            <div class="poster"
                 oncontextmenu="return false;"
                 onmousedown="startPosterPress('${item.id}', '${item.type}', event)"
                 onmouseup="endPosterPress()"
                 onmouseleave="endPosterPress()"
                 ontouchstart="startPosterPress('${item.id}', '${item.type}', event)"
                 ontouchmove="movePosterPress(event)"
                 ontouchend="endPosterPress()"
                 ontouchcancel="endPosterPress()">
                ${hasPoster ? `
                    <img src="${tmdbThumb(item.poster, 'w342')}" alt="${escapeHTML(item.title)}" draggable="false" loading="lazy" decoding="async" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                    <div class="poster-placeholder" style="display: none;">${placeholderIcon}</div>
                ` : `
                    <div class="poster-placeholder">${placeholderIcon}</div>
                `}
                ${progressBarHTML}
            </div>
            <div class="card-cap">
                <span class="card-cap-title">${escapeHTML(item.title)}</span>
                <span class="card-cap-sub">${cardCaption(item)}</span>
            </div>
        </div>
    `;
}

// The small line under each library poster: how far along you are for a
// show, the year (and whether you've seen it) for a film, or when an
// unreleased title is due.
function cardCaption(item) {
    const rel = getCardReleaseDate(item);
    if (item.type === 'movie') {
        if (!item.watched && rel && !isReleased(rel)) return escapeHTML(getCountdown(rel));
        return `${escapeHTML(item.year || '')}${item.watched ? ' · Watched' : ''}`;
    }
    if (item.isStopped) return 'Stopped';
    const p = getTVProgress(item);
    if (p.total === 0) return rel ? escapeHTML(getCountdown(rel)) : 'Coming soon';
    if (p.watched >= p.total) return isTVFinished(item) ? 'Finished' : 'Up to date';
    return `${p.watched}/${p.total} eps`;
}

/* =========================================================
   CONTINUE WATCHING (HOME)
   The single next thing to watch for every show/movie in the
   library: the next released-but-unwatched episode for TV shows,
   or the movie itself if it hasn't been watched yet. Stopped
   shows are excluded, same as "in progress" everywhere else.
========================================================= */
function getContinueWatchingItems() {
    const tvShows = state.library.filter(item => {
        if (item.isStopped || item.type === 'movie') return false;
        return !!getNextUnwatchedEpisode(item);
    });

    const movies = state.library.filter(item => {
        return item.type === 'movie' && !item.watched && isReleased(item.releaseDate);
    });

    // v1.0.0 (Hanu, Dec 25): the show you watched most recently comes first,
    // like Library's Continue watching. Shows you haven't started yet follow,
    // newest next episode first, as before.
    const tvItems = sortTVShowsByLatestAired(tvShows)
        .map((show, i) => {
            const episode = getNextUnwatchedEpisode(show);
            return { show, episode, i, w: libItemLastWatched(show), t: libTimeOf(episode && episode.releaseDate) };
        })
        .sort((a, b) => (b.w - a.w) || (b.t - a.t) || (a.i - b.i))
        .map(({ show, episode }) => ({ show, episode }));

    // Newest to oldest by when the movie was most recently watched/updated
    // in your library (falls back to release date for older library items
    // saved before this was tracked).
    const movieItems = [...movies].sort((a, b) => {
        const dateA = a.lastWatchedAt ? new Date(a.lastWatchedAt).getTime() : (a.addedAt ? new Date(a.addedAt).getTime() : (a.releaseDate ? new Date(a.releaseDate).getTime() : 0));
        const dateB = b.lastWatchedAt ? new Date(b.lastWatchedAt).getTime() : (b.addedAt ? new Date(b.addedAt).getTime() : (b.releaseDate ? new Date(b.releaseDate).getTime() : 0));
        return dateB - dateA;
    });

    return { tvItems: tvItems, movieItems: movieItems };
}

function continuePlaceholderIcon(type) {
    return type === 'movie'
        ? `<svg class="icon" viewBox="0 0 24 24"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M2 7l4-4h3l-4 4H2z"/><path d="M11 7l4-4h3l-4 4h-3z"/><line x1="2" y1="12" x2="22" y2="12"/></svg>`
        : `<svg class="icon" viewBox="0 0 24 24"><rect x="2" y="7" width="20" height="13" rx="2"/><path d="M17 2l-5 5-5-5"/></svg>`;
}

// Builds one swipeable "up next" card. TV cards use the episode's own still
// Uses the show/movie POSTER as the card's thumbnail. An episode-still
// banner treatment was tried here and reverted - this comment used to
// describe that version and no longer matched the code below it.
function createContinueCard(type, item, episode) {
    const hasPoster = item.poster && item.poster.trim() !== "";
    const posterHTML = hasPoster
        ? `<img src="${tmdbThumb(item.poster, 'w342')}" class="continue-poster" alt="${escapeHTML(item.title)}" draggable="false" loading="lazy" decoding="async" onerror="this.style.display='none'">`
        : `<div class="continue-poster" style="display:flex; align-items:center; justify-content:center; text-align:center; font-size:10px; color:var(--text-muted); padding:5px;">${continuePlaceholderIcon(type)}</div>`;

    // The meta line and description surface the *episode's* own info for TV
    // (season/episode + its synopsis) rather than the show's general blurb,
    // so this row tells you exactly what you're about to watch next.
    // How far into the show you actually are. Library poster tiles already
    // carry a progress bar, but this list - the one screen whose entire
    // purpose is "carry on from where you left off" - showed only which
    // episode was next, with no sense of whether that was episode 2 of 8
    // or 7 of 8. Released episodes only (getTVProgress excludes unaired),
    // so the denominator is what you could actually watch today.
    const prog = type === 'tv' ? getTVProgress(item) : null;
    const progressHTML = (prog && prog.total > 0)
        ? `<span>•</span><span>${prog.watched}/${prog.total}</span>`
        : '';

    const metaHTML = type === 'tv'
        ? `<span>S${episode.season}</span><span>•</span><span>E${episode.number}</span>${progressHTML}`
        : `${(item.year && item.year !== 'N/A') ? `<span>${escapeHTML(item.year)}</span><span>•</span>` : ''}<span>Movie</span>`;

    const episodeNameHTML = type === 'tv'
        ? `<div class="continue-episode-name">${escapeHTML(episode.title)}</div>`
        : '';

    const overviewText = type === 'tv'
        ? (episode.overview || item.description || 'No description available.')
        : (item.description || 'No description available.');

    const epId = type === 'tv' ? episode.id : '';

    // Left-swipe action: TV shows with no watched episodes yet get removed
    // outright, shows with any watched episodes get marked Stopped Watching
    // instead of losing that watch history. Movies in this list are always
    // unwatched by definition (Continue Watching only shows unwatched
    // movies), so there's no watch history to protect - left-swipe always
    // removes the movie outright, same as an untouched TV show.
    const hasWatchedEpisode = type === 'tv' && item.episodes && item.episodes.some(ep => ep.watched);
    const leftAction = type === 'tv' ? (hasWatchedEpisode ? 'stop' : 'remove') : 'remove';

    return `
        <div class="continue-card-wrap">
            <div class="continue-card-bg">
                <span>Mark watched</span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
            </div>
            <div class="continue-card" data-type="${type}" data-item-id="${item.id}" data-ep-id="${epId}" data-left-action="${leftAction}">
                ${posterHTML}
                <div class="continue-body">
                    <div class="continue-title">${escapeHTML(item.title)}</div>
                    <div class="continue-meta-line">${metaHTML}</div>
                    ${episodeNameHTML}
                    <div class="continue-overview">${escapeHTML(overviewText)}</div>
                    ${(prog && prog.total > 0) ? `<div class="continue-progress"><div class="continue-progress-fill" style="width: ${prog.percentage}%"></div></div>` : ''}
                </div>
                <button class="continue-check-btn" onclick="event.stopPropagation(); markContinueItemWatched('${type}', '${item.id}', '${epId}')" aria-label="Mark watched" title="Mark watched">
                    <svg class="icon icon-small" viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>
                </button>
            </div>
        </div>
    `;
}

// Big "Up next" card at the top of Home - poster, what's
// next and how far along you are, with mark-watched one tap away. Tapping
// anywhere else opens the details page.
function createSpotlightCard(type, item, episode) {
    // v1.12.5: no backdrop picture behind it any more, just the poster
    // beside the details.
    const poster = item.poster ? tmdbThumb(item.poster, 'w342') : '';
    const prog = type === 'tv' ? getTVProgress(item) : null;
    const epId = type === 'tv' ? episode.id : '';
    const kicker = type === 'tv' ? 'Up next' : 'On your list';
    const meta = type === 'tv'
        ? `S${episode.season} · E${episode.number}${episode.title ? ` · ${escapeHTML(episode.title)}` : ''}`
        : `${escapeHTML(item.year || '')}${item.runtime ? ` · ${escapeHTML(item.runtime)}` : ''} · Movie`;
    const progressHTML = (prog && prog.total > 0) ? `
        <div class="spotlight-progress">
            <div class="spotlight-track"><div style="width:${prog.percentage}%"></div></div>
            <span>${prog.watched} of ${prog.total} watched</span>
        </div>` : '';
    return `
        <div class="spotlight" onclick="openDetails('${item.id}')" role="button" tabindex="0" aria-label="Open ${escapeHTML(item.title)}">
            <div class="spotlight-shade"></div>
            ${poster ? `<img class="spotlight-poster" src="${escapeHTML(poster)}" alt="" loading="lazy" decoding="async" onerror="this.style.display='none'">` : ''}
            <div class="spotlight-body">
                <div class="spotlight-kicker">${kicker}</div>
                <div class="spotlight-title">${escapeHTML(item.title)}</div>
                <div class="spotlight-meta">${meta}</div>
                ${progressHTML}
                <div class="spotlight-actions">
                    <button class="spotlight-btn primary" onclick="event.stopPropagation(); markContinueItemWatched('${type}', '${item.id}', '${epId}')">
                        <svg class="icon icon-small" viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>
                        Mark watched
                    </button>
                    <button class="spotlight-btn" onclick="event.stopPropagation(); openDetails('${item.id}')">Details</button>
                </div>
            </div>
        </div>
    `;
}

// v1.13.0 Marquee: a poster tile for the Continue watching row.
function createMarqueeTile(type, item, episode) {
    const poster = item.poster ? tmdbThumb(item.poster, 'w342') : '';
    const prog = getTVProgress(item);
    const pct = type === 'tv' ? prog.percentage : 0;
    const epId = type === 'tv' && episode ? episode.id : '';
    const meta = type === 'tv' && episode
        ? `S${episode.season} · E${episode.number}${episode.title ? ` · ${escapeHTML(episode.title)}` : ''}`
        : `${escapeHTML(item.year || '')}${item.runtime ? ` · ${escapeHTML(item.runtime)}` : ''}`;
    return `
        <div class="mq-tile" role="listitem" onclick="openDetails('${item.id}')" tabindex="0" aria-label="Open ${escapeHTML(item.title)}">
            <div class="mq-pw">
                ${poster ? `<img class="mq-poster" src="${escapeHTML(poster)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'">` : `<div class="mq-poster mq-noposter">${escapeHTML(item.title)}</div>`}
                <button class="mq-tick" onclick="event.stopPropagation(); markContinueItemWatched('${type}', '${item.id}', '${epId}')" aria-label="Mark ${type === 'tv' ? 'episode' : 'movie'} watched">
                    <svg class="icon" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
                </button>
            </div>
            <div class="mq-line"><i style="width:${pct}%"></i></div>
            <b class="mq-title">${escapeHTML(item.title)}</b>
            <span class="mq-meta">${meta}</span>
        </div>`;
}

// v1.13.1 Marquee: the next releases from the library as a sliding
// timeline of posters. A line with a dot runs under the posters like a
// schedule, and each one carries the "date | how soon" line.
// v1.0.26 (Hanu): like Upcoming, what came out in the last week sits to
// the left of what's next. The row opens on what's next; scroll back to the
// left to see last week's releases.
function renderAiringSoon() {
    let entries = [], past = [];
    try { entries = getUpcomingItems().slice(0, 10); } catch (e) { entries = []; }
    try { past = getRecentReleases(7); } catch (e) { past = []; }
    if (!entries.length && !past.length) return "";
    const tile = (e, isPast, isNext) => {
        const date = e.type === 'tv' ? e.episode.releaseDate : e.item.releaseDate;
        const n = daysUntil(date);
        const poster = e.item.poster ? tmdbThumb(e.item.poster, 'w342') : '';
        const sub = e.type === 'tv' ? `S${e.episode.season} · E${e.episode.number}${e.episode.title ? ` · ${escapeHTML(e.episode.title)}` : ''}` : 'Movie';
        let line = formatReleaseDayLine(date, { weekday: false, shortMonth: true });
        if (isPast && !isNaN(new Date(date))) {
            const ago = -n;
            line = `${new Date(date).toLocaleDateString(undefined, { day: "numeric", month: "short" })} | ${ago <= 0 ? "Out today" : ago === 1 ? "Out yesterday" : `Out ${ago} days ago`}`;
        }
        return `<button class="mq-air${isPast ? ' is-past' : (n <= 1 ? ' is-soon' : '')}${isNext ? ' is-next' : ''}" type="button" role="listitem" onclick="openUpcomingEntry(event, '${e.item.id}', '${e.type === 'tv' ? e.episode.id : ''}')" aria-label="${escapeHTML(e.item.title)}, ${escapeHTML(line)}">
            <span class="mq-pw">
                ${poster ? `<img class="mq-poster" src="${escapeHTML(poster)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'">` : `<span class="mq-poster mq-noposter">${escapeHTML(e.item.title)}</span>`}
            </span>
            <span class="mq-tl" aria-hidden="true"><i></i></span>
            <span class="mq-date">${escapeHTML(line)}</span>
            <b class="mq-title">${escapeHTML(e.item.title)}</b>
            <span class="mq-meta">${sub}</span>
        </button>`;
    };
    const tiles = past.map(e => tile(e, true, false)).join("") + entries.map((e, i) => tile(e, false, i === 0)).join("");
    return `<div class="mq-head mq-sec"><div class="up-label home-label">Airing soon</div><button class="mq-all" type="button" onclick="showPage('upcoming')">View all</button></div><div class="mq-rail mq-rail-air${past.length ? ' has-past' : ''}" role="list">${tiles}</div>`;
}
// Slides the Airing soon row so it starts on what's next, with last week's
// releases off to the left. Done once per drawn row, while Home is showing.
function scrollAiringToNext() {
    const rail = document.querySelector("#homePage .mq-rail-air.has-past");
    if (!rail || rail.dataset.placed) return;
    const next = rail.querySelector(".mq-air.is-next");
    if (!next || !rail.clientWidth) return;
    const pad = parseFloat(getComputedStyle(rail).paddingLeft) || 0;
    const x = next.getBoundingClientRect().left - rail.getBoundingClientRect().left + rail.scrollLeft - pad;
    const prev = rail.style.scrollBehavior;
    rail.style.scrollBehavior = "auto";
    rail.scrollLeft = Math.max(0, x);
    rail.style.scrollBehavior = prev;
    rail.dataset.placed = "1";
}

function renderContinueWatching(containerId = "continueWatchingList") {
    const container = document.getElementById(containerId);
    if (!container) return;

    // The cloud library hasn't finished its first fetch yet this session -
    // show a skeleton rather than "You're all caught up", which would
    // otherwise look identical to a genuinely empty library and read as
    // the app being done loading when it's actually still in flight.
    if (!libraryLoaded) {
        // Wrapped in the same .continue-group the real content below uses -
        // without it, the loading skeleton stays single-column on wide
        // screens while the real content "pops" into 2-3 columns the
        // moment it arrives, since the grid CSS is scoped to .continue-
        // group specifically, not this container itself.
        setInnerHTMLIfChanged(container, `<div class="mq-rail mq-rail-big" aria-busy="true">${Array.from({ length: 6 }, () => skPosterTile(true)).join("")}</div>`);
        return;
    }

    const data = getContinueWatchingItems();
    const tvItems = data.tvItems;
    const movieItems = data.movieItems;

    if (tvItems.length === 0 && movieItems.length === 0) {
        updateSidebarExtras();
        const tryPick = getDiscoverPick();
        setInnerHTMLIfChanged(container, tryPick
            ? `<div class="try-new">${createFeaturedBanner(tryPick, "", "Try something new")}<p class="try-new-note">You're all caught up - here's something trending to start next.</p></div>`
            : emptyState(
                "You're all caught up",
                "New episodes and unwatched movies from your library will show up here.",
                { label: "Browse Explore", onclick: "showPage('discover', null, true)" }
            ));
        return;
    }

    // v1.13.0 Marquee: one sliding row of posters, each with a thin
    // progress line, the next episode under it and a quick tick to mark
    // it watched. Shows first, then films.
    const tiles = [
        ...tvItems.map(e => createMarqueeTile('tv', e.show, e.episode)),
        ...movieItems.map(m => createMarqueeTile('movie', m, null))
    ];
    // v1.0.4 (Hanu): the show at the top of Home is in this row too.
    const rest = tiles;
    let html = rest.length
        ? `<div class="mq-rail mq-rail-big" role="list">${rest.join("")}</div>`
        : `<p class="home-cw-none">Nothing else is waiting right now.</p>`;

    const dormantShow = getDormantShowToNudge();
    if (dormantShow) {
        const daysDormant = Math.floor((Date.now() - getLastShowActivity(dormantShow).getTime()) / (24 * 60 * 60 * 1000));
        const monthsDormant = Math.max(1, Math.round(daysDormant / 30));
        html += `
            <div class="dormant-nudge-card">
                <div class="dormant-nudge-icon">
                    <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                </div>
                <div class="dormant-nudge-text">
                    <div class="dormant-nudge-title">Still watching ${escapeHTML(dormantShow.title)}?</div>
                    <div class="dormant-nudge-sub">No activity in about ${monthsDormant} month${monthsDormant === 1 ? '' : 's'}</div>
                </div>
                <div class="dormant-nudge-actions">
                    <button class="confirm-btn cancel" onclick="dismissDormantNudge('${dormantShow.id}')">Still watching</button>
                    <button class="confirm-btn danger" onclick="stopFromDormantNudge('${dormantShow.id}')">Stop watching</button>
                </div>
            </div>
        `;
    }

    html += renderAiringSoon();

    // Swipe handlers stay attached to unchanged DOM elements, so only
    // re-run initContinueCardSwipe when the content genuinely changed -
    // re-initializing on the SAME elements every periodic sync (see
    // setInnerHTMLIfChanged above) risked attaching duplicate listeners.
    if (setInnerHTMLIfChanged(container, html)) {
        initContinueCardSwipe(container);
    }
    try { scrollAiringToNext(); } catch (e) {}
    updateSidebarExtras();
}

/* =========================================================
   UPCOMING TAB
   Not-yet-released movies and TV episodes from the library, in ONE
   combined chronological list - no TV/Movies split, because what
   matters here is what lands next, not what kind of thing it is.
   Rendered as rows using Explore's .search-card shape (an upcoming
   entry has to carry a date and an episode number, which a caption
   under a poster tile can't hold legibly), bucketed into
   Today/Tomorrow/This Week/Later.
========================================================= */
// Every not-yet-released TV episode across the whole library, one entry
// per episode - not just the next one per show, so a show with several
// unreleased episodes queued up (a season mid-air) shows all of them,
// not just the soonest.
function getUpcomingTVEpisodes(show) {
    if (!show.episodes || show.episodes.length === 0) return [];
    return show.episodes
        .filter(ep => ep.releaseDate && !isReleased(ep.releaseDate))
        .sort((a, b) => new Date(a.releaseDate).getTime() - new Date(b.releaseDate).getTime());
}

function getUpcomingItems() {
    const tvShows = state.library.filter(item => item.type !== 'movie' && !item.isStopped);
    const tvEntries = tvShows.flatMap(show =>
        getUpcomingTVEpisodes(show).map(episode => ({ type: 'tv', item: show, episode }))
    );

    const movieEntries = state.library
        .filter(item => item.type === 'movie' && !item.watched && item.releaseDate && !isReleased(item.releaseDate))
        .map(item => ({ type: 'movie', item, episode: null }));

    const combined = [...tvEntries, ...movieEntries];
    combined.sort((a, b) => {
        const dateA = new Date(a.type === 'tv' ? a.episode.releaseDate : a.item.releaseDate).getTime();
        const dateB = new Date(b.type === 'tv' ? b.episode.releaseDate : b.item.releaseDate).getTime();
        return dateA - dateB;
    });
    return combined;
}

// v1.0.24 (Hanu): what came out in the last 7 days, oldest first, shown
// above the top of Upcoming - scroll up for what's out, down for what's next.
function getRecentReleases(days = 7) {
    const now = Date.now(), from = now - days * 24 * 60 * 60 * 1000;
    const inWindow = (d) => { const t = new Date(d).getTime(); return !isNaN(t) && t >= from && isReleased(d); };
    const tv = state.library.filter(i => i.type !== 'movie' && !i.isStopped).flatMap(show =>
        (show.episodes || []).filter(ep => ep.releaseDate && inWindow(ep.releaseDate)).map(episode => ({ type: 'tv', item: show, episode })));
    const mv = state.library.filter(i => i.type === 'movie' && i.releaseDate && inWindow(i.releaseDate)).map(item => ({ type: 'movie', item, episode: null }));
    const dateOf = (e) => new Date(e.type === 'tv' ? e.episode.releaseDate : e.item.releaseDate).getTime();
    return [...tv, ...mv].sort((a, b) => dateOf(a) - dateOf(b));
}
// v1.0.25: opens Upcoming on what's coming. When something came out in the
// last week, the list starts there instead, so scroll up to see it (and the
// page top above it). With nothing from last week it opens at the top.
function scrollUpcomingToNow(smooth) {
    const page = document.getElementById("upcomingPage");
    const v2 = page && page.querySelector(".up-v2");
    if (!v2) return;
    const now = v2.querySelector(".up-now-label:not([hidden])");
    let y = 0;
    if (now) {
        const probe = document.createElement("div");
        probe.style.cssText = "position:fixed;top:0;height:0;visibility:hidden;padding-top:env(safe-area-inset-top,0px)";
        document.body.appendChild(probe);
        const safe = parseFloat(getComputedStyle(probe).paddingTop) || 0;
        probe.remove();
        y = Math.max(0, Math.round(now.getBoundingClientRect().top + window.scrollY - safe - 24));
    }
    window.scrollTo({ top: y, behavior: smooth ? "smooth" : "auto" });
}

// Buckets already-sorted upcoming entries into Today / Tomorrow / This
// Week / Later, using the same daysUntil() calendar-day math the
// countdown captions themselves use, so the bucket a card lands in
// always agrees with the countdown printed on it.
function bucketUpcomingItems(entries) {
    const buckets = { today: [], tomorrow: [], thisWeek: [], later: [] };
    entries.forEach(entry => {
        const date = entry.type === 'tv' ? entry.episode.releaseDate : entry.item.releaseDate;
        const days = daysUntil(date);
        if (days <= 0) buckets.today.push(entry);
        else if (days === 1) buckets.tomorrow.push(entry);
        else if (days <= 7) buckets.thisWeek.push(entry);
        else buckets.later.push(entry);
    });
    return buckets;
}

// "In 3 days | 14 Sep 2026" - the countdown first, because on a list whose
// whole job is "what's next" the relative distance is what you scan for,
// with the actual date behind it so you can place it on a calendar without
// doing the arithmetic yourself.
//
// Deliberately NOT formatReleaseDescription(), which exists for the detail
// modals and puts the date first with a middot separator. Same two pieces
// of information, different priority: in a modal you're looking at one
// specific thing and the date leads; in this list you're scanning many and
// the countdown leads.
function formatUpcomingCaption(date) {
    if (!date) return "TBA";
    const countdown = getCountdown(date);
    const exact = formatDateWithReleaseTime(date);
    // Guard against "TBA | TBA" if the date fails to parse, and against
    // repeating the same string twice.
    if (exact === "TBA" || countdown === exact) return countdown;
    return `${countdown}<span class="caption-sep">|</span>${exact}`;
}

// Row card, matching Explore's .search-card shape rather than the Library
// grid's poster tile. An upcoming entry has to carry a date and (for TV) a
// season/episode number, which a caption under a poster can't hold
// legibly - a row gives that information somewhere to live.
function createUpcomingRowCard(entry) {
    const item = entry.item;
    const episode = entry.episode;
    const date = entry.type === 'tv' ? episode.releaseDate : item.releaseDate;
    const hasPoster = item.poster && item.poster.trim() !== "";

    const posterHTML = hasPoster
        ? `<img src="${tmdbThumb(item.poster, 'w200')}" class="search-card-poster" alt="${escapeHTML(item.title)}" draggable="false" loading="lazy" decoding="async" onerror="this.style.display='none'">`
        : `<div class="search-card-poster" style="display:flex; align-items:center; justify-content:center; text-align:center; font-size:10px; color:var(--text-muted); padding:5px;">${escapeHTML(item.title)}</div>`;

    // TV rows lead with the episode number, movies with the year - the
    // same shape Explore's own meta line uses.
    const metaHTML = entry.type === 'tv'
        ? `<span>S${episode.season}</span><span>&bull;</span><span>E${episode.number}</span>`
        : `${(item.year && item.year !== 'N/A') ? `<span>${escapeHTML(item.year)}</span><span>&bull;</span>` : ''}<span>Movie</span>`;

    // The episode's own title for TV; for a movie there's nothing more
    // specific than the film itself, so the description carries the row.
    const subtitle = entry.type === 'tv' && episode.title
        ? `<div class="upcoming-row-episode">${escapeHTML(episode.title)}</div>`
        : '';

    return `
        <div class="search-card" onclick="handleCardClick(event, '${item.id}')" data-id="${item.id}" title="${escapeHTML(formatDateWithReleaseTime(date))}">
            ${posterHTML}
            <div class="search-card-info">
                <div class="search-card-title">${escapeHTML(item.title)}</div>
                <div class="search-card-meta">${metaHTML}</div>
                ${subtitle}
                <div class="upcoming-card-caption">${formatUpcomingCaption(date)}</div>
            </div>
        </div>
    `;
}

function renderUpcomingCategoryBlock(title, entries) {
    return `
        <div class="category-block">
            <div class="category-title">
                <span>${escapeHTML(title)}</span>
                <span class="category-count">${entries.length}</span>
            </div>
            <div class="search-results-grid">
                ${entries.map(entry => createUpcomingRowCard(entry)).join("")}
            </div>
        </div>
    `;
}


function renderCinemaSection() {
    const list = getCinemaReleases();
    if (!list || !list.length) return "";
    const rows = list.map(m => {
        const d = new Date(m.release_date + "T12:00:00");
        const n = daysUntil(d.toISOString());
        const when = formatReleaseDayLine(d.toISOString(), { weekday: false, shortMonth: true });
        const inLib = (state.library || []).some(s => s.tmdbId === m.id && s.type === 'movie');
        return `
            <button class="up-row" onclick="openSearchResultDetails(${m.id}, 'movie')">
                ${m.poster_path ? `<img class="up-row-poster" src="https://image.tmdb.org/t/p/w185${m.poster_path}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'">` : `<span class="up-row-poster"></span>`}
                <span class="up-row-text">
                    <span class="up-row-title">${escapeHTML(m.title || '')}</span>
                    <span class="up-row-sub">${when}${inLib ? ' · In your library' : ''}</span>
                </span>
                <span class="up-row-tag movie">Cinema</span>
            </button>`;
    }).join("");
    return `<div class="up-label up-cinema-label">coming to cinemas</div><div class="up-cinema">${rows}</div>`;
}

let upcomingHeroKey = null;
// An Upcoming row opens straight to what's releasing: the episode itself
// for TV (over its show page, so closing it lands on the show), the film's
// page for a movie.
function openUpcomingEntry(event, itemId, epId) {
    if (isPosterLongPress) { event.preventDefault(); event.stopPropagation(); isPosterLongPress = false; return; }
    openDetails(itemId);
    if (epId && currentItem && Array.isArray(currentItem.episodes) && currentItem.episodes.some(ep => ep.id === epId)) {
        openEpisodeDetails(epId);
    }
}

function upcomingCardHTML(e, past = false) {
    const dateOf = (x) => x.type === 'tv' ? x.episode.releaseDate : x.item.releaseDate;
        const it = e.item;
        const dt = dateOf(e);
        const isToday = !past && daysUntil(dt) <= 0;
        let when = isNaN(new Date(dt)) ? "Date to be announced" : formatReleaseDayLine(dt, { weekday: false, shortMonth: true });
        if (past && !isNaN(new Date(dt))) {
            const ago = -daysUntil(dt);
            when = `${new Date(dt).toLocaleDateString(undefined, { day: "numeric", month: "short" })} | ${ago <= 0 ? "Out today" : ago === 1 ? "Out yesterday" : `Out ${ago} days ago`}`;
        }
        const pic = (e.type === 'tv' && e.episode.still) || it.backdrop || it.poster || '';
        const img = pic ? tmdbThumb(pic, 'w780') : '';
        const sub = e.type === 'tv'
            ? `S${e.episode.season} · E${e.episode.number}${e.episode.title ? ` · ${escapeHTML(e.episode.title)}` : ''}`
            : `Movie${it.year ? ` · ${escapeHTML(it.year)}` : ''}`;
        return `
            <div class="up-card${past ? ' is-past' : ''}" role="listitem" tabindex="0" data-id="${it.id}" data-type="${e.type === 'movie' ? 'movie' : 'tv'}" data-title="${escapeHTML(String(it.title || '').toLowerCase())}" data-find="${escapeHTML(upcomingFindText(e))}" onclick="openUpcomingEntry(event, '${it.id}', '${e.type === 'tv' ? e.episode.id : ''}')" aria-label="${escapeHTML(it.title)}, ${escapeHTML(when)}">
                <div class="up-card-pic">
                    ${img ? `<img src="${escapeHTML(img)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'">` : ''}
                    ${e.type === 'movie' ? `<span class="up-tile-tag">Movie</span>` : ''}
                </div>
                <span class="up-card-when${isToday ? ' is-today' : ''}">${escapeHTML(when)}</span>
                <b class="up-card-title">${escapeHTML(it.title)}</b>
                <span class="up-card-sub">${sub}</span>
            </div>`;
    }

// v1.0.27 (Hanu): Upcoming's search finds episodes and seasons too - by the
// episode's title, or as S2, S2E5, S02E05, 2x05, "season 2" or "episode 5".
function upcomingFindText(e) {
    const it = e.item || {};
    const parts = [it.title || ""];
    if (e.type === 'tv' && e.episode) {
        const S = Number(e.episode.season) || 0, E = Number(e.episode.number) || 0;
        const p2 = n => String(n).padStart(2, "0");
        parts.push(e.episode.title || "", `s${S}e${E}`, `${S}x${p2(E)}`, `season_${S}`, `episode_${E}`);
    } else {
        parts.push("film", "movie");
    }
    return parts.join(" | ").toLowerCase();
}
function upcomingMatches(card, q) {
    if (!q) return true;
    const hay = card.dataset.find || card.dataset.title || "";
    const plain = hay.replace(/_/g, " ");
    if (plain.includes(q)) return true;
    // Every word you typed has to be there, in any order ("harbor s2").
    const words = q.replace(/\b(season|episode)\s+(\d+)/g, "$1_$2").split(/\s+/).filter(Boolean);
    const se = /(?:^|[ |])s(\d+)e(\d+)(?=$|[ |])/.exec(hay);
    return words.every(w => {
        const m = /^(?:s(\d+))?(?:e(\d+))?$/.exec(w) || (/^(\d+)x(\d+)$/.exec(w));
        if (m && (m[1] || m[2])) {
            if (!se) return false;
            return (!m[1] || Number(m[1]) === Number(se[1])) && (!m[2] || Number(m[2]) === Number(se[2]));
        }
        const sm = /^(season|episode)_(\d+)$/.exec(w);
        if (sm) {
            if (!se) return false;
            return Number(sm[2]) === Number(sm[1] === "season" ? se[1] : se[2]);
        }
        return hay.includes(w);
    });
}

// v1.0.25 (Hanu): last week's releases sit inside the Upcoming list, under
// the page top, just above what's coming. The page opens on what's coming;
// scroll up to see them. withNow adds the "coming up" label after them.
// v1.0.30 (Hanu): Upcoming shows only what's coming. Last week's releases
// are only in Home's Airing soon now, so this adds nothing to Upcoming.
function upcomingPastHTML(withNow) {
    return "";
    // eslint-disable-next-line no-unreachable
    const past = getRecentReleases(7);
    if (!past.length) return "";
    return `<div class="up-label up-past-label">out this week</div><div class="up-cards up-past-cards" role="list" aria-label="Out in the last week">${past.map(e => upcomingCardHTML(e, true)).join("")}</div>${withNow ? `<div class="up-label up-now-label">coming up</div>` : ""}`;
}

function renderUpcomingBuckets(container, entries) {
    if (!container) return;
    // v1.0.24: when last week's releases appear or change above what's
    // coming, what you're looking at stays where it is instead of jumping.
    const onPage = () => { const pg = document.getElementById("upcomingPage"); return pg && pg.classList.contains("active"); };
    const markSel = container.querySelector(".up-now-label") ? ".up-now-label" : ".up-top";
    const heroWas = container.querySelector(markSel);
    const heroY = heroWas && onPage() ? heroWas.getBoundingClientRect().top : null;
    const keepTop = () => {
        if (heroY === null) return;
        const h = container.querySelector(markSel);
        if (!h) return;
        const d = h.getBoundingClientRect().top - heroY;
        if (Math.abs(d) > 1) window.scrollBy(0, d);
    };

    if (!libraryLoaded) {
        setInnerHTMLIfChanged(container, skeletonUpcoming());
        return;
    }

    // v1.0.2: Upcoming lists only dated releases from your library; the
    // No date yet and Coming to cinemas lists were removed (Hanu).
    const cinemaHTML = "";
    if (entries.length === 0) {
        setInnerHTMLIfChanged(container, `
            <div class="up-v2${cinemaHTML ? ' has-cinema' : ''}">
                <header class="home-hero up-top">
                    <div class="lib-hero-shade"></div>
                    <div class="home-hero-inner">
                        <div class="home-upnext">
                            <div class="up-kicker">next release</div>
                            <h2 class="home-un-title">Nothing yet<span class="nv-accent">More is on the way.</span></h2>
                            <div class="home-un-sub">New episodes and movies from your library will line up here.</div>
                            <div class="home-un-actions"><button class="home-un-btn primary" type="button" onclick="showPage('discover', null, true)">Find something new</button></div>
                        </div>
                    </div>
                </header>
            </div>`);
        keepTop();
        return;
    }

    const dateOf = (e) => e.type === 'tv' ? e.episode.releaseDate : e.item.releaseDate;
    // The hero shows one title from the soonest release day - a random one
    // when several land that day, kept the same while you stay on the page.
    const dayKey = (e) => { const d = new Date(dateOf(e)); return isNaN(d) ? "tba" : d.toDateString(); };
    const firstDay = dayKey(entries[0]);
    const sameDay = entries.filter(e => dayKey(e) === firstDay);
    let next = sameDay.find(e => `${e.item.id}:${e.type === 'tv' ? e.episode.id : ''}` === upcomingHeroKey);
    if (!next) {
        next = sameDay[Math.floor(Math.random() * sameDay.length)];
        upcomingHeroKey = `${next.item.id}:${next.type === 'tv' ? next.episode.id : ''}`;
    }
    const nextDate = dateOf(next);
    const nd = new Date(nextDate);
    const days = daysUntil(nextDate);
    const nextMeta = next.type === 'tv'
        ? `S${next.episode.season} · E${next.episode.number}${next.episode.title ? ` · ${escapeHTML(next.episode.title)}` : ''}`
        : `${escapeHTML(next.item.year || '')} · Movie`;
    // v1.0.1: the same top as Home - the next release, its picture glowing
    // softly behind, and counts that help you plan.
    const weekCount = entries.filter(e => { const n = daysUntil(dateOf(e)); return n >= 0 && n < 7; }).length;
    // Same count as the Upcoming number in the menu (v1.0.3).
    let todayCount = 0;
    try { todayCount = countReleasingToday(); } catch (e) { todayCount = entries.filter(e => daysUntil(dateOf(e)) === 0).length; }
    const whenWord = isNaN(nd) ? "date to be announced" : (days <= 0 ? "out today" : days === 1 ? "tomorrow" : `in ${days} days`);
    const glowSrc = (next.type === 'tv' && next.episode.still) || next.item.backdrop || next.item.poster || "";
    const glowUrl = glowSrc ? tmdbThumb(glowSrc, 'w780') : "";

    // Group by the viewer's local calendar day.
    const groups = [];
    const byKey = {};
    entries.forEach(e => {
        const d = new Date(dateOf(e));
        const key = isNaN(d) ? "tba" : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
        if (!byKey[key]) { byKey[key] = { d, items: [] }; groups.push(byKey[key]); }
        byKey[key].items.push(e);
    });

    // v1.0.3: wide episode cards, three to a row on computers - the
    // episode's own still (or the show's backdrop) with the date, title
    // and episode under it, so one show doesn't repeat the same poster.
    const tile = (e) => upcomingCardHTML(e);

    const dayHTML = `<div class="up-cards" role="list">${entries.map(tile).join("")}</div><div id="upcomingNoMatch" hidden></div>`;

    setInnerHTMLIfChanged(container, `
        <div class="up-v2">
            <header class="home-hero up-top has-art">
                ${glowUrl ? `<div class="home-backdrop" aria-hidden="true" style="background-image:url('${escapeHTML(glowUrl)}')"></div>` : ""}
                <div class="lib-hero-shade"></div>
                <div class="home-hero-inner">
                    <div class="home-upnext">
                        <div class="up-kicker">next release</div>
                        <h2 class="home-un-title" role="button" tabindex="0" onclick="openDetails('${next.item.id}')">${escapeHTML(next.item.title)}<span class="nv-accent">${whenWord === "out today" ? "Out today." : whenWord === "tomorrow" ? "Out tomorrow." : whenWord.startsWith("in ") ? `Out ${whenWord}.` : "Date to come."}</span></h2>
                        <div class="home-un-sub">${nextMeta}${isNaN(nd) ? "" : ` · ${escapeHTML(nd.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }))}`}</div>
                        <div class="up-top-search">
                            <div class="search-box">
                                <svg class="icon search-icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>
                                <input id="upcomingSearchInput" type="text" inputmode="search" placeholder="Search shows, movies or episodes" autocomplete="off" enterkeyhint="search" aria-label="Search upcoming" oninput="onUpcomingSearchInput(this.value)">
                                <button class="search-clear-btn" type="button" onclick="clearSearch('upcomingSearchInput')" aria-label="Clear search">
                                    <svg class="icon icon-small" viewBox="0 0 24 24"><path d="M18 6L6 18"/><path d="M6 6l12 12"/></svg>
                                </button>
                            </div>
                            <div class="lib-type-btns">
                                <button class="home-un-btn" id="upBtnTv" type="button" aria-pressed="false" onclick="toggleUpcomingType('tv')">Shows</button>
                                <button class="home-un-btn" id="upBtnMovie" type="button" aria-pressed="false" onclick="toggleUpcomingType('movie')">Movies</button>
                            </div>
                        </div>
                    </div>
                    <div class="up-stats home-stats up-stats-3">
                        <div class="sv-stat"><span class="sv-stat-v">${todayCount}</span><span class="sv-stat-k">out today</span></div>
                        <div class="sv-stat"><span class="sv-stat-v">${weekCount}</span><span class="sv-stat-k">out in 7 days</span></div>
                        <div class="sv-stat"><span class="sv-stat-v">${entries.length}</span><span class="sv-stat-k">on the way</span></div>
                    </div>
                </div>
            </header>
            <div class="up-body">
                ${upcomingPastHTML(true)}
                ${dayHTML}
                ${cinemaHTML}
            </div>
        </div>`);
    applyUpcomingFilters();
    keepTop();
}

// v1.0.21 (Hanu): Upcoming has a search bar like Library and Explore, and on
// computers Shows and Movies buttons at its right (tap the lit one to see
// both again). The list is filtered in place, so typing never redraws it.
let upcomingQuery = "";
let upcomingTypeFilterValue = 'all';
function upcomingTypeFilter() { return libSplitAllowed() ? upcomingTypeFilterValue : 'all'; }
function onUpcomingSearchInput(value) {
    upcomingQuery = String(value || "");
    const input = document.getElementById("upcomingSearchInput");
    if (input && input.parentElement) input.parentElement.classList.toggle("has-text", !!upcomingQuery.length);
    nvSearchTypedAt = performance.now();
    nvFlipSwap(document.getElementById("upcomingCategories"), ".up-card, #upcomingNoMatch .empty-state", applyUpcomingFilters);
}
function toggleUpcomingType(id) {
    if (!libSplitAllowed()) return;
    upcomingTypeFilterValue = upcomingTypeFilterValue === id ? 'all' : id;
    applyUpcomingFilters();
}
function applyUpcomingFilters() {
    const input = document.getElementById("upcomingSearchInput");
    if (input && input.value !== upcomingQuery) input.value = upcomingQuery;
    if (input && input.parentElement) input.parentElement.classList.toggle("has-text", !!upcomingQuery.length);
    const f = upcomingTypeFilter();
    const tv = document.getElementById("upBtnTv"), mv = document.getElementById("upBtnMovie");
    if (tv) { tv.classList.toggle("primary", f === 'tv'); tv.setAttribute("aria-pressed", f === 'tv' ? "true" : "false"); }
    if (mv) { mv.classList.toggle("primary", f === 'movie'); mv.setAttribute("aria-pressed", f === 'movie' ? "true" : "false"); }
    const q = upcomingQuery.trim().toLowerCase();
    const cards = [...document.querySelectorAll("#upcomingCategories .up-card")];
    let shown = 0;
    cards.forEach(c => {
        const ok = (f === 'all' || c.dataset.type === f) && upcomingMatches(c, q);
        c.hidden = !ok;
        if (ok) shown++;
    });
    const pastShown = cards.some(c => !c.hidden && c.classList.contains("is-past"));
    const nowShown = cards.some(c => !c.hidden && !c.classList.contains("is-past"));
    document.querySelectorAll("#upcomingCategories .up-past-label").forEach(l => { l.hidden = !pastShown; });
    document.querySelectorAll("#upcomingCategories .up-now-label").forEach(l => { l.hidden = !(pastShown && nowShown); });
    const none = document.getElementById("upcomingNoMatch");
    if (none) {
        const empty = cards.length && !shown;
        none.hidden = !empty;
        none.innerHTML = empty ? emptyState("No matches", q ? "Nothing coming up matches that search." : (f === 'movie' ? "No movies are coming up." : "No shows are coming up.")) : "";
    }
}
if (LIB_SPLIT_MQ) {
    const onUpSplit = () => { try { applyUpcomingFilters(); } catch (e) {} };
    if (LIB_SPLIT_MQ.addEventListener) LIB_SPLIT_MQ.addEventListener("change", onUpSplit); else if (LIB_SPLIT_MQ.addListener) LIB_SPLIT_MQ.addListener(onUpSplit);
}

// v1.13.2: shows in your library that are coming back but have no dated
// episode on TMDB yet. They used to be left out of Upcoming completely,
// which looked like the app was missing them. TMDB's volunteers often add
// a season's episodes or dates only days before they air.
function renderNoDateSection() {
    const rows = getNoDateShows();
    if (!rows.length) return "";
    return `<div class="up-label up-nodate-label">no date yet</div>
        <div class="mq-rows up-nodate">${rows.map(({ show, sub }) => `
            <button class="mq-row" type="button" onclick="openDetails('${show.id}')">
                ${show.poster ? `<img class="up-nodate-poster" src="${escapeHTML(tmdbThumb(show.poster, 'w185'))}" alt="" loading="lazy" decoding="async">` : ""}
                <span class="mq-rt"><b>${escapeHTML(show.title)}</b><i>${sub}</i></span>
                <svg class="icon mq-chev" viewBox="0 0 24 24"><path d="M9 18l6-6-6-6"/></svg>
            </button>`).join("")}</div>`;
}

function getNoDateShows() {
    const shows = (state.library || []).filter(i => i.type !== 'movie' && !i.isStopped);
    return shows.map(show => {
        if (getUpcomingTVEpisodes(show).length) return null;
        const undated = (show.episodes || []).filter(ep => !ep.releaseDate && !ep.watched);
        const returning = /returning|production|planned|pilot/i.test(show.status || "");
        if (!undated.length && !returning) return null;
        const sub = undated.length
            ? `S${undated[0].season} · E${undated[0].number} announced, no date yet`
            : "Coming back, no date announced yet";
        return { show, sub };
    }).filter(Boolean).sort((a, b) => String(a.show.title).localeCompare(String(b.show.title)));
}

// One combined section. getUpcomingItems() already merges TV and movies and
// sorts them by date, so this just renders that list as-is rather than
// filtering it back apart by type.
function renderUpcomingSection() {
    renderUpcomingBuckets(document.getElementById("upcomingCategories"), getUpcomingItems());
}



// Pointer-based swipe-to-dismiss: dragging a card left or right past the
// threshold triggers an action and lets it fly off; a short drag springs
// back. A vertical drag (scrolling) is left alone.
//
// Direction matters: swiping right always marks the up-next episode/movie
// watched (green). Swiping left removes the item outright (red) - or, for
// TV shows with some watched episodes already, marks it Stopped Watching
// instead (orange) so that watch history isn't lost. Movies never have
// partial watch history to protect here (Continue Watching only shows
// unwatched movies), so a movie's left-swipe is always a plain removal.
function initContinueCardSwipe(container) {
    const threshold = 90;

    const RIGHT_BG_HTML = `<span>Mark watched</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    const STOP_BG_HTML = `<span>Stop watching</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="8" y1="12" x2="16" y2="12"/></svg>`;
    const REMOVE_BG_HTML = `<span>Remove</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
    const RIGHT_BG_COLOR = "var(--glass-sheen), var(--green-gradient)";
    const STOP_BG_COLOR = "var(--glass-sheen), var(--orange-gradient)";
    const REMOVE_BG_COLOR = "var(--glass-sheen), var(--red-gradient)";

    container.querySelectorAll(".continue-card").forEach(card => {
        if (card.dataset.swipeReady) return;
        card.dataset.swipeReady = "1";
        let startX = 0, startY = 0, deltaX = 0, dragging = false, axisLocked = null, pointerId = null;
        const leftAction = card.dataset.leftAction; // 'stop' | 'remove' | '' (movies)

        function setBgOpacity(value) {
            const bg = card.parentElement.querySelector(".continue-card-bg");
            if (bg) bg.style.opacity = String(value);
        }

        // Swaps the reveal panel's color/icon/label to match whichever
        // direction is currently being dragged, so the person sees exactly
        // what letting go will do. Justify-content flips with it: a
        // right-swipe reveals this panel on the left of the card (so the
        // label sits flex-start), a left-swipe reveals it on the right
        // (so the label sits flex-end) - matching whichever side of the
        // card actually uncovers.
        function updateBgForDirection(dir) {
            const bg = card.parentElement.querySelector(".continue-card-bg");
            if (!bg) return;
            if (dir === -1 && leftAction) {
                bg.style.background = leftAction === 'stop' ? STOP_BG_COLOR : REMOVE_BG_COLOR;
                bg.innerHTML = leftAction === 'stop' ? STOP_BG_HTML : REMOVE_BG_HTML;
                bg.style.justifyContent = 'flex-end';
            } else {
                bg.style.background = RIGHT_BG_COLOR;
                bg.innerHTML = RIGHT_BG_HTML;
                bg.style.justifyContent = 'flex-start';
            }
        }

        function springBack() {
            card.style.transition = "transform 0.25s cubic-bezier(0.25,1,0.5,1), opacity 0.25s ease";
            card.style.transform = "translateX(0)";
            card.style.opacity = "1";
            setBgOpacity(0);
            card.classList.remove("dragging");
        }

        card.addEventListener("pointerdown", (e) => {
            if (e.pointerType === "mouse" && e.button !== 0) return;
            dragging = true;
            axisLocked = null;
            pointerId = e.pointerId;
            startX = e.clientX;
            startY = e.clientY;
            deltaX = 0;
            card.style.transition = "";
        });

        card.addEventListener("pointermove", (e) => {
            if (!dragging || e.pointerId !== pointerId) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;

            if (axisLocked === null) {
                if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
                axisLocked = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
                if (axisLocked === "x") {
                    card.setPointerCapture(pointerId);
                    card.classList.add("dragging");
                }
            }
            if (axisLocked !== "x") return;

            deltaX = dx;
            card.style.transform = `translateX(${deltaX}px)`;
            const progress = Math.min(Math.abs(deltaX) / threshold, 1);
            card.style.opacity = String(1 - progress * 0.35);
            updateBgForDirection(deltaX < 0 ? -1 : 1);
            setBgOpacity(progress);
        });

        function finishDrag() {
            if (!dragging) return;
            dragging = false;

            if (axisLocked !== "x") {
                axisLocked = null;
                return;
            }

            if (Math.abs(deltaX) > threshold) {
                const dir = deltaX < 0 ? -1 : 1;
                card.style.transition = "transform 0.25s ease, opacity 0.25s ease";
                card.style.transform = `translateX(${dir * 500}px)`;
                card.style.opacity = "0";

                const type = card.dataset.type;
                const itemId = card.dataset.itemId;
                const epId = card.dataset.epId;
                setTimeout(() => {
                    if (dir === -1 && leftAction === 'stop') {
                        markShowStoppedById(itemId);
                    } else if (dir === -1 && leftAction === 'remove') {
                        removeLibraryItemById(itemId);
                    } else {
                        markContinueItemWatched(type, itemId, epId);
                    }
                }, 240);
            } else {
                springBack();
            }
            axisLocked = null;
        }

        card.addEventListener("pointerup", finishDrag);
        card.addEventListener("pointercancel", finishDrag);

        card.addEventListener("click", (e) => {
            if (Math.abs(deltaX) > 6) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            openDetails(card.dataset.itemId);
        });
    });
}

/* Brief in-card celebration when the last available episode is marked
   watched. Resolves after the animation so the caller can re-render only
   once it's been seen - awaiting it is what stops refreshActivePage()
   removing the card mid-animation.

   Falls through immediately if the card isn't on screen (marked from
   somewhere other than the Continue Watching list) or if the person has
   asked for reduced motion - in which case the label still shows, just
   without the confetti or the wait. */
function celebrateContinueCard(itemId, label) {
    return new Promise(resolve => {
        const card = document.querySelector(`.continue-card[data-item-id="${itemId}"]`);
        if (!card) return resolve();

        const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

        const overlay = document.createElement("div");
        overlay.className = "card-celebrate";
        overlay.innerHTML = `<div class="card-celebrate-label">${escapeHTML(label)}</div>`;

        if (!reduced) {
            // Spread across the card's width, each piece given its own
            // drift, delay and rotation via custom properties so a dozen
            // identical spans don't animate in lockstep.
            const pieces = 14;
            let confetti = '<div class="card-confetti">';
            for (let i = 0; i < pieces; i++) {
                const left = Math.round((i / (pieces - 1)) * 100);
                const drift = Math.round((Math.random() * 60) - 30);
                const delay = (Math.random() * 0.22).toFixed(2);
                const spin = Math.round(Math.random() * 540) - 270;
                const hue = [ '--green-gradient', '--blue', '--orange-gradient', '--violet-gradient' ][i % 4];
                confetti += `<span style="left:${left}%; --drift:${drift}px; --spin:${spin}deg; animation-delay:${delay}s; background: var(${hue});"></span>`;
            }
            confetti += '</div>';
            overlay.insertAdjacentHTML("beforeend", confetti);
        }

        card.appendChild(overlay);
        // Card is position:relative already (the check button is absolute
        // inside it), so the overlay pins to it without extra setup.
        setTimeout(() => {
            overlay.classList.add("is-leaving");
            setTimeout(() => { overlay.remove(); resolve(); }, 220);
        }, reduced ? 450 : 1250);
    });
}

async function markContinueItemWatched(type, itemId, epId) {
    const item = getItem(itemId);
    if (!item) return;

    let rollback;
    if (type === 'movie') {
        const prevWatched = item.watched;
        const prevLastWatchedAt = item.lastWatchedAt;
        rollback = () => { item.watched = prevWatched; item.lastWatchedAt = prevLastWatchedAt; };
        item.watched = true;
        item.lastWatchedAt = new Date().toISOString();
    } else if (item.episodes) {
        const ep = item.episodes.find(e => e.id === epId);
        if (ep) {
            const prevWatched = ep.watched;
            const prevWatchedAt = ep.watchedAt;
            const prevRewatchCount = ep.rewatchCount;
            const prevRewatchedAt = ep.rewatchedAt;
            rollback = () => { ep.watched = prevWatched; ep.watchedAt = prevWatchedAt; ep.rewatchCount = prevRewatchCount; ep.rewatchedAt = prevRewatchedAt; };
            setEpisodeWatched(ep, true);
        } else {
            rollback = () => {};
        }
    } else {
        rollback = () => {};
    }

    const saved = await saveItem(item);
    if (!saved) {
        rollback();
        showErrorToast("Couldn't save right now. Please try again.");
        return;
    }
    // Celebrate IN the card before the list re-renders and it disappears.
    // Deliberately in-card rather than a toast: the app has no in-app
    // notifications (showToast is a no-op stub), and the feedback belongs
    // on the thing you just acted on anyway.
    if (type !== 'movie' && item.episodes) {
        const p = getTVProgress(item);
        if (p.total > 0 && p.watched >= p.total) {
            // "Finished" only when the show itself has actually ended -
            // otherwise you're merely caught up and more is coming, which
            // is what "Up to date" means everywhere else in the app
            // (isTVUpToDate, and the Library category of the same name).
            await celebrateContinueCard(item.id, isTVFinished(item) ? "Finished" : "Up to date");
        }
    }

    refreshActivePage();

    // How many released-but-unwatched episodes remain for this show,
    // right after marking one watched - a quick, useful "how much is
    // left" signal without having to open the show itself to check.
    // Movie-only items don't have a meaningful "episodes left" concept,
    // so this only fires for TV.
    if (type !== 'movie' && item.episodes) {
        const prog = getTVProgress(item);
        const remaining = prog.total - prog.watched;
        if (remaining > 0) {
            showToast(`${remaining} episode${remaining === 1 ? '' : 's'} left in ${item.title}`, 'success');
        } else {
            // "Up to date" - same word used for the Library category
            // (isTVUpToDate) so this toast and that category always agree
            // on the term for "nothing released left to watch".
            showToast(`${item.title} is up to date!`, 'success');
        }
    }
}

// `icon` picks which glyph sits above the message. Defaults to the clock
// (a "nothing here yet / check back later" meaning), but a failed SEARCH
// is a different situation entirely - a clock there reads as "coming
// soon", which is actively misleading when the real answer is "that
// doesn't exist". Callers that are reporting a search miss or an error
// pass 'search' instead.
function emptyState(title, message = "Check back later or search for new shows and movies to add.", cta = null, icon = 'clock') {
    const icons = {
        clock: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4l3 3"/>',
        search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
        image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
        tv: '<rect x="2" y="7" width="20" height="13" rx="2"/><path d="M17 2l-5 5-5-5"/>'
    };
    return `
        <div class="empty-state">
            <svg class="icon icon-large" viewBox="0 0 24 24">
                ${icons[icon] || icons.clock}
            </svg>
            <h3>${title}</h3>
            <p>${message}</p>
            ${cta ? `<button class="empty-state-cta" onclick="${cta.onclick}">${cta.label}</button>` : ''}
        </div>
    `;
}

// Loading placeholders for the two content shapes used across the app -
// a row list (search results, episodes) and a 3-column grid (poster
// picker). Sized/laid out to match the real content that replaces them,
// so nothing shifts when it arrives - see the .skeleton-* CSS above.
function skeletonRows(count = 6) {
    return Array.from({ length: count }, () => `
        <div class="skeleton-row">
            <div class="skeleton skeleton-row-thumb"></div>
            <div class="skeleton-row-lines">
                <div class="skeleton skeleton-line" style="width: 55%;"></div>
                <div class="skeleton skeleton-line" style="width: 35%; height: 9px;"></div>
                <div class="skeleton skeleton-line" style="width: 92%;"></div>
                <div class="skeleton skeleton-line" style="width: 68%;"></div>
            </div>
        </div>
    `).join("");
}

function skeletonGrid(count = 9) {
    return `
        <div class="skeleton-grid">
            ${Array.from({ length: count }, () => `<div class="skeleton skeleton-grid-item"></div>`).join("")}
        </div>
    `;
}

/* =========================================================
   HOME UI HANDLING
========================================================= */
let profileStatsLine = "";
function profileSinceAccent() {
    try {
        const user = auth && auth.currentUser;
        const created = user && user.metadata && user.metadata.creationTime;
        if (!created) return "";
        return `Since ${new Date(created).toLocaleDateString(undefined, { month: "short", year: "numeric" })}.`;
    } catch (e) { return ""; }
}
function updateHomeUI() {
    let displayName = "";

    // The editable display name (state.profiles[0].name) is now the
    // primary source of truth for what's shown everywhere - separate
    // from the unique, fixed username used only for the reservation
    // itself. Firebase Auth's own user.displayName is just a fallback
    // for the brief window right after sign-in before the profile doc
    // has actually loaded (or if it's somehow missing), not the main
    // source it used to be.
    // The seeded default profile is literally named "Guest" (see the
    // state initialiser - id "profile-guest"), so a signed-in account
    // whose profile doc hasn't come back from Firestore yet passed the
    // "has a real name" test below and rendered as "Guest" - with a
    // time-of-day greeting and a live presence dot beside it, because
    // those correctly keyed off auth state. Treating the placeholder
    // profile as "no name yet" rather than a real one makes the
    // signed-in fallbacks (Auth displayName, then the email's local
    // part) actually reachable, which is what they were written for.
    const seededProfile = state.profiles && state.profiles[0]
        && state.profiles[0].id === "profile-guest";
    const profileName = (!seededProfile && state.profiles && state.profiles[0])
        ? state.profiles[0].name
        : "";

    // v1.0.17 (Hanu): your @username is your name everywhere - there's no
    // separate display name any more. Accounts without a username yet fall
    // back to the old name until they choose one.
    if (auth && auth.currentUser && state.username) {
        displayName = `@${state.username}`;
    } else if (profileName) {
        displayName = profileName;
    } else if (auth && auth.currentUser) {
        const user = auth.currentUser;
        displayName = user.displayName || (user.email ? user.email.split('@')[0] : "") || "";
    } else {
        displayName = "Guest";
    }

    const initial = displayName.replace(/^@/, "").charAt(0).toUpperCase() || "G";
    const isSignedIn = !!(auth && auth.currentUser);

    const greetingEl = document.getElementById("homeGreeting");
    if (greetingEl) greetingEl.textContent = isSignedIn ? getTimeOfDayGreeting() : "Welcome";

    const statusDotEl = document.getElementById("avatarStatusDot");
    if (statusDotEl) statusDotEl.classList.toggle("show", isSignedIn);

    const homeNameEl = document.getElementById("homeName");
    if (homeNameEl) homeNameEl.textContent = displayName;

    const homeEmailSub = document.getElementById("homeEmailSubtitle");
    if (homeEmailSub) {
        // Only the display name (homeName above) is shown for a signed-in
        // account now - the email itself is never rendered. The subtitle
        // line stays in use for the guest/logged-out state.
        if (auth && auth.currentUser) {
            homeEmailSub.style.display = "none";
        } else {
            homeEmailSub.style.display = "";
            homeEmailSub.textContent = "Guest account";
        }
    }

    const largeAvatarEl = document.getElementById("largeAvatar");
    renderAvatarInto(largeAvatarEl, initial);

    // Settings sheet shows the same identity - mirrored rather than shared
    // markup since it's a separate part of the DOM.
    const settingsNameEl = document.getElementById("settingsName");
    if (settingsNameEl) settingsNameEl.textContent = displayName;

    // The username - the fixed, unique handle, distinct from the display
    // name above - shown as a secondary "@handle" line, same idea as
    // display name vs. handle on most social apps. Only ever shown
    // signed-in with a reserved username on file; hidden entirely
    // otherwise (guest, or the brief window before a first-time
    // Google/legacy account has claimed one).
    const settingsUsernameSub = document.getElementById("settingsUsernameSubtitle");
    if (settingsUsernameSub) {
        if (auth && auth.currentUser && state.username) {
            settingsUsernameSub.style.display = "";
            settingsUsernameSub.textContent = `@${state.username}`;
        } else {
            settingsUsernameSub.style.display = "none";
        }
    }
    // v1.0.5: the @username is the light-blue second line of the title.
    const handleAccent = document.getElementById("settingsHandleAccent");
    if (handleAccent) handleAccent.textContent = profileSinceAccent();

    const settingsEmailSub = document.getElementById("settingsEmailSubtitle");
    if (settingsEmailSub) {
        if (auth && auth.currentUser) {
            settingsEmailSub.style.display = "none";
        } else {
            settingsEmailSub.style.display = "";
            settingsEmailSub.textContent = "Guest account";
        }
    }

    const settingsAvatarEl = document.getElementById("settingsAvatar");
    renderAvatarInto(settingsAvatarEl, initial);
    // v1.0.19: your picture sits in the Edit profile button, so Profile's top
    // has the same layout as the other pages.
    const btnAv = document.getElementById("settingsBtnAvatar");
    if (btnAv) renderAvatarInto(btnAv, initial);

    // Only cache once there's real, authoritative data worth caching -
    // never for the signed-out/"Guest" pass through this same function,
    // which would otherwise overwrite a genuinely useful cache with
    // nothing the moment someone signs out.
    if (isSignedIn) {
        const avatarId = state.profiles && state.profiles[0] ? state.profiles[0].avatarId : null;
        cacheIdentitySnapshot(displayName, avatarId, state.username || null);
    }
}

/* =========================================================
   EDIT DISPLAY NAME
   Separate from the username on purpose - see the HTML comment on
   #editDisplayNameModal. Reuses the confirm-card pattern (same as
   Delete Account) rather than a full page, since it's a single field.
========================================================= */
function openEditDisplayNameModal() {
    if (!auth || !auth.currentUser) return;
    const modal = document.getElementById("editDisplayNameModal");
    if (modal.classList.contains("open")) return;

    const input = document.getElementById("editDisplayNameInput");
    if (input) {
        input.value = (state.profiles && state.profiles[0] && state.profiles[0].name) || "";
    }
    clearEditDisplayNameError();

    modal.classList.add("open");
    lockBodyScroll("editDisplayNameModal");
    setTimeout(() => input && input.focus(), 50);
}

function closeEditDisplayNameModal() {
    document.getElementById("editDisplayNameModal").classList.remove("open");
    unlockBodyScroll("editDisplayNameModal");
}

function closeEditDisplayNameModalOutside(event) {
    if (event.target.id === "editDisplayNameModal") closeEditDisplayNameModal();
}

function clearEditDisplayNameError() {
    const errEl = document.getElementById("editDisplayNameError");
    if (errEl) {
        errEl.textContent = "";
        errEl.classList.remove("show");
    }
    const input = document.getElementById("editDisplayNameInput");
    if (input) input.classList.remove("input-error");
}

function showEditDisplayNameError(message) {
    const errEl = document.getElementById("editDisplayNameError");
    if (errEl) {
        errEl.textContent = message;
        errEl.classList.add("show");
    }
    const input = document.getElementById("editDisplayNameInput");
    if (input) input.classList.add("input-error");
}

function handleEditDisplayNameKeydown(event) {
    if (event.key === "Enter") saveDisplayName();
}

async function saveDisplayName() {
    if (!auth || !auth.currentUser) return;

    const input = document.getElementById("editDisplayNameInput");
    const name = input ? input.value.trim() : "";

    if (!name) {
        showEditDisplayNameError("Please enter a display name.");
        return;
    }

    const btn = document.getElementById("saveDisplayNameBtn");
    if (btn) {
        btn.disabled = true;
        btn.textContent = "Saving...";
    }

    // Snapshot so a failed save can be rolled back instead of leaving the
    // UI showing a name that was never actually persisted - saveUserProfile()
    // resolves to false rather than throwing on a Firestore failure, so the
    // old code's try/catch never caught the case where the write silently
    // didn't happen.
    const previousProfile = state.profiles && state.profiles[0]
        ? { ...state.profiles[0] }
        : null;
    try {
        if (!state.profiles || state.profiles.length === 0) {
            state.profiles = [{ id: "profile-main", name: name, initials: name.charAt(0).toUpperCase(), avatarId: randomAvatarId() }];
        } else {
            state.profiles[0].name = name;
            state.profiles[0].initials = name.charAt(0).toUpperCase();
            // Defensive, same as the other profile-creation call sites -
            // covers any account that still somehow has no avatarId set.
            if (!isValidAvatarId(state.profiles[0].avatarId)) {
                state.profiles[0].avatarId = randomAvatarId();
            }
        }
        const saved = await saveUserProfile();
        if (!saved) {
            if (previousProfile) state.profiles[0] = previousProfile;
            showEditDisplayNameError("Couldn't save right now. Please try again.");
            return;
        }

        // Best-effort only - Firebase Auth's own displayName is no longer
        // what the app actually reads (see updateHomeUI), so a failure
        // here shouldn't block saving the name that matters.
        auth.currentUser.updateProfile({ displayName: name }).catch(() => {});

        updateHomeUI();
        closeEditDisplayNameModal();
        showToast("Display name updated!", "success");
    } catch (err) {
        console.error("Display name save FAILED", err);
        if (previousProfile) state.profiles[0] = previousProfile;
        showEditDisplayNameError("Couldn't save right now. Please try again.");
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = "Save";
        }
    }
}

/* =========================================================
   DETAILS MODAL & TRAILERS
========================================================= */
/* v1.12.2: trailers play inside NovaWatch, in a built-in YouTube player
   (the privacy-enhanced youtube-nocookie address), instead of opening
   YouTube in a new tab. The best video is picked from TMDB's list: an
   official trailer first, then any trailer, then a teaser, English first.
   Lookups are cached per title/episode, and the Trailer button is only
   shown once a trailer is known to exist, so nobody taps into a "no
   trailer" dead end. */
const trailerCache = new Map();
function trailerCandidates(results) {
    const score = v => (v.type === "Trailer" ? 40 : 20) + (v.official ? 10 : 0) + (v.iso_639_1 === "en" ? 5 : 0);
    return (results || [])
        .filter(v => v.site === "YouTube" && v.key && /^[\w-]{6,20}$/.test(v.key) && (v.type === "Trailer" || v.type === "Teaser"))
        .sort((a, b) => score(b) - score(a) || String(b.published_at || "").localeCompare(String(a.published_at || "")));
}
function pickTrailer(results) { return trailerCandidates(results)[0] || null; }
// v1.0.16 (Hanu): the Trailer button shows only for a video anyone can play
// here. YouTube's oEmbed answers with an error for private, removed and
// "can't be played on other sites" videos, so those are skipped. If the
// check itself can't run (offline, blocked), the video is given the
// benefit of the doubt.
const trailerPlayableCache = new Map();
function trailerPlayable(key) {
    if (trailerPlayableCache.has(key)) return trailerPlayableCache.get(key);
    const p = fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent("https://www.youtube.com/watch?v=" + key)}`)
        .then(r => r.ok)
        .catch(() => true);
    trailerPlayableCache.set(key, p);
    return p;
}
async function firstPlayableTrailer(results) {
    for (const v of trailerCandidates(results).slice(0, 5)) {
        if (await trailerPlayable(v.key)) return v;
    }
    return null;
}
function fetchTrailer(kind, tmdbId, season, number) {
    if (!tmdbId) return Promise.resolve(null);
    const key = [kind, tmdbId, season || "", number || ""].join(":");
    if (trailerCache.has(key)) return trailerCache.get(key);
    const base = "https://api.themoviedb.org/3";
    const q = `api_key=${TMDB_API_KEY}&language=en-US&include_video_language=en,null`;
    const urls = kind === "movie" ? [`${base}/movie/${tmdbId}/videos?${q}`]
        : kind === "episode" ? [`${base}/tv/${tmdbId}/season/${season}/episode/${number}/videos?${q}`, `${base}/tv/${tmdbId}/season/${season}/videos?${q}`]
        : [`${base}/tv/${tmdbId}/videos?${q}`];
    const p = (async () => {
        for (const url of urls) {
            try {
                const res = await fetch(url);
                if (!res.ok) continue;
                const v = await firstPlayableTrailer((await res.json()).results);
                if (v) return v;
            } catch (e) {}
        }
        return null;
    })();
    p.then(v => { if (!v) setTimeout(() => trailerCache.delete(key), 10 * 60 * 1000); });
    trailerCache.set(key, p);
    return p;
}
function openTrailerPlayer(video, title, kicker) {
    const modal = document.getElementById("trailerModal");
    const frame = document.getElementById("trailerFrame");
    if (!modal || !frame || !video) return;
    document.getElementById("trailerTitle").textContent = title || video.name || "Trailer";
    document.getElementById("trailerKicker").textContent = kicker || (video.type === "Teaser" ? "teaser" : "trailer");
    frame.innerHTML = "";
    const iframe = document.createElement("iframe");
    iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.key)}?autoplay=1&playsinline=1&rel=0&modestbranding=1`;
    iframe.title = title ? `${title} trailer` : "Trailer";
    iframe.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = "strict-origin-when-cross-origin";
    frame.appendChild(iframe);
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
    lockBodyScroll("trailerModal");
}
function closeTrailer() {
    const modal = document.getElementById("trailerModal");
    if (!modal) return;
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
    // Removing the iframe is what actually stops the sound.
    const frame = document.getElementById("trailerFrame");
    if (frame) frame.innerHTML = "";
    unlockBodyScroll("trailerModal");
}
function closeTrailerOutside(event) {
    if (event.target.id === "trailerModal") closeTrailer();
}
async function playTrailer(tmdbId, type) {
    const item = currentItem;
    const v = await fetchTrailer(type === "movie" ? "movie" : "tv", tmdbId);
    if (!v) { showErrorToast("No trailer available yet."); return; }
    openTrailerPlayer(v, item && item.title, v.type === "Teaser" ? "teaser" : "trailer");
}
async function playEpisodeTrailer() {
    const item = currentItem, ep = currentEpisode;
    if (!item || !ep) return;
    const v = await fetchTrailer("episode", item.tmdbId, ep.season, ep.number);
    if (!v) { showErrorToast("No trailer available yet."); return; }
    openTrailerPlayer(v, item.title, `S${ep.season} ${v.type === "Teaser" ? "teaser" : "trailer"}`);
}
// The Trailer button stays hidden until a trailer is found, then fades in;
// the button row re-flows to two columns when there's none.
function prepTitleTrailer(item) {
    const btn = document.querySelector("#modalActions .action-button.trailer");
    if (!btn || !item) return;
    const row = btn.parentElement;
    const set = (has) => {
        btn.hidden = !has;
        // One column for each button that shows, so the row is always full.
        if (row) row.style.gridTemplateColumns = `repeat(${Array.from(row.children).filter(b => !b.hidden).length}, minmax(0, 1fr))`;
    };
    set(false);
    fetchTrailer(item.type === "movie" ? "movie" : "tv", item.tmdbId).then(v => {
        if (currentItem !== item || !btn.isConnected) return;
        set(!!v);
    });
}
function prepEpisodeTrailer(item, ep) {
    const btn = document.getElementById("episodeTrailerBtn");
    if (!btn) return;
    btn.hidden = true;
    if (!item || !ep) return;
    fetchTrailer("episode", item.tmdbId, ep.season, ep.number).then(v => {
        if (currentEpisode !== ep) return;
        btn.hidden = !v;
    });
}

async function addModalItemToLibrary() {
    if (!currentItem) return;
    if (state.library.some(s => sameLibTitle(s, currentItem))) return;
    
    const btn = document.getElementById('modalAddLibBtn');
    if (btn) {
        btn.disabled = true;
        btn.textContent = "Adding...";
    }
    
    await importMediaData(currentItem.tmdbId, currentItem.type);
    
    const newItem = state.library.find(s => sameLibTitle(s, currentItem));
    if (newItem) {
        currentItem = newItem;
    }
    updateModalContent();
}

// Shares the item currently open in the details modal via the native share
// sheet where available (mobile browsers), falling back to copying a
// shareable link to the clipboard on desktop/unsupported browsers. The
// share always points back to NovaWatch itself (not TMDB) - it's the app
// being shared from.
// Handles a PWA install shortcut (long-press/right-click the installed
// app icon -> Discover/Library/Upcoming) - jumps straight to that tab
// right after the normal Home landing, same pattern as
// openSharedItemFromURL() below for shared show/movie links. An
// unrecognized or missing value just leaves the normal Home landing
// alone. Strips the param afterward so refreshing doesn't keep re-jumping.
function openShortcutTabFromURL() {
    const params = new URLSearchParams(window.location.search);
    const shortcut = params.get('shortcut');
    // v1.13.1: follow notifications open People (?shortcut=people).
    if (!['discover', 'library', 'upcoming', 'people'].includes(shortcut)) return;

    window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
    showPage(shortcut);
}

// Reads a shared item link from the URL, if present, and opens the right
// thing directly - this is what makes a shared link actually take the
// recipient to the specific show/movie/episode instead of just the app's
// home screen. Two shapes:
//   ?share_type=tv|movie&share_id=<tmdbId>              - a show or movie
//   ?share_type=episode&share_id=<showTmdbId>&share_ep=sXeY - one episode
// Returns true if a shared item was found and opened, so the caller can
// skip anything (like a generic "Welcome back!" toast) that would
// otherwise talk over it.
function openSharedItemFromURL() {
    const params = new URLSearchParams(window.location.search);
    const type = params.get('share_type');
    const id = params.get('share_id');
    const epId = params.get('share_ep');

    const isEpisodeShare = type === 'episode' && id && !isNaN(Number(id)) && epId && /^s\d+e\d+$/.test(epId);
    const isItemShare = (type === 'tv' || type === 'movie') && id && !isNaN(Number(id));
    if (!isEpisodeShare && !isItemShare) return false;

    // Strip the params so refreshing or navigating within the app doesn't
    // keep reopening the same shared item.
    window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);

    if (isEpisodeShare) {
        openSharedEpisode(Number(id), epId);
    } else {
        openSearchResultDetails(Number(id), type);
    }
    return true;
}

// A shared episode link opens its parent show first (same preview/library
// path as a normal show link), then once the show's episode list has
// actually loaded, opens that specific episode's modal on top of it - a
// single episode isn't independently addressable without its show's
// context, so this is really "open the show, then drill in."
async function openSharedEpisode(showTmdbId, epId) {
    await openSearchResultDetails(showTmdbId, 'tv');
    if (!currentItem || currentItem.tmdbId !== showTmdbId) return;

    const episode = (currentItem.episodes || []).find(e => e.id === epId);
    if (episode) {
        selectedSeason = episode.season;
        updateModalContent();
        openEpisodeDetails(epId);
        return;
    }

    // Preview shows fetch their episode list progressively in the
    // background (see openSearchResultDetails) - if it's not there yet,
    // wait for it rather than silently failing to open the episode.
    let attempts = 0;
    const waitForEpisode = setInterval(() => {
        attempts++;
        if (!currentItem || currentItem.tmdbId !== showTmdbId) {
            clearInterval(waitForEpisode);
            return;
        }
        const ep = (currentItem.episodes || []).find(e => e.id === epId);
        if (ep) {
            clearInterval(waitForEpisode);
            selectedSeason = ep.season;
            updateModalContent();
            openEpisodeDetails(epId);
        } else if (attempts > 20 || !currentItem.episodesLoading) {
            clearInterval(waitForEpisode);
        }
    }, 300);
}

async function shareCurrentItem() {
    if (!currentItem || !currentItem.tmdbId) return;

    const kind = currentItem.type === 'movie' ? 'movie' : 'show';
    const type = currentItem.type === 'movie' ? 'movie' : 'tv';
    const deepLink = `${NOVAWATCH_APP_URL}?share_type=${type}&share_id=${currentItem.tmdbId}`;

    const shareData = {
        title: `${currentItem.title} - NovaWatch`,
        text: `I'm tracking the ${kind} "${currentItem.title}" on NovaWatch - check it out!`,
        url: deepLink
    };

    if (navigator.share) {
        try {
            await navigator.share(shareData);
        } catch (err) {
            if (err.name !== 'AbortError') console.error("Share failed:", err);
        }
        return;
    }

    if (navigator.clipboard) {
        try {
            await navigator.clipboard.writeText(`${shareData.text} ${shareData.url}`);
            showToast("Link copied to clipboard!", "success");
        } catch (err) {
            console.error("Clipboard write failed:", err);
            showErrorToast("Unable to share.");
        }
        return;
    }

    showErrorToast("Sharing isn't supported on this device.");
}

async function shareCurrentEpisode() {
    if (!currentItem || !currentEpisode || !currentItem.tmdbId) return;

    const deepLink = `${NOVAWATCH_APP_URL}?share_type=episode&share_id=${currentItem.tmdbId}&share_ep=${currentEpisode.id}`;
    const episodeLabel = `S${currentEpisode.season} E${currentEpisode.number}`;

    const shareData = {
        title: `${currentItem.title} ${episodeLabel} - NovaWatch`,
        text: `I'm tracking "${currentItem.title}" (${episodeLabel}: ${currentEpisode.title}) on NovaWatch - check it out!`,
        url: deepLink
    };

    if (navigator.share) {
        try {
            await navigator.share(shareData);
        } catch (err) {
            if (err.name !== 'AbortError') console.error("Share failed:", err);
        }
        return;
    }

    if (navigator.clipboard) {
        try {
            await navigator.clipboard.writeText(`${shareData.text} ${shareData.url}`);
            showToast("Link copied to clipboard!", "success");
        } catch (err) {
            console.error("Clipboard write failed:", err);
            showErrorToast("Unable to share.");
        }
        return;
    }

    showErrorToast("Sharing isn't supported on this device.");
}

function openDetails(itemId) {
    currentItem = getItem(itemId);
    if (!currentItem) return;

    if (currentItem.type !== 'movie' && currentItem.episodes) {
        selectedSeason = getCurrentSeasonForShow(currentItem);
        scrollToNextEpisodeOnRender = true;
    }

    updateModalContent();
    const detailsModal = document.getElementById("detailsModal");
    if (!detailsModal.classList.contains("open")) {
        detailsModal.classList.add("open");
        lockBodyScroll("detailsModal");
    }
    loadWatchAvailability(currentItem);

    // Cached data renders immediately above; quietly pull the latest TMDB
    // data for this one item so the modal never shows stale info while
    // waiting on the periodic background sync.
    refreshOpenItemFromTMDB(currentItem);
}

async function refreshOpenItemFromTMDB(item) {
    if (!item || !item.tmdbId) return;

    const result = await refreshItemFromTMDB(item);

    // The user may have closed the modal or opened a different item while
    // this was in flight — only act if they're still looking at it.
    if (!currentItem || currentItem.id !== item.id) return;

    if (result.changed) {
        if (currentItem.type !== 'movie' && currentItem.episodes) {
            const availableSeasons = [...new Set(currentItem.episodes.map(ep => ep.season))].sort((a, b) => a - b);
            if (!availableSeasons.includes(selectedSeason) && availableSeasons.length > 0) {
                selectedSeason = availableSeasons[0];
            }
        }
        updateModalContent();
    } else if (result.failed) {
        // Quiet, honest heads-up rather than silently showing possibly-stale
        // info with no explanation - only shown for this direct, user-facing
        // refresh, never for the silent background sync loop.
        showErrorToast("Couldn't reach TMDB - showing saved info.");
    }
}

function closeModal() {
    detailsLoadToken++;
    document.getElementById("detailsModal").classList.remove("open", "is-skel");
    unlockBodyScroll("detailsModal");
    currentItem = null;
    refreshActivePage();
}

function closeModalOutside(event) {
    if (event.target.id === "detailsModal") {
        closeModal();
    }
}

function updateModalContent() {
    if (!currentItem) return;

    // Movies used to get the compact/content-sized card treatment here
    // (the reasoning being that a movie never has an episode list, so it
    // rarely has enough content to justify a full screen). That was a
    // real inconsistency in practice: opening a TV show filled the
    // screen while opening a movie produced a floating card, so the same
    // action produced two different-feeling results depending on what
    // you tapped. Both are now full-screen. These classes are removed
    // rather than left unset, since the element is reused across opens
    // and would otherwise keep whatever it was given last time.
    const detailsModalEl = document.getElementById("detailsModal");
    const detailsSheetEl = detailsModalEl.querySelector(".modal-sheet");
    detailsModalEl.classList.remove("is-skel");
    const headSkel = detailsModalEl.querySelector(".nv-head-skel");
    if (headSkel) headSkel.remove();
    detailsModalEl.classList.remove("modal-compact");
    detailsSheetEl.classList.remove("modal-sheet-compact");

    const backdropHeader = document.getElementById("modalBackdropHeader");
    const backdropUrl = currentItem.backdrop
        ? tmdbThumb(currentItem.backdrop, window.innerWidth >= 1024 ? 'w1280' : 'w780')
        : currentItem.poster;
    // v1.12.12: the whole backdrop shows (the header keeps its 16:9
    // shape). A poster used in its place is shown whole too.
    backdropHeader.classList.toggle("is-poster-fill", !currentItem.backdrop && !!currentItem.poster);
    if (backdropUrl) {
        backdropHeader.style.backgroundImage = `url('${backdropUrl}')`;
    } else {
        backdropHeader.style.backgroundImage = `none`;
        backdropHeader.style.backgroundColor = `var(--surface-2)`;
    }

    document.getElementById("modalTitle").textContent = currentItem.title;
    const heroPoster = document.getElementById("modalHeroPoster");
    if (heroPoster) {
        if (currentItem.poster) {
            heroPoster.src = tmdbThumb(currentItem.poster, 'w342');
            heroPoster.style.display = '';
            heroPoster.onerror = () => { heroPoster.style.display = 'none'; };
        } else {
            heroPoster.removeAttribute('src');
            heroPoster.style.display = 'none';
        }
    }

    let metaHTML = "";

    const ratingHTML = currentItem.rating ? `<span>•</span><span>★ ${escapeHTML(currentItem.rating)}</span>` : '';
    // Boxed badge rather than plain bulleted text - see .content-rating-badge.
    // Shown for both movies and TV, since fetchContentRating() covers both.
    const contentRatingHTML = currentItem.contentRating ? `<span>•</span><span class="content-rating-badge">${escapeHTML(currentItem.contentRating)}</span>` : '';

    if (currentItem.type === 'movie') {
        const releaseDateStr = currentItem.releaseDate ? formatReleaseDescription(currentItem.releaseDate) : 'TBA';
        // v1.0.0 run-through: no made-up runtime or "N/A" year when TMDB
        // hasn't given one; "Movie" in sentence case, like the Shows/Movies buttons.
        metaHTML = `
            ${(currentItem.year && currentItem.year !== 'N/A') ? `<span>${escapeHTML(String(currentItem.year))}</span><span>•</span>` : ''}
            <span>Movie</span>
            ${currentItem.runtime ? `<span>•</span><span>${escapeHTML(String(currentItem.runtime))}</span>` : ''}
            <span>•</span>
            <span>${releaseDateStr}</span>
            ${ratingHTML}
        `;
        if (currentItem.watched) {
            const watchedDateStr = currentItem.lastWatchedAt
                ? formatDate(currentItem.lastWatchedAt)
                : 'Date unavailable';
            metaHTML += `<span>•</span><span style="color: var(--success); font-weight:700;">Watched ${escapeHTML(watchedDateStr)}</span>`;
            if (isCurrentItemInLibrary()) {
                metaHTML += `<span>•</span><span class="rewatch-count-tap" onclick="event.stopPropagation(); openMovieRewatchPopup()">${currentItem.rewatchCount ? `Rewatched \u00d7${currentItem.rewatchCount}` : 'Add a rewatch'}</span>`;
            }
        }
    } else {
        const prog = getTVProgress(currentItem);
        const statusHTML = currentItem.status ? `<span>•</span><span>${escapeHTML(currentItem.status)}</span>` : '';
        const showRewatches = (currentItem.episodes || []).reduce((sum, ep) => sum + (ep.rewatchCount || 0), 0);
        const rewatchHTML = showRewatches > 0 ? `<span>•</span><span style="color: var(--blue-light); font-weight:700;">${showRewatches} rewatch${showRewatches === 1 ? '' : 'es'}</span>` : '';
        metaHTML = `
            ${(currentItem.year && currentItem.year !== 'N/A') ? `<span>${escapeHTML(String(currentItem.year))}</span><span>•</span>` : ''}
            <span>Show</span>
            <span>•</span>
            <span>${prog.watched}/${prog.total} episodes watched (${prog.percentage}%)</span>
            ${statusHTML}
            ${contentRatingHTML}
            ${ratingHTML}
            ${rewatchHTML}
        `;
    }

    document.getElementById("modalMeta").innerHTML = metaHTML;
    nvGlueMeta(document.getElementById("modalMeta"));

    // Movie collection/franchise info only now - the weekly-schedule line
    // that used to also populate this (TV-only) depended entirely on
    // TVmaze, which has been removed from the timing pipeline (see the
    // tmdbDateToISO comment). Hidden entirely when there's nothing to
    // show, rather than an empty line taking up space.
    const extraInfoEl = document.getElementById("modalExtraInfo");
    let extraInfoHTML = '';
    // v1.0.4: a film in a collection gets a row that opens the collection.
    if (currentItem.type === 'movie' && (currentItem.collectionName || currentItem.collectionId)) {
        extraInfoHTML = collectionRowHTML(currentItem);
        if (!currentItem.collectionId) loadCollectionIdFor(currentItem);
        else if (!collectionInfoCache.has(currentItem.collectionId)) { const it = currentItem; fetchCollectionInfo(it.collectionId).then(() => refreshCollectionRow(it)).catch(() => {}); }
    }
    extraInfoEl.innerHTML = extraInfoHTML;
    extraInfoEl.style.display = extraInfoHTML ? 'flex' : 'none';

    renderWatchOnSection(currentItem);
    document.getElementById("modalDescription").textContent = currentItem.description;

    let actionsHTML = '';
    const isAdded = state.library.some(s => sameLibTitle(s, currentItem));

    if (!isAdded) {
        // v1.0.24: a title that isn't in your library only offers Add to
        // library (and its trailer) - Watch, Remove, Stop watching and the
        // episode buttons all needed it in your library first.
        actionsHTML = `
            <div class="modal-actions-row movie-actions-grid">
                <button id="modalAddLibBtn" class="action-button primary" onclick="addModalItemToLibrary()">Add to library</button>
                <button class="action-button trailer" onclick="playTrailer(${currentItem.tmdbId}, '${currentItem.type === 'movie' ? 'movie' : 'tv'}')" hidden>
                    <svg class="icon icon-small trailer-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg><span>Trailer</span>
                </button>
            </div>`;
    } else if (currentItem.type === 'movie') {
        actionsHTML = `
            <div class="modal-actions-row movie-actions-grid">
                <button class="action-button primary" onclick="toggleMovieWatched('${currentItem.id}')">
                    ${currentItem.watched ? 'Unwatch' : 'Watch'}
                </button>
                <button class="action-button trailer" onclick="playTrailer(${currentItem.tmdbId}, 'movie')" hidden>
                    <svg class="icon icon-small trailer-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg><span>Trailer</span>
                </button>
                <button class="action-button danger" onclick="removeCurrentItem()">
                    Remove
                </button>
            </div>
        `;
        // v1.0.0 run-through: the greyed-out "In library" button under Watch
        // and Remove is gone - it could never be pressed here.
    } else {
        const nextEp = getNextUnwatchedEpisode(currentItem);
        const nextLabel = nextEp ? `S${nextEp.season} E${nextEp.number}` : 'Up to date';
        const prog = getTVProgress(currentItem);
        const hasUnwatched = (currentItem.episodes || []).some(ep => !ep.watched);

        actionsHTML = `
            <div class="modal-actions-row movie-actions-grid">
                <button class="action-button primary" onclick="markNextEpisodeWatched('${currentItem.id}')">
                    Next: ${nextLabel}
                </button>
                <button class="action-button trailer" onclick="playTrailer(${currentItem.tmdbId}, 'tv')" hidden>
                    <svg class="icon icon-small trailer-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg><span>Trailer</span>
                </button>
                <button class="action-button danger" onclick="removeCurrentItem()">
                    Remove
                </button>
            </div>
            <div class="modal-actions-row" style="grid-template-columns: 1fr; margin-top: 10px;">
                <button class="action-button ${currentItem.isStopped ? 'primary' : 'warning'}" onclick="toggleStopWatching('${currentItem.id}')">
                    ${currentItem.isStopped ? 'Resume show' : 'Stop watching'}
                </button>
            </div>
            ${hasUnwatched ? `
                <div style="margin-top: 10px;">
                    <button class="action-button" style="width: 100%;" onclick="markAllReleasedEpisodesWatched()">
                        Mark all episodes watched
                    </button>
                </div>
            ` : ''}
        `;
    }

    document.getElementById("modalActions").innerHTML = actionsHTML;

    try { renderTitleCast(currentItem); } catch (e) { console.warn("Cast:", e); }
    try { renderTitleSimilar(currentItem); } catch (e) { console.warn("Similar:", e); }
    try { renderTitleReviews(currentItem); } catch (e) { console.warn("Reviews:", e); }
    // v1.0.7 (Hanu): no Details section on show and film pages.
    try { const f = document.getElementById("modalFacts"); if (f) { f.innerHTML = ""; f.hidden = true; } } catch (e) {}
    try { prepTitleTrailer(currentItem); } catch (e) {}

    const episodesContainer = document.getElementById("modalEpisodes");
    if (currentItem.type === 'movie') {
        episodesContainer.innerHTML = '';
    } else {
        renderEpisodesList(episodesContainer);
    }
}

function renderEpisodesList(container) {
    const shouldScrollToNext = scrollToNextEpisodeOnRender;
    scrollToNextEpisodeOnRender = false;

    if (currentItem.episodesLoading) {
        setInnerHTMLIfChanged(container, skeletonEpisodes(5));
        return;
    }

    if (!currentItem.episodes || currentItem.episodes.length === 0) {
        setInnerHTMLIfChanged(container, emptyState("No episodes yet", "TMDB doesn't list any episodes for this show yet.", null, 'tv'));
        return;
    }

    const seasons = [...new Set(currentItem.episodes.map(ep => ep.season))].sort((a, b) => a - b);
    
    if (!seasons.includes(selectedSeason) && seasons.length > 0) {
        selectedSeason = seasons[0];
    }

    const seasonEpisodes = currentItem.episodes.filter(ep => ep.season === selectedSeason);
    const nextEp = getNextUnwatchedEpisode(currentItem);
    const seasonReleasedEpisodes = seasonEpisodes.filter(ep => isReleased(ep.releaseDate));
    const seasonFullyWatched = seasonReleasedEpisodes.length > 0 && seasonReleasedEpisodes.every(ep => ep.watched);
    const showSeasonRewatchButton = isCurrentItemInLibrary();

    let html = `
        <div class="season-selector-wrapper">
            <div class="season-selector">
                ${seasons.map(s => `
                    <button class="season-button ${s === selectedSeason ? 'active' : ''}" 
                            onmousedown="startSeasonPress(${s})" 
                            onmouseup="endSeasonPress()" 
                            onmouseleave="endSeasonPress()"
                            ontouchstart="startSeasonPress(${s}, event)" 
                            ontouchmove="moveSeasonPress(event)"
                            ontouchend="endSeasonPress()" 
                            ontouchcancel="endSeasonPress()"
                            onclick="handleSeasonClick(event, ${s})">
                        Season ${s}
                    </button>
                `).join("")}
            </div>
        </div>
        ${showSeasonRewatchButton && seasonFullyWatched ? `
        <div class="season-bar">
            <button class="season-rewatch-pill" type="button" onclick="openSeasonRewatchPopup(${selectedSeason})">
                ${rewatchIconSVG()}<span>Rewatch season</span>
            </button>
        </div>` : ''}
        <div class="episodes-list">
            ${seasonEpisodes.map(ep => {
                const hasStill = ep.still && ep.still.trim() !== "";
                const isFuture = !isReleased(ep.releaseDate);
                // A future episode shows when it's due instead of a
                // Watched/Unwatched state - it can't be either yet.
                const watchedText = isFuture ? getCountdown(ep.releaseDate) : (ep.watched ? "Watched" : "Unwatched");
                const watchedColor = isFuture ? "var(--text-muted)" : (ep.watched ? "var(--success)" : "var(--danger)");
                const isUpNext = nextEp && nextEp.id === ep.id;

                return `
                    <div class="episode ${isUpNext ? 'episode-up-next' : ''} ${isFuture ? 'episode-future' : ''}" data-ep-id="${ep.id}" onclick="openEpisodeDetails('${ep.id}')">
                        <div class="episode-main">
                            <div class="episode-left">
                                ${hasStill ? `
                                    <img src="${tmdbThumb(ep.still, 'w300')}" class="episode-still" alt="${escapeHTML(ep.title)}" loading="lazy" decoding="async">
                                ` : `
                                    <div class="episode-still" style="display:flex; align-items:center; justify-content:center; font-size:9px; color:var(--text-muted); text-align:center;">S${ep.season}E${ep.number}</div>
                                `}
                                <div class="episode-info">
                                    <div class="episode-title">E${ep.number} • ${escapeHTML(ep.title)}</div>
                                    <div class="episode-overview">${escapeHTML(ep.overview)}</div>
                                    <div class="episode-meta">
                                        ${ep.runtime ? `${ep.runtime} &bull; ` : ''}<span style="color: ${watchedColor}; font-weight:700;">${watchedText}</span>${(ep.watched && !isFuture) ? ` &bull; <span class="rewatch-count-tap" onclick="event.stopPropagation(); openRewatchPopup('${ep.id}')">${ep.rewatchCount ? `Rewatched \u00d7${ep.rewatchCount}` : 'Add a rewatch'}</span>` : ''}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                `;
            }).join("")}
        </div>
    `;
    setInnerHTMLIfChanged(container, html);

    // Keep the currently selected season visible after the episode list re-renders.
    // This runs after the DOM has been updated so the active season button can
    // be scrolled into view without affecting the press-and-hold functionality.
    requestAnimationFrame(() => {
        const seasonSelector = container.querySelector('.season-selector');
        const activeSeasonButton = container.querySelector('.season-button.active');

        // v1.0.4: only when the season (or show) changes, and only the row
        // itself, sideways - scrollIntoView also nudged the whole window
        // and re-ran on every refresh, which made the season row move.
        const seasonKey = `${currentItem && currentItem.id}:${selectedSeason}`;
        if (seasonSelector && activeSeasonButton && seasonKey !== lastSeasonScrollKey) {
            const firstForShow = !lastSeasonScrollKey || lastSeasonScrollKey.split(':')[0] !== String(currentItem && currentItem.id);
            lastSeasonScrollKey = seasonKey;
            const sr = seasonSelector.getBoundingClientRect(), br = activeSeasonButton.getBoundingClientRect();
            const target = seasonSelector.scrollLeft + (br.left - sr.left) - (sr.width - br.width) / 2;
            const left = Math.max(0, Math.min(target, seasonSelector.scrollWidth - seasonSelector.clientWidth));
            if (Math.abs(seasonSelector.scrollLeft - left) > 2) {
                seasonSelector.scrollTo({ left, behavior: firstForShow ? 'auto' : 'smooth' });
            }
        }

        // On a fresh modal open, also jump straight to the up-next episode
        // row so the user doesn't have to hunt for it in a long list.
        if (shouldScrollToNext) {
            const upNextRow = nextEp ? container.querySelector(`[data-ep-id="${nextEp.id}"]`) : null;
            if (upNextRow) {
                // Waits until the show page has finished growing out of its poster.
                // v1.0.28: checked a moment later too, because the list can be
                // drawn just before the page starts to grow.
                const go = () => {
                    const wait = (window.nvGrowUntil || 0) - Date.now();
                    if (wait > 0) return setTimeout(go, wait);
                    if (upNextRow.isConnected) upNextRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
                };
                setTimeout(go, 40);
            }
        }
    });
}

/* =========================================================
   SEASON PRESS-AND-HOLD FUNCTIONALITY
========================================================= */
let seasonPressTimer = null;
let lastSeasonScrollKey = null;
let isLongPress = false;
let seasonPressStartX = 0;
let seasonPressStartY = 0;

function startSeasonPress(seasonNumber, event) {
    isLongPress = false;
    const touch = event && event.touches && event.touches[0];
    seasonPressStartX = touch ? touch.clientX : 0;
    seasonPressStartY = touch ? touch.clientY : 0;
    seasonPressTimer = setTimeout(() => {
        isLongPress = true;
        toggleEntireSeasonWatched(seasonNumber);
        if (navigator.vibrate) navigator.vibrate(50);
    }, 600);
}

// The season strip scrolls horizontally - without this, swiping between
// seasons with a finger that lingers 600ms (easy to do mid-swipe) could
// fire "mark whole season watched" instead of just switching seasons.
// Same fix, same reasoning as movePosterPress() above.
function moveSeasonPress(event) {
    if (!seasonPressTimer) return;
    const touch = event && event.touches && event.touches[0];
    if (!touch) return;
    const dx = touch.clientX - seasonPressStartX;
    const dy = touch.clientY - seasonPressStartY;
    if (Math.hypot(dx, dy) > POSTER_PRESS_MOVE_THRESHOLD) {
        endSeasonPress();
    }
}

function endSeasonPress() {
    if (seasonPressTimer) {
        clearTimeout(seasonPressTimer);
        seasonPressTimer = null;
    }
}

function handleSeasonClick(event, seasonNumber) {
    if (isLongPress) {
        event.preventDefault();
        event.stopPropagation();
        isLongPress = false;
        return;
    }
    selectedSeason = seasonNumber;
    updateModalContent();
}

/* =========================================================
   CHANGE POSTER / BACKDROP
   Long-pressing a poster (Library grid) opens a picker of every
   poster/backdrop TMDB has for that title - same 600ms long-press
   pattern as the season selector above, including the click-suppression
   so the long-press doesn't also open the details modal underneath it.

   Movement cancellation: the original version only ever cleared the
   timer on touchend/touchcancel/mouseup - never on movement - so
   scrolling the library with a finger that lingered on a poster for
   600ms (easy to do mid-scroll, especially right as a scroll gesture
   starts or during momentum) would pop the picker open in the middle of
   scrolling. movePosterPress() now cancels the pending long-press the
   moment the touch moves more than a few pixels from where it started,
   the same "was this actually a hold, or a drag/scroll" distinction the
   nav bar's drag-to-switch gesture already makes (see DRAG_THRESHOLD).
========================================================= */
let posterPressTimer = null;
let isPosterLongPress = false;
let posterPressStartX = 0;
let posterPressStartY = 0;
const POSTER_PRESS_MOVE_THRESHOLD = 10;

function startPosterPress(itemId, type, event) {
    isPosterLongPress = false;
    const touch = event && event.touches && event.touches[0];
    posterPressStartX = touch ? touch.clientX : 0;
    posterPressStartY = touch ? touch.clientY : 0;
    posterPressTimer = setTimeout(() => {
        isPosterLongPress = true;
        if (navigator.vibrate) navigator.vibrate(50);
        openChangePosterPicker(itemId, type);
    }, 600);
}

function movePosterPress(event) {
    if (!posterPressTimer) return;
    const touch = event && event.touches && event.touches[0];
    if (!touch) return;
    const dx = touch.clientX - posterPressStartX;
    const dy = touch.clientY - posterPressStartY;
    if (Math.hypot(dx, dy) > POSTER_PRESS_MOVE_THRESHOLD) {
        endPosterPress();
    }
}

function endPosterPress() {
    if (posterPressTimer) {
        clearTimeout(posterPressTimer);
        posterPressTimer = null;
    }
}

// Wraps the card's normal tap-to-open behavior so a long-press (which
// already opened the picker above) doesn't also open the details modal
// underneath it.
function handleCardClick(event, itemId) {
    if (isPosterLongPress) {
        event.preventDefault();
        event.stopPropagation();
        isPosterLongPress = false;
        return;
    }
    openDetails(itemId);
}

// TMDB keeps a whole gallery of posters/backdrops per title (different
// languages, fan-submitted alternates, different crops) beyond the one
// "primary" image the app shows by default. include_image_language pulls
// in the language-neutral and English-labeled sets, which covers the vast
// majority of what's actually available without fetching every language.
// Thumb sizes are only for the picker grid itself - each cell only ever
// renders at ~110px (poster, 3-col) or ~170px (backdrop, 2-col), so pulling
// full w500/w780 images for every candidate was shipping far more pixels
// than the grid could ever show and made the picker feel slow to fill in.
// `full` stays at the original, higher-res size and is what actually gets
// saved onto the item / shown everywhere else in the app once picked.
async function fetchItemImages(tmdbId, type) {
    try {
        const endpoint = type === 'movie'
            ? `https://api.themoviedb.org/3/movie/${tmdbId}/images?api_key=${TMDB_API_KEY}&include_image_language=en,null`
            : `https://api.themoviedb.org/3/tv/${tmdbId}/images?api_key=${TMDB_API_KEY}&include_image_language=en,null`;
        const res = await fetch(endpoint);
        const data = await res.json();

        if (!res.ok) {
            console.warn(`TMDB images request failed (${res.status}):`, data?.status_message || data);
            return { posters: [], backdrops: [], failed: true };
        }

        return {
            posters: (data.posters || []).map(img => ({
                thumb: `https://image.tmdb.org/t/p/w185${img.file_path}`,
                full: `https://image.tmdb.org/t/p/w500${img.file_path}`
            })),
            backdrops: (data.backdrops || []).map(img => ({
                thumb: `https://image.tmdb.org/t/p/w300${img.file_path}`,
                full: `https://image.tmdb.org/t/p/w780${img.file_path}`
            })),
            failed: false
        };
    } catch (err) {
        console.error("Failed to fetch alternate images:", err);
        return { posters: [], backdrops: [], failed: true };
    }
}

let posterPickerItemId = null;
let posterPickerType = null;
let posterPickerTab = 'poster';
let posterPickerImages = { posters: [], backdrops: [] };
// Picking an image no longer saves+closes immediately - it just updates
// these two pending values so the person can switch to the other tab and
// pick a backdrop too before anything is written. Whatever's still pending
// (unset = "no change from what's already saved") is applied together when
// they tap Done, so one visit to the picker can update both.
let pendingPosterUrl = null;
let pendingBackdropUrl = null;
// Whether the person actually tapped an image in this session, separate
// from pendingPosterUrl/pendingBackdropUrl's value. Without this, tapping
// the image that's already the current poster/backdrop (e.g. to "lock it
// in" against future auto-updates) compared equal to the existing value
// and silently did nothing - customPoster/customBackdrop never got set.
let posterPicked = false;
let backdropPicked = false;

async function openChangePosterPicker(itemId, type) {
    const item = getItem(itemId);
    if (!item || !item.tmdbId) return;

    posterPickerItemId = itemId;
    posterPickerType = type;
    const ppKicker = document.getElementById('posterPickerKicker');
    if (ppKicker) ppKicker.textContent = item.title || '';
    posterPickerTab = 'poster';
    pendingPosterUrl = item.poster || null;
    pendingBackdropUrl = item.backdrop || null;
    posterPicked = false;
    backdropPicked = false;

    document.getElementById("posterPickerTabPoster").classList.add("active");
    document.getElementById("posterPickerTabBackdrop").classList.remove("active");

    const grid = document.getElementById("posterPickerGrid");
    grid.className = "poster-picker-grid";
    grid.innerHTML = skeletonGrid();
    const posterModal = document.getElementById("posterPickerModal");
    if (!posterModal.classList.contains("open")) {
        posterModal.classList.add("open");
        lockBodyScroll("posterPickerModal");
    }

    posterPickerImages = await fetchItemImages(item.tmdbId, type);

    // The picker could still be open for this same item when the fetch
    // resolves, or the person could have already closed it / long-pressed
    // a different card in the meantime - only render if it's still relevant.
    if (posterPickerItemId === itemId) {
        renderPosterPickerGrid();
    }
}

function setPosterPickerTab(tab) {
    posterPickerTab = tab;
    document.getElementById("posterPickerTabPoster").classList.toggle("active", tab === 'poster');
    document.getElementById("posterPickerTabBackdrop").classList.toggle("active", tab === 'backdrop');
    renderPosterPickerGrid();
}

function renderPosterPickerGrid() {
    const grid = document.getElementById("posterPickerGrid");
    const item = getItem(posterPickerItemId);
    if (!grid || !item) return;

    const images = posterPickerTab === 'poster' ? posterPickerImages.posters : posterPickerImages.backdrops;
    const currentUrl = posterPickerTab === 'poster' ? pendingPosterUrl : pendingBackdropUrl;

    grid.className = `poster-picker-grid ${posterPickerTab === 'backdrop' ? 'backdrop-mode' : 'poster-mode'}`;

    if (!images.length) {
        grid.innerHTML = posterPickerImages.failed
            ? emptyState("Couldn't load pictures", "TMDB didn't answer. Check your connection and try again.", null, 'search')
            : emptyState("No other pictures", `TMDB doesn't have any other ${posterPickerTab}s for this title.`, null, 'image');
        return;
    }

    grid.innerHTML = images.map(img => `
        <div class="poster-picker-item ${img.full === currentUrl ? 'selected' : ''}" onclick="selectPickerImage('${img.full}')">
            <img src="${img.thumb}" loading="lazy" decoding="async" alt="">
        </div>
    `).join("");
}

// Just records the choice and re-renders the grid to move the selection
// highlight - it deliberately does not save or close, so the person can
// switch tabs (Poster <-> Backdrop) and pick the other one too before
// anything is written. See confirmPosterPickerChanges() for the actual save.
function selectPickerImage(url) {
    if (posterPickerTab === 'poster') {
        pendingPosterUrl = url;
        posterPicked = true;
    } else {
        pendingBackdropUrl = url;
        backdropPicked = true;
    }
    renderPosterPickerGrid();
}

async function confirmPosterPickerChanges() {
    const item = getItem(posterPickerItemId);
    if (!item) {
        closePosterPicker();
        return;
    }

    // posterPicked/backdropPicked (not just a URL comparison) is what
    // decides whether there's anything to save - see the flag declarations
    // above for why: tapping the already-current image needs to count as
    // "lock this one in" even though the URL itself didn't change.
    const posterChanged = pendingPosterUrl && posterPicked;
    const backdropChanged = pendingBackdropUrl && backdropPicked;

    if (!posterChanged && !backdropChanged) {
        closePosterPicker();
        return;
    }

    // Keep the previous values on hand so a failed save can be rolled back
    // locally rather than leaving the in-memory item out of sync with what
    // actually made it to Firestore.
    const previousPoster = item.poster;
    const previousCustomPoster = item.customPoster;
    const previousBackdrop = item.backdrop;
    const previousCustomBackdrop = item.customBackdrop;

    if (posterChanged) {
        item.poster = pendingPosterUrl;
        item.customPoster = true;
    }
    if (backdropChanged) {
        item.backdrop = pendingBackdropUrl;
        item.customBackdrop = true;
    }

    const saved = await saveItem(item);

    if (!saved) {
        // Roll back the in-memory change so the app doesn't show a poster/
        // backdrop it never actually managed to save, then say so honestly
        // instead of the unconditional "updated" toast this used to show
        // regardless of whether the Firestore write succeeded.
        item.poster = previousPoster;
        item.customPoster = previousCustomPoster;
        item.backdrop = previousBackdrop;
        item.customBackdrop = previousCustomBackdrop;
        closePosterPicker();
        showErrorToast("Couldn't save - check your connection and try again.");
        return;
    }

    refreshActivePage();
    if (currentItem && currentItem.id === item.id) updateModalContent();
    closePosterPicker();

    const message = posterChanged && backdropChanged
        ? "Poster and backdrop updated."
        : `${posterChanged ? "Poster" : "Backdrop"} updated.`;
    showToast(message, "success");
}

function closePosterPicker() {
    document.getElementById("posterPickerModal").classList.remove("open");
    unlockBodyScroll("posterPickerModal");
    posterPickerItemId = null;
    pendingPosterUrl = null;
    pendingBackdropUrl = null;
}

function closePosterPickerOutside(event) {
    if (event.target.id === "posterPickerModal") closePosterPicker();
}

// Every place in the app that flips an episode's watched state goes through
// this, so the per-episode watch date stays consistent everywhere rather
// than being set inline four different ways. The show-level lastWatchedAt
// field (used by movies too) only ever reflects the single most recent
// action across a whole show, so it can't answer "when was THIS episode
// watched" - that's what this timestamp is for, and it's what a future
// yearly recap would read from.
function setEpisodeWatched(ep, watched) {
    ep.watched = watched;
    ep.watchedAt = watched ? new Date().toISOString() : null;
    if (!watched) {
        ep.rewatchCount = 0;
        ep.rewatchedAt = null;
    }
}

async function toggleEntireSeasonWatched(seasonNumber) {
    if (!currentItem || !currentItem.episodes) return;

    const seasonEps = currentItem.episodes.filter(ep => ep.season === seasonNumber);
    if (seasonEps.length === 0) return;

    const releasedEps = seasonEps.filter(ep => isReleased(ep.releaseDate));
    if (releasedEps.length === 0) {
        showErrorToast("No released episodes in this season yet.");
        return;
    }
    if (!isCurrentItemInLibrary()) {
        if (!(await nvAddCurrentToLibrary())) return;
        // The show was just added, so work on its library copy's episodes.
        return toggleEntireSeasonWatched(seasonNumber);
    }

    // Only released episodes are ever touched - unaired ones always stay unwatched.
    // Snapshot before mutating so a failed save can be rolled back instead of
    // leaving the UI showing "marked" episodes that never actually persisted.
    const previousStates = releasedEps.map(ep => ({ ep, watched: ep.watched, watchedAt: ep.watchedAt, rewatchCount: ep.rewatchCount, rewatchedAt: ep.rewatchedAt }));
    const anyUnwatched = releasedEps.some(ep => !ep.watched);
    releasedEps.forEach(ep => {
        setEpisodeWatched(ep, anyUnwatched);
    });

    const saved = await saveItem(currentItem);
    if (!saved) {
        previousStates.forEach(({ ep, watched, watchedAt, rewatchCount, rewatchedAt }) => {
            ep.watched = watched;
            ep.watchedAt = watchedAt;
            ep.rewatchCount = rewatchCount;
            ep.rewatchedAt = rewatchedAt;
        });
        showErrorToast("Couldn't save right now. Please try again.");
        return;
    }
    showToast(`Season ${seasonNumber} marked as ${anyUnwatched ? 'Watched' : 'Unwatched'}`, "success");
    updateModalContent();
    refreshActivePage();
}

// Same idea as toggleEntireSeasonWatched above, scaled to the whole show
// instead of just the selected season - only ever touches released
// episodes (unaired ones always stay unwatched), and only marks forward
// to watched (unlike the season version, this has no "unwatch everything"
// direction - a whole-show catch-up action isn't the natural place to
// also offer a whole-show un-watch). Consistent with the rest of the
// app's watch-marking actions (Next: SxEy, the season long-press), this
// acts immediately without a confirmation step, since watched status is
// always reversible per-episode afterward.
async function markAllReleasedEpisodesWatched() {
    if (!currentItem || !currentItem.episodes) return;
    // v1.0.0 (Hanu): marking something watched adds it to your library first.
    if (!isCurrentItemInLibrary() && !(await nvAddCurrentToLibrary())) return;

    const toMark = currentItem.episodes.filter(ep => !ep.watched && isReleased(ep.releaseDate));
    if (toMark.length === 0) {
        showToast("Already up to date.", "success");
        return;
    }

    // Snapshot before mutating so a failed save can be rolled back instead of
    // leaving the UI showing episodes as "marked" when they never actually
    // persisted (same rollback pattern as toggleEntireSeasonWatched above).
    const previousStates = toMark.map(ep => ({ ep, watched: ep.watched, watchedAt: ep.watchedAt, rewatchCount: ep.rewatchCount, rewatchedAt: ep.rewatchedAt }));
    toMark.forEach(ep => setEpisodeWatched(ep, true));

    const saved = await saveItem(currentItem);
    if (!saved) {
        previousStates.forEach(({ ep, watched, watchedAt, rewatchCount, rewatchedAt }) => {
            ep.watched = watched;
            ep.watchedAt = watchedAt;
            ep.rewatchCount = rewatchCount;
            ep.rewatchedAt = rewatchedAt;
        });
        showErrorToast("Couldn't save right now. Please try again.");
        return;
    }
    showToast(`Marked ${toMark.length} episode${toMark.length === 1 ? '' : 's'} watched.`, "success");
    updateModalContent();
    refreshActivePage();
}

/* =========================================================
   MODAL CONTROLS & ACTIONS
========================================================= */
// =====================================================
// CAST (v1.12.1)
// Who's in a show, film or episode, from TMDB credits. Fetched only when
// a details page opens, cached per title for the session, and drawn as a
// flat row of round photos (scrolls sideways on phones, wraps on wider
// screens). If TMDB has nobody listed, the section simply isn't shown.
// =====================================================
const castCache = new Map();
const castPending = new Map();

function castKey(kind, tmdbId, s, e) { return kind + ":" + tmdbId + (s != null ? ":" + s + ":" + e : ""); }

function fetchCast(kind, tmdbId, season, number) {
    const key = castKey(kind, tmdbId, season, number);
    if (castCache.has(key)) return Promise.resolve(castCache.get(key));
    if (castPending.has(key)) return castPending.get(key);
    let url;
    if (kind === "movie") url = `https://api.themoviedb.org/3/movie/${tmdbId}/credits?api_key=${TMDB_API_KEY}`;
    else if (kind === "tv") url = `https://api.themoviedb.org/3/tv/${tmdbId}/aggregate_credits?api_key=${TMDB_API_KEY}`;
    else url = `https://api.themoviedb.org/3/tv/${tmdbId}/season/${season}/episode/${number}/credits?api_key=${TMDB_API_KEY}`;
    const job = fetch(url).then(r => r.ok ? r.json() : null).then(data => {
        let people = [];
        let label = "cast";
        let extra = null;
        if (data) {
            if (kind === "episode") {
                const guests = (data.guest_stars || []).map(p => ({ id: p.id, name: p.name, role: p.character, photo: p.profile_path, order: p.order }));
                const regulars = (data.cast || []).map(p => ({ id: p.id, name: p.name, role: p.character, photo: p.profile_path, order: p.order }));
                // v1.0.4: the episode's cast and its guest stars as two
                // rows, so guests aren't lost at the end of a long list.
                people = regulars;
                // v1.0.5 (Hanu): the episode's directors and writers, shown
                // with the actors. One entry per person, jobs joined.
                const crewMap = new Map();
                (data.crew || []).forEach(c => {
                    const job = c.job === "Director" ? "Director"
                        : (c.department === "Writing" || /writer|screenplay|teleplay|story/i.test(c.job || "")) ? "Writer" : "";
                    if (!job || !c.name) return;
                    const hit = crewMap.get(c.id) || { id: c.id, name: c.name, photo: c.profile_path, jobs: [] };
                    if (!hit.jobs.includes(job)) hit.jobs.push(job);
                    crewMap.set(c.id, hit);
                });
                const crew = [...crewMap.values()]
                    .sort((a, b) => (b.jobs.includes("Director") ? 1 : 0) - (a.jobs.includes("Director") ? 1 : 0))
                    .map(c => ({ id: c.id, name: c.name, photo: c.photo, role: c.jobs.join(", ") }))
                    .slice(0, 10);
                const crewRow = crew.length ? { label: "directed and written by", people: crew, extra: null } : null;
                extra = { label: "guest stars", people: guests.filter(g => g.name && !regulars.some(r => r.id === g.id)).slice(0, 15), extra: crewRow };
            } else if (kind === "tv") {
                people = (data.cast || []).map(p => ({
                    id: p.id, name: p.name, photo: p.profile_path, order: p.order,
                    role: (p.roles && p.roles[0] && p.roles[0].character) || "",
                    eps: p.total_episode_count || 0
                }));
            } else {
                people = (data.cast || []).map(p => ({ id: p.id, name: p.name, role: p.character, photo: p.profile_path, order: p.order }));
            }
        }
        people = people.filter(p => p && p.name).slice(0, 15);
        const result = { label, people, extra };
        castCache.set(key, result);
        castPending.delete(key);
        return result;
    }).catch(() => { castPending.delete(key); return { label: "cast", people: [] }; });
    castPending.set(key, job);
    return job;
}

function castInitials(name) {
    return String(name || "").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase();
}

function castHTML(result) {
    if (!result) return "";
    const more = result.extra ? castHTML(result.extra) : "";
    if (!result.people.length) return more;
    const items = result.people.map(p => `
        <li class="nv-cast-person">
            <span class="nv-cast-photo">${p.photo
                ? `<img src="https://image.tmdb.org/t/p/w185${p.photo}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`
                : ""}<span class="nv-cast-initials" aria-hidden="true">${escapeHTML(castInitials(p.name))}</span></span>
            <span class="nv-cast-name">${escapeHTML(p.name)}</span>
            ${p.role ? `<span class="nv-cast-role">${escapeHTML(p.role)}</span>` : ""}
        </li>`).join("");
    return `<div class="nv-cast-label">${escapeHTML(result.label)}</div><ul class="nv-cast-list" aria-label="${escapeHTML(result.label)}">${items}</ul>${more}`;
}

function paintCast(el, key, result) {
    if (!el || el.dataset.castKey !== key) return;
    const html = castHTML(result);
    el.innerHTML = html;
    el.hidden = !html;
}

/* v1.0.5: who made it, how long it runs and where it comes from, under
   the cast-style label "details" on show and film pages. */
const factsCache = new Map();
function fetchTitleFacts(kind, tmdbId) {
    const key = `${kind}-${tmdbId}`;
    if (factsCache.has(key)) return Promise.resolve(factsCache.get(key));
    const url = kind === "movie"
        ? `https://api.themoviedb.org/3/movie/${tmdbId}?append_to_response=credits,release_dates&api_key=${TMDB_API_KEY}`
        : `https://api.themoviedb.org/3/tv/${tmdbId}?api_key=${TMDB_API_KEY}`;
    return fetch(url).then(r => r.ok ? r.json() : null).then(d => { if (d) factsCache.set(key, d); return d; }).catch(() => null);
}

function formatLength(mins) {
    mins = Math.round(mins || 0);
    if (!mins) return "";
    const h = Math.floor(mins / 60), m = mins % 60;
    if (!h) return `${m} min`;
    return m ? `${h} h ${m} min` : `${h} h`;
}

function filmAgeRating(d) {
    const entries = (d && d.release_dates && d.release_dates.results) || [];
    for (const region of [getUserRegion(), 'US']) {
        const e = entries.find(x => x.iso_3166_1 === region);
        const hit = e && (e.release_dates || []).find(r => r.certification && r.certification.trim());
        if (hit) return { cert: hit.certification.trim(), region };
    }
    return null;
}

function factsHTML(kind, d) {
    if (!d) return "";
    // v1.0.6 (Hanu: "should be better designed"): the numbers as pills,
    // the people who made it as a small row with their photos, and the
    // network and studios as logo chips you can tap to browse. Flat on
    // the page, like the rest of NovaWatch.
    const pills = [];
    const pill = (v, k) => pills.push(`<span class="nv-dt-pill"><b>${escapeHTML(String(v))}</b> ${escapeHTML(k)}</span>`);
    const groups = [];
    const people = (label, list) => {
        if (!list.length) return;
        groups.push(`<div class="nv-dt-group"><div class="nv-dt-k">${label}</div><div class="nv-dt-people">${list.map(p => `
            <span class="nv-dt-person">
                <span class="nv-dt-face">${p.profile_path ? `<img src="https://image.tmdb.org/t/p/w185${p.profile_path}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ""}<span aria-hidden="true">${escapeHTML(castInitials(p.name))}</span></span>
                <span class="nv-dt-pname">${escapeHTML(p.name)}${p.role ? `<small>${escapeHTML(p.role)}</small>` : ""}</span>
            </span>`).join("")}</div></div>`);
    };
    const chips = (label, list, k) => {
        if (!list.length) return;
        groups.push(`<div class="nv-dt-group"><div class="nv-dt-k">${label}</div><div class="nv-dt-chips">${list.map(x => `
            <button class="nv-dt-chip${x.logo_path ? " has-logo" : ""}" type="button" data-name="${escapeHTML(x.name)}" onclick="browseFromDetails('${k}', '${x.id}', this.dataset.name)" aria-label="Browse ${escapeHTML(x.name)}">${x.logo_path
                ? `<img src="https://image.tmdb.org/t/p/w154${x.logo_path}" alt="${escapeHTML(x.name)}" loading="lazy" decoding="async" onerror="this.parentElement.classList.remove('has-logo'); this.replaceWith(document.createTextNode(this.alt))">`
                : escapeHTML(x.name)}</button>`).join("")}</div></div>`);
    };
    if (kind === "movie") {
        if (d.runtime) pill(formatLength(d.runtime), "long");
        const age = filmAgeRating(d);
        if (age) pill(age.cert, age.region !== getUserRegion() ? `age rating in ${REGION_NAMES[age.region] || age.region}` : "age rating");
        const crew = (d.credits && d.credits.crew) || [];
        const map = new Map();
        crew.forEach(c => {
            const job = c.job === "Director" ? "Director" : (c.job === "Screenplay" || c.job === "Writer") ? "Writer" : "";
            if (!job) return;
            const hit = map.get(c.id) || { id: c.id, name: c.name, profile_path: c.profile_path, jobs: [] };
            if (!hit.jobs.includes(job)) hit.jobs.push(job);
            map.set(c.id, hit);
        });
        const makers = [...map.values()].sort((a, b) => (b.jobs.includes("Director") ? 1 : 0) - (a.jobs.includes("Director") ? 1 : 0))
            .slice(0, 4).map(m => ({ ...m, role: m.jobs.join(", ") }));
        people("Made by", makers);
        chips((d.production_companies || []).length > 1 ? "Studios" : "Studio", (d.production_companies || []).slice(0, 3), "studio");
    } else {
        const runs = (d.episode_run_time || []).filter(Boolean);
        const epLen = runs.length ? Math.round(runs.reduce((a, b) => a + b, 0) / runs.length)
            : (d.last_episode_to_air && d.last_episode_to_air.runtime) || 0;
        const eps = d.number_of_episodes || 0;
        if (d.number_of_seasons) pill(d.number_of_seasons, d.number_of_seasons === 1 ? "season" : "seasons");
        if (eps) pill(eps, eps === 1 ? "episode" : "episodes");
        if (epLen) pill(formatLength(epLen), "per episode");
        if (epLen && eps) pill(`${formatLength(epLen * eps).replace(/ \d+ min$/, "")}`, "to watch it all");
        people("Created by", (d.created_by || []).slice(0, 4));
        chips((d.networks || []).length > 1 ? "Networks" : "Network", (d.networks || []).slice(0, 3), "network");
        chips((d.production_companies || []).length > 1 ? "Studios" : "Studio", (d.production_companies || []).slice(0, 3), "studio");
    }
    if (!pills.length && !groups.length) return "";
    return `<div class="nv-cast-label">details</div>${pills.length ? `<div class="nv-dt-pills">${pills.join("")}</div>` : ""}${groups.join("")}`;
}

function renderTitleFacts(item) {
    const el = document.getElementById("modalFacts");
    if (!el) return;
    if (!item || !item.tmdbId) { el.innerHTML = ""; el.hidden = true; el.dataset.key = ""; return; }
    const kind = item.type === "movie" ? "movie" : "tv";
    const key = `${kind}-${item.tmdbId}`;
    if (el.dataset.key === key && el.innerHTML) return;
    el.dataset.key = key;
    const paint = d => { if (el.dataset.key !== key) return; const html = factsHTML(kind, d); el.innerHTML = html; el.hidden = !html; };
    if (factsCache.has(key)) { paint(factsCache.get(key)); return; }
    el.innerHTML = ""; el.hidden = true;
    fetchTitleFacts(kind, item.tmdbId).then(paint);
}

function renderTitleCast(item) {
    const el = document.getElementById("modalCast");
    if (!el) return;
    if (!item || !item.tmdbId) { el.innerHTML = ""; el.hidden = true; el.dataset.castKey = ""; return; }
    const kind = item.type === "movie" ? "movie" : "tv";
    const key = castKey(kind, item.tmdbId);
    if (el.dataset.castKey === key && el.innerHTML) return;
    el.dataset.castKey = key;
    if (castCache.has(key)) { paintCast(el, key, castCache.get(key)); return; }
    // v1.0.23: a cast-shaped skeleton while TMDB answers.
    el.innerHTML = skeletonCast(); el.hidden = false;
    fetchCast(kind, item.tmdbId).then(r => paintCast(el, key, r));
}

// =====================================================
// SIMILAR TITLES AND REVIEWS (v1.0.22, Hanu)
// Under every show and film: titles TMDB recommends for people who liked
// this one (falling back to its "similar" list), in the same poster grid as
// Library and Explore, and written reviews from TMDB users as flat rows.
// Both are fetched when the page opens and cached for the session; a
// section with nothing in it isn't shown.
// =====================================================
const similarCache = new Map();
const reviewsCache = new Map();
function fetchSimilarTitles(kind, tmdbId) {
    const key = `${kind}-${tmdbId}`;
    if (similarCache.has(key)) return Promise.resolve(similarCache.get(key));
    const clean = list => (list || []).filter(x => x && x.poster_path && x.id !== tmdbId).map(x => ({ ...x, media_type: kind }));
    return tmdbJSON(`${kind}/${tmdbId}/recommendations?language=en-US&page=1`)
        .then(d => clean(d && d.results))
        .then(list => list.length >= 6 ? list : tmdbJSON(`${kind}/${tmdbId}/similar?language=en-US&page=1`).then(d => {
            const seen = new Set(list.map(x => x.id));
            return list.concat(clean(d && d.results).filter(x => !seen.has(x.id)));
        }).catch(() => list))
        .then(list => { similarCache.set(key, list); return list; })
        .catch(() => []);
}
function renderTitleSimilar(item) {
    const el = document.getElementById("modalSimilar");
    if (!el) return;
    if (!item || !item.tmdbId) { el.innerHTML = ""; el.hidden = true; el.dataset.key = ""; return; }
    const kind = item.type === "movie" ? "movie" : "tv";
    const key = `${kind}-${item.tmdbId}`;
    if (el.dataset.key === key && el.innerHTML) return;
    el.dataset.key = key;
    if (similarCache.has(key)) { el.innerHTML = ""; el.hidden = true; }
    else { el.innerHTML = skeletonSimilar(); el.hidden = false; }
    fetchSimilarTitles(kind, item.tmdbId).then(list => {
        if (el.dataset.key !== key) return;
        // Whole rows only: 9 (3 a row) on phones, 10 (5 a row) on computers.
        const shown = (list || []).slice(0, libraryGroupLimit());
        if (!shown.length) { el.innerHTML = ""; el.hidden = true; return; }
        el.innerHTML = `<div class="nv-cast-label">similar titles</div><div class="ex-grid nv-similar-grid" role="list">${shown.map(exploreTileHTML).join("")}</div>`;
        el.hidden = false;
        // Opening one of them shows its page from the top.
        el.onclick = () => setTimeout(() => { const sh = document.querySelector("#detailsModal .modal-sheet"); if (sh) sh.scrollTop = 0; }, 350);
    });
}
function fetchTitleReviews(kind, tmdbId) {
    const key = `${kind}-${tmdbId}`;
    if (reviewsCache.has(key)) return Promise.resolve(reviewsCache.get(key));
    return tmdbJSON(`${kind}/${tmdbId}/reviews?language=en-US&page=1`)
        .then(d => {
            const list = ((d && d.results) || []).filter(r => r && r.content && r.content.trim())
                .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
            const out = { list, total: (d && d.total_results) || list.length };
            reviewsCache.set(key, out);
            return out;
        })
        .catch(() => ({ list: [], total: 0 }));
}
function reviewTextHTML(text) {
    // Plain text only: markdown marks and HTML tags are stripped, links stay as words.
    const plain = String(text || "")
        .replace(/<[^>]*>/g, " ")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[*_~`#>]+/g, "")
        .replace(/\r/g, "")
        .replace(/[ \t]*\n[\s]*/g, "\n")
        .trim();
    return escapeHTML(plain).replace(/\n/g, "<br>");
}
function reviewRowHTML(r, i) {
    const name = (r.author_details && (r.author_details.name || r.author_details.username)) || r.author || "TMDB user";
    const rating = r.author_details && typeof r.author_details.rating === "number" ? r.author_details.rating : null;
    const d = new Date(r.created_at || r.updated_at || "");
    const when = isNaN(d) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
    const meta = [rating != null ? `${rating % 1 ? rating.toFixed(1) : rating}/10` : "", when].filter(Boolean).join(" · ");
    return `<div class="nv-review" data-i="${i}">
        <span class="nv-review-av" aria-hidden="true">${escapeHTML(castInitials(name))}</span>
        <div class="nv-review-main">
            <div class="nv-review-head"><b>${escapeHTML(name)}</b>${meta ? `<span>${escapeHTML(meta)}</span>` : ""}</div>
            <p class="nv-review-text">${reviewTextHTML(r.content)}</p>
            <button class="nv-review-more" type="button" onclick="toggleReviewText(this)">Read more</button>
        </div>
    </div>`;
}
function toggleReviewText(btn) {
    const row = btn.closest(".nv-review");
    if (!row) return;
    const open = row.classList.toggle("is-open");
    btn.textContent = open ? "Show less" : "Read more";
}
function markLongReviews(el) {
    el.querySelectorAll(".nv-review").forEach(row => {
        const p = row.querySelector(".nv-review-text");
        const long = p && p.scrollHeight > p.clientHeight + 2;
        row.classList.toggle("is-long", !!long || row.classList.contains("is-open"));
    });
}
function renderTitleReviews(item, showAll) {
    const el = document.getElementById("modalReviews");
    if (!el) return;
    if (!item || !item.tmdbId) { el.innerHTML = ""; el.hidden = true; el.dataset.key = ""; return; }
    const kind = item.type === "movie" ? "movie" : "tv";
    const key = `${kind}-${item.tmdbId}`;
    if (!showAll && el.dataset.key === key && el.innerHTML) return;
    el.dataset.key = key;
    if (!showAll) {
        if (reviewsCache.has(key)) { el.innerHTML = ""; el.hidden = true; }
        else { el.innerHTML = skeletonReviews(); el.hidden = false; }
    }
    fetchTitleReviews(kind, item.tmdbId).then(({ list, total }) => {
        if (el.dataset.key !== key) return;
        if (!list.length) { el.innerHTML = ""; el.hidden = true; return; }
        const shown = showAll ? list : list.slice(0, 3);
        const count = list.length;
        el.innerHTML = `<div class="nv-cast-label">reviews <em>${count}</em></div>
            <div class="nv-review-list">${shown.map(reviewRowHTML).join("")}</div>
            ${!showAll && list.length > 3 ? `<button class="home-un-btn nv-reviews-all" type="button" onclick="renderTitleReviews(currentItem, true)">Show all ${list.length} reviews</button>` : ""}
            <p class="nv-reviews-src">Reviews by TMDB users.</p>`;
        el.hidden = false;
        requestAnimationFrame(() => markLongReviews(el));
    });
}

function renderEpisodeCast(item, ep) {
    const el = document.getElementById("episodeModalCast");
    if (!el) return;
    if (!item || !item.tmdbId || !ep) { el.innerHTML = ""; el.hidden = true; return; }
    const key = castKey("episode", item.tmdbId, ep.season, ep.number);
    el.dataset.castKey = key;
    if (castCache.has(key)) { el.innerHTML = ""; el.hidden = true; }
    else { el.innerHTML = skeletonCast(); el.hidden = false; }
    fetchCast("episode", item.tmdbId, ep.season, ep.number).then(r => {
        // When TMDB lists nobody for the episode itself, show the show's
        // main cast instead of leaving the section out.
        if (r && !r.people.length && !(r.extra && r.extra.people.length)) {
            const crewRow = r.extra ? r.extra.extra : null;
            return fetchCast("tv", item.tmdbId).then(t => paintCast(el, key, t && t.people.length ? { label: "show cast", people: t.people, extra: crewRow } : r));
        }
        paintCast(el, key, r);
    });
}

function openEpisodeDetails(epId) {
    if (!currentItem || !currentItem.episodes) return;
    currentEpisode = currentItem.episodes.find(e => e.id === epId);
    if (!currentEpisode) return;
    
    const epTitle = currentEpisode.title && !/^Episode\s+\d+$/i.test(currentEpisode.title) ? currentEpisode.title : `Episode ${currentEpisode.number}`;
    document.getElementById("episodeModalTitle").textContent = epTitle;
    const kicker = document.getElementById("episodeModalKicker");
    if (kicker) kicker.textContent = `${currentItem.title || ""} \u00b7 S${currentEpisode.season} E${currentEpisode.number}`;
    
    const backdrop = document.getElementById("episodeModalBackdrop");
    if (currentEpisode.still) {
        backdrop.style.backgroundImage = `url('${currentEpisode.still}')`;
    } else {
        backdrop.style.backgroundImage = 'none';
        backdrop.style.backgroundColor = 'var(--surface-2)';
    }
    
    refreshEpisodeModalMeta();
    
    document.getElementById("episodeModalDescription").textContent = currentEpisode.overview || "No description available.";
    try { renderEpisodeCast(currentItem, currentEpisode); } catch (e) {}
    try { prepEpisodeTrailer(currentItem, currentEpisode); } catch (e) {}
    
    // A future, not-yet-released episode can't be marked watched - the
    // button instead shows when it's due, matching how the episode list
    // row itself displays it (see renderEpisodesList).
    const btn = document.getElementById("episodeWatchedToggleBtn");
    const isFuture = !isReleased(currentEpisode.releaseDate);
    if (isFuture && !currentEpisode.watched) {
        // getCountdown() returns a standalone-sentence-cased phrase ("In 3
        // days", "Next week") - de-capitalize it here since it's being
        // folded into the middle of this button's own sentence instead
        // ("Releases in 3 days", not "Releases In 3 days").
        const countdown = getCountdown(currentEpisode.releaseDate);
        btn.textContent = `Releases ${countdown.charAt(0).toLowerCase()}${countdown.slice(1)}`;
        btn.disabled = true;
    } else {
        btn.textContent = currentEpisode.watched ? "Mark as unwatched" : "Mark as watched";
        btn.disabled = false;
    }

    // Only offer the catch-up shortcut when there's actually an earlier,
    // released, unwatched episode for it to do anything useful with.
    const upToHereBtn = document.getElementById("episodeMarkUpToHereBtn");
    const hasEarlierUnwatched = currentItem.episodes.some(ep => {
        if (ep.watched || !isReleased(ep.releaseDate)) return false;
        return ep.season < currentEpisode.season || (ep.season === currentEpisode.season && ep.number <= currentEpisode.number);
    });
    upToHereBtn.style.display = hasEarlierUnwatched ? "flex" : "none";

    const episodeModal = document.getElementById("episodeDetailsModal");
    if (episodeModal.classList.contains("open")) return;
    episodeModal.classList.add("open");
    lockBodyScroll("episodeDetailsModal");
}

// Rebuilds just the episode modal's meta line (season/runtime/date and the
// tappable rewatch indicator). Split out from openEpisodeDetails so the
// rewatch popup can refresh the count behind it without re-running the
// full open sequence - calling openEpisodeDetails again there was calling
// lockBodyScroll() an extra, unmatched time per tap (openEpisodeDetails
// always locks once), so a few taps of Add/Remove Rewatch would leave the
// body scroll permanently locked after closing everything.
// v1.0.0 run-through: a "•" never ends a line on its own - each one stays
// with the item after it, so a line that wraps starts with the item.
function nvGlueMeta(el) {
    if (!el) return;
    [...el.children].forEach(sp => {
        if (sp.tagName !== "SPAN" || sp.textContent.trim() !== "•" || !sp.nextElementSibling) return;
        const pair = document.createElement("span");
        pair.className = "nv-meta-pair";
        sp.parentNode.insertBefore(pair, sp);
        const next = sp.nextElementSibling;
        pair.appendChild(sp); pair.appendChild(next);
    });
    nvMetaLineStarts(el);
    requestAnimationFrame(() => nvMetaLineStarts(el));
}
// ...and a dot that would start a new line is hidden.
function nvMetaLineStarts(el) {
    if (!el || !el.isConnected) return;
    let prevTop = null;
    [...el.children].forEach(c => {
        if (c.classList.contains("nv-meta-pair")) c.classList.remove("nv-line-start");
        const top = c.offsetTop;
        if (c.classList.contains("nv-meta-pair") && prevTop !== null && top > prevTop + 2) c.classList.add("nv-line-start");
        prevTop = c.offsetTop;
    });
}
window.addEventListener("resize", () => {
    ["modalMeta", "episodeModalMeta"].forEach(id => { try { nvMetaLineStarts(document.getElementById(id)); } catch (e) {} });
});

function refreshEpisodeModalMeta() {
    if (!currentEpisode) return;
    document.getElementById("episodeModalMeta").innerHTML = `
        <span>Season ${currentEpisode.season}, episode ${currentEpisode.number}</span>
        ${currentEpisode.runtime ? `<span>•</span><span>${escapeHTML(String(currentEpisode.runtime))}</span>` : ''}
        ${currentEpisode.releaseDate ? `
            <span>•</span>
            <span>${escapeHTML(formatReleaseDescription(currentEpisode.releaseDate))}</span>
        ` : ''}
        ${(currentEpisode.watched && isCurrentItemInLibrary()) ? `
            <span>•</span>
            <span class="rewatch-count-tap" onclick="event.stopPropagation(); openRewatchPopup('${currentEpisode.id}')">${currentEpisode.rewatchCount ? `Rewatched \u00d7${currentEpisode.rewatchCount}` : 'Add a rewatch'}</span>
        ` : ''}
    `;    nvGlueMeta(document.getElementById("episodeModalMeta"));
}

function closeEpisodeModal() {
    document.getElementById("episodeDetailsModal").classList.remove("open");
    unlockBodyScroll("episodeDetailsModal");
    currentEpisode = null;
}

function closeEpisodeModalOutside(event) {
    if (event.target.id === "episodeDetailsModal") closeEpisodeModal();
}

async function toggleCurrentEpisodeWatched() {
    if (!currentItem || !currentEpisode) return;
    // Defensive - the button is already disabled for this case in
    // openEpisodeDetails, this just guards any other path to this function.
    if (!currentEpisode.watched && !isReleased(currentEpisode.releaseDate)) {
        return;
    }
    // v1.0.0 (Hanu): marking something watched adds it to your library first.
    if (!isCurrentItemInLibrary() && !(await nvAddCurrentToLibrary())) return;

    // Only relevant when marking watched, not un-watching - opening S2E6
    // and marking it watched while S2E1-E5 are still unwatched is very
    // likely someone who jumped ahead (or opened a later episode first)
    // rather than someone who deliberately wants a gap in their watch
    // history. Ask once instead of silently leaving those earlier
    // episodes unwatched. Un-watching never asks this - removing a single
    // episode's watched status is always exactly what it looks like.
    if (!currentEpisode.watched) {
        const earlierUnwatched = getEarlierUnwatchedEpisodes(currentItem, currentEpisode);
        if (earlierUnwatched.length > 0) {
            openMarkPreviousEpisodesModal(earlierUnwatched.length);
            return;
        }
    }

    await commitCurrentEpisodeWatchedToggle(false);
}

// The actual mutate+save+UI-refresh for toggleCurrentEpisodeWatched -
// factored out so both the plain case above and both outcomes of the
// "mark earlier episodes too?" prompt below share one save path and one
// rollback-on-failure path, rather than three near-duplicate copies of it.
// `alsoMarkEarlier` marks every earlier unwatched released episode watched
// too, in addition to the one currently open - only ever true when marking
// watched (see the modal's own confirm handler), never when un-watching.
async function commitCurrentEpisodeWatchedToggle(alsoMarkEarlier) {
    // Guard, because this is reachable with currentEpisode already null.
    // Both callers below are buttons on the mark-previous-episodes
    // confirm dialog, and that dialog's markup lives in the DOM
    // permanently - so if the episode modal gets closed (which sets
    // currentEpisode = null) between the dialog opening and a button on
    // it being tapped, this ran on null and threw an uncaught promise
    // rejection. Every other function touching currentEpisode already
    // guards; this one, which is the one that actually mutates and saves
    // data, did not.
    if (!currentItem || !currentEpisode) return;

    const markingWatched = !currentEpisode.watched;
    const targets = [currentEpisode];
    if (alsoMarkEarlier) targets.push(...getEarlierUnwatchedEpisodes(currentItem, currentEpisode));

    // Snapshot for rollback - see toggleEntireSeasonWatched above for why.
    const previousStates = targets.map(ep => ({ ep, watched: ep.watched, watchedAt: ep.watchedAt, rewatchCount: ep.rewatchCount, rewatchedAt: ep.rewatchedAt }));
    targets.forEach(ep => setEpisodeWatched(ep, markingWatched));

    const saved = await saveItem(currentItem);
    if (!saved) {
        previousStates.forEach(({ ep, watched, watchedAt, rewatchCount, rewatchedAt }) => {
            ep.watched = watched;
            ep.watchedAt = watchedAt;
            ep.rewatchCount = rewatchCount;
            ep.rewatchedAt = rewatchedAt;
        });
        showErrorToast("Couldn't save right now. Please try again.");
        return;
    }
    if (alsoMarkEarlier) {
        showToast(`Marked ${targets.length} episodes watched.`, "success");
    }
    closeEpisodeModal();
    updateModalContent();
    refreshActivePage();
}

// Themed in-app confirmation instead of a native browser confirm() - see
// handleDeleteAccount's own comment for why native dialogs are avoided
// here (unreliable, often silently do nothing in an installed standalone
// PWA on mobile, this app's primary context).
function openMarkPreviousEpisodesModal(count) {
    const modal = document.getElementById("markPreviousEpisodesModal");
    const msgEl = document.getElementById("markPreviousEpisodesMessage");
    if (msgEl) {
        msgEl.textContent = count === 1
            ? "There's 1 earlier episode you haven't marked watched yet. Mark it watched too?"
            : `There are ${count} earlier episodes you haven't marked watched yet. Mark them watched too?`;
    }
    if (modal.classList.contains("open")) return;
    modal.classList.add("open");
    lockBodyScroll("markPreviousEpisodesModal");
}

function closeMarkPreviousEpisodesModal() {
    document.getElementById("markPreviousEpisodesModal").classList.remove("open");
    unlockBodyScroll("markPreviousEpisodesModal");
}

// Tapping outside the dialog isn't a clear "yes" or "no" - defaults to
// the smaller, less surprising action (just the one episode that was
// actually tapped), same as declining explicitly.
function closeMarkPreviousEpisodesModalOutside(event) {
    if (event.target.id === "markPreviousEpisodesModal") declineMarkPreviousEpisodes();
}

async function confirmMarkPreviousEpisodes() {
    closeMarkPreviousEpisodesModal();
    await commitCurrentEpisodeWatchedToggle(true);
}

async function declineMarkPreviousEpisodes() {
    closeMarkPreviousEpisodesModal();
    await commitCurrentEpisodeWatchedToggle(false);
}

// Marks every episode up to and including the currently open one as
// watched, for catching up in one tap instead of tapping through each
// episode individually.
async function markWatchedUpToCurrentEpisode() {
    if (!currentItem || !currentEpisode || !currentItem.episodes) return;
    // v1.0.0 (Hanu): marking something watched adds it to your library first.
    if (!isCurrentItemInLibrary() && !(await nvAddCurrentToLibrary())) return;

    let count = 0;
    const previousStates = [];
    currentItem.episodes.forEach(ep => {
        if (ep.watched || !isReleased(ep.releaseDate)) return;
        const isUpToHere = ep.season < currentEpisode.season || (ep.season === currentEpisode.season && ep.number <= currentEpisode.number);
        if (isUpToHere) {
            previousStates.push({ ep, watched: ep.watched, watchedAt: ep.watchedAt, rewatchCount: ep.rewatchCount, rewatchedAt: ep.rewatchedAt });
            setEpisodeWatched(ep, true);
            count++;
        }
    });

    if (count === 0) return;

    const saved = await saveItem(currentItem);
    if (!saved) {
        previousStates.forEach(({ ep, watched, watchedAt, rewatchCount, rewatchedAt }) => {
            ep.watched = watched;
            ep.watchedAt = watchedAt;
            ep.rewatchCount = rewatchCount;
            ep.rewatchedAt = rewatchedAt;
        });
        showErrorToast("Couldn't save right now. Please try again.");
        return;
    }
    showToast(`Marked ${count} episode${count === 1 ? '' : 's'} as watched.`, "success");
    closeEpisodeModal();
    updateModalContent();
    refreshActivePage();
}

// Search-result "preview" items (opened before the user taps "Add to library")
// carry a real tmdbId and full data, but aren't in state.library yet. Without
// this check, tapping Watch/Next/Stop on a preview would still call saveItem()
// (which only checks item.id) and silently write a partial, incomplete doc
// into the user's Firestore library — which then syncs back down as a
// "phantom" entry the user never meant to add.
//
// Matches by id OR tmdbId rather than tmdbId alone - currentItem for a real
// (non-preview) item almost always comes straight from getItem(), which
// already returns the exact state.library object, so its .id trivially
// matches. That makes id a reliable independent signal if tmdbId is ever
// missing, mismatched, or NaN on a particular item (NaN !== NaN in JS, so a
// bad tmdbId fails silently and permanently for just that one item, not
// everything - hard to spot without this fallback). A preview's id (e.g.
// "preview-tv-123") can never collide with a real library item's id, so
// this doesn't weaken the guard above.
// v1.0.24 fix: TMDB numbers films and shows separately, so a film and a
// show can share a number - both the number and the kind must match.
function sameLibTitle(a, b) {
    return !!(a && b && a.tmdbId && a.tmdbId === b.tmdbId && (a.type === 'movie') === (b.type === 'movie'));
}
// v1.0.0 (Hanu): marking an episode, a season or a movie watched no longer
// asks you to add it first - it's added to your library, then marked.
async function nvAddCurrentToLibrary() {
    if (!currentItem || !currentItem.tmdbId) return false;
    const epKey = currentEpisode ? { s: currentEpisode.season, n: currentEpisode.number } : null;
    try { await importMediaData(currentItem.tmdbId, currentItem.type); } catch (e) {}
    const added = state.library.find(x => sameLibTitle(x, currentItem));
    if (!added) { showErrorToast("Couldn't add this to your library. Please try again."); return false; }
    currentItem = added;
    if (epKey && Array.isArray(added.episodes)) {
        const ep = added.episodes.find(e => e.season === epKey.s && e.number === epKey.n);
        if (ep) currentEpisode = ep;
    }
    return true;
}

function isCurrentItemInLibrary() {
    if (!currentItem || currentItem.isPreview) return false;
    return state.library.some(s => s.id === currentItem.id || (currentItem.tmdbId && sameLibTitle(s, currentItem)));
}

// Small circular-arrows icon used on the Rewatch button, in the same
// stroke-based style as the app's other inline action icons.
function rewatchIconSVG() {
    return `<svg class="icon icon-small" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/><path d="M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>`;
}

// Rewatch Count popup - shared by movies, single episodes, and whole
// seasons. currentEpisode (when set) is the same object reference as the
// matching entry in currentItem.episodes, so mutating it and saving
// currentItem persists it - but the popup can also be opened directly from
// an episode row or the season-rewatch button without the Episode Details
// Modal being open, so episode lookups go by id/season rather than
// assuming currentEpisode is already pointing at the right one.
let rewatchPopupMode = null; // 'movie' | 'episode' | 'season'
let rewatchPopupSeasonNumber = null;

function findEpisodeById(epId) {
    if (!currentItem || !currentItem.episodes) return null;
    return currentItem.episodes.find(e => e.id === epId) || null;
}

// A season's count is the minimum rewatchCount across its released
// episodes - the number of full passes every episode in the season has
// had. Since the season-rewatch button is only enabled once every
// released episode is watched, this is well-defined whenever it's usable.
function getSeasonReleasedEpisodes(seasonNumber) {
    if (!currentItem || !currentItem.episodes) return [];
    return currentItem.episodes.filter(ep => ep.season === seasonNumber);
}

function getSeasonRewatchCount(seasonNumber) {
    const eps = getSeasonReleasedEpisodes(seasonNumber);
    if (eps.length === 0) return 0;
    return Math.min(...eps.map(ep => ep.rewatchCount || 0));
}

function openMovieRewatchPopup() {
    if (!currentItem || currentItem.type !== 'movie') return;
    if (!isCurrentItemInLibrary()) {
        showErrorToast("Add this to your library first.");
        return;
    }
    rewatchPopupMode = 'movie';
    rewatchPopupEpId = null;
    rewatchPopupSeasonNumber = null;
    document.getElementById("rewatchPopupTitle").textContent = currentItem.title;
    renderRewatchPopup();
    const modal = document.getElementById("rewatchCountModal");
    if (modal.classList.contains("open")) return;
    modal.classList.add("open");
    lockBodyScroll("rewatchCountModal");
}

function openRewatchPopup(epId) {
    const episode = findEpisodeById(epId);
    if (!episode) return;
    rewatchPopupMode = 'episode';
    rewatchPopupEpId = epId;
    rewatchPopupSeasonNumber = null;
    document.getElementById("rewatchPopupTitle").textContent = episode.title || `Episode ${episode.number}`;
    renderRewatchPopup();
    const modal = document.getElementById("rewatchCountModal");
    if (modal.classList.contains("open")) return;
    modal.classList.add("open");
    lockBodyScroll("rewatchCountModal");
}

function openSeasonRewatchPopup(seasonNumber) {
    if (!isCurrentItemInLibrary()) {
        showErrorToast("Add this to your library first.");
        return;
    }
    rewatchPopupMode = 'season';
    rewatchPopupSeasonNumber = seasonNumber;
    rewatchPopupEpId = null;
    document.getElementById("rewatchPopupTitle").textContent = `Season ${seasonNumber}`;
    renderRewatchPopup();
    const modal = document.getElementById("rewatchCountModal");
    if (modal.classList.contains("open")) return;
    modal.classList.add("open");
    lockBodyScroll("rewatchCountModal");
}

function renderRewatchPopup() {
    let count = 0;
    let canRemove = false;
    const clearBtn = document.getElementById("rewatchPopupClearBtn");
    if (rewatchPopupMode === 'movie') {
        if (!currentItem) return;
        count = currentItem.rewatchCount || 0;
        canRemove = count > 0;
        clearBtn.style.display = "none";
    } else if (rewatchPopupMode === 'episode') {
        const episode = findEpisodeById(rewatchPopupEpId);
        if (!episode) return;
        count = episode.rewatchCount || 0;
        canRemove = count > 0;
        clearBtn.style.display = "none";
    } else if (rewatchPopupMode === 'season') {
        count = getSeasonRewatchCount(rewatchPopupSeasonNumber);
        // Remove should be enabled whenever ANY episode in the season still
        // has a rewatch to take back, not just when every episode does -
        // the displayed count is the minimum across episodes (full passes
        // completed by all of them), so it can read 0 even while some
        // individual episode still has rewatches left to remove.
        canRemove = getSeasonReleasedEpisodes(rewatchPopupSeasonNumber).some(ep => (ep.rewatchCount || 0) > 0);
        clearBtn.style.display = canRemove ? "block" : "none";
    } else {
        return;
    }
    document.getElementById("rewatchPopupCount").textContent = String(count);
    const label = document.getElementById("rewatchPopupCountLabel");
    if (label) label.textContent = count === 1 ? "rewatch so far" : "rewatches so far";
    // v1.0.4: picture, what it's from, and what a rewatch adds.
    try {
        const ep = rewatchPopupMode === 'episode' ? findEpisodeById(rewatchPopupEpId) : null;
        const pic = (ep && ep.still) || (currentItem && (currentItem.backdrop || currentItem.poster)) || "";
        const art = document.getElementById("rewatchPopupArt");
        if (art) {
            const url = pic ? `url("${String(tmdbThumb(pic, 'w780')).replace(/"/g, "")}")` : "none";
            if (art.style.backgroundImage !== url) art.style.backgroundImage = url;
            art.classList.toggle("empty", !pic);
        }
        const kicker = document.getElementById("rewatchPopupKicker");
        if (kicker && currentItem) kicker.textContent = rewatchPopupMode === 'episode' && ep
            ? `${currentItem.title} · S${ep.season} E${ep.number}` : rewatchPopupMode === 'season' ? currentItem.title : "rewatch";
        const help = document.getElementById("rewatchPopupHelp");
        if (help) help.textContent = rewatchPopupMode === 'season'
            ? `Adding a rewatch counts every episode of Season ${rewatchPopupSeasonNumber} as watched once more.`
            : rewatchPopupMode === 'movie' ? "Adding a rewatch counts this movie as watched once more."
            : "Adding a rewatch counts this episode as watched once more.";
    } catch (e) {}
    const removeBtn = document.getElementById("rewatchPopupRemoveBtn");
    removeBtn.disabled = !canRemove;
    removeBtn.style.opacity = canRemove ? "1" : "0.5";
}

function closeRewatchPopup() {
    document.getElementById("rewatchCountModal").classList.remove("open");
    unlockBodyScroll("rewatchCountModal");
    rewatchPopupMode = null;
    rewatchPopupEpId = null;
    rewatchPopupSeasonNumber = null;
}

function closeRewatchPopupOutside(event) {
    if (event.target.id === "rewatchCountModal") closeRewatchPopup();
}

async function addRewatchFromPopup() {
    if (!currentItem || !isCurrentItemInLibrary()) {
        showErrorToast("Add this to your library first.");
        return;
    }
    const now = new Date().toISOString();

    let rollback;
    if (rewatchPopupMode === 'movie') {
        const prevCount = currentItem.rewatchCount;
        const prevLastWatchedAt = currentItem.lastWatchedAt;
        rollback = () => { currentItem.rewatchCount = prevCount; currentItem.lastWatchedAt = prevLastWatchedAt; };
        currentItem.rewatchCount = (currentItem.rewatchCount || 0) + 1;
        currentItem.lastWatchedAt = now;
    } else if (rewatchPopupMode === 'episode') {
        const episode = findEpisodeById(rewatchPopupEpId);
        if (!episode) return;
        const prevCount = episode.rewatchCount;
        const prevAt = episode.rewatchedAt;
        rollback = () => { episode.rewatchCount = prevCount; episode.rewatchedAt = prevAt; if (currentEpisode && currentEpisode.id === episode.id) refreshEpisodeModalMeta(); };
        episode.rewatchCount = (episode.rewatchCount || 0) + 1;
        episode.rewatchedAt = now;
        if (currentEpisode && currentEpisode.id === episode.id) refreshEpisodeModalMeta();
    } else if (rewatchPopupMode === 'season') {
        const eps = getSeasonReleasedEpisodes(rewatchPopupSeasonNumber);
        const prev = eps.map(ep => ({ ep, rewatchCount: ep.rewatchCount, rewatchedAt: ep.rewatchedAt }));
        rollback = () => prev.forEach(({ ep, rewatchCount, rewatchedAt }) => { ep.rewatchCount = rewatchCount; ep.rewatchedAt = rewatchedAt; });
        eps.forEach(ep => {
            ep.rewatchCount = (ep.rewatchCount || 0) + 1;
            ep.rewatchedAt = now;
        });
    } else {
        return;
    }

    const saved = await saveItem(currentItem);
    if (!saved) {
        rollback();
        showErrorToast("Couldn't save right now. Please try again.");
        return;
    }
    renderRewatchPopup();
    updateModalContent();
    refreshActivePage();
}

async function removeRewatchFromPopup() {
    if (!currentItem) return;

    let rollback;
    if (rewatchPopupMode === 'movie') {
        if (!currentItem.rewatchCount) return;
        const prev = currentItem.rewatchCount;
        rollback = () => { currentItem.rewatchCount = prev; };
        currentItem.rewatchCount = Math.max(0, currentItem.rewatchCount - 1);
    } else if (rewatchPopupMode === 'episode') {
        const episode = findEpisodeById(rewatchPopupEpId);
        if (!episode || !episode.rewatchCount) return;
        const prevCount = episode.rewatchCount;
        const prevAt = episode.rewatchedAt;
        rollback = () => { episode.rewatchCount = prevCount; episode.rewatchedAt = prevAt; if (currentEpisode && currentEpisode.id === episode.id) refreshEpisodeModalMeta(); };
        episode.rewatchCount = Math.max(0, episode.rewatchCount - 1);
        if (episode.rewatchCount === 0) episode.rewatchedAt = null;
        if (currentEpisode && currentEpisode.id === episode.id) refreshEpisodeModalMeta();
    } else if (rewatchPopupMode === 'season') {
        const eps = getSeasonReleasedEpisodes(rewatchPopupSeasonNumber);
        const prev = eps.map(ep => ({ ep, rewatchCount: ep.rewatchCount, rewatchedAt: ep.rewatchedAt }));
        rollback = () => prev.forEach(({ ep, rewatchCount, rewatchedAt }) => { ep.rewatchCount = rewatchCount; ep.rewatchedAt = rewatchedAt; });
        eps.forEach(ep => {
            if (!ep.rewatchCount) return;
            ep.rewatchCount = Math.max(0, ep.rewatchCount - 1);
            if (ep.rewatchCount === 0) ep.rewatchedAt = null;
        });
    } else {
        return;
    }

    const saved = await saveItem(currentItem);
    if (!saved) {
        rollback();
        showErrorToast("Couldn't save right now. Please try again.");
        return;
    }
    renderRewatchPopup();
    updateModalContent();
    refreshActivePage();
}

// Wipes rewatch data for every episode in the season at once, rather than
// stepping the count down one at a time via Remove Rewatch. Season-mode
// only - there's no equivalent for a single episode since Remove Rewatch
// already gets there in as many taps as the count requires.
async function clearSeasonRewatchesFromPopup() {
    if (!currentItem || rewatchPopupMode !== 'season') return;
    const eps = getSeasonReleasedEpisodes(rewatchPopupSeasonNumber);
    const prev = eps.map(ep => ({ ep, rewatchCount: ep.rewatchCount, rewatchedAt: ep.rewatchedAt }));
    eps.forEach(ep => {
        ep.rewatchCount = 0;
        ep.rewatchedAt = null;
    });
    const saved = await saveItem(currentItem);
    if (!saved) {
        prev.forEach(({ ep, rewatchCount, rewatchedAt }) => { ep.rewatchCount = rewatchCount; ep.rewatchedAt = rewatchedAt; });
        showErrorToast("Couldn't save right now. Please try again.");
        return;
    }
    renderRewatchPopup();
    updateModalContent();
    refreshActivePage();
}

async function toggleMovieWatched(id) {
    if (!currentItem || currentItem.type !== 'movie') return;
    if (!currentItem.watched && !isReleased(currentItem.releaseDate)) {
        showErrorToast("This movie hasn't been released yet.");
        return;
    }
    // v1.0.0 (Hanu): marking something watched adds it to your library first.
    if (!isCurrentItemInLibrary() && !(await nvAddCurrentToLibrary())) return;
    const prevWatched = currentItem.watched;
    const prevLastWatchedAt = currentItem.lastWatchedAt;
    const prevRewatchCount = currentItem.rewatchCount;
    currentItem.watched = !currentItem.watched;
    currentItem.lastWatchedAt = currentItem.watched ? new Date().toISOString() : null;
    if (!currentItem.watched) currentItem.rewatchCount = 0;
    const saved = await saveItem(currentItem);
    if (!saved) {
        currentItem.watched = prevWatched;
        currentItem.lastWatchedAt = prevLastWatchedAt;
        currentItem.rewatchCount = prevRewatchCount;
        showErrorToast("Couldn't save right now. Please try again.");
        return;
    }
    updateModalContent();
    refreshActivePage();
}

// Today as "YYYY-MM-DD" in LOCAL time - not toISOString().slice(0,10),
// which is UTC and so can name a different calendar day than the one the
// viewer is actually in. Used for the data-export filename.
function getLocalTodayISODate() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

async function markNextEpisodeWatched(id) {
    if (!currentItem || currentItem.type === 'movie') return;
    // v1.0.0 (Hanu): marking something watched adds it to your library first.
    if (!isCurrentItemInLibrary() && !(await nvAddCurrentToLibrary())) return;
    const nextEp = getNextUnwatchedEpisode(currentItem);
    if (nextEp) {
        const prevWatched = nextEp.watched;
        const prevWatchedAt = nextEp.watchedAt;
        const prevRewatchCount = nextEp.rewatchCount;
        const prevRewatchedAt = nextEp.rewatchedAt;
        setEpisodeWatched(nextEp, true);
        const saved = await saveItem(currentItem);
        if (!saved) {
            nextEp.watched = prevWatched;
            nextEp.watchedAt = prevWatchedAt;
            nextEp.rewatchCount = prevRewatchCount;
            nextEp.rewatchedAt = prevRewatchedAt;
            showErrorToast("Couldn't save right now. Please try again.");
            return;
        }
        updateModalContent();
        refreshActivePage();
    }
}

async function toggleStopWatching(id) {
    if (!currentItem) return;
    if (!isCurrentItemInLibrary()) {
        showErrorToast("Add this to your library first.");
        return;
    }
    const prevStopped = currentItem.isStopped;
    currentItem.isStopped = !currentItem.isStopped;
    const saved = await saveItem(currentItem);
    if (!saved) {
        currentItem.isStopped = prevStopped;
        showErrorToast("Couldn't save right now. Please try again.");
        return;
    }
    updateModalContent();
    refreshActivePage();
}

// Generic, id-based versions of stop-watching/remove that don't depend on
// a details modal being open with `currentItem` set - used by the Continue
// Watching left-swipe gesture, which acts on whichever card was dragged.
async function markShowStoppedById(id) {
    const item = state.library.find(i => i.id === id);
    if (!item) return;
    item.isStopped = true;
    refreshActivePage();

    const saved = await saveItem(item);
    if (!saved) {
        item.isStopped = false;
        refreshActivePage();
        showErrorToast(`Couldn't save - "${item.title}" wasn't marked as Stopped Watching.`);
        return;
    }

    showToast(`Marked "${item.title}" as Stopped Watching.`, "success");
}

// Removing a TV show from the library shouldn't throw away which episodes
// you'd already watched - if you re-add the same show later (same slug id,
// since that's derived deterministically from its title), that progress
// should still be there. So for TV shows, instead of deleting the library
// doc outright, this parks a copy of it in a separate "archivedShows"
// collection first, keyed by the same id. importMediaData checks that
// collection when a show is (re-)added and, if a match turns up, carries
// the watched flags (and isStopped) over onto the freshly-fetched episode
// list before clearing the archive entry out.
//
// Movies only ever track a single watched boolean rather than per-episode
// history, so there's nothing meaningful to preserve there - those are
// still deleted outright, same as before.
async function removeLibraryItem(item) {
    if (auth && auth.currentUser && db) {
        const uid = auth.currentUser.uid;
        try {
            if (item.type !== 'movie') {
                await db.collection("users").doc(uid).collection("archivedShows").doc(item.id).set(item);
            }
            await db.collection("users").doc(uid).collection("library").doc(item.id).delete();
            return true;
        } catch (err) {
            console.error("Failed to remove item:", err);
            return false;
        }
    }
    return false;
}

async function removeLibraryItemById(id) {
    const idx = state.library.findIndex(i => i.id === id);
    if (idx === -1) return;
    const removedItem = state.library[idx];

    state.library.splice(idx, 1);
    refreshActivePage();

    const removed = await removeLibraryItem(removedItem);

    if (!removed) {
        // Put it back where it was rather than leaving the UI showing the
        // library as if the removal worked when Firestore never actually
        // confirmed it - a reload would've brought it back anyway.
        state.library.splice(idx, 0, removedItem);
        refreshActivePage();
        showErrorToast(`Couldn't remove "${removedItem.title}" - check your connection and try again.`);
        return;
    }

    const message = removedItem.type !== 'movie'
        ? `Removed "${removedItem.title}" - your watch history is saved if you add it back.`
        : `Removed "${removedItem.title}" from your library.`;
    showToast(message, "success");
}

async function removeCurrentItem() {
    if (!currentItem) return;
    if (state.library.findIndex(i => i.id === currentItem.id) === -1) {
        closeModal();
        return;
    }
    // v1.0.24: Remove asks first - one tap used to take a title out of your
    // library straight away, with no way back for a film.
    const asked = currentItem;
    const ok = await nvConfirm(`Remove ${asked.title} from your library?`,
        asked.type === 'movie' ? "You can add it again later, but whether you watched it isn't kept." : "Your watched episodes are kept if you add it again later.",
        "Remove");
    if (!ok || currentItem !== asked) return;
    const removedIndex = state.library.findIndex(i => i.id === currentItem.id);
    if (removedIndex === -1) { closeModal(); return; }

    const removedItem = currentItem;

    state.library.splice(removedIndex, 1);
    closeModal();
    refreshActivePage();

    const removed = await removeLibraryItem(removedItem);

    if (!removed) {
        state.library.splice(removedIndex, 0, removedItem);
        refreshActivePage();
        showErrorToast(`Couldn't remove "${removedItem.title}" - check your connection and try again.`);
    }
}

// A quick, always-visible way to remove any card straight from a library
// grid, without needing to open its details modal first - a guaranteed
// path to clear anything out (including any oddly-shaped leftover entry
// automatic cleanup didn't confidently catch), not just a fallback.
function clearPasswordError() {
    const passwordInput = document.getElementById("authPassword");
    const passwordError = document.getElementById("authPasswordError");

    if (!passwordInput || !passwordError) return;

    passwordError.textContent = "";
    passwordError.classList.remove("show", "success");
    passwordInput.classList.remove("input-error");
}

/* =========================================================
   CONNECTIVITY STATE
   navigator.onLine/the online/offline events don't guarantee TMDB or
   Firebase are actually reachable (a captive portal can report "online"
   with no real connectivity), but they're a reliable, zero-cost signal
   for the common case of the device itself losing its connection - which
   is the case worth surfacing immediately rather than waiting for the
   next search or add-to-library action to fail and confuse the user.
========================================================= */
function updateOfflineBanner() {
    const banner = document.getElementById("offlineBanner");
    if (!banner) return;
    banner.classList.toggle("show", !navigator.onLine);
}

window.addEventListener("online", () => {
    updateOfflineBanner();
    showToast("Back online.", "success");
});

window.addEventListener("offline", () => {
    updateOfflineBanner();
    showErrorToast("You're offline - some features won't work until you're back.");
});

// Covers the case where the app is opened while already offline (e.g.
// launched from the home screen with no signal), not just the moment the
// connection drops mid-session.
updateOfflineBanner();

/* =========================================================
   ADD TO HOME SCREEN PROMPT
   There's no cross-platform API that reports "is this app installed to
   the home screen" directly - the closest reliable signal is whether
   the page is CURRENTLY running in standalone display mode, which is
   only ever true once someone has already added it and is opening it
   from that icon. That's the one thing checked here that can't be
   spoofed by the person themselves; everything else (the "Added"/"No
   thanks" buttons) is them self-reporting, since - particularly on iOS,
   which has no install-completion event at all, only a manual Share ->
   Add to Home Screen flow - there's no way to detect the action itself
   actually happening.
========================================================= */
const ADD_TO_HOME_SCREEN_ADDED_KEY = "novawatch-a2hsAdded";
const ADD_TO_HOME_SCREEN_DISMISSED_KEY = "novawatch-a2hsDismissedThisSession";

function isRunningStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function isIOSDevice() {
    // No feature-detection alternative exists for this specifically -
    // the whole reason this check is needed is to decide which
    // INSTRUCTIONS to show (Share sheet vs browser menu), which is
    // inherently a platform question, not a capability one.
    return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
}

function maybeShowAddToHomeScreenPrompt() {
    if (isRunningStandalone()) return;

    try {
        if (localStorage.getItem(ADD_TO_HOME_SCREEN_ADDED_KEY) === "true") return;
    } catch (e) { /* treat as not yet added */ }

    try {
        if (sessionStorage.getItem(ADD_TO_HOME_SCREEN_DISMISSED_KEY) === "true") return;
    } catch (e) { /* treat as not dismissed this session */ }

    const instructionsEl = document.getElementById("addToHomeScreenInstructions");
    if (instructionsEl) {
        instructionsEl.textContent = isIOSDevice()
            ? "Tap the Share icon in Safari's toolbar, then \"Add to Home Screen\"."
            : "Open your browser's menu, then choose \"Install app\" or \"Add to Home Screen\".";
    }

    const modal = document.getElementById("addToHomeScreenModal");
    if (modal && !modal.classList.contains("open")) {
        modal.classList.add("open");
        lockBodyScroll("addToHomeScreenModal");
    }
}

function closeAddToHomeScreenModal() {
    const modal = document.getElementById("addToHomeScreenModal");
    if (modal) modal.classList.remove("open");
    unlockBodyScroll("addToHomeScreenModal");
}

// Permanent - localStorage, not sessionStorage. Never shown again on
// this device while that flag stands, regardless of session/browser
// restarts (on top of isRunningStandalone() above, which would already
// suppress it forever anyway once the person is actually using the
// installed version - this just also covers someone who added it but
// hasn't relaunched from the icon yet).
function confirmAddToHomeScreen() {
    try {
        localStorage.setItem(ADD_TO_HOME_SCREEN_ADDED_KEY, "true");
    } catch (e) { /* non-fatal - worst case this shows again next visit */ }
    closeAddToHomeScreenModal();
}

// Temporary - sessionStorage, which clears itself once the browser tab/
// window actually closes. Declining just means "not now" - the next
// real visit (a fresh session, not just a page reload within this one)
// is meant to ask again, not be permanently silenced by a single "No
// thanks" tap the way "Added" is.
function dismissAddToHomeScreen() {
    try {
        sessionStorage.setItem(ADD_TO_HOME_SCREEN_DISMISSED_KEY, "true");
    } catch (e) { /* non-fatal - worst case this shows again this same session */ }
    closeAddToHomeScreenModal();
}

// Tapping outside the dialog reads the same as "No thanks" (a session-
// scoped decline), not as "Added" - dismissing without engaging isn't
// the same as confirming the action was actually taken.
function closeAddToHomeScreenOutside(event) {
    if (event.target.id === "addToHomeScreenModal") dismissAddToHomeScreen();
}

/* =========================================================
   SERVICE WORKER REGISTRATION (PWA installability + notifications)
========================================================= */
if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        // Once OneSignal is configured (see ONESIGNAL_APP_ID), its SDK
        // registers its own combined service worker itself
        // (OneSignalSDKWorker.js at the site root, which importScripts
        // both OneSignal's worker code and this app's own
        // service-worker.js). A second, separate registration here would
        // fight it for control of the same scope, so only register
        // directly while OneSignal isn't set up yet. updateViaCache:"none"
        // makes the browser skip its HTTP cache when checking the worker
        // (and its imports) for a new version.
        if (!isOneSignalConfigured()) {
            navigator.serviceWorker.register("service-worker.js", { updateViaCache: "none" }).catch(err => {
                console.warn("Service worker registration failed:", err);
            });
        }
    });
}

/* =========================================================
   SETTINGS EXTRAS
   Headline numbers in the Settings hero, the Profile section's details,
   and the small actions that live only in Settings (copy username,
   refresh show info, password reset, check for updates, install).
========================================================= */
function settingsWatchTotals() {
    let minutes = 0, episodes = 0, movies = 0;
    (state.library || []).forEach(item => {
        if (item.type === 'movie') {
            if (item.watched) {
                movies++;
                const m = (item.runtime || "").match(/(\d+)/);
                minutes += (m ? parseInt(m[1], 10) : 120) * (1 + (item.rewatchCount || 0));
            }
        } else if (item.episodes) {
            item.episodes.filter(ep => ep.watched).forEach(ep => {
                episodes++;
                const m = (ep.runtime || "").match(/(\d+)/);
                minutes += (m ? parseInt(m[1], 10) : 45) * (1 + (ep.rewatchCount || 0));
            });
        }
    });
    return { minutes, episodes, movies };
}

function renderSettingsExtras() {
    const t = settingsWatchTotals();
    const hours = Math.round(t.minutes / 60);
    const profile = state.profiles && state.profiles[0] ? state.profiles[0] : null;
    const unlocked = profile && profile.unlockedAchievements ? profile.unlockedAchievements.length : 0;
    const stats = document.getElementById("settingsStats");
    if (stats) {
        const cell = (v, k) => `<div class="sv-stat"><span class="sv-stat-v">${v}</span><span class="sv-stat-k">${k}</span></div>`;
        stats.innerHTML =
            cell(hours.toLocaleString(), "hours") +
            cell(t.episodes.toLocaleString(), "episodes") +
            cell(t.movies.toLocaleString(), "movies") +
            cell(`${unlocked}/${ACHIEVEMENTS.length}`, "unlocked") +
            cell(state.currentStreak || 0, "day streak");
    }
    // v1.0.18 (Hanu): Profile's top reads like the other pages - your
    // numbers sit in the line under the title, like Library's counts.
    profileStatsLine = [
        `${hours.toLocaleString()} hour${hours === 1 ? "" : "s"}`,
        `${t.episodes.toLocaleString()} episode${t.episodes === 1 ? "" : "s"}`,
        `${t.movies.toLocaleString()} movie${t.movies === 1 ? "" : "s"}`
    ].join(" · ");
    const awardsN = document.getElementById("settingsAwardsCount");
    if (awardsN) awardsN.textContent = libraryLoaded ? `${unlocked}/${ACHIEVEMENTS.length}` : "";

    const user = auth && auth.currentUser ? auth.currentUser : null;
    const setText = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    setText("settingsDisplayNameLine", (profile && profile.name) || (user && user.displayName) || "Not set");
    setText("settingsUsernameLine", state.username ? `@${state.username}` : "Not set");
    renderPrivacySettings();
    setText("settingsEmailLine", (user && user.email) || "—");
    const providers = user ? (user.providerData || []).map(p => p && p.providerId) : [];
    const methods = [];
    if (providers.includes("google.com")) methods.push("Google");
    if (providers.includes("password")) methods.push("Email & password");
    setText("settingsProviderLine", methods.length ? methods.join(" + ") : (user ? "Email & password" : "—"));
    let since = "—";
    try {
        const created = user && user.metadata && user.metadata.creationTime;
        if (created) since = new Date(created).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
    } catch (e) {}
    setText("settingsMemberLine", since);
    const memberRow = document.getElementById("settingsMemberLine");
    if (memberRow && memberRow.closest(".sv-row")) memberRow.closest(".sv-row").style.display = since === "—" ? "none" : "";
    // v1.0.23: a grey bar, not "0 hours", while the library is loading.
    if (libraryLoaded) setText("settingsSinceLine", profileStatsLine);
    else { const sl = document.getElementById("settingsSinceLine"); if (sl) sl.innerHTML = skText("190px"); }
    const acc = document.getElementById("settingsHandleAccent");
    if (acc) acc.textContent = profileSinceAccent();

    // Password reset only makes sense for accounts that have a password.
    const pwRow = document.getElementById("settingsPasswordRow");
    if (pwRow) pwRow.style.display = (user && providers.includes("password")) || (user && providers.length === 0) ? "" : "none";

    try {
        const prefs = getLibraryVisibilityPrefs();
        const on = LIBRARY_VISIBILITY_CATEGORIES.filter(c => prefs[c.key]).length;
        setText("settingsLibDisplaySub", `${on} of ${LIBRARY_VISIBILITY_CATEGORIES.length} shown`);
    } catch (e) {}

    const installed = isRunningStandalone();
    setText("settingsInstallSub", installed ? "Installed" : (isIOSDevice() ? "Home Screen" : "Add to device"));
    const tile = document.getElementById("settingsInstallTile");
    if (tile) tile.classList.toggle("done", installed);
}

async function copySettingsUsername() {
    const label = document.getElementById("settingsCopyLabel");
    if (!state.username) return;
    try {
        const text = `@${state.username}`;
        try { await navigator.clipboard.writeText(text); }
        catch (err) {
            const ta = document.createElement("textarea");
            ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
            document.body.appendChild(ta); ta.select();
            const ok = document.execCommand("copy"); ta.remove();
            if (!ok) throw err;
        }
        if (label) { label.textContent = "Copied"; setTimeout(() => { label.textContent = "Copy"; }, 1600); }
    } catch (e) {
        if (label) { label.textContent = "Can't copy"; setTimeout(() => { label.textContent = "Copy"; }, 1600); }
    }
}

// v1.12.11: Questions & answers page, opened from Settings.
function openFaq() {
    const modal = document.getElementById("faqModal");
    const body = document.getElementById("faqBody");
    if (body) body.scrollTop = 0;
    if (modal.classList.contains("open")) return;
    modal.classList.add("open");
    lockBodyScroll("faqModal");
}
function closeFaq() {
    document.getElementById("faqModal").classList.remove("open");
    unlockBodyScroll("faqModal");
}

async function refreshLibraryFromSettings() {
    const label = document.getElementById("settingsRefreshLabel");
    const line = document.getElementById("settingsRefreshLine");
    if (!label || label.dataset.busy) return;
    if (!state.library || state.library.length === 0) {
        if (line) line.textContent = "Nothing to refresh yet - add a show first.";
        return;
    }
    label.dataset.busy = "1";
    label.textContent = "Refreshing…";
    let refreshedOk = false;
    try {
        const stats = await checkLibraryForUpdates(true);
        refreshedOk = !(stats.checked && stats.failed === stats.checked);
        const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        if (line) {
            if (stats.checked && stats.failed === stats.checked) line.textContent = "Couldn't reach TMDB. Check your connection and try again.";
            else if (stats.failed) line.textContent = `${stats.updated ? `${stats.updated} updated` : "Checked"} · ${stats.failed} couldn't be reached, try again later · ${time}`;
            else line.textContent = `${stats.updated ? `${stats.updated} updated` : "Up to date"} · checked ${time}`;
        }
    } catch (e) {
        if (line) line.textContent = "Couldn't reach TMDB. Check your connection and try again.";
    }
    label.textContent = "Refresh";
    delete label.dataset.busy;
    try { renderSettingsExtras(); } catch (e) {}
    // v1.0.0 (Hanu): once the refresh is done, open Home. Only when it worked
    // (a "couldn't reach TMDB" line stays on screen), and only if you're
    // still on Profile, so it never pulls you away from another tab.
    if (refreshedOk) {
        const active = document.querySelector(".page.active");
        if (active && active.id === "settingsModal") {
            try { showPage("home"); } catch (e) {}
        }
    }
}

async function sendPasswordResetFromSettings() {
    const line = document.getElementById("settingsPasswordLine");
    const user = auth && auth.currentUser;
    if (!user || !user.email) return;
    if (line) line.textContent = "Sending…";
    try {
        await auth.sendPasswordResetEmail(user.email);
        if (line) line.textContent = `Reset link sent to ${user.email}`;
    } catch (e) {
        if (line) line.textContent = "Couldn't send the link. Try again in a moment.";
    }
}

async function checkForUpdatesFromSettings() {
    const line = document.getElementById("settingsUpdateLine");
    if (line) line.textContent = "Checking…";
    await checkForAppUpdate();
    // If a newer build exists the page reloads itself; still here means current.
    setTimeout(() => { if (line) line.textContent = "You're on the latest version."; }, 900);
}

function openInstallInstructions() {
    if (isRunningStandalone()) return;
    const instructionsEl = document.getElementById("addToHomeScreenInstructions");
    if (instructionsEl) {
        instructionsEl.textContent = isIOSDevice()
            ? "Tap the Share icon in Safari's toolbar, then \"Add to Home Screen\"."
            : "Open your browser's menu, then choose \"Install app\" or \"Add to Home Screen\".";
    }
    const modal = document.getElementById("addToHomeScreenModal");
    if (modal && !modal.classList.contains("open")) {
        modal.classList.add("open");
        lockBodyScroll("addToHomeScreenModal");
    }
}

/* =========================================================
   SPOTLIGHT PICK, "TRY SOMETHING NEW", POSTER WALLS
========================================================= */
let spotlightPickKey = null;
function pickSpotlight(cw) {
    const all = [
        ...cw.tvItems.map(e => ({ type: 'tv', item: e.show, ep: e.episode })),
        ...cw.movieItems.map(m => ({ type: 'movie', item: m, ep: null }))
    ];
    if (!all.length) return null;
    let pick = null;
    if (!pick) {
        pick = all[0]; // v1.0.0: the same Up next as the top of Home
        spotlightPickKey = `${pick.type}:${pick.item.id}`;
    }
    return pick;
}

let trendingCache = null, trendingLoading = null, discoverPick = null;
function isInLibrary(r) {
    return (state.library || []).some(s => s.tmdbId === r.id && ((s.type === 'movie') === (r.media_type === 'movie')));
}
function loadTrendingCache() {
    if (trendingCache) return Promise.resolve(trendingCache);
    if (trendingLoading) return trendingLoading;
    trendingLoading = fetch(`https://api.themoviedb.org/3/trending/all/week?api_key=${TMDB_API_KEY}`)
        .then(r => r.ok ? r.json() : { results: [] })
        .then(d => {
            trendingCache = (d.results || []).filter(r => (r.media_type === 'tv' || r.media_type === 'movie') && r.backdrop_path && r.poster_path);
            return trendingCache;
        })
        .catch(() => { trendingCache = []; return trendingCache; })
        .finally(() => { trendingLoading = null; });
    return trendingLoading;
}
function getDiscoverPick() {
    if (discoverPick && !isInLibrary(discoverPick)) return discoverPick;
    if (!trendingCache) {
        loadTrendingCache().then(() => {
            if (document.getElementById("homePage").classList.contains("active")) { renderContinueWatching(); try { renderHomeHeroArt(); } catch (e) {} }
            updateSidebarExtras();
        });
        return null;
    }
    const pool = trendingCache.filter(r => !isInLibrary(r));
    discoverPick = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
    return discoverPick;
}

/* The sign-in poster wall (trending titles). It's kept for sign-in only;
   the other headers use a soft glow so the look doesn't repeat.
   Each column holds its posters twice and scrolls by exactly one copy, so
   the loop has no visible seam: the space between posters is a margin on
   each poster rather than a flex gap, which makes "-50%" land exactly on
   the start of the second copy at every screen size. Posters load eagerly
   and the wall fades in only once they're ready, a poster that fails to
   load keeps its place (no jump), and a wall that has been built is left
   alone afterwards, so the posters never suddenly swap mid-flow. */
function buildWallHTML(urls, cols = 5, per = 8) {
    const pool = urls.slice();
    let html = "";
    let k = 0;
    for (let c = 0; c < cols; c++) {
        const list = [];
        for (let i = 0; i < per; i++) list.push(pool[(k++) % pool.length]);
        const imgs = list.map(u => `<img src="${u}" alt="" decoding="async" onerror="this.style.visibility='hidden'">`).join("");
        // The delay follows the clock (v1.12.9), so a page reload - like
        // the one that applies an update - carries on from the same spot
        // instead of jumping back and showing other posters in place.
        // v1.0.22 (Hanu): one speed for every column, until the speed is
        // tuned to the screen below.
        const dur = 110;
        const at = ((Date.now() / 1000) + c * 13) % dur;
        html += `<div class="auth-wall-col${c % 2 ? ' down' : ''}" style="animation-duration:${dur}s;animation-delay:-${at.toFixed(2)}s"><div>${imgs}</div><div>${imgs}</div></div>`;
    }
    return html;
}
// v1.12.10: every column moves at the same on-screen speed. The speed
// is set from the column's own width, so it looks the same on a phone and
// a big screen, and the loop time is worked out from the column's length
// (each column used to get its own loop time, so some ran faster).
function tuneWallSpeed(wall, tries = 0) {
    const cols = Array.from(wall.querySelectorAll(".auth-wall-col"));
    const now = Date.now() / 1000;
    // v1.0.22 (Hanu): every column at exactly the same speed, a little
    // slower than before. When the wall isn't on screen yet (no size to
    // measure), try again shortly rather than leaving the columns on
    // their starting loop times.
    const sizes = cols.map(col => ({ h: col.firstElementChild ? col.firstElementChild.offsetHeight : 0, w: col.offsetWidth }));
    if (cols.length && sizes.some(z => !z.h || !z.w)) {
        if (tries < 40) setTimeout(() => tuneWallSpeed(wall, tries + 1), 500);
        return;
    }
    const w = Math.min(...sizes.map(z => z.w));
    const speed = w * 0.048; // pixels a second, scaled to the poster width
    cols.forEach((col, c) => {
        const h = sizes[c].h;
        const dur = h / speed;
        const at = (now + c * 37) % dur;
        col.style.animationDuration = `${dur.toFixed(2)}s`;
        col.style.animationDelay = `-${at.toFixed(2)}s`;
    });
}
let authWallResizeTimer = null;
window.addEventListener("resize", () => {
    clearTimeout(authWallResizeTimer);
    authWallResizeTimer = setTimeout(() => {
        const wall = document.getElementById("authPosterWall");
        if (wall && wall.children.length) tuneWallSpeed(wall);
    }, 250);
});

function showWallWhenReady(el) {
    tuneWallSpeed(el);
    // Every poster, not just the first few: one that finished loading
    // after the wall appeared looked like a poster swapping in.
    const imgs = Array.from(el.querySelectorAll("img"));
    const ready = Promise.all(imgs.map(img => img.complete ? null : new Promise(r => { img.addEventListener("load", r, { once: true }); img.addEventListener("error", r, { once: true }); })));
    Promise.race([ready, new Promise(r => setTimeout(r, 8000))]).then(() => requestAnimationFrame(() => el.classList.add("ready")));
}
function shuffleCopy(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
}
/* =========================================================
   SKELETONS sized like the real content
========================================================= */
function skeletonPosterGrid(count = 9) {
    return `<div class="category-block sk-block">
        <div class="skeleton sk-label"></div>
        <div class="library-grid">${Array.from({ length: count }, () => `
            <div class="sk-poster-wrap"><div class="skeleton sk-poster"></div><div class="skeleton sk-line" style="width:72%"></div><div class="skeleton sk-line sk-thin" style="width:48%"></div></div>`).join("")}
        </div></div>`;
}
function skeletonSpotlight() { return `<div class="skeleton sk-spotlight"></div>`; }

/* v1.0.23 (Hanu): every loading skeleton is built from the same parts as
   the real content - the same poster, card, row and button classes - with
   grey bars in place of the words. Each bar sits inside the real text
   element, so it takes that line's real height on every screen size, and
   buttons keep their real (invisible) words so they keep their real width.
   Nothing moves when the real content arrives. */
function skText(w) { return `<span class="skeleton sk-text" style="width:${w}" aria-hidden="true"></span>`; }
function skFill() { return `<span class="skeleton sk-fill" aria-hidden="true"></span>`; }
function skBtn(label, cls = "home-un-btn", primary = false) {
    return `<span class="${cls} sk-btnbox${primary ? " primary" : ""}" aria-hidden="true">${skFill()}${escapeHTML(label)}</span>`;
}
function skSearchBox() { return `<div class="search-box sk-box" aria-hidden="true">${skFill()}</div>`; }
function skPageTop(kicker, { buttons = [], search = false } = {}) {
    return `<div class="up-kicker">${kicker}</div>
        <h2 class="home-un-title sk-heading">${skText("62%")}<span class="nv-accent">${skText("46%")}</span></h2>
        <div class="home-un-sub">${skText("40%")}</div>
        ${search ? `<div class="up-top-search">${skSearchBox()}<div class="lib-type-btns">${skBtn("Shows")}${skBtn("Movies")}</div></div>` : ""}
        ${buttons.length ? `<div class="home-un-actions">${buttons.map((b, i) => skBtn(b, "home-un-btn", i === 0)).join("")}</div>` : ""}`;
}
// A poster tile like Home, Explore, Similar titles and collections use.
function skPosterTile(withLine = false) {
    return `<div class="mq-tile sk-tile" aria-hidden="true"><div class="mq-pw"><div class="mq-poster skeleton"></div></div>${withLine ? `<div class="mq-line"></div>` : ""}<b class="mq-title">${skText("72%")}</b><span class="mq-meta">${skText("48%")}</span></div>`;
}
function skeletonExploreGrid(count = 15) {
    return `<div class="nv-grid ex-grid sk-grid" aria-busy="true">${Array.from({ length: count }, () => skPosterTile()).join("")}</div>`;
}
function skeletonLibrary() {
    const n = libraryGroupLimit();
    const card = `<div class="card sk-card" aria-hidden="true"><div class="poster skeleton"></div><div class="card-cap"><span class="card-cap-title">${skText("72%")}</span><span class="card-cap-sub">${skText("44%")}</span></div></div>`;
    const block = `<div class="category-block sk-block"><div class="category-title"><span>${skText("150px")}</span><span class="category-count">${skText("14px")}</span></div><div class="library-grid">${card.repeat(n)}</div></div>`;
    return block + block;
}
function skPersonRow() {
    return `<div class="ppl-row sk-prow" aria-hidden="true"><span class="ppl-av skeleton"></span><span class="ppl-text"><b>${skText("110px")}</b><span>${skText("160px")}</span></span></div>`;
}
function skeletonCast(label = "cast") {
    return `<div class="nv-cast-label">${label}</div><ul class="nv-cast-list sk-cast" aria-hidden="true">${Array.from({ length: 8 }, () => `
        <li class="nv-cast-person"><span class="nv-cast-photo skeleton"></span><span class="nv-cast-name">${skText("80%")}</span><span class="nv-cast-role">${skText("60%")}</span></li>`).join("")}</ul>`;
}
function skeletonSimilar() {
    return `<div class="nv-cast-label">similar titles</div><div class="ex-grid nv-similar-grid sk-grid" aria-hidden="true">${Array.from({ length: libraryGroupLimit() }, () => skPosterTile()).join("")}</div>`;
}
function skeletonReviews() {
    return `<div class="nv-cast-label">reviews</div><div class="nv-review-list sk-reviews" aria-hidden="true">${Array.from({ length: 2 }, () => `<div class="nv-review"><span class="nv-review-av skeleton"></span><div class="nv-review-main"><div class="nv-review-head"><b>${skText("120px")}</b></div><p class="nv-review-text">${skText("100%")}<br>${skText("94%")}<br>${skText("70%")}</p></div></div>`).join("")}</div>`;
}
function skeletonEpisodes(count = 5) {
    const row = `<div class="episode sk-ep" aria-hidden="true"><div class="episode-main"><div class="episode-left"><div class="episode-still skeleton"></div><div class="episode-info"><div class="episode-title">${skText("62%")}</div><div class="episode-overview">${skText("88%")}</div><div class="episode-meta">${skText("40%")}</div></div></div></div></div>`;
    return `<div class="season-selector-wrapper"><div class="season-selector"><span class="season-button sk-season" aria-hidden="true">${skText("64px")}</span><span class="season-button sk-season" aria-hidden="true">${skText("64px")}</span></div></div><div class="episodes-list">${row.repeat(count)}</div>`;
}
function skeletonUpcoming() {
    const card = `<div class="up-card sk-upcard" aria-hidden="true"><div class="up-card-pic skeleton"></div><span class="up-card-when">${skText("46%")}</span><b class="up-card-title">${skText("64%")}</b><span class="up-card-sub">${skText("52%")}</span></div>`;
    return `<div class="up-v2" aria-busy="true"><header class="home-hero up-top"><div class="lib-hero-shade"></div><div class="home-hero-inner"><div class="home-upnext">${skPageTop("next release", { search: true })}</div></div></header>
        <div class="up-body"><div class="up-cards">${card.repeat(6)}</div></div></div>`;
}

/* =========================================================
   UPCOMING: films coming to cinemas (TMDB, your region)
========================================================= */
let cinemaCache = null, cinemaLoading = false, cinemaCacheRegion = null, cinemaFailedAt = 0;
function getCinemaReleases() {
    // Keyed by streaming region, so changing region in Settings shows that
    // country's cinema dates instead of the old ones.
    if (cinemaCache && cinemaCacheRegion === (state.region || "")) return cinemaCache;
    if (cinemaCache && cinemaCacheRegion !== (state.region || "")) cinemaCache = null;
    if (!cinemaLoading && Date.now() - cinemaFailedAt > 60000) {
        cinemaLoading = true;
        const forRegion = state.region || "";
        const region = state.region ? `&region=${encodeURIComponent(state.region)}` : "";
        fetch(`https://api.themoviedb.org/3/movie/upcoming?api_key=${TMDB_API_KEY}${region}`)
            .then(r => r.ok ? r.json() : { results: [] })
            .then(d => {
                const today = new Date(); today.setHours(0, 0, 0, 0);
                cinemaCache = (d.results || [])
                    .filter(m => m.release_date && new Date(m.release_date + "T12:00:00") >= today)
                    .sort((x, y) => x.release_date.localeCompare(y.release_date))
                    .slice(0, 12);
                cinemaCacheRegion = forRegion;
            })
            .catch(() => { cinemaFailedAt = Date.now(); })
            .finally(() => {
                cinemaLoading = false;
                if (document.getElementById("upcomingPage").classList.contains("active")) renderUpcomingSection();
            });
    }
    return null;
}

/* =========================================================
   SIDEBAR EXTRAS (computers) + KEYBOARD SHORTCUTS
   Counts beside each menu item, and an "Up next" poster above the
   account chip. Cheap to recompute, so it simply runs whenever the
   Continue Watching list re-renders (i.e. whenever the library changes).
========================================================= */
function countReleasingToday() {
    let n = 0;
    (state.library || []).forEach(item => {
        if (item.type === 'movie') {
            if (item.releaseDate && daysUntil(item.releaseDate) === 0) n++;
        } else if (!item.isStopped && Array.isArray(item.episodes)) {
            item.episodes.forEach(ep => { if (ep.releaseDate && daysUntil(ep.releaseDate) === 0) n++; });
        }
    });
    return n;
}
// Keeps the count right across midnight without a reload.
function updateUpcomingNavCount() {
    const el = document.getElementById("navCountUpcoming");
    if (!el) return;
    let today = 0;
    try { today = libraryLoaded ? countReleasingToday() : 0; } catch (e) {}
    const text = today > 99 ? "99+" : (today > 0 ? String(today) : "");
    if (el.textContent !== text) el.textContent = text;
    el.classList.toggle("has", today > 0);
    const upBtn = document.getElementById("navUpcoming");
    if (upBtn) upBtn.title = today ? `${today} releasing today` : "Nothing releasing today";
}
setInterval(() => { if (document.visibilityState === "visible") updateUpcomingNavCount(); }, 60000);

function updateSidebarExtras() {
    try {
        const setCount = (id, n) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.textContent = n > 99 ? "99+" : (n > 0 ? String(n) : "");
            el.classList.toggle("has", n > 0);
        };
        const cw = libraryLoaded ? getContinueWatchingItems() : { tvItems: [], movieItems: [] };
        setCount("navCountHome", cw.tvItems.length + cw.movieItems.length);
        setCount("navCountLibrary", (state.library || []).length);
        setCount("navCountLibraryTv", (state.library || []).filter(i => i.type !== 'movie').length);
        setCount("navCountLibraryMovies", (state.library || []).filter(i => i.type === 'movie').length);
        // Upcoming: how many things from the library come out today, in the
        // viewer's own time zone (v1.12.1; was "within 7 days"). Counts
        // today's drops whether or not they've already gone live.
        updateUpcomingNavCount();

        const box = document.getElementById("sidebarUpNext");
        if (!box) return;
        const first = libraryLoaded ? pickSpotlight(cw) : null;
        let label = "Up next", it, poster, sub;
        if (first) {
            it = first.item;
            poster = it.poster ? tmdbThumb(it.poster, 'w185') : '';
            sub = first.type === 'tv' ? `S${first.ep.season} · E${first.ep.number}` : 'Movie';
        } else {
            const t = libraryLoaded ? getDiscoverPick() : null;
            if (!t) { box.innerHTML = ""; box.classList.remove("has"); return; }
            label = "Try something new";
            it = { title: t.title || t.name };
            poster = t.poster_path ? `https://image.tmdb.org/t/p/w185${t.poster_path}` : '';
            sub = (t.media_type === 'movie' ? 'Movie' : 'Show') + ' · Trending';
        }
        const html = `
            <div class="sidebar-label">${label}</div>
            <button class="sidebar-upnext-btn" onclick="closeAllOverlays(); goToUpNext()">
                ${poster ? `<img src="${escapeHTML(poster)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<span class="sidebar-upnext-ph"></span>'}
                <span class="sidebar-upnext-text">
                    <span class="sidebar-upnext-title">${escapeHTML(it.title)}</span>
                    <span class="sidebar-upnext-sub">${sub}</span>
                </span>
            </button>`;
        if (box.innerHTML.trim() !== html.trim()) box.innerHTML = html;
        box.classList.add("has");
    } catch (e) { /* purely decorative */ }
}

// "Up next" in the sidebar takes you to Home's Continue Watching, where
// the same title sits at the top with its Mark watched button.
function goToUpNext() {
    showPage('home');
    setTimeout(() => {
        const spot = document.querySelector('#homePage .spotlight');
        if (!spot) return;
        spot.scrollIntoView({ behavior: 'smooth', block: 'center' });
        spot.classList.remove('nv-flash');
        void spot.offsetWidth;
        spot.classList.add('nv-flash');
    }, 120);
}

document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const el = document.activeElement;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
    const app = document.querySelector(".app");
    if (!app || getComputedStyle(app).display === "none") return;
    if (document.querySelector(".modal.open, .confirm-overlay.open, .confirm-overlay.show")) return;
    const pages = { "1": "home", "2": "discover", "3": "library", "4": "upcoming" };
    if (pages[e.key]) { e.preventDefault(); showPage(pages[e.key]); }
    else if (e.key === "/") { e.preventDefault(); showPage('discover', null, true); }
    else if (e.key === ",") { e.preventDefault(); openSettingsSheet(); }
});

/* =========================================================
   SIGN-IN POSTER WALL
   Fills the sign-in showcase with this week's trending posters, in
   columns that drift slowly (alternate directions). Each column holds
   its posters twice so the loop is seamless. If TMDB can't be reached
   the panel simply keeps its blue gradient.
========================================================= */
async function loadAuthPosterWall() {
    const wall = document.getElementById("authPosterWall");
    if (!wall || wall.dataset.loaded) return;
    wall.dataset.loaded = "1";
    // v1.12.9: the wall keeps the same posters, in the same order, for the
    // whole day - also across the page reloads that apply updates - so
    // nothing swaps while someone is on the sign-in screen. A new day
    // brings a new set.
    const WALL_KEY = "novawatch-authWall";
    const today = new Date().toDateString();
    try {
        const saved = JSON.parse(localStorage.getItem(WALL_KEY) || "null");
        if (saved && saved.day === today && Array.isArray(saved.urls) && saved.urls.length >= 6) {
            wall.innerHTML = buildWallHTML(saved.urls, 5, 8);
            showWallWhenReady(wall);
            return;
        }
    } catch (e) { /* fall through and fetch */ }
    try {
        const urls = [];
        for (const path of ["trending/all/week", "trending/tv/day"]) {
            const res = await fetch(`https://api.themoviedb.org/3/${path}?api_key=${TMDB_API_KEY}`);
            if (!res.ok) continue;
            const data = await res.json();
            (data.results || []).forEach(r => {
                if (r.poster_path) {
                    const u = `https://image.tmdb.org/t/p/w342${r.poster_path}`;
                    if (!urls.includes(u)) urls.push(u);
                }
            });
        }
        if (urls.length < 6) return;
        const order = shuffleCopy(urls).slice(0, 40);
        try { localStorage.setItem(WALL_KEY, JSON.stringify({ day: today, urls: order })); } catch (e) {}
        wall.innerHTML = buildWallHTML(order, 5, 8);
        showWallWhenReady(wall);

    } catch (e) { /* offline - gradient only */ }
}
window.addEventListener("load", () => setTimeout(loadAuthPosterWall, 300));

// v1.0.23 (Hanu): on phones the Sign In / Join panel is fixed to the bottom
// of the screen; the NovaWatch words above it follow its height, and step
// aside on a screen too short for both.
function fitAuthPanel() {
    const scr = document.getElementById("authScreen");
    const card = scr && scr.querySelector(".auth-overlay-card");
    if (!card || !card.offsetHeight) return;
    const h = card.offsetHeight;
    scr.style.setProperty("--auth-card-h", `${h}px`);
    const copy = scr.querySelector(".auth-showcase-copy");
    const phone = window.matchMedia("(max-width: 899px)").matches;
    if (copy) scr.classList.toggle("copy-tight", phone && window.innerHeight - h < copy.offsetHeight + 28 + 70);
}
(function watchAuthPanel() {
    const card = document.querySelector("#authScreen .auth-overlay-card");
    if (!card) { window.addEventListener("DOMContentLoaded", watchAuthPanel, { once: true }); return; }
    if (window.ResizeObserver) new ResizeObserver(() => fitAuthPanel()).observe(card);
    window.addEventListener("resize", fitAuthPanel);
    window.addEventListener("load", fitAuthPanel);
    fitAuthPanel();
})();

// Keeps the sidebar's account chip (computers) in step with the profile
// shown on Home, without touching the code that renders Home itself.
function syncSidebarAccount() {
    const name = document.getElementById("homeName");
    const av = document.getElementById("largeAvatar");
    const sn = document.getElementById("sidebarName");
    const sa = document.getElementById("sidebarAvatar");
    if (!sn || !sa) return;
    if (name && name.textContent.trim()) sn.textContent = name.textContent.trim();
    if (av) {
        const img = av.querySelector("img");
        const bg = av.style.backgroundImage;
        if (img) sa.innerHTML = `<img src="${img.src}" alt="">`;
        else if (bg && bg !== "none") { sa.textContent = ""; sa.style.backgroundImage = bg; }
        else { sa.style.backgroundImage = ""; sa.textContent = av.textContent.trim().slice(0, 2) || "?"; }
    }
}
window.addEventListener("load", () => {
    syncSidebarAccount();
    const targets = [document.getElementById("homeName"), document.getElementById("largeAvatar")].filter(Boolean);
    const mo = new MutationObserver(syncSidebarAccount);
    targets.forEach(t => mo.observe(t, { childList: true, subtree: true, characterData: true, attributes: true }));
});

/* =========================================================
   AUTOMATIC UPDATES
   Everyone - browser tabs and installed Home Screen / dock apps alike -
   gets a new release without doing anything:
     1. version.json is fetched with no-store on open, when the app comes
        back to the foreground, and every 10 minutes. If its build id no
        longer matches the running one, the page reloads itself (and asks
        the service worker to refresh first, so the reload is fresh).
     2. When a new service worker takes control, the page reloads once.
   Reloads are held back while the person is typing in a field, so an
   update never throws away half-written input - it applies as soon as
   they leave it.
========================================================= */
const APP_BUILD = "2026-12-26.3";
let updatePending = false;
let reloadingForUpdate = false;

function applyUpdateWhenSafe() {
    if (reloadingForUpdate) return;
    const el = document.activeElement;
    const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
    if (typing) { updatePending = true; return; }
    reloadingForUpdate = true;
    window.location.reload();
}

async function checkForAppUpdate() {
    try {
        if ("serviceWorker" in navigator) {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg) reg.update().catch(() => {});
        }
        const res = await fetch("version.json?t=" + Date.now(), { cache: "no-store" });
        if (!res.ok) return;
        const info = await res.json();
        if (info && info.build && info.build !== APP_BUILD) applyUpdateWhenSafe();
    } catch (e) { /* offline - try again next time */ }
}

if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (hadController) applyUpdateWhenSafe();
    });
}
document.addEventListener("focusout", () => {
    if (updatePending) setTimeout(() => { updatePending = false; applyUpdateWhenSafe(); }, 400);
});
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkForAppUpdate();
});
window.addEventListener("load", () => { setTimeout(checkForAppUpdate, 1500); });
setInterval(checkForAppUpdate, 10 * 60 * 1000);

// v1.12.1: the soft fade behind the iPhone status bar / Dynamic Island only
// shows once a page has been scrolled, so at the top the header runs up
// behind the island with no band. One class on <html>, set at most once
// per frame from a passive listener.
(function () {
    let ticking = false, last = null;
    function update() {
        ticking = false;
        const on = window.scrollY > 6 && document.body.style.position !== "fixed";
        if (on !== last) { document.documentElement.classList.toggle("nv-scrolled", on); last = on; }
    }
    window.addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    document.addEventListener("DOMContentLoaded", update);
})();

// v1.12.1: Escape closes whichever modal is on top (computers and
// keyboards), the same way its own close button does.
document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    for (const [id, close] of OVERLAY_CLOSERS) {
        const m = document.getElementById(id);
        if (m && m.classList.contains("open")) {
            e.preventDefault();
            try { close(); } catch (err) {}
            return;
        }
    }
});

/* =========================================================
   KEYBOARD ON COMPUTERS (v1.2.1, Hanu: "treat this as a bug")
   The usual computer keys work everywhere, the way they do on any site:
   - Up, Down, Page Up, Page Down, Home, End and Space scroll the page, or
     the open window (show page, episode, pickers) instead of the page
     behind it.
   - Left and Right move between posters in a row or grid, Up and Down
     move between rows of a grid or an episode list, and Left and Right
     switch Profile's tabs. With the pointer over a row of posters and
     nothing picked, Left and Right scroll that row.
   - Tab reaches everything you can click (posters, rows, episodes), Enter
     or Space opens it, and Tab stays inside an open window.
   - Escape closes the open window (above) or leaves a search box.
   None of this changes how anything looks; a ring shows what's picked
   only when you use the keyboard.
========================================================= */
const NV_KB_NATIVE = new Set(["BUTTON", "A", "INPUT", "SELECT", "TEXTAREA", "SUMMARY", "LABEL", "OPTION", "VIDEO", "AUDIO", "IFRAME"]);
const NV_KB_SKIP = ".modal, .confirm-overlay, .nv-trailer, .error-toast, .sk-tile, [aria-hidden='true']";
function nvKbPrep(root) {
    if (!root || !root.querySelectorAll) return;
    const list = root.matches && root.matches("[onclick]") ? [root, ...root.querySelectorAll("[onclick]")] : root.querySelectorAll("[onclick]");
    list.forEach(el => {
        if (NV_KB_NATIVE.has(el.tagName) || el.hasAttribute("tabindex")) return;
        if (el.matches(NV_KB_SKIP) || el.closest(".sk-tile, [aria-hidden='true']")) return;
        el.setAttribute("tabindex", "0");
        if (!el.hasAttribute("role")) el.setAttribute("role", "button");
    });
}
(() => {
    let queued = new Set(), raf = 0;
    const flush = () => { raf = 0; const q = queued; queued = new Set(); q.forEach(n => { if (n.isConnected) nvKbPrep(n); }); };
    const start = () => {
        nvKbPrep(document.body);
        // Lists are updated in place (setInnerHTMLIfChanged), which copies
        // each element's attributes from fresh HTML and so drops the
        // tabindex added here. Watch for that too and add it back.
        new MutationObserver(muts => {
            muts.forEach(m => {
                if (m.type === "attributes") { if (m.target.nodeType === 1 && m.target.hasAttribute("onclick") && !m.target.hasAttribute("tabindex")) queued.add(m.target); }
                else m.addedNodes.forEach(n => { if (n.nodeType === 1) queued.add(n); });
            });
            if (queued.size && !raf) raf = requestAnimationFrame(flush);
        }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["tabindex", "onclick"] });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();

// OVERLAY_CLOSERS lists windows top first (an episode opens over a show),
// the same order Escape uses.
function nvKbTopOverlay() {
    for (const [id] of OVERLAY_CLOSERS) {
        const m = document.getElementById(id);
        if (m && m.classList.contains("open")) return m;
    }
    return null;
}
function nvKbScroller(overlay) {
    let best = null, area = 0;
    [overlay, ...overlay.querySelectorAll("*")].forEach(el => {
        if (el.scrollHeight <= el.clientHeight + 2) return;
        const oy = getComputedStyle(el).overflowY;
        if (oy !== "auto" && oy !== "scroll") return;
        const a = el.clientWidth * el.clientHeight;
        if (a > area) { area = a; best = el; }
    });
    return best;
}
function nvKbVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
}
function nvKbFocusable(el) {
    return (el.tabIndex >= 0 || NV_KB_NATIVE.has(el.tagName)) && !el.disabled && !el.matches(".sk-tile") && nvKbVisible(el);
}
// Posters, cards, episodes and buttons next to each other: the element's
// siblings of the same kind.
function nvKbGroup(el) {
    const parent = el.parentElement;
    const kind = el.classList[0];
    if (!parent || !kind) return [];
    return [...parent.children].filter(c => c.classList.contains(kind) && nvKbFocusable(c));
}
function nvKbMoveTo(el) {
    el.focus({ preventScroll: true });
    try { el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" }); } catch (e) { el.scrollIntoView(false); }
}
// Up or Down in a grid or a list: the item in the next row nearest in line.
function nvKbVertical(el, group, dir) {
    const r = el.getBoundingClientRect(), cx = r.left + r.width / 2;
    let best = null, bestScore = Infinity;
    group.forEach(c => {
        if (c === el) return;
        const q = c.getBoundingClientRect();
        const dy = dir > 0 ? q.top - (r.bottom - 4) : (r.top + 4) - q.bottom;
        if (dy < 0) return;
        const score = dy * 4 + Math.abs(q.left + q.width / 2 - cx);
        if (score < bestScore) { bestScore = score; best = c; }
    });
    return best;
}
let nvKbHoverRail = null;
// Only hand focus back after a window closes when you're using the keyboard.
let nvKbUsedKeys = false;
document.addEventListener("keydown", () => { nvKbUsedKeys = true; }, true);
document.addEventListener("pointerdown", () => { nvKbUsedKeys = false; }, true);
document.addEventListener("mousemove", (e) => {
    const t = e.target && e.target.closest ? e.target.closest("*") : null;
    let el = t;
    while (el && el !== document.body) {
        if (el.scrollWidth > el.clientWidth + 2 && /(auto|scroll)/.test(getComputedStyle(el).overflowX)) break;
        el = el.parentElement;
    }
    nvKbHoverRail = el && el !== document.body ? el : null;
}, { passive: true });

document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key;
    const el = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
    const overlay = nvKbTopOverlay();

    // Escape in a search box on a page: leave the box.
    if (key === "Escape") {
        if (typing && !overlay) { el.blur(); e.preventDefault(); }
        return;
    }
    if (typing) return;

    // Tab stays inside an open window.
    if (key === "Tab") {
        if (!overlay) return;
        const items = [...overlay.querySelectorAll("button, a[href], input, select, textarea, [tabindex]")]
            .filter(x => x.tabIndex >= 0 && nvKbFocusable(x));
        if (!items.length) return;
        const i = el ? items.indexOf(el) : -1;
        if (i === -1 || (!e.shiftKey && i === items.length - 1) || (e.shiftKey && i === 0)) {
            e.preventDefault();
            (e.shiftKey ? items[items.length - 1] : items[0]).focus();
        }
        return;
    }

    // Enter or Space opens a poster, row or episode you've tabbed to.
    if ((key === "Enter" || key === " ") && el && !NV_KB_NATIVE.has(el.tagName) && (el.hasAttribute("onclick") || el.getAttribute("role") === "button" || el.getAttribute("role") === "listitem") && el.tabIndex >= 0) {
        e.preventDefault();
        el.click();
        return;
    }

    const arrows = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 };
    if (key in arrows && el && (!overlay || overlay.contains(el))) {
        const dir = arrows[key];
        // Profile's tabs: Left and Right switch tab.
        if ((key === "ArrowLeft" || key === "ArrowRight") && el.matches("[data-svtab], [role='tab']")) {
            const tabs = [...el.parentElement.querySelectorAll("[data-svtab], [role='tab']")].filter(nvKbFocusable);
            const next = tabs[(tabs.indexOf(el) + dir + tabs.length) % tabs.length];
            if (next && next !== el) { e.preventDefault(); next.focus(); next.click(); }
            return;
        }
        const group = nvKbGroup(el);
        if (group.length > 1) {
            let next = null;
            if (key === "ArrowLeft" || key === "ArrowRight") {
                const i = group.indexOf(el) + dir;
                next = group[i] || null;
                if (!next) { e.preventDefault(); return; }
            } else {
                next = nvKbVertical(el, group, dir);
            }
            if (next) { e.preventDefault(); nvKbMoveTo(next); return; }
        }
    }

    // Left and Right with nothing picked: scroll the row under the pointer.
    if ((key === "ArrowLeft" || key === "ArrowRight") && !el && !overlay && nvKbHoverRail && nvKbHoverRail.isConnected) {
        e.preventDefault();
        nvKbHoverRail.scrollBy({ left: arrows[key] * Math.round(nvKbHoverRail.clientWidth * 0.8), behavior: "smooth" });
        return;
    }

    // Scrolling keys scroll the open window, not the page behind it.
    if (overlay && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(key)) {
        if (el && NV_KB_NATIVE.has(el.tagName) && key === " ") return; // Space presses a button
        const sc = nvKbScroller(overlay);
        if (!sc) { if (key === " " || key.startsWith("Page")) e.preventDefault(); return; }
        e.preventDefault();
        const page = Math.round(sc.clientHeight * 0.85);
        const by = { ArrowUp: -80, ArrowDown: 80, PageUp: -page, PageDown: page, " ": e.shiftKey ? -page : page }[key];
        if (key === "Home") sc.scrollTo({ top: 0, behavior: "smooth" });
        else if (key === "End") sc.scrollTo({ top: sc.scrollHeight, behavior: "smooth" });
        else sc.scrollBy({ top: by, behavior: key.startsWith("Arrow") ? "auto" : "smooth" });
    }
});

// When a window opens, remember what you were on, and put you back there
// when it closes, so the keyboard carries on where you left off.
(() => {
    const openers = new Map();
    const watch = () => {
        OVERLAY_CLOSERS.forEach(([id]) => {
            const m = document.getElementById(id);
            if (!m) return;
            let wasOpen = m.classList.contains("open");
            new MutationObserver(() => {
                const isOpen = m.classList.contains("open");
                if (isOpen === wasOpen) return;
                wasOpen = isOpen;
                if (isOpen) {
                    const a = document.activeElement;
                    if (a && a !== document.body && !m.contains(a)) openers.set(id, a);
                    // Keys go to the window that just opened, not what's behind it.
                    if (!a || !m.contains(a)) {
                        if (!m.hasAttribute("tabindex")) m.setAttribute("tabindex", "-1");
                        try { m.focus({ preventScroll: true }); } catch (e) {}
                    }
                } else {
                    const a = openers.get(id);
                    openers.delete(id);
                    const here = document.activeElement;
                    if (nvKbUsedKeys && a && a.isConnected && nvKbVisible(a) && (!here || here === document.body || m.contains(here))) {
                        try { a.focus({ preventScroll: true }); } catch (e) {}
                    }
                }
            }).observe(m, { attributes: true, attributeFilter: ["class"] });
        });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch); else watch();
})();

/* =========================================================
   PEOPLE: USER SEARCH AND PUBLIC PROFILES (v1.12.5)
   Everyone starts private. Three switches in Settings > privacy decide
   what other signed-in people can see:
     findable     - a publicProfiles/{uid} doc exists, so search finds you
     showAvatar   - that doc carries your avatar id
     showLibrary  - publicProfiles/{uid}/library holds a copy of your
                    library (titles, posters, status, progress only)
   Nothing else is ever shared: no email, display name, region or dates.
   The Firestore rules enforce the same limits server-side.
========================================================= */
// v1.13.0: everyone can be found by username (Hanu, 19 Dec), so
// findable is always on. The picture and library switches stay, and a
// shared library is only readable by people you've accepted as followers.
// v1.0.0 (Hanu): nothing to choose any more. Every account shows its
// picture, and shares its library with accepted followers.
const PRIVACY_DEFAULTS = { findable: true, showAvatar: true, showLibrary: true };
let publicSyncTimer = null;
let publicLibCache = null; // id -> JSON of what's on the server, after the first sync
let peopleSearchToken = 0;

function getPrivacy() {
    return { ...PRIVACY_DEFAULTS };
}

function renderPrivacySettings() {
    const p = getPrivacy();
    [["showAvatar", "privAvatar"], ["showLibrary", "privLibrary"]].forEach(([key, id]) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        const on = !!p[key];
        btn.classList.toggle("on", on);
        btn.setAttribute("aria-checked", String(on));
        btn.disabled = false;
        const row = btn.closest(".sv-row");
        if (row) row.classList.remove("is-dim");
    });
}

async function togglePrivacy(key) {
    if (!auth || !auth.currentUser) return;
    const prev = getPrivacy();
    if (key === "findable") return;
    state.privacy = { ...prev, [key]: !prev[key] };
    renderPrivacySettings();
    const saved = await saveUserProfile();
    if (!saved) {
        state.privacy = prev;
        renderPrivacySettings();
        showErrorToast("Couldn't save that setting. Check your connection and try again.");
        return;
    }
    const synced = await syncPublicProfile();
    if (!synced) showErrorToast("Saved. Your public profile will catch up next time you open NovaWatch.");
}

function publicItemStatus(item) {
    if (item.type === "movie") return item.watched ? "finished" : "watchlist";
    if (item.isStopped) return "stopped";
    if (isTVFinished(item)) return "finished";
    const prog = getTVProgress(item);
    return prog.watched > 0 ? "watching" : "watchlist";
}

function toPublicItem(item) {
    const out = {
        tmdbId: item.tmdbId,
        type: item.type === "movie" ? "movie" : "tv",
        title: String(item.title || ""),
        poster: typeof item.poster === "string" && item.poster.startsWith("https://image.tmdb.org/") ? item.poster.replace("/w500/", "/w342/") : "",
        year: item.year ? String(item.year) : "",
        status: publicItemStatus(item)
    };
    if (out.type === "tv") {
        const prog = getTVProgress(item);
        out.progress = prog.total > 0 ? Math.round((prog.watched / prog.total) * 100) : 0;
    }
    return out;
}

async function deletePublicLibrary(uid) {
    const snap = await db.collection("publicProfiles").doc(uid).collection("library").get();
    for (let i = 0; i < snap.docs.length; i += 400) {
        const batch = db.batch();
        snap.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
        await batch.commit();
    }
}

async function removePublicProfile(uid) {
    if (!db || !uid) return;
    await deletePublicLibrary(uid);
    await db.collection("publicProfiles").doc(uid).delete();
    publicLibCache = null;
}

function schedulePublicProfileSync(delay = 4000) {
    scheduleWidgetFeedWrite();
    if (!state.username) return;
    clearTimeout(publicSyncTimer);
    publicSyncTimer = setTimeout(() => { syncPublicProfile(); }, delay);
}

// Brings publicProfiles/{uid} in line with the privacy switches. Returns
// false (never throws) when a write fails, e.g. before the rules that
// allow it have been published.
async function syncPublicProfile() {
    try {
        if (!auth || !auth.currentUser || !db || !state.username) return true;
        const uid = auth.currentUser.uid;
        const p = getPrivacy();
        const ref = db.collection("publicProfiles").doc(uid);

        const profile = {
            username: state.username,
            usernameLower: state.username.toLowerCase(),
            showLibrary: !!p.showLibrary
            // v1.0.18: no "last updated" time - it would show others when
            // someone was last active.
        };
        const avatar = getSelectedAvatar();
        if (p.showAvatar && avatar) profile.avatarId = avatar.id;
        // No merge, so a switched-off avatar disappears from the doc.
        try {
            await ref.set(profile);
        } catch (err) {
            // v1.0.0: the rules only allow a public profile for a username
            // this account has reserved. If that reservation went missing
            // (it happened once when the database was emptied), reserve it
            // again - it fails safely if someone else holds the name - and
            // try once more.
            if (!err || err.code !== "permission-denied") throw err;
            const rec = await db.collection("usernames").doc(profile.usernameLower).get();
            if (rec.exists && rec.data() && rec.data().uid === uid) throw err;
            if (rec.exists) throw err;
            await claimUsername(uid, state.username);
            await ref.set(profile);
        }

        if (!p.showLibrary) {
            if (publicLibCache === null || Object.keys(publicLibCache).length) await deletePublicLibrary(uid);
            publicLibCache = {};
            return true;
        }

        if (publicLibCache === null) {
            publicLibCache = {};
            const snap = await ref.collection("library").get();
            snap.forEach(d => { publicLibCache[d.id] = JSON.stringify(d.data()); });
        }

        const wanted = {};
        (state.library || []).forEach(item => {
            if (!item || !item.id || !item.tmdbId || item.isPreview || String(item.id).startsWith("preview-")) return;
            wanted[item.id] = toPublicItem(item);
        });

        const ops = [];
        Object.entries(wanted).forEach(([id, data]) => {
            const json = JSON.stringify(data);
            if (publicLibCache[id] !== json) ops.push({ id, data, json });
        });
        Object.keys(publicLibCache).forEach(id => { if (!wanted[id]) ops.push({ id, del: true }); });

        for (let i = 0; i < ops.length; i += 400) {
            const batch = db.batch();
            ops.slice(i, i + 400).forEach(op => {
                const docRef = ref.collection("library").doc(op.id);
                if (op.del) batch.delete(docRef); else batch.set(docRef, op.data);
            });
            await batch.commit();
            ops.slice(i, i + 400).forEach(op => {
                if (op.del) delete publicLibCache[op.id]; else publicLibCache[op.id] = op.json;
            });
        }
        return true;
    } catch (err) {
        console.warn("Public profile sync failed:", err);
        publicLibCache = null;
        return false;
    }
}

/* =========================================================
   SHARE TO WIDGET (v1.2.0, Hanu's spec)
   The iPhone widget "NovaWatch Up Next" can't sign in, so when the
   "Share to widget" switch in Profile > Your app is on, NovaWatch keeps a
   small public copy of what's coming up at widgetFeeds/{usernameLower}:
   titles, posters, release days and Continue watching, never watch dates
   or history. Turning the switch off deletes it. Every write and delete
   fails silently and never holds up the app.
========================================================= */
const WIDGET_FEED_MAX = 30000;
const WIDGET_REFRESH_MS = 6 * 60 * 60 * 1000;
let widgetFeedTimer = null;
let widgetFeedBusy = false;

function widgetFeedKey(kind) {
    return `nv-widget-${kind}-${auth && auth.currentUser ? auth.currentUser.uid : "x"}`;
}
function widgetPosterPath(url) {
    const m = typeof url === "string" ? url.match(/image\.tmdb\.org\/t\/p\/[^/]+(\/[^/?#]+)/) : null;
    return m ? m[1] : undefined;
}
function widgetLocalDay(date) {
    const r = getDateOnlyParts(date);
    if (isNaN(r.y)) return undefined;
    return `${r.y}-${String(r.m + 1).padStart(2, "0")}-${String(r.d).padStart(2, "0")}`;
}
function buildWidgetFeed(usernameLower) {
    const lib = (state.library || []).filter(i => i && i.tmdbId && !i.isPreview && !String(i.id || "").startsWith("preview-"));
    const cw = getContinueWatchingItems();
    const cwList = [
        ...cw.tvItems.map(e => ({ type: "tv", item: e.show, ep: e.episode })),
        ...cw.movieItems.map(m => ({ type: "movie", item: m, ep: null }))
    ].filter(x => x.item);
    const feed = {
        v: 1,
        u: usernameLower,
        lib: {
            shows: lib.filter(i => i.type !== "movie").length,
            movies: lib.filter(i => i.type === "movie").length,
            watching: cwList.length
        },
        up: [],
        cw: []
    };
    // The same releases Upcoming shows, in the same order, for the next 60 days.
    getUpcomingItems()
        .filter(e => daysUntil(e.type === "tv" ? e.episode.releaseDate : e.item.releaseDate) <= 60)
        .slice(0, 40)
        .forEach(e => {
            const o = { k: e.type === "tv" ? "tv" : "movie", id: Number(e.item.tmdbId), n: String(e.item.title || "") };
            const p = widgetPosterPath(e.item.poster);
            if (p) o.p = p;
            if (o.k === "tv") {
                o.s = Number(e.episode.season);
                o.e = Number(e.episode.number);
                if (e.episode.title) o.en = String(e.episode.title);
            }
            const d = widgetLocalDay(e.type === "tv" ? e.episode.releaseDate : e.item.releaseDate);
            if (d) o.d = d;
            feed.up.push(o);
        });
    // Continue watching in Home's order, with the progress line's percentage.
    cwList.slice(0, 6).forEach(x => {
        const o = { k: x.type, id: Number(x.item.tmdbId), n: String(x.item.title || "") };
        const p = widgetPosterPath(x.item.poster);
        if (p) o.p = p;
        if (x.type === "tv" && x.ep) {
            o.s = Number(x.ep.season);
            o.e = Number(x.ep.number);
        }
        o.pct = x.type === "tv" ? Math.max(0, Math.min(100, Math.round(getTVProgress(x.item).percentage || 0))) : 0;
        feed.cw.push(o);
    });
    // Stay under the size the rules allow: drop the latest releases first.
    let json = JSON.stringify(feed);
    while (json.length >= WIDGET_FEED_MAX && feed.up.length) { feed.up.pop(); json = JSON.stringify(feed); }
    return json;
}
async function writeWidgetFeed() {
    if (state.shareWidget !== true || !auth || !auth.currentUser || !db || !state.username || !libraryLoaded) return false;
    if (widgetFeedBusy) { scheduleWidgetFeedWrite(); return false; }
    widgetFeedBusy = true;
    try {
        const name = state.username.toLowerCase();
        // A different username than last time: take the old copy down first.
        let old = null;
        try { old = localStorage.getItem(widgetFeedKey("name")); } catch (e) {}
        if (old && old !== name) {
            try { await db.collection("widgetFeeds").doc(old).delete(); } catch (e) {}
        }
        await db.collection("widgetFeeds").doc(name).set({
            data: buildWidgetFeed(name),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        try {
            localStorage.setItem(widgetFeedKey("name"), name);
            localStorage.setItem(widgetFeedKey("at"), String(Date.now()));
        } catch (e) {}
        return true;
    } catch (e) {
        return false;
    } finally {
        widgetFeedBusy = false;
    }
}
async function deleteWidgetFeed() {
    if (!auth || !auth.currentUser || !db) return false;
    clearTimeout(widgetFeedTimer);
    const names = new Set();
    if (state.username) names.add(state.username.toLowerCase());
    try { const old = localStorage.getItem(widgetFeedKey("name")); if (old) names.add(old); } catch (e) {}
    let ok = true;
    for (const n of names) {
        try { await db.collection("widgetFeeds").doc(n).delete(); } catch (e) { ok = false; }
    }
    try {
        localStorage.removeItem(widgetFeedKey("name"));
        localStorage.removeItem(widgetFeedKey("at"));
    } catch (e) {}
    return ok;
}
// After a library change: write about 5 seconds later, once things settle.
function scheduleWidgetFeedWrite(delay = 5000) {
    if (state.shareWidget !== true) return;
    clearTimeout(widgetFeedTimer);
    widgetFeedTimer = setTimeout(() => { writeWidgetFeed(); }, delay);
}
// When NovaWatch opens or comes back to the front: rewrite it if the last
// write was more than 6 hours ago, so release days roll forward.
function refreshWidgetFeedIfStale() {
    if (state.shareWidget !== true || !libraryLoaded) return;
    let at = 0;
    try { at = Number(localStorage.getItem(widgetFeedKey("at"))) || 0; } catch (e) {}
    if (Date.now() - at > WIDGET_REFRESH_MS) writeWidgetFeed();
}
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshWidgetFeedIfStale();
});
function renderShareWidgetSwitch() {
    const btn = document.getElementById("shareWidgetSwitch");
    if (!btn) return;
    const on = state.shareWidget === true;
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-checked", String(on));
}
async function toggleShareWidget() {
    if (!auth || !auth.currentUser) return;
    const prev = state.shareWidget === true;
    state.shareWidget = !prev;
    renderShareWidgetSwitch();
    const saved = await saveUserProfile();
    if (!saved) {
        state.shareWidget = prev;
        renderShareWidgetSwitch();
        showErrorToast("Couldn't save that setting. Check your connection and try again.");
        return;
    }
    if (state.shareWidget) writeWidgetFeed(); else deleteWidgetFeed();
}

function avatarSrcFor(avatarId) {
    const a = AVATAR_OPTIONS.find(o => o.id === avatarId);
    return a ? a.src : null;
}

function personAvatarHTML(person, cls) {
    const src = avatarSrcFor(person.avatarId);
    const initial = escapeHTML(String(person.username || "?").charAt(0).toUpperCase());
    return `<span class="${cls}">${src ? `<img src="${src}" alt="" decoding="async" loading="lazy">` : initial}</span>`;
}

async function searchPeople(query) {
    if (!auth || !auth.currentUser || !db) return [];
    const term = query.replace(/^@+/, "").trim().toLowerCase();
    if (!term || !/^[a-z0-9._]+$/.test(term)) return [];
    const snap = await db.collection("publicProfiles")
        .orderBy("usernameLower")
        .startAt(term)
        .endAt(term + "\uf8ff")
        .limit(10)
        .get();
    return snap.docs.map(d => ({ uid: d.id, ...d.data() }));
}

function peopleResultsHTML(people) {
    if (!people.length) return "";
    const me = auth && auth.currentUser ? auth.currentUser.uid : null;
    return `<div class="people-results">
        <div class="people-label">people</div>
        ${people.map(person => `
            <button class="person-row" type="button" data-uid="${escapeHTML(person.uid)}" onclick="openUserProfile(this.dataset.uid)">
                ${personAvatarHTML(person, "person-av")}
                <span class="person-text">
                    <span class="person-name">@${escapeHTML(person.username || "")}</span>
                    <span class="person-sub">${person.uid === me ? "You" : followLabel(person.uid)}</span>
                </span>
                <svg class="icon person-chev" viewBox="0 0 24 24"><path d="M9 18l6-6-6-6"/></svg>
            </button>`).join("")}
    </div>`;
}

const PUBLIC_STATUS_GROUPS = [
    ["watching", "watching"],
    ["watchlist", "up next"],
    ["finished", "finished"],
    ["stopped", "stopped"]
];

// v1.13.1: a person opens the way a show does. A big picture on top
// (their avatar, blown up and softened, the way a show has its backdrop),
// their name under it, the follow button where a show has Add to
// library, a row of numbers, then their shared library as poster rows.
async function openUserProfile(uid) {
    const modal = document.getElementById("userProfileModal");
    const body = document.getElementById("userProfileBody");
    if (!modal || !body || !uid) return;
    body.innerHTML = `<div class="pp-hero pp-hero-loading"><span class="pp-av skeleton"></span></div><div class="pp-main" aria-busy="true">
        <div class="up-kicker">profile</div>
        <h2 class="pp-name">${skText("46%")}</h2>
        <div class="pp-sub">${skText("34%")}</div>
        <div class="pp-actions">${skBtn("Follow", "action-button pp-action")}</div>
        <section class="pp-group"><div class="pub-label">${skText("120px")}</div><div class="mq-rail">${Array.from({ length: 6 }, () => skPosterTile(true)).join("")}</div></section></div>`;
    if (!modal.classList.contains("open")) {
        modal.classList.add("open");
        lockBodyScroll("userProfileModal");
    }
    const sheet = modal.querySelector(".modal-sheet");
    if (sheet) sheet.scrollTop = 0;
    try {
        const doc = await db.collection("publicProfiles").doc(uid).get();
        if (!doc.exists) {
            body.innerHTML = `<div class="pp-hero"></div><div class="pp-main">${emptyState("Profile not available", "This person has deleted their account or their profile is no longer shared.", null, 'search')}</div>`;
            return;
        }
        const person = { uid, ...doc.data() };
        rememberPerson(person);
        const me = auth.currentUser ? auth.currentUser.uid : null;
        const isMe = uid === me;
        const rel = followRelation(uid);
        const name = escapeHTML(person.username || "");
        let libHTML = `<p class="pp-note">${isMe ? "Your library is shared with the people you accept as followers." : "This library is private."}</p>`;
        if (!isMe && person.showLibrary && rel !== "following") {
            libHTML = `<p class="pp-note">${rel === "requested" ? "Your request is waiting. You'll see their library once they accept." : `Follow @${name} to see their library once they accept.`}</p>`;
        }
        let items = null;
        if (person.showLibrary && (isMe || rel === "following")) {
            const snap = await db.collection("publicProfiles").doc(uid).collection("library").get();
            items = snap.docs.map(d => d.data());
            libHTML = items.length ? PUBLIC_STATUS_GROUPS.map(([key, label]) => {
                const group = items.filter(i => i.status === key).sort((a, b) => String(a.title).localeCompare(String(b.title)));
                if (!group.length) return "";
                return `<section class="pp-group">
                    <div class="pub-label">${label} <span>${group.length}</span></div>
                    <div class="mq-rail" role="list">${group.map(i => {
                        const poster = typeof i.poster === "string" && i.poster.startsWith("https://image.tmdb.org/") ? i.poster : "";
                        const type = i.type === "movie" ? "movie" : "tv";
                        const id = Number(i.tmdbId) || 0;
                        const pct = type === "tv" && typeof i.progress === "number" ? Math.max(0, Math.min(100, i.progress)) : (key === "finished" ? 100 : 0);
                        const meta = type === "tv" && key === "watching" ? `${pct}% watched` : `${escapeHTML(i.year || "")}${i.year ? " · " : ""}${type === "tv" ? "Show" : "Movie"}`;
                        return `<div class="mq-tile" role="listitem" tabindex="0" onclick="openSearchResultDetails(${id}, '${type}')">
                            <div class="mq-pw">${poster ? `<img class="mq-poster" src="${poster}" alt="" loading="lazy" decoding="async">` : `<div class="mq-poster mq-noposter">${escapeHTML(i.title || "")}</div>`}</div>
                            ${type === "tv" && key !== "watchlist" ? `<div class="mq-line"><i style="width:${pct}%"></i></div>` : ""}
                            <b class="mq-title">${escapeHTML(i.title || "")}</b>
                            <span class="mq-meta">${meta}</span>
                        </div>`;
                    }).join("")}</div>
                </section>`;
            }).join("") : `<p class="pp-note">${isMe ? "Nothing in your library yet." : "Nothing in this library yet."}</p>`;
        }
        const src = avatarSrcFor(person.avatarId);
        const count = (k) => items ? items.filter(i => i.status === k).length : null;
        // v1.0.29: their numbers as one line under the name, like your own
        // Profile top, instead of boxed chips.
        const nItems = items ? items.length : 0;
        const statLine = items ? `${nItems} ${nItems === 1 ? "title" : "titles"} · ${count("watching")} watching · ${count("finished")} finished` : "";
        const stats = "";
        const sub = (isMe ? "This is how others see you" : followLabel(uid)) + (statLine ? ` · ${statLine}` : "");
        const action = isMe
            ? `<button class="action-button pp-action" type="button" onclick="closeUserProfile(); openSettingsSheet()">Edit in Profile</button>`
            : followButtonHTML(uid, "action-button pp-action");
        body.innerHTML = `
            <div class="pp-hero"${src ? ` style="--pp-img:url('${src}')"` : ""}>
                ${personAvatarHTML(person, "pp-av")}
            </div>
            <div class="pp-main">
                <div class="up-kicker">profile</div>
                <h2 class="pp-name">@${name}</h2>
                <div class="pp-sub">${escapeHTML(sub)}</div>
                <div class="pp-actions">${action}</div>
                ${stats}
                ${libHTML}
            </div>`;
    } catch (err) {
        console.warn("Couldn't load profile:", err);
        body.innerHTML = `<div class="pp-hero"></div><div class="pp-main">${emptyState("Couldn't load this profile", "Check your connection and try again.", { label: "Try again", onclick: `openUserProfile('${escapeHTML(uid)}')` }, 'search')}</div>`;
    }
}

function closeUserProfile() {
    const modal = document.getElementById("userProfileModal");
    if (!modal) return;
    modal.classList.remove("open");
    unlockBodyScroll("userProfileModal");
}

function closeUserProfileOutside(event) {
    if (event.target.id === "userProfileModal") closeUserProfile();
}

/* =========================================================
   FOLLOWING (v1.13.0)
   Ask to follow: a request is one followRequests/{from}_{to} doc. The
   person asked accepts it (status "accepted") or declines it (deleted).
   Either side can end it later by deleting it. A shared library is only
   readable by accepted followers - the Firestore rules check this doc.
   Only from, to, status and the two dates are stored: no names, emails
   or anything else. Names and pictures come from publicProfiles.
========================================================= */
const FOLLOW_COL = "followRequests";
let followOut = {};   // toUid -> { status }
let followIn = {};    // fromUid -> { status }
// v1.0.23: until both follow lists have answered, People shows skeleton rows.
let followOutLoaded = false, followInLoaded = false;
let followUnsubs = [];
const peopleCache = {}; // uid -> public profile
let peopleWatching = null; // [{ person, item }] for the People page
let peopleSearchTimer = null;

function rememberPerson(person) { if (person && person.uid) peopleCache[person.uid] = person; }

function followRelation(uid) {
    const o = followOut[uid];
    if (!o) return "none";
    return o.status === "accepted" ? "following" : "requested";
}
function followLabel(uid) {
    const rel = followRelation(uid);
    if (rel === "following") return "Following";
    if (rel === "requested") return "Requested";
    if (followIn[uid] && followIn[uid].status === "accepted") return "Follows you";
    if (followIn[uid]) return "Wants to follow you";
    return "Not following";
}
function followButtonHTML(uid, cls = "") {
    const rel = followRelation(uid);
    const label = rel === "following" ? "Following" : rel === "requested" ? "Requested" : "Follow";
    const pri = rel === "none" ? " is-primary" : "";
    return `<button class="ppl-btn${pri} ${cls}" type="button" data-follow-uid="${escapeHTML(uid)}" onclick="event.stopPropagation(); onFollowButton(this.dataset.followUid)">${label}</button>`;
}

function stopFollowListeners() {
    followUnsubs.forEach(u => { try { u(); } catch (e) {} });
    followUnsubs = [];
    followOut = {};
    followIn = {};
    followOutLoaded = followInLoaded = false;
    peopleWatching = null;
    peopleNewAccepts = [];
}

function startFollowListeners() {
    stopFollowListeners();
    if (!auth || !auth.currentUser || !db) return;
    const uid = auth.currentUser.uid;
    const col = db.collection(FOLLOW_COL);
    const onErr = err => { console.warn("Following isn't available yet:", err && err.code); followOutLoaded = followInLoaded = true; onFollowChange(); };
    followUnsubs.push(col.where("from", "==", uid).onSnapshot(snap => {
        followOut = {};
        followOutLoaded = true;
        snap.forEach(d => { const x = d.data(); if (x && x.to) followOut[x.to] = { status: x.status }; });
        peopleWatching = null;
        onFollowChange();
    }, onErr));
    followUnsubs.push(col.where("to", "==", uid).onSnapshot(snap => {
        followIn = {};
        followInLoaded = true;
        snap.forEach(d => { const x = d.data(); if (x && x.from) followIn[x.from] = { status: x.status }; });
        onFollowChange();
    }, onErr));
}

function pendingRequestCount() {
    return Object.values(followIn).filter(x => x.status === "pending").length;
}

// v1.13.1: "@maya accepted your follow request" shows on the People
// badge until you open People. Which accepts you've seen is kept on this
// device; the first time, everything already accepted counts as seen.
let peopleNewAccepts = [];
function seenAcceptsKey() { return auth && auth.currentUser ? `novawatch-seenAccepts-${auth.currentUser.uid}` : ""; }
function getSeenAccepts() {
    const key = seenAcceptsKey();
    if (!key) return null;
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}
function setSeenAccepts(list) {
    const key = seenAcceptsKey();
    if (!key) return;
    try { localStorage.setItem(key, JSON.stringify(list)); } catch (e) {}
}
function acceptedOut() { return Object.keys(followOut).filter(u => followOut[u].status === "accepted"); }
function unseenAccepts() {
    const seen = getSeenAccepts();
    if (seen === null) { setSeenAccepts(acceptedOut()); return []; }
    return acceptedOut().filter(u => !seen.includes(u));
}
function markAcceptsSeen() {
    const fresh = unseenAccepts();
    if (fresh.length) peopleNewAccepts = [...new Set([...peopleNewAccepts, ...fresh])];
    setSeenAccepts(acceptedOut());
    onFollowBadges();
}
function onFollowBadges() {
    const n = pendingRequestCount() + unseenAccepts().length;
    document.querySelectorAll(".ppl-badge").forEach(b => {
        b.textContent = n ? String(n) : "";
        b.hidden = !n;
        b.classList.toggle("has", !!n);
    });
}

function onFollowChange() {
    // v1.0.17: People is part of Profile.
    const prof = document.getElementById("settingsModal");
    const onPage = !!(prof && prof.classList.contains("active"));
    if (onPage) markAcceptsSeen();
    onFollowBadges();
    if (onPage) renderPeople();
}

async function onFollowButton(uid) {
    if (!auth || !auth.currentUser || !uid || uid === auth.currentUser.uid) return;
    const me = auth.currentUser.uid;
    const ref = db.collection(FOLLOW_COL).doc(`${me}_${uid}`);
    const rel = followRelation(uid);
    try {
        if (rel === "none") {
            followOut[uid] = { status: "pending" };
            refreshFollowButtons(uid);
            await ref.set({ from: me, to: uid, status: "pending", createdAt: new Date().toISOString() });
        } else {
            const who = peopleCache[uid] ? `@${peopleCache[uid].username}` : "them";
            const ok = await nvConfirm(rel === "following" ? `Stop following ${who}?` : `Cancel your request to ${who}?`,
                rel === "following" ? "You won't see their library any more." : "They won't see your request any more.",
                rel === "following" ? "Unfollow" : "Cancel request");
            if (!ok) return;
            delete followOut[uid];
            refreshFollowButtons(uid);
            await ref.delete();
        }
    } catch (err) {
        console.warn("Follow change failed:", err);
        showErrorToast("Couldn't update that right now. Check your connection and try again.");
        startFollowListeners();
    }
}

async function answerFollowRequest(fromUid, accept) {
    if (!auth || !auth.currentUser || !fromUid) return;
    const ref = db.collection(FOLLOW_COL).doc(`${fromUid}_${auth.currentUser.uid}`);
    try {
        if (accept) {
            followIn[fromUid] = { status: "accepted" };
            renderPeople();
            await ref.update({ status: "accepted", acceptedAt: new Date().toISOString() });
        } else {
            delete followIn[fromUid];
            renderPeople();
            await ref.delete();
        }
    } catch (err) {
        console.warn("Answering a follow request failed:", err);
        showErrorToast("Couldn't update that right now. Check your connection and try again.");
        startFollowListeners();
    }
}

async function removeFollower(fromUid) {
    const who = peopleCache[fromUid] ? `@${peopleCache[fromUid].username}` : "this person";
    const ok = await nvConfirm(`Remove ${who} as a follower?`, "They won't see your library any more. They can ask to follow you again.", "Remove");
    if (ok) answerFollowRequest(fromUid, false);
}

function refreshFollowButtons(uid) {
    document.querySelectorAll(`[data-follow-uid="${CSS.escape(uid)}"]`).forEach(b => {
        const rel = followRelation(uid);
        b.textContent = rel === "following" ? "Following" : rel === "requested" ? "Requested" : "Follow";
        b.classList.toggle("is-primary", rel === "none");
    });
}

// A small yes/no window, full screen on phones like every other window.
function nvConfirm(title, text, yesLabel) {
    return new Promise(resolve => {
        const wrap = document.createElement("div");
        // v1.0.28: added first and opened a frame later, so it grows in like
        // every other popup, and shrinks away before it's removed.
        wrap.className = "confirm-overlay nv-confirm" + (document.documentElement.classList.contains("nv-motion") ? "" : " open");
        wrap.innerHTML = `<div class="confirm-card"><div class="confirm-title"></div><p class="confirm-message"></p>
            <div class="confirm-actions"><button class="confirm-btn cancel" type="button">Not now</button><button class="confirm-btn danger" type="button"></button></div></div>`;
        wrap.querySelector(".confirm-title").textContent = title;
        wrap.querySelector(".confirm-message").textContent = text;
        wrap.querySelector(".confirm-btn.danger").textContent = yesLabel;
        let finished = false;
        const done = v => {
            if (finished) return;
            finished = true;
            wrap.classList.remove("open");
            resolve(v);
            const motion = document.documentElement.classList.contains("nv-motion");
            setTimeout(() => wrap.remove(), motion ? 450 : 0);
        };
        wrap.querySelector(".confirm-btn.cancel").onclick = () => done(false);
        wrap.querySelector(".confirm-btn.danger").onclick = () => done(true);
        wrap.addEventListener("click", e => { if (e.target === wrap) done(false); });
        document.body.appendChild(wrap);
        requestAnimationFrame(() => { if (!finished) wrap.classList.add("open"); });
    });
}

async function getPeople(uids) {
    const missing = uids.filter(u => !peopleCache[u]);
    await Promise.all(missing.map(async u => {
        try {
            const d = await db.collection("publicProfiles").doc(u).get();
            if (d.exists) rememberPerson({ uid: u, ...d.data() });
        } catch (e) {}
    }));
    return uids.map(u => peopleCache[u]).filter(Boolean);
}

async function loadPeopleWatching() {
    const following = Object.keys(followOut).filter(u => followOut[u].status === "accepted");
    const people = await getPeople(following);
    const rows = [];
    await Promise.all(people.filter(p => p.showLibrary).map(async person => {
        try {
            const snap = await db.collection("publicProfiles").doc(person.uid).collection("library").where("status", "==", "watching").limit(3).get();
            snap.forEach(d => rows.push({ person, item: d.data() }));
        } catch (e) {}
    }));
    rows.sort((a, b) => String(a.person.username).localeCompare(String(b.person.username)));
    peopleWatching = rows;
}

function openPeople() {
    openProfilePeople();
}
// Kept for older callers: People is a page now, so "closing" it goes
// back to Explore, where phones open it from.
function closePeople() {
    showPage("discover");
}

function personRowHTML(person, sub, right, cls = "") {
    return `<div class="ppl-row ${cls}" data-uid="${escapeHTML(person.uid)}" onclick="openUserProfile(this.dataset.uid)" role="button" tabindex="0">
        ${personAvatarHTML(person, "ppl-av")}
        <span class="ppl-text"><b>@${escapeHTML(person.username || "")}</b><span>${sub}</span></span>
        ${right || ""}
    </div>`;
}

async function renderPeople() {
    const body = document.getElementById("peopleBody");
    if (!body || !auth || !auth.currentUser) return;
    const pendingIn = Object.keys(followIn).filter(u => followIn[u].status === "pending");
    const followers = Object.keys(followIn).filter(u => followIn[u].status === "accepted");
    const following = Object.keys(followOut);
    await getPeople([...new Set([...pendingIn, ...followers, ...following])]);
    if (peopleWatching === null) {
        body.dataset.loading = "1";
        loadPeopleWatching().then(() => { delete body.dataset.loading; renderPeople(); });
    }
    const sec = (label, count, inner, cls = "") => inner ? `<section class="ppl-sec ${cls}"><div class="people-label">${label}${count ? ` <em>${count}</em>` : ""}</div>${inner}</section>` : "";

    const reqHTML = pendingIn.map(u => peopleCache[u]).filter(Boolean).map(p => personRowHTML(p, "Wants to follow you",
        `<span class="ppl-acts"><button class="ppl-btn is-primary" type="button" onclick="event.stopPropagation(); answerFollowRequest('${escapeHTML(p.uid)}', true)">Accept</button>
         <button class="ppl-btn" type="button" onclick="event.stopPropagation(); answerFollowRequest('${escapeHTML(p.uid)}', false)">Decline</button></span>`, "is-req")).join("");

    let watchHTML = "";
    if (peopleWatching && peopleWatching.length) {
        watchHTML = peopleWatching.map(({ person, item }) => {
            const poster = typeof item.poster === "string" && item.poster.startsWith("https://image.tmdb.org/") ? item.poster : "";
            const pct = typeof item.progress === "number" ? item.progress : 0;
            const type = item.type === "movie" ? "movie" : "tv";
            return `<div class="mq-tile ppl-wtile" role="listitem" tabindex="0" onclick="openSearchResultDetails(${Number(item.tmdbId) || 0}, '${type}')">
                <div class="mq-pw">${poster ? `<img class="mq-poster" src="${poster}" alt="" loading="lazy" decoding="async">` : `<div class="mq-poster mq-noposter">${escapeHTML(item.title || "")}</div>`}
                    ${personAvatarHTML(person, "ppl-wav")}</div>
                ${type === "tv" ? `<div class="mq-line"><i style="width:${pct}%"></i></div>` : ""}
                <b class="mq-title">${escapeHTML(item.title || "")}</b>
                <span class="mq-meta">@${escapeHTML(person.username || "")}${type === "tv" ? ` · ${pct}%` : ""}</span>
            </div>`;
        }).join("");
    } else if (peopleWatching && following.some(u => followOut[u].status === "accepted")) {
        watchHTML = `<p class="ppl-note">Nobody you follow is sharing a show they're watching right now.</p>`;
    }

    const followingHTML = following.map(u => peopleCache[u]).filter(Boolean)
        .sort((a, b) => String(a.username).localeCompare(String(b.username)))
        .map(p => personRowHTML(p, followRelation(p.uid) === "following" ? (p.showLibrary ? "Shares their library" : "Library private") : "Waiting for them to accept", followButtonHTML(p.uid))).join("");

    const followersHTML = followers.map(u => peopleCache[u]).filter(Boolean)
        .sort((a, b) => String(a.username).localeCompare(String(b.username)))
        .map(p => personRowHTML(p, "Follows you", `<button class="ppl-btn" type="button" onclick="event.stopPropagation(); removeFollower('${escapeHTML(p.uid)}')">Remove</button>`)).join("");

    const me = auth.currentUser.uid;
    const myProfile = peopleCache[me];
    if (!myProfile) getPeople([me]).then(list => { if (list.length) renderPeople(); });

    const newHTML = peopleNewAccepts.map(u => peopleCache[u]).filter(Boolean)
        .map(p => personRowHTML(p, "Accepted your follow request", "")).join("");

    const statsEl = document.getElementById("pplStats");
    // v1.0.6: one line of numbers under the title, like Home's top.
    const nFollowing = following.filter(u => followOut[u].status === "accepted").length;
    if (statsEl) setInnerHTMLIfChanged(statsEl, `${nFollowing} following · ${followers.length} ${followers.length === 1 ? "follower" : "followers"} · ${pendingIn.length} ${pendingIn.length === 1 ? "request" : "requests"}`);

    const note = (t) => `<p class="ppl-none">${t}</p>`;
    setInnerHTMLIfChanged(body, `
        <div id="peopleSearchResults"></div>
        ${sec("New", "", newHTML)}
        ${sec("Watching now", "", watchHTML && watchHTML.includes("mq-tile") ? `<div class="ex-grid ppl-watch-grid" role="list">${watchHTML}</div>` : watchHTML)}
        ${!(followOutLoaded && followInLoaded) ? sec("People", "", skPersonRow().repeat(3)) : sec("People", pendingIn.length + following.length + followers.length, (reqHTML + followingHTML + followersHTML) || note("No one yet. Type @ and a username in Explore's search to find friends."))}`);
    const input = document.getElementById("peopleSearchInput");
    if (input && input.value.trim()) runPeopleSearch(input.value);
}

function onPeopleSearchInput(value) {
    const input = document.getElementById("peopleSearchInput");
    if (input && input.parentElement) input.parentElement.classList.toggle("has-text", !!String(value || "").length);
    clearTimeout(peopleSearchTimer);
    peopleSearchTimer = setTimeout(() => runPeopleSearch(value), 250);
}

async function runPeopleSearch(value) {
    const box = document.getElementById("peopleSearchResults");
    if (!box) return;
    const q = String(value || "").trim();
    if (!q) { box.innerHTML = ""; return; }
    const token = ++peopleSearchToken;
    let people = [];
    try { people = await searchPeople(q); } catch (e) { people = []; }
    if (token !== peopleSearchToken) return;
    const me = auth && auth.currentUser ? auth.currentUser.uid : null;
    people.forEach(rememberPerson);
    box.innerHTML = `<section class="ppl-sec"><div class="people-label">Results</div>${people.length
        ? people.map(p => personRowHTML(p, p.uid === me ? "You" : followLabel(p.uid), p.uid === me ? "" : followButtonHTML(p.uid))).join("")
        : `<p class="ppl-note">Nobody's username starts with "${escapeHTML(q.replace(/^@+/, ""))}". Check the spelling and try again.</p>`}</section>`;
}

async function deleteMyFollowDocs(uid) {
    if (!db || !uid) return;
    for (const field of ["from", "to"]) {
        try {
            const snap = await db.collection(FOLLOW_COL).where(field, "==", uid).get();
            for (let i = 0; i < snap.docs.length; i += 400) {
                const batch = db.batch();
                snap.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
                await batch.commit();
            }
        } catch (e) { console.warn("Couldn't remove follow records:", e); }
    }
}

// v1.0.24 (Hanu): no hover text anywhere. Every title="" (which browsers
// show as a hover bubble) is taken off as soon as it appears; a button
// with no words of its own keeps it as its name for screen readers.
(function removeHoverText() {
    const strip = (el) => {
        if (!el || el.nodeType !== 1 || el.tagName === "IFRAME") return;
        const t = el.getAttribute("title");
        if (t === null) return;
        el.removeAttribute("title");
        if (t.trim() && !el.getAttribute("aria-label") && el.matches("button, a, [role='button']") && !el.textContent.trim()) {
            el.setAttribute("aria-label", t);
        }
    };
    const scan = (root) => {
        if (!root || root.nodeType !== 1) return;
        if (root.hasAttribute("title")) strip(root);
        root.querySelectorAll("[title]").forEach(strip);
        // An SVG's own <title> also shows as hover text.
        root.querySelectorAll("svg title").forEach(t => t.remove());
    };
    const start = () => {
        scan(document.body);
        new MutationObserver(list => {
            list.forEach(m => {
                if (m.type === "attributes") strip(m.target);
                else m.addedNodes.forEach(scan);
            });
        }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });
    };
    if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();


/* =====================================================
   COLLECTIONS (v1.0.4)
   A film that belongs to a TMDB collection (The Avengers Collection,
   Harry Potter and so on) shows a row with the collection's picture;
   tapping it lists every film in it, in release order.
===================================================== */
const collectionInfoCache = new Map();

function collectionRowHTML(item) {
    const info = item.collectionId ? collectionInfoCache.get(item.collectionId) : null;
    const pic = info && (info.backdrop_path || info.poster_path);
    const name = (info && info.name) || item.collectionName || "Collection";
    const count = info && info.parts ? `${info.parts.length} movies` : "See every movie";
    return `<button class="nv-collection" type="button" onclick="openCollection()" ${item.collectionId ? "" : "disabled"}>
        <span class="nv-collection-pic">${pic ? `<img src="https://image.tmdb.org/t/p/w300${pic}" alt="" loading="lazy" decoding="async">` : ""}</span>
        <span class="nv-collection-text"><span class="nv-collection-k">Part of</span><b>${escapeHTML(name)}</b><span class="nv-collection-sub">${escapeHTML(count)}</span></span>
        <svg class="icon nv-collection-chev" viewBox="0 0 24 24"><path d="M9 18l6-6-6-6"/></svg>
    </button>`;
}

function refreshCollectionRow(item) {
    if (!currentItem || currentItem.id !== item.id) return;
    if (item !== currentItem) { currentItem.collectionId = item.collectionId; currentItem.collectionName = item.collectionName; }
    const el = document.getElementById("modalExtraInfo");
    if (!el) return;
    el.innerHTML = collectionRowHTML(item);
    el.style.display = "flex";
}

async function fetchCollectionInfo(id) {
    if (collectionInfoCache.has(id)) return collectionInfoCache.get(id);
    const r = await fetch(`https://api.themoviedb.org/3/collection/${id}?api_key=${TMDB_API_KEY}`);
    if (!r.ok) throw new Error("collection " + r.status);
    const data = await r.json();
    collectionInfoCache.set(id, data);
    return data;
}

async function loadCollectionIdFor(item) {
    try {
        if (!item.tmdbId) return;
        const r = await fetch(`https://api.themoviedb.org/3/movie/${item.tmdbId}?api_key=${TMDB_API_KEY}`);
        if (!r.ok) return;
        const data = await r.json();
        if (!data.belongs_to_collection) return;
        item.collectionId = data.belongs_to_collection.id;
        item.collectionName = data.belongs_to_collection.name;
        await fetchCollectionInfo(item.collectionId).catch(() => {});
        refreshCollectionRow(item);
    } catch (e) {}
}

async function openCollection() {
    if (!currentItem || !currentItem.collectionId) return;
    const modal = document.getElementById("collectionModal");
    const body = document.getElementById("collectionBody");
    if (!modal || !body) return;
    body.innerHTML = `<div class="nv-coll-hero skeleton"></div><div class="up-kicker">collection</div>
        <h2 class="nv-coll-title">${skText("60%")}<span class="nv-accent">${skText("30%")}</span></h2>
        <p class="nv-coll-about">${skText("100%")}<br>${skText("72%")}</p>
        <div class="nv-grid nv-coll-grid" aria-busy="true">${Array.from({ length: 5 }, () => skPosterTile()).join("")}</div>`;
    modal.classList.add("open");
    lockBodyScroll("collectionModal");
    let info;
    try { info = await fetchCollectionInfo(currentItem.collectionId); }
    catch (e) { body.innerHTML = emptyState("Couldn't load this collection", "TMDB didn't answer. Check your connection and try again."); return; }
    const parts = (info.parts || []).slice().sort((a, b) => String(a.release_date || "9999").localeCompare(String(b.release_date || "9999")));
    const inLib = (id) => (state.library || []).find(i => i.type === 'movie' && i.tmdbId === id);
    const tiles = parts.map(m => {
        const own = inLib(m.id);
        const tag = own ? (own.watched ? "Watched" : "In library") : "";
        const year = m.release_date ? m.release_date.slice(0, 4) : "Date to come";
        return `<div class="mq-tile" role="listitem" tabindex="0" onclick="closeCollection(); openSearchResultDetails(${m.id}, 'movie')" aria-label="${escapeHTML(m.title || '')}">
            <div class="mq-pw">${m.poster_path ? `<img class="mq-poster" src="https://image.tmdb.org/t/p/w342${m.poster_path}" alt="" loading="lazy" decoding="async">` : `<div class="mq-poster mq-noposter">${escapeHTML(m.title || '')}</div>`}
            ${tag ? `<span class="up-tile-tag">${tag}</span>` : ""}</div>
            <b class="mq-title">${escapeHTML(m.title || '')}</b>
            <span class="mq-meta">${escapeHTML(year)}</span>
        </div>`;
    }).join("");
    const owned = parts.filter(m => inLib(m.id)).length;
    const pic = info.backdrop_path || info.poster_path;
    body.innerHTML = `
        <div class="nv-coll-hero">${pic ? `<img src="https://image.tmdb.org/t/p/w1280${pic}" alt="" decoding="async">` : ""}</div>
        <div class="up-kicker">collection</div>
        <h2 class="nv-coll-title">${escapeHTML(info.name || "")}<span class="nv-accent">${parts.length} movie${parts.length === 1 ? "" : "s"}${owned ? `, ${owned} in your library` : ""}.</span></h2>
        ${info.overview ? `<p class="nv-coll-about">${escapeHTML(info.overview)}</p>` : ""}
        <div class="nv-grid nv-coll-grid" role="list">${tiles}</div>`;
}

function closeCollection() {
    const modal = document.getElementById("collectionModal");
    if (!modal || !modal.classList.contains("open")) return;
    modal.classList.remove("open");
    unlockBodyScroll("collectionModal");
}

/* =========================================================
   POPUP MOTION (v1.0.27, Hanu)
   Every popup grows out of whatever was tapped to open it (a poster, an
   episode row, a button) and shrinks back into it when it closes. Works
   from the overlays' own "open" class, so each open/close function stays
   as it is. Full-screen sheets are revealed with a clip-path; smaller
   cards and sheets fly from the tapped spot (transform + opacity only).
   Off when the device asks for reduced motion.
========================================================= */
(function () {
    const root = document.documentElement;
    const rm = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
    const on = () => !rm.matches && !!window.Element.prototype.animate;
    const sync = () => root.classList.toggle('nv-motion', on());
    sync(); if (rm.addEventListener) rm.addEventListener('change', sync);

    const OVERLAY = '.modal, .confirm-overlay, .nv-trailer';
    const SHEET = '.modal-sheet, .confirm-card, .nv-trailer-inner';
    const EASE = 'cubic-bezier(.22,1,.36,1)';
    const OPEN_MS = 520, CLOSE_MS = 400;
    let last = null;

    document.addEventListener('click', e => {
        const host = e.target.closest('.card, .continue-card, .mq-tile, .mq-row, .spotlight, .episode, button, a, [role="button"], [onclick]');
        if (!host) return;
        const poster = host.matches('button, a') ? null : host.querySelector('.poster, .mq-poster');
        const el = poster || host;
        const keyed = host.closest('[data-id], [data-item-id], [data-ep-id]');
        let key = null;
        if (keyed) {
            const a = ['data-ep-id', 'data-id', 'data-item-id'].find(n => keyed.hasAttribute(n));
            key = `[${a}="${CSS.escape(keyed.getAttribute(a))}"]` + (poster ? ' .poster' : '');
        }
        last = { el, key, t: performance.now() };
    }, true);

    const shown = el => {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        return r.width > 8 && r.height > 8 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    };
    const find = (src, modal) => {
        if (!src) return null;
        if (shown(src.el) && !modal.contains(src.el)) return src.el;
        if (!src.key) return null;
        const hit = [...document.querySelectorAll(src.key)].find(el => !el.closest(OVERLAY) && shown(el));
        return hit || null;
    };
    const radius = el => parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    // The tapped thing can sit partly outside a sheet that doesn't fill the
    // screen (desktop), so its box is pulled inside the sheet first.
    const inset = (s, r, rad) => {
        const c = (v, a, b) => Math.min(Math.max(v, a), b);
        const w = Math.max(24, Math.min(r.width, s.width)), h = Math.max(24, Math.min(r.height, s.height));
        const left = c(r.left, s.left, s.right - w), top = c(r.top, s.top, s.bottom - h);
        return `inset(${top - s.top}px ${s.right - left - w}px ${s.bottom - top - h}px ${left - s.left}px round ${rad}px)`;
    };
    const fullFor = sheet => `inset(0px 0px 0px 0px round ${radius(sheet)}px)`;
    const isFull = s => s.width * s.height >= innerWidth * innerHeight * 0.5;
    const fly = (s, r) => {
        const dx = (r.left + r.width / 2) - (s.left + s.width / 2);
        const dy = (r.top + r.height / 2) - (s.top + s.height / 2);
        const k = Math.max(0.25, Math.min(1, Math.min(r.width / s.width, r.height / s.height)));
        return `translate(${dx}px, ${dy}px) scale(${k})`;
    };
    const stop = (...els) => els.forEach(el => el && el.getAnimations().forEach(a => a.cancel()));
    const inner = sheet => [...sheet.children].filter(c => !c.matches('.modal-header-nav, .modal-backdrop-header'));

    function grow(modal) {
        const sheet = modal.querySelector(SHEET);
        modal.classList.remove('nv-closing');
        stop(modal, sheet);
        if (sheet) inner(sheet).forEach(c => stop(c));
        const src = last && performance.now() - last.t < 700 ? last : null;
        last = null;
        const from = src && !modal.contains(src.el) && shown(src.el) ? src.el : null;
        modal._nvSrc = from ? src : null;
        if (!sheet) { modal.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' }); return; }
        const s = sheet.getBoundingClientRect();
        const full = isFull(s);
        modal.animate([{ opacity: 0 }, { opacity: 1 }], { duration: from && full ? 160 : 240, easing: 'ease-out' });
        if (from && full) {
            window.nvGrowUntil = Date.now() + OPEN_MS;
            sheet.scrollTop = 0;
            sheet.animate([{ clipPath: inset(s, from.getBoundingClientRect(), radius(from) || 12) }, { clipPath: fullFor(sheet) }], { duration: OPEN_MS, easing: EASE });
            inner(sheet).forEach(c => c.animate([{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }], { duration: 360, delay: 160, easing: EASE, fill: 'backwards' }));
        } else if (from) {
            sheet.animate([{ transform: fly(s, from.getBoundingClientRect()), opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: 'none', opacity: 1 }], { duration: 460, easing: EASE });
        } else {
            sheet.animate(full ? [{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 1, transform: 'none' }]
                               : [{ opacity: 0, transform: 'translateY(10px) scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 340, easing: EASE });
        }
    }

    function shrink(modal) {
        const sheet = modal.querySelector(SHEET);
        const to = find(modal._nvSrc, modal);
        modal._nvSrc = null;
        modal.classList.add('nv-closing');
        stop(modal, sheet);
        const done = () => {
            if (modal.classList.contains('open')) return;
            modal.classList.remove('nv-closing');
            stop(modal, sheet);
            if (sheet) inner(sheet).forEach(c => stop(c));
        };
        if (!sheet) { modal.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' }).onfinish = done; return; }
        const s = sheet.getBoundingClientRect();
        const full = isFull(s);
        let a;
        if (to && full) {
            // v1.0.28: the page fades into the poster as it lands, so no dark
            // block is left where the poster is.
            a = sheet.animate([{ clipPath: fullFor(sheet), opacity: 1 }, { opacity: 1, offset: 0.55 }, { clipPath: inset(s, to.getBoundingClientRect(), radius(to) || 12), opacity: 0 }], { duration: CLOSE_MS, easing: EASE, fill: 'forwards' });
            inner(sheet).forEach(c => c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-out', fill: 'forwards' }));
            modal.animate([{ opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }], { duration: CLOSE_MS, easing: 'ease-in', fill: 'forwards' });
        } else if (to) {
            a = sheet.animate([{ transform: 'none', opacity: 1 }, { opacity: 1, offset: 0.6 }, { transform: fly(s, to.getBoundingClientRect()), opacity: 0 }], { duration: 360, easing: EASE, fill: 'forwards' });
            modal.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 360, easing: 'ease-in', fill: 'forwards' });
        } else {
            a = sheet.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: full ? 'translateY(14px)' : 'translateY(8px) scale(.97)' }], { duration: 240, easing: 'ease-in', fill: 'forwards' });
            modal.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: 'ease-in', fill: 'forwards' });
        }
        a.onfinish = done;
    }

    new MutationObserver(list => {
        if (!on()) return;
        // One batch can hold several class changes on the same overlay
        // (e.g. "is-skel" then "open"): compare its first old value with
        // where it ended up, so each open or close plays once.
        const first = new Map();
        for (const m of list) {
            const el = m.target;
            if (!el.matches || !el.matches(OVERLAY) || first.has(el)) continue;
            first.set(el, /(^|\s)open(\s|$)/.test(m.oldValue || ''));
        }
        first.forEach((was, el) => {
            const is = el.classList.contains('open');
            if (!was && is) grow(el);
            else if (was && !is) shrink(el);
        });
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
})();

/* =========================================================
   SMALL MOTION (v1.0.29, Hanu)
   1. Numbers roll into place (stats, counts) on load and when they change.
   2. Tab highlights glide from the old tab to the new one.
   3. Marking an episode watched draws a tick, and poster progress bars
      fill to their new amount.
   4. Big titles rise into place when a page or show opens.
   5. Desktop only: posters tilt slightly toward the mouse.
   All of it is off when the device asks for reduced motion.
========================================================= */
(function () {
    const rm = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
    const on = () => !rm.matches && !!window.Element.prototype.animate;
    const EASE = 'cubic-bezier(.22,1,.36,1)';
    const OVERLAY = '.modal, .confirm-overlay, .nv-trailer';
    const scopeOf = el => { const s = el.closest('.page, .modal, .confirm-overlay'); return s ? (s.id || s.className) : 'doc'; };

    /* 1. Numbers */
    const NUM = '.sv-stat-v, .category-count, .home-un-sub';
    const seen = new Map();
    const numKey = el => {
        const cell = el.closest('.sv-stat, .category-title');
        const label = cell ? (cell.querySelector('.sv-stat-k, .category-title > span:first-child') || {}).textContent : '';
        return scopeOf(el) + '|' + (el.id || el.className) + '|' + label;
    };
    function rollNumber(el, delay) {
        const text = el.textContent.trim();
        // Only plain text is split into digits, so links and icons inside are never touched.
        if (!/\d/.test(text) || el.querySelector(':not(.nv-digit)')) return;
        const key = numKey(el), prev = seen.get(key);
        if (prev === text) return;
        seen.set(key, text);
        el.innerHTML = [...text].map(c => /\d/.test(c) ? `<span class="nv-digit">${c}</span>` : escapeHTML(c)).join('');
        const digits = [...el.querySelectorAll('.nv-digit')];
        const old = prev ? [...prev] : null;
        digits.forEach((d, i) => {
            const fromEnd = digits.length - i;
            if (old && old.length === text.length && old[old.length - fromEnd] === d.textContent) return;
            d.animate([{ transform: 'translateY(.6em)', opacity: 0, filter: 'blur(4px)' }, { transform: 'none', opacity: 1, filter: 'blur(0)' }],
                { duration: 560, delay: delay + i * 50, easing: EASE, fill: 'backwards' });
        });
    }

    /* 4. Titles */
    const TITLE = '.home-un-title, #detailsModal .modal-title, #episodeDetailsModal .modal-title';
    const titles = new Map();
    function revealTitle(el, force) {
        if (el.querySelector('.skeleton') || !el.textContent.trim()) return;
        const key = scopeOf(el) + '|' + (el.id || el.className), text = el.textContent;
        if (!force && titles.get(key) === text) return;
        titles.set(key, text);
        const rise = [{ transform: 'translateY(.45em)', opacity: 0, filter: 'blur(6px)' }, { transform: 'none', opacity: 1, filter: 'blur(0)' }];
        el.animate(rise, { duration: 640, easing: EASE, fill: 'backwards' });
        const accent = el.querySelector('.nv-accent');
        if (accent) accent.animate(rise, { duration: 640, delay: 140, easing: EASE, fill: 'backwards' });
    }

    const scan = (root, force) => {
        if (!on() || !root.querySelectorAll) return;
        let n = 0;
        const nums = root.matches && root.matches(NUM) ? [root] : root.querySelectorAll(NUM);
        nums.forEach(el => rollNumber(el, 80 + (n++) * 70));
        const ts = root.matches && root.matches(TITLE) ? [root] : root.querySelectorAll(TITLE);
        ts.forEach(el => revealTitle(el, force));
    };
    const forget = root => {
        const id = root.id || root.className;
        [seen, titles].forEach(m => [...m.keys()].forEach(k => { if (k.startsWith(id + '|')) m.delete(k); }));
    };
    new MutationObserver(list => {
        if (!on()) return;
        const roots = new Set();
        for (const m of list) {
            if (m.type === 'attributes') {
                const el = m.target;
                if (el.matches(OVERLAY) && el.classList.contains('open') && !/(^|\s)open(\s|$)/.test(m.oldValue || '')) {
                    el.querySelectorAll(TITLE).forEach(t => revealTitle(t, true));
                } else if (el.matches('.page') && el.classList.contains('active') && !/(^|\s)active(\s|$)/.test(m.oldValue || '')) {
                    forget(el); roots.add(el);
                }
                continue;
            }
            const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
            if (!t) continue;
            const num = t.closest(NUM), title = t.closest(TITLE);
            if (num) roots.add(num); else if (title) roots.add(title);
            m.addedNodes.forEach(nd => { if (nd.nodeType === 1) roots.add(nd); });
        }
        roots.forEach(r => { if (r.isConnected && !r.closest('[hidden]')) scan(r); });
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });

    /* 2. Gliding tab highlight */
    const ACTIVE = '.active, .primary, [aria-selected="true"], [aria-current="page"]';
    const TAB = 'button, a, [role="tab"]';
    let glide = null;
    document.addEventListener('click', e => {
        glide = null;
        if (!on()) return;
        const tab = e.target.closest(TAB);
        if (!tab || tab.matches(ACTIVE) || !tab.parentElement) return;
        const group = tab.parentElement;
        const sibs = [...group.children].filter(c => c.matches(TAB));
        const was = sibs.filter(c => c.matches(ACTIVE));
        if (sibs.length < 2 || was.length !== 1) return;
        const scope = group.closest('.page, .modal, .confirm-overlay') || document.body;
        const sel = group.id ? '#' + CSS.escape(group.id) : (group.classList.length ? '.' + [...group.classList].map(c => CSS.escape(c)).join('.') : null);
        glide = { group, scope, sel, from: was[0].getBoundingClientRect(), x: e.clientX, y: e.clientY };
        requestAnimationFrame(runGlide);
    }, true);
    const visible = v => v && v !== 'none' && v !== 'rgba(0, 0, 0, 0)' && v !== 'transparent';
    function runGlide() {
        const g = glide; glide = null;
        if (!g) return;
        let group = g.group;
        // Lists that re-render (seasons) replace the group: find the new one.
        if (!group.isConnected) group = g.sel && g.scope.isConnected ? g.scope.querySelector(g.sel) : null;
        if (!group) return;
        const now = [...group.children].filter(c => c.matches(TAB) && c.matches(ACTIVE));
        if (now.length !== 1) return;
        const to = now[0];
        // Read the tab's finished look, not a colour still mid-transition.
        to.style.transition = 'none';
        const cs = getComputedStyle(to), after = getComputedStyle(to, '::after');
        const tr = to.getBoundingClientRect();
        if (Math.abs(tr.left - g.from.left) < 1 && Math.abs(tr.top - g.from.top) < 1) return;
        const ghost = document.createElement('span');
        ghost.className = 'nv-glide';
        let line = false;
        if (visible(cs.backgroundColor) || visible(cs.backgroundImage)) {
            Object.assign(ghost.style, { background: cs.background, backgroundColor: cs.backgroundColor, borderRadius: cs.borderRadius, boxShadow: cs.boxShadow, border: cs.border });
        } else if (visible(after.backgroundColor) && after.content !== 'none') {
            line = true;
            Object.assign(ghost.style, { background: after.backgroundColor, borderRadius: after.borderRadius });
        } else { to.style.transition = ''; return; }
        const host = group;
        if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
        host.style.isolation = 'isolate';
        const hr = host.getBoundingClientRect();
        const box = r => {
            const h = line ? (parseFloat(after.height) || 2) : r.height;
            const top = line ? r.bottom - h - (parseFloat(after.bottom) || 0) : r.top;
            return { left: r.left - hr.left - host.clientLeft + host.scrollLeft, top: top - hr.top - host.clientTop + host.scrollTop, width: r.width, height: h };
        };
        const a = box(g.from), b = box(tr);
        Object.assign(ghost.style, { left: b.left + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px' });
        host.appendChild(ghost);
        to.classList.add(line ? 'nv-glide-line' : 'nv-glide-fill');
        const anim = ghost.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)`, width: a.width + 'px', height: a.height + 'px' },
                                    { transform: 'none', width: b.width + 'px', height: b.height + 'px' }], { duration: 420, easing: EASE });
        const end = () => {
            ghost.remove(); to.classList.remove('nv-glide-line', 'nv-glide-fill');
            requestAnimationFrame(() => requestAnimationFrame(() => { to.style.transition = ''; }));
        };
        anim.onfinish = end; anim.oncancel = end;
    }

    /* 3. Watched tick and progress bars */
    // A round tick badge (on an episode still), or, given a button, a cover
    // in the button's own colour so the tick replaces its label for a moment.
    function tick(rect, size, btn) {
        if (!on() || !rect || rect.width === 0) return;
        const d = document.createElement('div');
        d.className = 'nv-tick';
        if (btn) {
            Object.assign(d.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px', borderRadius: btn.radius, background: btn.bg });
        } else {
            Object.assign(d.style, { left: (rect.left + rect.width / 2 - size / 2) + 'px', top: (rect.top + rect.height / 2 - size / 2) + 'px', width: size + 'px', height: size + 'px' });
        }
        d.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12.5l4.2 4.2L18.5 7.8"/></svg>';
        if (btn) d.querySelector('svg').style.cssText = 'width:' + Math.min(26, rect.height * .62) + 'px;height:' + Math.min(26, rect.height * .62) + 'px';
        document.body.appendChild(d);
        const svg = d.querySelector('svg');
        if (btn) d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
        (btn ? svg : d).animate([{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1.12)', opacity: 1, offset: .45 }, { transform: 'scale(1)', opacity: 1, offset: .7 }, { transform: 'scale(1)', opacity: 1 }],
            { duration: 900, easing: EASE });
        d.querySelector('path').animate([{ strokeDashoffset: 22 }, { strokeDashoffset: 0 }], { duration: 380, delay: 160, easing: EASE, fill: 'backwards' });
        d.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: btn ? 'scale(1)' : 'scale(1.15)' }], { duration: 260, delay: 900, easing: 'ease-in', fill: 'forwards' }).onfinish = () => d.remove();
    }
    function rowTick(epId) {
        const row = document.querySelector(`#detailsModal .episode[data-ep-id="${CSS.escape(epId)}"]`);
        if (!row || !on()) return;
        const still = row.querySelector('.episode-still');
        if (still) tick(still.getBoundingClientRect(), 34);
        const status = row.querySelector('.episode-meta span');
        if (status) status.animate([{ transform: 'translateY(4px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, delay: 200, easing: EASE, fill: 'backwards' });
        row.animate([{ backgroundColor: 'rgba(53,103,232,.16)' }, { backgroundColor: 'rgba(53,103,232,0)' }], { duration: 1100, easing: 'ease-out' });
    }
    let lastBtn = null;
    document.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b) { lastBtn = null; return; }
        const cs = getComputedStyle(b);
        lastBtn = { rect: b.getBoundingClientRect(), bg: cs.backgroundColor, radius: cs.borderRadius, t: performance.now() };
    }, true);
    const fresh = () => lastBtn && performance.now() - lastBtn.t < 600 ? lastBtn : null;
    const btnRect = () => fresh() ? lastBtn.rect : null;

    const baseNext = markNextEpisodeWatched;
    window.markNextEpisodeWatched = async function (id) {
        const item = currentItem, ep = item && item.type !== 'movie' ? getNextUnwatchedEpisode(item) : null, r = btnRect(), b = fresh();
        const out = await baseNext.apply(this, arguments);
        if (ep && ep.watched) { tick(r, 40, b); requestAnimationFrame(() => rowTick(ep.id)); }
        return out;
    };
    const baseToggle = toggleCurrentEpisodeWatched;
    window.toggleCurrentEpisodeWatched = async function () {
        const ep = currentEpisode, was = ep && ep.watched, r = btnRect(), b = fresh();
        const pop = document.getElementById('episodeDetailsModal');
        const wasOpen = !!(pop && pop.classList.contains('open'));
        const out = await baseToggle.apply(this, arguments);
        if (ep && !was && ep.watched) {
            if (wasOpen && !pop.classList.contains('open')) {
                // The popup closed itself: it shrinks into the row, then the row ticks.
                setTimeout(() => rowTick(ep.id), 380);
            } else {
                tick(r, 40, b);
                // The row sits under the episode popup: tick it once that closes.
                if (wasOpen) pendingRow = ep.id; else requestAnimationFrame(() => rowTick(ep.id));
            }
        }
        return out;
    };
    let pendingRow = null;
    new MutationObserver(() => {
        const pop = document.getElementById('episodeDetailsModal');
        if (pendingRow && pop && !pop.classList.contains('open')) { const id = pendingRow; pendingRow = null; setTimeout(() => rowTick(id), 380); }
    }).observe(document.getElementById('episodeDetailsModal') || document.body, { attributes: true, attributeFilter: ['class'] });

    // Bars that change while a popup covers them (marking an episode inside
    // a show) keep their old width on record, and fill once it closes.
    const fills = new Map();
    const covered = () => !!document.querySelector('.modal.open, .modal.nv-closing');
    function checkFills() {
        if (covered()) return;
        document.querySelectorAll('.card-progress-fill').forEach(f => {
            const card = f.closest('[data-id]');
            if (!card) return;
            const w = parseFloat(f.style.width), key = scopeOf(card) + '|' + card.dataset.id, prev = fills.get(key);
            fills.set(key, w);
            if (on() && prev !== undefined && prev !== w && !f._nvDone) {
                f._nvDone = true;
                f.animate([{ width: prev + '%' }, { width: w + '%' }], { duration: 900, delay: 200, easing: EASE, fill: 'backwards' });
            }
        });
    }
    new MutationObserver(list => {
        if (list.some(m => m.type === 'childList' || (m.target.matches && m.target.matches('.modal')))) checkFills();
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });

    /* 5. Poster tilt (desktop) */
    const fine = window.matchMedia ? matchMedia('(hover: hover) and (pointer: fine)') : { matches: false };
    const TILT = '.card .poster, .mq-tile .mq-poster';
    let tilted = null;
    const untilt = el => {
        if (!el) return;
        el.style.transition = 'transform .45s cubic-bezier(.22,1,.36,1)';
        el.style.transform = '';
        const glare = el.querySelector('.nv-glare'); if (glare) glare.remove(); // (old glow, if any)
    };
    document.addEventListener('pointermove', e => {
        if (!on() || !fine.matches || e.pointerType !== 'mouse') return;
        const el = e.target.closest && e.target.closest(TILT);
        if (el !== tilted) { untilt(tilted); tilted = el; }
        if (!el) return;
        const r = el.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
        el.style.transition = 'transform .12s linear';
        el.style.transform = `perspective(800px) rotateX(${(.5 - py) * 7}deg) rotateY(${(px - .5) * 9}deg) translateY(-3px)`;
        // v1.0.0 (Hanu): no glow on the poster under the mouse, only the tilt.
    }, { passive: true });
    document.addEventListener('pointerleave', () => { untilt(tilted); tilted = null; });
})();

/* =========================================================
   AWARDS MOMENT (v1.0.29, Hanu)
   When an award unlocks, its badge pops in with a short line naming it.
   Finishing a show plays a bigger version on that show's poster (or, when
   its poster isn't on screen, a bigger line with the poster in it).
   Only after something you did: awards found while the app loads, or
   synced in from another device, stay quiet.
========================================================= */
(function () {
    const EASE = "cubic-bezier(.22,1,.36,1)";
    const rm = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
    const motion = () => !rm.matches && !!window.Element.prototype.animate;
    let actedAt = -Infinity; // nothing counts as "just did something" until a real tap
    document.addEventListener("click", () => { actedAt = performance.now(); }, true);
    document.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") actedAt = performance.now(); }, true);
    const justActed = () => performance.now() - actedAt < 4000;

    const CHECK = '<path d="M5 12l5 5L20 7"/>';
    const svg = inner => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

    // One at a time, in order.
    const queue = [];
    let busy = false;
    function next() {
        if (busy || !queue.length) return;
        busy = true;
        const job = queue.shift();
        job(() => { busy = false; setTimeout(next, 180); });
    }
    const enqueue = job => { queue.push(job); next(); };

    function pill({ label, title, badge, big, onTap }) {
        return done => {
            const el = document.createElement("div");
            el.className = "nv-award" + (big ? " is-big" : "");
            el.setAttribute("role", "status");
            el.setAttribute("aria-live", "polite");
            el.innerHTML = `<span class="nv-award-badge">${badge}</span><span class="nv-award-text"><i>${escapeHTML(label)}</i><b>${escapeHTML(title)}</b></span>`;
            if (onTap) el.addEventListener("click", () => { onTap(); close(); });
            document.body.appendChild(el);
            let closed = false;
            const close = () => {
                if (closed) return; closed = true;
                const end = () => { el.remove(); done(); };
                if (!motion()) { end(); return; }
                const a = el.animate([{ opacity: 1, transform: "translate(-50%, 0)" }, { opacity: 0, transform: "translate(-50%, -12px) scale(.96)" }], { duration: 260, easing: "ease-in", fill: "forwards" });
                a.onfinish = end;
                setTimeout(() => { if (el.isConnected) end(); }, 600);
            };
            if (motion()) {
                el.animate([{ opacity: 0, transform: "translate(-50%, -16px) scale(.92)" }, { opacity: 1, transform: "translate(-50%, 0)" }], { duration: 420, easing: EASE, fill: "backwards" });
                const b = el.querySelector(".nv-award-badge");
                b.animate([{ transform: "scale(.2) rotate(-25deg)", opacity: 0 }, { transform: "scale(1.15) rotate(6deg)", opacity: 1, offset: .62 }, { transform: "none", opacity: 1 }], { duration: 620, delay: 80, easing: EASE, fill: "backwards" });
                const t = el.querySelector(".nv-award-text");
                t.animate([{ opacity: 0, transform: "translateX(-10px)" }, { opacity: 1, transform: "none" }], { duration: 420, delay: 260, easing: EASE, fill: "backwards" });
            }
            setTimeout(close, big ? 4200 : 3400);
        };
    }

    function posterOnScreen(id) {
        // Only a poster that is mostly in view (and not under the tab bar)
        // counts; otherwise the bigger line is shown instead.
        const vis = el => {
            if (!el || el.closest("[hidden]")) return null;
            const r = el.getBoundingClientRect();
            if (r.width < 40 || r.height < 40) return null;
            const top = 0;
            let bottom = innerHeight;
            const nav = document.querySelector(".bottom-nav");
            if (nav && innerWidth < 1024) { const nr = nav.getBoundingClientRect(); if (nr.height && nr.top > innerHeight / 2) bottom = Math.min(bottom, nr.top); }
            const seen = Math.min(r.bottom, bottom) - Math.max(r.top, top);
            if (seen < r.height * 0.6 || r.right < 0 || r.left > innerWidth) return null;
            return el;
        };
        const modal = document.getElementById("detailsModal");
        if (modal && modal.classList.contains("open") && typeof currentItem !== "undefined" && currentItem && currentItem.id === id) {
            const hp = document.getElementById("modalHeroPoster");
            const p = hp && hp.style.display !== "none" && getComputedStyle(hp).display !== "none" ? vis(hp) : null;
            if (p) return p;
            // No poster on this page's top: the big picture at the top is used.
            const head = document.getElementById("modalBackdropHeader");
            if (head && head.style.backgroundImage && head.style.backgroundImage !== "none") {
                const r = head.getBoundingClientRect();
                const h = Math.min(r.width * 9 / 16, innerWidth >= 1024 ? innerHeight * 0.6 : Infinity);
                const box = { getBoundingClientRect: () => ({ left: r.left, top: r.top, width: r.width, height: h, right: r.right, bottom: r.top + h }), closest: () => null };
                const shown = Math.min(r.top + h, innerHeight) - Math.max(r.top, 0);
                if (shown >= h * 0.6) return Object.assign(box, { nvBox: true });
            }
            return null;
        }
        // A popup covers the page, so a poster behind it doesn't count.
        if (document.querySelector(".modal.open, .confirm-overlay.open")) return null;
        const esc = window.CSS && CSS.escape ? CSS.escape(id) : id;
        const cands = document.querySelectorAll(`.page.active [data-id="${esc}"] .poster, .page.active [data-id="${esc}"] img, .page.active [onclick*="'${esc}'"] img`);
        for (const c of cands) { const v = vis(c); if (v && !c.closest(".modal:not(.open)")) return v; }
        return null;
    }

    function finishOnPoster(target) {
        return done => {
            const r = target.getBoundingClientRect();
            const radius = target.nvBox ? "0px" : (getComputedStyle(target).borderRadius || "12px");
            const el = document.createElement("div");
            el.className = "nv-finish";
            el.setAttribute("aria-hidden", "true");
            Object.assign(el.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px", borderRadius: radius });
            el.innerHTML = `<span class="nv-finish-ring"></span><span class="nv-finish-badge">${svg(CHECK)}</span><b>Finished</b>`;
            document.body.appendChild(el);
            const end = () => { if (el.isConnected) el.remove(); done(); };
            if (!motion()) { setTimeout(end, 1600); return; }
            el.animate([{ opacity: 0 }, { opacity: 1, offset: .15 }, { opacity: 1, offset: .82 }, { opacity: 0 }], { duration: 2300, easing: "ease-out", fill: "forwards" }).onfinish = end;
            el.querySelector(".nv-finish-badge").animate([{ transform: "scale(.2) rotate(-30deg)", opacity: 0 }, { transform: "scale(1.18) rotate(6deg)", opacity: 1, offset: .55 }, { transform: "none", opacity: 1 }], { duration: 760, delay: 120, easing: EASE, fill: "backwards" });
            el.querySelector(".nv-finish-ring").animate([{ transform: "scale(.4)", opacity: .9 }, { transform: "scale(2.4)", opacity: 0 }], { duration: 1000, delay: 260, easing: "cubic-bezier(.16,1,.3,1)", fill: "both" });
            el.querySelector("b").animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 480, delay: 420, easing: EASE, fill: "backwards" });
            const inner = target.nvBox ? null : (target.closest(".poster, .mq-pw, .card, .modal-hero-poster") || target);
            if (inner && inner.animate) inner.animate([{ transform: "none" }, { transform: "scale(1.04)", offset: .4 }, { transform: "none" }], { duration: 900, delay: 100, easing: EASE });
            setTimeout(() => { if (el.isConnected) end(); }, 3000);
        };
    }

    let finishedBase = null;
    const finishedNow = () => new Set((state.library || []).filter(i => i.type !== "movie" && isTVFinished(i)).map(i => i.id));
    // Note which shows are already finished as soon as the library has loaded,
    // so the first show you finish after opening the app gets its moment.
    const baseTimer = setInterval(() => {
        try {
            if (finishedBase) { clearInterval(baseTimer); return; }
            if ((typeof libraryLoaded === "undefined" || libraryLoaded) && Array.isArray(state.library) && !justActed()) {
                finishedBase = finishedNow(); clearInterval(baseTimer);
            }
        } catch (e) { clearInterval(baseTimer); }
    }, 1000);

    if (typeof runAchievementsCheck === "function") {
        const orig = runAchievementsCheck;
        window.runAchievementsCheck = function () {
            const profile = state.profiles && state.profiles[0];
            const before = new Set(profile && profile.unlockedAchievements ? profile.unlockedAchievements : []);
            const hadBase = !!profile && Array.isArray(profile.unlockedAchievements);
            const res = orig.apply(this, arguments);
            try {
                const ready = typeof libraryLoaded === "undefined" || libraryLoaded;
                const now = finishedNow();
                const warm = !!finishedBase;
                if (warm && ready && justActed()) {
                    now.forEach(id => {
                        if (finishedBase.has(id)) return;
                        const show = getItem(id);
                        if (!show) return;
                        const target = posterOnScreen(id);
                        if (target) enqueue(finishOnPoster(target));
                        else enqueue(pill({
                            big: true, label: "Show finished", title: show.title,
                            badge: show.poster ? `<img src="${escapeHTML(tmdbThumb(show.poster, "w185"))}" alt="">` : svg(CHECK),
                            onTap: () => openDetails(id)
                        }));
                    });
                }
                if (ready) finishedBase = now;
                const after = profile && profile.unlockedAchievements ? profile.unlockedAchievements : [];
                if (warm && hadBase && ready && justActed()) {
                    after.filter(a => !before.has(a)).forEach(aid => {
                        const ach = ACHIEVEMENTS.find(x => x.id === aid);
                        if (ach) enqueue(pill({ label: "Award unlocked", title: ach.title, badge: svg(ach.icon), onTap: () => openAchievementsModal() }));
                    });
                }
            } catch (e) { console.warn("Award moment skipped:", e); }
            return res;
        };
    }
    window.nvAwardTest = { pill: o => enqueue(pill(o)), finish: id => { const t = posterOnScreen(id); if (t) enqueue(finishOnPoster(t)); return !!t; } };
})();


/* =========================================================
   LOGO INTRO (v1.0.31, Hanu picked "Posters gather")
   1. When the app opens: a grid of posters that fills the screen pulls
      into the middle and melts into the NovaWatch play shape, the line
      and dot appear, then it opens into the app (about 1.4 s). The app
      loads underneath at the same time, and a tap skips it.
   2. The first time a new account signs in: the same, a little longer,
      with "Welcome to NovaWatch" firming up letter by letter and the
      @username under it.
   Drawn in code from the logo, so it is sharp at every size and works
   offline. Reduced motion: the logo shows briefly and fades.
========================================================= */
(function () {
    const EASE = "cubic-bezier(.22,1,.36,1)", SPRING = "cubic-bezier(.34,1.56,.64,1)";
    const rm = window.matchMedia ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
    const canAnimate = () => !!window.Element && !!window.Element.prototype.animate;
    const TRI = "M31 14.8C34.6 14.8 38 15.7 41.2 17.2L78.6 38.6C87.4 43.6 87.4 56.4 78.6 61.4L41.2 82.8C38 84.3 34.6 85.2 31 85.2C22.6 85.2 17.4 79 16.4 70.4C15.1 56.8 15.1 43.2 16.4 29.6C17.4 21 22.6 14.8 31 14.8Z";
    const ZIG = "M31.4 45.6L39.3 59.4L47.1 45.4L55 59.4";
    const PTS = [[31.4, 45.6], [39.3, 59.4], [47.1, 45.4], [55, 59.4], [62.8, 45.4]];
    const COLORS = ["#3a2f8f,#7b3fd1", "#0f6f6a,#2a8fd8", "#9b1b4a,#e0457b", "#1d4fb8,#5b8cff", "#b4521b,#e8913a", "#2d7a3a,#7fc35a", "#5a2a8a,#c04ad0", "#0b5d8a,#26b2d6", "#8a1f2a,#d84a3a", "#3b3fa8,#7a6cf0", "#146b55,#3fc39a", "#a0398c,#f06aa8"];
    const POSTERS_KEY = "novawatch-introPosters";
    let uid = 0;

    // Keep a few of your own posters for the next opening (small list, no lookups).
    function rememberPosters() {
        try {
            const list = (state.library || []).map(i => i.poster).filter(Boolean).slice(0, 24).map(p => tmdbThumb(p, "w185"));
            if (list.length) localStorage.setItem(POSTERS_KEY, JSON.stringify(list));
        } catch (e) {}
    }
    function posterList(fromAuth) {
        let list = [];
        if (fromAuth) {
            document.querySelectorAll("#authScreen .auth-showcase img").forEach(im => { if (im.currentSrc || im.src) list.push(im.currentSrc || im.src); });
        }
        if (!list.length) { try { list = JSON.parse(localStorage.getItem(POSTERS_KEY) || "[]") || []; } catch (e) { list = []; } }
        return list.filter(u => /^https:\/\/image\.tmdb\.org\//.test(u));
    }

    const crispSVG = () => {
        const n = ++uid;
        return `<svg viewBox="0 0 100 100" aria-hidden="true"><defs>
            <linearGradient id="nvig${n}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0A8BFF"/><stop offset="1" stop-color="#0064CC"/></linearGradient>
            <filter id="nvib${n}" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
            <filter id="nviw${n}" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="1.1" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
            <path d="${TRI}" fill="url(#nvig${n})" filter="url(#nvib${n})"/>
            <path d="${ZIG}" fill="none" stroke="#fff" stroke-width="6.8" stroke-linecap="round" stroke-linejoin="round" filter="url(#nviw${n})"/>
            <circle cx="62.8" cy="45.4" r="3.9" fill="#fff" filter="url(#nviw${n})"/></svg>`;
    };
    const gloss = (id, dev, thr) => `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%">
        <feGaussianBlur in="SourceGraphic" stdDeviation="${dev}" result="b"/>
        <feColorMatrix in="b" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${thr} -${Math.round(thr * 0.42)}" result="g"/>
        <feGaussianBlur in="g" stdDeviation="1.4" result="gb"/>
        <feSpecularLighting in="gb" surfaceScale="5" specularConstant=".85" specularExponent="26" lighting-color="#ffffff" result="sp"><fePointLight x="28" y="8" z="70"/></feSpecularLighting>
        <feComposite in="sp" in2="g" operator="in" result="spi"/>
        <feComposite in="g" in2="spi" operator="arithmetic" k1="0" k2="1" k3=".55" k4="0"/></filter>`;
    const liquidSVG = () => {
        const n = ++uid;
        return `<svg viewBox="0 0 100 100" aria-hidden="true"><defs>
            <linearGradient id="nvil${n}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0A8BFF"/><stop offset="1" stop-color="#0064CC"/></linearGradient>
            ${gloss("nviq" + n, 2, 24)}${gloss("nvir" + n, 2.6, 20)}</defs>
            <g filter="url(#nvir${n})"><path class="nvi-tri" d="${TRI}" fill="url(#nvil${n})" style="transform-origin:46px 50px;transform-box:view-box"/>
            ${Array.from({ length: 9 }, () => `<rect class="nvi-tile" x="41" y="41" width="18" height="18" rx="4" fill="url(#nvil${n})" opacity="0" style="transform-origin:50px 50px;transform-box:view-box"/>`).join("")}</g>
            <g filter="url(#nviq${n})">${PTS.map((p, i) => `<circle class="nvi-blob" cx="${p[0]}" cy="${p[1]}" r="${i === 4 ? 3.9 : 3.4}" fill="#fff" style="transform-box:view-box;transform-origin:${p[0]}px ${p[1]}px"/>`).join("")}
            <path class="nvi-zig" d="${ZIG}" pathLength="1" fill="none" stroke="#fff" stroke-width="6.8" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="1" stroke-dashoffset="1"/></g></svg>`;
    };

    // A grid of posters big enough to fill this screen, at any size or shape.
    function gridHTML(posters) {
        const W = window.innerWidth || 390, H = window.innerHeight || 844;
        const tileW = Math.max(92, Math.min(210, Math.min(W, H) * 0.28));
        const gap = Math.round(tileW * 0.08), tileH = tileW * 1.5;
        let cols = Math.ceil((W + gap) / (tileW + gap)) + 1, rows = Math.ceil((H + gap) / (tileH + gap)) + 1;
        if (cols % 2 === 0) cols++;
        if (rows % 2 === 0) rows++;
        const cells = [];
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
            const i = r * cols + c;
            const src = posters.length ? posters[i % posters.length] : "";
            cells.push(`<span data-c="${c - (cols - 1) / 2}" data-r="${r - (rows - 1) / 2}" style="background:linear-gradient(160deg,${COLORS[i % COLORS.length]})">${src ? `<img src="${escapeHTML(src)}" alt="" decoding="async">` : ""}</span>`);
        }
        return `<div class="nvi-grid" style="grid-template-columns:repeat(${cols},${tileW}px);gap:${gap}px">${cells.join("")}</div>`;
    }

    function play(el, opts) {
        const k = opts.k || 1, T = ms => ms * k;
        const a = (node, kf, o) => node && node.animate(kf, Object.assign({ easing: EASE, fill: "both" }, o));
        el.innerHTML = `${gridHTML(opts.posters)}<div class="nvi-inner"><div class="nvi-logo"><div class="nvi-liquid">${liquidSVG()}</div><div class="nvi-crisp">${crispSVG()}</div></div>${opts.words || ""}</div>`;
        const grid = el.querySelector(".nvi-grid"), tiles = [...grid.children];
        const maxD = Math.max(1, ...tiles.map(t => Math.hypot(+t.dataset.c, +t.dataset.r)));
        // the posters pull into the middle and melt away
        tiles.forEach(t => {
            const r = t.getBoundingClientRect();
            const dx = innerWidth / 2 - (r.left + r.width / 2), dy = innerHeight / 2 - (r.top + r.height / 2);
            const d = Math.hypot(+t.dataset.c, +t.dataset.r) / maxD;
            a(t, [{ transform: "translate(0,0) scale(1)", opacity: 1 },
                  { transform: `translate(${dx}px,${dy}px) scale(.18)`, opacity: 0 }],
              { delay: T(120 + d * 220), duration: T(480), easing: "cubic-bezier(.6,0,.4,1)" });
        });
        // ...where they melt into the glossy play shape
        el.querySelectorAll(".nvi-tile").forEach((t, i) => {
            const c = i % 3 - 1, r = Math.floor(i / 3) - 1;
            a(t, [{ opacity: 0, transform: `translate(${c * 22}px,${r * 30}px) scale(1)` }, { opacity: 1, transform: `translate(${c * 22}px,${r * 30}px) scale(1)`, offset: .3 }, { opacity: 1, transform: "translate(0,0) scale(.3)" }],
              { delay: T(160 + (Math.abs(c) + Math.abs(r)) * 50), duration: T(460), easing: "cubic-bezier(.6,0,.4,1)" });
        });
        a(el.querySelector(".nvi-tri"), [{ transform: "scale(0)" }, { transform: "scale(1.07)", offset: .65 }, { transform: "scale(1)" }], { delay: T(330), duration: T(520) });
        el.querySelectorAll(".nvi-blob").forEach((b, i) => a(b, [{ transform: "scale(0)" }, { transform: "scale(1)" }], { delay: T(520 + i * 40), duration: T(320), easing: SPRING }));
        a(el.querySelector(".nvi-zig"), [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { delay: T(640), duration: T(380), easing: "cubic-bezier(.65,0,.35,1)" });
        // the liquid settles into the sharp logo
        a(el.querySelector(".nvi-liquid"), [{ opacity: 1 }, { opacity: 0 }], { delay: T(1030), duration: T(240), easing: "linear" });
        a(el.querySelector(".nvi-crisp"), [{ opacity: 0 }, { opacity: 1 }], { delay: T(1030), duration: T(240), easing: "linear" });
        let end = T(1270);
        if (opts.words) {
            a(el.querySelector(".nvi-logo"), [{ transform: "translateY(24%)" }, { transform: "translateY(24%)", offset: .01 }, { transform: "translateY(0)" }], { delay: end - 80, duration: 560 });
            const w1 = el.querySelector(".nvi-w1"), w2 = el.querySelector(".nvi-w2");
            const spans = [...w1.querySelectorAll("span span")];
            spans.forEach((sp, i) => a(sp, [{ opacity: 0, transform: "translateY(6px) scale(.35)", filter: "blur(5px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { delay: end + 160 + i * 32, duration: 420, easing: SPRING }));
            if (w2) a(w2, [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { delay: end + 160 + spans.length * 32 + 120, duration: 420 });
            end = opts.hold;
        }
        return end;
    }

    function run(opts) {
        let el = opts.el;
        if (!el) { el = document.createElement("div"); el.className = "nv-intro"; document.body.appendChild(el); }
        el.classList.add("nvi-run");
        el.setAttribute("aria-hidden", "true");
        let gone = false;
        const finish = (fast) => {
            if (gone) return; gone = true;
            const rmv = () => { el.remove(); if (opts.done) opts.done(); };
            if (!canAnimate()) { rmv(); return; }
            const o = el.animate([{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: `scale(${rm.matches ? 1 : 1.04})` }], { duration: fast ? 180 : 320, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" });
            o.onfinish = rmv; setTimeout(() => { if (el.isConnected) rmv(); }, 800);
        };
        el.addEventListener("click", () => finish(true), { once: true });
        if (!canAnimate() || rm.matches) {
            el.innerHTML = `<div class="nvi-inner"><div class="nvi-logo"><div class="nvi-crisp" style="opacity:1">${crispSVG()}</div></div>${opts.words || ""}</div>`;
            el.querySelectorAll(".nvi-w1 span span").forEach(s => { s.style.opacity = "1"; });
            setTimeout(() => finish(false), opts.words ? 1600 : 500);
            return;
        }
        let end = 1300;
        try { end = play(el, opts); } catch (e) { console.warn("Intro skipped:", e); finish(true); return; }
        // (A test can hold the intro on screen to look at it frame by frame.)
        setTimeout(() => { if (!window.__nvHoldIntro) finish(false); }, end + 60);
    }

    /* 1. Opening (v1.0.0, Hanu: "each time the page is open")
       Plays on every load, also when the app arrives late, and again each
       time you come back to NovaWatch after being away from it. */
    const NO_INTRO = /[?&]nointro\b/.test(location.search);
    let playing = false;
    const openIntro = (el) => {
        if (playing) { if (el && el !== document.querySelector(".nv-intro.nvi-run")) el.remove(); return; }
        playing = true;
        run({ el, k: .9, posters: posterList(false), done: () => { playing = false; } });
    };
    const intro = document.getElementById("nvIntro");
    if (intro) {
        // The cover only steps aside by itself (after 8 seconds) if this script never arrives.
        const gone = window.performance && performance.now() > 8000;
        if (NO_INTRO) intro.remove();
        else if (document.hidden) {
            // Opened in the background: play once it comes into view.
            const onShow = () => { if (document.hidden) return; document.removeEventListener("visibilitychange", onShow); openIntro(gone ? null : intro); };
            document.addEventListener("visibilitychange", onShow);
        } else openIntro(gone ? null : intro);
        if (gone && intro.isConnected && !intro.classList.contains("nvi-run")) intro.remove();
    }
    // Coming back to the app (reopening it from the home screen, the dock or
    // another tab) plays it again. A switch away of under 5 seconds doesn't.
    let hiddenAt = 0;
    document.addEventListener("visibilitychange", () => {
        if (NO_INTRO) return;
        if (document.hidden) { hiddenAt = Date.now(); return; }
        // (Not while you're typing in a field, so it never covers what you type.)
        const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
        if (hiddenAt && Date.now() - hiddenAt >= 5000 && !typing) openIntro(null);
        hiddenAt = 0;
    });

    /* 2. First sign-in */
    const WELCOMED = uid => "novawatch-welcomed-" + uid;
    window.nvMaybeWelcome = function (user) {
        try {
            user = user || (auth && auth.currentUser);
            if (!user || !user.metadata) return;
            const shown = id => { const s = document.getElementById(id); return s && getComputedStyle(s).display !== "none"; };
            if (shown("chooseUsernameScreen") || shown("verifyScreen") || shown("recoveryScreen")) return;
            const created = Date.parse(user.metadata.creationTime || "");
            if (!created || Date.now() - created > 30 * 60 * 1000) return;        // only a brand new account
            if (localStorage.getItem(WELCOMED(user.uid))) return;
            localStorage.setItem(WELCOMED(user.uid), "1");
            const name = state.username ? "@" + state.username : "";
            const words = "Welcome to NovaWatch".split(" ").map(w => `<span style="white-space:nowrap">${[...w].map(ch => `<span>${escapeHTML(ch)}</span>`).join("")}</span>`).join(" ");
            run({ k: 1, hold: 2900, posters: posterList(true), words: `<div class="nvi-words"><div class="nvi-w1">${words}</div>${name ? `<div class="nvi-w2">${escapeHTML(name)}</div>` : ""}</div>` });
        } catch (e) { console.warn("Welcome skipped:", e); }
    };

    // Save posters for the next opening once the library is here.
    let saved = false;
    const tryRemember = () => { if (!saved && typeof libraryLoaded !== "undefined" && libraryLoaded && state.library && state.library.length) { saved = true; rememberPosters(); } };
    const t = setInterval(() => { tryRemember(); if (saved) clearInterval(t); }, 3000);
    setTimeout(() => clearInterval(t), 120000);
})();
