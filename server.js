import path from 'path';
import fs from 'fs';
import express from 'express';
import session from 'express-session';
import { fileURLToPath } from 'url';
import { Server as SocketIOServer } from 'socket.io';
import http from 'http';
import bcrypt from 'bcryptjs';
import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';
import { nanoid } from 'nanoid';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Ensure data directory exists
const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

// LowDB JSON database
const dbFile = path.join(dataDir, 'db.json');
const adapter = new JSONFile(dbFile);
const db = new Low(adapter, { users: [] });
await db.read();
db.data ||= { users: [] };

// Predefined sections and courses
const sections = [
  { slug: 'fun', name: 'Fun' },
  { slug: 'sex', name: 'Sex' },
  { slug: 'hookups', name: 'Hookups' },
  { slug: 'politics', name: 'Politics' }
];

const courses = [
  'Computer Science',
  'Business',
  'Medicine',
  'Law',
  'Engineering',
  'Education',
  'Agriculture',
  'Journalism',
  'Information Technology',
  'Economics'
];

const studyRooms = courses.map(c => ({ slug: `studies-${slugify(c)}`, name: `Studies - ${c}` }));
const allRooms = [...sections, ...studyRooms];

function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || 'change-this-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 24 * 7 }
});
app.use(sessionMiddleware);

// Share session with Socket.IO
io.engine.use((req, res, next) => {
  sessionMiddleware(req, {}, next);
});

function requireAuth(req, res, next) {
  if (!req.session.user) return res.redirect('/login');
  next();
}

app.get('/', (req, res) => {
  if (req.session.user) return res.redirect('/dashboard');
  res.redirect('/login');
});

app.get('/register', (req, res) => {
  if (req.session.user) return res.redirect('/dashboard');
  res.render('register', { error: null });
});

app.post('/register', async (req, res) => {
  const { email, password, first_name, university } = req.body;
  if (!email || !password || !first_name || !university) {
    return res.render('register', { error: 'All fields are required.' });
  }
  try {
    const users = db.data.users;
    const exists = users.find(u => u.email === email.toLowerCase());
    if (exists) return res.render('register', { error: 'Email already registered.' });
    const password_hash = bcrypt.hashSync(password, 10);
    const user = {
      id: nanoid(),
      email: email.toLowerCase(),
      password_hash,
      first_name: first_name.trim(),
      university: university.trim(),
      created_at: new Date().toISOString()
    };
    users.push(user);
    await db.write();
    req.session.user = { id: user.id, email: user.email, first_name: user.first_name, university: user.university };
    res.redirect('/dashboard');
  } catch (e) {
    res.render('register', { error: 'Registration failed.' });
  }
});

app.get('/login', (req, res) => {
  if (req.session.user) return res.redirect('/dashboard');
  res.render('login', { error: null });
});

app.post('/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.render('login', { error: 'Email and password required.' });
  const user = db.data.users.find(u => u.email === email.toLowerCase());
  if (!user) return res.render('login', { error: 'Invalid credentials.' });
  const ok = bcrypt.compareSync(password, user.password_hash);
  if (!ok) return res.render('login', { error: 'Invalid credentials.' });
  req.session.user = { id: user.id, email: user.email, first_name: user.first_name, university: user.university };
  res.redirect('/dashboard');
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/login');
  });
});

app.get('/dashboard', requireAuth, (req, res) => {
  res.render('dashboard', { user: req.session.user, rooms: allRooms });
});

app.get('/room/:slug', requireAuth, (req, res) => {
  const room = allRooms.find(r => r.slug === req.params.slug);
  if (!room) return res.status(404).send('Room not found');
  res.render('room', { user: req.session.user, room });
});

// Presence tracking: roomSlug -> Map(socketId -> displayName)
const presence = new Map();

io.on('connection', (socket) => {
  const sess = socket.request && socket.request.session;
  if (!sess || !sess.user) {
    socket.disconnect(true);
    return;
  }
  let currentRoom = null;
  let displayName = `${sess.user.first_name} (${sess.user.university})`;

  socket.on('joinRoom', ({ roomSlug }) => {
    const room = allRooms.find(r => r.slug === roomSlug);
    if (!room) return;
    if (currentRoom) {
      socket.leave(currentRoom);
      removePresence(currentRoom, socket.id);
    }
    currentRoom = roomSlug;
    socket.join(roomSlug);
    addPresence(roomSlug, socket.id, displayName);
    io.to(roomSlug).emit('presence', getPresenceList(roomSlug));
  });

  socket.on('chatMessage', ({ roomSlug, text }) => {
    if (!roomSlug || roomSlug !== currentRoom) return;
    const msg = {
      text: String(text || '').slice(0, 1000),
      user: displayName,
      ts: Date.now()
    };
    io.to(roomSlug).emit('chatMessage', msg);
  });

  socket.on('disconnect', () => {
    if (currentRoom) {
      removePresence(currentRoom, socket.id);
      io.to(currentRoom).emit('presence', getPresenceList(currentRoom));
    }
  });
});

function addPresence(roomSlug, socketId, name) {
  if (!presence.has(roomSlug)) presence.set(roomSlug, new Map());
  presence.get(roomSlug).set(socketId, name);
}
function removePresence(roomSlug, socketId) {
  const m = presence.get(roomSlug);
  if (!m) return;
  m.delete(socketId);
  if (m.size === 0) presence.delete(roomSlug);
}
function getPresenceList(roomSlug) {
  return Array.from((presence.get(roomSlug) || new Map()).values()).sort();
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
