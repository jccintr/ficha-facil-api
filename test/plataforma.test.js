import { describe, expect, it } from 'vitest';
import { mailer } from '../src/lib/mailer.js';
import jwt from 'jsonwebtoken';
import { admin, api, criarEvento, pool } from './helpers.js';
import { config } from '../src/config.js';
import { criarAdminPlataforma } from '../src/services/plataforma.js';

async function dono() {
  await criarAdminPlataforma({ nome: 'Julio', email: 'Dono@FichaFacil.com.br', senha: 'senha-do-dono' });
  const r = await api().post('/plataforma/login', { email: 'dono@fichafacil.com.br', senha: 'senha-do-dono' });
  return { http: api(r.body.token), token: r.body.token, admin: r.body.admin };
}

/** Organização com um evento de 5 dias sem compra e uma cobrança de 2 caixas já informada como paga. */
async function clienteComCompra() {
  const c = await admin();
  const ev = await criarEvento(c.http, { inicio: '2027-02-13T18:00:00-03:00', fim: '2027-02-18T04:00:00-03:00' }, { pago: false });
  const compra = (await c.http.post(`/eventos/${ev.id}/compras`, { caixas: 2 })).body;
  await c.http.post(`/compras/${compra.id}/ja-paguei`, { comprovante: 'Pix de Maria' });
  return { ...c, ev, compra };
}

describe('backoffice: acesso', () => {
  it('login do dono, sessão própria e separada dos clientes', async () => {
    const { http, admin: a } = await dono();
    expect(a).toMatchObject({ nome: 'Julio', email: 'dono@fichafacil.com.br' });
    expect((await http.get('/plataforma/me')).body.email).toBe('dono@fichafacil.com.br');
    expect((await api().post('/plataforma/login', { email: 'dono@fichafacil.com.br', senha: 'errada' })).status).toBe(401);
    expect((await api().post('/plataforma/login', { email: 'ninguem@x.com', senha: 'x' })).status).toBe(401);
    expect((await api().get('/plataforma/resumo')).status).toBe(401);
    expect((await api('lixo').get('/plataforma/resumo')).status).toBe(401);

    const cliente = await admin();
    expect((await api(cliente.token).get('/plataforma/resumo')).status).toBe(401); // token de cliente não serve
    expect((await http.get('/eventos')).status).toBe(401); // e o do dono não abre o painel do cliente

    await pool.query('UPDATE plataforma_admins SET senha_alterada_em = now() + interval \'1 second\'');
    expect((await http.get('/plataforma/me')).status).toBe(401);
    await pool.query('UPDATE plataforma_admins SET senha_alterada_em = NULL, ativo = false');
    expect((await http.get('/plataforma/me')).status).toBe(401);
    const semAdmin = jwt.sign({ sub: '00000000-0000-4000-8000-000000000000', tipo: 'plataforma' }, config.jwtSecret);
    expect((await api(semAdmin).get('/plataforma/me')).status).toBe(401);
    await expect(criarAdminPlataforma({ nome: 'X', email: 'x', senha: 'curta' })).rejects.toMatchObject({ status: 400 });
  });
});

