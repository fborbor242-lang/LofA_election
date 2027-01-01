const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const { generateLoginOtp, hashLoginOtp, verifyLoginOtp } = require('./login-otp.cjs');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { normalizeUnusedElectionId } = require('./election-id-migration.cjs');
const APPLICATION_DATA_RESET_ACTION = 'One-time application-data reset completed; administrator accounts and position definitions were preserved.';

const resetTokens = new Map();
const loginOtpChallenges = new Map();
const passwordResetLifetimeMs = 30 * 60 * 1000;
const loginOtpLifetimeMs = 5 * 60 * 1000;
const loginOtpMaxAttempts = 5;
const settingsEncryptionSecret = process.env.SETTINGS_ENCRYPTION_KEY || process.env.JWT_SECRET || '';
const settingsEncryptionKey = settingsEncryptionSecret &&
  !['development-only-change-this-secret', 'replace-with-a-long-random-secret'].includes(settingsEncryptionSecret)
  ? crypto.createHash('sha256').update('lofa-settings-encryption-v1\0').update(settingsEncryptionSecret).digest()
  : null;

function encryptSettingsSecret(secret) {
  if (!settingsEncryptionKey) throw new Error('Configure SETTINGS_ENCRYPTION_KEY or a non-default JWT_SECRET before connecting Gmail.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', settingsEncryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptSettingsSecret(encrypted) {
  if (!settingsEncryptionKey) throw new Error('Gmail credentials cannot be decrypted without the configured settings encryption key.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', settingsEncryptionKey, Buffer.from(encrypted.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(encrypted.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted.data, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function parseGmailRelayUrl(value) {
  try {
    const url = new URL(String(value));
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'script.google.com' ||
      !/^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname) ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash
    ) return null;
    return url;
  } catch {
    return null;
  }
}

async function callGmailRelay(url, secret, payload) {
  if (process.env.NODE_ENV === 'test') return { ok: true, email: 'admin@gmail.com', supportsOtp: true };
  const relayUrl = parseGmailRelayUrl(url);
  if (!relayUrl) throw new Error('Configured Gmail relay URL is invalid.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(relayUrl.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, secret }),
      signal: controller.signal,
    });
    const result = await response.json();
    if (!response.ok || result.ok !== true) {
      const error = new Error('Gmail relay rejected the request.');
      error.code = result.error || `HTTP_${response.status}`;
      throw error;
    }
    return result;
  } finally {
    clearTimeout(timeout);
  }
}

async function sendPasswordResetEmail(to, resetUrl) {
  await callGmailRelay(
    state.settings.gmailRelayUrl,
    decryptSettingsSecret(state.settings.gmailRelaySecretEncrypted),
    {
      action: 'send',
      to,
      resetUrl,
    }
  );
}

async function sendLoginOtpEmail(to, code) {
  await callGmailRelay(
    state.settings.gmailRelayUrl,
    decryptSettingsSecret(state.settings.gmailRelaySecretEncrypted),
    {
      action: 'send_otp',
      to,
      code,
    }
  );
}

function isValidEmail(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: process.env.CLIENT_ORIGIN || '*' } });
const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'development-only-change-this-secret';
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'false' ? false : { rejectUnauthorized: false } }) : null;
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
const candidateUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 7 },
  fileFilter: (_req, file, cb) => {
    const imageOnly = ['partyLogo', 'candidatePhoto'].includes(file.fieldname);
    const allowed = imageOnly ? ['.jpg', '.jpeg', '.png'] : ['.pdf', '.jpg', '.jpeg', '.png'];
    if (!allowed.includes(path.extname(file.originalname).toLowerCase())) {
      return cb(new Error(imageOnly ? 'Party logos and candidate photos must be JPG or PNG images.' : 'Only PDF, JPG and PNG documents are allowed'));
    }
    cb(null, true);
  }
});
app.get('/api/candidates/:id/documents/:documentId', auth(['admin', 'superadmin']), (req, res) => {
  const candidate = state.candidates.find(item => item.id === Number(req.params.id));
  const document = candidate?.documents?.find(item => item.id === req.params.documentId) ||
    [candidate?.partyLogo, candidate?.candidatePhoto].find(item => item?.id === req.params.documentId);
  if (!document?.data) return res.status(404).json({ error: 'Supporting document not found. Older uploaded files may no longer be available.' });
  const contents = Buffer.from(document.data, 'base64');
  res.set({
    'Content-Type': document.type || 'application/octet-stream',
    'Content-Length': contents.length,
    'Content-Disposition': `inline; filename="${path.basename(document.name || 'supporting-document').replace(/["\\]/g, '_')}"`,
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(contents);
});
const passportUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_req, file, cb) => cb(null, `passport-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${path.extname(file.originalname).toLowerCase()}`)
  }),
  limits: { fileSize: 3 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png'];
    cb(allowed.includes(path.extname(file.originalname).toLowerCase()) ? null : new Error('Only JPG or PNG photographs are allowed'), true);
  }
});

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.CLIENT_ORIGIN || true, credentials: true }));
app.use(express.json({ limit: '2mb' }));
app.use(morgan('combined'));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false }));
app.get('/api/uploads/:filename', auth(), (req, res) => {
  res.sendFile(path.join(uploadDir, path.basename(req.params.filename)), error => {
    if (error) res.status(404).json({ error: 'Supporting document not found' });
  });
});

