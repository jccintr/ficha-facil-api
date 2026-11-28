import { z } from 'zod';
import { tx } from '../db.js';
import { HttpError, toResponse } from '../errors.js';
import { centavos, dataHora, uuid } from '../validate.js';
import { audit } from '../lib/audit.js';
import { parseCodigo } from '../lib/ficha.js';
import { sum } from '../lib/money.js';
import { TREINO } from './treino.js';

// ---- formato do push

const LIMITE = 500;
const lista = (schema) => z.array(schema).max(LIMITE).default([]);
const texto = (max) => z.string().trim().max(max).nullable().optional();

const sessao = z.object({
  id: uuid,
  operador_id: uuid,
  abertura_centavos: centavos,
  aberta_em: dataHora,
  fechada_em: dataHora.nullable().optional(),
  informado_centavos: centavos.nullable().optional(),
});

const movimento = z.object({
  id: uuid,
  sessao_id: uuid,
  tipo: z.enum(['sangria', 'suprimento']),
  valor_centavos: z.number().int().positive(),
  observacao: texto(200),
  operador_id: uuid,
  criado_em: dataHora,
});

const venda = z.object({
  id: uuid,
  sessao_id: uuid,
  operador_id: uuid,
  numero_local: z.number().int().positive(),
  nome_cliente: texto(40),
  total_centavos: centavos,
  troco_centavos: centavos.default(0),
  criada_em: dataHora,
  itens: z.array(z.object({
    id: uuid,
    item_id: uuid,
    quantidade: z.number().int().positive().max(999),
    preco_unitario_centavos: centavos,
  })).min(1).max(100),
  pagamentos: z.array(z.object({
    id: uuid,
    forma: z.enum(['dinheiro', 'pix', 'debito', 'credito']),
    valor_centavos: z.number().int().positive(),
    recebido_centavos: centavos.nullable().optional(),
  })).max(10),
  // cada ficha leva um ou mais itens da venda, todos do mesmo setor
  fichas: z.array(z.object({
    id: uuid,
    codigo: z.string(),
    valor_centavos: centavos,
    tem_canhoto: z.boolean(),
    itens: z.array(z.object({ venda_item_id: uuid, quantidade: z.number().int().positive() })).min(1).max(100),
  })).min(1).max(1000),
});

const cancelamento = z.object({ venda_id: uuid, cancelada_por: uuid, cancelada_em: dataHora, motivo: z.string().trim().min(1).max(200) });
const reimpressao = z.object({ id: uuid, ficha_id: uuid, operador_id: uuid, criada_em: dataHora });
const baixa = z.object({
  id: uuid,
  codigo: z.string(),
  operador_id: uuid,
  baixada_em: dataHora,
  valida: z.boolean(),
  motivo_recusa: texto(60),
});

export const pushSchema = z.object({
  sessoes: lista(sessao),
  movimentos: lista(movimento),
  vendas: lista(venda),
  cancelamentos: lista(cancelamento),
  reimpressoes: lista(reimpressao),
  baixas: lista(baixa),
});

// ---- regras

const recusa = (msg) => new HttpError(422, msg);

function exigirModo(device, modo) {
  if (device.modo !== modo) throw recusa(`Operação permitida só para aparelho de ${modo === 'caixa' ? 'caixa' : 'balcão'}`);
}

async function contexto(db, device) {
  const ops = await db.query('SELECT id, papel, ativo FROM operadores WHERE organizacao_id = $1', [device.organizacaoId]);
  const itens = await db.query(
    `SELECT i.id, i.codigo, i.setor_id, s.prefixo, s.tipo FROM itens i JOIN setores s ON s.id = i.setor_id WHERE i.evento_id = $1`,
    [device.eventoId],
  );
  return { operadores: new Map(ops.rows.map((o) => [o.id, o])), itens: new Map(itens.rows.map((i) => [i.id, i])) };
}

function operador(ctx, id) {
  const op = ctx.operadores.get(id);
  if (!op) throw recusa('Operador desconhecido');
  return op;
}

async function sessaoDoAparelho(db, device, id) {
  const { rows } = await db.query('SELECT id FROM sessoes_caixa WHERE id = $1 AND aparelho_id = $2', [id, device.id]);
  if (!rows[0]) throw recusa('Sessão de caixa não encontrada para este aparelho');
}

