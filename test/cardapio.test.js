import { describe, expect, it } from 'vitest';
import { admin, criarEvento, pool } from './helpers.js';

/** Monta um cardápio com Lanches (L) e Bebidas (B). */
async function montarCardapio(http) {
  const lanches = (await http.post('/cardapio/setores', { nome: 'Lanches', prefixo: 'l', tipo: 'preparo' })).body;
  const bebidas = (await http.post('/cardapio/setores', { nome: 'Bebidas', prefixo: 'B', tipo: 'pronta_entrega', ordem: 1 })).body;
  const xburger = (await http.post(`/cardapio/setores/${lanches.id}/itens`, { nome: 'X-Burger', codigo: 'xbur', preco_centavos: 2500 })).body;
  const xsalada = (await http.post(`/cardapio/setores/${lanches.id}/itens`, { nome: 'X-Salada', nome_impressao: 'X SALADA', codigo: 'XSAL', preco_centavos: 2800, ordem: 1 })).body;
  const cerveja = (await http.post(`/cardapio/setores/${bebidas.id}/itens`, { nome: 'Cerveja', codigo: 'CERV', preco_centavos: 1000 })).body;
  return { lanches, bebidas, xburger, xsalada, cerveja };
}

describe('cardápio da organização', () => {
  it('cria setores e itens e devolve o cardápio agrupado', async () => {
    const { http } = await admin();
    const c = await montarCardapio(http);
    expect(c.lanches).toMatchObject({ prefixo: 'L', modo_padrao: 'unica', itens: [] });
    expect(c.bebidas.modo_padrao).toBe('individual');
    expect(c.xburger).toMatchObject({ codigo: 'XBUR', nome_impressao: 'X-BURGER', ativo: true });

    const { body } = await http.get('/cardapio');
    expect(body.setores.map((s) => s.prefixo)).toEqual(['L', 'B']);
    expect(body.setores[0].itens.map((i) => i.codigo)).toEqual(['XBUR', 'XSAL']);
    expect(body.setores[1].itens.map((i) => i.codigo)).toEqual(['CERV']);
  });

  it('altera, move item de setor e exclui', async () => {
    const { http } = await admin();
    const c = await montarCardapio(http);
    expect((await http.put(`/cardapio/setores/${c.bebidas.id}`, { nome: 'Bebidas geladas', modo_padrao: 'unica' })).body)
      .toMatchObject({ nome: 'Bebidas geladas', prefixo: 'B', modo_padrao: 'unica' });
    const mov = await http.put(`/cardapio/itens/${c.xsalada.id}`, { setor_id: c.bebidas.id, preco_centavos: 3000, ativo: false });
    expect(mov.body).toMatchObject({ setor_id: c.bebidas.id, preco_centavos: 3000, ativo: false, nome: 'X-Salada' });
    expect((await http.put(`/cardapio/itens/${c.xburger.id}`, { nome: 'X-Burger duplo' })).body.setor_id).toBe(c.lanches.id);

    expect((await http.delete(`/cardapio/itens/${c.cerveja.id}`)).status).toBe(204);
    expect((await http.delete(`/cardapio/itens/${c.cerveja.id}`)).status).toBe(404);
    expect((await http.delete(`/cardapio/setores/${c.bebidas.id}`)).status).toBe(204); // leva o X-Salada junto
    const { body } = await http.get('/cardapio');
    expect(body.setores.map((s) => s.itens.length)).toEqual([1]);
    expect((await http.put(`/cardapio/setores/${c.bebidas.id}`, { nome: 'X' })).status).toBe(404);
  });

  it('valida, recusa repetidos e isola as organizações', async () => {
    const a = await admin();
    const c = await montarCardapio(a.http);
    expect((await a.http.post('/cardapio/setores', { nome: 'Outro', prefixo: 'L', tipo: 'preparo' })).status).toBe(409);
    expect((await a.http.post('/cardapio/setores', { nome: 'Outro', prefixo: 'LL', tipo: 'preparo' })).status).toBe(400);
    expect((await a.http.post(`/cardapio/setores/${c.lanches.id}/itens`, { nome: 'Dup', codigo: 'XBUR', preco_centavos: 1 })).status).toBe(409);
    expect((await a.http.post(`/cardapio/setores/${c.lanches.id}/itens`, { nome: 'Sem preço', codigo: 'SP' })).status).toBe(400);

    const b = await admin();
    expect((await b.http.get('/cardapio')).body).toEqual({ setores: [] });
    await montarCardapio(b.http); // mesmos prefixos e códigos valem em outra organização
    expect((await b.http.put(`/cardapio/itens/${c.xburger.id}`, { nome: 'x' })).status).toBe(404);
    expect((await b.http.post(`/cardapio/setores/${c.lanches.id}/itens`, { nome: 'x', codigo: 'X', preco_centavos: 1 })).status).toBe(404);
    const outroSetor = (await b.http.get('/cardapio')).body.setores[0];
    expect((await a.http.put(`/cardapio/itens/${c.xburger.id}`, { setor_id: outroSetor.id })).status).toBe(404);
  });
});

