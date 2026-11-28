import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { tx } from '../db.js';
import { parse } from '../validate.js';

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email());
// o bcrypt só considera os primeiros 72 bytes
export const senhaSchema = z.string().min(8, 'A senha deve ter pelo menos 8 caracteres').max(72);

const schema = z.object({
  organizacao: z.string().trim().min(1).max(120),
  nome: z.string().trim().min(1).max(120),
  email: emailSchema,
  senha: senhaSchema,
});

export const hashSenha = (senha) => bcrypt.hash(senha, 10);

/**
 * Cria uma organização com o seu primeiro usuário administrador.
 * `verificado: false` (cadastro pelo site) exige confirmar o e-mail antes do primeiro login.
 */
export async function criarAdmin(input, { verificado = true } = {}) {
  const data = parse(schema, input);
  const senhaHash = await hashSenha(data.senha);
  return tx(async (db) => {
    const org = await db.query('INSERT INTO organizacoes (nome) VALUES ($1) RETURNING id, nome', [data.organizacao]);
    const user = await db.query(
      `INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, perfil, email_verificado_em)
       VALUES ($1, $2, $3, $4, 'administrador', CASE WHEN $5::boolean THEN now() END) RETURNING id, nome, email`,
      [org.rows[0].id, data.nome, data.email, senhaHash, verificado],
    );
    return { organizacao: org.rows[0], usuario: user.rows[0] };
  });
}
