# Changelog

All notable changes to **WhatsBroadcast Enterprise** are tracked here and tagged in GitHub (`vX.Y.Z`).

## [1.0.15] - 2027-01-01
### Fixed
- **Preserved Broadcast History & Reports After Deleting Templates**:
  - Updated `broadcast_jobs.template_id` foreign key from `ON DELETE CASCADE` to `ON DELETE SET NULL` (and made `template_id` nullable) in [src/db/database.js](src/db/database.js), with automatic non-destructive startup migration (`broadcast_jobs_migrated`) for existing databases so previously sent jobs, delivery receipts (`broadcast_logs`), and CSV exports are never deleted when a template is removed.
  - Added an active-job guard in `DELETE /api/templates/:id` ([src/routes/templateRoutes.js](src/routes/templateRoutes.js)) preventing deletion while a queued/running broadcast is actively using that template, and added a `Deleted` badge next to removed templates in **History & Reports** ([public/js/app.js](public/js/app.js)).

## [1.0.14] - 2026-12-31
### Added
- **System Admin Change Password UI & RBAC (`PUT /api/auth/change-password`)**:
  - Restricted `PUT /api/auth/change-password` with `requireAdmin` so only System Administrators can change passwords (`HTTP 403` for non-admin users).
  - Added the **`🔑 Change Admin Password`** button, **`🔑 Change Password`** action on the `Current Admin` row in **System Accounts**, and `#change-password-modal` (**Current Password**, **New Password**, **Confirm New Password**) in [public/index.html](public/index.html) and [public/js/app.js](public/js/app.js).

## [1.0.13] - 2026-12-31
### Added
- Added dashboard and login footer (`Developed by Subrata, NGNC`) with mobile bottom-dock clearance (`pb-24 md:pb-6`) in [public/index.html](public/index.html).

## [1.0.12] - 2026-12-31
### Changed
- **Focused User Edit Strictly on Created Login Accounts**:
  - Removed the **Edit** button and modal (`#edit-group-modal`) from WhatsApp Groups in **Groups & Contacts Directory** so WhatsApp groups remain read/sync/remove only.
  - Placed **System Accounts (Created Login Users)** at the top of **Security & User Management** (above **Live WhatsApp Sessions**) with **`✏️ Edit / Reset`** shown directly on created login user rows for instant access to Display Name change and Password Reset by Sys Admin.

## [1.0.11] - 2026-12-31
### Added
- **Admin-Only Edit User & Password Reset (`PUT /api/auth/users/:id`)**:
  - Added `PUT /api/auth/users/:id` protected with `requireAdmin` so only Administrators can change a user's display name, username, or role and/or reset their password (`newPassword` optional; hashed with `bcrypt` and logged in `audit_logs` as `USER_UPDATED`).
  - Added an **Edit** button on every row in **Security & Audit -> System Accounts** and the **Edit User & Reset Password** modal (`#edit-user-modal`) in [public/index.html](public/index.html) and [public/js/app.js](public/js/app.js).

## [1.0.10] - 2026-12-31
### Fixed
- **Fixed `"Too many requests. Please slow down."` Login Block Under Multi-User / Office NAT Traffic**:
  - Mounted `/api/auth` ahead of the general `apiLimiter` (and skipped `/auth` & `/health` in `apiLimiter`) so general dashboard/polling traffic can never block `/api/auth/login`.
  - Switched `apiLimiter` (`max: Math.max(config.rateLimitMax, 3000)`) and `broadcastLimiter` (`max: 60/min`) from shared-IP keys to per-user (`user:<id>`) keys (`tryGetRequestUser` / `req.user`), and keyed `authLimiter` per `IP + username` (`max: 50` failed attempts per 15 min) so ~100 concurrent users behind one corporate NAT IP never lock out each other.
  - Added frontend `scheduleRefreshGroupsData()` debouncing (`500ms`) and `2500ms` QR modal polling fallback in [public/js/app.js](public/js/app.js).

