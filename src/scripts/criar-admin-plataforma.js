// Uso: npm run criar-admin-plataforma -- "Seu nome" email@exemplo.com "uma-senha-forte"
// Cria o acesso ao backoffice da plataforma (confirmar Pix, preço, organizações).
import { pool } from '../db.js';
import { criarAdminPlataforma } from '../services/plataforma.js';

const [nome, email, senha] = process.argv.slice(2);
try {
  const a = await criarAdminPlataforma({ nome, email, senha });
  console.log(`Acesso ao backoffice criado: ${a.email}`);
} catch (err) {
  console.error(err.detalhes ?? err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
