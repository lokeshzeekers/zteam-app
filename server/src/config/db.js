const path = require('path');
const { Sequelize } = require('sequelize');
require('dotenv').config();

const storage = process.env.DB_STORAGE || './data/zteam.sqlite';

const sequelize = new Sequelize({
  dialect: 'sqlite',
  storage: path.resolve(storage),
  logging: false,
  pool: {
    max: 1,
    min: 1,
    acquire: 30000,
    idle: 10000,
    afterCreate: (conn, done) => {
      conn.run('PRAGMA journal_mode = WAL;', () => {
        conn.run('PRAGMA synchronous = NORMAL;', () => {
          conn.run('PRAGMA busy_timeout = 10000;', (err) => done(err, conn));
        });
      });
    },
  },
  retry: {
    match: [/SQLITE_BUSY/],
    max: 5,
  },
});

sequelize.connectionManager.afterConnect = async (conn) => {
  const runPragma = (sql) => new Promise((resolve, reject) => {
    conn.run(sql, (err) => (err ? reject(err) : resolve()));
  });
  await runPragma('PRAGMA journal_mode = WAL;');
  await runPragma('PRAGMA synchronous = NORMAL;');
  await runPragma('PRAGMA busy_timeout = 10000;');
};

module.exports = sequelize;
