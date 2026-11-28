import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { notFound } from '../errors.js';
import { parse, idParam, dataHora, uuid, centavos } from '../validate.js';
import { config } from '../config.js';
import { toCsv } from '../lib/csv.js';
import { auditUser } from '../lib/audit.js';
import { getEvento } from '../lib/scope.js';

/** Painel, relatórios, sessões de caixa, conciliação, alertas e auditoria. */
const router = Router();

const filtrosSchema = z.object({
  de: dataHora.optional(),
  ate: dataHora.optional(),
  aparelho_id: uuid.optional(),
  setor_id: uuid.optional(),
  formato: z.enum(['json', 'csv']).default('json'),
});

/** WHERE comum dos relatórios de venda. `campoData` é a coluna usada no período. */
function filtro(eventoId, f, { campoData = 'v.criada_em', setor = null, canceladas = false } = {}) {
  const params = [eventoId];
  const where = ['v.evento_id = $1'];
  if (!canceladas) where.push("v.status = 'ativa'");
  const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
  if (f.de) add(`${campoData} >= ?`, f.de);
  if (f.ate) add(`${campoData} < ?`, f.ate);
  if (f.aparelho_id) add('v.aparelho_id = ?', f.aparelho_id);
  if (setor && f.setor_id) add(`${setor} = ?`, f.setor_id);
  return { where: where.join(' AND '), params };
}

function responder(res, f, nome, columns, rows) {
  if (f.formato === 'csv') {
    res.type('text/csv; charset=utf-8').attachment(`${nome}.csv`).send(toCsv(columns, rows));
  } else {
    res.json(rows);
  }
}

async function preparar(req) {
  const { id } = parse(idParam, req.params);
  const f = parse(filtrosSchema, req.query);
  await getEvento({ query }, req.user.organizacaoId, id);
  return { id, f };
}

router.get('/eventos/:id/painel', async (req, res) => {
  const { id } = await preparar(req);
  const [vendas, setores, top, fichas, aparelhos, alertas] = await Promise.all([
    query(`SELECT count(*) FILTER (WHERE status = 'ativa') AS vendas,
                  COALESCE(sum(total_centavos) FILTER (WHERE status = 'ativa'), 0) AS total_centavos,
                  count(*) FILTER (WHERE status = 'cancelada') AS canceladas
             FROM vendas WHERE evento_id = $1`, [id]),
    query(`SELECT s.id, s.nome, COALESCE(sum(vi.quantidade * vi.preco_unitario_centavos), 0) AS total_centavos
             FROM setores s
             LEFT JOIN itens i ON i.setor_id = s.id
             LEFT JOIN venda_itens vi ON vi.item_id = i.id
                   AND EXISTS (SELECT 1 FROM vendas v WHERE v.id = vi.venda_id AND v.status = 'ativa')
            WHERE s.evento_id = $1 GROUP BY s.id ORDER BY s.ordem, s.nome`, [id]),
    query(`SELECT i.id, i.nome, sum(vi.quantidade) AS quantidade, sum(vi.quantidade * vi.preco_unitario_centavos) AS total_centavos
             FROM venda_itens vi JOIN vendas v ON v.id = vi.venda_id AND v.status = 'ativa' JOIN itens i ON i.id = vi.item_id
            WHERE v.evento_id = $1 GROUP BY i.id ORDER BY quantidade DESC, i.nome LIMIT 5`, [id]),
    query(`SELECT count(*) AS emitidas,
                  count(*) FILTER (WHERE f.status = 'cancelada') AS canceladas,
                  count(*) FILTER (WHERE f.status = 'emitida' AND EXISTS (
                    SELECT 1 FROM baixas b WHERE b.evento_id = f.evento_id AND b.codigo = f.codigo AND b.valida)) AS baixadas
             FROM fichas f WHERE f.evento_id = $1`, [id]),
    query(`SELECT id, numero, nome, modo, ultimo_contato, revogado,
                  COALESCE(ultimo_contato > now() - interval '2 minutes', false) AS online
             FROM aparelhos WHERE evento_id = $1 ORDER BY numero`, [id]),
    query('SELECT count(*) AS abertos FROM alertas WHERE evento_id = $1 AND NOT resolvido', [id]),
  ]);
  res.json({
    ...vendas.rows[0],
    por_setor: setores.rows,
    top_itens: top.rows,
    fichas: fichas.rows[0],
    aparelhos: aparelhos.rows,
    alertas_abertos: alertas.rows[0].abertos,
  });
});

