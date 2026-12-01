const { DataTypes, Model } = require('sequelize');
const sequelize = require('../config/db');

class MessageReaction extends Model {}
MessageReaction.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  messageId: { type: DataTypes.INTEGER, allowNull: false },
  userId: { type: DataTypes.INTEGER, allowNull: false },
  emoji: { type: DataTypes.STRING(32), allowNull: false },
}, {
  sequelize,
  modelName: 'messagereaction',
  tableName: 'message_reactions',
  indexes: [{ unique: true, fields: ['messageId', 'userId'] }],
});

module.exports = MessageReaction;
