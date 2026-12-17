# RCIDG 4A Case Monitoring System

Single-user desktop and local web case monitoring system for RCIDG 4A Investigation Section, with RBAC, audit logging, security hardening, reporting, backup/recovery scripts, and test coverage for critical workflows.

## Project Overview

This project runs as:
- **Electron desktop app** (`main.js`) embedding the local Express server
- **Express + SQLite backend** (`src/server.js`)
- **Vanilla JS frontend** (`public/*`)

Core modules now include:
- Role-based access control (Admin / Staff / User)
- Audit trail for authentication, CRUD, reports, and user management
- API rate limiting (login + authenticated API)
- Centralized config, logger, database, and migrations
- Backup and restore utilities
- Backend + frontend tests

---

## Folder Structure

```text
.
├─ main.js
├─ server.js                    # thin entry forwarding to src/server.js
├─ src/
│  ├─ config.js                 # env + app constants
│  ├─ logger.js                 # winston logger
│  ├─ db.js                     # sqlite wrappers
│  ├─ migrations.js             # schema migrations + seed users
│  └─ server.js                 # backend API + middleware + RBAC + reports
├─ public/
│  ├─ index.html
│  ├─ app.js
│  ├─ styles.css
│  └─ login.html
├─ scripts/
│  ├─ migrate.js
│  ├─ backup-db.js
│  └─ restore-db.js
├─ tests/
│  ├─ backend/
│  │  ├─ auth-rbac.test.js
│  │  └─ cases-crud.test.js
│  └─ frontend/
│     └─ ui-structure.test.js
├─ .env.example
├─ .env.production.example
└─ ecosystem.config.js
```

---

## Setup Instructions

## 1) Install dependencies

```bash
npm install
```

## 2) Configure environment

The desktop app, batch launcher, local server, migrations and maintenance commands use the same per-Windows-user folder by default. No configuration is required. The example environment files are references only. Supply overrides through the operating system environment for **every** launch method. Use absolute paths.

On Windows, **Start Case Monitoring.bat** opens the running desktop or local server in your browser if it already owns the storage folder. Keep that app running while using the browser. Both use the running server's version. To use the website from the project files, close the desktop app after uploads finish and run the batch file again. Keep the new console window open.

Starting with 1.1.6, opening the desktop app while the local website is running also reuses the existing server. Keep the website console open in this mode. Uploads use browser storage and desktop backup controls are unavailable. For native file handling and desktop backup, finish uploads, close both and start the desktop app first.

To check an installation from the project directory, set ELECTRON_RUN_AS_NODE=1 for the test process and run the installed executable with **scripts/check-installed.js**. It creates a temporary database and transfers a 3 GB file. Pass **--live** instead for a read-only comparison against the running local server. Clear ELECTRON_RUN_AS_NODE before normal desktop startup.

## 3) Run migrations

```bash
npm run migrate
```

## 4) Start app

Server mode:

```bash
npm run start:server
```

Electron mode:

```bash
npm start
```

---

## Environment Variables

See `.env.example` and `.env.production.example`.

- `NODE_ENV` = `development` | `production`
- `PORT` = server port (default `3000`)
- `SESSION_SECRET` = session signing secret
- `LOG_LEVEL` = `error|warn|info|debug`
- `CMS_STORAGE_ROOT` = base storage path for db/uploads/backups
- `DB_FILE` = sqlite filename
- `BACKUP_DIR` = output location for backups

---

## Database Setup & Migrations

Migrations are managed in `src/migrations.js` and tracked in `schema_migrations` table.

Run:

```bash
npm run migrate
```

Seeded users:
- `admin / admin123` → Admin
- `investigator / invest123` → Staff
- `viewer / viewer123` → User

> Change default passwords immediately in production.

---

## Security Features Implemented

- RBAC middleware for API actions
- Frontend permission guards for menu/actions
- Auth/session protection (`httpOnly`, `sameSite`, secure cookie in prod)
- Login + API rate limiting
- Input sanitization on backend payloads
- File upload extension filtering + safer filenames
- Consistent structured API error responses
- Sensitive settings moved to environment config