## [1.0.9] - 2026-12-31
### Added
- **Automatic Synced WhatsApp Contacts (`whatsapp_contacts`)**:
  - Hooked Baileys `messaging-history.set`, `contacts.upsert`, `contacts.update`, `chats.upsert`, and `lid-mapping.update` events plus full address-book snapshot sync (`resyncAppState(['critical_unblock_low'], true)`) inside `baileysManager.js` so each linked WhatsApp user automatically syncs saved contact names, phone numbers, and LID-resolved JIDs.
  - Strictly isolated synced contacts per `user_id` (`GET /api/groups/contacts`, `DELETE /api/groups/contacts/:id`), and updated `POST /api/groups/sync` (`🔄 Sync Live`) to sync both participating groups and WhatsApp contacts together.
  - Added **Step 2** view pills (`👥 WhatsApp Groups`, `👤 WhatsApp Contacts`, `🌐 All`) and **Groups & Contacts Directory** view toggle so users can search, filter, check synced WhatsApp contact names/numbers just like groups, combine groups + synced contacts + manual phone numbers in a single broadcast (`contactIds` + `groupIds` + `directNumbers` with automatic overlap deduplication), and send to any selection.

## [1.0.8] - 2026-12-31
### Changed & Simplified
- Replaced the `v1.0.7` separate **Individual Users** directory tab, target mode toggle, and contact modals with the clean `v1.0.6` UI plus a lightweight **Direct Individual WhatsApp Numbers** input box right inside **Step 2** (`#broadcast-direct-numbers`, `#direct-numbers-country-code`, `#direct-numbers-file-input`).
- Removed `/api/contacts` CRUD routes and the `individual_contacts` table while preserving `parseDirectRecipientInput` (`+Phone`, comma/newline-separated multiple numbers, `Name, +Phone`, `.txt`/`.csv` upload, optional `Country Code`), live `onWhatsApp` JID verification/caching, combined group + direct-number broadcasting, and `Target Type` (`group` / `individual`) history & CSV reporting.

## [1.0.7] - 2026-12-31
### Added
- Added **Individual Multiple Users (Phone Contacts) Messaging**:
  - New per-user `individual_contacts` table + `/api/contacts` routes (`GET`, `POST`, `POST /quick-paste`, `POST /import`, `PUT /:id`, `DELETE /:id`) with E.164 phone normalization, optional country-code `0`-prefix expansion, and strict per-user isolation.
  - Added live WhatsApp `onWhatsApp` verification & caching (`resolveContactJid`) in [baileysManager.js](src/whatsapp/baileysManager.js), unified group/individual dispatch (`groupIds` + `contactIds` + `{name}`/`{phone}` placeholders) in `broadcastRoutes.js` & `broadcastQueue.js`, and `recipient_type` (`group` / `individual`) tracking in history logs & CSV exports.
  - Updated mobile & desktop UI (`public/index.html`, `public/js/app.js`, `public/js/api.js`) with Step 2 Target Mode switcher (**Groups** / **Individual Users** / **Both**), **Individual Users** directory tab (`👤 Individual Users`), bulk paste/CSV/single-add modals, and updated [USER_GUIDE.md](USER_GUIDE.md).

## [1.0.6] - 2026-12-24
### Fixed
- Prevented Baileys WebSocket disconnects (`write ECONNABORTED` / `ECONNRESET` / `EPIPE` in `ws` `Sender.sendFrame`) from crashing Node (`server.js` + `baileysManager.js`) by attaching socket `'error'` listeners and suppressing transient network socket errors in `unhandledRejection` / `uncaughtException`.

## [1.0.5] - 2026-12-16
### Added & Fixed
- Added **Per-User Template, `.txt`, Image & Document Mapping** (`template_assignments` table + Admin **Map to Users** checkboxes & **`📄 Load .txt`** upload in Create / Edit / Save Template modals + card assignment badges).
- Locked template & media endpoints (`GET /api/templates`, `GET /api/templates/:id`, `POST /api/broadcast/start`, and static `/uploads/*`) strictly to assigned users for non-admin accounts (returning `HTTP 403` on cross-user access), preventing any user from reading or sending another user's `.txt`, image, or document.
- Enforced strict **Zero Cross-User Live Status Isolation**: scoped `GET /api/broadcast/active` and Socket.IO `broadcast:*` events (`user:<id>` rooms + client `senderUserId` check) strictly to the originating user, cleared composer/monitor DOM on logout/session expiry, and updated the Live Broadcast Monitor header (`Broadcast Completed` / `Broadcast Cancelled`) and hid **Stop Broadcast** once a job finishes.