const now = () => new Date().toISOString();
const DEFAULT_SCHEDULE_TIMEZONE = 'Africa/Kigali';
const zonedDateTime = (date, time, timezone) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !/^\d{2}:\d{2}$/.test(String(time))) return null;
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  const validDate = new Date(target);
  if (
    validDate.getUTCFullYear() !== year ||
    validDate.getUTCMonth() !== month - 1 ||
    validDate.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59
  ) return null;

  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || DEFAULT_SCHEDULE_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    let timestamp = target;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp))
        .filter(part => part.type !== 'literal')
        .map(part => [part.type, Number(part.value)]));
      const representedAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
      const adjusted = target - (representedAsUtc - timestamp);
      if (adjusted === timestamp) break;
      timestamp = adjusted;
    }
    const result = Object.fromEntries(formatter.formatToParts(new Date(timestamp))
      .filter(part => part.type !== 'literal')
      .map(part => [part.type, Number(part.value)]));
    if (
      result.year !== year ||
      result.month !== month ||
      result.day !== day ||
      result.hour !== hour ||
      result.minute !== minute
    ) return null;
    return timestamp;
  } catch {
    return null;
  }
};
const scheduleBounds = schedule => {
  if (!schedule?.openDate || !schedule?.closeDate) return null;
  const start = zonedDateTime(schedule.openDate, schedule.openTime || '00:00', schedule.timezone);
  const end = zonedDateTime(schedule.closeDate, schedule.closeTime || '23:59', schedule.timezone);
  if (start === null || end === null || start > end) return null;
  return { start, end };
};
const scheduleStatus = schedule => {
  if (schedule?.status === 'Cancelled') return 'Cancelled';
  const bounds = scheduleBounds(schedule);
  if (!bounds) return 'Draft';
  if (Date.now() < bounds.start) return 'Scheduled';
  if (Date.now() >= bounds.end) return 'Closed';
  return 'Open';
};
const scheduleIsOpen = schedule => scheduleStatus(schedule) === 'Open';
const SCHEDULE_STAGES = ['registration', 'candidate', 'preparation', 'voting'];
const createElectionSchedules = electionId => Object.fromEntries(SCHEDULE_STAGES.map(stage => [stage, {
  electionId: Number(electionId),
  openDate: '',
  openTime: '',
  closeDate: '',
  closeTime: '',
  timezone: DEFAULT_SCHEDULE_TIMEZONE,
  status: 'Draft',
}]));
const schedulesForElection = electionId => ({
  ...createElectionSchedules(electionId),
  ...(state.schedules[String(electionId)] || {}),
});
const scheduleForElection = (electionId, stage) => schedulesForElection(electionId)[stage] || null;
const singleElectionId = () => state.elections.length === 1 ? state.elections[0].id : null;
const schedulesWithCurrentStatus = electionId => Object.fromEntries(Object.entries(schedulesForElection(electionId)).map(([stage, schedule]) => [
  stage,
  { ...schedule, status: scheduleStatus(schedule) },
]));
const electionStatusForDisplay = election => {
  if (election.published) return 'Published';
  if (election.certified) return 'Completed';
  const voting = scheduleForElection(election.id, 'voting');
  if (scheduleBounds(voting)) {
    const status = scheduleStatus(voting);
    if (status === 'Closed') return 'Completed';
    if (status === 'Scheduled' || status === 'Open' || status === 'Cancelled') return status;
  }
  const start = electionTimestamp(election.startDate);
  const end = electionTimestamp(election.endDate);
  if (start !== null && end !== null) {
    if (Date.now() < start) return 'Scheduled';
    if (Date.now() <= end) return 'Open';
    return 'Completed';
  }
  if (election.status === 'Under Verification' || election.status === 'Closed') return 'Completed';
  if (election.status === 'Upcoming') return 'Scheduled';
  return election.status;
};
const activeSchedulesForStage = stage => Object.entries(state.schedules).flatMap(([electionId, schedules]) => {
  const schedule = schedules?.[stage];
  return schedule && scheduleIsOpen(schedule) ? [{ electionId: Number(electionId), schedule }] : [];
});
const findOpenSchedule = (stage, electionId) => {
  if (electionId !== undefined && electionId !== null && electionId !== '') {
    const schedule = scheduleForElection(electionId, stage);
    return schedule && scheduleIsOpen(schedule) ? { electionId: Number(electionId), schedule } : null;
  }
  const active = activeSchedulesForStage(stage);
  return active.length === 1 ? active[0] : null;
};
const electionTimestamp = value => {
  if (!value) return null;
  const localDateTime = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?$/.exec(String(value || ''));
  if (localDateTime) return zonedDateTime(localDateTime[1], localDateTime[2], DEFAULT_SCHEDULE_TIMEZONE);
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
};
const validDateOfBirth = value => {
  const date = String(value || '').slice(0, 10);
  const parsed = new Date(`${date}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === date &&
    date < new Date().toISOString().slice(0, 10);
};
const identityMatchesMember = (body, member) =>
  member &&
  member.status === 'Approved' &&
  String(member.membershipId || '').trim().toLowerCase() === String(body.membershipId || '').trim().toLowerCase() &&
  String(member.email || '').trim().toLowerCase() === String(body.email || '').trim().toLowerCase() &&
  String(member.dateOfBirth || '').slice(0, 10) === String(body.dateOfBirth || '').slice(0, 10);
const identityVerifyLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many sign-in attempts. Please try again later.' },
});
const loginOtpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many verification attempts. Please try again later.' },
});
const passwordResetRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many password reset requests. Please try again later.' },
});
const openElection = electionId => state.elections.find(election => {
  if (electionId !== undefined && election.id !== Number(electionId)) return false;
  if (election.published || election.certified || !['Open', 'Upcoming', 'Scheduled'].includes(election.status)) return false;
  const votingSchedule = scheduleForElection(election.id, 'voting');
  if (scheduleBounds(votingSchedule)) {
    const preparation = scheduleForElection(election.id, 'preparation');
    if (scheduleBounds(preparation) && scheduleStatus(preparation) !== 'Closed') return false;
    return scheduleIsOpen(votingSchedule);
  }
  const start = electionTimestamp(election.startDate);
  const end = electionTimestamp(election.endDate);
  return ['Open', 'Upcoming', 'Scheduled'].includes(election.status) &&
    start !== null &&
    end !== null &&
    Date.now() >= start &&
    Date.now() < end;
});
const demoPassword = bcrypt.hashSync('Admin@123', 10);
const testElectionFixtures = process.env.NODE_ENV === 'test';
const state = {
  users: [
    { id: 1, name: 'Election Administrator', email: 'admin@lofa.org', password: demoPassword, role: 'superadmin' },
  ],
  members: testElectionFixtures ? [
    { id: 1, name: 'Mary G. Kollie', membershipId: 'LSA-2026-001', electionIds: [1], gender: 'Female', dateOfBirth: '1998-02-14', phone: '+231 770 111 222', email: 'mary@example.com', county: 'Lofa', district: 'Zorzor', institution: 'University of Liberia', course: 'Political Science', year: '4th', status: 'Approved', registrationDate: '2026-11-10' },
    { id: 2, name: 'Joseph K. Mulbah', membershipId: 'LSA-2026-002', electionIds: [1], gender: 'Male', dateOfBirth: '1997-11-03', phone: '+231 775 333 444', email: 'joseph@example.com', county: 'Lofa', district: 'Voinjama', institution: 'Cuttington University', course: 'Public Administration', year: '3rd', status: 'Approved', registrationDate: '2026-11-12' },
  ] : [],
  positions: [
    { id: 1, name: 'President', order: 1, selection: 'One candidate', status: 'Active' },
    { id: 2, name: 'Vice President', order: 2, selection: 'One candidate', status: 'Active' },
    { id: 3, name: 'Secretary General', order: 3, selection: 'One candidate', status: 'Active' },
  ],
  candidates: testElectionFixtures ? [
    { id: 1, name: 'Candidate A', membershipId: 'LSA-2026-001', electionId: 1, positionId: 1, position: 'President', phone: '+231 770 000 001', email: 'candidatea@example.com', biography: 'Committed student leader.', manifesto: 'Transparent leadership and stronger member services.', status: 'Approved' },
    { id: 2, name: 'Candidate B', membershipId: 'LSA-2026-002', electionId: 1, positionId: 1, position: 'President', phone: '+231 770 000 002', email: 'candidateb@example.com', biography: 'Community advocate.', manifesto: 'Unity, accountability and opportunity.', status: 'Approved' },
  ] : [],
  elections: testElectionFixtures
    ? [{ id: 1, name: '2026 Lofa Students Association Election', startDate: '2026-12-20T08:00', endDate: '2026-12-30T18:00', status: 'Open', positions: [1, 2, 3], liveVisible: true, certified: false, published: false }]
    : [],
  electionSequence: testElectionFixtures ? 1 : 0,
  ballots: [],
  authorizations: [],
  audit: [{ id: 1, time: now(), action: 'System initialized', actor: 'System', type: 'success' }],
  contactMessages: [],
  contactMessageSequence: 1,
  settings: { developmentMode: false, loginOtpEnabled: false },
  notifications: [
    { id: 1, role: 'admin', title: 'Candidate application review', message: 'Review pending candidate nominations.', read: false, time: now() },
  ],
  schedules: testElectionFixtures ? {
    '1': {
      ...createElectionSchedules(1),
      voting: { ...createElectionSchedules(1).voting, openDate: '2026-12-20', openTime: '08:00', closeDate: '2026-12-30', closeTime: '18:00' },
    },
  } : {},
  workflowDataVersion: 0,
};

const nextMemberId = () => state.members.reduce((maxId, member) => Math.max(maxId, Number(member.id) || 0), 0) + 1;
const nextCandidateId = () => state.candidates.reduce((maxId, candidate) => Math.max(maxId, Number(candidate.id) || 0), 0) + 1;
const nextElectionId = () => {
  const nextId = Math.max(state.electionSequence || 0, ...state.elections.map(election => Number(election.id) || 0)) + 1;
  state.electionSequence = nextId;
  return nextId;
};
const nextContactMessageId = () => {
  const nextId = Math.max(
    Number(state.contactMessageSequence) || 1,
    state.contactMessages.reduce((maxId, message) => Math.max(maxId, Number(message.id) || 0), 0) + 1
  );
  state.contactMessageSequence = nextId + 1;
  return nextId;
};
const candidateUploadFields = candidateUpload.fields([
  { name: 'documents', maxCount: 5 },
  { name: 'partyLogo', maxCount: 1 },
  { name: 'candidatePhoto', maxCount: 1 },
]);
const candidateFileRecord = (file, candidateId) => {
  const id = crypto.randomUUID();
  return {
    id,
    name: file.originalname,
    type: file.mimetype,
    data: file.buffer.toString('base64'),
    url: `/api/candidates/${candidateId}/documents/${id}`,
  };
};
const candidateWithoutDocumentData = candidate => ({
  ...candidate,
  partyLogo: candidate.partyLogo ? (({ data, ...file }) => file)(candidate.partyLogo) : null,
  candidatePhoto: candidate.candidatePhoto ? (({ data, ...file }) => file)(candidate.candidatePhoto) : null,
  documents: (candidate.documents || []).map(({ data, ...document }) => document),
});

async function initPostgres() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS members (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, membership_id TEXT UNIQUE,
      gender TEXT, phone TEXT, email TEXT, county TEXT, district TEXT, institution TEXT,
      course TEXT, year TEXT, status TEXT DEFAULT 'Pending', registration_date DATE DEFAULT CURRENT_DATE,
      reference TEXT UNIQUE, date_of_birth TEXT, passport_photo TEXT, details JSONB DEFAULT '{}'::jsonb
    );
    CREATE TABLE IF NOT EXISTS positions (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, display_order INTEGER NOT NULL DEFAULT 0,
      selection_type TEXT NOT NULL DEFAULT 'One candidate', status TEXT DEFAULT 'Active'
    );
    CREATE TABLE IF NOT EXISTS candidates (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, membership_id TEXT NOT NULL,
      position_id INTEGER REFERENCES positions(id), biography TEXT, manifesto TEXT,
      phone TEXT, email TEXT, status TEXT DEFAULT 'Pending',
      documents JSONB DEFAULT '[]'::jsonb, declaration BOOLEAN DEFAULT false
    );
    CREATE TABLE IF NOT EXISTS elections (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, start_at TIMESTAMPTZ, end_at TIMESTAMPTZ,
      status TEXT DEFAULT 'Draft', live_visible BOOLEAN DEFAULT false,
      certified_at TIMESTAMPTZ, published_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS voting_authorizations (
      id SERIAL PRIMARY KEY, election_id INTEGER REFERENCES elections(id),
      member_id INTEGER REFERENCES members(id), token_hash TEXT UNIQUE NOT NULL,
      consumed_at TIMESTAMPTZ, UNIQUE(election_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS anonymous_ballots (
      id SERIAL PRIMARY KEY, election_id INTEGER NOT NULL, authorization_id INTEGER UNIQUE NOT NULL,
      selections JSONB NOT NULL, submitted_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS audit_logs (
      id SERIAL PRIMARY KEY, actor TEXT, action TEXT NOT NULL, details JSONB,
      previous_hash TEXT, hash TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS election_schedules (
      id SERIAL PRIMARY KEY, stage TEXT UNIQUE NOT NULL,
      open_date DATE, open_time TIME, close_date DATE, close_time TIME,
      timezone TEXT DEFAULT 'Africa/Kigali', status TEXT DEFAULT 'Draft',
      details JSONB DEFAULT '{}'::jsonb
    );
    CREATE TABLE IF NOT EXISTS member_applications (
      id SERIAL PRIMARY KEY, reference TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL, status TEXT DEFAULT 'Pending',
      membership_id TEXT UNIQUE, details JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY, recipient_id INTEGER, role TEXT,
      title TEXT NOT NULL, message TEXT NOT NULL, read BOOLEAN DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  const saved = await pool.query("SELECT value FROM app_state WHERE key = 'runtime-state'");
  let scheduleTimezoneUpdated = false;
  let electionIdNormalized = false;
  let legacyMailSettingsRemoved = false;
  if (saved.rows.length) {
    const snapshot = saved.rows[0].value;
    if (snapshot.users) state.users = snapshot.users;
    if (snapshot.members) state.members = snapshot.members;
    if (snapshot.positions) state.positions = snapshot.positions;
    if (snapshot.candidates) state.candidates = snapshot.candidates;
    if (snapshot.elections) state.elections = snapshot.elections;
    if (Number.isSafeInteger(snapshot.electionSequence) && snapshot.electionSequence >= 0) state.electionSequence = snapshot.electionSequence;
    if (snapshot.ballots) state.ballots = snapshot.ballots;
    if (snapshot.authorizations) state.authorizations = snapshot.authorizations;
    if (snapshot.audit) state.audit = snapshot.audit;
    if (snapshot.contactMessages) state.contactMessages = snapshot.contactMessages;
    if (snapshot.contactMessageSequence) state.contactMessageSequence = snapshot.contactMessageSequence;
    if (snapshot.settings) state.settings = { ...state.settings, ...snapshot.settings };
    if (
      'smtpEmail' in state.settings ||
      'smtpAppPasswordEncrypted' in state.settings ||
      'gmailEmail' in state.settings ||
      'gmailRefreshTokenEncrypted' in state.settings
    ) {
      delete state.settings.smtpEmail;
      delete state.settings.smtpAppPasswordEncrypted;
      delete state.settings.gmailEmail;
      delete state.settings.gmailRefreshTokenEncrypted;
      legacyMailSettingsRemoved = true;
    }
    if (snapshot.passwordResetTokens) {
      for (const [tokenHash, record] of Object.entries(snapshot.passwordResetTokens)) {
        if (record?.expiresAt > Date.now() && Number.isSafeInteger(record.userId)) resetTokens.set(tokenHash, record);
      }
    }
    if (snapshot.loginOtpChallenges) {
      for (const [challengeId, record] of Object.entries(snapshot.loginOtpChallenges)) {
        if (
          /^[a-f0-9]{64}$/.test(challengeId) &&
          record?.expiresAt > Date.now() &&
          Number.isSafeInteger(record.userId) &&
          /^[a-f0-9]{64}$/.test(record.codeHash) &&
          Number.isSafeInteger(record.attempts) &&
          record.attempts >= 0 &&
          record.attempts < loginOtpMaxAttempts
        ) loginOtpChallenges.set(challengeId, record);
      }
    }
    if (snapshot.notifications) state.notifications = snapshot.notifications;
    if (snapshot.schedules) {
      const oldScheduleShape = snapshot.schedules.registration || snapshot.schedules.candidate || snapshot.schedules.election;
      state.schedules = oldScheduleShape
        ? Object.fromEntries((snapshot.elections || state.elections).map(election => {
          const legacy = snapshot.schedules;
          const voting = legacy.election || {};
          return [String(election.id), {
            ...createElectionSchedules(election.id),
            registration: { ...createElectionSchedules(election.id).registration, ...(legacy.registration || {}), electionId: election.id },
            candidate: { ...createElectionSchedules(election.id).candidate, ...(legacy.candidate || {}), electionId: election.id },
            voting: { ...createElectionSchedules(election.id).voting, ...voting, electionId: election.id },
          }];
        }))
        : snapshot.schedules;
      for (const schedules of Object.values(state.schedules)) {
        for (const schedule of Object.values(schedules)) {
          if (!schedule.timezone || schedule.timezone === 'Africa/Monrovia') {
            schedule.timezone = DEFAULT_SCHEDULE_TIMEZONE;
            scheduleTimezoneUpdated = true;
          }
        }
      }
    }
    state.schedules = Object.fromEntries(state.elections.map(election => [
      String(election.id),
      { ...createElectionSchedules(election.id), ...(state.schedules[String(election.id)] || {}) },
    ]));
    if (Number.isSafeInteger(snapshot.workflowDataVersion)) state.workflowDataVersion = snapshot.workflowDataVersion;
    const applicationDataResetCompleted = state.audit.some(entry => entry.action === APPLICATION_DATA_RESET_ACTION);
    if ((snapshot.workflowDataVersion || 0) < 1 && !applicationDataResetCompleted) {
      state.members = [];
      state.candidates = [];
      state.elections = [];
      state.electionSequence = 0;
      state.ballots = [];
      state.authorizations = [];
      state.contactMessages = [];
      state.contactMessageSequence = 1;
      state.notifications = [];
      state.schedules = {};
      state.audit = [{ id: 1, time: now(), action: APPLICATION_DATA_RESET_ACTION, actor: 'System', type: 'security' }];
      state.workflowDataVersion = 1;
      scheduleTimezoneUpdated = true;
    } else if (applicationDataResetCompleted) state.workflowDataVersion = 1;

    const previousElectionId = normalizeUnusedElectionId(state, SCHEDULE_STAGES, scheduleBounds);
    if (previousElectionId !== null) {
      electionIdNormalized = true;
      audit('Unused election ID corrected after application data reset', 'System', 'security', {
        previousElectionId,
        electionId: 1,
      });
    }
  } else state.workflowDataVersion = 1;
  const userCount = state.users.length;
  state.users = state.users.filter(user => ['admin', 'superadmin'].includes(user.role));
  state.members.forEach(member => {
    if (member.dateOfBirth) member.dateOfBirth = String(member.dateOfBirth).slice(0, 10);
  });
  if (state.users.length !== userCount || scheduleTimezoneUpdated || electionIdNormalized || legacyMailSettingsRemoved) await persistState();
}

async function persistState({ throwOnError = false } = {}) {
  if (!pool) return;
  const snapshot = {
    users: state.users,
    members: state.members,
    positions: state.positions,
    candidates: state.candidates,
    elections: state.elections,
    electionSequence: state.electionSequence,
    ballots: state.ballots,
    authorizations: state.authorizations,
    audit: state.audit,
    contactMessages: state.contactMessages,
    contactMessageSequence: state.contactMessageSequence,
    settings: state.settings,
    passwordResetTokens: Object.fromEntries(resetTokens),
    loginOtpChallenges: Object.fromEntries(loginOtpChallenges),
    notifications: state.notifications,
    schedules: state.schedules,
    workflowDataVersion: state.workflowDataVersion,
  };
  try {
    await pool.query(
      `INSERT INTO app_state (key, value, updated_at)
       VALUES ('runtime-state', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify(snapshot)]
    );
  } catch (error) {
    console.error('Could not persist application state:', error.message);
    if (throwOnError) throw error;
  }
}

function auth(requiredRole) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Authentication required' });
    try {
      req.user = jwt.verify(token, JWT_SECRET);
      if (!['admin', 'superadmin'].includes(req.user.role)) {
        return res.status(403).json({ error: 'Member accounts are not supported. Verify your membership on the public page.' });
      }
      const roles = Array.isArray(requiredRole) ? requiredRole : (requiredRole ? [requiredRole] : null);
      if (roles) {
        const allowed = roles.includes(req.user.role) ||
          ((roles.includes('admin') || roles.includes('superadmin')) && req.user.role === 'admin');
        if (!allowed) return res.status(403).json({ error: 'Insufficient permission' });
      }
      next();
    } catch { res.status(401).json({ error: 'Invalid or expired session' }); }
  };
}