describe('importar o cardápio para o evento', () => {
  it('copia os itens escolhidos, cria os setores e aceita preço do evento', async () => {
    const { http } = await admin();
    const c = await montarCardapio(http);
    const ev = await criarEvento(http);
    const r = await http.post(`/eventos/${ev.id}/importar-cardapio`, {
      itens: [{ id: c.xburger.id }, { id: c.cerveja.id, preco_centavos: 1200 }],
    });
    expect(r.body).toEqual({ setores_criados: 2, itens_criados: 2, ignorados: [] });

    const setores = (await http.get(`/eventos/${ev.id}/setores`)).body;
    expect(setores.map((s) => [s.prefixo, s.tipo, s.modo_padrao])).toEqual([['L', 'preparo', 'unica'], ['B', 'pronta_entrega', 'individual']]);
    const itens = (await http.get(`/eventos/${ev.id}/itens`)).body;
    expect(itens.map((i) => [i.codigo, i.preco_centavos])).toEqual([['XBUR', 2500], ['CERV', 1200]]);

    // importar de novo completa: o que já existe é ignorado e o setor L é reaproveitado
    const r2 = await http.post(`/eventos/${ev.id}/importar-cardapio`, { itens: [{ id: c.xburger.id }, { id: c.xsalada.id }] });
    expect(r2.body).toEqual({ setores_criados: 0, itens_criados: 1, ignorados: ['XBUR'] });
    expect((await http.get(`/eventos/${ev.id}`)).body.catalogo_versao).toBe(3);

    // mudar o cardápio depois não muda o evento
    await http.put(`/cardapio/itens/${c.xburger.id}`, { preco_centavos: 9999 });
    expect((await http.get(`/eventos/${ev.id}/itens`)).body.find((i) => i.codigo === 'XBUR').preco_centavos).toBe(2500);
  });

  it('recusa item de outra organização, lista vazia e evento encerrado', async () => {
    const a = await admin();
    const b = await admin();
    const cb = await montarCardapio(b.http);
    const ev = await criarEvento(a.http);
    expect((await a.http.post(`/eventos/${ev.id}/importar-cardapio`, { itens: [{ id: cb.xburger.id }] })).status).toBe(404);
    expect((await a.http.post(`/eventos/${ev.id}/importar-cardapio`, { itens: [] })).status).toBe(400);
    const ca = await montarCardapio(a.http);
    await pool.query("UPDATE eventos SET status = 'encerrado' WHERE id = $1", [ev.id]);
    expect((await a.http.post(`/eventos/${ev.id}/importar-cardapio`, { itens: [{ id: ca.xburger.id }] })).status).toBe(409);
  });
});

describe('perfis no cardápio', () => {
  it('só o administrador altera', async () => {
    const { http, organizacao } = await admin();
    await montarCardapio(http);
    const { rows: [u] } = await pool.query(
      "INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, perfil, email_verificado_em) VALUES ($1, 'L', 'l@t.com', 'x', 'leitura', now()) RETURNING id, organizacao_id",
      [organizacao.id],
    );
    const { signUser } = await import('../src/middleware/auth.js');
    const { api } = await import('./helpers.js');
    const leitura = api(signUser(u));
    expect((await leitura.get('/cardapio')).status).toBe(200);
    expect((await leitura.post('/cardapio/setores', { nome: 'X', prefixo: 'X', tipo: 'preparo' })).status).toBe(403);
  });
});
