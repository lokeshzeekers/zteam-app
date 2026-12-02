const router = require('express').Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const jwt = require('jsonwebtoken');
const { requireAuth } = require('../middleware/auth');
const { uploadFile, createDownloadLink } = require('../controllers/fileController');

const uploadDir = path.resolve(process.env.UPLOAD_DIR || './uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB — internal ~20-person team, generous but bounded

// Simple, deliberately not exhaustive: block the extensions that can
// actually execute code on a teammate's machine. Everything else (docs,
// PDFs, images, spreadsheets, zips, etc.) keeps working exactly as before.
// No antivirus/scanning — just an extension check, per the brief.
const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.msi', '.ps1', '.scr', '.vbs', '.vbe',
  '.js', '.jse', '.wsf', '.wsh', '.com', '.jar', '.app', '.gadget',
  '.sh', '.bash', '.apk', '.cpl', '.hta', '.reg',
]);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, `${unique}${path.extname(file.originalname)}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (BLOCKED_EXTENSIONS.has(ext)) {
      return cb(new Error(`For security, "${ext}" files can't be shared here.`));
    }
    cb(null, true);
  },
});

// Turn multer's errors (file too large, blocked extension) into the same
// clean { error } JSON shape every other endpoint already uses, instead of
// letting them fall through as an unhandled exception / raw stack trace.
function handleUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'That file is larger than the 100MB limit.' });
    }
    if (err) {
      const msg = /unexpected end of form/i.test(err.message || '')
        ? 'Upload was interrupted before finishing. Please try sending the file again.'
        : (err.message || 'Could not upload that file.');
      return res.status(400).json({ error: msg });
    }
    next();
  });
}

const avatarDir = path.join(uploadDir, 'avatars');
if (!fs.existsSync(avatarDir)) fs.mkdirSync(avatarDir, { recursive: true });

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, avatarDir),
    filename: (req, file, cb) => {
      const extMap = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
      const ext = extMap[file.mimetype] || '.jpg';
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_IMAGE_MIMES.has(file.mimetype)) {
      return cb(new Error('Please choose a JPG, PNG, WebP, or GIF image.'));
    }
    cb(null, true);
  },
});

router.post('/avatar', requireAuth, (req, res) => {
  avatarUpload.single('avatar')(req, res, (err) => {
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Profile image must be under 5MB.' });
    }
    if (err) return res.status(400).json({ error: err.message || 'Could not upload profile image.' });
    if (!req.file) return res.status(400).json({ error: 'No image uploaded.' });
    res.status(201).json({ avatarUrl: `/api/files/avatar/${req.file.filename}` });
  });
});

router.get('/avatar/:filename', (req, res) => {
  const { filename } = req.params;
  if (!filename || path.basename(filename) !== filename || filename.startsWith('.')) {
    return res.status(400).json({ error: 'Invalid file name' });
  }
  const full = path.join(avatarDir, filename);
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'Avatar not found' });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(full, { dotfiles: 'deny' });
});

router.post('/upload', requireAuth, handleUpload, uploadFile);
router.post('/:filename/download-link', requireAuth, createDownloadLink);

// Short-lived signed URL download for Android WebView / mobile DownloadManager
// (which cannot send Authorization headers or save blob: URLs).
router.get('/download/:filename', (req, res) => {
  const { filename } = req.params;
  const token = req.query.token;
  if (!filename || path.basename(filename) !== filename || filename.startsWith('.')) {
    return res.status(400).json({ error: 'Invalid file name' });
  }
  if (!token || typeof token !== 'string') {
    return res.status(401).json({ error: 'Missing download token' });
  }
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Download link expired. Please tap Download again.' });
  }
  if (payload.purpose !== 'file-download' || payload.file !== filename) {
    return res.status(403).json({ error: 'Invalid download token' });
  }
  const full = path.join(uploadDir, filename);
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'File not found' });

  const safeDownloadName = String(payload.name || filename).replace(/["\r\n]/g, '_');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  res.setHeader('Cache-Control', 'private, no-store');
  res.download(full, safeDownloadName, { dotfiles: 'deny' });
});

// Authenticated file fetch. The client reads this with its Bearer token and
// turns the response into a blob for preview/download, so it works the same
// in the browser, behind a reverse proxy that only forwards /api, and inside
// Electron (where a relative /uploads/... URL would not resolve at all).
router.get('/:filename', requireAuth, (req, res) => {
  const { filename } = req.params;
  if (!filename || path.basename(filename) !== filename || filename.startsWith('.')) {
    return res.status(400).json({ error: 'Invalid file name' });
  }
  const full = path.join(uploadDir, filename);
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'File not found' });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(full, { dotfiles: 'deny' });
});

module.exports = router;
