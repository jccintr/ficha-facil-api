// Uso: npm run criar-admin -- "Nome da organização" "Nome" email@exemplo.com senha
import { pool } from '../db.js';
import { criarAdmin } from '../services/admin.js';

const [organizacao, nome, email, senha] = process.argv.slice(2);
try {
  const { usuario } = await criarAdmin({ organizacao, nome, email, senha });
  console.log(`Administrador criado: ${usuario.email}`);
} catch (err) {
  console.error(err.detalhes ?? err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
