import { describe, expect, it } from 'vitest';
import { admin, agora, api, criarEvento, id, parear, pool, sessao, venda } from './helpers.js';

/** Evento em preparação, sem compra, com Lanches/Bebidas, um operador e uma supervisora. */
async function montar() {
  const ctx = await admin();
  const { http } = ctx;
  const evento = await criarEvento(http, {}, { pago: false });
  const lanches = (await http.post(`/eventos/${evento.id}/setores`, { nome: 'Lanches', prefixo: 'L', tipo: 'preparo' })).body;
  const bebidas = (await http.post(`/eventos/${evento.id}/setores`, { nome: 'Bebidas', prefixo: 'B', tipo: 'pronta_entrega' })).body;
  const xburger = (await http.post(`/setores/${lanches.id}/itens`, { nome: 'X-Burger', codigo: 'XBUR', preco_centavos: 2500 })).body;
  const cerveja = (await http.post(`/setores/${bebidas.id}/itens`, { nome: 'Cerveja', codigo: 'CERV', preco_centavos: 1000 })).body;
  const operador = (await http.post('/operadores', { nome: 'Ana', papel: 'operador', pin: '1234' })).body;
  return { ...ctx, evento, lanches, bebidas, xburger, cerveja, operador };
}

describe('modo treino', () => {
  it('libera sem compra, uma vez por organização, com 1 caixa e 1 balcão', async () => {
    const c = await montar();
    const { http, evento } = c;
    expect((await http.get('/eventos/treino')).body).toMatchObject({ disponivel: true, evento_id: null, limites: { fichas: 15, caixas: 1, balcoes: 1 } });

    const r = await http.post(`/eventos/${evento.id}/treino`);
    expect(r.body).toMatchObject({ status: 'ativo', treino: true });
    expect((await http.get('/eventos/treino')).body).toMatchObject({ disponivel: false, evento_id: evento.id });
    const outro = await criarEvento(http, {}, { pago: false });
    expect((await http.post(`/eventos/${outro.id}/treino`)).body.detalhes).toEqual({ motivo: 'treino_usado' });
    expect((await http.post(`/eventos/${evento.id}/encerrar`)).status).toBe(409);

    const cx = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 1, nome: 'Caixa 1', modo: 'caixa' })).body;
    const cx2 = await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 2, nome: 'Caixa 2', modo: 'caixa' });
    expect(cx2).toMatchObject({ status: 409, body: { detalhes: { motivo: 'limite_treino' } } });
    const balcao = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 11, nome: 'Balcão', modo: 'balcao' })).body;
    expect((await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 12, nome: 'Balcão 2', modo: 'balcao' })).status).toBe(409);
    expect((await http.put(`/aparelhos/${balcao.id}`, { modo: 'caixa' })).status).toBe(409);

    // caixa revogado não volta a parear se já há outro caixa no treino
    await http.post(`/aparelhos/${cx.id}/revogar`);
    const { body: { codigo } } = await http.post(`/aparelhos/${cx.id}/codigo-pareamento`);
    await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 3, nome: 'Caixa 3', modo: 'caixa' });
    expect((await api().post('/app/parear', { codigo })).body.detalhes).toEqual({ motivo: 'limite_treino' });
    expect((await http.post(`/aparelhos/${cx.id}/codigo-pareamento`)).status).toBe(409);
  });

  it('o app recebe o limite e a API recusa a 16ª ficha', async () => {
    const c = await montar();
    const { http, evento, xburger, cerveja, operador } = c;
    await http.post(`/eventos/${evento.id}/treino`);
    const ap = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 2, nome: 'Caixa', modo: 'caixa' })).body;
    const caixa = await parear(http, ap.id);

    const cat = (await caixa.get('/app/catalogo')).body;
    expect(cat.evento).toMatchObject({ treino: true, limite_fichas_treino: 15, fichas_emitidas: 0 });

    const s = sessao(operador.id);
    const seqRef = {};
    // 14 cervejas (uma ficha cada) + 1 X-Burger = 15 fichas
    const v1 = venda({ sessaoId: s.id, operadorId: operador.id, seqRef, linhas: [{ item: cerveja, qtd: 14, setor: 'B' }, { item: xburger, qtd: 1, setor: 'L' }] });
    const v2 = venda({ sessaoId: s.id, operadorId: operador.id, seqRef, minutos: 2, linhas: [{ item: cerveja, qtd: 1, setor: 'B' }] });
    v2.numero_local = 2;
    const r = (await caixa.post('/app/sync/push', { sessoes: [s], vendas: [v1, v2] })).body;
    expect(r.aceitos.vendas).toEqual([v1.id]);
    expect(r.rejeitados).toEqual([{ tipo: 'vendas', id: v2.id, erro: 'Limite do treino: 15 fichas' }]);
    expect((await caixa.get('/app/catalogo')).body.evento.fichas_emitidas).toBe(15);
  });

  it('encerrar o treino apaga o teste e devolve o evento à preparação', async () => {
    const c = await montar();
    const { http, evento, cerveja, operador } = c;
    expect((await http.post(`/eventos/${evento.id}/encerrar-treino`)).status).toBe(409);
    await http.post(`/eventos/${evento.id}/treino`);
    const apC = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 2, nome: 'Caixa', modo: 'caixa' })).body;
    const apB = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 11, nome: 'Balcão', modo: 'balcao' })).body;
    const caixa = await parear(http, apC.id);
    const balcao = await parear(http, apB.id);
    const s = sessao(operador.id);
    const v = venda({ sessaoId: s.id, operadorId: operador.id, linhas: [{ item: cerveja, qtd: 2, setor: 'B' }] });
    await caixa.post('/app/sync/push', {
      sessoes: [s], vendas: [v],
      movimentos: [{ id: id(), sessao_id: s.id, tipo: 'sangria', valor_centavos: 100, operador_id: operador.id, criado_em: agora(5) }],
      reimpressoes: [{ id: id(), ficha_id: v.fichas[0].id, operador_id: operador.id, criada_em: agora(6) }],
    });
    await balcao.post('/app/sync/push', { baixas: [{ id: id(), codigo: v.fichas[0].codigo, operador_id: operador.id, baixada_em: agora(7), valida: true }] });
    await http.post(`/eventos/${evento.id}/conciliacoes`, { forma: 'pix', conferido_centavos: 0 });
    expect((await http.get(`/eventos/${evento.id}/painel`)).body.vendas).toBe(1);

    const fim = await http.post(`/eventos/${evento.id}/encerrar-treino`);
    expect(fim.body).toMatchObject({ status: 'rascunho', treino: false });
    const painel = (await http.get(`/eventos/${evento.id}/painel`)).body;
    expect(painel).toMatchObject({ vendas: 0, aparelhos: [] });
    for (const t of ['vendas', 'fichas', 'baixas', 'sessoes_caixa', 'movimentos_caixa', 'reimpressoes', 'conciliacoes', 'feed']) {
      const { rows: [{ n }] } = await pool.query(`SELECT count(*) AS n FROM ${t}`);
      expect([t, n]).toEqual([t, 0]);
    }
    expect((await caixa.get('/app/catalogo')).status).toBe(401);
    expect((await http.post(`/eventos/${evento.id}/treino`)).body.detalhes).toEqual({ motivo: 'treino_usado' });
  });

  it('só em evento em preparação com item à venda e no máximo 1 caixa', async () => {
    const c = await montar();
    const { http, evento } = c;
    await pool.query('UPDATE itens SET ativo = false');
    expect((await http.post(`/eventos/${evento.id}/treino`)).status).toBe(409);
    await pool.query('UPDATE itens SET ativo = true');
    await pool.query('UPDATE eventos SET caixas_contratados = 2 WHERE id = $1', [evento.id]);
    await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 1, nome: 'C1', modo: 'caixa' });
    await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 2, nome: 'C2', modo: 'caixa' });
    expect((await http.post(`/eventos/${evento.id}/treino`)).body.erro).toMatch(/só 1 caixa/);
    await pool.query("UPDATE eventos SET status = 'ativo' WHERE id = $1", [evento.id]);
    expect((await http.post(`/eventos/${evento.id}/treino`)).body.erro).toMatch(/em preparação/);
  });
});
