import fs from 'fs';
import path from 'path';
import { pool } from '../config/db';

const schemaSql = fs.readFileSync(path.resolve(__dirname, '../db/schema.sql'), 'utf-8');
const seedSql = fs.readFileSync(path.resolve(__dirname, '../db/seed.sql'), 'utf-8');

async function runSql(sql: string): Promise<void> {
  const statements = sql.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
  for (const stmt of statements) {
    await pool.query(stmt);
  }
}

async function main() {
  try {
    console.log('[setup-db] applying schema');
    await runSql(schemaSql);
    console.log('[setup-db] applying seed data');
    await runSql(seedSql);
    console.log('[setup-db] done');
    process.exit(0);
  } catch (err) {
    console.error('[setup-db] failed', err);
    process.exit(1);
  }
}

main();
