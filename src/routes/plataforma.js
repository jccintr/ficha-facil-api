import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { badRequest, conflict, notFound, unauthorized } from '../errors.js';
import { parse, idParam, centavos } from '../validate.js';
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { rateLimit } from '../lib/rateLimit.js';
import { requirePlataforma, signPlataforma } from '../middleware/auth.js';
import { emailSchema, hashSenha, senhaSchema } from '../services/admin.js';
import { conferirCodigo, criarCodigo } from '../services/contas.js';
import { enviar, semEnvio } from '../lib/mailer.js';
import { emails } from '../lib/emails.js';
import { pixDaPlataforma } from '../services/pix.js';
import { COMPRA_COLS, confirmarCompra, definirPreco, precoVigente } from '../services/compras.js';

/** Backoffice da plataforma: só o dono do Ficha Fácil (tabela plataforma_admins, token tipo "plataforma"). */
const router = Router();

const auditar = (db, req, organizacaoId, fields) => audit(db, { organizacaoId, atorTipo: 'plataforma', atorId: req.admin.id, ...fields });

const limite = () => rateLimit({ max: () => config.rateLimitMax, windowMs: 60_000 });
const adminPorEmail = async (email) => (await query('SELECT id, nome, email, senha_hash FROM plataforma_admins WHERE email = $1 AND ativo', [email])).rows[0];

router.post('/login', limite(), async (req, res) => {
  const { email, senha } = parse(z.object({ email: emailSchema, senha: z.string().min(1) }), req.body);
  const a = await adminPorEmail(email);
  if (!a || !(await bcrypt.compare(senha, a.senha_hash))) throw unauthorized('E-mail ou senha inválidos');
  res.json({ token: signPlataforma(a), admin: { id: a.id, nome: a.nome, email: a.email } });
});

/** Manda o código de recuperação por e-mail. Responde igual exista ou não o e-mail (não revela quem é administrador). */
router.post('/esqueci-senha', limite(), async (req, res) => {
  const { email } = parse(z.object({ email: emailSchema }), req.body);
  const a = await adminPorEmail(email);
  if (a) {
    const codigo = await criarCodigo({ query }, a.id, 'recuperacao', 'plataforma');
    await enviar(emails.recuperacaoPlataforma({ to: a.email, nome: a.nome, codigo }));
  } else {
    semEnvio(email, 'não há administrador da plataforma ativo com este e-mail (crie com npm run criar-admin-plataforma)');
  }
  res.status(204).end();
});

/** Troca a senha com o código. As sessões abertas antes (em qualquer navegador) deixam de valer. */
router.post('/redefinir-senha', limite(), async (req, res) => {
  const data = parse(z.object({ email: emailSchema, codigo: z.string().trim().regex(/^\d{6}$/, 'Código de 6 dígitos'), senha: senhaSchema }), req.body);
  const a = await adminPorEmail(data.email);
  if (!a) throw badRequest('Código inválido ou expirado');
  await conferirCodigo(a.id, 'recuperacao', data.codigo, 'plataforma');
  await query('UPDATE plataforma_admins SET senha_hash = $2, senha_alterada_em = now() WHERE id = $1', [a.id, await hashSenha(data.senha)]);
  res.status(204).end();
});

router.use(requirePlataforma);

router.get('/me', async (req, res) => {
  const { rows: [a] } = await query('SELECT id, nome, email FROM plataforma_admins WHERE id = $1', [req.admin.id]);
  res.json(a);
});

/** Números do dia a dia: o que espera confirmação, receita do mês, organizações e eventos rodando. */
router.get('/resumo', async (_req, res) => {
  const tz = config.timezone;
  const [orgs, eventos, compras, receita, recentes] = await Promise.all([
    query(`SELECT count(*) AS total, count(*) FILTER (WHERE bloqueada) AS bloqueadas,
                  count(*) FILTER (WHERE created_at > now() - interval '30 days') AS novas_30d FROM organizacoes`),
    query(`SELECT count(*) FILTER (WHERE status = 'ativo' AND NOT treino) AS vendendo, count(*) FILTER (WHERE treino) AS em_treino,
                  count(*) FILTER (WHERE status = 'rascunho') AS em_preparacao FROM eventos`),
    query(`SELECT count(*) FILTER (WHERE status = 'aguardando_confirmacao') AS aguardando,
                  COALESCE(sum(total_centavos) FILTER (WHERE status = 'aguardando_confirmacao'), 0) AS aguardando_centavos,
                  count(*) FILTER (WHERE status = 'pendente') AS pendentes FROM compras`),
    query(`SELECT COALESCE(sum(total_centavos) FILTER (WHERE date_trunc('month', confirmada_em AT TIME ZONE $1) = date_trunc('month', now() AT TIME ZONE $1)), 0) AS mes_centavos,
                  COALESCE(sum(total_centavos), 0) AS total_centavos,
                  COALESCE(sum(caixas_dia_cobrados) FILTER (WHERE date_trunc('month', confirmada_em AT TIME ZONE $1) = date_trunc('month', now() AT TIME ZONE $1)), 0) AS mes_caixas_dia
             FROM compras WHERE status = 'paga'`, [tz]),
    query(`SELECT c.id, c.total_centavos, c.confirmada_em, o.nome AS organizacao, e.nome AS evento
             FROM compras c JOIN organizacoes o ON o.id = c.organizacao_id JOIN eventos e ON e.id = c.evento_id
            WHERE c.status = 'paga' ORDER BY c.confirmada_em DESC LIMIT 5`),
  ]);
  res.json({ pix: pixDaPlataforma(), organizacoes: orgs.rows[0], eventos: eventos.rows[0], compras: compras.rows[0], receita: receita.rows[0], ultimas_pagas: recentes.rows });
});

