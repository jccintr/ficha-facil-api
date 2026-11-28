import { describe, expect, it } from 'vitest';
import { admin, cenario, criarEvento, pool } from './helpers.js';

describe('eventos', () => {
  it('cria, lista, consulta, altera e exclui', async () => {
    const { http } = await admin();
    const ev = await criarEvento(http, { codigo: 'crn27s', inicio: '2027-02-13T18:00:00-03:00', fim: '2027-02-14T04:00:00-03:00', qr_ativo: false });
    expect(ev).toMatchObject({ codigo: 'CRN27S', status: 'rascunho', qr_ativo: false });
    expect(ev).not.toHaveProperty('chave_hmac');
    await criarEvento(http);
    expect((await http.get('/eventos')).body).toHaveLength(2);
    const got = await http.get(`/eventos/${ev.id}`);
    expect(got.body).toMatchObject({ id: ev.id });
    expect(got.body).not.toHaveProperty('chave_hmac');
    const upd = await http.put(`/eventos/${ev.id}`, { nome: 'Carnaval — Sábado', codigo: 'CRN27X' });
    expect(upd.body).toMatchObject({ nome: 'Carnaval — Sábado', codigo: 'CRN27X', catalogo_versao: 2 });
    expect((await http.delete(`/eventos/${ev.id}`)).status).toBe(204);
    expect((await http.get(`/eventos/${ev.id}`)).status).toBe(404);
  });

  it('valida período, campos e código duplicado', async () => {
    const { http } = await admin();
    const fim = await http.post('/eventos', { nome: 'E', nome_curto: 'E', codigo: 'AA', inicio: '2027-02-14T00:00:00Z', fim: '2027-02-13T00:00:00Z' });
    expect(fim.status).toBe(400);
    expect((await http.post('/eventos', { nome: '', nome_curto: 'E', codigo: 'A' })).status).toBe(400);
    await criarEvento(http, { codigo: 'DUP' });
    expect((await http.post('/eventos', { nome: 'E', nome_curto: 'E', codigo: 'DUP' })).status).toBe(409);
    const ev = await criarEvento(http, { inicio: '2027-02-13T00:00:00Z' });
    expect((await http.put(`/eventos/${ev.id}`, { fim: '2027-02-12T00:00:00Z' })).status).toBe(400);
    expect((await http.get('/eventos/nao-uuid')).status).toBe(400);
  });

  it('isola as organizações', async () => {
    const a = await admin();
    const b = await admin();
    const ev = await criarEvento(a.http);
    expect((await b.http.get(`/eventos/${ev.id}`)).status).toBe(404);
    expect((await b.http.get('/eventos')).body).toEqual([]);
  });

  it('segue o ciclo rascunho → ativo → encerrado', async () => {
    const c = await cenario({ ativar: false });
    const { http, evento } = c;
    await pool.query('UPDATE itens SET ativo = false');
    expect((await http.post(`/eventos/${evento.id}/ativar`)).status).toBe(409);
    await pool.query('UPDATE itens SET ativo = true');
    expect((await http.post(`/eventos/${evento.id}/encerrar`)).status).toBe(409);
    expect((await http.post(`/eventos/${evento.id}/ativar`)).body.status).toBe('ativo');
    expect((await http.post(`/eventos/${evento.id}/ativar`)).status).toBe(409);
    expect((await http.put(`/eventos/${evento.id}`, { codigo: 'OUTRO' })).status).toBe(409);
    expect((await http.put(`/eventos/${evento.id}`, { codigo: evento.codigo, nome: 'Ok' })).status).toBe(200);
    expect((await http.delete(`/eventos/${evento.id}`)).status).toBe(409);
    expect((await http.post(`/eventos/${evento.id}/encerrar`)).body.status).toBe('encerrado');
    expect((await http.put(`/eventos/${evento.id}`, { nome: 'x' })).status).toBe(409);
    expect((await http.post(`/eventos/${evento.id}/nova-chave`)).status).toBe(409);
  });

  it('gera nova chave guardando a anterior', async () => {
    const { http } = await admin();
    const ev = await criarEvento(http);
    const antes = (await pool.query('SELECT chave_hmac FROM eventos WHERE id = $1', [ev.id])).rows[0].chave_hmac;
    expect((await http.post(`/eventos/${ev.id}/nova-chave`)).status).toBe(204);
    const { rows: [depois] } = await pool.query('SELECT chave_hmac, chave_hmac_anterior FROM eventos WHERE id = $1', [ev.id]);
    expect(depois.chave_hmac_anterior).toBe(antes);
    expect(depois.chave_hmac).not.toBe(antes);
  });

  it('copia o catálogo de outro evento', async () => {
    const c = await cenario();
    const { http } = c;
    const novo = await criarEvento(http);
    expect((await http.post(`/eventos/${novo.id}/copiar-catalogo`, { origem_id: novo.id })).status).toBe(400);
    expect((await http.post(`/eventos/${novo.id}/copiar-catalogo`, { origem_id: '6f1c2a4e-1111-4a5b-8c9d-123456789abc' })).status).toBe(404);
    const res = await http.post(`/eventos/${novo.id}/copiar-catalogo`, { origem_id: c.evento.id });
    expect(res.body).toEqual({ setores: 2, itens: 3 });
    const itens = (await http.get(`/eventos/${novo.id}/itens`)).body;
    expect(itens.map((i) => i.codigo)).toEqual(['XBUR', 'CERV', 'REFR']);
    expect((await http.post(`/eventos/${novo.id}/copiar-catalogo`, { origem_id: c.evento.id })).status).toBe(409);
    expect((await http.post(`/eventos/${c.evento.id}/copiar-catalogo`, { origem_id: novo.id })).status).toBe(409);
  });

  it('registra na auditoria', async () => {
    const { http } = await admin();
    const ev = await criarEvento(http);
    await http.delete(`/eventos/${ev.id}`);
    const acoes = (await http.get('/auditoria')).body.map((a) => a.acao);
    expect(acoes).toEqual(expect.arrayContaining(['criar', 'excluir']));
  });
});