function publicToken(purpose) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    try {
      req.publicClaims = jwt.verify(token, JWT_SECRET);
    } catch {
      return res.status(401).json({ error: 'Identity verification has expired. Verify your membership again.' });
    }
    if (req.publicClaims.purpose !== purpose) return res.status(403).json({ error: 'Complete the required identity verification first.' });
    next();
  };
}

function audit(action, actor = 'Administrator', type = 'success', details = {}) {
  const previousHash = state.audit[0]?.hash || null;
  const payload = JSON.stringify({ time: now(), action, actor, type, details, previousHash });
  const hash = crypto.createHash('sha256').update(payload).digest('hex');
  const entry = { id: state.audit.length + 1, time: JSON.parse(payload).time, action, actor, type, details, previousHash, hash };
  state.audit.unshift(entry);
  io.emit('audit', entry);
  persistState();
  return entry;
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', database: pool ? 'postgresql' : 'development-memory', time: now() }));

app.get('/api/public/candidates', (req, res) => {
  const electionId = Number(req.query.electionId || singleElectionId());
  const approved = state.candidates.filter(candidate => candidate.status === 'Approved' && candidate.electionId === electionId);
  res.json(state.positions.map(position => ({
    ...position,
    candidates: approved.filter(candidate => candidate.positionId === position.id).map(candidate => ({
      id: candidate.id,
      name: candidate.name,
      biography: candidate.biography || '',
      manifesto: candidate.manifesto || '',
      partyName: candidate.partyName || '',
      partyLogoUrl: candidate.partyLogo?.data ? `/api/public/candidates/${candidate.id}/media/partyLogo` : '',
      candidatePhotoUrl: candidate.candidatePhoto?.data ? `/api/public/candidates/${candidate.id}/media/candidatePhoto` : '',
    })),
  })).filter(position => position.candidates.length));
});
app.get('/api/public/candidates/:id/media/:field', (req, res) => {
  if (!['partyLogo', 'candidatePhoto'].includes(req.params.field)) {
    return res.status(404).json({ error: 'Candidate image not found.' });
  }
  const candidate = state.candidates.find(item => item.id === Number(req.params.id) && item.status === 'Approved');
  const image = candidate?.[req.params.field];
  if (!image?.data || !['image/jpeg', 'image/png'].includes(image.type)) {
    return res.status(404).json({ error: 'Candidate image not found.' });
  }
  const contents = Buffer.from(image.data, 'base64');
  res.set({
    'Content-Type': image.type,
    'Content-Length': contents.length,
    'Content-Disposition': 'inline',
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(contents);
});

app.get('/api/public/elections', (_req, res) => {
  res.json(state.elections.map(election => ({
    id: election.id,
    name: election.name,
    status: electionStatusForDisplay(election),
    startDate: election.startDate,
    endDate: election.endDate,
    published: Boolean(election.published),
  })));
});

app.get('/api/public/timetable', (_req, res) => {
  const elections = state.elections.map(e => ({
    id: e.id,
    name: e.name,
    status: electionStatusForDisplay(e),
    startDate: e.startDate,
    endDate: e.endDate,
    certified: e.certified,
    published: e.published,
    schedules: schedulesWithCurrentStatus(e.id),
  }));
  const openForStage = stage => activeSchedulesForStage(stage);
  const registrationOpen = openForStage('registration');
  const candidateOpen = openForStage('candidate');
  res.json({
    elections,
    ...(elections.length === 1 ? { schedules: elections[0].schedules } : {}),
    registrationOpen: registrationOpen.length === 1,
    candidateRegistrationOpen: candidateOpen.length === 1,
    registrationElectionId: registrationOpen.length === 1 ? registrationOpen[0].electionId : null,
    candidateElectionId: candidateOpen.length === 1 ? candidateOpen[0].electionId : null,
  });
});

app.get('/api/public/final-results/:electionId', (req, res) => {
  const election = state.elections.find(e => e.id === Number(req.params.electionId));
  if (!election || !election.published) return res.status(404).json({ error: 'Final results are not published.' });
  res.json(resultData(election));
});

app.post('/api/public/contact-messages', (req, res) => {
  const body = req.body || {};
  const message = {
    name: String(body.name || '').trim(),
    email: String(body.email || '').trim(),
    subject: String(body.subject || '').trim(),
    message: String(body.message || '').trim(),
  };
  if (!message.name || !message.email || !message.subject || !message.message) {
    return res.status(400).json({ error: 'Please complete all required fields.' });
  }
  if (message.name.length > 120 || message.email.length > 254 || message.subject.length > 160 || message.message.length > 5000) {
    return res.status(400).json({ error: 'One or more fields exceed the allowed length.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(message.email)) {
    return res.status(400).json({ error: 'Please provide a valid email address.' });
  }

  const id = nextContactMessageId();
  const contactMessage = { id, ...message, createdAt: now(), readAt: null, archivedAt: null };
  state.contactMessages.unshift(contactMessage);
  const notification = {
    id: state.notifications.length + 1,
    role: 'admin',
    type: 'contact',
    contactMessageId: id,
    title: 'New contact message',
    message: `${contactMessage.name} sent a message: ${contactMessage.subject}`,
    read: false,
    time: now(),
  };
  state.notifications.unshift(notification);
  persistState();
  io.emit('notification', notification);
  res.status(201).json({ message: 'Your message has been sent to the election committee.' });
});

app.post('/api/public/member-applications', (req, res, next) => {
  const activeSchedule = findOpenSchedule('registration', req.query.electionId);
  if (!activeSchedule) {
    return res.status(409).json({ error: 'Member registration is not currently scheduled. Please check the election timetable.' });
  }
  req.electionId = activeSchedule.electionId;
  passportUpload.single('passport')(req, res, next);
}, (req, res) => {
  const body = req.body || {};
  if (!body.name || !body.phone || !body.email || !body.gender || !body.dateOfBirth || !body.county || !body.institution) {
    return res.status(400).json({ error: 'Please complete all required fields.' });
  }
  if (!validDateOfBirth(body.dateOfBirth)) return res.status(400).json({ error: 'Please provide a valid date of birth in the past.' });
  const existingMember = state.members.find(member => String(member.email || '').toLowerCase() === String(body.email).toLowerCase());
  if (existingMember) {
    if (existingMember.status !== 'Approved' || (existingMember.electionIds || []).includes(req.electionId)) {
      return res.status(409).json({ error: 'An application or membership already exists for this email in this election.' });
    }
    existingMember.electionIds = [...new Set([...(existingMember.electionIds || []), req.electionId])];
    audit(`Existing member linked to election ${req.electionId}: ${existingMember.membershipId}`, 'Public Visitor');
    persistState();
    return res.status(200).json({ reference: existingMember.reference || existingMember.membershipId, status: 'Approved', membershipId: existingMember.membershipId, message: 'Your approved membership is now linked to this election.' });
  }
  const sequence = nextMemberId();
  const reference = `LSA-M-${new Date().getFullYear()}-${String(sequence).padStart(5, '0')}`;
  const member = {
    id: sequence,
    name: body.name,
    membershipId: '',
    electionIds: [req.electionId],
    reference,
    gender: body.gender,
    dateOfBirth: body.dateOfBirth || '',
    phone: body.phone,
    email: body.email,
    county: body.county,
    district: body.district || '',
    institution: body.institution,
    course: body.course || '',
    year: body.year || '',
    passportPhoto: req.file ? `/api/uploads/${req.file.filename}` : '',
    status: 'Pending',
    registrationDate: now().slice(0, 10),
  };
  state.members.push(member);
  audit(`Public member application submitted for election ${req.electionId}: ${member.name}`, 'Public Visitor');
  const notification = {
    id: state.notifications.length + 1,
    role: 'admin',
    type: 'member-application',
    title: 'New member application',
    message: `${member.name} submitted a membership application.`,
    read: false,
    time: now(),
  };
  state.notifications.unshift(notification);
  io.emit('notification', notification);
  persistState();
  res.status(201).json({ reference, status: 'Pending', message: 'Application submitted successfully.' });
});

app.get('/api/public/member-status/:reference', (req, res) => {
  const member = state.members.find(m => m.reference === req.params.reference);
  if (!member) return res.status(404).json({ error: 'Application reference not found.' });
  res.json({
    reference: member.reference,
    name: member.name,
    status: member.status,
    membershipId: member.membershipId || null,
    correction: member.correction || null,
  });
});

app.post('/api/public/candidate-applications/verify', identityVerifyLimiter, (req, res) => {
  const activeSchedule = findOpenSchedule('candidate', req.body?.electionId);
  if (!activeSchedule) {
    return res.status(409).json({ error: 'Candidate registration is not yet open. Visit the Election Timetable.' });
  }
  const member = state.members.find(item =>
    String(item.membershipId || '').trim().toLowerCase() === String(req.body?.membershipId || '').trim().toLowerCase()
  );
  if (!validDateOfBirth(req.body?.dateOfBirth) || !identityMatchesMember(req.body, member) || !(member.electionIds || []).includes(activeSchedule.electionId)) {
    return res.status(403).json({ error: 'The membership details could not be verified. Check your email, Membership ID, and date of birth.' });
  }
  const token = jwt.sign({ purpose: 'candidate-application', memberId: member.id, electionId: activeSchedule.electionId }, JWT_SECRET, { expiresIn: '15m' });
  res.json({
    token,
    member: { name: member.name, membershipId: member.membershipId, email: member.email, phone: member.phone || '' },
    positions: state.positions.filter(position => position.status === 'Active').map(({ id, name }) => ({ id, name })),
  });
});

app.post('/api/public/candidate-applications', publicToken('candidate-application'), (req, res, next) => {
  if (!findOpenSchedule('candidate', req.publicClaims.electionId)) return res.status(409).json({ error: 'Candidate registration is not yet open. Visit the Election Timetable.' });
  candidateUploadFields(req, res, next);
}, (req, res) => {
  const member = state.members.find(item => item.id === req.publicClaims.memberId && item.status === 'Approved');
  if (!member) return res.status(403).json({ error: 'Only approved registered members may apply as candidates.' });
  const position = state.positions.find(item => item.id === Number(req.body.positionId) && item.status === 'Active');
  if (!position) return res.status(400).json({ error: 'Please select an active position.' });
  if (req.body.declaration !== 'true') return res.status(400).json({ error: 'Candidate declaration is required.' });
  if (state.candidates.some(candidate =>
    candidate.electionId === req.publicClaims.electionId &&
    String(candidate.membershipId || '').toLowerCase() === String(member.membershipId || '').toLowerCase() &&
    candidate.positionId === position.id
  )) return res.status(409).json({ error: 'You have already applied for this position.' });

  const candidateId = nextCandidateId();
  const uploads = req.files || {};
  const documents = (uploads.documents || []).map(file => candidateFileRecord(file, candidateId));
  const candidate = {
    id: candidateId,
    applicationId: `LSA-C-${new Date().getFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    electionId: req.publicClaims.electionId,
    name: member.name,
    membershipId: member.membershipId,
    email: member.email,
    phone: member.phone || '',
    positionId: position.id,
    position: position.name,
    partyName: String(req.body.partyName || '').trim(),
    partyLogo: uploads.partyLogo?.[0] ? candidateFileRecord(uploads.partyLogo[0], candidateId) : null,
    candidatePhoto: uploads.candidatePhoto?.[0] ? candidateFileRecord(uploads.candidatePhoto[0], candidateId) : null,
    biography: String(req.body.biography || '').trim(),
    manifesto: String(req.body.manifesto || '').trim(),
    status: 'Pending',
    source: 'member',
    declaration: true,
    documents,
    submittedAt: now(),
  };
  state.candidates.push(candidate);
  audit(`Candidate application submitted: ${candidate.name} (${candidate.applicationId})`, 'Public Member');
  const notification = {
    id: state.notifications.length + 1,
    role: 'admin',
    type: 'candidate-application',
    title: 'New candidate application',
    message: `${candidate.name} applied for ${position.name}. Application ID: ${candidate.applicationId}`,
    read: false,
    time: now(),
  };
  state.notifications.unshift(notification);
  persistState();
  io.emit('notification', notification);
  res.status(201).json({ applicationId: candidate.applicationId, status: candidate.status });
});

app.get('/api/public/candidate-application-status/:applicationId', (req, res) => {
  const candidate = state.candidates.find(item => String(item.applicationId || '').toUpperCase() === String(req.params.applicationId || '').toUpperCase());
  if (!candidate) return res.status(404).json({ error: 'Candidate application ID not found.' });
  res.json({
    applicationId: candidate.applicationId,
    name: candidate.name,
    position: candidate.position,
    status: candidate.status,
    correction: candidate.correction || null,
  });
});

app.post('/api/public/voting/verify', identityVerifyLimiter, (req, res) => {
  const electionId = req.body?.electionId;
  const election = openElection(electionId);
  if (!election) return res.status(409).json({ error: 'Voting is not currently open.' });
  if (!findOpenSchedule('voting', election.id)) return res.status(409).json({ error: 'Voting is not currently open for this election.' });
  const member = state.members.find(item =>
    String(item.membershipId || '').trim().toLowerCase() === String(req.body?.membershipId || '').trim().toLowerCase()
  );
  if (!validDateOfBirth(req.body?.dateOfBirth) || !identityMatchesMember(req.body, member) || !(member.electionIds || []).includes(election.id)) {
    return res.status(403).json({ error: 'The membership details could not be verified. Check your email, Membership ID, and date of birth.' });
  }
  if (state.authorizations.some(item => item.electionId === election.id && item.memberId === member.id && item.consumed)) {
    return res.status(409).json({ error: 'A ballot has already been submitted for this member.' });
  }
  const positions = election.positions.map(id => state.positions.find(position => position.id === id)).filter(Boolean)
    .sort((a, b) => a.order - b.order)
    .map(position => ({
      id: position.id,
      name: position.name,
      selection: position.selection,
      candidates: state.candidates.filter(candidate => candidate.electionId === election.id && candidate.positionId === position.id && candidate.status === 'Approved')
        .map(({ id, name, biography, manifesto }) => ({ id, name, biography, manifesto })),
    }));
  if (positions.some(position => !position.candidates.length)) {
    return res.status(409).json({ error: 'The ballot is not ready because one or more positions have no approved candidates.' });
  }
  const token = jwt.sign({ purpose: 'public-vote', memberId: member.id, electionId: election.id }, JWT_SECRET, { expiresIn: '15m' });
  res.json({ token, election: { id: election.id, name: election.name }, positions });
});

app.post('/api/public/voting/submit', publicToken('public-vote'), (req, res) => {
  const election = openElection(req.publicClaims.electionId);
  if (!election || !findOpenSchedule('voting', election.id)) return res.status(409).json({ error: 'Voting is no longer open for this election.' });
  const member = state.members.find(item => item.id === req.publicClaims.memberId && item.status === 'Approved');
  if (!member) return res.status(403).json({ error: 'This member is not eligible to vote.' });
  if (state.authorizations.some(item => item.electionId === election.id && item.memberId === member.id && item.consumed)) {
    return res.status(409).json({ error: 'A ballot has already been submitted for this member.' });
  }
  const selections = req.body?.selections || {};
  for (const positionId of election.positions) {
    const position = state.positions.find(item => item.id === positionId);
    if (!position) return res.status(400).json({ error: 'Election ballot contains an invalid position.' });
    const candidateId = Number(selections[String(positionId)]);
    const valid = state.candidates.some(candidate =>
      candidate.id === candidateId && candidate.electionId === election.id && candidate.positionId === positionId && candidate.status === 'Approved'
    );
    if (!valid) return res.status(400).json({ error: `Select an approved candidate for ${position.name}.` });
  }
  const receipt = `LSA-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
  const ballot = { id: state.ballots.length + 1, electionId: election.id, memberId: null, selections, receipt, submittedAt: now() };
  state.ballots.push(ballot);
  state.authorizations.push({ electionId: election.id, memberId: member.id, consumed: true, ballotId: ballot.id });
  audit(`Anonymous ballot submitted for ${election.name}`, 'Verified Member', 'security');
  persistState();
  io.emit('results-update', { electionId: election.id });
  res.status(201).json({ receipt, message: 'Your ballot was submitted successfully.' });
});

function issueAdminSession(user, res) {
  const token = jwt.sign({ id: user.id, name: user.name, email: user.email, role: user.role, memberId: user.memberId || null, membershipId: user.membershipId || null }, JWT_SECRET, { expiresIn: '8h' });
  res.cookie('lofa_session', token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8 * 60 * 60 * 1000 });
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
}

app.post('/api/auth/login', adminLoginLimiter, async (req, res) => {
  const { email, password } = req.body;
  const login = String(email || '').trim().toLowerCase();
  const user = state.users.find(u => String(u.email || '').toLowerCase() === login);
  if (!user || !['admin', 'superadmin'].includes(user.role) || !await bcrypt.compare(password || '', user.password)) return res.status(401).json({ error: 'Invalid administrator email or password' });
  if (!state.settings.loginOtpEnabled) return issueAdminSession(user, res);
  if (!state.settings.gmailRelayEmail || !state.settings.gmailRelaySecretEncrypted || !state.settings.gmailRelayUrl) {
    return res.status(503).json({ error: 'Email verification is enabled, but the Gmail relay is not connected.' });
  }

  const previousChallenges = new Map(loginOtpChallenges);
  const challengeId = crypto.randomBytes(32).toString('hex');
  const code = generateLoginOtp();
  for (const [storedId, challenge] of loginOtpChallenges) {
    if (challenge.expiresAt <= Date.now() || challenge.userId === user.id) loginOtpChallenges.delete(storedId);
  }
  loginOtpChallenges.set(challengeId, {
    userId: user.id,
    codeHash: hashLoginOtp(challengeId, code, JWT_SECRET),
    expiresAt: Date.now() + loginOtpLifetimeMs,
    attempts: 0,
  });
  try {
    await persistState({ throwOnError: true });
  } catch {
    loginOtpChallenges.clear();
    for (const [storedId, challenge] of previousChallenges) loginOtpChallenges.set(storedId, challenge);
    return res.status(500).json({ error: 'Could not prepare the sign-in verification code. Please try again.' });
  }
  try {
    await sendLoginOtpEmail(user.email, code);
  } catch (error) {
    loginOtpChallenges.clear();
    for (const [storedId, challenge] of previousChallenges) loginOtpChallenges.set(storedId, challenge);
    try {
      await persistState({ throwOnError: true });
    } catch (persistError) {
      console.error('Could not remove an unsent login verification code:', persistError.message);
    }
    console.error('Could not deliver a login verification code:', error.code || error.name);
    return res.status(503).json({ error: 'Could not send the sign-in verification code. Please try again later.' });
  }
  res.json({
    requiresOtp: true,
    challengeId,
    message: 'An 8-digit verification code was sent to your administrator email address.',
  });
});

app.post('/api/auth/login/verify-otp', loginOtpVerifyLimiter, async (req, res) => {
  const challengeId = String(req.body.challengeId || '');
  const code = String(req.body.code || '');
  if (!/^[a-f0-9]{64}$/.test(challengeId) || !/^\d{8}$/.test(code)) {
    return res.status(400).json({ error: 'Enter the 8-digit verification code from your email.' });
  }
  const challenge = loginOtpChallenges.get(challengeId);
  if (!challenge || challenge.expiresAt <= Date.now() || challenge.attempts >= loginOtpMaxAttempts) {
    if (challenge) {
      loginOtpChallenges.delete(challengeId);
      await persistState();
    }
    return res.status(401).json({ error: 'The verification code is invalid or expired. Sign in again to request a new code.' });
  }
  const validCode = verifyLoginOtp(challengeId, code, challenge.codeHash, JWT_SECRET);
  if (!validCode) {
    challenge.attempts += 1;
    if (challenge.attempts >= loginOtpMaxAttempts) loginOtpChallenges.delete(challengeId);
    try {
      await persistState({ throwOnError: true });
    } catch {
      return res.status(500).json({ error: 'Could not record the verification attempt. Please try again.' });
    }
    return res.status(401).json({ error: 'The verification code is invalid or expired. Sign in again to request a new code.' });
  }

  const user = state.users.find(candidate => candidate.id === challenge.userId && ['admin', 'superadmin'].includes(candidate.role));
  loginOtpChallenges.delete(challengeId);
  for (const [storedId, pendingChallenge] of loginOtpChallenges) {
    if (pendingChallenge.userId === challenge.userId) loginOtpChallenges.delete(storedId);
  }
  if (!user) {
    await persistState();
    return res.status(401).json({ error: 'Administrator account not found. Please sign in again.' });
  }
  try {
    await persistState({ throwOnError: true });
  } catch {
    return res.status(500).json({ error: 'Could not complete sign-in. Please try again.' });
  }
  issueAdminSession(user, res);
});
app.get('/api/auth/me', auth(), (req, res) => {
  res.json({ user: req.user });
});
app.post('/api/auth/logout', auth(), (req, res) => {
  res.clearCookie('lofa_session');
  res.json({ success: true });
});
app.post('/api/auth/activate', (_req, res) => res.status(410).json({ error: 'Member accounts are not supported. Use public identity verification to apply or vote.' }));

app.post('/api/auth/password-reset/request', passwordResetRequestLimiter, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'Enter a valid administrator email address.' });
  }
  if (!state.settings.gmailRelayEmail || !state.settings.gmailRelaySecretEncrypted || !state.settings.gmailRelayUrl) {
    return res.status(503).json({ error: 'Password recovery email is not connected. Contact the system administrator.' });
  }

  const user = state.users.find(u => ['admin', 'superadmin'].includes(u.role) && String(u.email || '').toLowerCase() === email);
  if (user) {
    const previousResetTokens = new Map(resetTokens);
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const expiresAt = Date.now() + passwordResetLifetimeMs;
    for (const [storedHash, record] of resetTokens) {
      if (record.expiresAt <= Date.now() || record.userId === user.id) resetTokens.delete(storedHash);
    }
    resetTokens.set(tokenHash, { userId: user.id, expiresAt });
    try {
      await persistState({ throwOnError: true });
    } catch {
      resetTokens.clear();
      for (const [storedHash, record] of previousResetTokens) resetTokens.set(storedHash, record);
      return res.status(500).json({ error: 'Could not prepare the password reset email. Please try again.' });
    }

    try {
      const baseUrl = process.env.PUBLIC_APP_URL || process.env.CLIENT_ORIGIN || 'https://lof-a-election.vercel.app';
      const resetUrl = new URL('/reset-password', baseUrl.split(',')[0].trim());
      resetUrl.searchParams.set('token', token);
      await sendPasswordResetEmail(user.email, resetUrl.href);
    } catch (error) {
      resetTokens.clear();
      for (const [storedHash, record] of previousResetTokens) resetTokens.set(storedHash, record);
      try {
        await persistState({ throwOnError: true });
      } catch (persistError) {
        console.error('Could not remove an unsent password reset token:', persistError.message);
      }
      console.error('Could not deliver a password reset email:', error.code || error.name);
      return res.status(503).json({ error: 'Could not deliver the reset email. Please try again later.' });
    }
  }
  res.json({ message: 'If an administrator account exists for this email, a password reset link has been sent.' });
});

app.post('/api/auth/password-reset', async (req, res) => {
  const submittedToken = String(req.body.token || '');
  const tokenHash = crypto.createHash('sha256').update(submittedToken).digest('hex');
  const record = resetTokens.get(tokenHash);
  if (!record || record.expiresAt < Date.now()) return res.status(400).json({ error: 'Reset token is invalid or expired.' });
  if (!req.body.password || String(req.body.password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  const user = state.users.find(u => u.id === record.userId);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  const previousPassword = user.password;
  const previousAuditLength = state.audit.length;
  const previousLoginOtpChallenges = new Map([...loginOtpChallenges].filter(([, challenge]) => challenge.userId === user.id));
  for (const [challengeId, challenge] of loginOtpChallenges) {
    if (challenge.userId === user.id) loginOtpChallenges.delete(challengeId);
  }
  user.password = await bcrypt.hash(String(req.body.password), 10);
  resetTokens.delete(tokenHash);
  audit('Password reset completed', user.name, 'security');
  try {
    await persistState({ throwOnError: true });
  } catch {
    user.password = previousPassword;
    resetTokens.set(tokenHash, record);
    for (const [challengeId, challenge] of previousLoginOtpChallenges) loginOtpChallenges.set(challengeId, challenge);
    state.audit.length = previousAuditLength;
    return res.status(500).json({ error: 'Could not save the new password. Please try again.' });
  }
  res.json({ message: 'Password updated successfully.' });
});

app.get('/api/dashboard', auth(['admin', 'superadmin', 'committee']), (_req, res) => {
  const eligible = state.members.filter(m => m.status === 'Approved').length;
  const turnout = eligible ? (state.ballots.filter(b => b.electionId === state.elections[0]?.id).length / eligible * 100).toFixed(1) : '0.0';
  res.json({
    totalMembers: state.members.length,
    approvedCandidates: state.candidates.filter(c => c.status === 'Approved').length,
    activeElections: state.elections.filter(e => e.status === 'Open').length,
    totalVotes: state.ballots.length,
    turnout: `${turnout}%`,
    pendingMembers: state.members.filter(m => m.status === 'Pending').length,
    pendingCandidates: state.candidates.filter(c => c.status === 'Pending').length,
  });
});

app.get('/api/notifications', auth(), (req, res) => {
  const role = req.user.role || 'member';
  const roles = role === 'superadmin' ? ['superadmin', 'admin', 'all'] : [role, 'all'];
  const items = state.notifications.filter(n => roles.includes(n.role))
    .concat(state.notifications.filter(n => n.recipientId === req.user.id));
  res.json(items.filter((item, index, all) => all.findIndex(x => x.id === item.id) === index));
});
app.put('/api/notifications/:id/read', auth(), (req, res) => {
  const notification = state.notifications.find(n => n.id === Number(req.params.id));
  if (!notification) return res.status(404).json({ error: 'Notification not found' });
  notification.read = true;
  res.json(notification);
});

app.get('/api/contact-messages', auth(['admin', 'superadmin']), (_req, res) => {
  res.json(state.contactMessages);
});
app.put('/api/contact-messages/:id/read', auth(['admin', 'superadmin']), (req, res) => {
  const contactMessage = state.contactMessages.find(item => item.id === Number(req.params.id));
  if (!contactMessage) return res.status(404).json({ error: 'Contact message not found' });
  contactMessage.readAt = contactMessage.readAt || now();
  const notification = state.notifications.find(item => item.type === 'contact' && item.contactMessageId === contactMessage.id);
  if (notification) notification.read = true;
  persistState();
  res.json(contactMessage);
});
app.put('/api/contact-messages/:id/unread', auth(['admin', 'superadmin']), (req, res) => {
  const contactMessage = state.contactMessages.find(item => item.id === Number(req.params.id));
  if (!contactMessage) return res.status(404).json({ error: 'Contact message not found' });
  contactMessage.readAt = null;
  const notification = state.notifications.find(item => item.type === 'contact' && item.contactMessageId === contactMessage.id);
  if (notification) notification.read = false;
  persistState();
  res.json(contactMessage);
});
app.put('/api/contact-messages/:id/archive', auth(['admin', 'superadmin']), (req, res) => {
  const contactMessage = state.contactMessages.find(item => item.id === Number(req.params.id));
  if (!contactMessage) return res.status(404).json({ error: 'Contact message not found' });
  if (typeof req.body.archived !== 'boolean') return res.status(400).json({ error: 'Provide archived as true or false.' });
  contactMessage.archivedAt = req.body.archived ? contactMessage.archivedAt || now() : null;
  persistState();
  res.json(contactMessage);
});
app.delete('/api/contact-messages/:id', auth(['admin', 'superadmin']), (req, res) => {
  const index = state.contactMessages.findIndex(item => item.id === Number(req.params.id));
  if (index < 0) return res.status(404).json({ error: 'Contact message not found' });
  const [contactMessage] = state.contactMessages.splice(index, 1);
  state.notifications = state.notifications.filter(item => !(item.type === 'contact' && item.contactMessageId === contactMessage.id));
  audit(`Contact message deleted: ${contactMessage.subject}`, req.user.name, 'security');
  persistState();
  res.status(204).end();
});

app.get('/api/members', auth(['admin', 'superadmin', 'committee']), (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  res.json(state.members.filter(m => !q || [m.name, m.membershipId, m.email, m.county].some(v => String(v || '').toLowerCase().includes(q))));
});
app.post('/api/members', auth(['admin', 'superadmin']), (req, res) => {
  const activeSchedule = findOpenSchedule('registration', req.body.electionId);
  if (!activeSchedule) return res.status(409).json({ error: 'Member registration is not currently scheduled for the selected election.' });
  const required = ['name', 'phone', 'email', 'gender', 'dateOfBirth', 'county', 'institution'];
  const missing = required.filter(field => !String(req.body[field] || '').trim());
  if (missing.length) return res.status(400).json({ error: `Missing required fields: ${missing.join(', ')}` });
  if (!validDateOfBirth(req.body.dateOfBirth)) return res.status(400).json({ error: 'Please provide a valid date of birth in the past.' });
  const seq = nextMemberId();
  const member = { id: seq, ...req.body, electionIds: [activeSchedule.electionId], dateOfBirth: String(req.body.dateOfBirth).slice(0, 10), membershipId: req.body.membershipId || `LSA-${new Date().getFullYear()}-${String(seq).padStart(3, '0')}`, status: req.body.status || 'Approved', registrationDate: req.body.registrationDate || now().slice(0, 10) };
  if (state.members.some(m => String(m.membershipId).toLowerCase() === String(member.membershipId).toLowerCase()) || state.members.some(m => String(m.email || '').toLowerCase() === String(member.email || '').toLowerCase())) return res.status(409).json({ error: 'Duplicate member ID or email' });
  state.members.push(member);
  audit(`Member registered: ${member.name}`, req.user.name, 'success', { electionId: activeSchedule.electionId, memberId: member.id, referenceType: 'member', referenceId: member.id });
  persistState();
  res.status(201).json(member);
});
app.put('/api/members/:id', auth(['admin', 'superadmin']), (req, res) => {
  const i = state.members.findIndex(m => m.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Member not found' });
  if (req.body.email && state.members.some((member, index) => index !== i && String(member.email || '').toLowerCase() === String(req.body.email).toLowerCase())) {
    return res.status(409).json({ error: 'Duplicate email address' });
  }
  if (req.body.membershipId && state.members.some((member, index) => index !== i && String(member.membershipId || '').toLowerCase() === String(req.body.membershipId).toLowerCase())) {
    return res.status(409).json({ error: 'Duplicate membership ID' });
  }
  const updatedMember = { ...state.members[i], ...req.body };
  if (updatedMember.dateOfBirth && !validDateOfBirth(updatedMember.dateOfBirth)) return res.status(400).json({ error: 'Please provide a valid date of birth in the past.' });
  if (updatedMember.dateOfBirth) updatedMember.dateOfBirth = String(updatedMember.dateOfBirth).slice(0, 10);
  state.members[i] = updatedMember;
  if (state.members[i].status === 'Approved' && !state.members[i].membershipId) {
    state.members[i].membershipId = `LSA-${new Date().getFullYear()}-${String(state.members[i].id).padStart(3, '0')}`;
  }
  audit(`Member updated: ${state.members[i].name}`, req.user.name, 'success', { electionIds: updatedMember.electionIds || [], memberId: updatedMember.id, status: updatedMember.status, referenceType: 'member', referenceId: updatedMember.id });
  persistState();
  res.json(state.members[i]);
});
app.delete('/api/members/:id', auth(['admin', 'superadmin']), (req, res) => {
  const index = state.members.findIndex(member => member.id === Number(req.params.id));
  if (index < 0) return res.status(404).json({ error: 'Member not found' });
  const member = state.members[index];
  if (member.status !== 'Deactivated') return res.status(409).json({ error: 'Only deactivated members can be deleted.' });
  state.members.splice(index, 1);
  audit(`Deactivated member deleted: ${member.name} (${member.membershipId || member.id})`, req.user.name, 'security', { memberId: member.id });
  persistState();
  res.status(204).end();
});

app.get('/api/candidates', auth(['admin', 'superadmin', 'committee']), (_req, res) => res.json(state.candidates.map(candidateWithoutDocumentData)));
app.post('/api/candidates', auth(['admin', 'superadmin']), candidateUploadFields, (req, res) => {
  const body = { ...req.body, electionId: Number(req.body.electionId || singleElectionId()), positionId: Number(req.body.positionId), declaration: req.body.declaration === 'true' || req.body.declaration === true };
  const candidateId = nextCandidateId();
  const uploads = req.files || {};
  const documents = (uploads.documents || []).map(file => candidateFileRecord(file, candidateId));
  const member = state.members.find(m => String(m.membershipId || '').toLowerCase() === String(body.membershipId || '').toLowerCase());
  if (!member || member.status !== 'Approved' || !(member.electionIds || []).includes(body.electionId)) return res.status(400).json({ error: 'Candidate must be an approved member registered for this election.' });
  if (!state.elections.some(election => election.id === body.electionId)) return res.status(400).json({ error: 'Select a valid election.' });
  const position = state.positions.find(p => p.id === body.positionId);
  if (!position) return res.status(400).json({ error: 'Invalid position' });
  if (!body.declaration) return res.status(400).json({ error: 'Candidate declaration is required' });
  if (state.candidates.some(c => c.electionId === body.electionId && String(c.membershipId || '').toLowerCase() === String(member.membershipId || '').toLowerCase() && c.positionId === position.id)) return res.status(409).json({ error: 'Member already nominated for this position' });
  const candidate = {
    id: candidateId,
    applicationId: `LSA-C-${new Date().getFullYear()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    ...body,
    name: body.name || member.name,
    position: position.name,
    positionId: position.id,
    status: 'Approved',
    source: 'administrator',
    partyName: String(body.partyName || '').trim(),
    partyLogo: uploads.partyLogo?.[0] ? candidateFileRecord(uploads.partyLogo[0], candidateId) : null,
    candidatePhoto: uploads.candidatePhoto?.[0] ? candidateFileRecord(uploads.candidatePhoto[0], candidateId) : null,
    documents,
  };
  state.candidates.push(candidate);
  audit(`Candidate nomination submitted: ${candidate.name}`, req.user.name, 'success', { electionId: candidate.electionId, candidateId: candidate.id, referenceType: 'candidate', referenceId: candidate.id });
  persistState();
  state.notifications.unshift({ id: state.notifications.length + 1, role: 'admin', title: 'Candidate added by administrator', message: `${candidate.name} was added for ${position.name}.`, read: false, time: now() });
  io.emit('notification', { role: 'admin', title: 'Candidate added by administrator', message: `${candidate.name} was added for ${position.name}.` });
  res.status(201).json(candidateWithoutDocumentData(candidate));
});
app.put('/api/candidates/:id', auth(['admin', 'superadmin']), (req, res) => {
  const i = state.candidates.findIndex(c => c.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Candidate not found' });
  const allowedStatuses = ['Pending', 'Approved', 'Rejected', 'Correction Required', 'Disqualified'];
  if (req.body.status && !allowedStatuses.includes(req.body.status)) {
    return res.status(400).json({ error: 'Invalid candidate status' });
  }
  state.candidates[i] = { ...state.candidates[i], ...req.body };
  audit(`Candidate updated: ${state.candidates[i].name}`, req.user.name, 'success', { electionId: state.candidates[i].electionId, candidateId: state.candidates[i].id, status: state.candidates[i].status, referenceType: 'candidate', referenceId: state.candidates[i].id });
  if (req.body.status) {
    const notification = {
      id: state.notifications.length + 1,
      role: 'admin',
      type: 'candidate-application-update',
      title: `Candidate application ${req.body.status.toLowerCase()}`,
      message: `${state.candidates[i].applicationId || state.candidates[i].name}: ${req.body.status.toLowerCase()}.`,
      read: false,
      time: now(),
    };
    state.notifications.unshift(notification);
    io.emit('notification', notification);
  }
  persistState();
  res.json(candidateWithoutDocumentData(state.candidates[i]));
});
app.delete('/api/candidates/:id', auth(['admin', 'superadmin']), (req, res) => {
  const index = state.candidates.findIndex(candidate => candidate.id === Number(req.params.id));
  if (index < 0) return res.status(404).json({ error: 'Candidate not found' });
  const candidate = state.candidates[index];
  if (state.elections.some(election => election.status === 'Open' && (election.positions || []).includes(candidate.positionId))) {
    return res.status(409).json({ error: 'Candidates for a position in an open election cannot be deleted.' });
  }
  if (state.ballots.some(ballot => Number(ballot.selections?.[String(candidate.positionId)]) === candidate.id)) {
    return res.status(409).json({ error: 'This candidate is referenced by a submitted ballot and cannot be deleted.' });
  }
  state.candidates.splice(index, 1);
  audit(`Candidate deleted: ${candidate.name} (${candidate.applicationId || candidate.id})`, req.user.name, 'security');
  persistState();
  res.status(204).end();
});

app.get('/api/positions', auth(), (_req, res) => res.json([...state.positions].sort((a, b) => a.order - b.order)));
app.post('/api/positions', auth(['admin', 'superadmin']), (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Position name is required.' });
  const position = { id: Math.max(0, ...state.positions.map(item => Number(item.id) || 0)) + 1, name, order: Number(req.body.order) || state.positions.length + 1, selection: req.body.selection || 'One candidate', status: req.body.status || 'Active' };
  state.positions.push(position);
  audit(`Position created: ${position.name}`, req.user.name);
  persistState();
  res.status(201).json(position);
});
app.put('/api/positions/:id', auth(['admin', 'superadmin']), (req, res) => {
  const i = state.positions.findIndex(p => p.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Position not found' });
  const updated = { ...state.positions[i], ...req.body };
  updated.name = String(updated.name || '').trim();
  updated.order = Number(updated.order);
  if (!updated.name || !Number.isInteger(updated.order) || updated.order < 1) return res.status(400).json({ error: 'Enter a position name and a valid display order.' });
  if (!['One candidate', 'Multiple candidates'].includes(updated.selection)) return res.status(400).json({ error: 'Select a valid candidate selection rule.' });
  if (!['Active', 'Inactive'].includes(updated.status)) return res.status(400).json({ error: 'Select a valid position status.' });
  state.positions[i] = updated;
  audit(`Position updated: ${state.positions[i].name}`, req.user.name);
  persistState();
  res.json(state.positions[i]);
});
app.delete('/api/positions/:id', auth(['admin', 'superadmin']), (req, res) => {
  const i = state.positions.findIndex(p => p.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Position not found' });
  if (state.elections.some(e => e.positions.includes(Number(req.params.id)))) return res.status(409).json({ error: 'This position is part of an election record and cannot be deleted.' });
  if (state.candidates.some(candidate => candidate.positionId === Number(req.params.id))) return res.status(409).json({ error: 'Candidates are assigned to this position. Reassign or remove them before deleting it.' });
  const [removed] = state.positions.splice(i, 1);
  audit(`Position deleted: ${removed.name}`, req.user.name);
  persistState();
  res.status(204).end();
});

app.get('/api/elections', auth(['admin', 'superadmin', 'committee']), (_req, res) => res.json(state.elections.map(election => {
  const eligible = state.members.filter(member => member.status === 'Approved' && (member.electionIds || []).includes(election.id)).length;
  const voting = scheduleForElection(election.id, 'voting');
  return {
    ...election,
    status: electionStatusForDisplay(election),
    electionDate: voting.openDate || election.startDate || '',
    totalRegisteredVoters: eligible,
    totalVotesCast: state.ballots.filter(ballot => ballot.electionId === election.id).length,
  };
})));
app.post('/api/elections', auth(['admin', 'superadmin']), (req, res) => {
  if (req.body.testOnly !== undefined && typeof req.body.testOnly !== 'boolean') return res.status(400).json({ error: 'Test election must be true or false.' });
  if (req.body.testOnly === true && req.body.status && req.body.status !== 'Draft') {
    return res.status(400).json({ error: 'A test election must be created as a draft.' });
  }
  if (!String(req.body.name || '').trim()) return res.status(400).json({ error: 'Election name is required.' });
  const electionId = nextElectionId();
  const election = { id: electionId, name: String(req.body.name).trim(), startDate: '', endDate: '', status: req.body.testOnly === true ? 'Draft' : 'Scheduled', positions: req.body.positions || state.positions.map(p => p.id), liveVisible: true, certified: false, published: false, publishedAt: null, publishedBy: null, testOnly: req.body.testOnly === true };
  state.elections.push(election);
  state.schedules[String(electionId)] = createElectionSchedules(electionId);
  audit(`Election created: ${election.name}`, req.user.name, 'success', { electionId, referenceType: 'election', referenceId: electionId });
  persistState();
  res.status(201).json(election);
});
app.put('/api/elections/:id', auth(['admin', 'superadmin']), (req, res) => {
  const i = state.elections.findIndex(e => e.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Election not found' });
  const unsupportedFields = Object.keys(req.body).filter(field => !['name', 'testOnly'].includes(field));
  if (unsupportedFields.length) return res.status(400).json({ error: 'Only election name and test-election designation can be edited. Use the workflow actions to change election status.' });
  if (req.body.name !== undefined && !String(req.body.name).trim()) return res.status(400).json({ error: 'Election name is required.' });
  if (req.body.testOnly !== undefined && typeof req.body.testOnly !== 'boolean') return res.status(400).json({ error: 'Test election must be true or false.' });
  if (req.body.testOnly === true && state.elections[i].testOnly !== true) {
    const election = state.elections[i];
    const hasSchedule = SCHEDULE_STAGES.some(stage => scheduleBounds(scheduleForElection(election.id, stage)));
    if (
      !['Draft', 'Scheduled'].includes(election.status) ||
      election.published ||
      election.certified ||
      hasSchedule ||
      state.members.some(member => (member.electionIds || []).includes(election.id)) ||
      state.candidates.some(candidate => candidate.electionId === election.id) ||
      state.ballots.some(ballot => ballot.electionId === election.id) ||
      state.authorizations.some(authorization => authorization.electionId === election.id)
    ) return res.status(409).json({ error: 'Only elections without schedules or related member, candidate, or voting activity can be marked as test elections.' });
  }
  state.elections[i] = {
    ...state.elections[i],
    ...req.body,
    ...(req.body.name !== undefined ? { name: String(req.body.name).trim() } : {}),
  };
  audit(`Election updated: ${state.elections[i].name}`, req.user.name, 'success', { electionId: state.elections[i].id, referenceType: 'election', referenceId: state.elections[i].id });
  persistState();
  io.emit('election-update', state.elections[i]);
  res.json(state.elections[i]);
});
app.post('/api/elections/:id/unpublish', auth(['superadmin']), (req, res) => {
  const election = state.elections.find(item => item.id === Number(req.params.id));
  if (!election) return res.status(404).json({ error: 'Election not found' });
  if (!election.published) return res.status(409).json({ error: 'This election is not currently published.' });
  election.published = false;
  election.status = election.certified ? 'Certified' : 'Closed';
  election.unpublishedAt = now();
  audit(`Final results unpublished: ${election.name}`, req.user.name);
  persistState();
  io.emit('final-results-unpublished', election);
  res.json(election);
});
app.post('/api/elections/:id/duplicate', auth(['admin', 'superadmin']), (req, res) => {
  const original = state.elections.find(item => item.id === Number(req.params.id));
  if (!original) return res.status(404).json({ error: 'Election not found' });
  const duplicate = {
    ...original,
    id: nextElectionId(),
    name: `${original.name} (Copy)`,
    positions: [...(original.positions || [])],
    status: 'Draft',
    liveVisible: false,
    certified: false,
    certifiedAt: null,
    published: false,
    publishedAt: null,
    finalized: false,
    finalizedAt: null,
    unpublishedAt: null,
  };
  state.elections.push(duplicate);
  state.schedules[String(duplicate.id)] = createElectionSchedules(duplicate.id);
  audit(`Election duplicated: ${original.name} -> ${duplicate.name}`, req.user.name);
  persistState();
  res.status(201).json(duplicate);
});
app.get('/api/elections/:id/export', auth(['admin', 'superadmin']), (req, res) => {
  const election = state.elections.find(item => item.id === Number(req.params.id));
  if (!election) return res.status(404).json({ error: 'Election not found' });
  const csvEscape = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const positions = (election.positions || []).map(id => state.positions.find(position => position.id === id)?.name || `Position ${id}`);
  const ballotCount = state.ballots.filter(ballot => ballot.electionId === election.id).length;
  const csv = [
    ['Field', 'Value'],
    ['Election ID', election.id],
    ['Election name', election.name],
    ['Status', election.status],
    ['Opening', election.startDate],
    ['Closing', election.endDate],
    ['Positions', positions.join('; ')],
    ['Ballots submitted', ballotCount],
    ['Certified', Boolean(election.certified)],
    ['Published', Boolean(election.published)],
  ].map(row => row.map(csvEscape).join(',')).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="election-${election.id}-record.csv"`);
  res.send(csv);
});
app.delete('/api/elections/:id', auth(['admin', 'superadmin']), async (req, res) => {
  const index = state.elections.findIndex(item => item.id === Number(req.params.id));
  if (index < 0) return res.status(404).json({ error: 'Election not found' });
  const election = state.elections[index];
  const developmentTestDelete = state.settings.developmentMode === true && election.testOnly === true;
  if (election.testOnly === true && !developmentTestDelete) {
    return res.status(409).json({ error: 'Test elections can only be deleted while Development Mode is enabled.' });
  }
  if (!developmentTestDelete) {
    const hasCandidateRecords = state.candidates.some(candidate => candidate.electionId === election.id);
    if (!['Draft', 'Scheduled'].includes(election.status) || election.published || election.certified || hasCandidateRecords) {
      return res.status(409).json({ error: 'Only uncompleted elections with no candidate or voting activity can be deleted.' });
    }
    if (
      state.ballots.some(ballot => ballot.electionId === election.id) ||
      state.authorizations.some(authorization => authorization.electionId === election.id)
    ) return res.status(409).json({ error: 'An election with voting activity cannot be deleted.' });
  }
  const previousState = {
    elections: [...state.elections],
    schedules: { ...state.schedules },
    candidates: [...state.candidates],
    members: state.members.map(member => ({ ...member, electionIds: [...(member.electionIds || [])] })),
    ballots: [...state.ballots],
    authorizations: [...state.authorizations],
    audit: [...state.audit],
  };
  if (developmentTestDelete) {
    state.ballots = state.ballots.filter(ballot => ballot.electionId !== election.id);
    state.authorizations = state.authorizations.filter(authorization => authorization.electionId !== election.id);
  }
  state.elections.splice(index, 1);
  delete state.schedules[String(election.id)];
  state.candidates = state.candidates.filter(candidate => candidate.electionId !== election.id);
  state.members.forEach(member => {
    member.electionIds = (member.electionIds || []).filter(id => id !== election.id);
  });
  audit(`${developmentTestDelete ? 'Test election' : 'Draft election'} deleted: ${election.name}`, req.user.name, developmentTestDelete ? 'security' : 'info');
  try {
    await persistState({ throwOnError: true });
  } catch {
    Object.assign(state, previousState);
    return res.status(500).json({ error: 'Could not save the election deletion. Please try again.' });
  }
  res.status(204).end();
});

app.get('/api/election-schedules', auth(['admin', 'superadmin', 'committee']), (_req, res) => {
  res.json(Object.fromEntries(state.elections.map(election => [String(election.id), schedulesWithCurrentStatus(election.id)])));
});
app.patch('/api/election-schedules/:stage/cancel', auth(['admin', 'superadmin']), (req, res) => {
  const stage = req.params.stage === 'election' ? 'voting' : req.params.stage;
  const electionId = Number(req.query.electionId || singleElectionId());
  const election = state.elections.find(item => item.id === electionId);
  const schedule = scheduleForElection(electionId, stage);
  if (!SCHEDULE_STAGES.includes(stage)) return res.status(404).json({ error: 'Unknown election stage' });
  if (!election || !schedule) return res.status(404).json({ error: 'Election schedule not found.' });
  if (!scheduleBounds(schedule)) return res.status(409).json({ error: 'There is no saved schedule to cancel.' });
  schedule.status = 'Cancelled';
  if (stage === 'voting') election.status = 'Cancelled';
  audit(`${stage} schedule cancelled for election ${election.name}`, req.user.name, 'success', { electionId, stage, referenceType: 'schedule', referenceId: electionId });
  persistState();
  io.emit('schedule-update', state.schedules);
  res.json(schedule);
});
app.delete('/api/election-schedules/:stage', auth(['admin', 'superadmin']), (req, res) => {
  const stage = req.params.stage === 'election' ? 'voting' : req.params.stage;
  const electionId = Number(req.query.electionId || singleElectionId());
  const election = state.elections.find(item => item.id === electionId);
  if (!SCHEDULE_STAGES.includes(stage)) return res.status(404).json({ error: 'Unknown election stage' });
  if (!election) return res.status(404).json({ error: 'Election not found.' });
  if (stage === 'voting' && state.ballots.some(ballot => ballot.electionId === electionId)) return res.status(409).json({ error: 'A voting schedule cannot be deleted after ballots have been submitted.' });
  state.schedules[String(electionId)] = {
    ...schedulesForElection(electionId),
    [stage]: createElectionSchedules(electionId)[stage],
  };
  if (stage === 'voting') {
    election.startDate = '';
    election.endDate = '';
    election.status = 'Draft';
  }
  audit(`${stage} schedule deleted for election ${election.name}`, req.user.name, 'success', { electionId, stage, referenceType: 'schedule', referenceId: electionId });
  persistState();
  io.emit('schedule-update', state.schedules);
  res.json(scheduleForElection(electionId, stage));
});
app.put('/api/election-schedules/preparation-voting', auth(['admin', 'superadmin']), async (req, res) => {
  const electionId = Number(req.body.electionId);
  const election = state.elections.find(item => item.id === electionId);
  if (!election) return res.status(404).json({ error: 'Select a valid election before scheduling this stage.' });
  if (election.certified || election.published) return res.status(409).json({ error: 'A completed election cannot be rescheduled.' });
  const preparation = req.body.preparation;
  const voting = req.body.voting;
  if (!scheduleBounds(preparation) || !scheduleBounds(voting)) {
    return res.status(400).json({ error: 'Provide valid preparation and voting start and closing dates and times.' });
  }
  if (preparation.timezone !== DEFAULT_SCHEDULE_TIMEZONE || voting.timezone !== DEFAULT_SCHEDULE_TIMEZONE) {
    return res.status(400).json({ error: `Election schedules must use ${DEFAULT_SCHEDULE_TIMEZONE}.` });
  }
  const existing = schedulesForElection(electionId);
  const candidateBounds = scheduleBounds(existing.candidate);
  const preparationBounds = scheduleBounds(preparation);
  const votingBounds = scheduleBounds(voting);
  if (!candidateBounds) return res.status(409).json({ error: 'Schedule candidate registration before election preparation.' });
  if (preparationBounds.start <= candidateBounds.end) {
    return res.status(409).json({ error: 'Election preparation must start after candidate registration closes.' });
  }
  if (votingBounds.start <= preparationBounds.end) {
    return res.status(409).json({ error: 'Voting must start after election preparation closes.' });
  }
  if (votingBounds.end <= Date.now()) {
    return res.status(409).json({ error: 'The voting period has already ended. Choose a future closing time.' });
  }
  const savedPreparation = {
    ...existing.preparation,
    ...preparation,
    electionId,
    status: scheduleStatus({ ...preparation, status: 'Scheduled' }),
  };
  const savedVoting = {
    ...existing.voting,
    ...voting,
    electionId,
    status: scheduleStatus({ ...voting, status: 'Scheduled' }),
  };
  state.schedules[String(electionId)] = {
    ...existing,
    preparation: savedPreparation,
    voting: savedVoting,
  };
  election.startDate = `${savedVoting.openDate}T${savedVoting.openTime}`;
  election.endDate = `${savedVoting.closeDate}T${savedVoting.closeTime}`;
  election.status = savedVoting.status === 'Open' ? 'Open' : 'Scheduled';
  audit(`preparation schedule saved for election ${election.name}`, req.user.name, 'success', { electionId, stage: 'preparation', referenceType: 'schedule', referenceId: electionId });
  audit(`voting schedule saved for election ${election.name}`, req.user.name, 'success', { electionId, stage: 'voting', referenceType: 'schedule', referenceId: electionId });
  await persistState({ throwOnError: true }).catch(error => {
    console.error('Could not persist preparation and voting schedules:', error);
    throw error;
  });
  io.emit('schedule-update', state.schedules);
  io.emit('election-update', election);
  res.json({ preparation: savedPreparation, voting: savedVoting });
});
app.put('/api/election-schedules/:stage', auth(['admin', 'superadmin']), (req, res) => {
  const stage = req.params.stage === 'election' ? 'voting' : req.params.stage;
  const electionId = Number(req.body.electionId || singleElectionId());
  const election = state.elections.find(item => item.id === electionId);
  if (!SCHEDULE_STAGES.includes(stage)) return res.status(404).json({ error: 'Unknown election stage' });
  if (!election) return res.status(404).json({ error: 'Select a valid election before scheduling.' });
  if (req.body.timezone && req.body.timezone !== DEFAULT_SCHEDULE_TIMEZONE) {
    return res.status(400).json({ error: `Election schedules must use ${DEFAULT_SCHEDULE_TIMEZONE}.` });
  }
  if (!scheduleBounds(req.body)) {
    return res.status(400).json({ error: 'Set valid opening and closing dates, times, and timezone before scheduling this stage.' });
  }
  const electionSchedules = schedulesForElection(electionId);
  if (stage === 'voting' && (election.certified || election.published)) return res.status(409).json({ error: 'A certified or published election cannot be rescheduled.' });
  if (stage === 'voting' && scheduleBounds(req.body).end <= Date.now()) return res.status(409).json({ error: 'The voting period has already ended. Choose a future closing time.' });
  const updatedSchedule = { ...electionSchedules[stage], ...req.body, timezone: DEFAULT_SCHEDULE_TIMEZONE, electionId };
  const proposedSchedules = { ...electionSchedules, [stage]: updatedSchedule };
  const stageOrder = ['registration', 'candidate', 'preparation', 'voting'];
  const stageIndex = stageOrder.indexOf(stage);
  if (stageIndex > 0 && !scheduleBounds(proposedSchedules[stageOrder[stageIndex - 1]])) {
    return res.status(409).json({ error: `Schedule ${stageOrder[stageIndex - 1]} before ${stage}.` });
  }
  for (let index = 1; index < stageOrder.length; index += 1) {
    const previous = scheduleBounds(proposedSchedules[stageOrder[index - 1]]);
    const next = scheduleBounds(proposedSchedules[stageOrder[index]]);
    if (previous && next && next.start <= previous.end) {
      return res.status(409).json({ error: `${stageOrder[index]} must start after ${stageOrder[index - 1]} closes.` });
    }
  }
  const schedule = {
    ...updatedSchedule,
    status: scheduleStatus({ ...electionSchedules[stage], ...req.body, status: 'Scheduled' }),
  };
  state.schedules[String(electionId)] = { ...electionSchedules, [stage]: schedule };
  if (stage === 'voting') {
    election.startDate = `${schedule.openDate}T${schedule.openTime || '00:00'}`;
    election.endDate = `${schedule.closeDate}T${schedule.closeTime || '23:59'}`;
    election.status = scheduleStatus(schedule) === 'Open' ? 'Open' : 'Upcoming';
  }
  audit(`${stage} schedule saved for election ${election.name}`, req.user.name, 'success', { electionId, stage, referenceType: 'schedule', referenceId: electionId });
  persistState();
  io.emit('schedule-update', state.schedules);
  io.emit('election-update', election);
  res.json(schedule);
});

app.patch('/api/elections/:id/schedules/:stage/extend', auth(['admin', 'superadmin']), (req, res) => {
  const electionId = Number(req.params.id);
  const election = state.elections.find(item => item.id === electionId);
  const stage = req.params.stage;
  const schedule = scheduleForElection(electionId, stage);
  if (!election || !schedule) return res.status(404).json({ error: 'Election not found.' });
  if (!SCHEDULE_STAGES.includes(stage)) return res.status(404).json({ error: 'Unknown election stage.' });
  if (stage === 'voting' && (election.certified || election.published)) return res.status(409).json({ error: 'A certified or published election cannot be extended.' });
  if (!scheduleBounds(schedule)) return res.status(409).json({ error: 'Schedule this stage before extending it.' });
  const closeDate = String(req.body.closeDate || '');
  const closeTime = String(req.body.closeTime || '');
  const updated = { ...schedule, closeDate, closeTime, status: 'Scheduled' };
  const oldBounds = scheduleBounds(schedule);
  const newBounds = scheduleBounds(updated);
  if (!newBounds || !oldBounds || newBounds.end <= oldBounds.end) {
    return res.status(400).json({ error: 'The new closing date and time must be later than the current deadline.' });
  }
  const nextStage = SCHEDULE_STAGES[SCHEDULE_STAGES.indexOf(stage) + 1];
  const nextBounds = nextStage && scheduleBounds(scheduleForElection(electionId, nextStage));
  if (nextBounds && newBounds.end >= nextBounds.start) {
    return res.status(409).json({ error: `The extended ${stage} period must close before ${nextStage} starts.` });
  }
  updated.status = scheduleStatus(updated);
  state.schedules[String(electionId)] = { ...schedulesForElection(electionId), [stage]: updated };
  if (stage === 'voting') {
    election.endDate = `${closeDate}T${closeTime || '23:59'}`;
    if (updated.status === 'Open' && ['Closed', 'Cancelled'].includes(election.status)) election.status = 'Open';
    else if (updated.status === 'Scheduled' && election.status === 'Closed') election.status = 'Upcoming';
  }
  audit(`${stage} period extended for election ${election.name} through ${closeDate} ${closeTime || '23:59'} ${updated.timezone}`, req.user.name, 'success', { electionId, stage, referenceType: 'schedule', referenceId: electionId });
  persistState();
  io.emit('schedule-update', state.schedules);
  io.emit('election-update', election);
  res.json(updated);
});

app.post('/api/elections/:id/finalize', auth(['admin', 'superadmin']), (req, res) => {
  const election = state.elections.find(item => item.id === Number(req.params.id));
  const schedule = scheduleForElection(req.params.id, 'voting');
  if (!election || !scheduleBounds(schedule)) return res.status(409).json({ error: 'Save a valid voting schedule before finalization.' });
  election.startDate = `${schedule.openDate}T${schedule.openTime || '00:00'}`;
  election.endDate = `${schedule.closeDate}T${schedule.closeTime || '23:59'}`;
  election.status = scheduleStatus(schedule) === 'Open' ? 'Open' : 'Upcoming';
  return res.json(election);
});

app.post('/api/elections/:id/certify', auth(['admin', 'superadmin', 'committee']), (req, res) => {
  const election = state.elections.find(e => e.id === Number(req.params.id));
  if (!election) return res.status(404).json({ error: 'Election not found' });
  const voting = scheduleForElection(election.id, 'voting');
  if (!['Under Verification', 'Closed', 'Completed'].includes(election.status) && scheduleStatus(voting) !== 'Closed') {
    return res.status(409).json({ error: 'Election must be completed before results can be verified.' });
  }
  election.status = 'Certified';
  election.certified = true;
  election.certifiedAt = now();
  election.verifiedBy = req.user.name;
  audit(`Election results verified: ${election.name}`, req.user.name, 'success', { electionId: election.id, referenceType: 'election', referenceId: election.id });
  persistState();
  res.json(election);
});

app.post('/api/elections/:id/publish', auth(['superadmin']), (req, res) => {
  const election = state.elections.find(e => e.id === Number(req.params.id));
  if (!election) return res.status(404).json({ error: 'Election not found' });
  if (!election.certified) return res.status(409).json({ error: 'Results must be certified before publication.' });
  election.status = 'Published';
  election.published = true;
  election.publishedAt = now();
  election.publishedBy = req.user.name;
  audit(`Final results published: ${election.name}`, req.user.name, 'success', { electionId: election.id, publishedAt: election.publishedAt, publishedBy: election.publishedBy, referenceType: 'election', referenceId: election.id });
  persistState();
  io.emit('final-results-published', election);
  res.json(election);
});

function resultData(election) {
  const positionIds = election.positions;
  const validBallots = state.ballots.filter(b => b.electionId === election.id);
  const positions = positionIds.map(id => state.positions.find(p => p.id === id)).filter(Boolean).map(position => {
    const candidates = state.candidates.filter(c => c.electionId === election.id && c.positionId === position.id && c.status === 'Approved').map(candidate => {
      const votes = validBallots.filter(b => b.selections[String(position.id)] === candidate.id).length;
      return { ...candidateWithoutDocumentData(candidate), votes };
    }).sort((a, b) => b.votes - a.votes);
    const totalVotes = candidates.reduce((sum, c) => sum + c.votes, 0);
    const tied = candidates.length > 1 && candidates[0].votes === candidates[1].votes;
    return { ...position, candidates: candidates.map(c => ({ ...c, percentage: totalVotes ? Number((c.votes / totalVotes * 100).toFixed(1)) : 0 })), totalVotes, margin: candidates.length > 1 ? candidates[0].votes - candidates[1].votes : candidates[0]?.votes || 0, tied };
  });
  const eligible = state.members.filter(m => m.status === 'Approved' && (m.electionIds || []).includes(election.id)).length;
  return { election, positions, eligibleVoters: eligible, ballotsSubmitted: validBallots.length, turnout: eligible ? Number((validBallots.length / eligible * 100).toFixed(1)) : 0 };
}

app.get('/api/elections/:id/results', auth(['admin', 'superadmin', 'committee']), (req, res) => {
  const election = state.elections.find(item => item.id === Number(req.params.id));
  if (!election) return res.status(404).json({ error: 'Election not found.' });
  res.json(resultData(election));
});

app.get('/api/results/live/:electionId', auth(), (req, res) => {
  if (!['admin', 'superadmin'].includes(req.user.role)) return res.status(403).json({ error: 'Live results are restricted to administrators.' });
  const election = state.elections.find(e => e.id === Number(req.params.electionId));
  if (!election) return res.status(404).json({ error: 'Election not found' });
  if (!election.liveVisible) return res.status(403).json({ error: 'Live results are not currently public' });
  res.json(resultData(election));
});
app.get('/api/results/final/:electionId', auth(), (req, res) => {
  if (!['admin', 'superadmin', 'committee'].includes(req.user.role)) return res.status(403).json({ error: 'Final results are restricted to authorized election users.' });
  const election = state.elections.find(e => e.id === Number(req.params.electionId));
  if (!election) return res.status(404).json({ error: 'Election not found' });
  if (!election.published) return res.status(409).json({ error: 'Final results have not been published' });
  res.json(resultData(election));
});

app.get('/api/audit', auth(['admin', 'superadmin']), (_req, res) => res.json(state.audit));
app.get('/api/settings/account', auth(['admin', 'superadmin']), (req, res) => {
  const user = state.users.find(candidate => candidate.id === req.user.id && ['admin', 'superadmin'].includes(candidate.role));
  if (!user) return res.status(404).json({ error: 'Administrator account not found.' });
  res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});
app.put('/api/settings/account', auth(['admin', 'superadmin']), async (req, res) => {
  const user = state.users.find(candidate => candidate.id === req.user.id && ['admin', 'superadmin'].includes(candidate.role));
  if (!user) return res.status(404).json({ error: 'Administrator account not found.' });

  const currentPassword = String(req.body.currentPassword || '');
  if (!currentPassword || !await bcrypt.compare(currentPassword, user.password)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (state.users.some(candidate => candidate.id !== user.id && String(candidate.email || '').toLowerCase() === email)) {
    return res.status(409).json({ error: 'That email address is already in use.' });
  }

  const previousEmail = user.email;
  const previousAuditLength = state.audit.length;
  const emailChanged = String(previousEmail || '').toLowerCase() !== email;
  const previousResetTokens = emailChanged
    ? new Map([...resetTokens].filter(([, record]) => record.userId === user.id))
    : null;
  const previousLoginOtpChallenges = emailChanged
    ? new Map([...loginOtpChallenges].filter(([, challenge]) => challenge.userId === user.id))
    : null;
  user.email = email;
  if (emailChanged) {
    for (const [tokenHash, record] of resetTokens) {
      if (record.userId === user.id) resetTokens.delete(tokenHash);
    }
    for (const [challengeId, challenge] of loginOtpChallenges) {
      if (challenge.userId === user.id) loginOtpChallenges.delete(challengeId);
    }
  }
  audit('Administrator login email updated', user.name, 'security');
  try {
    await persistState({ throwOnError: true });
  } catch {
    user.email = previousEmail;
    state.audit.length = previousAuditLength;
    if (previousResetTokens) {
      for (const [tokenHash, record] of previousResetTokens) resetTokens.set(tokenHash, record);
    }
    if (previousLoginOtpChallenges) {
      for (const [challengeId, challenge] of previousLoginOtpChallenges) loginOtpChallenges.set(challengeId, challenge);
    }
    return res.status(500).json({ error: 'Could not save the administrator email. Please try again.' });
  }

  const token = jwt.sign({ id: user.id, name: user.name, email: user.email, role: user.role, memberId: user.memberId || null, membershipId: user.membershipId || null }, JWT_SECRET, { expiresIn: '8h' });
  res.cookie('lofa_session', token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8 * 60 * 60 * 1000 });
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});
app.get('/api/settings', auth(['admin', 'superadmin']), (_req, res) => res.json({
  developmentMode: state.settings.developmentMode,
}));
app.put('/api/settings', auth(['admin', 'superadmin']), async (req, res) => {
  if (typeof req.body.developmentMode !== 'boolean') {
    return res.status(400).json({ error: 'Development Mode must be enabled or disabled with a boolean value.' });
  }
  const enabled = req.body.developmentMode;
  if (enabled !== state.settings.developmentMode) {
    const previousSettings = state.settings;
    const previousAuditLength = state.audit.length;
    state.settings = { ...state.settings, developmentMode: enabled };
    audit(`Development Mode ${enabled ? 'enabled' : 'disabled'}`, req.user.name, 'security');
    try {
      await persistState({ throwOnError: true });
    } catch {
      state.settings = previousSettings;
      state.audit.length = previousAuditLength;
      return res.status(500).json({ error: 'Could not save Development Mode. Please try again.' });
    }
  }
  res.json({ developmentMode: state.settings.developmentMode });
});
app.get('/api/settings/login-otp', auth(['admin', 'superadmin']), (_req, res) => {
  res.json({
    enabled: state.settings.loginOtpEnabled === true,
    relayConfigured: Boolean(state.settings.gmailRelayEmail && state.settings.gmailRelaySecretEncrypted && state.settings.gmailRelayUrl),
  });
});
app.put('/api/settings/login-otp', auth(['admin', 'superadmin']), async (req, res) => {
  if (typeof req.body.enabled !== 'boolean') {
    return res.status(400).json({ error: 'Email OTP must be enabled or disabled with a boolean value.' });
  }
  const enabled = req.body.enabled;
  const relayConfigured = Boolean(state.settings.gmailRelayEmail && state.settings.gmailRelaySecretEncrypted && state.settings.gmailRelayUrl);
  if (enabled && !relayConfigured) {
    return res.status(409).json({ error: 'Connect and verify the Gmail relay before enabling email OTP.' });
  }
  if (enabled) {
    let relay;
    try {
      relay = await callGmailRelay(
        state.settings.gmailRelayUrl,
        decryptSettingsSecret(state.settings.gmailRelaySecretEncrypted),
        { action: 'verify' }
      );
    } catch (error) {
      console.error('Could not verify OTP support in the Gmail relay:', error.code || error.name);
      return res.status(503).json({ error: 'Could not verify the Gmail relay. Please try again later.' });
    }
    if (relay.supportsOtp !== true) {
      return res.status(409).json({ error: 'Update and redeploy the Gmail Apps Script before enabling email OTP.' });
    }
  }
  if (enabled !== (state.settings.loginOtpEnabled === true)) {
    const previousSettings = state.settings;
    const previousAuditLength = state.audit.length;
    const previousChallenges = new Map(loginOtpChallenges);
    state.settings = { ...state.settings, loginOtpEnabled: enabled };
    loginOtpChallenges.clear();
    audit(`Administrator email OTP ${enabled ? 'enabled' : 'disabled'}`, 'Administrator', 'security');
    try {
      await persistState({ throwOnError: true });
    } catch {
      state.settings = previousSettings;
      state.audit.length = previousAuditLength;
      loginOtpChallenges.clear();
      for (const [challengeId, challenge] of previousChallenges) loginOtpChallenges.set(challengeId, challenge);
      return res.status(500).json({ error: 'Could not save the email OTP setting. Please try again.' });
    }
  }
  res.json({ enabled: state.settings.loginOtpEnabled === true, relayConfigured });
});
app.get('/api/settings/gmail', auth(['admin', 'superadmin']), (_req, res) => {
  res.json({
    configured: Boolean(state.settings.gmailRelayEmail && state.settings.gmailRelaySecretEncrypted && state.settings.gmailRelayUrl),
    email: state.settings.gmailRelayEmail || '',
    relayUrl: state.settings.gmailRelayUrl || '',
  });
});
app.put('/api/settings/gmail', auth(['admin', 'superadmin']), async (req, res) => {
  if (!settingsEncryptionKey) {
    return res.status(503).json({ error: 'Secure Gmail relay secret storage is unavailable. Configure SETTINGS_ENCRYPTION_KEY or a non-default JWT_SECRET.' });
  }
  const relayUrl = parseGmailRelayUrl(req.body.relayUrl);
  if (!relayUrl) {
    return res.status(400).json({ error: 'Enter the HTTPS Web App URL from a Google Apps Script deployment.' });
  }
  const sharedSecret = String(req.body.sharedSecret || '');
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(sharedSecret)) {
    return res.status(400).json({ error: 'Enter the relay secret configured in Google Apps Script (32-128 letters, numbers, underscores, or hyphens).' });
  }

  let relay;
  try {
    relay = await callGmailRelay(relayUrl.href, sharedSecret, { action: 'verify' });
  } catch (error) {
    console.error('Could not verify Google Apps Script mail relay:', error.code || error.name);
    return res.status(503).json({ error: 'Could not verify the Google Apps Script relay. Check its deployment URL, access setting, and shared secret.' });
  }
  if (!isValidEmail(relay.email)) {
    return res.status(503).json({ error: 'The relay did not return a valid sender email. Set GMAIL_SENDER_EMAIL in its script properties.' });
  }

  const previousSettings = state.settings;
  const previousAuditLength = state.audit.length;
  state.settings = {
    ...state.settings,
    gmailRelayUrl: relayUrl.href,
    gmailRelayEmail: relay.email.toLowerCase(),
    gmailRelaySecretEncrypted: encryptSettingsSecret(sharedSecret),
  };
  audit('Password reset Gmail relay connected', req.user.name, 'security');
  try {
    await persistState({ throwOnError: true });
  } catch {
    state.settings = previousSettings;
    state.audit.length = previousAuditLength;
    return res.status(500).json({ error: 'Could not save Gmail relay settings. Please try again.' });
  }
  res.json({
    configured: true,
    email: state.settings.gmailRelayEmail,
    relayUrl: state.settings.gmailRelayUrl,
  });
});
const reportDefinitions = {
  'member-registration': { title: 'Member registration', columns: ['Member ID', 'Name', 'Membership ID', 'Email', 'County', 'Status', 'Registration date'], rows: () => state.members.map(member => [member.id, member.name, member.membershipId, member.email, member.county, member.status, member.registrationDate]) },
  'approved-candidates': { title: 'Approved candidates', columns: ['Application ID', 'Name', 'Party', 'Position', 'Status'], rows: () => state.candidates.filter(candidate => candidate.status === 'Approved').map(candidate => [candidate.applicationId, candidate.name, candidate.partyName, candidate.position, candidate.status]) },
  'election-participation': { title: 'Election participation', columns: ['Election', 'Status', 'Eligible voters', 'Ballots submitted', 'Turnout'], rows: (election, result) => election ? [[election.name, election.status, result.eligibleVoters, result.ballotsSubmitted, `${result.turnout}%`]] : [] },
  'live-election': { title: 'Live election', columns: ['Position', 'Candidate', 'Party', 'Votes', 'Vote share'], rows: (_election, result) => result.positions.flatMap(position => position.candidates.map(candidate => [position.name, candidate.name, candidate.partyName, candidate.votes, `${candidate.percentage}%`])) },
  'final-election-results': { title: 'Final election results', columns: ['Position', 'Candidate', 'Party', 'Votes', 'Vote share'], rows: (_election, result) => result.positions.flatMap(position => position.candidates.map(candidate => [position.name, candidate.name, candidate.partyName, candidate.votes, `${candidate.percentage}%`])) },
  'candidate-performance': { title: 'Candidate performance', columns: ['Candidate', 'Party', 'Position', 'Status', 'Votes', 'Vote share'], rows: (election, result) => {
    const performance = new Map(result.positions.flatMap(position => position.candidates.map(candidate => [candidate.id, candidate])));
    return state.candidates.map(candidate => {
      const tally = performance.get(candidate.id);
      return [candidate.name, candidate.partyName, candidate.position, candidate.status, tally?.votes || 0, `${tally?.percentage || 0}%`];
    });
  } },
  'position-by-position-results': { title: 'Position-by-position results', columns: ['Position', 'Candidate', 'Party', 'Votes', 'Vote share', 'Rank'], rows: (_election, result) => result.positions.flatMap(position => [...position.candidates]
    .sort((left, right) => right.votes - left.votes)
    .map((candidate, index) => [position.name, candidate.name, candidate.partyName, candidate.votes, `${candidate.percentage}%`, index + 1])) },
  'voter-turnout': { title: 'Voter turnout', columns: ['Election', 'Eligible voters', 'Ballots submitted', 'Turnout'], rows: (election, result) => election ? [[election.name, result.eligibleVoters, result.ballotsSubmitted, `${result.turnout}%`]] : [] },
  'election-audit': { title: 'Election audit', columns: ['Time', 'Actor', 'Action', 'Type'], rows: () => state.audit.map(entry => [entry.time, entry.actor, entry.action, entry.type]) },
};
const makeReport = (type, election) => {
  const definition = reportDefinitions[type];
  if (!definition) return null;
  const result = election ? resultData(election) : { positions: [], eligibleVoters: state.members.filter(member => member.status === 'Approved').length, ballotsSubmitted: 0, turnout: 0 };
  return {
    type,
    title: definition.title,
    generatedAt: now(),
    election,
    columns: definition.columns,
    rows: definition.rows(election, result),
  };
};
const csvCell = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
const htmlText = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[character]));
app.get('/api/reports/:type/export', auth(['admin', 'superadmin', 'committee']), (req, res) => {
  const type = String(req.params.type).toLowerCase();
  const election = state.elections.find(item => item.id === Number(req.query.electionId)) || state.elections[0] || null;
  const report = makeReport(type, election);
  if (!report) return res.status(404).json({ error: 'Unknown report type.' });
  const format = String(req.query.format || 'csv').toLowerCase();
  const fileName = `${type}-report`;
  if (format === 'csv' || format === 'excel') {
    const csv = [report.columns, ...report.rows].map(row => row.map(csvCell).join(',')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}.csv"`);
    return res.send(`\uFEFF${csv}`);
  }
  if (format === 'pdf' || format === 'print') {
    const heading = report.columns.map(column => `<th>${htmlText(column)}</th>`).join('');
    const rows = report.rows.length
      ? report.rows.map(row => `<tr>${row.map(value => `<td>${htmlText(value)}</td>`).join('')}</tr>`).join('')
      : `<tr><td colspan="${report.columns.length}">No records found.</td></tr>`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${htmlText(report.title)}</title><style>body{font:14px Arial,sans-serif;color:#10234a;margin:32px}h1{color:#082b68}p{color:#52627d}table{width:100%;border-collapse:collapse;margin-top:24px}th,td{border:1px solid #c8d8f2;padding:9px;text-align:left}th{background:#f4f7fc}@media print{body{margin:12mm}thead{display:table-header-group}}</style></head><body><h1>LOFA STUDENTS ASSOCIATION</h1><h2>${htmlText(report.title)}</h2><p>${htmlText(report.election?.name || 'Election data')} | Generated ${htmlText(report.generatedAt)}</p><table><thead><tr>${heading}</tr></thead><tbody>${rows}</tbody></table></body></html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}.html"`);
    return res.send(html);
  }
  return res.status(400).json({ error: 'Format must be CSV/Excel, PDF, or print.' });
});
app.get('/api/reports/:type', auth(['admin', 'superadmin', 'committee']), (req, res) => {
  const type = String(req.params.type).toLowerCase();
  const election = state.elections.find(item => item.id === Number(req.query.electionId)) || state.elections[0] || null;
  const report = makeReport(type, election);
  if (!report) return res.status(404).json({ error: 'Unknown report type.' });
  res.json(report);
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found' }));
const dist = path.join(__dirname, '..', 'frontend', 'dist');
app.use(express.static(dist));
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(dist, 'index.html'), error => {
    if (error) {
      res.status(404).send('Frontend build not found. Check the frontend build directory.');
    }
  });
});

function updateElectionSchedules() {
  const nowMs = Date.now();
  let schedulesChanged = false;
  for (const [electionId, schedules] of Object.entries(state.schedules)) {
    const election = state.elections.find(item => item.id === Number(electionId));
    for (const stage of SCHEDULE_STAGES) {
      const schedule = schedules[stage];
      if (!scheduleBounds(schedule)) continue;
      const nextStatus = scheduleStatus(schedule);
      if (nextStatus === schedule.status) continue;
      schedule.status = nextStatus;
      schedulesChanged = true;
      if (nextStatus === 'Open' || nextStatus === 'Closed') {
        audit(`${stage} schedule ${nextStatus.toLowerCase()} automatically for election ${election?.name || electionId}`, 'System', 'success', { electionId: Number(electionId), stage, referenceType: 'schedule', referenceId: Number(electionId) });
      }
    }
  }
  for (const election of state.elections) {
    const open = electionTimestamp(election.startDate);
    const close = electionTimestamp(election.endDate);
    if (open !== null && nowMs >= open && ['Upcoming', 'Scheduled'].includes(election.status)) {
      election.status = 'Open';
      audit(`Election opened automatically: ${election.name}`, 'System', 'success', { electionId: election.id, referenceType: 'election', referenceId: election.id });
      io.emit('election-update', election);
      persistState();
    }
    if (close !== null && nowMs >= close && ['Open', 'Upcoming', 'Scheduled'].includes(election.status)) {
      election.status = 'Under Verification';
      audit(`Election closed automatically: ${election.name}`, 'System', 'success', { electionId: election.id, referenceType: 'election', referenceId: election.id });
      io.emit('election-update', election);
      persistState();
    }
    if (schedulesChanged) {
      persistState();
      io.emit('schedule-update', state.schedules);
    }
  }
}

initPostgres().then(() => {
  updateElectionSchedules();
  setInterval(updateElectionSchedules, 30000);
  server.listen(PORT, () => console.log(`LOFA election server listening on port ${PORT}; database: ${pool ? 'PostgreSQL' : 'development memory'}`));
}).catch(error => {
  console.error('Database initialization failed:', error);
  process.exit(1);
});
