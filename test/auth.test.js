import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { admin, api, pool } from './helpers.js';
import { createApp } from '../src/app.js';
import { criarAdmin } from '../src/services/admin.js';

describe('auth', () => {
  it('faz login e devolve o usuário em /me', async () => {
    await admin({ email: 'julio@teste.com' });
    const res = await api().post('/auth/login', { email: ' JULIO@teste.com ', senha: 'senha-forte' });
    expect(res.status).toBe(200);
    expect(res.body.usuario).toMatchObject({ email: 'julio@teste.com', nome: 'Admin' });
    const me = await api(res.body.token).get('/auth/me');
    expect(me.body).toMatchObject({ email: 'julio@teste.com', organizacao: { nome: expect.any(String) } });
  });

  it('recusa senha errada, e-mail desconhecido e corpo inválido', async () => {
    await admin({ email: 'x@teste.com' });
    expect((await api().post('/auth/login', { email: 'x@teste.com', senha: 'errada' })).status).toBe(401);
    expect((await api().post('/auth/login', { email: 'nao@teste.com', senha: 'x' })).status).toBe(401);
    const res = await api().post('/auth/login', { email: 'não-é-email' });
    expect(res.status).toBe(400);
    expect(res.body.detalhes.map((d) => d.campo)).toEqual(['email', 'senha']);
  });

  it('protege as rotas do backoffice', async () => {
    const { usuario, organizacao } = await admin();
    expect((await api().get('/eventos')).status).toBe(401);
    expect((await api('lixo').get('/eventos')).status).toBe(401);
    const aparelho = jwt.sign({ sub: usuario.id, org: organizacao.id, tipo: 'outro' }, process.env.JWT_SECRET);
    expect((await api(aparelho).get('/eventos')).status).toBe(401);
    const { token } = await admin();
    await pool.query('UPDATE usuarios SET ativo = false');
    const res = await api(token).get('/eventos');
    expect(res.status).toBe(401);
    expect(res.body.erro).toBe('Usuário inativo');
  });

  it('esquema de autorização diferente de Bearer é ignorado', async () => {
    const { token } = await admin();
    const res = await api().get('/eventos').set('Authorization', `Basic ${token}`);
    expect(res.status).toBe(401);
  });

  it('limita tentativas de login', async () => {
    config.rateLimitMax = 2;
    let last;
    try {
      for (let i = 0; i < 3; i += 1) last = await api().post('/auth/login', { email: 'a@a.com', senha: 'x' });
    } finally {
      config.rateLimitMax = 1000;
    }
    expect(last.status).toBe(429);
  });

  it('criarAdmin valida os dados', async () => {
    await expect(criarAdmin({ organizacao: 'O', nome: 'N', email: 'a@a.com', senha: 'curta' })).rejects.toMatchObject({ status: 400 });
  });
});

describe('infra', () => {
  it('CORS aceita uma lista de origens', async () => {
    const original = config.corsOrigin;
    config.corsOrigin = 'http://painel.local, http://localhost:5173';
    try {
      const app = createApp();
      const ok = await request(app).get('/health').set('Origin', 'http://localhost:5173');
      expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      const outro = await request(app).get('/health').set('Origin', 'http://malicioso.com');
      expect(outro.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      config.corsOrigin = original;
    }
    const aberto = await api().get('/health').set('Origin', 'http://qualquer.com');
    expect(aberto.headers['access-control-allow-origin']).toBe('*');
  });

  it('health, rota inexistente e JSON inválido', async () => {
    expect((await api().get('/health')).body).toEqual({ ok: true });
    const { http } = await admin();
    expect((await http.get('/nao-existe')).status).toBe(404);
    const res = await http.post('/eventos').set('Content-Type', 'application/json').send('{ruim');
    expect(res).toMatchObject({ status: 400, body: { erro: 'JSON inválido' } });
  });
});
