import { describe, expect, it } from 'vitest';
import { admin, cenario, criarEvento, pool } from './helpers.js';

const FAKE = '6f1c2a4e-1111-4a5b-8c9d-123456789abc';

describe('setores', () => {
  it('cria, lista, altera e exclui no rascunho', async () => {
    const { http } = await admin();
    const ev = await criarEvento(http);
    const s = (await http.post(`/eventos/${ev.id}/setores`, { nome: 'Doces', prefixo: 'd', tipo: 'pronta_entrega' })).body;
    expect(s).toMatchObject({ prefixo: 'D', ordem: 0 });
    expect((await http.post(`/eventos/${ev.id}/setores`, { nome: 'Dup', prefixo: 'D', tipo: 'preparo' })).status).toBe(409);
    expect((await http.post(`/eventos/${ev.id}/setores`, { nome: 'X', prefixo: 'AB', tipo: 'preparo' })).status).toBe(400);
    expect((await http.get(`/eventos/${ev.id}/setores`)).body).toHaveLength(1);
    expect((await http.put(`/setores/${s.id}`, { nome: 'Sobremesas', prefixo: 'S' })).body).toMatchObject({ nome: 'Sobremesas', prefixo: 'S' });
    expect((await http.delete(`/setores/${s.id}`)).status).toBe(204);
    expect((await http.put(`/setores/${s.id}`, { nome: 'x' })).status).toBe(404);
    expect((await http.get(`/eventos/${FAKE}/setores`)).status).toBe(404);
  });

  it('com evento ativo, prefixo e tipo ficam travados e não é possível excluir', async () => {
    const c = await cenario();
    const { http, bebidas } = c;
    expect((await http.put(`/setores/${bebidas.id}`, { prefixo: 'Z' })).status).toBe(409);
    expect((await http.put(`/setores/${bebidas.id}`, { tipo: 'preparo' })).status).toBe(409);
    expect((await http.put(`/setores/${bebidas.id}`, { prefixo: 'B', tipo: 'pronta_entrega', nome: 'Bar' })).body.nome).toBe('Bar');
    expect((await http.delete(`/setores/${bebidas.id}`)).status).toBe(409);
    expect((await http.post(`/eventos/${c.evento.id}/setores`, { nome: 'Novo', prefixo: 'N', tipo: 'preparo' })).status).toBe(201);
  });

  it('modo padrão da ficha: preparo começa em ficha única, os outros em individual; pode mudar com o evento ativo', async () => {
    const c = await cenario();
    expect(c.lanches.modo_padrao).toBe('unica');
    expect(c.bebidas.modo_padrao).toBe('individual');
    const doces = (await c.http.post(`/eventos/${c.evento.id}/setores`, { nome: 'Doces', prefixo: 'D', tipo: 'pronta_entrega', modo_padrao: 'unica' })).body;
    expect(doces.modo_padrao).toBe('unica');
    expect((await c.http.put(`/setores/${c.bebidas.id}`, { modo_padrao: 'unica' })).body.modo_padrao).toBe('unica');
    expect((await c.http.put(`/setores/${c.bebidas.id}`, { modo_padrao: 'outro' })).status).toBe(400);
    const novo = await criarEvento(c.http);
    await c.http.post(`/eventos/${novo.id}/copiar-catalogo`, { origem_id: c.evento.id });
    const copiados = (await c.http.get(`/eventos/${novo.id}/setores`)).body;
    expect(Object.fromEntries(copiados.map((s) => [s.prefixo, s.modo_padrao]))).toEqual({ L: 'unica', B: 'unica', D: 'unica' });
  });

  it('evento encerrado não aceita mudanças', async () => {
    const c = await cenario();
    await c.http.post(`/eventos/${c.evento.id}/encerrar`);
    expect((await c.http.post(`/eventos/${c.evento.id}/setores`, { nome: 'N', prefixo: 'N', tipo: 'preparo' })).status).toBe(409);
    expect((await c.http.put(`/setores/${c.bebidas.id}`, { nome: 'x' })).status).toBe(409);
    expect((await c.http.post(`/setores/${c.bebidas.id}/itens`, { nome: 'x', codigo: 'X', preco_centavos: 1 })).status).toBe(409);
    expect((await c.http.put(`/itens/${c.cerveja.id}`, { nome: 'x' })).status).toBe(409);
  });
});

describe('itens', () => {
  it('cria com padrões, altera e exclui no rascunho', async () => {
    const { http } = await admin();
    const ev = await criarEvento(http);
    const lanches = (await http.post(`/eventos/${ev.id}/setores`, { nome: 'L', prefixo: 'L', tipo: 'preparo' })).body;
    const it1 = (await http.post(`/setores/${lanches.id}/itens`, { nome: 'Pastel de carne com queijo', codigo: 'pas1', preco_centavos: 900 })).body;
    expect(it1).toMatchObject({ codigo: 'PAS1', nome_impressao: 'PASTEL DE CARNE COM ', ativo: true });
    expect(it1).not.toHaveProperty('modo_padrao');
    const it2 = (await http.post(`/setores/${lanches.id}/itens`, { nome: 'Coxinha', nome_impressao: 'COXINHA', codigo: 'COX', preco_centavos: 700, ativo: false, ordem: 2 })).body;
    expect(it2).toMatchObject({ ativo: false, ordem: 2 });
    expect((await http.post(`/setores/${lanches.id}/itens`, { nome: 'x', codigo: 'COX', preco_centavos: 1 })).status).toBe(409);
    expect((await http.post(`/setores/${lanches.id}/itens`, { nome: 'x', codigo: 'C X', preco_centavos: -1 })).status).toBe(400);
    const upd = await http.put(`/itens/${it1.id}`, { codigo: 'PAS2' });
    expect(upd.body).toMatchObject({ codigo: 'PAS2' });
    expect((await http.delete(`/itens/${it2.id}`)).status).toBe(204);
    expect((await http.delete(`/itens/${it2.id}`)).status).toBe(404);
    expect((await http.post(`/setores/${FAKE}/itens`, { nome: 'x', codigo: 'X', preco_centavos: 1 })).status).toBe(404);
    expect((await http.get(`/eventos/${FAKE}/itens`)).status).toBe(404);
  });

  it('com evento ativo: preço muda (auditado), código e exclusão não', async () => {
    const c = await cenario();
    const { http, cerveja } = c;
    expect((await http.put(`/itens/${cerveja.id}`, { codigo: 'BEER' })).status).toBe(409);
    expect((await http.put(`/itens/${cerveja.id}`, { codigo: 'CERV', preco_centavos: 1200 })).body).toMatchObject({ preco_centavos: 1200 });
    await http.put(`/itens/${cerveja.id}`, { nome: 'Cerveja lata' });
    const { rows } = await pool.query("SELECT dados FROM auditoria WHERE entidade = 'item' AND acao = 'alterar' ORDER BY criado_em");
    expect(rows[0].dados).toMatchObject({ preco_centavos: 1200, preco_anterior_centavos: 1000 });
    expect(rows[1].dados).not.toHaveProperty('preco_anterior_centavos');
    expect((await http.delete(`/itens/${cerveja.id}`)).status).toBe(409);
  });

  it('alterar o catálogo incrementa a versão', async () => {
    const c = await cenario();
    const antes = (await c.http.get(`/eventos/${c.evento.id}`)).body.catalogo_versao;
    await c.http.put(`/itens/${c.cerveja.id}`, { preco_centavos: 1100 });
    expect((await c.http.get(`/eventos/${c.evento.id}`)).body.catalogo_versao).toBe(antes + 1);
  });
});
