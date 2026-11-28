import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { conflict, badRequest, notFound } from '../errors.js';
import { parse, idParam, dataHora, uuid, centavos } from '../validate.js';
import { rand } from '../lib/crypto.js';
import { auditUser } from '../lib/audit.js';
import { assertEditavel, bumpCatalogo, getEvento } from '../lib/scope.js';
import { diasDoEvento } from '../lib/periodo.js';
import { assertContratado } from '../services/compras.js';
import { encerrarTreino, iniciarTreino, TREINO } from '../services/treino.js';

const router = Router();

const PUBLIC = 'id, nome, nome_curto, codigo, inicio, fim, qr_ativo, status, catalogo_versao, dias_contratados, caixas_contratados, treino, created_at';

const base = {
  nome: z.string().trim().min(1).max(120),
  nome_curto: z.string().trim().min(1).max(24),
  inicio: dataHora.nullable().optional(),
  fim: dataHora.nullable().optional(),
  qr_ativo: z.boolean().optional(),
};
const codigo = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,10}$/, 'Use de 2 a 10 letras ou números');
const createSchema = z.object({ ...base, codigo });
const updateSchema = z.object({ ...base, codigo: codigo.optional() }).partial();

const checkPeriodo = (inicio, fim) => {
  if (inicio && fim && new Date(fim) < new Date(inicio)) throw badRequest('O fim do evento é anterior ao início');
};

const publico = ({ chave_hmac: _a, chave_hmac_anterior: _b, organizacao_id: _c, ...rest }) => rest;

/** Situação do treino da organização: se ainda pode usar, e os limites. */
router.get('/treino', async (req, res) => {
  const { rows: [o] } = await query('SELECT treino_usado_em FROM organizacoes WHERE id = $1', [req.user.organizacaoId]);
  const { rows: [ev] } = await query('SELECT id FROM eventos WHERE organizacao_id = $1 AND treino', [req.user.organizacaoId]);
  res.json({ disponivel: !o.treino_usado_em, usado_em: o.treino_usado_em, evento_id: ev?.id ?? null, limites: TREINO });
});

router.get('/', async (req, res) => {
  const { rows } = await query(`SELECT ${PUBLIC} FROM eventos WHERE organizacao_id = $1 ORDER BY inicio DESC NULLS LAST, created_at DESC`, [req.user.organizacaoId]);
  res.json(rows);
});

