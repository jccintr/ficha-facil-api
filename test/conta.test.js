import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { admin, api, pool } from './helpers.js';
import { signUser } from '../src/middleware/auth.js';

describe('minha conta', () => {
  it('muda o nome e a senha; outras sessões caem, a atual continua', async () => {
    const { http, usuario, organizacao } = await admin({ email: 'eu@teste.com' });
    const me = await http.put('/auth/me', { nome: '  Julio César ' });
    expect(me.body).toMatchObject({ nome: 'Julio César', organizacao: { id: organizacao.id } });
    expect((await http.put('/auth/me', { nome: '' })).status).toBe(400);

    const outra = jwt.sign({ sub: usuario.id, org: organizacao.id, tipo: 'usuario', iat: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET);
    const errada = await http.post('/auth/trocar-senha', { senha_atual: 'nao-e', senha_nova: 'nova-senha-1' });
    expect(errada).toMatchObject({ status: 400, body: { detalhes: [{ campo: 'senha_atual' }] } });
    expect((await http.post('/auth/trocar-senha', { senha_atual: 'senha-forte', senha_nova: 'curta' })).status).toBe(400);

    const ok = await http.post('/auth/trocar-senha', { senha_atual: 'senha-forte', senha_nova: 'nova-senha-1' });
    expect(ok.status).toBe(200);
    expect((await api(ok.body.token).get('/auth/me')).status).toBe(200);
    expect((await api(outra).get('/auth/me')).status).toBe(401);
    expect((await api().post('/auth/login', { email: 'eu@teste.com', senha: 'nova-senha-1' })).status).toBe(200);
  });

  it('só o administrador muda o nome da organização', async () => {
    const { http, organizacao } = await admin();
    expect((await http.put('/organizacao', { nome: 'Comissão do Carnaval' })).body).toEqual({ id: organizacao.id, nome: 'Comissão do Carnaval' });
    expect((await http.get('/auth/me')).body.organizacao.nome).toBe('Comissão do Carnaval');
    expect((await http.put('/organizacao', { nome: ' ' })).status).toBe(400);
    const { rows: [u] } = await pool.query(
      "INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, perfil, email_verificado_em) VALUES ($1, 'C', 'c@t.com', 'x', 'conferencia', now()) RETURNING id, organizacao_id",
      [organizacao.id],
    );
    const conf = api(signUser(u));
    expect((await conf.put('/organizacao', { nome: 'X' })).status).toBe(403);
    expect((await conf.put('/auth/me', { nome: 'Carla' })).body.nome).toBe('Carla');
  });
});