router.get('/eventos/:id/relatorios/itens', async (req, res) => {
  const { id, f } = await preparar(req);
  const { where, params } = filtro(id, f, { setor: 'i.setor_id' });
  const { rows } = await query(
    `SELECT i.id AS item_id, i.codigo, i.nome AS item, s.nome AS setor,
            sum(vi.quantidade) AS quantidade, sum(vi.quantidade * vi.preco_unitario_centavos) AS total_centavos
       FROM venda_itens vi JOIN vendas v ON v.id = vi.venda_id JOIN itens i ON i.id = vi.item_id JOIN setores s ON s.id = i.setor_id
      WHERE ${where} GROUP BY i.id, s.id ORDER BY total_centavos DESC, i.nome`,
    params,
  );
  responder(res, f, 'vendas-por-item', [
    { key: 'setor', label: 'Setor' }, { key: 'codigo', label: 'Código' }, { key: 'item', label: 'Item' },
    { key: 'quantidade', label: 'Quantidade' }, { key: 'total_centavos', label: 'Total (centavos)' },
  ], rows);
});

router.get('/eventos/:id/relatorios/pagamentos', async (req, res) => {
  const { id, f } = await preparar(req);
  const { where, params } = filtro(id, f);
  const { rows } = await query(
    `SELECT p.forma, count(DISTINCT v.id) AS vendas, sum(p.valor_centavos) AS total_centavos
       FROM pagamentos p JOIN vendas v ON v.id = p.venda_id WHERE ${where} GROUP BY p.forma ORDER BY p.forma`,
    params,
  );
  responder(res, f, 'vendas-por-pagamento', [
    { key: 'forma', label: 'Forma' }, { key: 'vendas', label: 'Vendas' }, { key: 'total_centavos', label: 'Total (centavos)' },
  ], rows);
});

router.get('/eventos/:id/relatorios/horas', async (req, res) => {
  const { id, f } = await preparar(req);
  const { where, params } = filtro(id, f);
  params.push(config.timezone);
  const { rows } = await query(
    `SELECT to_char(date_trunc('hour', v.criada_em AT TIME ZONE $${params.length}), 'YYYY-MM-DD HH24:00') AS hora,
            count(*) AS vendas, sum(v.total_centavos) AS total_centavos
       FROM vendas v WHERE ${where} GROUP BY 1 ORDER BY 1`,
    params,
  );
  responder(res, f, 'vendas-por-hora', [
    { key: 'hora', label: 'Hora' }, { key: 'vendas', label: 'Vendas' }, { key: 'total_centavos', label: 'Total (centavos)' },
  ], rows);
});

router.get('/eventos/:id/relatorios/caixas', async (req, res) => {
  const { id, f } = await preparar(req);
  const { where, params } = filtro(id, f);
  const { rows } = await query(
    `SELECT a.id AS aparelho_id, a.numero, a.nome AS aparelho, o.id AS operador_id, o.nome AS operador,
            count(*) AS vendas, sum(v.total_centavos) AS total_centavos
       FROM vendas v JOIN aparelhos a ON a.id = v.aparelho_id JOIN operadores o ON o.id = v.operador_id
      WHERE ${where} GROUP BY a.id, o.id ORDER BY a.numero, o.nome`,
    params,
  );
  responder(res, f, 'vendas-por-caixa', [
    { key: 'numero', label: 'Caixa' }, { key: 'aparelho', label: 'Aparelho' }, { key: 'operador', label: 'Operador' },
    { key: 'vendas', label: 'Vendas' }, { key: 'total_centavos', label: 'Total (centavos)' },
  ], rows);
});