describe('backoffice: compras e preço', () => {
  it('lista as abertas, confirma (libera os caixas) e registra na auditoria do cliente', async () => {
    const { http } = await dono();
    const c = await clienteComCompra();
    const outra = await clienteComCompra();

    const abertas = (await http.get('/plataforma/compras')).body;
    expect(abertas).toHaveLength(2);
    expect(abertas[0]).toMatchObject({ status: 'aguardando_confirmacao', comprovante: 'Pix de Maria', total_centavos: 50000, evento: 'Carnaval 2027', contato: expect.stringContaining('@teste.com') });

    const r = await http.post(`/plataforma/compras/${c.compra.id}/confirmar`);
    expect(r.body).toMatchObject({ status: 'paga' });
    expect((await c.http.get(`/eventos/${c.ev.id}`)).body).toMatchObject({ caixas_contratados: 2, dias_contratados: 5 });
    expect((await http.post(`/plataforma/compras/${c.compra.id}/confirmar`)).status).toBe(409);
    const aud = (await c.http.get('/auditoria')).body.find((x) => x.acao === 'confirmar_pagamento');
    expect(aud).toMatchObject({ ator_tipo: 'plataforma' });

    expect((await http.get('/plataforma/compras?status=paga')).body.map((x) => x.confirmada_por)).toEqual(['Julio']);
    expect((await http.post(`/plataforma/compras/${outra.compra.id}/cancelar`)).body.status).toBe('cancelada');
    expect((await http.post(`/plataforma/compras/${outra.compra.id}/cancelar`)).status).toBe(409);
    expect((await http.post('/plataforma/compras/00000000-0000-4000-8000-000000000000/cancelar')).status).toBe(404);
    expect((await http.get('/plataforma/compras?status=cancelada')).body).toHaveLength(1);
    expect((await http.get('/plataforma/compras?status=outra')).status).toBe(400);

    const res = (await http.get('/plataforma/resumo')).body;
    expect(res.pix).toMatchObject({ configurado: true, chave: 'pix@fichafacil.com.br', tipo: 'EMAIL' });
    expect(res.compras).toMatchObject({ aguardando: 0, pendentes: 0 });
    expect(res.receita).toMatchObject({ total_centavos: 50000 });
    expect(res.ultimas_pagas[0]).toMatchObject({ total_centavos: 50000, evento: 'Carnaval 2027' });
    expect(res.organizacoes.total).toBe(2);
  });

  it('muda o preço e mantém o histórico', async () => {
    const { http } = await dono();
    expect((await http.get('/plataforma/precos')).body.vigente.valor_caixa_dia_centavos).toBe(5000);
    const novo = await http.post('/plataforma/precos', { valor_caixa_dia_centavos: 6000, minimo_centavos: 10000 });
    expect(novo).toMatchObject({ status: 201, body: { valor_caixa_dia_centavos: 6000, minimo_centavos: 10000, max_dias: 15 } });
    const p = (await http.get('/plataforma/precos')).body;
    expect(p.vigente.valor_caixa_dia_centavos).toBe(6000);
    expect(p.historico.map((x) => x.valor_caixa_dia_centavos)).toEqual([6000, 5000]);
    expect((await http.post('/plataforma/precos', { valor_caixa_dia_centavos: 0 })).status).toBe(400);
  });
});

describe('backoffice: organizações', () => {
  it('lista, busca, detalha, bloqueia, desbloqueia e libera o treino', async () => {
    const { http } = await dono();
    const c = await clienteComCompra();
    await admin();
    const lista = (await http.get('/plataforma/organizacoes')).body;
    expect(lista).toHaveLength(2);
    const busca = (await http.get(`/plataforma/organizacoes?busca=${encodeURIComponent(c.usuario.email)}`)).body;
    expect(busca.map((o) => o.id)).toEqual([c.organizacao.id]);
    expect((await http.get(`/plataforma/organizacoes?busca=${encodeURIComponent(c.organizacao.nome)}`)).body).toHaveLength(1);

    const det = (await http.get(`/plataforma/organizacoes/${c.organizacao.id}`)).body;
    expect(det).toMatchObject({ usuarios: 1, eventos: 1, pago_centavos: 0, bloqueada: false });
    expect(det.lista_usuarios[0].email).toBe(c.usuario.email);
    expect(det.lista_eventos[0].nome).toBe('Carnaval 2027');
    expect(det.lista_compras[0].status).toBe('aguardando_confirmacao');
    expect((await http.get('/plataforma/organizacoes/00000000-0000-4000-8000-000000000000')).status).toBe(404);

    expect((await http.post(`/plataforma/organizacoes/${c.organizacao.id}/bloquear`, { motivo: '' })).status).toBe(400);
    const b = (await http.post(`/plataforma/organizacoes/${c.organizacao.id}/bloquear`, { motivo: 'Chargeback' })).body;
    expect(b).toMatchObject({ bloqueada: true, bloqueio_motivo: 'Chargeback' });
    expect((await c.http.get('/eventos')).status).toBe(403);
    const d = (await http.post(`/plataforma/organizacoes/${c.organizacao.id}/desbloquear`)).body;
    expect(d).toMatchObject({ bloqueada: false, bloqueio_motivo: null });
    expect((await c.http.get('/eventos')).status).toBe(200);

    expect((await http.post(`/plataforma/organizacoes/${c.organizacao.id}/liberar-treino`)).status).toBe(409);
    const lanches = (await c.http.post(`/eventos/${c.ev.id}/setores`, { nome: 'L', prefixo: 'L', tipo: 'preparo' })).body;
    await c.http.post(`/setores/${lanches.id}/itens`, { nome: 'X', codigo: 'X', preco_centavos: 100 });
    await c.http.post(`/eventos/${c.ev.id}/treino`);
    expect((await http.post(`/plataforma/organizacoes/${c.organizacao.id}/liberar-treino`)).body.erro).toMatch(/evento em treino/);
    await c.http.post(`/eventos/${c.ev.id}/encerrar-treino`);
    expect((await http.post(`/plataforma/organizacoes/${c.organizacao.id}/liberar-treino`)).body.treino_usado_em).toBeNull();
    expect((await c.http.get('/eventos/treino')).body.disponivel).toBe(true);
  });
});

