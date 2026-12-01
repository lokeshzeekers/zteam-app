const { DataTypes, Model } = require('sequelize');
const sequelize = require('../config/db');

class GroupMessageReaction extends Model {}
GroupMessageReaction.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  groupMessageId: { type: DataTypes.INTEGER, allowNull: false },
  userId: { type: DataTypes.INTEGER, allowNull: false },
  emoji: { type: DataTypes.STRING(32), allowNull: false },
}, {
  sequelize,
  modelName: 'groupmessagereaction',
  tableName: 'group_message_reactions',
  indexes: [{ unique: true, fields: ['groupMessageId', 'userId'] }],
});

module.exports = GroupMessageReaction;