router.get('/eventos/:id/relatorios/fichas', async (req, res) => {
  const { id, f } = await preparar(req);
  const { where, params } = filtro(id, f, { campoData: 'f.criada_em', setor: 'f.setor_id', canceladas: true });
  const { rows } = await query(
    `SELECT s.id AS setor_id, s.nome AS setor,
            count(*) AS emitidas,
            count(*) FILTER (WHERE f.status = 'cancelada') AS canceladas,
            count(*) FILTER (WHERE f.status = 'emitida' AND b.codigo IS NOT NULL) AS baixadas,
            count(*) FILTER (WHERE f.status = 'emitida' AND b.codigo IS NULL) AS pendentes
       FROM fichas f
       JOIN vendas v ON v.id = f.venda_id JOIN setores s ON s.id = f.setor_id
       LEFT JOIN (SELECT DISTINCT evento_id, codigo FROM baixas WHERE valida) b ON b.evento_id = f.evento_id AND b.codigo = f.codigo
      WHERE ${where} GROUP BY s.id ORDER BY s.ordem, s.nome`,
    params,
  );
  responder(res, f, 'fichas-por-setor', [
    { key: 'setor', label: 'Setor' }, { key: 'emitidas', label: 'Emitidas' }, { key: 'baixadas', label: 'Baixadas' },
    { key: 'pendentes', label: 'Pendentes' }, { key: 'canceladas', label: 'Canceladas' },
  ], rows);
});

router.get('/eventos/:id/relatorios/reimpressoes', async (req, res) => {
  const { id, f } = await preparar(req);
  const { where, params } = filtro(id, f, { campoData: 'r.criada_em', canceladas: true });
  const { rows } = await query(
    `SELECT r.id, f.codigo, a.numero AS caixa, o.nome AS operador, r.criada_em
       FROM reimpressoes r JOIN fichas f ON f.id = r.ficha_id JOIN vendas v ON v.id = f.venda_id JOIN aparelhos a ON a.id = r.aparelho_id JOIN operadores o ON o.id = r.operador_id
      WHERE ${where} ORDER BY r.criada_em DESC`,
    params,
  );
  responder(res, f, 'reimpressoes', [
    { key: 'criada_em', label: 'Quando' }, { key: 'codigo', label: 'Ficha' }, { key: 'caixa', label: 'Caixa' }, { key: 'operador', label: 'Operador' },
  ], rows);
});

// ---- alertas

router.get('/eventos/:id/alertas', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { resolvido } = parse(z.object({ resolvido: z.enum(['true', 'false']).optional() }), req.query);
  await getEvento({ query }, req.user.organizacaoId, id);
  const params = [id];
  let extra = '';
  if (resolvido) { params.push(resolvido === 'true'); extra = 'AND resolvido = $2'; }
  const { rows } = await query(`SELECT * FROM alertas WHERE evento_id = $1 ${extra} ORDER BY criado_em DESC`, params);
  res.json(rows);
});

router.patch('/alertas/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { resolvido } = parse(z.object({ resolvido: z.boolean() }), req.body);
  const alerta = await tx(async (db) => {
    const { rows } = await db.query(
      `UPDATE alertas a SET resolvido = $2,
              resolvido_em = CASE WHEN $2 THEN now() END, resolvido_por = CASE WHEN $2 THEN $4::uuid END
         FROM eventos e WHERE a.id = $1 AND e.id = a.evento_id AND e.organizacao_id = $3 RETURNING a.*`,
      [id, resolvido, req.user.organizacaoId, req.user.id],
    );
    if (!rows[0]) throw notFound('Alerta');
    await auditUser(db, req.user, { eventoId: rows[0].evento_id, acao: resolvido ? 'resolver' : 'reabrir', entidade: 'alerta', entidadeId: id });
    return rows[0];
  });
  res.json(alerta);
});

// ---- sessões de caixa

router.get('/eventos/:id/sessoes-caixa', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await getEvento({ query }, req.user.organizacaoId, id);
  const { rows } = await query(
    `SELECT sc.id, sc.aparelho_id, a.numero AS caixa, sc.operador_id, o.nome AS operador,
            sc.aberta_em, sc.fechada_em, sc.abertura_centavos,
            p.dinheiro AS dinheiro_centavos, p.pix AS pix_centavos, p.debito AS debito_centavos, p.credito AS credito_centavos,
            m.suprimentos AS suprimentos_centavos, m.sangrias AS sangrias_centavos,
            sc.abertura_centavos + p.dinheiro + m.suprimentos - m.sangrias AS esperado_centavos,
            sc.informado_centavos,
            sc.informado_centavos - (sc.abertura_centavos + p.dinheiro + m.suprimentos - m.sangrias) AS diferenca_centavos
       FROM sessoes_caixa sc
       JOIN aparelhos a ON a.id = sc.aparelho_id JOIN operadores o ON o.id = sc.operador_id
       CROSS JOIN LATERAL (
         SELECT COALESCE(sum(pg.valor_centavos) FILTER (WHERE pg.forma = 'dinheiro'), 0) AS dinheiro,
                COALESCE(sum(pg.valor_centavos) FILTER (WHERE pg.forma = 'pix'), 0) AS pix,
                COALESCE(sum(pg.valor_centavos) FILTER (WHERE pg.forma = 'debito'), 0) AS debito,
                COALESCE(sum(pg.valor_centavos) FILTER (WHERE pg.forma = 'credito'), 0) AS credito
           FROM pagamentos pg JOIN vendas v ON v.id = pg.venda_id WHERE v.sessao_id = sc.id AND v.status = 'ativa') p
       CROSS JOIN LATERAL (
         SELECT COALESCE(sum(mc.valor_centavos) FILTER (WHERE mc.tipo = 'suprimento'), 0) AS suprimentos,
                COALESCE(sum(mc.valor_centavos) FILTER (WHERE mc.tipo = 'sangria'), 0) AS sangrias
           FROM movimentos_caixa mc WHERE mc.sessao_id = sc.id) m
      WHERE sc.evento_id = $1 ORDER BY sc.aberta_em DESC`,
    [id],
  );
  res.json(rows);
});

