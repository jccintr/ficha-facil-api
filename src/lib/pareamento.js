import { rand } from './crypto.js';

/** Gera um código de pareamento de 6 dígitos único entre os códigos ainda válidos e o grava no aparelho. */
export async function gerarCodigoPareamento(db, aparelhoId, minutos) {
  await db.query('UPDATE aparelhos SET codigo_pareamento = NULL, codigo_expira_em = NULL WHERE codigo_expira_em < now()');
  let codigo;
  do {
    codigo = rand.pairingCode();
  } while ((await db.query('SELECT 1 FROM aparelhos WHERE codigo_pareamento = $1 AND id <> $2', [codigo, aparelhoId])).rowCount);
  const { rows } = await db.query(
    `UPDATE aparelhos SET codigo_pareamento = $2, codigo_expira_em = now() + make_interval(mins => $3)
      WHERE id = $1 RETURNING codigo_pareamento AS codigo, codigo_expira_em AS expira_em`,
    [aparelhoId, codigo, minutos],
  );
  return rows[0];
}
