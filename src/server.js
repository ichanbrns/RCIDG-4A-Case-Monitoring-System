const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const session = require('express-session');
const PDFDocument = require('pdfkit');
const XLSX = require('xlsx');
const crypto = require('crypto');
const { once } = require('node:events');

const { env, constants } = require('./config');
const logger = require('./logger');
const { run, get, all } = require('./db');
const { runMigrations } = require('./migrations');
const { saveCase } = require('./case-records');
const batches = require('./upload-batches');
const { batchBytes } = require('../public/upload-policy');
const { Transform } = require('node:stream');

const app = express();
const PORT = env.port;

fs.mkdirSync(env.dataDir, { recursive: true });
fs.mkdirSync(env.uploadDir, { recursive: true });

const PDF_LOGO_CANDIDATES = [
  path.join(__dirname, '..', 'public', 'CIDG LOGO.png'),
  path.join(__dirname, '..', 'public', 'cidg-logo.png'),
  path.join(__dirname, '..', 'public', 'logo.png'),
  path.join(__dirname, '..', '1.png')
];

const ROLE_PERMISSIONS = {
  Admin: ['cases:read', 'cases:write', 'reports:generate', 'audit:read', 'users:manage'],
  Staff: ['cases:read', 'cases:write', 'reports:generate'],
  User: ['cases:read']
};

const now = () => new Date().toISOString();

function apiError(res, status, code, message, details) {
  return res.status(status).json({ message, error: { code, message, details: details || null } });
}

function sanitizeText(value, maxLen = 1000) {
  return String(value || '')
    .trim()
    .replace(/[<>]/g, '')
    .slice(0, maxLen);
}

