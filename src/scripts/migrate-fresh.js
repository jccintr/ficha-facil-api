// Uso: npm run migrate:fresh [-- --seed] [-- --force]
// Apaga TODAS as tabelas do banco do DATABASE_URL e aplica as migrações do zero. Com --seed, cria também a demo.
// Em produção (NODE_ENV=production) só roda com --force, como no Laravel.
import { pool } from '../db.js';
import { fresh } from '../migrate.js';
import { resumoDemo, seedDemo } from '../services/demo.js';

const args = new Set(process.argv.slice(2));
const url = new URL(process.env.DATABASE_URL);
const banco = `${url.hostname}${url.port ? `:${url.port}` : ''}${url.pathname}`;

try {
  if (process.env.NODE_ENV === 'production' && !args.has('--force')) {
    console.error(`Ambiente de produção: nada foi apagado em ${banco}.\nSe é isso mesmo, rode de novo com --force (apaga todos os dados).`);
    process.exitCode = 1;
  } else {
    const { apagadas, aplicadas } = await fresh(pool);
    console.log(`Banco ${banco}: ${apagadas.length} tabela(s) apagada(s), ${aplicadas.length} migração(ões) aplicada(s).`);
    if (args.has('--seed')) console.log(resumoDemo(await seedDemo({ minutos: 60 })));
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
