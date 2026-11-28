import { describe, expect, it } from 'vitest';
import { admin, api, cenario, pool } from './helpers.js';
import { mailer } from '../src/lib/mailer.js';
import { signUser } from '../src/middleware/auth.js';
import { podeAcessar } from '../src/lib/perfis.js';
import { criarAdmin } from '../src/services/admin.js';
import { config } from '../src/config.js';

const ultimo = () => mailer.send.mock.calls.at(-1)[0];
const tokenDoLink = (msg) => msg.text.match(/\/convite\/([\w-]+)/)[1];

/** Cria um usuário com o perfil dado na organização e devolve um cliente autenticado. */
async function membro(organizacaoId, perfil) {
  const { rows: [u] } = await pool.query(
    `INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, perfil, email_verificado_em)
     VALUES ($1, $2, $3, 'x', $2, now()) RETURNING id, organizacao_id`,
    [organizacaoId, perfil, `${perfil}-${Math.random()}@teste.com`],
  );
  return { http: api(signUser(u)), id: u.id };
}

describe('convites', () => {
  it('convida, mostra o convite e aceita', async () => {
    const { http, organizacao } = await admin();
    const res = await http.post('/usuarios/convites', { email: 'Rita@Teste.com', nome: 'Rita', perfil: 'conferencia' });
    expect(res).toMatchObject({ status: 201, body: { email: 'rita@teste.com', perfil: 'conferencia', expirado: false } });
    expect(res.body.token_hash).toBeUndefined();

    const msg = ultimo();
    expect(msg.to).toBe('rita@teste.com');
    expect(msg.text).toContain(`${config.painelUrl}/convite/`);
    expect(msg.text).toContain('Conferência');
    const token = tokenDoLink(msg);

    expect((await http.get('/usuarios/convites')).body).toHaveLength(1);
    const info = await api().get(`/auth/convites/${token}`);
    expect(info.body).toEqual({ organizacao: organizacao.nome, nome: 'Rita', email: 'rita@teste.com', perfil: 'conferencia' });

    const aceite = await api().post(`/auth/convites/${token}/aceitar`, { nome: 'Rita Souza', senha: 'senha-da-rita' });
    expect(aceite.status).toBe(201);
    expect(aceite.body).toMatchObject({ usuario: { nome: 'Rita Souza', perfil: 'conferencia' }, organizacao: { id: organizacao.id } });
    expect((await api().post('/auth/login', { email: 'rita@teste.com', senha: 'senha-da-rita' })).status).toBe(200);

    expect((await api().get(`/auth/convites/${token}`)).status).toBe(404);
    expect((await api().post(`/auth/convites/${token}/aceitar`, { senha: 'senha-da-rita' })).status).toBe(404);
    expect((await http.get('/usuarios/convites')).body).toHaveLength(0);
    expect((await api().get('/auth/convites/curto')).status).toBe(400);
  });

  it('reconvidar substitui o pendente; cancela; recusa e-mail que já tem conta', async () => {
    const { http } = await admin({ email: 'dono@teste.com' });
    await http.post('/usuarios/convites', { email: 'leo@teste.com', nome: 'Leo', perfil: 'leitura' });
    const primeiro = tokenDoLink(ultimo());
    const novo = await http.post('/usuarios/convites', { email: 'leo@teste.com', nome: 'Leo', perfil: 'leitura' });
    const segundo = tokenDoLink(ultimo());
    expect((await http.get('/usuarios/convites')).body).toHaveLength(1);
    expect((await api().get(`/auth/convites/${primeiro}`)).status).toBe(404);
    expect((await api().get(`/auth/convites/${segundo}`)).status).toBe(200);

    expect((await http.delete(`/usuarios/convites/${novo.body.id}`)).status).toBe(204);
    expect((await http.delete(`/usuarios/convites/${novo.body.id}`)).status).toBe(404);
    expect((await api().get(`/auth/convites/${segundo}`)).status).toBe(404);

    expect((await http.post('/usuarios/convites', { email: 'dono@teste.com', nome: 'X', perfil: 'leitura' })).status).toBe(409);
    expect((await http.post('/usuarios/convites', { email: 'x@teste.com', nome: 'X', perfil: 'chefe' })).status).toBe(400);
  });

  it('aceite falha se o e-mail ganhou conta, se a organização foi bloqueada ou se expirou', async () => {
    const { http, organizacao } = await admin();
    await http.post('/usuarios/convites', { email: 'bia@teste.com', nome: 'Bia', perfil: 'leitura' });
    const t1 = tokenDoLink(ultimo());
    await criarAdmin({ organizacao: 'Outra', nome: 'Bia', email: 'bia@teste.com', senha: 'senha-forte' });
    expect((await api().post(`/auth/convites/${t1}/aceitar`, { senha: 'senha-forte' })).status).toBe(409);

    await http.post('/usuarios/convites', { email: 'caio@teste.com', nome: 'Caio', perfil: 'leitura' });
    const t2 = tokenDoLink(ultimo());
    await http.post('/usuarios/convites', { email: 'dani@teste.com', nome: 'Dani', perfil: 'leitura' });
    const t3 = tokenDoLink(ultimo());

    await pool.query("UPDATE convites SET expira_em = now() - interval '1 minute' WHERE email = 'dani@teste.com'");
    expect((await http.get('/usuarios/convites')).body.find((c) => c.email === 'dani@teste.com').expirado).toBe(true);
    expect((await api().post(`/auth/convites/${t3}/aceitar`, { senha: 'senha-forte' })).status).toBe(404);

    // sem nome no aceite, fica o nome do convite
    await http.post('/usuarios/convites', { email: 'eli@teste.com', nome: 'Eli', perfil: 'leitura' });
    const eli = await api().post(`/auth/convites/${tokenDoLink(ultimo())}/aceitar`, { senha: 'senha-forte' });
    expect(eli.body.usuario).toMatchObject({ nome: 'Eli', perfil: 'leitura' });

    await pool.query('UPDATE organizacoes SET bloqueada = true WHERE id = $1', [organizacao.id]);
    const res = await api().post(`/auth/convites/${t2}/aceitar`, { senha: 'senha-forte' });
    expect(res).toMatchObject({ status: 403, body: { detalhes: { motivo: 'organizacao_bloqueada' } } });
  });
});