---

## User Roles Overview

- **Admin**
  - Cases read/write
  - Reports generate
  - Audit logs view
  - User management

- **Staff**
  - Cases read/write
  - Reports generate

- **User**
  - Cases read only

---

## Audit Logs

Audit logs are stored in `activity_logs` with key fields:
- `user_id`
- `username`
- `action`
- `module`
- `ip_address`
- `record_label`
- `affected_record_id`
- `details`
- `created_at`

Admin can view logs through the Activity Log view.

---

## Testing Instructions

Run all tests:

```bash
npm test
```

Current test coverage includes:
- Authentication and RBAC integration
- Case CRUD integration
- Frontend RBAC/UI structure hooks

---

## Case records

- Leave **Control No.** blank on a new case to generate a number such as `RCIDG4A-2026-00001`. The year follows Philippine time when the case is saved. Each January 1 starts a new sequence at `00001`. The next number follows the highest automatic sequence or matching existing number for that year, including manual and archived records. After `99999`, enter a unique number manually.
- The one-time upgrade assigns annual numbers to blank entries and recognized legacy automatic numbers. It uses case creation history or the creation log, then record ID to break ties. For blanks without creation dates, it uses the received date, last update or upgrade date in that order. Previously assigned annual numbers remain reserved.
- Older versions did not flag manual input. The upgrade recognizes an exact `RFU4A-` plus 13 digits and an optional collision suffix only when the timestamp matches the original save within one minute and the original labels do not conflict. Without a creation timestamp it checks the last update. Review ambiguous numbers or exhausted annual sequences manually. **History** shows the original and replacement values under **Control number migration**.
- Leaving the field blank during an edit keeps the current number. Manually entered numbers are trimmed and checked across all records without regard to ASCII letter case.
- Choose **History** on a case to see saved changes, including previous and new values, attachment names, timestamps and the editor. Field history starts with version 1.1.3. Earlier changes cannot be reconstructed.
- The existing case read and write permissions apply. Complete database backups include the history. To exercise the workflow using temporary data, run the Electron test script **scripts/check-case-history.js** with ELECTRON_RUN_AS_NODE unset.

## Attachment uploads

In Add Record and Edit Record, open **Case folder** and choose **Add files** alongside the relevant entry. The 37 entries follow page 1 of the CIDG table of contents. Search by code (for example, F4c), document type or filename. **With files** shows only populated entries. Older files without a section appear in **Unfiled**. Save or update the record to keep the changes.

In Edit Record, expand **Unfiled** and select **Move to…** beside a file to choose its folder entry. Select **Update** to save. Filed attachments have no move control. Filing a saved attachment does not upload it again or count toward the shared 3 GB allowance.

Select up to 3 GB (3,072 MB or 3,221,225,472 bytes) of new files per save. The limit includes the exact boundary for one file or multiple files combined. Existing attachments do not count. The old 15 MB per-file and 20-file limits have been removed. The server still limits the JSON selection metadata to 2 MB.

After confirmation, the form minimizes and a progress panel shows the current file, percentage and remaining size. You can search, filter and view reports while the upload runs. Finish or cancel the current upload before opening another record, signing out or running a backup. Cancellation is unavailable during the final save.

Wait for **Progress saved** before closing. Starting with version 1.1.5, reopening the app and signing in as the same user automatically resumes confirmed saves from their last completed 4 MB chunk. Temporary connection failures retry up to four times. An interrupted chunk may repeat. An unconfirmed form or an upload started in an older version cannot resume this way.

- **Desktop** keeps a reference to each original file. Keep the files in place and unchanged until the save finishes. If a drive disconnects or a file changes, the upload pauses. Reconnect the drive or restore the original file and choose **Retry upload**.
- **Browser** saves a temporary copy in IndexedDB before starting. Reopen the same address in the same browser profile. Allow enough storage for the copy and keep site data intact.
- **Cancel** discards the checkpoint. In the original session the form still has the selection. After a restart, canceling discards the pending changes. The previous saved case remains intact.
- Checkpoints and staged files under **.cms-upload-parts** are local to the active storage folder. Keep this folder protected alongside the database. Backups exclude pending uploads and restoring a backup replaces the current queue. Large attachments increase the disk space required for complete backups.

