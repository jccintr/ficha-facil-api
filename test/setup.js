import { afterAll, beforeEach, inject, vi } from 'vitest';

process.env.DATABASE_URL = inject('databaseUrl');
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.RATE_LIMIT_MAX = '1000';

const { pool } = await import('../src/db.js');
const { mailer } = await import('../src/lib/mailer.js');
const { config } = await import('../src/config.js');
config.billingPix.chave = 'pix@fichafacil.com.br'; // chave do dono da plataforma nos testes (BILLING_PIX_KEY)

const TABLES = [
  'codigos_plataforma', 'plataforma_admins', 'compras', 'cardapio_itens', 'cardapio_setores', 'codigos_email', 'convites', 'auditoria', 'conciliacoes', 'feed', 'alertas', 'baixas', 'reimpressoes', 'fichas', 'pagamentos', 'venda_itens', 'vendas',
  'movimentos_caixa', 'sessoes_caixa', 'aparelho_setores', 'aparelhos', 'operadores', 'itens', 'setores', 'eventos', 'usuarios', 'organizacoes',
];

beforeEach(async () => {
  // nenhum teste envia e-mail de verdade; os testes leem as mensagens em mailer.send.mock.calls
  vi.restoreAllMocks();
  vi.spyOn(mailer, 'send').mockResolvedValue({});
  await pool.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
  // preço: volta só ao registro inicial da migração (R$ 50,00 por caixa-dia)
  await pool.query('DELETE FROM precos_plataforma WHERE vigente_desde > (SELECT min(vigente_desde) FROM precos_plataforma)');
});

afterAll(async () => {
  await pool.end();
});
