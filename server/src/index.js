require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const { Server } = require('socket.io');

const { sequelize } = require('./models');
const { initSockets } = require('./sockets');
const { startMeetingScheduler } = require('./utils/meetingScheduler');
const { runMigrations } = require('./utils/migrate');

const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');
const directoryRoutes = require('./routes/directory');
const connectionRoutes = require('./routes/connections');
const messageRoutes = require('./routes/messages');
const fileRoutes = require('./routes/files');
const groupRoutes = require('./routes/groups');
const meetingRoutes = require('./routes/meetings');
const callRoutes = require('./routes/calls');
const searchRoutes = require('./routes/search');

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: process.env.CLIENT_ORIGIN || '*', credentials: true },
});
app.set('io', io);

app.use(cors({ origin: process.env.CLIENT_ORIGIN || '*', credentials: true }));
app.use(express.json({ limit: '5mb' }));
app.use('/uploads', express.static(path.resolve(process.env.UPLOAD_DIR || './uploads')));

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date() }));

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/directory', directoryRoutes);
app.use('/api/connections', connectionRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/meetings', meetingRoutes);
app.use('/api/calls', callRoutes);
app.use('/api/search', searchRoutes);

initSockets(io);

const PORT = process.env.PORT || 5000;

async function start() {
  await sequelize.authenticate();
  await sequelize.query('PRAGMA journal_mode = WAL;');
    await sequelize.query('PRAGMA synchronous = NORMAL;');
    await sequelize.query('PRAGMA busy_timeout = 5000;');
    await sequelize.sync();
  const { MessageReaction, GroupMessageReaction, PinnedMessage } = require("./models");
  await MessageReaction.sync();
  await GroupMessageReaction.sync();
  await PinnedMessage.sync();
  try { await sequelize.query('ALTER TABLE messages ADD COLUMN replyToId INTEGER;'); } catch (_) {}
  try { await sequelize.query('ALTER TABLE group_messages ADD COLUMN replyToId INTEGER;'); } catch (_) {}
  const { HiddenMessage } = require("./models");
  await HiddenMessage.sync(); // creates tables if they don't exist yet (existing tables/columns are left untouched)
  await runMigrations(); // adds any new columns onto tables that already existed
  server.listen(PORT, () => console.log(`Zteam server listening on port ${PORT}`));
  startMeetingScheduler(io);
}

start().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
