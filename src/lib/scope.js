import { conflict, notFound } from '../errors.js';

/** Carrega um evento da organização ou lança 404. */
export async function getEvento(db, orgId, id) {
  const { rows } = await db.query('SELECT * FROM eventos WHERE id = $1 AND organizacao_id = $2', [id, orgId]);
  if (!rows[0]) throw notFound('Evento');
  return rows[0];
}

/** Bloqueia alterações em evento encerrado. */
export function assertEditavel(evento) {
  if (evento.status === 'encerrado') throw conflict('Evento encerrado não pode ser alterado');
}

export async function getSetor(db, orgId, id) {
  const { rows } = await db.query(
    `SELECT s.*, e.status AS evento_status FROM setores s JOIN eventos e ON e.id = s.evento_id
      WHERE s.id = $1 AND e.organizacao_id = $2`,
    [id, orgId],
  );
  if (!rows[0]) throw notFound('Setor');
  return rows[0];
}

export async function getItem(db, orgId, id) {
  const { rows } = await db.query(
    `SELECT i.*, e.status AS evento_status FROM itens i JOIN eventos e ON e.id = i.evento_id
      WHERE i.id = $1 AND e.organizacao_id = $2`,
    [id, orgId],
  );
  if (!rows[0]) throw notFound('Item');
  return rows[0];
}

export async function getAparelho(db, orgId, id) {
  const { rows } = await db.query(
    `SELECT a.*, e.status AS evento_status FROM aparelhos a JOIN eventos e ON e.id = a.evento_id
      WHERE a.id = $1 AND e.organizacao_id = $2`,
    [id, orgId],
  );
  if (!rows[0]) throw notFound('Aparelho');
  return rows[0];
}

/** Incrementa a versão do catálogo para os aparelhos saberem que precisam baixá-lo de novo. */
export const bumpCatalogo = (db, eventoId) =>
  db.query('UPDATE eventos SET catalogo_versao = catalogo_versao + 1 WHERE id = $1', [eventoId]);

export const bumpCatalogoOrg = (db, orgId) =>
  db.query("UPDATE eventos SET catalogo_versao = catalogo_versao + 1 WHERE organizacao_id = $1 AND status <> 'encerrado'", [orgId]);
