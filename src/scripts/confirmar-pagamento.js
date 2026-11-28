// Uso: npm run confirmar-pagamento                 → lista as compras em aberto
//      npm run confirmar-pagamento -- <id ou txid>  → confirma o pagamento (o evento recebe os caixas e dias)
// Até o backoffice da plataforma existir, é assim que o dono da plataforma confirma os Pix recebidos.
import { pool, tx } from '../db.js';
import { comprasAguardando, confirmarCompra } from '../services/compras.js';
const reais = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const [alvo] = process.argv.slice(2);
try {
  if (!alvo) {
    const lista = await comprasAguardando(pool);
    if (!lista.length) console.log('Nenhuma compra em aberto.');
    for (const c of lista) {
      console.log(`${c.status === 'aguardando_confirmacao' ? 'INFORMOU PAGAMENTO' : 'pendente          '}  ${reais(c.total_centavos).padStart(12)}  ${c.txid}  ${c.organizacao} / ${c.evento} (${c.caixas} caixas × ${c.dias} dias)${c.comprovante ? `  "${c.comprovante}"` : ''}`);
    }
  } else {
    const c = await tx((db) => confirmarCompra(db, alvo, 'script'));
    console.log(`Pagamento confirmado: ${reais(c.total_centavos)}, ${c.caixas} caixas × ${c.dias} dias.`);
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