describe('backoffice: recuperação de senha do dono', () => {
  const codigoDoEmail = () => /\b(\d{6})\b/.exec(mailer.send.mock.calls.at(-1)[0].text)[1];

  it('manda o código por e-mail, troca a senha e derruba as sessões antigas', async () => {
    const { http } = await dono();
    expect((await api().post('/plataforma/esqueci-senha', { email: 'DONO@fichafacil.com.br' })).status).toBe(204);
    expect(mailer.send).toHaveBeenCalledTimes(1);
    const msg = mailer.send.mock.calls[0][0];
    expect(msg).toMatchObject({ to: 'dono@fichafacil.com.br', subject: expect.stringContaining('backoffice') });
    const codigo = codigoDoEmail();

    const errado = codigo === '000000' ? '111111' : '000000';
    expect((await api().post('/plataforma/redefinir-senha', { email: 'dono@fichafacil.com.br', codigo: errado, senha: 'nova-senha-forte' })).status).toBe(400);
    expect((await api().post('/plataforma/redefinir-senha', { email: 'dono@fichafacil.com.br', codigo, senha: 'curta' })).status).toBe(400);

    // espera virar o segundo: o token antigo foi emitido antes da troca
    await new Promise((r) => setTimeout(r, 1100));
    expect((await api().post('/plataforma/redefinir-senha', { email: 'dono@fichafacil.com.br', codigo, senha: 'nova-senha-forte' })).status).toBe(204);
    expect((await http.get('/plataforma/me')).status).toBe(401);
    expect((await api().post('/plataforma/login', { email: 'dono@fichafacil.com.br', senha: 'senha-do-dono' })).status).toBe(401);
    expect((await api().post('/plataforma/login', { email: 'dono@fichafacil.com.br', senha: 'nova-senha-forte' })).status).toBe(200);
    // o código não vale duas vezes
    expect((await api().post('/plataforma/redefinir-senha', { email: 'dono@fichafacil.com.br', codigo, senha: 'outra-senha-forte' })).status).toBe(400);
  });

  it('não revela quem é administrador e não aceita código de cliente', async () => {
    await dono();
    expect((await api().post('/plataforma/esqueci-senha', { email: 'ninguem@x.com' })).status).toBe(204);
    expect((await api().post('/plataforma/esqueci-senha', { email: 'nao-e-email' })).status).toBe(400);
    expect(mailer.send).not.toHaveBeenCalled();
    expect((await api().post('/plataforma/redefinir-senha', { email: 'ninguem@x.com', codigo: '123456', senha: 'nova-senha-forte' })).status).toBe(400);

    // pedir de novo invalida o código anterior
    await api().post('/plataforma/esqueci-senha', { email: 'dono@fichafacil.com.br' });
    const primeiro = codigoDoEmail();
    await api().post('/plataforma/esqueci-senha', { email: 'dono@fichafacil.com.br' });
    const segundo = codigoDoEmail();
    if (primeiro !== segundo) {
      expect((await api().post('/plataforma/redefinir-senha', { email: 'dono@fichafacil.com.br', codigo: primeiro, senha: 'nova-senha-forte' })).status).toBe(400);
    }
    expect((await api().post('/plataforma/redefinir-senha', { email: 'dono@fichafacil.com.br', codigo: segundo, senha: 'nova-senha-forte' })).status).toBe(204);
  });
});