## [1.0.4] - 2026-12-16
### Added & Hardened
- Enabled **Per-User Multi-WhatsApp Sessions** (`MultiSessionBaileysManager` storing isolated sessions under `data/wa_session/user_<id>` with automatic migration of any existing legacy root session to `user_1`). 10+ concurrent users can link and dispatch through their own WhatsApp numbers simultaneously (`MAX_CONCURRENT_JOBS=25`).
- Scoped `group_contacts` per `user_id` (`UNIQUE(user_id, group_jid)` with automatic non-destructive migration) and isolated all group/broadcast routes (`groupRoutes.js`, `broadcastRoutes.js`, `broadcastQueue.js`) so users only view, sync, and message their own WhatsApp groups.
- Enforced strict **Session & History Privacy**:
  - Locked all `/api/history/*` routes and **History & Reports** UI strictly to Administrators (`requireAdmin`).
  - Users can scan QR to link their own WhatsApp number (`POST /api/whatsapp/connect`) without seeing phone numbers or any other user's WhatsApp session.
  - Added Admin-only **Live WhatsApp Sessions Monitor** (`GET /api/whatsapp/sessions` and `POST /api/whatsapp/sessions/:userId/disconnect`, plus live `wa:sessions` Socket.IO updates in Security & User Management) so only Administrators can check all session statuses and force-disconnect any user's WhatsApp session.

## [1.0.3] - 2026-12-16
### Added & Optimized
- Added **Simultaneous Multi-Group Sending (`concurrency`)** worker pool (`1`, `5`, `10`, `20`, or `50` groups at once) in `BroadcastQueue` and Step 3 UI controls (`#broadcast-concurrency-select`).
- Fixed **`0s` Instant / No-Wait Delay** (`delayMs: 0`) across `app.js`, `broadcastRoutes.js`, `broadcastQueue.js`, and `config.js` so zero-delay sending never falls back to 2000ms or adds jitter sleep.
- Added single-upload **Baileys Media Cache + Pre-Upload Deduplication** (`mediaCache` + `ensureMediaUploaded`) and cached `GroupMetadata` reuse (`cachedGroupMetadata`) in `baileysManager.js`, so sending images/documents/videos/audio across 1,000+ groups uploads each file once instead of per group.
- Updated `package.json` & `README.md` `engines.node` requirement to `>=20.0.0` matching `@whiskeysockets/baileys`.

## [1.0.2] - 2026-12-14
### Fixed & Improved
- Resolved `.env`, SQLite DB, uploads, backups, WhatsApp `wa_session`, and logs relative to the application root (`__dirname`) in `src/config/config.js` and `src/utils/logger.js` instead of `process.cwd()`.
- Added explicit `cwd: __dirname` in `ecosystem.config.js` so hosting under `/opt/WhatsApp-Broadcast` works regardless of which working directory starts Node/PM2.

## [1.0.1] - 2026-12-14
### Fixed & Improved
- Removed hardcoded `PORT` / `HOST` overrides from `ecosystem.config.js` so PM2 respects any free port set in `.env` (for hosting alongside existing apps on ports `3000`, `8080`, etc. without Docker).
- Exposed `version` in `GET /api/health` for verifying the active release on live servers.
- Documented non-Docker multi-port server deployment and GitHub version/tag workflow in `README.md`.

## [1.0.0] - 2026-12-14
### Added & Hardened
- Enterprise dashboard for WhatsApp Group Broadcasting (text, images, documents, video, audio) supporting 1,000+ groups and concurrent users.
- Strict Role-Based Access Control (RBAC): normal users dispatch approved read-only templates (`/api/broadcast/start`) without rewriting messages; admins manage templates, gateway QR, backups, and user accounts.
- Security hardening: gated demo auto-login (`ENABLE_DEMO_LOGIN=false`), automatic cryptographic `.jwt_secret` fallback, JWT-authenticated Socket.IO rooms and `/uploads`, Helmet CSP, `trust proxy` support, rate limiters, audit logs, and graceful SQLite WAL + Baileys shutdown.
- Node 24 non-keepAlive IPv4 `fetchAgent` + Baileys media error diagnostics and live delivery stream failure reporting.
- Live hosting configs: `.env.example`, `ecosystem.config.js`, `Dockerfile`, `.dockerignore`, and `.gitignore`.
