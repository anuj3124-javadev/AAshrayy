import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { env, validateEnv } from '../config/env.js';
import { ensureDatabaseExists } from './pool.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(__dirname, 'migrations');

async function executeMigrationFallback(conn, sql, dbName) {
  const cleaned = sql
    .replace(/DROP PROCEDURE IF EXISTS\s+`?\w+`?\s*;/gi, '')
    .replace(/CREATE PROCEDURE\s+`?\w+`?[\s\S]*?END\s*;/gi, '');

  const callPattern = /CALL\s+aashray_add_(?:column|col_v4)\(\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'((?:[^']|'')+)'\s*\)\s*;/gi;
  const statements = [];
  let cursor = 0;

  for (const match of cleaned.matchAll(callPattern)) {
    const before = cleaned.slice(cursor, match.index).trim();
    if (before) statements.push({ type: 'sql', sql: before });
    statements.push({
      type: 'add_col',
      table: match[1],
      column: match[2],
      definition: match[3].replace(/''/g, "'"),
    });
    cursor = match.index + match[0].length;
  }

  const tail = cleaned.slice(cursor).trim();
  if (tail) statements.push({ type: 'sql', sql: tail });

  for (const step of statements) {
    if (step.type === 'sql') {
      await conn.query(step.sql);
    } else {
      const [cols] = await conn.execute(
        `SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
        [dbName, step.table, step.column]
      );
      if (!cols.length) {
        await conn.query(`ALTER TABLE \`${step.table}\` ADD COLUMN \`${step.column}\` ${step.definition}`);
      }
    }
  }
}

export async function runMigrations() {
  validateEnv();
  await ensureDatabaseExists();

  const conn = await mysql.createConnection({
    host: env.db.host,
    port: env.db.port,
    user: env.db.user,
    password: env.db.password,
    database: env.db.name,
    ...(env.db.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
    multipleStatements: true,
  });

  try {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        filename VARCHAR(255) NOT NULL UNIQUE,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    const [appliedRows] = await conn.query('SELECT filename FROM schema_migrations');
    const applied = new Set(appliedRows.map((r) => r.filename));

    const files = (await fs.readdir(migrationsDir))
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      try {
        await conn.query(sql);
      } catch (err) {
        if (/CREATE PROCEDURE/i.test(sql)) {
          await executeMigrationFallback(conn, sql, env.db.name);
        } else {
          throw err;
        }
      }
      await conn.query('INSERT INTO schema_migrations (filename) VALUES (?)', [file]);
      console.log(`[migrate] Applied ${file}`);
    }
    console.log('[migrate] All migrations up to date.');
  } finally {
    await conn.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runMigrations()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[migrate] Failed:', err.message);
      process.exit(1);
    });
}
