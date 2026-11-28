import { z } from 'zod';
import { tx } from '../db.js';
import { parse } from '../validate.js';
import { emailSchema, hashSenha, senhaSchema } from './admin.js';

const schema = z.object({ nome: z.string().trim().min(1).max(120), email: emailSchema, senha: senhaSchema });

/** Cria um administrador da plataforma (usado pelo script criar-admin-plataforma). */
export async function criarAdminPlataforma(input) {
  const data = parse(schema, input);
  const senhaHash = await hashSenha(data.senha);
  return tx(async (db) => {
    const { rows } = await db.query(
      'INSERT INTO plataforma_admins (nome, email, senha_hash) VALUES ($1, $2, $3) RETURNING id, nome, email',
      [data.nome, data.email, senhaHash],
    );
    return rows[0];
  });
}
