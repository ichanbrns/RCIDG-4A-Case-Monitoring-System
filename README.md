# CIDG RFU4A Case Monitoring System

Production-ready desktop/web case monitoring system for CIDG RFU4A Investigation Section, with RBAC, audit logging, security hardening, reporting, backup/recovery scripts, and test coverage for critical workflows.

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

Copy and edit:

```bash
copy .env.example .env
```

Set at minimum:
- `SESSION_SECRET` (strong random string)
- `CMS_STORAGE_ROOT`
- `DB_FILE`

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

## Backup & Recovery

Create backup:

```bash
npm run backup:db
```

Restore backup:

```bash
npm run restore:db -- <path-to-backup-file>
```

Example:

```bash
npm run restore:db -- backups/rfu4a_referred_cases_2026-04-07T03-24-00-000Z.db
```

---

## Deployment Instructions

For Node/PM2 deployment:

1. Configure `.env.production`
2. Install dependencies: `npm install --omit=dev`
3. Run migrations: `npm run migrate`
4. Start with PM2:

```bash
pm2 start ecosystem.config.js --env production
```

For desktop distribution, continue using `electron-builder` (`npm run build`).

---

## Logging

Logging uses `winston` (`src/logger.js`) with timestamped levels:
- `info`
- `warn`
- `error`
- `debug`

Set verbosity with `LOG_LEVEL`.
