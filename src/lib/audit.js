/** Registra uma ação na trilha de auditoria. */
export function audit(db, { organizacaoId, eventoId = null, atorTipo, atorId, acao, entidade, entidadeId = null, dados = {} }) {
  return db.query(
    `INSERT INTO auditoria (organizacao_id, evento_id, ator_tipo, ator_id, acao, entidade, entidade_id, dados)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [organizacaoId, eventoId, atorTipo, atorId, acao, entidade, entidadeId, dados],
  );
}

/** Atalho para ações feitas por um usuário do backoffice. */
export const auditUser = (db, user, fields) =>
  audit(db, { organizacaoId: user.organizacaoId, atorTipo: 'usuario', atorId: user.id, ...fields });
