'use strict';
const { Pool, types } = require('pg');
types.setTypeParser(1082, v => v);   // DATE как строка 'YYYY-MM-DD'
types.setTypeParser(1700, v => v);   // NUMERIC как строка
const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgres://remkontekst:remkontekst@localhost:5432/remkontekst' });
module.exports = { pool };
