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
import mongoose from 'mongoose';
import { nanoid } from 'nanoid';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Ensure data directory exists
const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

// Data layer: prefer MongoDB if MONGODB_URI is set; otherwise LowDB JSON
let db, UserModel, useMongo = false;
if (process.env.MONGODB_URI) {
  try {
    await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB || 'ke_campus_chat' });
    const userSchema = new mongoose.Schema({
      email: { type: String, unique: true, required: true },
      password_hash: { type: String, required: true },
      first_name: String,
      university: String,
      created_at: { type: Date, default: Date.now }
    });
    UserModel = mongoose.model('User', userSchema);
    useMongo = true;
  } catch (e) {
    console.error('MongoDB connection failed, falling back to file DB');
  }
}
if (!useMongo) {
  const dbFile = path.join(dataDir, 'db.json');
  const adapter = new JSONFile(dbFile);
  db = new Low(adapter, { users: [] });
  await db.read();
  db.data ||= { users: [] };
}

// Simple user store abstraction
const Users = {
  async findByEmail(email) {
    if (useMongo) return await UserModel.findOne({ email });
    return (db.data.users || []).find(u => u.email === email) || null;
  },
  async create(user) {
    if (useMongo) return await UserModel.create(user);
    db.data.users.push(user);
    await db.write();
    return user;
  }
};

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

// ICE servers (STUN/TURN) configuration
function buildIceServers() {
  const ice = [];
  const defaultStuns = [
    'stun:stun.l.google.com:19302',
    'stun:global.stun.twilio.com:3478?transport=udp'
  ];
  const extraStuns = (process.env.ICE_STUNS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  [...defaultStuns, ...extraStuns].forEach(url => ice.push({ urls: url }));

  const turnUrl = process.env.TURN_URL; // e.g., turn:your.turn.server:3478
  const turnUser = process.env.TURN_USERNAME;
  const turnCred = process.env.TURN_CREDENTIAL;
  if (turnUrl && turnUser && turnCred) {
    ice.push({ urls: turnUrl, username: turnUser, credential: turnCred });
  }
  return ice;
}

app.get('/ice-config', (req, res) => {
  res.json({ iceServers: buildIceServers() });
});

// Kenyan universities list (sample, extendable)
const kenyanUniversities = [
  'University of Nairobi',
  'Kenyatta University',
  'Moi University',
  'Jomo Kenyatta University of Agriculture and Technology',
  'Egerton University',
  'Maseno University',
  'Masinde Muliro University of Science and Technology',
  'Dedan Kimathi University of Technology',
  'Technical University of Kenya',
  'University of Eldoret',
  'Chuka University',
  'Meru University of Science and Technology',
  'Pwani University',
  'Kisii University',
  'South Eastern Kenya University',
  'Kaimosi Friends University',
  'Murang’a University of Technology',
  'Kibabii University',
  'Rongo University',
  'Garissa University'
];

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
  res.render('register', { error: null, universities: kenyanUniversities });
});

app.post('/register', async (req, res) => {
  const { email, password, first_name, university } = req.body;
  if (!email || !password || !first_name || !university) {
    return res.render('register', { error: 'All fields are required.', universities: kenyanUniversities });
  }
  if (!kenyanUniversities.includes(university)) {
    return res.render('register', { error: 'Please select a valid university from the list.', universities: kenyanUniversities });
  }
  try {
    const existing = await Users.findByEmail(email.toLowerCase());
    if (existing) return res.render('register', { error: 'Email already registered.', universities: kenyanUniversities });
    const password_hash = bcrypt.hashSync(password, 10);
    const user = await Users.create({
      id: useMongo ? undefined : nanoid(),
      email: email.toLowerCase(),
      password_hash,
      first_name: first_name.trim(),
      university: university.trim(),
      created_at: useMongo ? undefined : new Date().toISOString()
    });
    const uid = useMongo ? String(user._id) : user.id;
    req.session.user = { id: uid, email: user.email, first_name: user.first_name, university: user.university };
    res.redirect('/dashboard');
  } catch (e) {
    res.render('register', { error: 'Registration failed.', universities: kenyanUniversities });
  }
});

app.get('/login', (req, res) => {
  if (req.session.user) return res.redirect('/dashboard');
  res.render('login', { error: null });
});

app.post('/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.render('login', { error: 'Email and password required.' });
  const user = await Users.findByEmail(email.toLowerCase());
  if (!user) return res.render('login', { error: 'Invalid credentials.' });
  const ok = bcrypt.compareSync(password, user.password_hash);
  if (!ok) return res.render('login', { error: 'Invalid credentials.' });
  const uid = useMongo ? String(user._id) : user.id;
  req.session.user = { id: uid, email: user.email, first_name: user.first_name, university: user.university };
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
// Media states: roomSlug -> Map(socketId -> { video: boolean, audio: boolean })
const mediaStates = new Map();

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
    // Send current media states snapshot to newcomer
    socket.emit('media-states', getMediaStates(roomSlug));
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

  // Media state updates from client
  socket.on('media-state', ({ video, audio }) => {
    if (!currentRoom) return;
    setMediaState(currentRoom, socket.id, { video: !!video, audio: !!audio });
    socket.to(currentRoom).emit('media-state', { id: socket.id, video: !!video, audio: !!audio });
  });

  // WebRTC signaling for 1:1 calls within a room
  socket.on('call-user', ({ targetId }) => {
    if (!currentRoom) return;
    io.to(targetId).emit('incoming-call', { fromId: socket.id, fromName: displayName });
  });
  socket.on('webrtc-offer', ({ targetId, sdp }) => {
    io.to(targetId).emit('webrtc-offer', { fromId: socket.id, sdp });
  });
  socket.on('webrtc-answer', ({ targetId, sdp }) => {
    io.to(targetId).emit('webrtc-answer', { fromId: socket.id, sdp });
  });
  socket.on('webrtc-ice-candidate', ({ targetId, candidate }) => {
    io.to(targetId).emit('webrtc-ice-candidate', { fromId: socket.id, candidate });
  });

  socket.on('disconnect', () => {
    if (currentRoom) {
      removePresence(currentRoom, socket.id);
      clearMediaState(currentRoom, socket.id);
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
  const m = presence.get(roomSlug) || new Map();
  return Array.from(m.entries()).map(([id, name]) => ({ id, name }));
}

function setMediaState(roomSlug, socketId, state) {
  if (!mediaStates.has(roomSlug)) mediaStates.set(roomSlug, new Map());
  mediaStates.get(roomSlug).set(socketId, { video: !!state.video, audio: !!state.audio });
}
function clearMediaState(roomSlug, socketId) {
  const m = mediaStates.get(roomSlug);
  if (!m) return;
  m.delete(socketId);
  if (m.size === 0) mediaStates.delete(roomSlug);
}
function getMediaStates(roomSlug) {
  const m = mediaStates.get(roomSlug) || new Map();
  const obj = {};
  for (const [id, st] of m.entries()) obj[id] = st;
  return obj;
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
