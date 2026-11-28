import { query } from '../db.js';
import { badRequest } from '../errors.js';
import { rand, safeEqual, sha256 } from '../lib/crypto.js';
import { CODIGO_TTL_MIN } from '../lib/emails.js';
import { signUser } from '../middleware/auth.js';

export const MAX_TENTATIVAS = 5;

const codigoInvalido = () => badRequest('Código inválido ou expirado');

// de quem é o código: usuário de organização (painel) ou dono da plataforma (backoffice)
const DONOS = {
  usuario: { tabela: 'codigos_email', coluna: 'usuario_id' },
  plataforma: { tabela: 'codigos_plataforma', coluna: 'admin_id' },
};

/** Gera um código de 6 dígitos (invalida os anteriores do mesmo tipo) e devolve o código em claro para o e-mail. */
export async function criarCodigo(db, donoId, tipo, dono = 'usuario') {
  const { tabela, coluna } = DONOS[dono];
  await db.query(`UPDATE ${tabela} SET usado_em = now() WHERE ${coluna} = $1 AND tipo = $2 AND usado_em IS NULL`, [donoId, tipo]);
  const codigo = rand.emailCode();
  await db.query(
    `INSERT INTO ${tabela} (${coluna}, tipo, codigo_hash, expira_em)
     VALUES ($1, $2, $3, now() + make_interval(mins => $4))`,
    [donoId, tipo, sha256(codigo), CODIGO_TTL_MIN],
  );
  return codigo;
}

/**
 * Confere o código mais recente do usuário. Erro conta tentativa (fora de transação, para valer mesmo com o 400);
 * depois de MAX_TENTATIVAS erros o código deixa de valer e é preciso pedir outro.
 */
export async function conferirCodigo(donoId, tipo, codigo, dono = 'usuario') {
  const { tabela, coluna } = DONOS[dono];
  const { rows: [c] } = await query(
    `SELECT id, codigo_hash FROM ${tabela}
      WHERE ${coluna} = $1 AND tipo = $2 AND usado_em IS NULL AND expira_em > now() AND tentativas < $3
      ORDER BY created_at DESC LIMIT 1`,
    [donoId, tipo, MAX_TENTATIVAS],
  );
  if (!c) throw codigoInvalido();
  if (!safeEqual(c.codigo_hash, sha256(codigo))) {
    await query(`UPDATE ${tabela} SET tentativas = tentativas + 1 WHERE id = $1`, [c.id]);
    throw codigoInvalido();
  }
  await query(`UPDATE ${tabela} SET usado_em = now() WHERE id = $1`, [c.id]);
}

/** Usuário ativo pelo e-mail (com o necessário para login e verificação). */
export async function usuarioPorEmail(email) {
  const { rows } = await query(
    `SELECT u.id, u.organizacao_id, u.nome, u.email, u.senha_hash, u.email_verificado_em, o.bloqueada
       FROM usuarios u JOIN organizacoes o ON o.id = u.organizacao_id
      WHERE u.email = $1 AND u.ativo`,
    [email],
  );
  return rows[0];
}

/** Resposta de login: token + usuário + organização. */
export async function sessao(usuarioId) {
  const { rows: [u] } = await query(
    `SELECT u.id, u.organizacao_id, u.nome, u.email, u.perfil, o.nome AS organizacao_nome
       FROM usuarios u JOIN organizacoes o ON o.id = u.organizacao_id WHERE u.id = $1`,
    [usuarioId],
  );
  return {
    token: signUser(u),
    usuario: { id: u.id, nome: u.nome, email: u.email, perfil: u.perfil },
    organizacao: { id: u.organizacao_id, nome: u.organizacao_nome },
  };
}
