import { conflict, badRequest, HttpError, notFound } from '../errors.js';
import { brCode } from '../lib/pix.js';
import { pixDaPlataforma } from './pix.js';
import { diasDoEvento } from '../lib/periodo.js';
import { rand } from '../lib/crypto.js';

export const COMPRA_COLS = `id, evento_id, dias, caixas, caixas_dia_cobrados, valor_caixa_dia_centavos, total_centavos, txid, pix_copia_cola,
  status, comprovante, informada_paga_em, confirmada_em, cancelada_em, criada_em`;

/** Preço em vigor agora (o registro mais recente com vigente_desde no passado). */
export async function precoVigente(db) {
  const { rows } = await db.query(
    `SELECT valor_caixa_dia_centavos, minimo_centavos, max_dias, vigente_desde FROM precos_plataforma
      WHERE vigente_desde <= now() ORDER BY vigente_desde DESC LIMIT 1`,
  );
  return rows[0];
}

/** Novo preço (vale a partir de agora; compras já criadas mantêm o valor delas). */
export async function definirPreco(db, { valorCaixaDiaCentavos, minimoCentavos, maxDias }) {
  if (!Number.isInteger(valorCaixaDiaCentavos) || valorCaixaDiaCentavos <= 0) throw badRequest('Valor do caixa-dia inválido');
  const atual = await precoVigente(db);
  const { rows } = await db.query(
    `INSERT INTO precos_plataforma (valor_caixa_dia_centavos, minimo_centavos, max_dias) VALUES ($1, $2, $3)
     RETURNING valor_caixa_dia_centavos, minimo_centavos, max_dias, vigente_desde`,
    [valorCaixaDiaCentavos, minimoCentavos ?? atual.minimo_centavos, maxDias ?? atual.max_dias],
  );
  return rows[0];
}

const novoTxid = () => `FF${rand.token().replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 23)}`.padEnd(25, '0');

/**
 * Cria a cobrança para o evento ficar com `caixas` caixas em todos os dias dele.
 * Cobra só os caixas-dia que faltam em relação ao que já está pago; substitui uma cobrança pendente.
 */
export async function criarCompra(db, { evento, caixas, usuarioId }) {
  const pixPlataforma = pixDaPlataforma();
  if (!pixPlataforma.configurado) throw new HttpError(503, 'O pagamento por Pix ainda não está configurado na plataforma');
  const dias = diasDoEvento(evento.inicio, evento.fim);
  if (!dias) throw badRequest('Defina o primeiro e o último dia do evento antes de comprar');
  const preco = await precoVigente(db);
  if (dias > preco.max_dias) throw badRequest(`O evento tem ${dias} dias; o máximo por evento é ${preco.max_dias}. Fale com o suporte.`);
  if (caixas < evento.caixas_contratados) throw badRequest(`O evento já tem ${evento.caixas_contratados} caixas pagos. Informe ${evento.caixas_contratados} ou mais.`);
  const cobrados = dias * caixas - evento.dias_contratados * evento.caixas_contratados;
  if (cobrados <= 0) throw conflict('O evento já tem esses caixas e dias pagos');

  const { rows: abertas } = await db.query(
    "SELECT id, status FROM compras WHERE evento_id = $1 AND status IN ('pendente', 'aguardando_confirmacao') FOR UPDATE",
    [evento.id],
  );
  const aberta = abertas[0];
  if (aberta) {
    if (aberta.status === 'aguardando_confirmacao') {
      throw conflict('Há um pagamento informado aguardando confirmação. Aguarde ou cancele essa compra antes.');
    }
    await db.query("UPDATE compras SET status = 'cancelada', cancelada_em = now() WHERE id = $1", [aberta.id]);
  }

  const total = Math.max(cobrados * preco.valor_caixa_dia_centavos, preco.minimo_centavos);
  const txid = novoTxid();
  const pix = brCode({ chave: pixPlataforma.chave, nome: pixPlataforma.recebedor, cidade: pixPlataforma.cidade, valorCentavos: total, txid, descricao: `Ficha Facil ${evento.codigo}` });
  const { rows } = await db.query(
    `INSERT INTO compras (organizacao_id, evento_id, dias, caixas, caixas_dia_cobrados, valor_caixa_dia_centavos, total_centavos, txid, pix_copia_cola, criada_por)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${COMPRA_COLS}`,
    [evento.organizacao_id, evento.id, dias, caixas, cobrados, preco.valor_caixa_dia_centavos, total, txid, pix, usuarioId],
  );
  return rows[0];
}