// ---- compras

const STATUS = ['abertas', 'aguardando_confirmacao', 'pendente', 'paga', 'cancelada'];

router.get('/compras', async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(STATUS).default('abertas') }), req.query);
  const filtro = status === 'abertas' ? "c.status IN ('aguardando_confirmacao', 'pendente')" : 'c.status = $1';
  const { rows } = await query(
    `SELECT ${COMPRA_COLS.split(',').map((c) => `c.${c.trim()}`).join(', ')}, c.confirmada_por, c.organizacao_id,
            o.nome AS organizacao, e.nome AS evento, e.codigo AS evento_codigo,
            (SELECT u.email FROM usuarios u WHERE u.organizacao_id = o.id AND u.perfil = 'administrador' ORDER BY u.created_at LIMIT 1) AS contato
       FROM compras c JOIN organizacoes o ON o.id = c.organizacao_id JOIN eventos e ON e.id = c.evento_id
      WHERE ${filtro}
      -- em aberto: primeiro quem já avisou que pagou, e quem espera há mais tempo; nas outras abas, as mais recentes
      ORDER BY (c.status = 'aguardando_confirmacao') DESC,
               CASE WHEN c.status IN ('aguardando_confirmacao', 'pendente') THEN COALESCE(c.informada_paga_em, c.criada_em) END ASC,
               COALESCE(c.confirmada_em, c.cancelada_em, c.criada_em) DESC
      LIMIT 200`,
    status === 'abertas' ? [] : [status],
  );
  res.json(rows);
});

router.post('/compras/:id/confirmar', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const compra = await tx(async (db) => {
    const c = await confirmarCompra(db, id, req.admin.nome);
    const { rows: [{ organizacao_id: org }] } = await db.query('SELECT organizacao_id FROM compras WHERE id = $1', [id]);
    await auditar(db, req, org, { eventoId: c.evento_id, acao: 'confirmar_pagamento', entidade: 'compra', entidadeId: id, dados: { total_centavos: c.total_centavos } });
    return c;
  });
  res.json(compra);
});

router.post('/compras/:id/cancelar', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const compra = await tx(async (db) => {
    const { rows: [c] } = await db.query('SELECT status, organizacao_id, evento_id FROM compras WHERE id = $1 FOR UPDATE', [id]);
    if (!c) throw notFound('Compra');
    if (c.status === 'paga' || c.status === 'cancelada') throw conflict('Esta compra não pode mais ser cancelada');
    const { rows } = await db.query(`UPDATE compras SET status = 'cancelada', cancelada_em = now() WHERE id = $1 RETURNING ${COMPRA_COLS}`, [id]);
    await auditar(db, req, c.organizacao_id, { eventoId: c.evento_id, acao: 'cancelar', entidade: 'compra', entidadeId: id });
    return rows[0];
  });
  res.json(compra);
});

// ---- preço

router.get('/precos', async (_req, res) => {
  const [vigente, historico] = await Promise.all([
    precoVigente({ query }),
    query('SELECT valor_caixa_dia_centavos, minimo_centavos, max_dias, vigente_desde FROM precos_plataforma ORDER BY vigente_desde DESC LIMIT 20'),
  ]);
  res.json({ vigente, historico: historico.rows });
});

router.post('/precos', async (req, res) => {
  const data = parse(z.object({
    valor_caixa_dia_centavos: z.number().int().min(1),
    minimo_centavos: centavos.optional(),
    max_dias: z.number().int().min(1).max(60).optional(),
  }), req.body);
  const preco = await tx((db) => definirPreco(db, { valorCaixaDiaCentavos: data.valor_caixa_dia_centavos, minimoCentavos: data.minimo_centavos, maxDias: data.max_dias }));
  res.status(201).json(preco);
});

