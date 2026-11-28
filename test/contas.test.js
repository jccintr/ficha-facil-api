import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { admin, api, cenario, pool } from './helpers.js';
import { mailer } from '../src/lib/mailer.js';
import { MAX_TENTATIVAS } from '../src/services/contas.js';

const enviados = () => mailer.send.mock.calls.map((c) => c[0]);
const ultimo = () => enviados().at(-1);
const codigoDe = (msg) => msg.text.match(/\b(\d{6})\b/)[1];
const outro = (c) => (c === '000000' ? '111111' : '000000');

const CADASTRO = { organizacao: 'Paróquia São Benedito', nome: 'Julio', email: 'Julio@Paroquia.org', senha: 'senha-forte' };

async function cadastrar(overrides = {}) {
  const res = await api().post('/auth/cadastro', { ...CADASTRO, ...overrides });
  expect(res.status).toBe(201);
  return codigoDe(ultimo());
}

describe('cadastro e verificação de e-mail', () => {
  it('cadastra, exige verificação, verifica e faz login', async () => {
    const res = await api().post('/auth/cadastro', CADASTRO);
    expect(res).toMatchObject({ status: 201, body: { email: 'julio@paroquia.org' } });
    const msg = ultimo();
    expect(msg.to).toBe('julio@paroquia.org');
    const codigo = codigoDe(msg);
    expect(msg.subject).toContain(codigo);

    const antes = await api().post('/auth/login', { email: 'julio@paroquia.org', senha: 'senha-forte' });
    expect(antes).toMatchObject({ status: 403, body: { detalhes: { motivo: 'conta_nao_verificada' } } });

    expect((await api().post('/auth/verificar-conta', { email: 'julio@paroquia.org', codigo: outro(codigo) })).status).toBe(400);
    const ok = await api().post('/auth/verificar-conta', { email: 'julio@paroquia.org', codigo });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      token: expect.any(String),
      usuario: { nome: 'Julio', email: 'julio@paroquia.org', perfil: 'administrador' },
      organizacao: { nome: 'Paróquia São Benedito' },
    });
    expect((await api().post('/auth/verificar-conta', { email: 'julio@paroquia.org', codigo })).status).toBe(409);

    const login = await api().post('/auth/login', { email: 'julio@paroquia.org', senha: 'senha-forte' });
    expect(login.status).toBe(200);
    const me = await api(login.body.token).get('/auth/me');
    expect(me.body).toMatchObject({ email: 'julio@paroquia.org', perfil: 'administrador', organizacao: { nome: 'Paróquia São Benedito' } });
  });

  it('recusa e-mail repetido e dados inválidos', async () => {
    await cadastrar();
    expect((await api().post('/auth/cadastro', { ...CADASTRO, organizacao: 'Outra' })).status).toBe(409);
    const res = await api().post('/auth/cadastro', { ...CADASTRO, email: 'x@x.com', senha: 'curta' });
    expect(res.status).toBe(400);
    expect(res.body.detalhes.map((d) => d.campo)).toEqual(['senha']);
    expect((await api().post('/auth/verificar-conta', { email: 'julio@paroquia.org', codigo: '12' })).status).toBe(400);
  });

  it('reenviar invalida o código anterior e não revela e-mails', async () => {
    const primeiro = await cadastrar();
    expect((await api().post('/auth/reenviar-codigo', { email: 'julio@paroquia.org' })).status).toBe(204);
    const segundo = codigoDe(ultimo());
    if (primeiro !== segundo) {
      expect((await api().post('/auth/verificar-conta', { email: 'julio@paroquia.org', codigo: primeiro })).status).toBe(400);
    }
    expect((await api().post('/auth/verificar-conta', { email: 'julio@paroquia.org', codigo: segundo })).status).toBe(200);

    const total = enviados().length;
    expect((await api().post('/auth/reenviar-codigo', { email: 'julio@paroquia.org' })).status).toBe(204); // já verificado
    expect((await api().post('/auth/reenviar-codigo', { email: 'ninguem@x.com' })).status).toBe(204);
    expect(enviados()).toHaveLength(total);
  });

  it('e-mail desconhecido, código expirado e excesso de tentativas', async () => {
    expect((await api().post('/auth/verificar-conta', { email: 'ninguem@x.com', codigo: '123456' })).status).toBe(400);

    let codigo = await cadastrar();
    await pool.query("UPDATE codigos_email SET expira_em = now() - interval '1 minute'");
    expect((await api().post('/auth/verificar-conta', { email: 'julio@paroquia.org', codigo })).status).toBe(400);

    await api().post('/auth/reenviar-codigo', { email: 'julio@paroquia.org' });
    codigo = codigoDe(ultimo());
    for (let i = 0; i < MAX_TENTATIVAS; i += 1) {
      await api().post('/auth/verificar-conta', { email: 'julio@paroquia.org', codigo: outro(codigo) });
    }
    const res = await api().post('/auth/verificar-conta', { email: 'julio@paroquia.org', codigo });
    expect(res).toMatchObject({ status: 400, body: { erro: 'Código inválido ou expirado' } });
  });
});

