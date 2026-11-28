import { config } from '../src/config.js';
import { describe, expect, it, vi } from 'vitest';
import { admin, api, cenario, criarEvento, pool } from './helpers.js';
import { rand } from '../src/lib/crypto.js';

const FAKE = '6f1c2a4e-1111-4a5b-8c9d-123456789abc';

async function base() {
  const ctx = await admin();
  const evento = await criarEvento(ctx.http);
  const setor = (await ctx.http.post(`/eventos/${evento.id}/setores`, { nome: 'Bebidas', prefixo: 'B', tipo: 'pronta_entrega' })).body;
  return { ...ctx, evento, setor };
}

describe('aparelhos', () => {
  it('cria caixa e balcão, lista, altera e exclui', async () => {
    const { http, evento, setor } = await base();
    const cx = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 1, nome: 'Caixa 1', modo: 'caixa' })).body;
    expect(cx).toMatchObject({ numero: 1, pareado: false, setores: [] });
    const bc = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 5, nome: 'Balcão', modo: 'balcao', setores: [setor.id, setor.id] })).body;
    expect(bc.setores).toEqual([setor.id]);
    expect((await http.get(`/eventos/${evento.id}/aparelhos`)).body.map((a) => a.numero)).toEqual([1, 5]);
    expect((await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 1, nome: 'Dup', modo: 'caixa' })).status).toBe(409);
    expect((await http.put(`/aparelhos/${bc.id}`, { setores: [] })).body.setores).toEqual([]);
    expect((await http.put(`/aparelhos/${bc.id}`, { setores: [setor.id] })).body.setores).toEqual([setor.id]);
    expect((await http.put(`/aparelhos/${bc.id}`, { nome: 'Balcão 5' })).body).toMatchObject({ nome: 'Balcão 5', setores: [setor.id] });
    expect((await http.put(`/aparelhos/${bc.id}`, { modo: 'caixa', numero: 6 })).body).toMatchObject({ modo: 'caixa', numero: 6, setores: [] });
    expect((await http.delete(`/aparelhos/${cx.id}`)).status).toBe(204);
    expect((await http.delete(`/aparelhos/${cx.id}`)).status).toBe(404);
    expect((await http.get(`/eventos/${FAKE}/aparelhos`)).status).toBe(404);
  });

  it('valida setores', async () => {
    const { http, evento, setor } = await base();
    expect((await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 1, nome: 'C', modo: 'caixa', setores: [setor.id] })).status).toBe(400);
    const outro = await criarEvento(http);
    const s2 = (await http.post(`/eventos/${outro.id}/setores`, { nome: 'X', prefixo: 'X', tipo: 'preparo' })).body;
    expect((await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 1, nome: 'B', modo: 'balcao', setores: [s2.id] })).status).toBe(400);
  });

  it('pareia com código de 6 dígitos e autentica o aparelho', async () => {
    const { http, evento } = await base();
    const ap = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 2, nome: 'Caixa 2', modo: 'caixa' })).body;
    const { body: cod } = await http.post(`/aparelhos/${ap.id}/codigo-pareamento`);
    expect(cod.codigo).toMatch(/^\d{6}$/);
    expect((await api().post('/app/parear', { codigo: '12' })).status).toBe(400);
    const res = await api().post('/app/parear', { codigo: cod.codigo });
    expect(res.body).toMatchObject({ aparelho: { numero: 2, modo: 'caixa' }, evento: { id: evento.id } });
    expect((await api().post('/app/parear', { codigo: cod.codigo })).status).toBe(400);
    expect((await api(res.body.token).get('/app/catalogo')).status).toBe(200);
    const lista = (await http.get(`/eventos/${evento.id}/aparelhos`)).body[0];
    expect(lista).toMatchObject({ pareado: true, ultimo_contato: expect.any(String) });
    expect((await http.put(`/aparelhos/${ap.id}`, { numero: 9 })).status).toBe(409);
    expect((await http.put(`/aparelhos/${ap.id}`, { numero: 2, nome: 'ok' })).status).toBe(200);
    expect((await http.delete(`/aparelhos/${ap.id}`)).status).toBe(409);
  });

  it('código expirado não pareia e é limpo na próxima geração', async () => {
    const { http, evento } = await base();
    const a1 = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 1, nome: 'A', modo: 'caixa' })).body;
    const a2 = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 2, nome: 'B', modo: 'caixa' })).body;
    const { body: cod } = await http.post(`/aparelhos/${a1.id}/codigo-pareamento`);
    await pool.query("UPDATE aparelhos SET codigo_expira_em = now() - interval '1 minute'");
    expect((await api().post('/app/parear', { codigo: cod.codigo })).status).toBe(400);
    await http.post(`/aparelhos/${a2.id}/codigo-pareamento`);
    const { rows } = await pool.query('SELECT codigo_pareamento FROM aparelhos WHERE id = $1', [a1.id]);
    expect(rows[0].codigo_pareamento).toBeNull();
  });

  it('gera outro código se o sorteado já está em uso', async () => {
    const { http, evento } = await base();
    const a1 = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 1, nome: 'A', modo: 'caixa' })).body;
    const a2 = (await http.post(`/eventos/${evento.id}/aparelhos`, { numero: 2, nome: 'B', modo: 'caixa' })).body;
    const spy = vi.spyOn(rand, 'pairingCode').mockReturnValueOnce('111111').mockReturnValueOnce('111111').mockReturnValueOnce('222222');
    try {
      expect((await http.post(`/aparelhos/${a1.id}/codigo-pareamento`)).body.codigo).toBe('111111');
      expect((await http.post(`/aparelhos/${a2.id}/codigo-pareamento`)).body.codigo).toBe('222222');
    } finally {
      spy.mockRestore();
    }
  });

  it('não pareia em evento encerrado', async () => {
    const c = await cenario();
    const ap = (await c.http.post(`/eventos/${c.evento.id}/aparelhos`, { numero: 7, nome: 'Novo', modo: 'caixa' })).body;
    const { body: cod } = await c.http.post(`/aparelhos/${ap.id}/codigo-pareamento`);
    await c.http.post(`/eventos/${c.evento.id}/encerrar`);
    expect((await api().post('/app/parear', { codigo: cod.codigo })).status).toBe(400);
    expect((await c.http.post(`/aparelhos/${ap.id}/codigo-pareamento`)).status).toBe(409);
    expect((await c.http.post(`/eventos/${c.evento.id}/aparelhos`, { numero: 8, nome: 'x', modo: 'caixa' })).status).toBe(409);
    expect((await c.http.put(`/aparelhos/${ap.id}`, { nome: 'x' })).status).toBe(409);
  });

  it('revoga o acesso e permite parear de novo', async () => {
    const c = await cenario();
    expect((await c.http.post(`/aparelhos/${c.caixaAp.id}/revogar`)).body).toMatchObject({ revogado: true, pareado: false });
    expect((await c.caixa.get('/app/catalogo')).status).toBe(401);
    const { body: cod } = await c.http.post(`/aparelhos/${c.caixaAp.id}/codigo-pareamento`);
    const res = await api().post('/app/parear', { codigo: cod.codigo });
    expect(res.status).toBe(200);
    expect((await c.http.get(`/eventos/${c.evento.id}/aparelhos`)).body[0].revogado).toBe(false);
  });

  it('rotas do app exigem token', async () => {
    expect((await api().get('/app/catalogo')).status).toBe(401);
    expect((await api('invalido').get('/app/catalogo')).status).toBe(401);
  });

  it('limita tentativas de pareamento', async () => {
    config.rateLimitMax = 2;
    let last;
    try {
      for (let i = 0; i < 3; i += 1) last = await api().post('/app/parear', { codigo: '000000' });
    } finally {
      config.rateLimitMax = 1000;
    }
    expect(last.status).toBe(429);
  });
});