Run **node scripts/check-upload-resume.js** to test desktop restarts, recovery after forced shutdown and a disconnected source. Pass **--browser** to test browser storage across processes.

To exercise real transfer sizes with temporary test data, run the Electron script **scripts/check-uploads.js** for one file or pass **--multi** for 32 files. Both tests write and verify a full 3 GB.

## Storage, backup and recovery

The default directory for the desktop app, local server and maintenance tools is **%APPDATA%\Case Monitoring System**. Close older versions and local servers before upgrading. The first launch moves the old **%APPDATA%\case-monitoting-system** profile inside the new directory. If the old directory holds the only database, its database, uploads, backups, upload checkpoints and restore staging move together. An interrupted move resumes on the next launch.

If both folders contain databases, the current database stays active. The older installation is preserved intact in a **previous-installation-…** subfolder. Conflicting folders are also preserved instead of overwritten. The application never merges databases. An explicit **CMS_STORAGE_ROOT** uses the selected directory and skips automatic migration of the default folders.

- **data** contains the SQLite database.
- **Electron** contains desktop preferences, cache and browser session data.
- **uploads** contains the original files. Keep the flat folder structure.
- **backups** holds complete backup folders. BACKUP_DIR redirects automatic and command-line backups. Pre-restore safety copies always stay under the active storage root.

### Desktop

Sign in as Admin and select **Backup & restore** in the sidebar to see the active paths. Choose **Create backup** and select a destination outside data and uploads. Each completed folder contains database.db, uploads and manifest.json with SHA-256 checksums. Copy the entire folder. Accounts, all case records, activity logs and all uploaded files are included. Unsaved drafts and unsaved file selections are excluded.

Electron creates a daily snapshot at first startup each local day and checks hourly while open. Manual backups capture later changes. No automatic deletion occurs. Monitor free space and move older copies to protected storage. Backups are unencrypted. Keep a copy on a separate secured drive in case the computer fails.

To recover, choose **Restore**, select the folder containing manifest.json, check the case count and confirm **Restore and restart**. This replaces the entire database and uploads, including accounts. Log in with the credentials from the backup. Only select trusted copies. Checksums detect changes but cannot authenticate the source.

Restores stage and verify the files before switching. To undo a restore, restore its CMS-before-restore folder. If the old data cannot be backed up normally, a CMS-rescue folder preserves raw originals including any SQLite sidecars. Keep these for manual recovery. An interrupted swap rolls back on the next start. Do not edit .cms-restore or .cms.lock.

### Offline commands and migration

Close the application and local server first. Run these commands from the project folder. Replace the example path with the complete folder printed by the backup command.

~~~powershell
npm run backup:db
npm run restore:db -- "D:\Case Backups\CMS-manual-example"
~~~

For older project-local data, run **npm run backup:db -- --legacy** to snapshot the project's data and uploads together. Review which database you want to keep before restoring. If both the desktop and project contain cases, back up both separately. A lone legacy .db file lacks attachment contents and cannot be used as a complete backup. Preserve that file and its matching uploads separately.

### Verification and packaging

Run **npm test** for automated tests. Run **node_modules\.bin\electron.cmd scripts/check-desktop-backup.js** from PowerShell with ELECTRON_RUN_AS_NODE unset for an isolated Electron smoke test with simulated dialogs. Build the Windows installer with **npm run build**.

## Logging

Logging uses `winston` (`src/logger.js`) with timestamped levels:
- `info`
- `warn`
- `error`
- `debug`

Set verbosity with `LOG_LEVEL`.

## Investigation journal

In Add Record or Edit Record, select **View Journal** beside **Synopsis / Updates / Narrative**. Use **Add Entry** or **Edit** to record the five fields on page 2 of the CIDG form. Confirm each entry, select **Done**, then save or update the case. The preview shows the latest three entries. Earlier narratives appear as undated entries until you supply a date.
