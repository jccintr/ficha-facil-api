import { conflict } from '../errors.js';
import { assertEditavel } from '../lib/scope.js';

/** Limites do modo treino. */
export const TREINO = { fichas: 15, caixas: 1, balcoes: 1 };

/**
 * Liga o treino num evento em preparação: o evento passa a aceitar vendas (marcadas TREINO no app),
 * sem compra. Só uma vez por organização.
 */
export async function iniciarTreino(db, evento) {
  if (evento.status !== 'rascunho') throw conflict('O treino só pode ser feito num evento em preparação');
  const { rows: [org] } = await db.query('SELECT treino_usado_em FROM organizacoes WHERE id = $1 FOR UPDATE', [evento.organizacao_id]);
  if (org.treino_usado_em) throw conflict('A sua organização já usou o treino', { motivo: 'treino_usado' });
  const { rows: [{ n }] } = await db.query('SELECT count(*) AS n FROM itens WHERE evento_id = $1 AND ativo', [evento.id]);
  if (n === 0) throw conflict('Coloque ao menos um item à venda antes de treinar');
  const { rows: [{ caixas }] } = await db.query("SELECT count(*) AS caixas FROM aparelhos WHERE evento_id = $1 AND modo = 'caixa' AND NOT revogado", [evento.id]);
  if (caixas > TREINO.caixas) throw conflict(`O treino usa só ${TREINO.caixas} caixa. Revogue ou exclua os outros antes.`);
  await db.query('UPDATE organizacoes SET treino_usado_em = now() WHERE id = $1', [evento.organizacao_id]);
  await db.query("UPDATE eventos SET treino = true, status = 'ativo', catalogo_versao = catalogo_versao + 1 WHERE id = $1", [evento.id]);
}

/**
 * Encerra o treino: apaga tudo o que foi vendido e baixado no teste, tira os aparelhos (para parear de novo
 * no evento de verdade) e devolve o evento para preparação. Cardápio e dados do evento ficam.
 */
export async function encerrarTreino(db, evento) {
  if (!evento.treino) throw conflict('Este evento não está em treino');
  const id = evento.id;
  await db.query('DELETE FROM feed WHERE evento_id = $1', [id]);
  await db.query('DELETE FROM alertas WHERE evento_id = $1', [id]);
  await db.query('DELETE FROM baixas WHERE evento_id = $1', [id]);
  await db.query('DELETE FROM reimpressoes r USING fichas f WHERE f.id = r.ficha_id AND f.evento_id = $1', [id]);
  await db.query('DELETE FROM fichas WHERE evento_id = $1', [id]);
  await db.query('DELETE FROM vendas WHERE evento_id = $1', [id]); // itens e pagamentos vão junto
  await db.query('DELETE FROM movimentos_caixa m USING sessoes_caixa s WHERE s.id = m.sessao_id AND s.evento_id = $1', [id]);
  await db.query('DELETE FROM conciliacoes WHERE evento_id = $1', [id]);
  await db.query('DELETE FROM sessoes_caixa WHERE evento_id = $1', [id]);
  await db.query('DELETE FROM aparelhos WHERE evento_id = $1', [id]);
  await db.query("UPDATE eventos SET treino = false, status = 'rascunho', catalogo_versao = catalogo_versao + 1 WHERE id = $1", [id]);
}

/** Limite de aparelhos no treino (1 caixa e 1 balcão ativos). */
export async function assertLimiteTreino(db, eventoId, modo, ignorarId = null) {
  const { rows: [{ n }] } = await db.query(
    'SELECT count(*) AS n FROM aparelhos WHERE evento_id = $1 AND modo = $2 AND NOT revogado AND id IS DISTINCT FROM $3',
    [eventoId, modo, ignorarId],
  );
  const max = modo === 'caixa' ? TREINO.caixas : TREINO.balcoes;
  if (n + 1 > max) throw conflict(`No treino vale ${max} ${modo === 'caixa' ? 'caixa' : 'balcão'}.`, { motivo: 'limite_treino' });
}
