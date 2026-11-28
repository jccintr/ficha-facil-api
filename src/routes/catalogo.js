import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { conflict } from '../errors.js';
import { parse, idParam, centavos, uuid } from '../validate.js';
import { auditUser } from '../lib/audit.js';
import { assertEditavel, bumpCatalogo, getEvento, getItem, getSetor } from '../lib/scope.js';
import { itemCodigo, modo, nomeImpressao, prefixo, tipo } from '../lib/catalogo.js';

/** Setores e itens do evento. */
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
const itemUpdate = z.object({ ...itemBase, codigo: itemCodigo }).partial();

const eventoParam = z.object({ eventoId: uuid });
const setorParam = z.object({ setorId: uuid });

const rascunhoOnly = (status, what) => {
  if (status !== 'rascunho') throw conflict(`${what} só pode mudar enquanto o evento é rascunho`);
};

// ---- setores

router.get('/eventos/:eventoId/setores', async (req, res) => {
  const { eventoId } = parse(eventoParam, req.params);
  await getEvento({ query }, req.user.organizacaoId, eventoId);
  const { rows } = await query('SELECT * FROM setores WHERE evento_id = $1 ORDER BY ordem, nome', [eventoId]);
  res.json(rows);
});

router.post('/eventos/:eventoId/setores', async (req, res) => {
  const { eventoId } = parse(eventoParam, req.params);
  const data = parse(setorCreate, req.body);
  const setor = await tx(async (db) => {
    assertEditavel(await getEvento(db, req.user.organizacaoId, eventoId));
    const { rows } = await db.query(
      'INSERT INTO setores (evento_id, nome, prefixo, tipo, modo_padrao, ordem) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      // padrão: lanches (preparo) em ficha única; os demais, uma ficha por unidade
      [eventoId, data.nome, data.prefixo, data.tipo, data.modo_padrao ?? (data.tipo === 'preparo' ? 'unica' : 'individual'), data.ordem ?? 0],
    );
    await bumpCatalogo(db, eventoId);
    await auditUser(db, req.user, { eventoId, acao: 'criar', entidade: 'setor', entidadeId: rows[0].id, dados: data });
    return rows[0];
  });
  res.status(201).json(setor);
});

router.put('/setores/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const data = parse(setorUpdate, req.body);
  const setor = await tx(async (db) => {
    const atual = await getSetor(db, req.user.organizacaoId, id);
    assertEditavel({ status: atual.evento_status });
    if ((data.prefixo && data.prefixo !== atual.prefixo) || (data.tipo && data.tipo !== atual.tipo)) {
      rascunhoOnly(atual.evento_status, 'Prefixo e tipo do setor');
    }
    const m = { ...atual, ...data };
    const { rows } = await db.query(
      'UPDATE setores SET nome = $2, prefixo = $3, tipo = $4, modo_padrao = $5, ordem = $6 WHERE id = $1 RETURNING *',
      [id, m.nome, m.prefixo, m.tipo, m.modo_padrao, m.ordem],
    );
    await bumpCatalogo(db, atual.evento_id);
    await auditUser(db, req.user, { eventoId: atual.evento_id, acao: 'alterar', entidade: 'setor', entidadeId: id, dados: data });
    return rows[0];
  });
  res.json(setor);
});

router.delete('/setores/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await tx(async (db) => {
    const atual = await getSetor(db, req.user.organizacaoId, id);
    rascunhoOnly(atual.evento_status, 'A lista de setores');
    await db.query('DELETE FROM setores WHERE id = $1', [id]);
    await bumpCatalogo(db, atual.evento_id);
    await auditUser(db, req.user, { eventoId: atual.evento_id, acao: 'excluir', entidade: 'setor', entidadeId: id, dados: { nome: atual.nome } });
  });
  res.status(204).end();
});

// ---- itens

router.get('/eventos/:eventoId/itens', async (req, res) => {
  const { eventoId } = parse(eventoParam, req.params);
  await getEvento({ query }, req.user.organizacaoId, eventoId);
  const { rows } = await query(
    'SELECT i.* FROM itens i JOIN setores s ON s.id = i.setor_id WHERE i.evento_id = $1 ORDER BY s.ordem, s.nome, i.ordem, i.nome',
    [eventoId],
  );
  res.json(rows);
});

router.post('/setores/:setorId/itens', async (req, res) => {
  const { setorId } = parse(setorParam, req.params);
  const data = parse(itemCreate, req.body);
  const item = await tx(async (db) => {
    const setor = await getSetor(db, req.user.organizacaoId, setorId);
    assertEditavel({ status: setor.evento_status });
    const { rows } = await db.query(
      `INSERT INTO itens (evento_id, setor_id, nome, nome_impressao, codigo, preco_centavos, ativo, ordem)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [setor.evento_id, setorId, data.nome, data.nome_impressao ?? data.nome.toUpperCase().slice(0, 20), data.codigo,
        data.preco_centavos, data.ativo ?? true, data.ordem ?? 0],
    );
    await bumpCatalogo(db, setor.evento_id);
    await auditUser(db, req.user, { eventoId: setor.evento_id, acao: 'criar', entidade: 'item', entidadeId: rows[0].id, dados: data });
    return rows[0];
  });
  res.status(201).json(item);
});

router.put('/itens/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const data = parse(itemUpdate, req.body);
  const item = await tx(async (db) => {
    const atual = await getItem(db, req.user.organizacaoId, id);
    assertEditavel({ status: atual.evento_status });
    if (data.codigo && data.codigo !== atual.codigo) rascunhoOnly(atual.evento_status, 'O código do item');
    const m = { ...atual, ...data };
    const { rows } = await db.query(
      `UPDATE itens SET nome = $2, nome_impressao = $3, codigo = $4, preco_centavos = $5, ativo = $6, ordem = $7
        WHERE id = $1 RETURNING *`,
      [id, m.nome, m.nome_impressao, m.codigo, m.preco_centavos, m.ativo, m.ordem],
    );
    await bumpCatalogo(db, atual.evento_id);
    const dados = data.preco_centavos !== undefined && data.preco_centavos !== atual.preco_centavos
      ? { ...data, preco_anterior_centavos: atual.preco_centavos }
      : data;
    await auditUser(db, req.user, { eventoId: atual.evento_id, acao: 'alterar', entidade: 'item', entidadeId: id, dados });
    return rows[0];
  });
  res.json(item);
});

router.delete('/itens/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await tx(async (db) => {
    const atual = await getItem(db, req.user.organizacaoId, id);
    rascunhoOnly(atual.evento_status, 'A lista de itens (desative o item em vez de excluir)');
    await db.query('DELETE FROM itens WHERE id = $1', [id]);
    await bumpCatalogo(db, atual.evento_id);
    await auditUser(db, req.user, { eventoId: atual.evento_id, acao: 'excluir', entidade: 'item', entidadeId: id, dados: { nome: atual.nome } });
  });
  res.status(204).end();
});

export default router;
