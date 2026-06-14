require('dotenv').config();

const crypto = require('crypto');
const path = require('path');
const http = require('http');
const express = require('express');
const cookieParser = require('cookie-parser');
const { Server } = require('socket.io');
const { parse } = require('csv-parse/sync');
const multer = require('multer');
const QRCode = require('qrcode');

const { game } = require('./game');

const PORT = Number(process.env.PORT) || 3016;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const IS_DEV = process.env.NODE_ENV !== 'production';
const PUBLIC_URL = process.env.PUBLIC_URL || '';

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const upload = multer({ storage: multer.memoryStorage() });

const adminSessions = new Map();
const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;

function createAdminSession() {
  const token = crypto.randomBytes(32).toString('hex');
  adminSessions.set(token, Date.now() + ADMIN_SESSION_MS);
  return token;
}

function isValidAdminToken(token) {
  if (!token) return false;
  const expiresAt = adminSessions.get(token);
  if (!expiresAt || Date.now() > expiresAt) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}

function isAdminAuthorized({ password, token } = {}) {
  if (IS_DEV && !ADMIN_PASSWORD) return true;
  if (isValidAdminToken(token)) return true;
  return String(password || '') === ADMIN_PASSWORD;
}

function adminAuth(req, res, next) {
  const token = req.headers['x-admin-token'] || '';
  const password = req.headers['x-admin-password'] || req.body?.password || '';
  if (isAdminAuthorized({ password, token })) return next();
  return res.status(401).json({ error: 'Fel lösenord.' });
}

app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

function getPublicBaseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL.replace(/\/$/, '');
  const host = req.headers['x-forwarded-host'] || req.get('host');
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  return `${proto}://${host}`;
}

// ——— Admin API ———

app.get('/api/admin/check', (req, res) => {
  const needsPassword = !(IS_DEV && !ADMIN_PASSWORD);
  res.json({ needsPassword, ok: !needsPassword });
});

app.post('/api/admin/auth', (req, res) => {
  if (IS_DEV && !ADMIN_PASSWORD) return res.json({ ok: true, token: createAdminSession() });
  if (req.body?.password === ADMIN_PASSWORD) {
    return res.json({ ok: true, token: createAdminSession() });
  }
  return res.status(401).json({ error: 'Fel lösenord.' });
});

app.get('/api/admin/state', adminAuth, (req, res) => {
  res.json({
    settings: game.getSettings(),
    questions: game.getQuestions(),
    game: game.getPublicState('admin'),
  });
});

app.post('/api/admin/settings', adminAuth, (req, res) => {
  game.updateSettings(req.body);
  broadcastAll();
  res.json({ settings: game.getSettings() });
});

app.post('/api/admin/questions', adminAuth, (req, res) => {
  game.setQuestions(req.body.questions || []);
  broadcastAll();
  res.json({ questions: game.getQuestions() });
});

app.post('/api/admin/questions/import-csv', adminAuth, upload.single('file'), (req, res) => {
  try {
    const text = (req.file?.buffer || Buffer.from('')).toString('utf8');
    const records = parse(text, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    });
    const questions = records.map((row) => {
      const textCol = row.fråga || row.fraga || row.question || row.text || '';
      const a = row.A || row.a || row.alt1 || '';
      const b = row.B || row.b || row.alt2 || '';
      const c = row.C || row.c || row.alt3 || '';
      const d = row.D || row.d || row.alt4 || '';
      const correctRaw = row.rätt || row.ratt || row.correct || row.svar || 'A';
      const correctMap = { A: 0, B: 1, C: 2, D: 3, a: 0, b: 1, c: 2, d: 3 };
      const correct = correctMap[String(correctRaw).trim()] ?? Number(correctRaw) ?? 0;
      const points = Number(row.poäng || row.poang || row.points || game.getSettings().defaultPoints);
      return {
        text: textCol,
        options: [a, b, c, d],
        correct: Math.min(3, Math.max(0, correct)),
        points,
      };
    });
    const merged = [...game.getQuestions(), ...questions];
    game.setQuestions(merged);
    broadcastAll();
    res.json({ imported: questions.length, questions: game.getQuestions() });
  } catch (e) {
    res.status(400).json({ error: 'Kunde inte läsa CSV: ' + e.message });
  }
});

app.post('/api/admin/start-competition', adminAuth, (req, res) => {
  const r = game.startCompetition();
  if (r.error) return res.status(400).json(r);
  broadcastAll();
  res.json({ ok: true, game: game.getPublicState('admin') });
});

app.post('/api/admin/next-question', adminAuth, (req, res) => {
  if (game.phase === 'question') game.lockQuestion();
  const r = game.nextQuestion();
  if (r.error) return res.status(400).json(r);
  startQuestionTimer();
  broadcastAll();
  res.json({ ok: true, game: game.getPublicState('admin') });
});

app.post('/api/admin/lock-question', adminAuth, (req, res) => {
  game.lockQuestion();
  stopQuestionTimer();
  broadcastAll();
  res.json({ ok: true });
});

app.post('/api/admin/finish', adminAuth, (req, res) => {
  const lb = game.finishCompetition();
  stopQuestionTimer();
  broadcastAll();
  broadcastResults(lb);
  res.json({ ok: true, ...lb });
});

app.get('/api/public/results', (req, res) => {
  if (game.phase !== 'finished') {
    return res.status(404).json({ error: 'Tävlingen är inte avslutad.' });
  }
  res.json(game.computeLeaderboard());
});

app.post('/api/admin/reset', adminAuth, (req, res) => {
  game.resetAll();
  stopQuestionTimer();
  broadcastAll();
  res.json({ ok: true });
});