describe('recuperação de senha', () => {
  it('troca a senha com o código e derruba as sessões antigas', async () => {
    const { usuario, organizacao } = await admin({ email: 'ana@teste.com' });
    const antigo = jwt.sign(
      { sub: usuario.id, org: organizacao.id, tipo: 'usuario', iat: Math.floor(Date.now() / 1000) - 60 },
      process.env.JWT_SECRET,
    );
    expect((await api(antigo).get('/auth/me')).status).toBe(200);

    expect((await api().post('/auth/esqueci-senha', { email: 'ANA@teste.com' })).status).toBe(204);
    const msg = ultimo();
    expect(msg).toMatchObject({ to: 'ana@teste.com', subject: expect.stringContaining('redefinir') });
    const codigo = codigoDe(msg);

    expect((await api().post('/auth/redefinir-senha', { email: 'ana@teste.com', codigo: outro(codigo), senha: 'nova-senha-1' })).status).toBe(400);
    expect((await api().post('/auth/redefinir-senha', { email: 'ana@teste.com', codigo, senha: 'nova-senha-1' })).status).toBe(204);
    expect((await api().post('/auth/redefinir-senha', { email: 'ana@teste.com', codigo, senha: 'outra-senha' })).status).toBe(400);

    expect((await api(antigo).get('/auth/me')).status).toBe(401);
    expect((await api().post('/auth/login', { email: 'ana@teste.com', senha: 'senha-forte' })).status).toBe(401);
    const login = await api().post('/auth/login', { email: 'ana@teste.com', senha: 'nova-senha-1' });
    expect(login.status).toBe(200);
    expect((await api(login.body.token).get('/auth/me')).status).toBe(200);
  });

  it('não envia nada para e-mail desconhecido ou não verificado', async () => {
    await cadastrar();
    const total = enviados().length;
    expect((await api().post('/auth/esqueci-senha', { email: 'julio@paroquia.org' })).status).toBe(204);
    expect((await api().post('/auth/esqueci-senha', { email: 'ninguem@x.com' })).status).toBe(204);
    expect(enviados()).toHaveLength(total);
    const res = await api().post('/auth/redefinir-senha', { email: 'ninguem@x.com', codigo: '123456', senha: 'nova-senha-1' });
    expect(res.status).toBe(400);
  });
});

describe('organização bloqueada', () => {
  it('bloqueia login, painel e aparelhos', async () => {
    const { http, caixa, organizacao } = await cenario();
    await pool.query("INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, email_verificado_em) SELECT $1, 'Eva', 'eva@teste.com', senha_hash, now() FROM usuarios WHERE organizacao_id = $1 LIMIT 1", [organizacao.id]);
    await pool.query('UPDATE organizacoes SET bloqueada = true WHERE id = $1', [organizacao.id]);

    const login = await api().post('/auth/login', { email: 'eva@teste.com', senha: 'senha-forte' });
    expect(login).toMatchObject({ status: 403, body: { detalhes: { motivo: 'organizacao_bloqueada' } } });
    expect((await http.get('/eventos')).status).toBe(403);
    const cat = await caixa.get('/app/catalogo');
    expect(cat).toMatchObject({ status: 403, body: { erro: 'Organização bloqueada' } });
  });
});
