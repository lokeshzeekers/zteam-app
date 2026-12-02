const fs = require('fs');
const path = require('path');
const { Message, GroupMessage, User, Group } = require('../models');

const uploadDir = path.resolve(process.env.UPLOAD_DIR || './uploads');

// Unlinks a local /uploads/<filename> file if no remaining Message, GroupMessage,
// User avatar, or Group avatar still references it.
async function unlinkUploadIfUnused(fileUrl) {
  if (!fileUrl || typeof fileUrl !== 'string' || !fileUrl.startsWith('/uploads/')) return;
  const filename = path.basename(fileUrl);
  if (!filename || filename.startsWith('.')) return;

  const [dmRef, grpRef, userRef, groupAvatarRef] = await Promise.all([
    Message.count({ where: { fileUrl } }),
    GroupMessage.count({ where: { fileUrl } }),
    User.count({ where: { avatarUrl: fileUrl } }),
    Group.count({ where: { avatarUrl: fileUrl } }),
  ]);
  if (dmRef > 0 || grpRef > 0 || userRef > 0 || groupAvatarRef > 0) return;

  const fullPath = path.join(uploadDir, filename);
  if (!fullPath.startsWith(uploadDir + path.sep)) return;
  try {
    await fs.promises.unlink(fullPath);
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[fileCleanup] unlink error:', err.message);
  }
}

module.exports = { unlinkUploadIfUnused };
