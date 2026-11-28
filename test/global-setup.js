import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import EmbeddedPostgres from 'embedded-postgres';
import { migrate } from '../src/migrate.js';

const freePort = () => new Promise((resolve, reject) => {
  const srv = createServer();
  srv.once('error', reject);
  srv.listen(0, () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

/**
 * Sobe um PostgreSQL temporário (embedded-postgres) para os testes, a não ser que TEST_DATABASE_URL
 * aponte para um banco próprio — cujo nome precisa conter "test", porque o esquema é recriado do zero.
 */
export default async function setup(project) {
  let url = process.env.TEST_DATABASE_URL;
  let server;
  let databaseDir;
  if (url) {
    if (!/test/i.test(new URL(url).pathname)) throw new Error('TEST_DATABASE_URL precisa apontar para um banco com "test" no nome');
  } else {
    const port = await freePort();
    server = new EmbeddedPostgres({
      // o diretório não pode existir: o initdb o cria (e, rodando como root, troca o dono)
      databaseDir: (databaseDir = path.join(tmpdir(), `ficha-facil-pg-${randomUUID()}`)),
      user: 'postgres',
      password: 'postgres',
      port,
      // a pasta é apagada aqui no teardown: no Windows o Postgres demora a soltar os arquivos e o
      // apagamento automático do embedded-postgres falha com EBUSY
      persistent: true,
      onLog: () => {},
      onError: () => {},
    });
    await server.initialise();
    await server.start();
    await server.createDatabase('ficha_facil_test');
    url = `postgres://postgres:postgres@localhost:${port}/ficha_facil_test`;
  }
  const pool = new pg.Pool({ connectionString: url });
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  await pool.end();
  project.provide('databaseUrl', url);
  return async () => {
    if (!server) return;
    await server.stop();
    try {
      await rm(databaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (err) {
      console.warn(`Não foi possível apagar a pasta temporária do PostgreSQL (${databaseDir}): ${err.code}`);
    }
  };
}