router.post('/', async (req, res) => {
  const data = parse(createSchema, req.body);
  checkPeriodo(data.inicio, data.fim);
  const evento = await tx(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO eventos (organizacao_id, nome, nome_curto, codigo, inicio, fim, qr_ativo, chave_hmac)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${PUBLIC}`,
      [req.user.organizacaoId, data.nome, data.nome_curto, data.codigo, data.inicio ?? null, data.fim ?? null, data.qr_ativo ?? true, rand.hmacKey()],
    );
    await auditUser(db, req.user, { eventoId: rows[0].id, acao: 'criar', entidade: 'evento', entidadeId: rows[0].id, dados: data });
    return rows[0];
  });
  res.status(201).json(evento);
});

router.get('/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  res.json(publico(await getEvento({ query }, req.user.organizacaoId, id)));
});

router.put('/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const data = parse(updateSchema, req.body);
  const evento = await tx(async (db) => {
    const atual = await getEvento(db, req.user.organizacaoId, id);
    assertEditavel(atual);
    if (data.codigo && data.codigo !== atual.codigo && atual.status !== 'rascunho') {
      throw conflict('O código do evento só pode mudar enquanto ele é rascunho (ele vai impresso no QR)');
    }
    const merged = { ...atual, ...data };
    checkPeriodo(merged.inicio, merged.fim);
    // evento vendendo não pode ganhar dias que não foram pagos
    if (atual.status === 'ativo' && diasDoEvento(merged.inicio, merged.fim) > atual.dias_contratados) {
      throw conflict('O novo período tem mais dias do que os pagos. Compre os dias extras antes.', { motivo: 'sem_compra' });
    }
    const { rows } = await db.query(
      `UPDATE eventos SET nome = $2, nome_curto = $3, codigo = $4, inicio = $5, fim = $6, qr_ativo = $7, catalogo_versao = catalogo_versao + 1
        WHERE id = $1 RETURNING ${PUBLIC}`,
      [id, merged.nome, merged.nome_curto, merged.codigo, merged.inicio, merged.fim, merged.qr_ativo],
    );
    await auditUser(db, req.user, { eventoId: id, acao: 'alterar', entidade: 'evento', entidadeId: id, dados: data });
    return rows[0];
  });
  res.json(evento);
});

router.delete('/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await tx(async (db) => {
    const evento = await getEvento(db, req.user.organizacaoId, id);
    if (evento.status !== 'rascunho') throw conflict('Só é possível excluir eventos em rascunho');
    await db.query('DELETE FROM eventos WHERE id = $1', [id]);
    await auditUser(db, req.user, { acao: 'excluir', entidade: 'evento', entidadeId: id, dados: { nome: evento.nome } });
  });
  res.status(204).end();
});

router.post('/:id/ativar', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const evento = await tx(async (db) => {
    const atual = await getEvento(db, req.user.organizacaoId, id);
    if (atual.status !== 'rascunho') throw conflict('Só eventos em rascunho podem ser ativados');
    const { rows: [{ n }] } = await db.query('SELECT count(*) AS n FROM itens WHERE evento_id = $1 AND ativo', [id]);
    if (n === 0) throw conflict('Cadastre ao menos um item ativo antes de ativar o evento');
    assertContratado(atual);
    const { rows } = await db.query(`UPDATE eventos SET status = 'ativo', catalogo_versao = catalogo_versao + 1 WHERE id = $1 RETURNING ${PUBLIC}`, [id]);
    await auditUser(db, req.user, { eventoId: id, acao: 'ativar', entidade: 'evento', entidadeId: id });
    return rows[0];
  });
  res.json(evento);
});

router.post('/:id/encerrar', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const evento = await tx(async (db) => {
    const atual = await getEvento(db, req.user.organizacaoId, id);
    if (atual.status !== 'ativo') throw conflict('Só eventos ativos podem ser encerrados');
    if (atual.treino) throw conflict('Este evento está em treino. Use "encerrar treino".');
    const { rows } = await db.query(`UPDATE eventos SET status = 'encerrado', catalogo_versao = catalogo_versao + 1 WHERE id = $1 RETURNING ${PUBLIC}`, [id]);
    await auditUser(db, req.user, { eventoId: id, acao: 'encerrar', entidade: 'evento', entidadeId: id });
    return rows[0];
  });
  res.json(evento);
});

/** Gera nova chave do QR (ex.: aparelho perdido). Fichas assinadas com a chave anterior continuam válidas. */
router.post('/:id/nova-chave', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await tx(async (db) => {
    const atual = await getEvento(db, req.user.organizacaoId, id);
    assertEditavel(atual);
    await db.query(
      'UPDATE eventos SET chave_hmac_anterior = chave_hmac, chave_hmac = $2, catalogo_versao = catalogo_versao + 1 WHERE id = $1',
      [id, rand.hmacKey()],
    );
    await auditUser(db, req.user, { eventoId: id, acao: 'nova_chave', entidade: 'evento', entidadeId: id });
  });
  res.status(204).end();
});

router.post('/:id/copiar-catalogo', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { origem_id: origemId } = parse(z.object({ origem_id: uuid }), req.body);
  const result = await tx(async (db) => {
    const destino = await getEvento(db, req.user.organizacaoId, id);
    if (destino.status !== 'rascunho') throw conflict('Só é possível copiar o catálogo para eventos em rascunho');
    if (origemId === id) throw badRequest('Escolha um evento de origem diferente');
    await getEvento(db, req.user.organizacaoId, origemId);
    const { rows: [{ n }] } = await db.query('SELECT count(*) AS n FROM setores WHERE evento_id = $1', [id]);
    if (n > 0) throw conflict('O evento já tem setores cadastrados');
    const setores = await db.query(
      `INSERT INTO setores (evento_id, nome, prefixo, tipo, modo_padrao, ordem)
       SELECT $1, nome, prefixo, tipo, modo_padrao, ordem FROM setores WHERE evento_id = $2 RETURNING id, prefixo`,
      [id, origemId],
    );
    const itens = await db.query(
      `INSERT INTO itens (evento_id, setor_id, nome, nome_impressao, codigo, preco_centavos, ativo, ordem)
       SELECT $1, sd.id, i.nome, i.nome_impressao, i.codigo, i.preco_centavos, i.ativo, i.ordem
         FROM itens i JOIN setores so ON so.id = i.setor_id
         JOIN setores sd ON sd.evento_id = $1 AND sd.prefixo = so.prefixo
        WHERE i.evento_id = $2`,
      [id, origemId],
    );
    await bumpCatalogo(db, id);
    await auditUser(db, req.user, { eventoId: id, acao: 'copiar_catalogo', entidade: 'evento', entidadeId: id, dados: { origem_id: origemId } });
    return { setores: setores.rowCount, itens: itens.rowCount };
  });
  res.json(result);
});

router.post('/:id/treino', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const evento = await tx(async (db) => {
    await iniciarTreino(db, await getEvento(db, req.user.organizacaoId, id));
    await auditUser(db, req.user, { eventoId: id, acao: 'iniciar_treino', entidade: 'evento', entidadeId: id });
    return (await db.query(`SELECT ${PUBLIC} FROM eventos WHERE id = $1`, [id])).rows[0];
  });
  res.json(evento);
});

router.post('/:id/encerrar-treino', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const evento = await tx(async (db) => {
    await encerrarTreino(db, await getEvento(db, req.user.organizacaoId, id));
    await auditUser(db, req.user, { eventoId: id, acao: 'encerrar_treino', entidade: 'evento', entidadeId: id });
    return (await db.query(`SELECT ${PUBLIC} FROM eventos WHERE id = $1`, [id])).rows[0];
  });
  res.json(evento);
});

const importarSchema = z.object({
  itens: z.array(z.object({ id: uuid, preco_centavos: centavos.optional() })).min(1, 'Escolha ao menos um item').max(500),
});

/**
 * Monta o catálogo do evento a partir do cardápio da organização: copia os itens escolhidos (com o preço do
 * cardápio ou o informado só para este evento) e cria os setores que ainda não existem no evento (pelo prefixo).
 * Itens cujo código já existe no evento são ignorados, então dá para importar de novo para completar.
 */
router.post('/:id/importar-cardapio', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { itens } = parse(importarSchema, req.body);
  const preco = new Map(itens.map((i) => [i.id, i.preco_centavos]));
  const result = await tx(async (db) => {
    assertEditavel(await getEvento(db, req.user.organizacaoId, id));
    const { rows: origem } = await db.query(
      `SELECT i.*, s.nome AS setor_nome, s.prefixo, s.tipo, s.modo_padrao, s.ordem AS setor_ordem
         FROM cardapio_itens i JOIN cardapio_setores s ON s.id = i.setor_id
        WHERE i.organizacao_id = $1 AND i.id = ANY($2::uuid[])
        ORDER BY s.ordem, i.ordem, i.nome`,
      [req.user.organizacaoId, [...preco.keys()]],
    );
    if (origem.length !== preco.size) throw notFound('Item do cardápio');

    const { rows: setoresEvento } = await db.query('SELECT id, prefixo FROM setores WHERE evento_id = $1', [id]);
    const setorPorPrefixo = new Map(setoresEvento.map((s) => [s.prefixo, s.id]));
    const { rows: codigos } = await db.query('SELECT codigo FROM itens WHERE evento_id = $1', [id]);
    const existentes = new Set(codigos.map((c) => c.codigo));

    let setoresCriados = 0;
    let itensCriados = 0;
    const ignorados = [];
    for (const i of origem) {
      if (existentes.has(i.codigo)) { ignorados.push(i.codigo); continue; }
      if (!setorPorPrefixo.has(i.prefixo)) {
        const { rows: [s] } = await db.query(
          'INSERT INTO setores (evento_id, nome, prefixo, tipo, modo_padrao, ordem) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [id, i.setor_nome, i.prefixo, i.tipo, i.modo_padrao, i.setor_ordem],
        );
        setorPorPrefixo.set(i.prefixo, s.id);
        setoresCriados += 1;
      }
      await db.query(
        `INSERT INTO itens (evento_id, setor_id, nome, nome_impressao, codigo, preco_centavos, ativo, ordem)
         VALUES ($1, $2, $3, $4, $5, $6, true, $7)`,
        [id, setorPorPrefixo.get(i.prefixo), i.nome, i.nome_impressao, i.codigo, preco.get(i.id) ?? i.preco_centavos, i.ordem],
      );
      itensCriados += 1;
    }
    await bumpCatalogo(db, id);
    await auditUser(db, req.user, { eventoId: id, acao: 'importar_cardapio', entidade: 'evento', entidadeId: id, dados: { itens: itensCriados, ignorados } });
    return { setores_criados: setoresCriados, itens_criados: itensCriados, ignorados };
  });
  res.json(result);
});

export default router;