app.get('/api/play-url', (req, res) => {
  res.json({ url: getPublicBaseUrl(req) });
});

app.get('/api/qr.png', async (req, res) => {
  try {
    const url = getPublicBaseUrl(req);
    const buffer = await QRCode.toBuffer(url, { width: 320, margin: 1, type: 'png' });
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'no-store');
    res.send(buffer);
  } catch (e) {
    res.status(500).json({ error: 'Kunde inte skapa QR-kod.' });
  }
});

// ——— Participant API ———

const PARTICIPANT_COOKIE = 'vvb_pid';

app.post('/api/participant/join', (req, res) => {
  const { name } = req.body;
  const existingId = req.cookies[PARTICIPANT_COOKIE];
  const r = existingId ? game.reconnectParticipant(existingId, name) : game.registerParticipant(name);
  if (r.error) return res.status(400).json(r);
  res.cookie(PARTICIPANT_COOKIE, r.participant.id, {
    httpOnly: true,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    sameSite: 'lax',
    path: '/',
  });
  res.json({
    participant: r.participant,
    state: game.getParticipantState(r.participant.id),
  });
  broadcastAll();
});

app.get('/api/participant/me', (req, res) => {
  const id = req.cookies[PARTICIPANT_COOKIE];
  if (!id || !game.participants.has(id)) {
    return res.status(401).json({ error: 'Inte inloggad.' });
  }
  const p = game.participants.get(id);
  res.json({
    participant: { id: p.id, name: p.name },
    state: game.getParticipantState(id),
  });
});

app.post('/api/participant/resume', (req, res) => {
  const { id, name } = req.body || {};
  if (!id || !name || !game.participants.has(id)) {
    return res.status(401).json({ error: 'Kunde inte återuppta sessionen.' });
  }
  const p = game.participants.get(id);
  if (p.name.trim().toLowerCase() !== String(name).trim().toLowerCase()) {
    return res.status(401).json({ error: 'Kunde inte återuppta sessionen.' });
  }
  res.cookie(PARTICIPANT_COOKIE, id, {
    httpOnly: true,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    sameSite: 'lax',
    path: '/',
  });
  res.json({
    participant: { id: p.id, name: p.name },
    state: game.getParticipantState(id),
  });
});

// ——— Pages ———

const playPage = path.join(__dirname, '..', 'public', 'spela', 'index.html');

app.get('/favicon.ico', (_, res) => res.redirect(301, '/images/favicon.svg'));

app.get('/', (_, res) => res.sendFile(playPage));
app.get('/spela', (_, res) => res.redirect('/'));
app.get('/admin', (_, res) => res.sendFile(path.join(__dirname, '..', 'public', 'admin', 'index.html')));
app.get('/spectator', (_, res) => res.sendFile(path.join(__dirname, '..', 'public', 'spectator', 'index.html')));

// ——— Socket.io ———

let timerInterval = null;

function stopQuestionTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function startQuestionTimer() {
  stopQuestionTimer();
  timerInterval = setInterval(() => {
    if (game.phase === 'question' && game.getTimeRemainingMs() <= 0) {
      game.lockQuestion();
      stopQuestionTimer();
    }
    broadcastAll();
  }, 100);
}

function broadcastResults(lb) {
  io.to('spectator').emit('results', lb);
  io.to('admin').emit('results', lb);
}

function broadcastAll() {
  io.to('admin').emit('state', {
    settings: game.getSettings(),
    questions: game.getQuestions(),
    game: game.getPublicState('admin'),
  });
  const specState = game.getPublicState('spectator');
  io.to('spectator').emit('state', specState);
  if (game.phase === 'finished') {
    broadcastResults(game.computeLeaderboard());
  }
  for (const p of game.participants.values()) {
    if (p.socketId) {
      io.to(p.socketId).emit('state', game.getParticipantState(p.id));
    }
  }
}

io.on('connection', (socket) => {
  socket.on('join', (payload) => {
    const role = payload?.role;
    if (role === 'admin') {
      if (!isAdminAuthorized({ password: payload?.password, token: payload?.token })) {
        socket.emit('auth-error', { error: 'Fel lösenord.' });
        return;
      }
      socket.join('admin');
      socket.emit('state', {
        settings: game.getSettings(),
        questions: game.getQuestions(),
        game: game.getPublicState('admin'),
      });
      return;
    }
    if (role === 'spectator') {
      socket.join('spectator');
      socket.emit('state', game.getPublicState('spectator'));
      return;
    }
    if (role === 'participant') {
      const id = payload.participantId;
      if (!id || !game.participants.has(id)) {
        socket.emit('session-invalid', { message: 'Ogiltig session. Anslut igen.' });
        return;
      }
      game.setParticipantSocket(id, socket.id);
      socket.data.participantId = id;
      socket.emit('state', game.getParticipantState(id));
      return;
    }
  });

  socket.on('answer', (payload) => {
    const id = socket.data.participantId;
    if (!id) return;
    const r = game.submitAnswer(id, Number(payload?.choice));
    if (r.error) {
      socket.emit('answer-error', { error: r.error });
      socket.emit('state', game.getParticipantState(id));
      return;
    }
    broadcastAll();
  });

  socket.on('disconnect', () => {
    game.removeParticipantSocket(socket.id);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Vem vill bli miljonär körs på port ${PORT}`);
  console.log(`  Admin:      http://localhost:${PORT}/admin`);
  console.log(`  Spectator:  http://localhost:${PORT}/spectator`);
  console.log(`  Deltagare:  http://localhost:${PORT}/`);
});