/**
 * Confirma o pagamento (feito pelo dono da plataforma, pelo backoffice ou pelo script confirmar-pagamento).
 * O evento passa a ter os caixas e dias da compra.
 */
export async function confirmarCompra(db, idOuTxid, por) {
  const { rows: [c] } = await db.query(
    'SELECT * FROM compras WHERE id::text = $1 OR txid = $1 FOR UPDATE',
    [idOuTxid],
  );
  if (!c) throw notFound('Compra');
  if (c.status === 'paga') throw conflict('Esta compra já foi confirmada');
  if (c.status === 'cancelada') throw conflict('Esta compra foi cancelada');
  await db.query("UPDATE compras SET status = 'paga', confirmada_em = now(), confirmada_por = $2 WHERE id = $1", [c.id, por]);
  await db.query(
    'UPDATE eventos SET dias_contratados = GREATEST(dias_contratados, $2), caixas_contratados = GREATEST(caixas_contratados, $3) WHERE id = $1',
    [c.evento_id, c.dias, c.caixas],
  );
  const { rows } = await db.query(`SELECT ${COMPRA_COLS} FROM compras WHERE id = $1`, [c.id]);
  return rows[0];
}

/** Compras esperando confirmação (para o script e, depois, o backoffice). */
export async function comprasAguardando(db) {
  const { rows } = await db.query(
    `SELECT c.id, c.txid, c.total_centavos, c.dias, c.caixas, c.comprovante, c.informada_paga_em, c.status,
            e.nome AS evento, o.nome AS organizacao
       FROM compras c JOIN eventos e ON e.id = c.evento_id JOIN organizacoes o ON o.id = c.organizacao_id
      WHERE c.status IN ('pendente', 'aguardando_confirmacao')
      ORDER BY (c.status = 'aguardando_confirmacao') DESC, c.criada_em`,
  );
  return rows;
}

/** Verifica se o evento pode vender com o que tem pago: todos os dias e ao menos um caixa. */
export function assertContratado(evento) {
  const dias = diasDoEvento(evento.inicio, evento.fim);
  if (!dias) throw conflict('Defina o primeiro e o último dia do evento antes de ativar', { motivo: 'sem_datas' });
  if (evento.caixas_contratados < 1 || evento.dias_contratados < dias) {
    throw conflict('Compre os caixas-dia do evento antes de ativar as vendas', { motivo: 'sem_compra' });
  }
}

/** Limite de caixas: aparelhos de caixa ativos (não revogados) não passam do que o evento tem pago. */
export async function assertLimiteCaixas(db, eventoId, ignorarId = null) {
  const { rows: [e] } = await db.query('SELECT caixas_contratados FROM eventos WHERE id = $1', [eventoId]);
  const { rows: [{ n }] } = await db.query(
    "SELECT count(*) AS n FROM aparelhos WHERE evento_id = $1 AND modo = 'caixa' AND NOT revogado AND id IS DISTINCT FROM $2",
    [eventoId, ignorarId],
  );
  if (n + 1 > e.caixas_contratados) {
    throw conflict(
      e.caixas_contratados
        ? `O evento tem ${e.caixas_contratados} ${e.caixas_contratados === 1 ? 'caixa pago' : 'caixas pagos'}. Compre mais caixas ou revogue um aparelho de caixa.`
        : 'Compre os caixas-dia do evento antes de cadastrar os caixas. Balcões não pagam.',
      { motivo: 'limite_caixas' },
    );
  }
}
