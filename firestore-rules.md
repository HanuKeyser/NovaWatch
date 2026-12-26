# Firestore security rules

The rules themselves live in `firestore.rules` (same folder). This file explains them and the Firebase setup NovaWatch expects.

## Applying them

1. Firebase console → Firestore Database → Rules → paste the contents of `firestore.rules` → Publish.
2. Or from a terminal: `firebase deploy --only firestore:rules`.

Status: **applied 19 December 2026** (v1.13.0; no change needed for v1.13.1). Updated 19 December 2026 (v1.13.0) for People: every account is findable, following is ask-to-follow (`followRequests`), and a shared library is readable only by accepted followers. Until these are published, People search finds nobody and follow requests can't be sent. The Firebase project was emptied on 17 December 2026 (no users, no data), so apply these before the first sign-in.

## Firebase setup NovaWatch expects

- **Authentication → Sign-in method:** Email/Password and Google, both enabled. Nothing else.
- **Authentication → Settings → Authorized domains:** `novawatch.site`, `www.novawatch.site` and `localhost` (for testing).
- **Firestore:** created in production mode (the rules below are the only access).
- **Indexes:** none needed. The purge job's `deletedAt != null` query, user search (`publicProfiles` ordered by `usernameLower`) and following (`followRequests` where `from` or `to` equals your uid) are single-field queries, which Firestore indexes automatically. So are the follow-notification job's `createdAt >` and `acceptedAt >` queries.

## What the rules allow

| Path | Client can | Why |
|---|---|---|
| `users/{uid}` | read, create, update, only for their own uid. Never delete. | Profiles, region, display name. Deleting from the client would skip the 30-day recovery window, so only the purge job (admin credentials) removes a profile. |
| `users/{uid}/library/{id}` | read and write, own uid only | The watch library. |
| `users/{uid}/archivedShows/{id}` | read and write, own uid only | Soft-removed shows. |
| `users/{uid}/_internal/{id}` | nothing | Notification dedup, written by the server job only. |
| `usernames/{name}` | `get` by anyone; create, update, delete only by the owner | Sign-up has to say "taken" before an account exists, so a single name can be read without signing in. Listing is blocked, so names can't be harvested. Create requires a lowercase `[a-z0-9._]{3,20}` document id, `uid` equal to the caller, and `username` matching the id. Since v1.12.5, names containing `novawatch` once dots and underscores are ignored (novawatch, nova.watch, novawatch_, novawatch.official) can't be created. |
| `publicProfiles/{uid}` | `get` and username search (max 20 results) when signed in; create, update, delete only by the owner | User search. Every account with a username has one (v1.13.0), and it holds only `username`, `usernameLower`, an optional `avatarId`, `showLibrary` and `updatedAt`. Writes must use the username that `usernames/{name}` has reserved for the caller. No email, name, region or dates. |
| `followRequests/{from}_{to}` | read, and delete, by either person; create only by `from` as `pending` (to someone with a public profile); update only by `to`, from `pending` to `accepted` | Ask to follow. Holds only `from`, `to`, `status`, `createdAt` and `acceptedAt`, plus `notifiedRequest` / `notifiedAccept`, which only the follow-notification job (server, admin access) writes. |
| `publicProfiles/{uid}/library/{id}` | read by the owner, or by a follower whose `followRequests/{follower}_{owner}` is `accepted` while the owner's `showLibrary` is true; write only by the owner | The shared library: `tmdbId`, `type`, `title`, `poster`, `year`, `status`, `progress`. No watch dates or history. |
| `widgetFeeds/{usernameLower}` | `get` by anyone, signed in or not; nobody can list them; create, update, delete only by the account that holds that username in `usernames/{name}` | The iPhone widget "NovaWatch Up Next" reads it without signing in (v1.2.0). It exists only while the owner has "Share to widget" on in Profile > Your app, and holds only `data` (a JSON string under 30,000 characters: upcoming releases and Continue watching from the library, with titles, posters and release dates, never watch dates or history) and `updatedAt`. The purge job deletes it with the account. |
| anything else | nothing | Default deny. |

## Server jobs

`send-release-notifications.js` and `purge-deleted-accounts.js` use the Firebase Admin SDK, which bypasses these rules. That is why `_internal` can be fully closed to clients and why profile deletion can be denied outright.

## Fresh start after wiping Firebase

With every user and document deleted: the first sign-up creates `users/{uid}` and its `usernames/{name}`; the other paths appear as they are used. Nothing needs seeding.
