const { DataTypes, Model } = require('sequelize');
const sequelize = require('../config/db');

class HiddenMessage extends Model {}
HiddenMessage.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  userId: { type: DataTypes.INTEGER, allowNull: false },
  scopeType: { type: DataTypes.ENUM('dm', 'group'), allowNull: false },
  messageId: { type: DataTypes.INTEGER, allowNull: false },
}, {
  sequelize,
  modelName: 'hiddenmessage',
  tableName: 'hidden_messages',
  indexes: [{ unique: true, fields: ['userId', 'scopeType', 'messageId'] }],
});

module.exports = HiddenMessage;
