const { DataTypes, Model } = require('sequelize');
const sequelize = require('../config/db');

class PinnedMessage extends Model {}
PinnedMessage.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  scopeType: { type: DataTypes.ENUM('dm', 'group'), allowNull: false },
  scopeKey: { type: DataTypes.STRING(64), allowNull: false, unique: true }, // "dm:<minId>:<maxId>" or "group:<groupId>"
  messageId: { type: DataTypes.INTEGER, allowNull: false },
  pinnedBy: { type: DataTypes.INTEGER, allowNull: false },
}, { sequelize, modelName: 'pinnedmessage', tableName: 'pinned_messages' });

module.exports = PinnedMessage;