// ---- organizações

const ORG_COLS = `o.id, o.nome, o.created_at, o.bloqueada, o.bloqueio_motivo, o.bloqueada_em, o.treino_usado_em,
  (SELECT u.email FROM usuarios u WHERE u.organizacao_id = o.id AND u.perfil = 'administrador' ORDER BY u.created_at LIMIT 1) AS contato,
  (SELECT count(*) FROM usuarios u WHERE u.organizacao_id = o.id) AS usuarios,
  (SELECT count(*) FROM eventos e WHERE e.organizacao_id = o.id) AS eventos,
  (SELECT count(*) FROM eventos e WHERE e.organizacao_id = o.id AND e.status = 'ativo' AND NOT e.treino) AS eventos_vendendo,
  (SELECT COALESCE(sum(c.total_centavos), 0) FROM compras c WHERE c.organizacao_id = o.id AND c.status = 'paga') AS pago_centavos`;

router.get('/organizacoes', async (req, res) => {
  const { busca } = parse(z.object({ busca: z.string().trim().max(120).optional() }), req.query);
  const params = [];
  let where = '';
  if (busca) {
    params.push(`%${busca}%`);
    where = `WHERE o.nome ILIKE $1 OR EXISTS (SELECT 1 FROM usuarios u WHERE u.organizacao_id = o.id AND u.email ILIKE $1)`;
  }
  const { rows } = await query(`SELECT ${ORG_COLS} FROM organizacoes o ${where} ORDER BY o.created_at DESC LIMIT 200`, params);
  res.json(rows);
});

async function getOrg(db, id) {
  const { rows: [o] } = await db.query(`SELECT ${ORG_COLS} FROM organizacoes o WHERE o.id = $1`, [id]);
  if (!o) throw notFound('Organização');
  return o;
}

router.get('/organizacoes/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const org = await getOrg({ query }, id);
  const [usuarios, eventos, compras] = await Promise.all([
    query('SELECT id, nome, email, perfil, ativo, email_verificado_em, created_at FROM usuarios WHERE organizacao_id = $1 ORDER BY created_at', [id]),
    query(`SELECT id, nome, codigo, status, treino, inicio, fim, dias_contratados, caixas_contratados, created_at
             FROM eventos WHERE organizacao_id = $1 ORDER BY created_at DESC`, [id]),
    query(`SELECT c.id, c.evento_id, e.nome AS evento, c.dias, c.caixas, c.total_centavos, c.status, c.criada_em, c.confirmada_em, c.confirmada_por
             FROM compras c JOIN eventos e ON e.id = c.evento_id WHERE c.organizacao_id = $1 ORDER BY c.criada_em DESC`, [id]),
  ]);
  res.json({ ...org, lista_usuarios: usuarios.rows, lista_eventos: eventos.rows, lista_compras: compras.rows });
});

router.post('/organizacoes/:id/bloquear', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { motivo } = parse(z.object({ motivo: z.string().trim().min(1, 'Informe o motivo').max(300) }), req.body);
  const org = await tx(async (db) => {
    await getOrg(db, id);
    await db.query('UPDATE organizacoes SET bloqueada = true, bloqueio_motivo = $2, bloqueada_em = now() WHERE id = $1', [id, motivo]);
    await auditar(db, req, id, { acao: 'bloquear', entidade: 'organizacao', entidadeId: id, dados: { motivo } });
    return getOrg(db, id);
  });
  res.json(org);
});

router.post('/organizacoes/:id/desbloquear', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const org = await tx(async (db) => {
    await getOrg(db, id);
    await db.query('UPDATE organizacoes SET bloqueada = false, bloqueio_motivo = NULL, bloqueada_em = NULL WHERE id = $1', [id]);
    await auditar(db, req, id, { acao: 'desbloquear', entidade: 'organizacao', entidadeId: id });
    return getOrg(db, id);
  });
  res.json(org);
});

/** Deixa a organização usar o treino de novo (ex.: o primeiro teste falhou por causa da impressora). */
router.post('/organizacoes/:id/liberar-treino', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const org = await tx(async (db) => {
    const atual = await getOrg(db, id);
    if (!atual.treino_usado_em) throw conflict('O treino desta organização ainda não foi usado');
    const { rows } = await db.query('SELECT 1 FROM eventos WHERE organizacao_id = $1 AND treino', [id]);
    if (rows[0]) throw conflict('Há um evento em treino agora. Peça para encerrar o treino antes.');
    await db.query('UPDATE organizacoes SET treino_usado_em = NULL WHERE id = $1', [id]);
    await auditar(db, req, id, { acao: 'liberar_treino', entidade: 'organizacao', entidadeId: id });
    return getOrg(db, id);
  });
  res.json(org);
});

export default router;