function parseAttachments(raw) {
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonArray(raw, fallback = []) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function resolvePdfLogoPath() {
  return PDF_LOGO_CANDIDATES.find((candidate) => fs.existsSync(candidate)) || null;
}

function hashPassword(password) {
  return `sha256:${crypto.createHash('sha256').update(String(password)).digest('hex')}`;
}

function verifyPassword(plain, stored) {
  if (!stored) return false;
  if (String(stored).startsWith('sha256:')) return hashPassword(plain) === stored;
  return plain === stored;
}

function getClientIp(req) {
  return (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
}

function normalizeCasePayload(body = {}) {
  return {
    control_no: sanitizeText(body.control_no, 120),
    datetime_received: sanitizeText(body.datetime_received, 50),
    sender: sanitizeText(body.sender, 200),
    subject: sanitizeText(body.subject, 300),
    nature_of_complaint: sanitizeText(body.nature_of_complaint, 600),
    priority_level: sanitizeText(body.priority_level, 150),
    target_date_sender: sanitizeText(body.target_date_sender, 40),
    referred_to: sanitizeText(body.referred_to, 200),
    target_date: sanitizeText(body.target_date, 40),
    date_referred: sanitizeText(body.date_referred, 40),
    action_taken: sanitizeText(body.action_taken, 3000),
    status: sanitizeText(body.status, 80),
    remarks: sanitizeText(body.remarks, 2000),
    dtpo: sanitizeText(body.dtpo, 150),
    victim: sanitizeText(body.victim, 200),
    suspect: sanitizeText(body.suspect, 200),
    synopsis: sanitizeText(body.synopsis, 4000),
    investigator_in_charge: sanitizeText(body.investigator_in_charge, 200)
  };
}

function validateCase(payload) {
  const required = ['datetime_received', 'sender', 'subject', 'nature_of_complaint', 'priority_level', 'status', 'investigator_in_charge'];
  for (const field of required) {
    if (!String(payload[field] || '').trim()) return `${field} is required`;
  }
  if (!constants.statuses.includes(payload.status)) return 'Invalid status';
  if ((payload.status.startsWith('Solved -') || payload.status.startsWith('Cleared -')) && !payload.remarks.trim()) {
    return 'Remarks is required for Solved/Cleared statuses';
  }
  return null;
}

async function logAudit(req, { action, module, affectedRecordId = '', recordLabel = '', details = '' }, write = run) {
  await write(
    `INSERT INTO activity_logs (user_id, username, action, module, ip_address, record_label, affected_record_id, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      req?.session?.user?.id || null,
      req?.session?.user?.username || 'system',
      action,
      module,
      getClientIp(req),
      recordLabel || '',
      String(affectedRecordId || ''),
      typeof details === 'string' ? details : JSON.stringify(details),
      now()
    ]
  );
}

function requireAuth(req, res, next) {
  if (!req.session.user) return apiError(res, 401, 'AUTH_REQUIRED', 'Unauthorized');
  return next();
}

function requirePermissions(...permissions) {
  return (req, res, next) => {
    const role = req.session?.user?.role;
    const allowed = permissions.every((permission) => (ROLE_PERMISSIONS[role] || []).includes(permission));
    if (!allowed) return apiError(res, 403, 'RBAC_FORBIDDEN', 'You are not allowed to perform this action');
    return next();
  };
}

function createRateLimiter({ windowMs, max, keyGenerator }) {
  const store = new Map();
  return (req, res, next) => {
    const key = keyGenerator(req);
    const ts = Date.now();
    const item = store.get(key);
    if (!item || ts - item.start > windowMs) {
      store.set(key, { count: 1, start: ts });
      return next();
    }
    item.count += 1;
    if (item.count > max) return apiError(res, 429, 'RATE_LIMITED', 'Too many requests. Please try again later.');
    return next();
  };
}

const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `login:${getClientIp(req)}`
});

const apiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: (req) => `api:${req.session?.user?.id || getClientIp(req)}`
});

function applyFilters(query, archived = false) {
  const where = [archived ? 'archived = 1' : 'archived = 0'];
  const params = [];
  if (query.search) {
    const s = `%${sanitizeText(query.search, 120)}%`;
    where.push(`(control_no LIKE ? OR sender LIKE ? OR subject LIKE ? OR nature_of_complaint LIKE ? OR victim LIKE ? OR suspect LIKE ? OR investigator_in_charge LIKE ?)`);
    params.push(s, s, s, s, s, s, s);
  }
  if (query.status) {
    where.push('status = ?');
    params.push(sanitizeText(query.status, 80));
  }
  if (query.priority) {
    where.push('priority_level = ?');
    params.push(sanitizeText(query.priority, 120));
  }
  if (query.sender) {
    where.push('sender LIKE ?');
    params.push(`%${sanitizeText(query.sender, 120)}%`);
  }
  if (query.investigator) {
    where.push('investigator_in_charge LIKE ?');
    params.push(`%${sanitizeText(query.investigator, 120)}%`);
  }
  if (query.month) {
    where.push(`strftime('%m', replace(datetime_received,'T',' ')) = ?`);
    params.push(String(query.month).padStart(2, '0'));
  }
  if (query.year) {
    where.push(`strftime('%Y', replace(datetime_received,'T',' ')) = ?`);
    params.push(String(query.year));
  }
  if (query.dateFrom) {
    where.push(`date(replace(datetime_received,'T',' ')) >= date(?)`);
    params.push(sanitizeText(query.dateFrom, 40));
  }
  if (query.dateTo) {
    where.push(`date(replace(datetime_received,'T',' ')) <= date(?)`);
    params.push(sanitizeText(query.dateTo, 40));
  }
  return { where: `WHERE ${where.join(' AND ')}`, params };
}

async function reportRowsAndSummary(query) {
  const { where, params } = applyFilters(query);
  const rows = await all(`SELECT * FROM referred_cases ${where} ORDER BY datetime(updated_at) DESC`, params);
  const solvedByType = {
    'Solved - RFI': 0,
    'Solved - Dismissed': 0,
    'Solved - On Trial': 0,
    'Solved - Convicted': 0,
    'Solved - Acquitted': 0
  };
  const clearedByType = {
    'Cleared - RFI': 0,
    'Cleared - Dismissed': 0,
    'Cleared - On Trial': 0
  };
  rows.forEach((row) => {
    if (solvedByType[row.status] !== undefined) solvedByType[row.status] += 1;
    if (clearedByType[row.status] !== undefined) clearedByType[row.status] += 1;
  });
  return {
    rows,
    summary: {
      total: rows.length,
      ongoing: rows.filter((r) => r.status === 'On Going Investigation').length,
      solved: rows.filter((r) => String(r.status || '').startsWith('Solved -')).length,
      cleared: rows.filter((r) => String(r.status || '').startsWith('Cleared -')).length,
      solved_by_type: solvedByType,
      cleared_by_type: clearedByType
    }
  };
}

// Older multipart clients share the same inclusive aggregate limit as chunked saves.
const disk = multer.diskStorage({
  destination: env.uploadDir,
  filename: (_, file, cb) => cb(null, batches.filename(file.originalname))
});
const upload = multer({
  storage: {
    _handleFile(req, file, cb) {
      const meter = new Transform({
        transform(data, encoding, done) {
          req.uploadBytes = (req.uploadBytes || 0) + data.length;
          done(null, req.uploadBytes <= batchBytes ? data : undefined);
        }
      });
      file.stream.on('error', () => meter.end());
      disk._handleFile(req, { ...file, stream: file.stream.pipe(meter) }, cb);
    },
    _removeFile: disk._removeFile.bind(disk)
  },
  limits: { fileSize: batchBytes + 1 },
  fileFilter: (_, file, cb) => {
    try { batches.validateName(file.originalname); }
    catch (error) { return cb(error); }
    return cb(null, true);
  }
});

app.disable('x-powered-by');
let activeRequests = 0;
let maintenance = false;
async function withMaintenance(action) {
  if (maintenance || activeRequests || batches.transferring()) throw new Error('Storage is busy. Please retry after the current operation finishes.');
  maintenance = true;
  try { return await action(); }
  finally { maintenance = false; }
}
app.use(['/api', '/uploads'], (req, res, next) => {
  if (maintenance) return apiError(res, 503, 'MAINTENANCE', 'Backup or recovery in progress. Please retry shortly.');
  if (req.path !== '/desktop-backup') {
    activeRequests++;
    res.once('close', () => { activeRequests--; });
  }
  next();
});
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(
  session({
    secret: env.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.isProduction && !process.versions.electron,
      maxAge: 8 * 60 * 60 * 1000
    }
  })
);
app.use('/uploads', requireAuth, requirePermissions('cases:read'), express.static(env.uploadDir));
for (const file of ['flatpickr.min.css', 'flatpickr.min.js']) {
  const asset = require.resolve('flatpickr/dist/' + file);
  app.get('/vendor/' + file, (_, res) => res.sendFile(asset));
}
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/', (req, res) => res.redirect(req.session.user ? '/index.html' : '/login.html'));

app.post('/api/login', loginRateLimiter, async (req, res, next) => {
  try {
    const username = sanitizeText(req.body.username, 80);
    const password = String(req.body.password || '');
    if (!username || !password) return apiError(res, 400, 'LOGIN_INVALID', 'Username and password are required');
    const userRow = await get(`SELECT id, username, password, full_name, role FROM users WHERE username=?`, [username]);
    if (!userRow || !verifyPassword(password, userRow.password)) {
      await logAudit(req, { action: 'AUTH_LOGIN_FAILED', module: 'auth', recordLabel: username });
      return apiError(res, 401, 'LOGIN_FAILED', 'Invalid credentials');
    }
    if (!String(userRow.password).startsWith('sha256:')) {
      await run(`UPDATE users SET password=? WHERE id=?`, [hashPassword(password), userRow.id]);
    }
    req.session.user = {
      id: userRow.id,
      username: userRow.username,
      full_name: userRow.full_name,
      role: userRow.role
    };
    await logAudit(req, { action: 'AUTH_LOGIN_SUCCESS', module: 'auth', affectedRecordId: userRow.id, recordLabel: userRow.username });
    return res.json({ ...req.session.user, permissions: ROLE_PERMISSIONS[userRow.role] || [] });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/logout', requireAuth, async (req, res, next) => {
  try {
    await logAudit(req, { action: 'AUTH_LOGOUT', module: 'auth', affectedRecordId: req.session.user.id, recordLabel: req.session.user.username });
    req.session.destroy(() => res.json({ ok: true }));
  } catch (error) {
    next(error);
  }
});

app.get('/api/me', requireAuth, (req, res) => {
  const role = req.session.user.role;
  res.json({ ...req.session.user, permissions: ROLE_PERMISSIONS[role] || [], desktopBackup: !!app.locals.desktopBackup });
});

batches.mount(app, requireAuth, requirePermissions('cases:write'), apiRateLimiter, createRateLimiter({
  windowMs: 60 * 1000, max: 30000, keyGenerator: req => req.sessionID
}));
app.use('/api', requireAuth, apiRateLimiter);

app.post('/api/desktop-backup', requirePermissions('users:manage'), async (req, res) => {
  if (!app.locals.desktopBackup || req.get('X-CMS-Desktop') !== '1') return res.sendStatus(404);
  try {
    await withMaintenance(app.locals.desktopBackup);
    res.json({ ok: true });
  } catch (error) {
    return apiError(res, 409, 'BACKUP_FAILED', error.message);
  }
});

app.get('/api/statuses', (req, res) => res.json(constants.statuses));

app.get('/api/users', requirePermissions('users:manage'), async (req, res, next) => {
  try {
    const rows = await all(`SELECT id, username, full_name, role, created_at FROM users ORDER BY id DESC`);
    return res.json(rows);
  } catch (error) {
    return next(error);
  }
});

app.post('/api/users', requirePermissions('users:manage'), async (req, res, next) => {
  try {
    const username = sanitizeText(req.body.username, 80);
    const fullName = sanitizeText(req.body.full_name, 120);
    const password = String(req.body.password || '');
    const role = sanitizeText(req.body.role, 20);
    if (!username || !fullName || !password) return apiError(res, 400, 'USER_VALIDATION', 'username, full_name, and password are required');
    if (!constants.roles.includes(role)) return apiError(res, 400, 'USER_ROLE_INVALID', 'Invalid role');
    const result = await run(
      `INSERT INTO users (username,password,full_name,role,created_at) VALUES (?, ?, ?, ?, ?)`,
      [username, hashPassword(password), fullName, role, now()]
    );
    await logAudit(req, { action: 'USER_CREATED', module: 'users', affectedRecordId: result.lastID, recordLabel: username, details: `role=${role}` });
    return res.status(201).json({ id: result.lastID, username, full_name: fullName, role });
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) return apiError(res, 409, 'USER_EXISTS', 'Username already exists');
    return next(error);
  }
});

app.get('/api/cases', requirePermissions('cases:read'), async (req, res, next) => {
  try {
    const { where, params } = applyFilters(req.query);
    const rows = await all(`SELECT * FROM referred_cases ${where} ORDER BY datetime(updated_at) DESC`, params);
    res.json({ total: rows.length, records: rows.map((row) => ({ ...row, attachments: parseAttachments(row.attachments_json) })) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/cases/summary', requirePermissions('cases:read'), async (req, res, next) => {
  try {
    const { where, params } = applyFilters(req.query);
    const rows = await all(`SELECT status FROM referred_cases ${where}`, params);
    res.json({
      total: rows.length,
      ongoing_investigation: rows.filter((r) => r.status === 'On Going Investigation').length,
      solved: rows.filter((r) => String(r.status || '').startsWith('Solved -')).length,
      cleared: rows.filter((r) => String(r.status || '').startsWith('Cleared -')).length
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/archived-cases', requirePermissions('cases:read'), async (req, res) => {
  const { where, params } = applyFilters(req.query, true);
  const rows = await all(`SELECT id, control_no, subject, investigator_in_charge, status, updated_at,
    COALESCE(
      (SELECT created_at FROM case_history WHERE case_id=referred_cases.id AND action='ARCHIVE'
       ORDER BY id DESC LIMIT 1),
      (SELECT created_at FROM activity_logs WHERE affected_record_id=CAST(referred_cases.id AS TEXT)
       AND module='cases' AND action='CASE_DELETE' ORDER BY id DESC LIMIT 1)
    ) AS archived_at
    FROM referred_cases ${where} ORDER BY updated_at DESC, id DESC`, params);
  res.json(rows);
});

for (const [route, archived] of [['/api/cases/:id', 0], ['/api/archived-cases/:id', 1]]) {
  app.get(route, requirePermissions('cases:read'), async (req, res) => {
    const row = await get('SELECT * FROM referred_cases WHERE id=? AND archived=?', [req.params.id, archived]);
    if (!row) return apiError(res, 404, 'CASE_NOT_FOUND', 'Case not found.');
    res.json({ ...row, attachments: parseAttachments(row.attachments_json) });
  });
}

app.get('/api/cases/:id/history', requirePermissions('cases:read'), async (req, res) => {
  const row = await get('SELECT id FROM referred_cases WHERE id=?', [req.params.id]);
  if (!row) return apiError(res, 404, 'CASE_NOT_FOUND', 'Case not found.');
  const entries = await all('SELECT * FROM case_history WHERE case_id=? ORDER BY id DESC', [row.id]);
  res.json(entries.map(({ changes_json, ...entry }) => ({ ...entry, changes: JSON.parse(changes_json) })));
});

function caseAction(action) {
  return async (req, res, next) => {
    let files = req.files || [];
    let batch;
    let committed = false;
    try {
      const body = req.body || {};
      if (req.uploadBytes > batchBytes) return apiError(res, 413, 'LIMIT_BATCH_SIZE', 'Choose up to 1 GB of new files per save.');
      const payload = normalizeCasePayload(body);
      if (String(body.control_no || '').trim().length > 120) {
        return apiError(res, 400, 'CASE_VALIDATION', 'Control numbers must be at most 120 characters.');
      }
      if (action === 'CREATE' || action === 'UPDATE') {
        const error = validateCase(payload);
        if (error) return apiError(res, 400, 'CASE_VALIDATION', error);
        if (body.uploadBatch !== undefined) {
          if (files.length) return apiError(res, 400, 'MIXED_UPLOAD', 'Use one upload method per save.');
          batch = await batches.claim(req, action);
          if (batch.result) {
            committed = true;
            return res.json(batch.result);
          }
          files = batch.files;
        }
      }
      const row = await saveCase({
        action, id: req.params.id, payload, files, username: req.session.user.username,
        pendingId: batch?.job && batch.id, expectedVersion: batch?.job?.version,
        keep: body.keep_attachments === undefined ? undefined : parseJsonArray(body.keep_attachments, null),
        audit: (write, record) => logAudit(req, {
          action: 'CASE_' + action, module: 'cases', affectedRecordId: record.id, recordLabel: record.control_no
        }, write)
      });
      committed = true;
      if (batch) await batches.complete(batch, { id: row.id, control_no: row.control_no });
      if (action === 'ARCHIVE') return res.json({ ok: true });
      return res.status(action === 'CREATE' ? 201 : 200).json({ ...row, attachments: parseAttachments(row.attachments_json) });
    } catch (error) {
      if (error.caseCode) return apiError(res, error.status, error.caseCode, error.message);
      if (error.code === 'SQLITE_CONSTRAINT' && /case_control_key|duplicate_control_no/.test(error.message)) {
        return apiError(res, 409, 'DUPLICATE_CONTROL_NO', 'This control number is already in use.');
      }
      return next(error);
    } finally {
      if (!committed) await Promise.all(files.map(file => fs.promises.unlink(file.path)
        .catch(error => logger.warn('Could not remove unsaved attachment', { message: error.message }))));
      if (!committed && batch) await batches.discard(batch);
    }
  };
}

const caseUpload = upload.array('attachments');
app.post('/api/cases', requirePermissions('cases:write'), caseUpload, caseAction('CREATE'));
app.put('/api/cases/:id', requirePermissions('cases:write'), caseUpload, caseAction('UPDATE'));
app.delete('/api/cases/:id', requirePermissions('cases:write'), caseAction('ARCHIVE'));
app.post('/api/cases/:id/restore', requirePermissions('cases:write'), caseAction('RESTORE'));

app.get('/api/activity-logs', requirePermissions('audit:read'), async (req, res, next) => {
  try {
    const rows = await all(`SELECT * FROM activity_logs ORDER BY datetime(created_at) DESC LIMIT 1000`);
    res.json(rows);
  } catch (error) {
    next(error);
  }
});

app.get('/api/reports/cases.csv', requirePermissions('reports:generate'), async (req, res, next) => {
  try {
    const { rows } = await reportRowsAndSummary(req.query);
    await logAudit(req, { action: 'REPORT_GENERATE', module: 'reports', recordLabel: 'CSV' });
    const headers = [
      'Control No.','Datetime Received','Sender','Subject','Nature of Complaint','Case Type','Target Date of Sender','Referred To','Target Date','Date Referred','Action Taken','Status','Remarks','DTPO','Victim','Suspect','Synopsis / Updates / Narrative','Investigator on Case / In-Charge','Uploading of Files'
    ];
    const data = rows.map((r) => [
      r.control_no, r.datetime_received, r.sender, r.subject, r.nature_of_complaint, r.priority_level, r.target_date_sender, r.referred_to, r.target_date,
      r.date_referred, r.action_taken, r.status, r.remarks, r.dtpo, r.victim, r.suspect, r.synopsis, r.investigator_in_charge,
      parseAttachments(r.attachments_json).map((a) => a.name).join('; ')
    ]);
    const csv = [headers, ...data].map((row) => row.map((c) => `"${String(c || '').replace(/"/g, '""')}"`).join(',')).join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="case_monitoring_referred_cases.csv"');
    res.send(csv);
  } catch (error) {
    next(error);
  }
});

