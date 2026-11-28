import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { criarAdmin } from '../src/services/admin.js';
import { signUser } from '../src/middleware/auth.js';

export const app = createApp({ logger: { error: () => {} } });
export const id = () => randomUUID();
export const agora = (minutos = 0) => new Date(Date.UTC(2027, 1, 13, 22, 0) + minutos * 60_000).toISOString();

/** Cliente HTTP com Bearer opcional. */
export function api(token) {
  const withAuth = (req) => (token ? req.set('Authorization', `Bearer ${token}`) : req);
  return {
    get: (url) => withAuth(request(app).get(url)),
    post: (url, body) => withAuth(request(app).post(url)).send(body),
    put: (url, body) => withAuth(request(app).put(url)).send(body),
    patch: (url, body) => withAuth(request(app).patch(url)).send(body),
    delete: (url) => withAuth(request(app).delete(url)),
  };
}

let seq = 0;
/** Cria organização + admin e devolve um cliente autenticado (JWT assinado direto, sem passar pelo rate limit do login). */
export async function admin({ email } = {}) {
  seq += 1;
  const { organizacao, usuario } = await criarAdmin({ organizacao: `Org ${seq}`, nome: 'Admin', email: email ?? `admin${seq}@teste.com`, senha: 'senha-forte' });
  const token = signUser({ id: usuario.id, organizacao_id: organizacao.id });
  return { http: api(token), token, usuario, organizacao };
}

/**
 * Cria um evento de um dia. Por padrão já com 10 caixas pagos por 30 dias (`pago: false` deixa sem compra),
 * para os testes de catálogo, aparelhos e vendas não dependerem do fluxo de pagamento.
 */
export async function criarEvento(http, overrides = {}, { pago = true } = {}) {
  seq += 1;
  const res = await http.post('/eventos', {
    nome: 'Carnaval 2027', nome_curto: 'CARNAVAL SAB', codigo: `CRN${seq}`,
    inicio: '2027-02-13T18:00:00-03:00', fim: '2027-02-14T04:00:00-03:00', ...overrides,
  });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  if (!pago) return res.body;
  await pool.query('UPDATE eventos SET dias_contratados = 30, caixas_contratados = 10 WHERE id = $1', [res.body.id]);
  return { ...res.body, dias_contratados: 30, caixas_contratados: 10 };
}

/**
 * Monta um evento completo e ativo: setores L (preparo) e B (pronta entrega), itens, operador e supervisor,
 * caixa nº 2 e balcão nº 3 já pareados.
 */
export async function cenario({ ativar = true } = {}) {
  const ctx = await admin();
  const { http } = ctx;
  const evento = await criarEvento(http);
  const lanches = (await http.post(`/eventos/${evento.id}/setores`, { nome: 'Lanches', prefixo: 'L', tipo: 'preparo' })).body;
  const bebidas = (await http.post(`/eventos/${evento.id}/setores`, { nome: 'Bebidas', prefixo: 'B', tipo: 'pronta_entrega', ordem: 1 })).body;
  const xburger = (await http.post(`/setores/${lanches.id}/itens`, { nome: 'X-Burger', codigo: 'XBUR', preco_centavos: 2500 })).body;
  const cerveja = (await http.post(`/setores/${bebidas.id}/itens`, { nome: 'Cerveja', codigo: 'CERV', preco_centavos: 1000 })).body;
  const refri = (await http.post(`/setores/${bebidas.id}/itens`, { nome: 'Refrigerante', codigo: 'REFR', preco_centavos: 600 })).body;
  const operador = (await http.post('/operadores', { nome: 'Ana', papel: 'operador', pin: '1234' })).body;
  const supervisor = (await http.post('/operadores', { nome: 'Bia', papel: 'supervisor', pin: '9876' })).body;
  const caixaAp = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 2, nome: 'Caixa 2', modo: 'caixa' })).body;
  const balcaoAp = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 3, nome: 'Balcão bebidas', modo: 'balcao', setores: [bebidas.id] })).body;
  if (ativar) await http.post(`/eventos/${evento.id}/ativar`);
  const caixa = await parear(http, caixaAp.id);
  const balcao = await parear(http, balcaoAp.id);
  return { ...ctx, evento, lanches, bebidas, xburger, cerveja, refri, operador, supervisor, caixaAp, balcaoAp, caixa, balcao };
}

export async function parear(http, aparelhoId) {
  const { body: { codigo } } = await http.post(`/aparelhos/${aparelhoId}/codigo-pareamento`);
  const res = await api().post('/app/parear', { codigo });
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return api(res.body.token);
}

export const sessao = (operadorId, extra = {}) => ({ id: id(), operador_id: operadorId, abertura_centavos: 10000, aberta_em: agora(), ...extra });

/**
 * Monta uma venda válida a partir de linhas { item, qtd, modo?, setor: 'L'|'B' }, com pagamento em dinheiro por padrão.
 * Fichas: `modo: 'unica'` põe a linha numa ficha só; `juntar: ['L']` põe todas as linhas do setor numa ficha só;
 * o resto sai uma ficha por unidade. `seqRef` mantém o sequencial das fichas por prefixo, como o app faria.
 */
export function venda({ sessaoId, operadorId, linhas, caixa = 2, seqRef = {}, pagamentos, minutos = 1, nome_cliente, juntar = [] }) {
  const itens = [];
  const fichas = [];
  const prox = (setor) => { seqRef[setor] = (seqRef[setor] ?? 0) + 1; return `${setor}${caixa}-${String(seqRef[setor]).padStart(3, '0')}`; };
  const ficha = (setor, partes) => fichas.push({
    id: id(), codigo: prox(setor), tem_canhoto: setor === 'L',
    valor_centavos: partes.reduce((s, p) => s + p.quantidade * p.preco, 0),
    itens: partes.map((p) => ({ venda_item_id: p.viId, quantidade: p.quantidade })),
  });
  const grupos = new Map();
  for (const l of linhas) {
    const viId = id();
    itens.push({ id: viId, item_id: l.item.id, quantidade: l.qtd, preco_unitario_centavos: l.item.preco_centavos });
    const parte = { viId, quantidade: l.qtd, preco: l.item.preco_centavos };
    if (juntar.includes(l.setor)) {
      if (!grupos.has(l.setor)) grupos.set(l.setor, []);
      grupos.get(l.setor).push(parte);
    } else if (l.modo === 'unica') {
      ficha(l.setor, [parte]);
    } else {
      for (let i = 0; i < l.qtd; i += 1) ficha(l.setor, [{ ...parte, quantidade: 1 }]);
    }
  }
  for (const [setor, partes] of grupos) ficha(setor, partes);
  const total = itens.reduce((s, i) => s + i.quantidade * i.preco_unitario_centavos, 0);
  const pags = pagamentos ?? [{ id: id(), forma: 'dinheiro', valor_centavos: total, recebido_centavos: total }];
  const troco = pags.reduce((s, p) => s + (p.forma === 'dinheiro' ? Math.max(0, (p.recebido_centavos ?? p.valor_centavos) - p.valor_centavos) : 0), 0);
  return {
    id: id(), sessao_id: sessaoId, operador_id: operadorId, numero_local: 1, nome_cliente,
    total_centavos: total, troco_centavos: troco, criada_em: agora(minutos), itens, pagamentos: pags, fichas,
  };
}

export { pool };