describe('usuários', () => {
  it('lista, altera perfil, desativa e não altera a si mesmo', async () => {
    const { http, usuario, organizacao } = await admin();
    const rita = await membro(organizacao.id, 'leitura');
    const lista = (await http.get('/usuarios')).body;
    expect(lista.map((u) => u.perfil).sort()).toEqual(['administrador', 'leitura']);

    const alt = await http.put(`/usuarios/${rita.id}`, { perfil: 'conferencia' });
    expect(alt.body).toMatchObject({ perfil: 'conferencia', ativo: true });
    expect((await rita.http.get('/auditoria')).status).toBe(200);

    expect((await http.put(`/usuarios/${rita.id}`, { ativo: false })).body.ativo).toBe(false);
    expect((await rita.http.get('/eventos')).status).toBe(401);

    expect((await http.put(`/usuarios/${usuario.id}`, { perfil: 'leitura' })).status).toBe(409);
    const outra = await admin();
    expect((await outra.http.put(`/usuarios/${rita.id}`, { perfil: 'leitura' })).status).toBe(404);
    const acoes = (await http.get('/auditoria')).body.map((a) => a.acao);
    expect(acoes).toContain('alterar');
  });
});

describe('perfis', () => {
  it('leitura só consulta; conferência também concilia e resolve alertas', async () => {
    const { evento, organizacao } = await cenario();
    const leitura = await membro(organizacao.id, 'leitura');
    const conf = await membro(organizacao.id, 'conferencia');

    expect((await leitura.http.get('/eventos')).status).toBe(200);
    expect((await leitura.http.get(`/eventos/${evento.id}/painel`)).status).toBe(200);
    expect((await leitura.http.post('/eventos', { nome: 'X' })).status).toBe(403);
    expect((await leitura.http.get('/auditoria')).status).toBe(403);
    expect((await leitura.http.get('/usuarios')).status).toBe(403);
    expect((await leitura.http.post(`/eventos/${evento.id}/conciliacoes`, {})).status).toBe(403);

    expect((await conf.http.get('/auditoria')).status).toBe(200);
    expect((await conf.http.get('/usuarios/convites')).status).toBe(403);
    expect((await conf.http.post('/operadores', { nome: 'Z', papel: 'operador', pin: '1234' })).status).toBe(403);
    const conc = await conf.http.post(`/eventos/${evento.id}/conciliacoes`, { forma: 'pix', conferido_centavos: 0 });
    expect(conc.status).toBe(201);
    expect((await conf.http.patch('/alertas/00000000-0000-4000-8000-000000000000', { resolvido: true })).status).toBe(404);
  });

  it('podeAcessar cobre todos os métodos', () => {
    expect(podeAcessar('administrador', 'DELETE', '/usuarios/x')).toBe(true);
    expect(podeAcessar('leitura', 'HEAD', '/eventos')).toBe(true);
    expect(podeAcessar('leitura', 'GET', '/auditoria')).toBe(false);
    expect(podeAcessar('leitura', 'PATCH', '/alertas/1')).toBe(false);
    expect(podeAcessar('conferencia', 'PATCH', '/alertas/1')).toBe(true);
    expect(podeAcessar('conferencia', 'PUT', '/eventos/1')).toBe(false);
    expect(podeAcessar('conferencia', 'GET', '/usuarios')).toBe(false);
  });
});