app.get('/api/reports/cases.xlsx', requirePermissions('reports:generate'), async (req, res, next) => {
  try {
    const { rows } = await reportRowsAndSummary(req.query);
    await logAudit(req, { action: 'REPORT_GENERATE', module: 'reports', recordLabel: 'Excel' });
    const json = rows.map((r) => ({
      'Control No.': r.control_no,
      'Datetime Received': r.datetime_received,
      Sender: r.sender,
      Subject: r.subject,
      'Nature of Complaint': r.nature_of_complaint,
      'Case Type': r.priority_level,
      'Target Date of Sender': r.target_date_sender,
      'Referred To': r.referred_to,
      'Target Date': r.target_date,
      'Date Referred': r.date_referred,
      'Action Taken': r.action_taken,
      Status: r.status,
      Remarks: r.remarks,
      DTPO: r.dtpo,
      Victim: r.victim,
      Suspect: r.suspect,
      'Synopsis / Updates / Narrative': r.synopsis,
      'Investigator on Case / In-Charge': r.investigator_in_charge,
      'Uploading of Files': parseAttachments(r.attachments_json).map((a) => a.name).join('; ')
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(json), 'Referred Cases');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="case_monitoring_referred_cases.xlsx"');
    res.send(buf);
  } catch (error) {
    next(error);
  }
});

app.get('/api/reports/cases.pdf', requirePermissions('reports:generate'), async (req, res, next) => {
  try {
    const { rows, summary } = await reportRowsAndSummary(req.query);
    await logAudit(req, { action: 'REPORT_GENERATE', module: 'reports', recordLabel: 'PDF' });
    const filters = Object.entries(req.query)
      .filter(([, v]) => String(v || '').trim())
      .map(([k, v]) => `${k}: ${v}`)
      .join(' | ');

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="case_monitoring_referred_cases.pdf"');
    const doc = new PDFDocument({ margin: 14, size: 'A3', layout: 'landscape' });
    doc.pipe(res);

    const pageTextWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const logoPath = resolvePdfLogoPath();

    doc.fillColor('#0b3d91').font('Helvetica-Bold').fontSize(16).text('CIDG RFU 4A', { align: 'center' });
    doc.fillColor('#1f5fae').font('Helvetica-Bold').fontSize(11).text('Investigation Section', { align: 'center' });
    if (logoPath) {
      try {
        doc.image(logoPath, doc.page.width - 92, doc.page.margins.top, { fit: [64, 52] });
      } catch {
        // keep resilient when logo is unreadable
      }
    }
    doc.moveDown(0.3);
    doc.fillColor('#0f223d').font('Helvetica').fontSize(8.5).text(`Date Generated: ${new Date().toLocaleString()}`);
    doc.text(`Applied Filters: ${filters || 'None'}`);
    doc.text(`Summary: Total ${summary.total} | Ongoing ${summary.ongoing} | Solved ${summary.solved} | Cleared ${summary.cleared}`);
    doc.moveDown(0.4);

    const cols = [
      { h: 'Ctrl #', k: 'control_no', w: 70 },
      { h: 'Datetime Received', k: 'datetime_received', w: 110 },
      { h: 'Sender', k: 'sender', w: 140 },
      { h: 'Subject', k: 'subject', w: 260 },
      { h: 'Status', k: 'status', w: 140 },
      { h: 'Case Type', k: 'priority_level', w: 120 },
      { h: 'Investigator', k: 'investigator_in_charge', w: 140 }
    ];

    // Ensure columns occupy full printable width by scaling defined widths
    const pageContentWidth = pageTextWidth; // available width between margins
    const totalDefinedWidth = cols.reduce((s, c) => s + (c.w || 0), 0);
    if (totalDefinedWidth > 0 && Math.abs(totalDefinedWidth - pageContentWidth) > 2) {
      const scale = pageContentWidth / totalDefinedWidth;
      let acc = 0;
      cols.forEach((c, idx) => {
        // scale and round last column to absorb rounding error
        if (idx === cols.length - 1) {
          c.w = Math.max(40, Math.round(pageContentWidth - acc));
        } else {
          c.w = Math.max(40, Math.round((c.w || 0) * scale));
          acc += c.w;
        }
      });
    }

    // Helper to render header and ensure y position
    function renderPdfHeader(startY) {
      let xh = doc.page.margins.left;
      cols.forEach((c) => {
        doc.rect(xh, startY, c.w, 18).fillAndStroke('#eaf2ff', '#9db4d3');
        doc.fillColor('#0f223d').font('Helvetica-Bold').fontSize(8).text(c.h, xh + 4, startY + 5, { width: c.w - 8 });
        xh += c.w;
      });
      return startY + 18;
    }

    let yPos = doc.y;
    yPos = renderPdfHeader(yPos);

    // Render rows with auto height based on cell text wrapping
    rows.forEach((r) => {
      const cellHeights = cols.map((c) => {
        const text = String(r[c.k] || 'N/A');
        return doc.heightOfString(text, { width: c.w - 8, font: 'Helvetica', size: 8 });
      });
      const rowHeight = Math.max(16, ...cellHeights) + 8;

      if (yPos + rowHeight > doc.page.height - doc.page.margins.bottom) {
        doc.addPage({ margin: 14, size: 'A3', layout: 'landscape' });
        yPos = doc.page.margins.top;
        yPos = renderPdfHeader(yPos);
      }

      let xh = doc.page.margins.left;
      cols.forEach((c, idx) => {
        doc.rect(xh, yPos, c.w, rowHeight).stroke('#d8e2f3');
        doc.fillColor('#0f223d').font('Helvetica').fontSize(8).text(String(r[c.k] || 'N/A'), xh + 4, yPos + 4, {
          width: c.w - 8,
          align: 'left'
        });
        xh += c.w;
      });

      yPos += rowHeight;
    });

    doc.end();
  } catch (error) {
    next(error);
  }
});

app.get('/api/cases/:id/report.pdf', requirePermissions('reports:generate'), async (req, res, next) => {
  try {
    const r = await get(`SELECT * FROM referred_cases WHERE id=? AND archived=0`, [req.params.id]);
    if (!r) return apiError(res, 404, 'CASE_NOT_FOUND', 'Not found');
    await logAudit(req, { action: 'REPORT_GENERATE_INDIVIDUAL', module: 'reports', recordLabel: r.control_no, affectedRecordId: req.params.id });
    res.setHeader('Content-Type', 'application/pdf');
    const doc = new PDFDocument({ margin: 30, size: 'A4' });
    doc.pipe(res);
    doc.fontSize(13).text('CIDG RFU 4A', { align: 'center' });
    doc.fontSize(11).text('Investigation Section', { align: 'center' });
    doc.text('Case Monitoring of Referred Cases', { align: 'center' });
    doc.moveDown();
    const lines = [
      ['Control No.', r.control_no],
      ['Datetime Received', r.datetime_received],
      ['Sender', r.sender],
      ['Subject', r.subject],
      ['Nature of Complaint', r.nature_of_complaint],
      ['Case Type', r.priority_level],
      ['Target Date of Sender', r.target_date_sender],
      ['Referred To', r.referred_to],
      ['Target Date', r.target_date],
      ['Date Referred', r.date_referred],
      ['Action Taken', r.action_taken],
      ['Status', r.status],
      ['Remarks', r.remarks],
      ['DTPO', r.dtpo],
      ['Victim', r.victim],
      ['Suspect', r.suspect],
      ['Synopsis / Updates / Narrative', r.synopsis],
      ['Investigator on Case / In-Charge', r.investigator_in_charge]
    ];
    lines.forEach(([k, v]) => doc.fontSize(9).text(`${k}: ${v || 'N/A'}`));
    doc.moveDown(0.5).text('Uploading of Files:');
    const files = parseAttachments(r.attachments_json);
    if (!files.length) doc.text('- None');
    files.forEach((f) => doc.text(`- ${f.name} (${f.path})`));
    doc.end();
  } catch (error) {
    next(error);
  }
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.caseCode) return apiError(res, err.status, err.caseCode, err.message);
  if (err.type === 'entity.too.large') return apiError(res, 413, 'REQUEST_TOO_LARGE', 'Upload chunk or metadata too large.');
  if (err.code === 'ENOSPC') return apiError(res, 507, 'NO_SPACE', 'Not enough disk space to save these files.');
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return apiError(res, 413, err.code, 'Choose up to 1 GB of new files per save.');
    }
    return apiError(res, 400, err.code, err.message);
  }
  logger.error('Unhandled error', { path: req.path, message: err.message, stack: err.stack });
  return apiError(res, 500, 'INTERNAL_ERROR', err.message || 'Server error');
});

let serverInstance;

async function startServer(port = PORT, host = '127.0.0.1') {
  if (serverInstance?.listening) return serverInstance;
  await runMigrations();
  await batches.recover();
  const server = app.listen(port, host);
  await once(server, 'listening');
  serverInstance = server;
  logger.info('RCIDG 4A Case Monitoring System listening on port ' + server.address().port);
  return server;
}

if (require.main === module) {
  startServer().catch((error) => {
    logger.error('Failed to start server', { message: error.message, stack: error.stack });
    process.exit(1);
  });
}

module.exports = { app, startServer, hashPassword, ROLE_PERMISSIONS, withMaintenance };