async function salvarSessao(db, device, ctx, s) {
  exigirModo(device, 'caixa');
  operador(ctx, s.operador_id);
  const fechada = s.fechada_em != null;
  if (fechada !== (s.informado_centavos != null)) throw recusa('Fechamento exige data e valor informado');
  const { rowCount } = await db.query(
    `INSERT INTO sessoes_caixa (id, evento_id, aparelho_id, operador_id, abertura_centavos, aberta_em, fechada_em, informado_centavos)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET
       fechada_em = COALESCE(sessoes_caixa.fechada_em, EXCLUDED.fechada_em),
       informado_centavos = COALESCE(sessoes_caixa.informado_centavos, EXCLUDED.informado_centavos)
     WHERE sessoes_caixa.aparelho_id = EXCLUDED.aparelho_id`,
    [s.id, device.eventoId, device.id, s.operador_id, s.abertura_centavos, s.aberta_em, s.fechada_em ?? null, s.informado_centavos ?? null],
  );
  if (!rowCount) throw recusa('Sessão pertence a outro aparelho');
}

async function salvarMovimento(db, device, ctx, m) {
  exigirModo(device, 'caixa');
  operador(ctx, m.operador_id);
  await sessaoDoAparelho(db, device, m.sessao_id);
  await db.query(
    `INSERT INTO movimentos_caixa (id, sessao_id, tipo, valor_centavos, observacao, operador_id, criado_em)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
    [m.id, m.sessao_id, m.tipo, m.valor_centavos, m.observacao ?? null, m.operador_id, m.criado_em],
  );
}

/** Confere se a venda é coerente: totais, pagamentos, troco e as fichas geradas para cada item. */
export function conferirVenda(device, ctx, v) {
  const total = sum(v.itens, (i) => i.quantidade * i.preco_unitario_centavos);
  if (total !== v.total_centavos) throw recusa('Total da venda não confere com os itens');
  if (sum(v.pagamentos, (p) => p.valor_centavos) !== total) throw recusa('Pagamentos não fecham o total da venda');
  let troco = 0;
  for (const p of v.pagamentos) {
    if (p.forma === 'dinheiro') {
      if (p.recebido_centavos == null || p.recebido_centavos < p.valor_centavos) throw recusa('Valor recebido em dinheiro inválido');
      troco += p.recebido_centavos - p.valor_centavos;
    } else if (p.recebido_centavos != null) {
      throw recusa('Valor recebido só se aplica a dinheiro');
    }
  }
  if (troco !== v.troco_centavos) throw recusa('Troco não confere');

  const vendaItens = new Map(v.itens.map((i) => [i.id, i]));
  for (const vi of v.itens) if (!ctx.itens.has(vi.item_id)) throw recusa('Item não pertence a este evento');
  const distribuido = new Map(v.itens.map((i) => [i.id, 0]));
  for (const f of v.fichas) {
    const setores = new Set();
    let valor = 0;
    for (const fi of f.itens) {
      const vi = vendaItens.get(fi.venda_item_id);
      if (!vi) throw recusa('Ficha aponta para item que não está na venda');
      const item = ctx.itens.get(vi.item_id);
      setores.add(item.setor_id);
      distribuido.set(vi.id, distribuido.get(vi.id) + fi.quantidade);
      valor += fi.quantidade * vi.preco_unitario_centavos;
    }
    if (setores.size > 1) throw recusa('Uma ficha só pode ter itens do mesmo setor');
    const item = ctx.itens.get(vendaItens.get(f.itens[0].venda_item_id).item_id);
    const c = parseCodigo(f.codigo);
    if (!c || c.prefixo !== item.prefixo || c.caixa !== device.numero) throw recusa(`Código de ficha inválido: ${f.codigo}`);
    if (f.tem_canhoto !== (item.tipo === 'preparo')) throw recusa('Canhoto só existe (e é obrigatório) em itens de preparo');
    if (f.valor_centavos !== valor) throw recusa('Valor da ficha não confere');
  }
  for (const vi of v.itens) {
    if (distribuido.get(vi.id) !== vi.quantidade) throw recusa('Fichas não correspondem à quantidade dos itens');
  }
}

async function salvarVenda(db, device, ctx, v) {
  exigirModo(device, 'caixa');
  const existe = await db.query('SELECT aparelho_id FROM vendas WHERE id = $1', [v.id]);
  if (existe.rows[0]) {
    if (existe.rows[0].aparelho_id !== device.id) throw recusa('Venda pertence a outro aparelho');
    return; // já sincronizada
  }
  operador(ctx, v.operador_id);
  await sessaoDoAparelho(db, device, v.sessao_id);
  conferirVenda(device, ctx, v);
  if (device.treino) {
    // trava o evento para duas vendas simultâneas não passarem juntas do limite
    const { rows: [ev] } = await db.query('SELECT (SELECT count(*) FROM fichas WHERE evento_id = e.id) AS n FROM eventos e WHERE e.id = $1 FOR UPDATE', [device.eventoId]);
    if (ev.n + v.fichas.length > TREINO.fichas) throw recusa(`Limite do treino: ${TREINO.fichas} fichas`);
  }
  await db.query(
    `INSERT INTO vendas (id, evento_id, sessao_id, aparelho_id, operador_id, numero_local, nome_cliente, total_centavos, troco_centavos, criada_em)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [v.id, device.eventoId, v.sessao_id, device.id, v.operador_id, v.numero_local, v.nome_cliente || null, v.total_centavos, v.troco_centavos, v.criada_em],
  );
  for (const i of v.itens) {
    await db.query(
      'INSERT INTO venda_itens (id, venda_id, item_id, quantidade, preco_unitario_centavos) VALUES ($1, $2, $3, $4, $5)',
      [i.id, v.id, i.item_id, i.quantidade, i.preco_unitario_centavos],
    );
  }
  for (const p of v.pagamentos) {
    await db.query(
      'INSERT INTO pagamentos (id, venda_id, forma, valor_centavos, recebido_centavos) VALUES ($1, $2, $3, $4, $5)',
      [p.id, v.id, p.forma, p.valor_centavos, p.recebido_centavos ?? null],
    );
  }
  const itemDe = new Map(v.itens.map((i) => [i.id, ctx.itens.get(i.item_id)]));
  for (const f of v.fichas) {
    await db.query(
      `INSERT INTO fichas (id, evento_id, venda_id, setor_id, codigo, quantidade, valor_centavos, tem_canhoto, criada_em)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [f.id, device.eventoId, v.id, itemDe.get(f.itens[0].venda_item_id).setor_id, f.codigo, sum(f.itens, (fi) => fi.quantidade), f.valor_centavos, f.tem_canhoto, v.criada_em],
    );
    for (const fi of f.itens) {
      await db.query('INSERT INTO ficha_itens (ficha_id, venda_item_id, quantidade) VALUES ($1, $2, $3)', [f.id, fi.venda_item_id, fi.quantidade]);
    }
  }
}

async function salvarCancelamento(db, device, ctx, c) {
  exigirModo(device, 'caixa');
  const { rows } = await db.query('SELECT id, aparelho_id, status FROM vendas WHERE id = $1', [c.venda_id]);
  const v = rows[0];
  if (!v || v.aparelho_id !== device.id) throw recusa('Venda não encontrada para este aparelho');
  if (v.status === 'cancelada') return;
  if (operador(ctx, c.cancelada_por).papel !== 'supervisor') throw recusa('Cancelamento exige supervisor');
  await db.query(
    "UPDATE vendas SET status = 'cancelada', cancelada_em = $2, cancelada_por = $3, motivo_cancelamento = $4 WHERE id = $1",
    [c.venda_id, c.cancelada_em, c.cancelada_por, c.motivo],
  );
  const fichas = await db.query(
    "UPDATE fichas SET status = 'cancelada' WHERE venda_id = $1 RETURNING codigo",
    [c.venda_id],
  );
  const codigos = fichas.rows.map((f) => f.codigo).sort();
  const baixadas = await db.query(
    'SELECT DISTINCT codigo FROM baixas WHERE evento_id = $1 AND valida AND codigo = ANY($2) ORDER BY codigo',
    [device.eventoId, codigos],
  );
  for (const b of baixadas.rows) {
    await db.query(
      "INSERT INTO alertas (evento_id, tipo, codigo, detalhes) VALUES ($1, 'cancelamento_apos_baixa', $2, $3)",
      [device.eventoId, b.codigo, { venda_id: c.venda_id }],
    );
  }
  await db.query("INSERT INTO feed (evento_id, tipo, dados) VALUES ($1, 'cancelamento', $2)", [device.eventoId, { venda_id: c.venda_id, codigos }]);
  await audit(db, {
    organizacaoId: device.organizacaoId, eventoId: device.eventoId, atorTipo: 'operador', atorId: c.cancelada_por,
    acao: 'cancelar', entidade: 'venda', entidadeId: c.venda_id, dados: { motivo: c.motivo, codigos, aparelho: device.numero },
  });
}

async function salvarReimpressao(db, device, ctx, r) {
  exigirModo(device, 'caixa');
  operador(ctx, r.operador_id);
  const { rows } = await db.query(
    'SELECT f.id, f.codigo FROM fichas f JOIN vendas v ON v.id = f.venda_id WHERE f.id = $1 AND v.aparelho_id = $2',
    [r.ficha_id, device.id],
  );
  if (!rows[0]) throw recusa('Ficha não encontrada para este aparelho');
  const ins = await db.query(
    'INSERT INTO reimpressoes (id, ficha_id, aparelho_id, operador_id, criada_em) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING',
    [r.id, r.ficha_id, device.id, r.operador_id, r.criada_em],
  );
  if (!ins.rowCount) return;
  await db.query('UPDATE fichas SET impressoes = impressoes + 1 WHERE id = $1', [r.ficha_id]);
  await audit(db, {
    organizacaoId: device.organizacaoId, eventoId: device.eventoId, atorTipo: 'operador', atorId: r.operador_id,
    acao: 'reimprimir', entidade: 'ficha', entidadeId: r.ficha_id, dados: { codigo: rows[0].codigo, aparelho: device.numero },
  });
}

async function salvarBaixa(db, device, ctx, b) {
  exigirModo(device, 'balcao');
  operador(ctx, b.operador_id);
  if (!parseCodigo(b.codigo)) throw recusa(`Código de ficha inválido: ${b.codigo}`);
  if (!b.valida && !b.motivo_recusa) throw recusa('Baixa recusada exige o motivo');
  const ins = await db.query(
    `INSERT INTO baixas (id, evento_id, codigo, aparelho_id, operador_id, baixada_em, valida, motivo_recusa)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
    [b.id, device.eventoId, b.codigo, device.id, b.operador_id, b.baixada_em, b.valida, b.valida ? null : b.motivo_recusa],
  );
  if (!ins.rowCount || !b.valida) return;
  // serializa baixas do mesmo código para a detecção de duplicidade ser confiável
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${device.eventoId}:${b.codigo}`]);
  const { rows: validas } = await db.query(
    'SELECT id, aparelho_id, baixada_em FROM baixas WHERE evento_id = $1 AND codigo = $2 AND valida ORDER BY baixada_em, synced_at, id',
    [device.eventoId, b.codigo],
  );
  if (validas.length > 1) {
    await db.query('UPDATE baixas SET duplicada = (id <> $3) WHERE evento_id = $1 AND codigo = $2 AND valida', [device.eventoId, b.codigo, validas[0].id]);
    await db.query(
      "INSERT INTO alertas (evento_id, tipo, codigo, detalhes) VALUES ($1, 'baixa_duplicada', $2, $3)",
      [device.eventoId, b.codigo, { baixas: validas.map((x) => ({ id: x.id, aparelho_id: x.aparelho_id, baixada_em: x.baixada_em })) }],
    );
  }
  await db.query(
    "INSERT INTO feed (evento_id, tipo, dados) VALUES ($1, 'baixa', $2)",
    [device.eventoId, { codigo: b.codigo, baixada_em: b.baixada_em, aparelho_id: device.id, aparelho_numero: device.numero, aparelho_nome: device.nome }],
  );
}

const ETAPAS = [
  ['sessoes', salvarSessao, (x) => x.id],
  ['movimentos', salvarMovimento, (x) => x.id],
  ['vendas', salvarVenda, (x) => x.id],
  ['cancelamentos', salvarCancelamento, (x) => x.venda_id],
  ['reimpressoes', salvarReimpressao, (x) => x.id],
  ['baixas', salvarBaixa, (x) => x.id],
];

/**
 * Processa o lote enviado pelo aparelho. Cada registro roda na sua própria transação: um registro recusado
 * não impede os outros. Reenviar um registro já aceito não duplica nada.
 */
export async function push(device, payload) {
  if (device.eventoStatus === 'rascunho') throw new HttpError(409, 'O evento ainda não foi ativado');
  const ctx = await tx((db) => contexto(db, device));
  const aceitos = {};
  const rejeitados = [];
  for (const [tipo, salvar, chave] of ETAPAS) {
    aceitos[tipo] = [];
    for (const registro of payload[tipo]) {
      try {
        await tx((db) => salvar(db, device, ctx, registro));
        aceitos[tipo].push(chave(registro));
      } catch (err) {
        const { status, body } = toResponse(err);
        if (status === 500) throw err;
        rejeitados.push({ tipo, id: chave(registro), erro: body.erro });
      }
    }
  }
  return { aceitos, rejeitados };
}

export const pullSchema = z.object({
  desde: z.coerce.number().int().min(0).default(0),
  limite: z.coerce.number().int().min(1).max(1000).default(500),
});

export async function pull(db, device, { desde, limite }) {
  const { rows } = await db.query(
    'SELECT seq, tipo, dados, criado_em FROM feed WHERE evento_id = $1 AND seq > $2 ORDER BY seq LIMIT $3',
    [device.eventoId, desde, limite],
  );
  const { rows: [ev] } = await db.query('SELECT catalogo_versao, status FROM eventos WHERE id = $1', [device.eventoId]);
  return {
    eventos: rows,
    cursor: rows.length ? rows.at(-1).seq : desde,
    mais: rows.length === limite,
    catalogo_versao: ev.catalogo_versao,
    evento_status: ev.status,
    servidor_em: new Date().toISOString(),
  };
}

