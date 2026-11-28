// Uso: npm run preco                          → mostra o preço em vigor
//      npm run preco -- 55,00 [mínimo] [dias]  → novo valor do caixa-dia (e, opcionalmente, mínimo por compra e máximo de dias)
// Compras já criadas mantêm o valor da época.
import { pool, tx } from '../db.js';
import { definirPreco, precoVigente } from '../services/compras.js';
const reais = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const centavos = (t) => (t === undefined ? undefined : Math.round(Number(String(t).replace(/\./g, '').replace(',', '.')) * 100));
const [valor, minimo, dias] = process.argv.slice(2);
try {
  const p = valor
    ? await tx((db) => definirPreco(db, { valorCaixaDiaCentavos: centavos(valor), minimoCentavos: centavos(minimo), maxDias: dias && Number(dias) }))
    : await precoVigente(pool);
  console.log(`Caixa-dia: ${reais(p.valor_caixa_dia_centavos)}  mínimo por compra: ${reais(p.minimo_centavos)}  máximo de dias: ${p.max_dias}  (desde ${new Date(p.vigente_desde).toLocaleString('pt-BR')})`);
} catch (err) {
  console.error(err.detalhes ?? err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
