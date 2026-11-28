import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { conflict, notFound } from '../errors.js';
import { parse, idParam, uuid } from '../validate.js';
import { auditUser } from '../lib/audit.js';
import { getEvento } from '../lib/scope.js';
import { COMPRA_COLS, criarCompra, precoVigente } from '../services/compras.js';
import { pixParaCliente } from '../services/pix.js';
import { config } from '../config.js';
import { enviar } from '../lib/mailer.js';
import { avisoPagamento } from '../lib/emails.js';

/** Compra de caixas-dia por Pix. Quem confirma o pagamento é a plataforma (services/compras.js#confirmarCompra). */
const router = Router();

const eventoParam = z.object({ eventoId: uuid });

const ABERTAS = ['pendente', 'aguardando_confirmacao'];
const reais = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Cobrança em aberto leva a chave, o recebedor e as instruções do Pix (para quem não consegue ler o QR). */
const comPix = (c) => ({ ...c, pix: ABERTAS.includes(c.status) ? pixParaCliente() : null });

async function getCompra(db, orgId, id) {
  const { rows } = await db.query(`SELECT ${COMPRA_COLS} FROM compras WHERE id = $1 AND organizacao_id = $2 FOR UPDATE`, [id, orgId]);
  if (!rows[0]) throw notFound('Compra');
  return rows[0];
}

router.get('/precos', async (_req, res) => {
  const { valor_caixa_dia_centavos: valor, minimo_centavos: minimo, max_dias: maxDias } = await precoVigente({ query });
  res.json({ valor_caixa_dia_centavos: valor, minimo_centavos: minimo, max_dias: maxDias });
});

router.get('/eventos/:eventoId/compras', async (req, res) => {
  const { eventoId } = parse(eventoParam, req.params);
  await getEvento({ query }, req.user.organizacaoId, eventoId);
  const { rows } = await query(`SELECT ${COMPRA_COLS} FROM compras WHERE evento_id = $1 ORDER BY criada_em DESC`, [eventoId]);
  res.json(rows.map(comPix));
});

/** `{ caixas }`: quantos caixas o evento deve ter, em todos os dias dele. */
router.post('/eventos/:eventoId/compras', async (req, res) => {
  const { eventoId } = parse(eventoParam, req.params);
  const { caixas } = parse(z.object({ caixas: z.number().int().min(1).max(99) }), req.body);
  const compra = await tx(async (db) => {
    const evento = await getEvento(db, req.user.organizacaoId, eventoId);
    if (evento.status === 'encerrado') throw conflict('Evento encerrado');
    const c = await criarCompra(db, { evento, caixas, usuarioId: req.user.id });
    await auditUser(db, req.user, { eventoId, acao: 'criar', entidade: 'compra', entidadeId: c.id, dados: { caixas, dias: c.dias, total_centavos: c.total_centavos } });
    return c;
  });
  res.status(201).json(comPix(compra));
});

/** O cliente avisa que pagou (com observação opcional, ex.: nome de quem pagou ou ID da transação). */
router.post('/compras/:id/ja-paguei', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { comprovante } = parse(z.object({ comprovante: z.string().trim().max(500).optional() }).default({}), req.body);
  const compra = await tx(async (db) => {
    const atual = await getCompra(db, req.user.organizacaoId, id);
    if (atual.status !== 'pendente') throw conflict('Esta compra não está aguardando pagamento');
    const { rows } = await db.query(
      `UPDATE compras SET status = 'aguardando_confirmacao', informada_paga_em = now(), comprovante = $2 WHERE id = $1 RETURNING ${COMPRA_COLS}`,
      [id, comprovante || null],
    );
    await auditUser(db, req.user, { eventoId: atual.evento_id, acao: 'informar_pagamento', entidade: 'compra', entidadeId: id });
    const { rows: [nomes] } = await db.query(
      'SELECT o.nome AS organizacao, e.nome AS evento FROM eventos e JOIN organizacoes o ON o.id = e.organizacao_id WHERE e.id = $1',
      [atual.evento_id],
    );
    return { ...rows[0], ...nomes };
  });
  // avisa o dono da plataforma (sem OWNER_EMAIL, fica só na fila do backoffice); falha no envio não derruba o pedido
  if (config.ownerEmail) {
    await enviar(avisoPagamento({
      to: config.ownerEmail, organizacao: compra.organizacao, evento: compra.evento, total: reais(compra.total_centavos),
      txid: compra.txid, comprovante: compra.comprovante, link: `${config.backofficeUrl}/pagamentos`,
    }));
  }
  const { organizacao: _o, evento: _e, ...semNomes } = compra;
  res.json(comPix(semNomes));
});

router.post('/compras/:id/cancelar', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const compra = await tx(async (db) => {
    const atual = await getCompra(db, req.user.organizacaoId, id);
    if (atual.status === 'paga' || atual.status === 'cancelada') throw conflict('Esta compra não pode mais ser cancelada');
    const { rows } = await db.query(`UPDATE compras SET status = 'cancelada', cancelada_em = now() WHERE id = $1 RETURNING ${COMPRA_COLS}`, [id]);
    await auditUser(db, req.user, { eventoId: atual.evento_id, acao: 'cancelar', entidade: 'compra', entidadeId: id });
    return rows[0];
  });
  res.json(comPix(compra));
});

export default router;