// ---- conciliação de Pix e cartão

const FORMAS = ['pix', 'debito', 'credito'];

const registradoPorForma = async (db, eventoId) => {
  const { rows } = await db.query(
    `SELECT p.forma, sum(p.valor_centavos) AS total FROM pagamentos p JOIN vendas v ON v.id = p.venda_id
      WHERE v.evento_id = $1 AND v.status = 'ativa' AND p.forma <> 'dinheiro' GROUP BY p.forma`,
    [eventoId],
  );
  return Object.fromEntries(FORMAS.map((forma) => [forma, rows.find((r) => r.forma === forma)?.total ?? 0]));
};

router.get('/eventos/:id/conciliacoes', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await getEvento({ query }, req.user.organizacaoId, id);
  const registrado = await registradoPorForma({ query }, id);
  const { rows: lancamentos } = await query(
    `SELECT c.*, u.nome AS usuario FROM conciliacoes c JOIN usuarios u ON u.id = c.usuario_id
      WHERE c.evento_id = $1 ORDER BY c.criado_em DESC, c.id`,
    [id],
  );
  const formas = FORMAS.map((forma) => {
    const ultimo = lancamentos.find((l) => l.forma === forma);
    const conferido = ultimo ? ultimo.conferido_centavos : null;
    return { forma, registrado_centavos: registrado[forma], conferido_centavos: conferido, diferenca_centavos: conferido === null ? null : conferido - registrado[forma] };
  });
  res.json({ formas, lancamentos });
});

router.post('/eventos/:id/conciliacoes', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const data = parse(z.object({ forma: z.enum(FORMAS), conferido_centavos: centavos, observacao: z.string().trim().max(500).optional() }), req.body);
  const lancamento = await tx(async (db) => {
    await getEvento(db, req.user.organizacaoId, id);
    const registrado = await registradoPorForma(db, id);
    const { rows } = await db.query(
      `INSERT INTO conciliacoes (evento_id, forma, registrado_centavos, conferido_centavos, observacao, usuario_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [id, data.forma, registrado[data.forma], data.conferido_centavos, data.observacao ?? null, req.user.id],
    );
    await auditUser(db, req.user, { eventoId: id, acao: 'conciliar', entidade: 'conciliacao', entidadeId: rows[0].id, dados: data });
    return rows[0];
  });
  res.status(201).json(lancamento);
});

// ---- auditoria

router.get('/auditoria', async (req, res) => {
  const f = parse(z.object({
    evento_id: uuid.optional(),
    antes: dataHora.optional(),
    limite: z.coerce.number().int().min(1).max(500).default(100),
  }), req.query);
  const params = [req.user.organizacaoId];
  const where = ['organizacao_id = $1'];
  if (f.evento_id) {
    await getEvento({ query }, req.user.organizacaoId, f.evento_id);
    params.push(f.evento_id); where.push(`evento_id = $${params.length}`);
  }
  if (f.antes) { params.push(f.antes); where.push(`criado_em < $${params.length}`); }
  params.push(f.limite);
  const { rows } = await query(`SELECT * FROM auditoria WHERE ${where.join(' AND ')} ORDER BY criado_em DESC, id LIMIT $${params.length}`, params);
  res.json(rows);
});

export default router;
