import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db.js';
import { forbidden, unauthorized } from '../errors.js';
import { sha256 } from '../lib/crypto.js';

const bearer = (req) => {
  const [scheme, token] = (req.headers.authorization || '').split(' ');
  return scheme === 'Bearer' && token ? token : null;
};

export const signUser = (user) =>
  jwt.sign({ sub: user.id, org: user.organizacao_id, tipo: 'usuario' }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });

/**
 * Usuário do painel (JWT). Preenche req.user = { id, organizacaoId, perfil }.
 * Tokens emitidos antes da última troca de senha deixam de valer.
 */
export async function requireUser(req, _res, next) {
  const token = bearer(req);
  if (!token) throw unauthorized();
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    throw unauthorized('Sessão inválida ou expirada');
  }
  if (payload.tipo !== 'usuario') throw unauthorized('Sessão inválida ou expirada');
  const { rows } = await query(
    `SELECT u.id, u.organizacao_id, u.perfil, u.senha_alterada_em, o.bloqueada
       FROM usuarios u JOIN organizacoes o ON o.id = u.organizacao_id
      WHERE u.id = $1 AND u.ativo`,
    [payload.sub],
  );
  const u = rows[0];
  if (!u) throw unauthorized('Usuário inativo');
  if (u.senha_alterada_em && payload.iat < Math.floor(u.senha_alterada_em.getTime() / 1000)) {
    throw unauthorized('Sessão inválida ou expirada');
  }
  if (u.bloqueada) throw forbidden('Organização bloqueada. Entre em contato com o suporte.');
  req.user = { id: u.id, organizacaoId: u.organizacao_id, perfil: u.perfil };
  next();
}

export const signPlataforma = (admin) => jwt.sign({ sub: admin.id, tipo: 'plataforma' }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });

/** Administrador da plataforma (backoffice). Preenche req.admin = { id, nome }. */
export async function requirePlataforma(req, _res, next) {
  const token = bearer(req);
  if (!token) throw unauthorized();
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    throw unauthorized('Sessão inválida ou expirada');
  }
  if (payload.tipo !== 'plataforma') throw unauthorized('Sessão inválida ou expirada');
  const { rows: [a] } = await query('SELECT id, nome, senha_alterada_em FROM plataforma_admins WHERE id = $1 AND ativo', [payload.sub]);
  if (!a || (a.senha_alterada_em && payload.iat < Math.floor(a.senha_alterada_em.getTime() / 1000))) throw unauthorized('Sessão inválida ou expirada');
  req.admin = { id: a.id, nome: a.nome };
  next();
}

/** Aparelho pareado (token opaco). Preenche req.device e atualiza o último contato. */
export async function requireDevice(req, _res, next) {
  const token = bearer(req);
  if (!token) throw unauthorized();
  const { rows } = await query(
    `UPDATE aparelhos a SET ultimo_contato = now()
       FROM eventos e JOIN organizacoes o ON o.id = e.organizacao_id
      WHERE a.token_hash = $1 AND NOT a.revogado AND e.id = a.evento_id
      RETURNING a.id, a.numero, a.nome, a.modo, a.evento_id, e.organizacao_id, e.status AS evento_status, e.treino, o.bloqueada`,
    [sha256(token)],
  );
  if (!rows[0]) throw unauthorized('Aparelho não pareado ou revogado');
  const d = rows[0];
  if (d.bloqueada) throw forbidden('Organização bloqueada');
  req.device = { id: d.id, numero: d.numero, nome: d.nome, modo: d.modo, eventoId: d.evento_id, organizacaoId: d.organizacao_id, eventoStatus: d.evento_status, treino: d.treino };
  next();
}
