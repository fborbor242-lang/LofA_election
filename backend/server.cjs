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
const path = require('path');
const fs = require('fs');
const multer = require('multer');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: process.env.CLIENT_ORIGIN || '*' } });
const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'development-only-change-this-secret';
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'false' ? false : { rejectUnauthorized: false } }) : null;
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
const candidateUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${path.extname(file.originalname).toLowerCase()}`)
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['.pdf', '.jpg', '.jpeg', '.png'];
    cb(allowed.includes(path.extname(file.originalname).toLowerCase()) ? null : new Error('Only PDF, JPG and PNG documents are allowed'), allowed.includes(path.extname(file.originalname).toLowerCase()));
  }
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
const demoPassword = bcrypt.hashSync('Admin@123', 10);
const state = {
  users: [
    { id: 1, name: 'Election Administrator', email: 'admin@lofa.org', password: demoPassword, role: 'admin' },
  ],
  members: [
    { id: 1, name: 'Mary G. Kollie', membershipId: 'LSA-2026-001', gender: 'Female', phone: '+231 770 111 222', email: 'mary@example.com', county: 'Lofa', district: 'Zorzor', institution: 'University of Liberia', course: 'Political Science', year: '4th', status: 'Approved', registrationDate: '2026-11-10' },
    { id: 2, name: 'Joseph K. Mulbah', membershipId: 'LSA-2026-002', gender: 'Male', phone: '+231 775 333 444', email: 'joseph@example.com', county: 'Lofa', district: 'Voinjama', institution: 'Cuttington University', course: 'Public Administration', year: '3rd', status: 'Approved', registrationDate: '2026-11-12' },
  ],
  positions: [
    { id: 1, name: 'President', order: 1, selection: 'One candidate', status: 'Active' },
    { id: 2, name: 'Vice President', order: 2, selection: 'One candidate', status: 'Active' },
    { id: 3, name: 'Secretary General', order: 3, selection: 'One candidate', status: 'Active' },
  ],
  candidates: [
    { id: 1, name: 'Candidate A', membershipId: 'LSA-2026-001', positionId: 1, position: 'President', phone: '+231 770 000 001', email: 'candidatea@example.com', biography: 'Committed student leader.', manifesto: 'Transparent leadership and stronger member services.', status: 'Approved' },
    { id: 2, name: 'Candidate B', membershipId: 'LSA-2026-002', positionId: 1, position: 'President', phone: '+231 770 000 002', email: 'candidateb@example.com', biography: 'Community advocate.', manifesto: 'Unity, accountability and opportunity.', status: 'Approved' },
  ],
  elections: [{ id: 1, name: '2026 Lofa Students Association Election', startDate: '2026-12-20T08:00', endDate: '2026-12-30T18:00', status: 'Open', positions: [1, 2, 3], liveVisible: true, certified: false, published: false }],
  ballots: [],
  authorizations: [],
  audit: [{ id: 1, time: now(), action: 'System initialized', actor: 'System', type: 'success' }],
  notifications: [
    { id: 1, role: 'admin', title: 'Candidate application review', message: 'Review pending candidate nominations.', read: false, time: now() },
  ],
  schedules: {
    registration: { openDate: '', openTime: '', closeDate: '', closeTime: '', timezone: 'Africa/Monrovia', status: 'Draft' },
    candidate: { openDate: '', openTime: '', closeDate: '', closeTime: '', timezone: 'Africa/Monrovia', status: 'Locked' },
    election: { name: '2026 Lofa Students Association Election', description: '', openDate: '2026-12-20', openTime: '08:00', closeDate: '2026-12-30', closeTime: '18:00', timezone: 'Africa/Monrovia', positionIds: [1,2,3], candidateIds: [1,2], eligibleMemberIds: [1,2], status: 'Draft', finalized: false },
  },
};

for (const member of state.members) {
  state.users.push({
    id: state.users.length + 1,
    name: member.name,
    email: member.email,
    membershipId: member.membershipId,
    password: bcrypt.hashSync('Member@123', 10),
    role: 'member',
    memberId: member.id,
    activated: true,
  });
}

async function initPostgres() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS members (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, membership_id TEXT UNIQUE NOT NULL,
      gender TEXT, phone TEXT, email TEXT, county TEXT, district TEXT, institution TEXT,
      course TEXT, year TEXT, status TEXT DEFAULT 'Pending', registration_date DATE DEFAULT CURRENT_DATE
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
      timezone TEXT DEFAULT 'Africa/Monrovia', status TEXT DEFAULT 'Draft',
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
}

function auth(requiredRole) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Authentication required' });
    try {
      req.user = jwt.verify(token, JWT_SECRET);
      if (requiredRole && req.user.role !== requiredRole && req.user.role !== 'admin') return res.status(403).json({ error: 'Insufficient permission' });
      next();
    } catch { res.status(401).json({ error: 'Invalid or expired session' }); }
  };
}

function audit(action, actor = 'Administrator', type = 'success', details = {}) {
  const entry = { id: state.audit.length + 1, time: now(), action, actor, type, details };
  state.audit.unshift(entry);
  io.emit('audit', entry);
  return entry;
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', database: pool ? 'postgresql' : 'development-memory', time: now() }));

app.get('/api/public/candidates', (_req, res) => {
  const approved = state.candidates.filter(c => c.status === 'Approved');
  res.json(state.positions.map(position => ({
    ...position,
    candidates: approved.filter(candidate => candidate.positionId === position.id),
  })).filter(position => position.candidates.length));
});

app.get('/api/public/elections', (_req, res) => {
  res.json(state.elections.map(election => ({
    id: election.id,
    name: election.name,
    status: election.status,
    startDate: election.startDate,
    endDate: election.endDate,
    published: Boolean(election.published),
  })));
});

app.get('/api/public/timetable', (_req, res) => {
  res.json({ schedules: state.schedules, elections: state.elections.map(e => ({
    id: e.id,
    name: e.name,
    status: e.status,
    startDate: e.startDate,
    endDate: e.endDate,
    certified: e.certified,
    published: e.published,
  })) });
});

app.get('/api/public/final-results/:electionId', (req, res) => {
  const election = state.elections.find(e => e.id === Number(req.params.electionId));
  if (!election || !election.published) return res.status(404).json({ error: 'Final results are not published.' });
  res.json(resultData(election));
});

app.post('/api/public/member-applications', passportUpload.single('passport'), (req, res) => {
  const body = req.body || {};
  const registration = state.schedules.registration;
  if (registration.openDate && registration.closeDate) {
    const open = new Date(`${registration.openDate}T${registration.openTime || '00:00'}:00`);
    const close = new Date(`${registration.closeDate}T${registration.closeTime || '23:59'}:00`);
    if (Date.now() < open.getTime()) return res.status(409).json({ error: 'Membership registration is not open yet.' });
    if (Date.now() > close.getTime()) return res.status(409).json({ error: 'Membership registration is closed.' });
  }
  if (!body.name || !body.phone || !body.email || !body.gender || !body.county || !body.institution) {
    return res.status(400).json({ error: 'Please complete all required fields.' });
  }
  if (state.members.some(member => String(member.email || '').toLowerCase() === String(body.email).toLowerCase())) {
    return res.status(409).json({ error: 'An application or membership already exists for this email.' });
  }
  const sequence = state.members.length + 1;
  const reference = `LSA-M-${new Date().getFullYear()}-${String(sequence).padStart(5, '0')}`;
  const member = {
    id: sequence,
    name: body.name,
    membershipId: '',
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
  audit(`Public member application submitted: ${member.name}`, 'Public Visitor');
  state.notifications.unshift({
    id: state.notifications.length + 1,
    role: 'admin',
    title: 'New member application',
    message: `${member.name} submitted a membership application.`,
    read: false,
    time: now(),
  });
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
  });
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  const login = String(email || '').toLowerCase();
  const user = state.users.find(u =>
    u.email.toLowerCase() === login ||
    String(u.membershipId || '').toLowerCase() === login
  );
  if (!user || !await bcrypt.compare(password || '', user.password)) return res.status(401).json({ error: 'Invalid email or password' });
  const token = jwt.sign({ id: user.id, name: user.name, email: user.email, role: user.role, memberId: user.memberId || null, membershipId: user.membershipId || null }, JWT_SECRET, { expiresIn: '8h' });
  res.cookie('lofa_session', token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8 * 60 * 60 * 1000 });
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});
app.get('/api/auth/me', auth(), (req, res) => {
  res.json({ user: req.user });
});
app.post('/api/auth/logout', auth(), (req, res) => {
  res.clearCookie('lofa_session');
  res.json({ success: true });
});
app.post('/api/auth/activate', async (req, res) => {
  const { membershipId, email, password } = req.body;
  if (!password || password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  const member = state.members.find(m =>
    m.status === 'Approved' &&
    (String(m.membershipId || '').toLowerCase() === String(membershipId || '').toLowerCase() ||
     String(m.email || '').toLowerCase() === String(email || '').toLowerCase())
  );
  if (!member) return res.status(404).json({ error: 'Approved member account not found.' });
  let user = state.users.find(u => u.memberId === member.id);
  if (!user) {
    user = { id: state.users.length + 1, name: member.name, email: member.email, membershipId: member.membershipId, role: 'member', memberId: member.id };
    state.users.push(user);
  }
  user.password = await bcrypt.hash(password, 10);
  user.activated = true;
  res.json({ message: 'Account activated. You can now sign in.', membershipId: member.membershipId });
});

app.get('/api/member/me', auth(), (req, res) => {
  const memberId = req.user.memberId;
  const member = memberId ? state.members.find(m => m.id === memberId) : null;
  if (!member && req.user.role !== 'admin') return res.status(404).json({ error: 'Member profile not found' });
  if (!member) return res.json({ member: null, candidateApplications: [], election: state.elections[0] || null });
  const candidateApplications = state.candidates.filter(c => c.membershipId === member.membershipId);
  res.json({ member, candidateApplications, election: state.elections[0] || null });
});

app.get('/api/dashboard', auth(), (_req, res) => {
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
  const items = state.notifications.filter(n => n.role === role || n.role === 'all')
    .concat(state.notifications.filter(n => n.recipientId === req.user.id));
  res.json(items.filter((item, index, all) => all.findIndex(x => x.id === item.id) === index));
});
app.put('/api/notifications/:id/read', auth(), (req, res) => {
  const notification = state.notifications.find(n => n.id === Number(req.params.id));
  if (!notification) return res.status(404).json({ error: 'Notification not found' });
  notification.read = true;
  res.json(notification);
});

app.get('/api/members', auth(), (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  res.json(state.members.filter(m => !q || [m.name, m.membershipId, m.email, m.county].some(v => String(v || '').toLowerCase().includes(q))));
});
app.post('/api/members', auth(), (req, res) => {
  const seq = state.members.length + 1;
  const member = { id: seq, ...req.body, membershipId: req.body.membershipId || `LSA-2026-${String(seq).padStart(3, '0')}`, status: req.body.status || 'Pending', registrationDate: req.body.registrationDate || now().slice(0, 10) };
  if (state.members.some(m => String(m.membershipId).toLowerCase() === String(member.membershipId).toLowerCase()) || state.members.some(m => String(m.email || '').toLowerCase() === String(member.email || '').toLowerCase())) return res.status(409).json({ error: 'Duplicate member ID or email' });
  state.members.push(member);
  audit(`Member registered: ${member.name}`, req.user.name);
  res.status(201).json(member);
});
app.put('/api/members/:id', auth(), (req, res) => {
  const i = state.members.findIndex(m => m.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Member not found' });
  const previousStatus = state.members[i].status;
  state.members[i] = { ...state.members[i], ...req.body };
  if (state.members[i].status === 'Approved' && !state.members[i].membershipId) {
    state.members[i].membershipId = `LSA-${new Date().getFullYear()}-${String(state.members[i].id).padStart(3, '0')}`;
    const existing = state.users.find(u => u.email?.toLowerCase() === state.members[i].email?.toLowerCase());
    if (!existing) state.users.push({
      id: state.users.length + 1,
      name: state.members[i].name,
      email: state.members[i].email,
      membershipId: state.members[i].membershipId,
      password: bcrypt.hashSync('Member@123', 10),
      role: 'member',
      memberId: state.members[i].id,
      activated: false,
    });
  }
  audit(`Member updated: ${state.members[i].name}`, req.user.name);
  if (previousStatus !== state.members[i].status) {
    state.notifications.unshift({
      id: state.notifications.length + 1,
      role: 'member',
      recipientId: state.members[i].id,
      title: `Membership ${String(state.members[i].status).toLowerCase()}`,
      message: `Your membership application was ${String(state.members[i].status).toLowerCase()}.`,
      read: false,
      time: now(),
    });
  }
  res.json(state.members[i]);
});

app.get('/api/candidates', auth(), (_req, res) => res.json(state.candidates));
app.post('/api/candidates', auth(), candidateUpload.array('documents', 5), (req, res) => {
  const body = { ...req.body, positionId: Number(req.body.positionId), declaration: req.body.declaration === 'true' || req.body.declaration === true };
  const candidateSchedule = state.schedules.candidate;
  if (candidateSchedule.openDate && candidateSchedule.closeDate) {
    const open = new Date(`${candidateSchedule.openDate}T${candidateSchedule.openTime || '00:00'}:00`);
    const close = new Date(`${candidateSchedule.closeDate}T${candidateSchedule.closeTime || '23:59'}:00`);
    if (Date.now() < open.getTime()) return res.status(409).json({ error: 'Candidate registration is not open yet.' });
    if (Date.now() > close.getTime()) return res.status(409).json({ error: 'Candidate registration is closed.' });
  }
  const documents = (req.files || []).map(file => ({ name: file.originalname, url: `/api/uploads/${file.filename}`, type: file.mimetype }));
  const member = state.members.find(m => String(m.membershipId || '').toLowerCase() === String(body.membershipId || '').toLowerCase());
  if (!member || member.status !== 'Approved') return res.status(400).json({ error: 'Candidate must be an approved registered member' });
  const position = state.positions.find(p => p.id === body.positionId);
  if (!position) return res.status(400).json({ error: 'Invalid position' });
  if (!body.declaration) return res.status(400).json({ error: 'Candidate declaration is required' });
  if (state.candidates.some(c => String(c.membershipId || '').toLowerCase() === String(member.membershipId || '').toLowerCase() && c.positionId === position.id)) return res.status(409).json({ error: 'Member already nominated for this position' });
  const candidate = { id: state.candidates.length + 1, ...body, name: body.name || member.name, position: position.name, positionId: position.id, status: 'Pending', documents };
  state.candidates.push(candidate);
  audit(`Candidate nomination submitted: ${candidate.name}`, req.user.name);
  state.notifications.unshift({ id: state.notifications.length + 1, role: 'admin', title: 'New candidate application', message: `${candidate.name} applied for ${position.name}.`, read: false, time: now() });
  io.emit('notification', { role: 'admin', title: 'New candidate application', message: `${candidate.name} applied for ${position.name}.` });
  res.status(201).json(candidate);
});
app.put('/api/candidates/:id', auth(), (req, res) => {
  const i = state.candidates.findIndex(c => c.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Candidate not found' });
  state.candidates[i] = { ...state.candidates[i], ...req.body };
  audit(`Candidate updated: ${state.candidates[i].name}`, req.user.name);
  if (req.body.status && ['Approved', 'Rejected'].includes(req.body.status)) {
    const member = state.members.find(m => m.membershipId === state.candidates[i].membershipId);
    state.notifications.unshift({
      id: state.notifications.length + 1,
      role: 'member',
      recipientId: member?.id,
      title: `Candidate application ${req.body.status.toLowerCase()}`,
      message: `Your candidate application for ${state.candidates[i].position} was ${req.body.status.toLowerCase()}.`,
      read: false,
      time: now(),
    });
    io.emit('notification', { role: 'member', title: `Candidate application ${req.body.status.toLowerCase()}`, message: `Your candidate application was ${req.body.status.toLowerCase()}.` });
  }
  res.json(state.candidates[i]);
});

app.get('/api/positions', auth(), (_req, res) => res.json([...state.positions].sort((a, b) => a.order - b.order)));
app.post('/api/positions', auth(), (req, res) => {
  const position = { id: state.positions.length + 1, name: req.body.name, order: Number(req.body.order) || state.positions.length + 1, selection: req.body.selection || 'One candidate', status: req.body.status || 'Active' };
  state.positions.push(position);
  audit(`Position created: ${position.name}`, req.user.name);
  res.status(201).json(position);
});
app.put('/api/positions/:id', auth(), (req, res) => {
  const i = state.positions.findIndex(p => p.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Position not found' });
  state.positions[i] = { ...state.positions[i], ...req.body };
  audit(`Position updated: ${state.positions[i].name}`, req.user.name);
  res.json(state.positions[i]);
});
app.delete('/api/positions/:id', auth(), (req, res) => {
  const i = state.positions.findIndex(p => p.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Position not found' });
  if (state.elections.some(e => e.status === 'Open' && e.positions.includes(Number(req.params.id)))) return res.status(409).json({ error: 'Cannot delete a position in an active election' });
  const [removed] = state.positions.splice(i, 1);
  audit(`Position deleted: ${removed.name}`, req.user.name);
  res.status(204).end();
});

app.get('/api/elections', auth(), (_req, res) => res.json(state.elections));
app.post('/api/elections', auth(), (req, res) => {
  const election = { id: state.elections.length + 1, name: req.body.name, startDate: req.body.startDate, endDate: req.body.endDate, status: req.body.status || 'Draft', positions: req.body.positions || state.positions.map(p => p.id), liveVisible: true, certified: false, published: false };
  state.elections.push(election);
  audit(`Election created: ${election.name}`, req.user.name);
  res.status(201).json(election);
});
app.put('/api/elections/:id', auth(), (req, res) => {
  const i = state.elections.findIndex(e => e.id === Number(req.params.id));
  if (i < 0) return res.status(404).json({ error: 'Election not found' });
  state.elections[i] = { ...state.elections[i], ...req.body };
  audit(`Election updated: ${state.elections[i].name}`, req.user.name);
  io.emit('election-update', state.elections[i]);
  res.json(state.elections[i]);
});

app.get('/api/election-schedules', auth(), (_req, res) => res.json(state.schedules));
app.put('/api/election-schedules/:stage', auth(), (req, res) => {
  const stage = req.params.stage;
  if (!['registration', 'candidate', 'election'].includes(stage)) return res.status(404).json({ error: 'Unknown election stage' });
  if (stage === 'candidate' && state.schedules.registration.status !== 'Closed') return res.status(409).json({ error: 'Complete and close member registration before candidate registration.' });
  if (stage === 'election' && state.schedules.candidate.status !== 'Closed') return res.status(409).json({ error: 'Complete and close candidate registration before election preparation.' });
  state.schedules[stage] = { ...state.schedules[stage], ...req.body, status: stage === 'election' ? 'Scheduled' : 'Open' };
  audit(`${stage} election schedule saved`, req.user.name);
  io.emit('schedule-update', state.schedules);
  res.json(state.schedules[stage]);
});

app.post('/api/elections/:id/finalize', auth(), (req, res) => {
  const election = state.elections.find(e => e.id === Number(req.params.id));
  if (!election) return res.status(404).json({ error: 'Election not found' });
  election.status = 'Upcoming';
  election.finalized = true;
  election.finalizedAt = now();
  audit(`Election finalized: ${election.name}`, req.user.name);
  res.json(election);
});

app.post('/api/elections/:id/certify', auth(), (req, res) => {
  const election = state.elections.find(e => e.id === Number(req.params.id));
  if (!election) return res.status(404).json({ error: 'Election not found' });
  election.status = 'Certified';
  election.certified = true;
  election.certifiedAt = now();
  audit(`Election results certified: ${election.name}`, req.user.name);
  res.json(election);
});

app.post('/api/elections/:id/publish', auth(), (req, res) => {
  const election = state.elections.find(e => e.id === Number(req.params.id));
  if (!election) return res.status(404).json({ error: 'Election not found' });
  if (!election.certified) return res.status(409).json({ error: 'Results must be certified before publication.' });
  election.status = 'Published';
  election.published = true;
  election.publishedAt = now();
  audit(`Final results published: ${election.name}`, req.user.name);
  io.emit('final-results-published', election);
  res.json(election);
});

app.get('/api/voting/ballot/:electionId', auth(), (req, res) => {
  const election = state.elections.find(e => e.id === Number(req.params.electionId));
  if (!election) return res.status(404).json({ error: 'Election not found' });
  if (election.status !== 'Open') return res.status(409).json({ error: 'Voting is not currently open' });
  const positions = election.positions.map(id => state.positions.find(p => p.id === id)).filter(Boolean).sort((a, b) => a.order - b.order).map(position => ({ ...position, candidates: state.candidates.filter(c => c.positionId === position.id && c.status === 'Approved') }));
  res.json({ election, positions });
});

app.post('/api/voting/submit', auth(), (req, res) => {
  const election = state.elections.find(e => e.id === Number(req.body.electionId));
  if (!election || election.status !== 'Open') return res.status(409).json({ error: 'Voting is not open' });
  if (election.endDate && Date.now() > new Date(election.endDate).getTime()) return res.status(409).json({ error: 'The voting period has closed.' });
  if (election.startDate && Date.now() < new Date(election.startDate).getTime()) return res.status(409).json({ error: 'Voting has not opened yet.' });
  const voterIdentity = req.user.memberId || req.user.id;
  if (state.authorizations.some(a => a.electionId === election.id && a.memberId === voterIdentity && a.consumed)) return res.status(409).json({ error: 'This member has already submitted a ballot' });
  const selections = req.body.selections || {};
  const receipt = `LSA-${crypto.randomBytes(8).toString('hex').toUpper}`;
  const ballot = { id: state.ballots.length + 1, electionId: election.id, memberId: null, selections: selections, receipt, submittedAt: now() };
  state.ballots.push(ballot);
  state.authorizations.push({ electionId: election.id, memberId: voterIdentity, consumed: true, ballotId: ballot.id });
  audit(`Anonymous ballot submitted for ${election.name}`, `Member ${req.user.name}`, 'security');
  io.emit('results-update', { electionId: election.id });
  res.status(201).json({ receipt, message: 'Your ballot was submitted successfully' });
});

function resultData(election) {
  const positionIds = election.positions;
  const validBallots = state.ballots.filter(b => b.electionId === election.id);
  const positions = positionIds.map(id => state.positions.find(p => p.id === id)).filter(Boolean).map(position => {
    const candidates = state.candidates.filter(c => c.positionId === position.id && c.status === 'Approved').map(candidate => {
      const votes = validBallots.filter(b => b.selections[String(position.id)] === candidate.id).length;
      return { ...candidate, votes };
    }).sort((a, b) => b.votes - a.votes);
    const totalVotes = candidates.reduce((sum, c) => sum + c.votes, 0);
    const tied = candidates.length > 1 && candidates[0].votes === candidates[1].votes;
    return { ...position, candidates: candidates.map(c => ({ ...c, percentage: totalVotes ? Number((c.votes / totalVotes * 100).toFixed(1)) : 0 })), totalVotes, margin: candidates.length > 1 ? candidates[0].votes - candidates[1].votes : candidates[0]?.votes || 0, tied };
  });
  const eligible = state.members.filter(m => m.status === 'Approved').length;
  return { election, positions, eligibleVoters: eligible, ballotsSubmitted: validBallots.length, turnout: eligible ? Number((validBallots.length / eligible * 100).toFixed(1)) : 0 };
}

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

app.get('/api/audit', auth(), (_req, res) => res.json(state.audit));
app.get('/api/reports/:type/export', auth(), (req, res) => {
  const format = String(req.query.format || 'csv').toLowerCase();
  const election = state.elections[0] || null;
  const report = {
    type: req.params.type,
    generatedAt: now(),
    election,
    totalMembers: state.members.length,
    totalCandidates: state.candidates.length,
  };
  if (format === 'csv') {
    const csv = [
      'Section,Value',
      `Report,${report.type}`,
      `Generated At,${report.generatedAt}`,
      `Election,${election?.name || ''}`,
      `Total Members,${report.totalMembers}`,
      `Total Candidates,${report.totalCandidates}`,
    ].join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${req.params.type}-report.csv"`);
    return res.send(csv);
  }
  if (format === 'pdf') {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Disposition', `inline; filename="${req.params.type}-report.html"`);
    return res.send(`<!doctype html><html><head><title>${req.params.type} Report</title></head><body><h1>LOFA STUDENTS ASSOCIATION</h1><h2>${req.params.type} Report</h2><p>Election: ${election?.name || ''}</p><p>Generated: ${now()}</p><p>Total members: ${report.totalMembers}</p><p>Total candidates: ${report.totalCandidates}</p></body></html>`);
  }
  res.json(report);
});
app.get('/api/reports/:type', auth(), (req, res) => res.json({ type: req.params.type, generatedAt: now(), election: state.elections[0], totalMembers: state.members.length, totalCandidates: state.candidates.length }));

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
  const registration = state.schedules.registration;
  if (registration.openDate && registration.closeDate) {
    const open = new Date(`${registration.openDate}T${registration.openTime || '00:00'}:00`);
    const close = new Date(`${registration.closeDate}T${registration.closeTime || '23:59'}:00`);
    if (nowMs >= close.getTime() && registration.status !== 'Closed') {
      registration.status = 'Closed';
      audit('Member registration schedule closed automatically');
    } else if (nowMs >= open.getTime() && nowMs < close.getTime() && registration.status !== 'Open') {
      registration.status = 'Open';
      audit('Member registration schedule opened automatically');
    }
  }
  const candidate = state.schedules.candidate;
  if (candidate.openDate && candidate.closeDate) {
    const open = new Date(`${candidate.openDate}T${candidate.openTime || '00:00'}:00`);
    const close = new Date(`${candidate.closeDate}T${candidate.closeTime || '23:59'}:00`);
    if (nowMs >= close.getTime() && candidate.status !== 'Closed') {
      candidate.status = 'Closed';
      audit('Candidate registration schedule closed automatically');
    } else if (nowMs >= open.getTime() && nowMs < close.getTime() && candidate.status !== 'Open') {
      candidate.status = 'Open';
      audit('Candidate registration schedule opened automatically');
    }
  }
  for (const election of state.elections) {
    const open = election.startDate ? new Date(election.startDate) : null;
    const close = election.endDate ? new Date(election.endDate) : null;
    if (open && nowMs >= open.getTime() && election.status === 'Upcoming') {
      election.status = 'Open';
      audit(`Election opened automatically: ${election.name}`);
      io.emit('election-update', election);
    }
    if (close && nowMs >= close.getTime() && ['Open', 'Upcoming'].includes(election.status)) {
      election.status = 'Under Verification';
      audit(`Election closed automatically: ${election.name}`);
      io.emit('election-update', election);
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
