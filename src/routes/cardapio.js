import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { notFound } from '../errors.js';
import { parse, idParam, centavos, uuid } from '../validate.js';
import { auditUser } from '../lib/audit.js';
import { itemCodigo, modo, nomeImpressao, prefixo, tipo } from '../lib/catalogo.js';

/**
 * Cardápio da organização: o modelo de setores e itens usado para montar cada evento
 * (POST /eventos/:id/importar-cardapio copia o que for escolhido). Mudar o cardápio não altera eventos já montados.
 */
const router = Router();

const setorBase = { nome: z.string().trim().min(1).max(60), ordem: z.number().int().optional(), modo_padrao: modo.optional() };
const setorCreate = z.object({ ...setorBase, prefixo, tipo });
const setorUpdate = z.object({ ...setorBase, prefixo, tipo }).partial();

const itemBase = {
  nome: z.string().trim().min(1).max(60),
  nome_impressao: nomeImpressao.optional(),
  preco_centavos: centavos,
  ativo: z.boolean().optional(),
  ordem: z.number().int().optional(),
};
const itemCreate = z.object({ ...itemBase, codigo: itemCodigo });
const itemUpdate = z.object({ ...itemBase, codigo: itemCodigo, setor_id: uuid }).partial();
const setorParam = z.object({ setorId: uuid });

async function getSetor(db, orgId, id) {
  const { rows } = await db.query('SELECT * FROM cardapio_setores WHERE id = $1 AND organizacao_id = $2', [id, orgId]);
  if (!rows[0]) throw notFound('Setor');
  return rows[0];
}

async function getItem(db, orgId, id) {
  const { rows } = await db.query('SELECT * FROM cardapio_itens WHERE id = $1 AND organizacao_id = $2', [id, orgId]);
  if (!rows[0]) throw notFound('Item');
  return rows[0];
}

/** O cardápio inteiro: setores em ordem, cada um com os seus itens. */
router.get('/cardapio', async (req, res) => {
  const org = req.user.organizacaoId;
  const [setores, itens] = await Promise.all([
    query('SELECT * FROM cardapio_setores WHERE organizacao_id = $1 ORDER BY ordem, nome', [org]),
    query('SELECT * FROM cardapio_itens WHERE organizacao_id = $1 ORDER BY ordem, nome', [org]),
  ]);
  res.json({ setores: setores.rows.map((s) => ({ ...s, itens: itens.rows.filter((i) => i.setor_id === s.id) })) });
});

router.post('/cardapio/setores', async (req, res) => {
  const data = parse(setorCreate, req.body);
  const setor = await tx(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO cardapio_setores (organizacao_id, nome, prefixo, tipo, modo_padrao, ordem)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      // padrão: lanches (preparo) em ficha única; os demais, uma ficha por unidade
      [req.user.organizacaoId, data.nome, data.prefixo, data.tipo, data.modo_padrao ?? (data.tipo === 'preparo' ? 'unica' : 'individual'), data.ordem ?? 0],
    );
    await auditUser(db, req.user, { acao: 'criar', entidade: 'cardapio_setor', entidadeId: rows[0].id, dados: data });
    return rows[0];
  });
  res.status(201).json({ ...setor, itens: [] });
});

router.put('/cardapio/setores/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const data = parse(setorUpdate, req.body);
  const setor = await tx(async (db) => {
    const m = { ...(await getSetor(db, req.user.organizacaoId, id)), ...data };
    const { rows } = await db.query(
      'UPDATE cardapio_setores SET nome = $2, prefixo = $3, tipo = $4, modo_padrao = $5, ordem = $6 WHERE id = $1 RETURNING *',
      [id, m.nome, m.prefixo, m.tipo, m.modo_padrao, m.ordem],
    );
    await auditUser(db, req.user, { acao: 'alterar', entidade: 'cardapio_setor', entidadeId: id, dados: data });
    return rows[0];
  });
  res.json(setor);
});

/** Excluir o setor leva os itens dele (eventos já montados não mudam). */
router.delete('/cardapio/setores/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await tx(async (db) => {
    const atual = await getSetor(db, req.user.organizacaoId, id);
    await db.query('DELETE FROM cardapio_setores WHERE id = $1', [id]);
    await auditUser(db, req.user, { acao: 'excluir', entidade: 'cardapio_setor', entidadeId: id, dados: { nome: atual.nome } });
  });
  res.status(204).end();
});

router.post('/cardapio/setores/:setorId/itens', async (req, res) => {
  const { setorId } = parse(setorParam, req.params);
  const data = parse(itemCreate, req.body);
  const item = await tx(async (db) => {
    await getSetor(db, req.user.organizacaoId, setorId);
    const { rows } = await db.query(
      `INSERT INTO cardapio_itens (organizacao_id, setor_id, nome, nome_impressao, codigo, preco_centavos, ativo, ordem)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [req.user.organizacaoId, setorId, data.nome, data.nome_impressao ?? data.nome.toUpperCase().slice(0, 20), data.codigo,
        data.preco_centavos, data.ativo ?? true, data.ordem ?? 0],
    );
    await auditUser(db, req.user, { acao: 'criar', entidade: 'cardapio_item', entidadeId: rows[0].id, dados: data });
    return rows[0];
  });
  res.status(201).json(item);
});

/** Altera o item; `setor_id` move o item para outro setor do cardápio. */
router.put('/cardapio/itens/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const data = parse(itemUpdate, req.body);
  const item = await tx(async (db) => {
    const atual = await getItem(db, req.user.organizacaoId, id);
    if (data.setor_id) await getSetor(db, req.user.organizacaoId, data.setor_id);
    const m = { ...atual, ...data };
    const { rows } = await db.query(
      `UPDATE cardapio_itens SET setor_id = $2, nome = $3, nome_impressao = $4, codigo = $5, preco_centavos = $6, ativo = $7, ordem = $8
        WHERE id = $1 RETURNING *`,
      [id, m.setor_id, m.nome, m.nome_impressao, m.codigo, m.preco_centavos, m.ativo, m.ordem],
    );
    await auditUser(db, req.user, { acao: 'alterar', entidade: 'cardapio_item', entidadeId: id, dados: data });
    return rows[0];
  });
  res.json(item);
});

router.delete('/cardapio/itens/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await tx(async (db) => {
    const atual = await getItem(db, req.user.organizacaoId, id);
    await db.query('DELETE FROM cardapio_itens WHERE id = $1', [id]);
    await auditUser(db, req.user, { acao: 'excluir', entidade: 'cardapio_item', entidadeId: id, dados: { nome: atual.nome } });
  });
  res.status(204).end();
});

export default router;
