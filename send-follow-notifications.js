// send-follow-notifications.js (v1.13.1)
//
// Sends a push notification when someone asks to follow you, and when
// someone accepts your follow request. Runs every 15 minutes from the
// free GitHub Actions workflow in .github/workflows/follow-notifications.yml,
// using the same three repository secrets as the release notifications
// (FIREBASE_SERVICE_ACCOUNT_JSON, ONESIGNAL_APP_ID, ONESIGNAL_REST_API_KEY).
// Nothing here needs a paid plan: GitHub Actions is free for public
// repositories, and OneSignal web push is free.
//
// How it stays cheap and never sends twice:
//   - It only reads follow requests created or accepted since its last
//     run (with a 20-minute overlap in case a phone's clock is a little
//     off). The time of the last run is kept in _meta/followPush.
//   - Each request it notifies about gets notifiedRequest / notifiedAccept
//     set to true, so the overlap can never send the same thing twice.
//     Those two fields are written by this server job only; the app never
//     reads or writes them, and the Firestore rules don't let the app
//     change them.
//   - Accounts that have turned notifications off in NovaWatch
//     (users/{uid}.notificationsEnabled === false) are skipped.
//
// The notification names the other person by their public @username only.

const admin = require('firebase-admin');

const ONESIGNAL_APP_ID = (process.env.ONESIGNAL_APP_ID || '').trim();
const ONESIGNAL_REST_API_KEY = (process.env.ONESIGNAL_REST_API_KEY || '').trim();
const OPEN_URL = 'https://www.novawatch.site/?shortcut=people';
const OVERLAP_MS = 20 * 60 * 1000;
const FIRST_RUN_LOOKBACK_MS = 24 * 60 * 60 * 1000;

if (!admin.apps.length) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}
const db = admin.firestore();

function ascii(str) {
    return String(str)
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/[\u2013\u2014]/g, '-')
        .replace(/[^\x00-\xFF]/g, '');
}

async function push(externalId, title, body) {
    const res = await fetch('https://api.onesignal.com/notifications', {
        method: 'POST',
        headers: { 'Authorization': `Key ${ONESIGNAL_REST_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            app_id: ONESIGNAL_APP_ID,
            target_channel: 'push',
            include_aliases: { external_id: [externalId] },
            headings: { en: ascii(title) },
            contents: { en: ascii(body) },
            url: OPEN_URL
        })
    });
    if (!res.ok) throw new Error(`OneSignal send failed (${res.status}): ${await res.text()}`);
}

const usernameCache = {};
async function usernameOf(uid) {
    if (uid in usernameCache) return usernameCache[uid];
    let name = null;
    try {
        const d = await db.collection('publicProfiles').doc(uid).get();
        if (d.exists && d.data().username) name = d.data().username;
    } catch (e) {}
    usernameCache[uid] = name;
    return name;
}

const allowCache = {};
async function wantsPush(uid) {
    if (uid in allowCache) return allowCache[uid];
    let ok = true;
    try {
        const d = await db.collection('users').doc(uid).get();
        if (!d.exists || (d.data() || {}).notificationsEnabled === false) ok = false;
    } catch (e) { ok = false; }
    allowCache[uid] = ok;
    return ok;
}

async function run() {
    if (!ONESIGNAL_APP_ID || !ONESIGNAL_REST_API_KEY) {
        throw new Error('ONESIGNAL_APP_ID and ONESIGNAL_REST_API_KEY must both be set.');
    }
    const startedAt = new Date();
    const metaRef = db.collection('_meta').doc('followPush');
    const meta = await metaRef.get();
    const lastRun = meta.exists && meta.data().lastRun ? new Date(meta.data().lastRun) : new Date(startedAt.getTime() - FIRST_RUN_LOOKBACK_MS);
    const since = new Date(lastRun.getTime() - OVERLAP_MS).toISOString();
    const col = db.collection('followRequests');
    let sent = 0, failed = 0;

    // New requests: tell the person who was asked.
    const created = await col.where('createdAt', '>', since).get();
    for (const doc of created.docs) {
        const r = doc.data();
        if (r.notifiedRequest || r.status !== 'pending' || !r.from || !r.to) continue;
        if (!(await wantsPush(r.to))) { await doc.ref.update({ notifiedRequest: true }); continue; }
        const who = await usernameOf(r.from);
        try {
            await push(r.to, 'New follow request', who ? `@${who} wants to follow you on NovaWatch.` : 'Someone wants to follow you on NovaWatch.');
            await doc.ref.update({ notifiedRequest: true });
            sent++;
        } catch (err) { failed++; console.error(`Request push failed for ${doc.id}:`, err.message); }
    }

    // Accepted requests: tell the person who asked.
    const accepted = await col.where('acceptedAt', '>', since).get();
    for (const doc of accepted.docs) {
        const r = doc.data();
        if (r.notifiedAccept || r.status !== 'accepted' || !r.from || !r.to) continue;
        if (!(await wantsPush(r.from))) { await doc.ref.update({ notifiedAccept: true }); continue; }
        const who = await usernameOf(r.to);
        try {
            await push(r.from, 'Follow request accepted', who ? `@${who} accepted your follow request. You can now see their library.` : 'Your follow request was accepted.');
            await doc.ref.update({ notifiedAccept: true });
            sent++;
        } catch (err) { failed++; console.error(`Accept push failed for ${doc.id}:`, err.message); }
    }

    await metaRef.set({ lastRun: startedAt.toISOString() }, { merge: true });
    console.log(`Done. Sent ${sent} follow notification(s), ${failed} failed.`);
}

run().catch(err => {
    console.error('Follow notification job failed:', err);
    process.exit(1);
});
