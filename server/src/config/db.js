const path = require('path');
const { Sequelize } = require('sequelize');
require('dotenv').config();

const storage = process.env.DB_STORAGE || './data/zteam.sqlite';

// SQLite by default = zero external DB setup, single file, easy backups.
// To move to MySQL/Postgres on Hostinger later, swap this block for:
// new Sequelize(process.env.DB_NAME, process.env.DB_USER, process.env.DB_PASS, {
//   host: process.env.DB_HOST, dialect: 'mysql' // or 'postgres'
// });
const sequelize = new Sequelize({
  dialect: 'sqlite',
  storage: path.resolve(storage),
  logging: false,
  retry: {
    match: [/SQLITE_BUSY/],
    max: 5,
  },
  hooks: {
    afterConnect: async (conn) => {
      const runPragma = (sql) => new Promise((resolve, reject) => {
        conn.run(sql, (err) => (err ? reject(err) : resolve()));
      });
      await runPragma('PRAGMA journal_mode = WAL;');
      await runPragma('PRAGMA synchronous = NORMAL;');
      await runPragma('PRAGMA busy_timeout = 5000;');
    },
  },
});

module.exports = sequelize;
