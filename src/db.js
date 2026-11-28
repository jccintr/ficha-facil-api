import pg from 'pg';
import { config } from './config.js';

// COUNT/SUM devolvem bigint; os valores do sistema cabem com folga em Number.
pg.types.setTypeParser(20, Number);

export const pool = new pg.Pool({ connectionString: config.databaseUrl });

export const query = (text, params) => pool.query(text, params);

/** Executa `fn(client)` dentro de uma transação. */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
