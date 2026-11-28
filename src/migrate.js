import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

/** Aplica, em ordem, os arquivos .sql de migrations/ que ainda não foram aplicados. Devolve os nomes aplicados. */
export async function migrate(pool, dir = DIR) {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (nome text PRIMARY KEY, aplicada_em timestamptz NOT NULL DEFAULT now())');
  const { rows } = await pool.query('SELECT nome FROM schema_migrations');
  const done = new Set(rows.map((r) => r.nome));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const applied = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(path.join(dir, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (nome) VALUES ($1)', [file]);
      await client.query('COMMIT');
      applied.push(file);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Falha na migração ${file}: ${err.message}`);
    } finally {
      client.release();
    }
  }
  return applied;
}

const nomeSql = (nome) => `"${nome.replaceAll('"', '""')}"`;

/**
 * Apaga todas as views e tabelas do esquema atual, inclusive o controle de migrações (como o db:wipe do Laravel).
 * Devolve os nomes das tabelas apagadas.
 */
export async function wipe(pool) {
  const { rows: views } = await pool.query('SELECT table_name AS nome FROM information_schema.views WHERE table_schema = current_schema()');
  if (views.length) await pool.query(`DROP VIEW IF EXISTS ${views.map((v) => nomeSql(v.nome)).join(', ')} CASCADE`);
  const { rows } = await pool.query('SELECT tablename AS nome FROM pg_tables WHERE schemaname = current_schema() ORDER BY tablename');
  if (rows.length) await pool.query(`DROP TABLE IF EXISTS ${rows.map((t) => nomeSql(t.nome)).join(', ')} CASCADE`);
  return rows.map((t) => t.nome);
}

/** Banco do zero: apaga tudo e aplica todas as migrações de novo (como o migrate:fresh do Laravel). */
export async function fresh(pool, dir = DIR) {
  const apagadas = await wipe(pool);
  const aplicadas = await migrate(pool, dir);
  return { apagadas, aplicadas };
}
