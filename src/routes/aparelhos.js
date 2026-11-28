import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { badRequest, conflict } from '../errors.js';
import { parse, idParam, uuid } from '../validate.js';
import { config } from '../config.js';
import { gerarCodigoPareamento } from '../lib/pareamento.js';
import { auditUser } from '../lib/audit.js';
import { assertEditavel, getAparelho, getEvento } from '../lib/scope.js';
import { assertLimiteCaixas } from '../services/compras.js';
import { assertLimiteTreino } from '../services/treino.js';

/** Limite de aparelhos: no treino, 1 caixa e 1 balcão; fora dele, caixas até o que foi pago (balcões livres). */
async function assertLimite(db, evento, modo, ignorarId = null) {
  if (evento.treino) return assertLimiteTreino(db, evento.id, modo, ignorarId);
  if (modo === 'caixa') return assertLimiteCaixas(db, evento.id, ignorarId);
  return undefined;
}

/** Aparelhos (caixas e balcões) do evento e o seu pareamento. */
const router = Router();

const SELECT = `SELECT a.id, a.evento_id, a.numero, a.nome, a.modo, a.pareado_em, a.ultimo_contato, a.revogado,
                       a.token_hash IS NOT NULL AS pareado,
                       COALESCE((SELECT array_agg(s.setor_id ORDER BY s.setor_id) FROM aparelho_setores s WHERE s.aparelho_id = a.id), '{}') AS setores
                  FROM aparelhos a`;

const base = {
  numero: z.number().int().min(1).max(99),
  nome: z.string().trim().min(1).max(60),
  modo: z.enum(['caixa', 'balcao']),
  setores: z.array(uuid).max(26).optional(),
};
const createSchema = z.object(base);
const updateSchema = z.object(base).partial();

async function setSetores(db, aparelhoId, eventoId, modo, setores = []) {
  if (modo === 'caixa' && setores.length) throw badRequest('Setores só se aplicam a aparelhos de balcão');
  const ids = [...new Set(setores)];
  if (ids.length) {
    const { rows: [{ n }] } = await db.query('SELECT count(*) AS n FROM setores WHERE evento_id = $1 AND id = ANY($2)', [eventoId, ids]);
    if (n !== ids.length) throw badRequest('Há setores que não pertencem a este evento');
  }
  await db.query('DELETE FROM aparelho_setores WHERE aparelho_id = $1', [aparelhoId]);
  if (ids.length) {
    await db.query('INSERT INTO aparelho_setores (aparelho_id, setor_id) SELECT $1, unnest($2::uuid[])', [aparelhoId, ids]);
  }
}

const getFull = async (db, id) => (await db.query(`${SELECT} WHERE a.id = $1`, [id])).rows[0];

router.get('/eventos/:eventoId/aparelhos', async (req, res) => {
  const { eventoId } = parse(z.object({ eventoId: uuid }), req.params);
  await getEvento({ query }, req.user.organizacaoId, eventoId);
  const { rows } = await query(`${SELECT} WHERE a.evento_id = $1 ORDER BY a.numero`, [eventoId]);
  res.json(rows);
});

router.post('/eventos/:eventoId/aparelhos', async (req, res) => {
  const { eventoId } = parse(z.object({ eventoId: uuid }), req.params);
  const data = parse(createSchema, req.body);
  const aparelho = await tx(async (db) => {
    const evento = await getEvento(db, req.user.organizacaoId, eventoId);
    assertEditavel(evento);
    await assertLimite(db, evento, data.modo);
    const { rows } = await db.query(
      'INSERT INTO aparelhos (evento_id, numero, nome, modo) VALUES ($1, $2, $3, $4) RETURNING id',
      [eventoId, data.numero, data.nome, data.modo],
    );
    await setSetores(db, rows[0].id, eventoId, data.modo, data.setores);
    await auditUser(db, req.user, { eventoId, acao: 'criar', entidade: 'aparelho', entidadeId: rows[0].id, dados: data });
    return getFull(db, rows[0].id);
  });
  res.status(201).json(aparelho);
});

router.put('/aparelhos/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const data = parse(updateSchema, req.body);
  const aparelho = await tx(async (db) => {
    const atual = await getAparelho(db, req.user.organizacaoId, id);
    assertEditavel({ status: atual.evento_status });
    if (data.numero !== undefined && data.numero !== atual.numero && atual.pareado_em) {
      throw conflict('O número de um aparelho já pareado não pode mudar (ele faz parte do código das fichas)');
    }
    const m = { ...atual, ...data };
    if (m.modo !== atual.modo && !atual.revogado) await assertLimite(db, await getEvento(db, req.user.organizacaoId, atual.evento_id), m.modo, id);
    await db.query('UPDATE aparelhos SET numero = $2, nome = $3, modo = $4 WHERE id = $1', [id, m.numero, m.nome, m.modo]);
    if (data.setores !== undefined || data.modo === 'caixa') {
      await setSetores(db, id, atual.evento_id, m.modo, data.modo === 'caixa' ? [] : data.setores);
    }
    await db.query('UPDATE eventos SET catalogo_versao = catalogo_versao + 1 WHERE id = $1', [atual.evento_id]);
    await auditUser(db, req.user, { eventoId: atual.evento_id, acao: 'alterar', entidade: 'aparelho', entidadeId: id, dados: data });
    return getFull(db, id);
  });
  res.json(aparelho);
});

router.delete('/aparelhos/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await tx(async (db) => {
    const atual = await getAparelho(db, req.user.organizacaoId, id);
    if (atual.pareado_em) throw conflict('Aparelho já pareado não pode ser excluído; revogue o acesso');
    await db.query('DELETE FROM aparelhos WHERE id = $1', [id]);
    await auditUser(db, req.user, { eventoId: atual.evento_id, acao: 'excluir', entidade: 'aparelho', entidadeId: id, dados: { numero: atual.numero } });
  });
  res.status(204).end();
});

router.post('/aparelhos/:id/codigo-pareamento', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const result = await tx(async (db) => {
    const atual = await getAparelho(db, req.user.organizacaoId, id);
    assertEditavel({ status: atual.evento_status });
    // reparear um caixa revogado volta a ocupar uma vaga de caixa
    if (atual.revogado) await assertLimite(db, await getEvento(db, req.user.organizacaoId, atual.evento_id), atual.modo, id);
    const codigo = await gerarCodigoPareamento(db, id, config.pairingTtlMinutes);
    await auditUser(db, req.user, { eventoId: atual.evento_id, acao: 'gerar_codigo_pareamento', entidade: 'aparelho', entidadeId: id });
    return codigo;
  });
  res.json(result);
});

router.post('/aparelhos/:id/revogar', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const aparelho = await tx(async (db) => {
    const atual = await getAparelho(db, req.user.organizacaoId, id);
    await db.query(
      'UPDATE aparelhos SET revogado = true, token_hash = NULL, codigo_pareamento = NULL, codigo_expira_em = NULL WHERE id = $1',
      [id],
    );
    await auditUser(db, req.user, { eventoId: atual.evento_id, acao: 'revogar', entidade: 'aparelho', entidadeId: id });
    return getFull(db, id);
  });
  res.json(aparelho);
});

export default router;
