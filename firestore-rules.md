# Firestore security rules

The rules themselves live in `firestore.rules` (same folder). This file explains them and the Firebase setup NovaWatch expects.

## Applying them

1. Firebase console → Firestore Database → Rules → paste the contents of `firestore.rules` → Publish.
2. Or from a terminal: `firebase deploy --only firestore:rules`.

Status: **not yet applied.** Updated 18 December 2026 (v1.12.5) to add `publicProfiles` for user search; until these are published, user search finds nobody and the privacy switches can't share anything. The Firebase project was emptied on 17 December 2026 (no users, no data), so apply these before the first sign-in.

## Firebase setup NovaWatch expects

- **Authentication → Sign-in method:** Email/Password and Google, both enabled. Nothing else.
- **Authentication → Settings → Authorized domains:** `novawatch.site`, `www.novawatch.site` and `localhost` (for testing).
- **Firestore:** created in production mode (the rules below are the only access).
- **Indexes:** none needed. The purge job's `deletedAt != null` query and user search (`publicProfiles` ordered by `usernameLower`) are single-field queries, which Firestore indexes automatically.

## What the rules allow

| Path | Client can | Why |
|---|---|---|
| `users/{uid}` | read, create, update, only for their own uid. Never delete. | Profiles, region, display name. Deleting from the client would skip the 30-day recovery window, so only the purge job (admin credentials) removes a profile. |
| `users/{uid}/library/{id}` | read and write, own uid only | The watch library. |
| `users/{uid}/archivedShows/{id}` | read and write, own uid only | Soft-removed shows. |
| `users/{uid}/_internal/{id}` | nothing | Notification dedup, written by the server job only. |
| `usernames/{name}` | `get` by anyone; create, update, delete only by the owner | Sign-up has to say "taken" before an account exists, so a single name can be read without signing in. Listing is blocked, so names can't be harvested. Create requires a lowercase `[a-z0-9._]{3,20}` document id, `uid` equal to the caller, and `username` matching the id. Since v1.12.5, names containing `novawatch` once dots and underscores are ignored (novawatch, nova.watch, novawatch_, novawatch.official) can't be created. |
| `publicProfiles/{uid}` | `get` and username search (max 20 results) when signed in; create, update, delete only by the owner | User search. The doc exists only while the owner has "Findable by username" on, and holds only `username`, `usernameLower`, an optional `avatarId`, `showLibrary` and `updatedAt`. Writes must use the username that `usernames/{name}` has reserved for the caller. No email, name, region or dates. |
| `publicProfiles/{uid}/library/{id}` | read when signed in and the owner's `showLibrary` is true; write only by the owner | The shared library: `tmdbId`, `type`, `title`, `poster`, `year`, `status`, `progress`. No watch dates or history. |
| anything else | nothing | Default deny. |

## Server jobs

`send-release-notifications.js` and `purge-deleted-accounts.js` use the Firebase Admin SDK, which bypasses these rules. That is why `_internal` can be fully closed to clients and why profile deletion can be denied outright.

## Fresh start after wiping Firebase

With every user and document deleted: the first sign-up creates `users/{uid}` and its `usernames/{name}`; the other paths appear as they are used. Nothing needs seeding.
