import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { conflict, notFound } from '../errors.js';
import { parse, idParam } from '../validate.js';
import { auditUser } from '../lib/audit.js';
import { rand, sha256 } from '../lib/crypto.js';
import { CONVITE_TTL_DIAS, PERFIL_NOME, emails } from '../lib/emails.js';
import { enviar } from '../lib/mailer.js';
import { config } from '../config.js';
import { emailSchema } from '../services/admin.js';

/** Usuários do painel da organização e convites (só administrador; ver lib/perfis.js). */
const router = Router();

const perfil = z.enum(['administrador', 'conferencia', 'leitura']);
const conviteSchema = z.object({ email: emailSchema, nome: z.string().trim().min(1).max(120), perfil });
const updateSchema = z.object({ perfil, ativo: z.boolean() }).partial();

const COLS = 'id, nome, email, perfil, ativo, created_at';
const CONVITE_COLS = 'id, email, nome, perfil, expira_em, created_at, expira_em <= now() AS expirado';

router.get('/usuarios', async (req, res) => {
  const { rows } = await query(`SELECT ${COLS} FROM usuarios WHERE organizacao_id = $1 ORDER BY nome`, [req.user.organizacaoId]);
  res.json(rows);
});

/** Altera perfil ou ativa/desativa. Ninguém altera a si mesmo, o que garante ao menos um administrador ativo. */
router.put('/usuarios/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const data = parse(updateSchema, req.body);
  if (id === req.user.id) throw conflict('Você não pode alterar o próprio perfil nem desativar a si mesmo');
  const usuario = await tx(async (db) => {
    const { rows: [atual] } = await db.query(`SELECT ${COLS} FROM usuarios WHERE id = $1 AND organizacao_id = $2`, [id, req.user.organizacaoId]);
    if (!atual) throw notFound('Usuário');
    const m = { ...atual, ...data };
    const { rows } = await db.query(`UPDATE usuarios SET perfil = $2, ativo = $3 WHERE id = $1 RETURNING ${COLS}`, [id, m.perfil, m.ativo]);
    await auditUser(db, req.user, { acao: 'alterar', entidade: 'usuario', entidadeId: id, dados: data });
    return rows[0];
  });
  res.json(usuario);
});

router.get('/usuarios/convites', async (req, res) => {
  const { rows } = await query(
    `SELECT ${CONVITE_COLS} FROM convites WHERE organizacao_id = $1 AND aceito_em IS NULL ORDER BY created_at DESC`,
    [req.user.organizacaoId],
  );
  res.json(rows);
});

/** Convida por e-mail. Convidar de novo o mesmo e-mail substitui o convite pendente (novo link, novo prazo). */
router.post('/usuarios/convites', async (req, res) => {
  const data = parse(conviteSchema, req.body);
  const token = rand.token();
  const { convite, quem, organizacao } = await tx(async (db) => {
    const { rows: existe } = await db.query('SELECT 1 FROM usuarios WHERE email = $1', [data.email]);
    if (existe[0]) throw conflict('Este e-mail já tem uma conta');
    await db.query('DELETE FROM convites WHERE organizacao_id = $1 AND email = $2 AND aceito_em IS NULL', [req.user.organizacaoId, data.email]);
    const { rows: [c] } = await db.query(
      `INSERT INTO convites (organizacao_id, email, nome, perfil, token_hash, convidado_por, expira_em)
       VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7)) RETURNING ${CONVITE_COLS}`,
      [req.user.organizacaoId, data.email, data.nome, data.perfil, sha256(token), req.user.id, CONVITE_TTL_DIAS],
    );
    const { rows: [info] } = await db.query(
      'SELECT u.nome AS quem, o.nome AS organizacao FROM usuarios u JOIN organizacoes o ON o.id = u.organizacao_id WHERE u.id = $1',
      [req.user.id],
    );
    await auditUser(db, req.user, { acao: 'convidar', entidade: 'convite', entidadeId: c.id, dados: { email: data.email, perfil: data.perfil } });
    return { convite: c, ...info };
  });
  await enviar(emails.convite({
    to: data.email, nome: data.nome, organizacao, convidadoPor: quem, perfil: PERFIL_NOME[data.perfil],
    link: `${config.painelUrl}/convite/${token}`,
  }));
  res.status(201).json(convite);
});

router.delete('/usuarios/convites/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await tx(async (db) => {
    const { rowCount } = await db.query(
      'DELETE FROM convites WHERE id = $1 AND organizacao_id = $2 AND aceito_em IS NULL',
      [id, req.user.organizacaoId],
    );
    if (!rowCount) throw notFound('Convite');
    await auditUser(db, req.user, { acao: 'cancelar', entidade: 'convite', entidadeId: id });
  });
  res.status(204).end();
});

export default router;
