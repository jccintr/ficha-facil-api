import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { admin, api, app, criarEvento, pool } from './helpers.js';
import { config } from '../src/config.js';
import { mailer } from '../src/lib/mailer.js';
import { crc16, brCode } from '../src/lib/pix.js';
import { diasDoEvento } from '../src/lib/periodo.js';
import { comprasAguardando, confirmarCompra, definirPreco, precoVigente } from '../src/services/compras.js';
import { signUser } from '../src/middleware/auth.js';

const db = { query: (t, p) => pool.query(t, p) };
const CINCO_DIAS = { inicio: '2027-02-13T18:00:00-03:00', fim: '2027-02-18T04:00:00-03:00' };

async function eventoSemCompra(http, extra = {}) {
  const ev = await criarEvento(http, { ...CINCO_DIAS, ...extra }, { pago: false });
  const lanches = (await http.post(`/eventos/${ev.id}/setores`, { nome: 'Lanches', prefixo: 'L', tipo: 'preparo' })).body;
  await http.post(`/setores/${lanches.id}/itens`, { nome: 'X-Burger', codigo: 'XBUR', preco_centavos: 2500 });
  return ev;
}

afterEach(() => { config.billingPix.chave = 'pix@fichafacil.com.br'; config.billingPix.tipo = null; config.ownerEmail = ''; });

describe('período e Pix', () => {
  it('conta os dias do evento no fuso da plataforma', () => {
    expect(diasDoEvento(null, null)).toBe(0);
    expect(diasDoEvento(CINCO_DIAS.inicio, CINCO_DIAS.fim)).toBe(5);
    expect(diasDoEvento('2027-06-20T14:00:00-03:00', '2027-06-20T22:00:00-03:00')).toBe(1);
    expect(diasDoEvento('2027-06-20T18:00:00-03:00', '2027-06-21T00:00:00-03:00')).toBe(1); // meia-noite
    expect(diasDoEvento('2027-06-20T10:00:00-03:00', '2027-06-21T12:00:00-03:00')).toBe(2);
    expect(diasDoEvento('2027-06-20T18:00:00-03:00', '2027-06-20T10:00:00-03:00')).toBe(1);
  });

  it('monta o BR Code com CRC', () => {
    expect(crc16('123456789')).toBe('29B1');
    const pix = brCode({ chave: 'pix@x.com', nome: 'Ficha Fácil Ltda Com Nome Muito Comprido', cidade: 'Brazópolis', valorCentavos: 50000, txid: 'ABC123', descricao: 'Evento X' });
    expect(pix.startsWith('000201')).toBe(true);
    expect(pix).toContain('0014br.gov.bcb.pix0109pix@x.com0208Evento X');
    expect(pix).toContain('5406500.00');
    expect(pix).toContain('5925Ficha Facil Ltda Com Nome');
    expect(pix).toContain('6010Brazopolis');
    expect(pix).toContain('62100506ABC123');
    expect(pix.slice(-4)).toBe(crc16(pix.slice(0, -4)));
    expect(brCode({ chave: 'k', nome: 'N', cidade: 'C', valorCentavos: 1, txid: 'T' })).toContain('0014br.gov.bcb.pix0101k52');
  });
});

describe('compra de caixas-dia', () => {
  it('cobra dias × caixas, gera o Pix, recebe o "já paguei" e libera a ativação ao confirmar', async () => {
    const { http } = await admin();
    expect((await http.get('/precos')).body).toEqual({ valor_caixa_dia_centavos: 5000, minimo_centavos: 0, max_dias: 15 });
    const ev = await eventoSemCompra(http);

    const sem = await http.post(`/eventos/${ev.id}/ativar`);
    expect(sem).toMatchObject({ status: 409, body: { detalhes: { motivo: 'sem_compra' } } });

    const c = await http.post(`/eventos/${ev.id}/compras`, { caixas: 2 });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ dias: 5, caixas: 2, caixas_dia_cobrados: 10, valor_caixa_dia_centavos: 5000, total_centavos: 50000, status: 'pendente' });
    expect(c.body.txid).toHaveLength(25);
    expect(c.body.pix_copia_cola).toContain('pix@fichafacil.com.br');
    expect(c.body.pix_copia_cola).toContain('5406500.00');
    expect(c.body.pix).toEqual({ chave: 'pix@fichafacil.com.br', tipo: 'EMAIL', recebedor: 'Ficha Facil', instrucoes: null });

    // nova cobrança substitui a pendente
    const c2 = (await http.post(`/eventos/${ev.id}/compras`, { caixas: 3 })).body;
    expect(c2.total_centavos).toBe(75000);
    let lista = (await http.get(`/eventos/${ev.id}/compras`)).body;
    expect(lista.map((x) => x.status)).toEqual(['pendente', 'cancelada']);
    expect(lista.map((x) => Boolean(x.pix))).toEqual([true, false]);

    const pago = await http.post(`/compras/${c2.id}/ja-paguei`, { comprovante: 'Pix de Maria, 14h' });
    expect(pago.body).toMatchObject({ status: 'aguardando_confirmacao', comprovante: 'Pix de Maria, 14h', pix: { chave: 'pix@fichafacil.com.br' } });
    expect(pago.body).not.toHaveProperty('organizacao');
    expect(mailer.send).not.toHaveBeenCalled(); // sem OWNER_EMAIL, ninguém é avisado por e-mail
    expect((await http.post(`/compras/${c2.id}/ja-paguei`, {})).status).toBe(409);
    expect((await http.post(`/eventos/${ev.id}/compras`, { caixas: 4 })).status).toBe(409);
    expect((await comprasAguardando(db)).map((x) => x.id)).toContain(c2.id);

    const conf = await confirmarCompra(db, c2.txid, 'teste');
    expect(conf.status).toBe('paga');
    await expect(confirmarCompra(db, c2.id, 'teste')).rejects.toMatchObject({ status: 409 });
    expect((await http.get(`/eventos/${ev.id}`)).body).toMatchObject({ dias_contratados: 5, caixas_contratados: 3 });
    expect((await http.post(`/compras/${c2.id}/cancelar`)).status).toBe(409);

    expect((await http.post(`/eventos/${ev.id}/ativar`)).body.status).toBe('ativo');

    // complemento: só os caixas-dia que faltam
    expect((await http.post(`/eventos/${ev.id}/compras`, { caixas: 2 })).status).toBe(400);
    expect((await http.post(`/eventos/${ev.id}/compras`, { caixas: 3 })).status).toBe(409);
    const extra = (await http.post(`/eventos/${ev.id}/compras`, { caixas: 4 })).body;
    expect(extra).toMatchObject({ caixas_dia_cobrados: 5, total_centavos: 25000 });

    // evento vendendo não ganha dias sem pagar
    const mais = await http.put(`/eventos/${ev.id}`, { fim: '2027-02-19T04:00:00-03:00' });
    expect(mais).toMatchObject({ status: 409, body: { detalhes: { motivo: 'sem_compra' } } });
    expect((await http.put(`/eventos/${ev.id}`, { fim: '2027-02-17T04:00:00-03:00' })).status).toBe(200);
    lista = (await http.get(`/eventos/${ev.id}/compras`)).body;
    expect(lista).toHaveLength(3);
  });

  it('cancela, confirma por id e recusa o que não pode', async () => {
    const { http, token } = await admin();
    const ev = await eventoSemCompra(http);
    const c = (await http.post(`/eventos/${ev.id}/compras`, { caixas: 1 })).body;
    expect((await http.post(`/compras/${c.id}/cancelar`)).body.status).toBe('cancelada');
    expect((await http.post(`/compras/${c.id}/ja-paguei`)).status).toBe(409);
    await expect(confirmarCompra(db, c.id, 'x')).rejects.toMatchObject({ status: 409 });
    await expect(confirmarCompra(db, '00000000-0000-4000-8000-000000000000', 'x')).rejects.toMatchObject({ status: 404 });
    const c2 = (await http.post(`/eventos/${ev.id}/compras`, { caixas: 1 })).body;
    // "já paguei" sem corpo nenhum também vale
    const semCorpo = await request(app).post(`/compras/${c2.id}/ja-paguei`).set('Authorization', `Bearer ${token}`);
    expect(semCorpo.body).toMatchObject({ status: 'aguardando_confirmacao', comprovante: null });
    expect((await confirmarCompra(db, c2.id, 'x')).status).toBe('paga');

    const outro = await admin();
    expect((await outro.http.post(`/compras/${c2.id}/cancelar`)).status).toBe(404);
    expect((await outro.http.get(`/eventos/${ev.id}/compras`)).status).toBe(404);

    const semDatas = await criarEvento(http, { inicio: null, fim: null }, { pago: false });
    expect((await http.post(`/eventos/${semDatas.id}/compras`, { caixas: 1 })).status).toBe(400);
    const lanches = (await http.post(`/eventos/${semDatas.id}/setores`, { nome: 'L', prefixo: 'L', tipo: 'preparo' })).body;
    await http.post(`/setores/${lanches.id}/itens`, { nome: 'X', codigo: 'X', preco_centavos: 1 });
    expect((await http.post(`/eventos/${semDatas.id}/ativar`)).body.detalhes).toEqual({ motivo: 'sem_datas' });

    await pool.query("UPDATE eventos SET status = 'encerrado' WHERE id = $1", [ev.id]);
    expect((await http.post(`/eventos/${ev.id}/compras`, { caixas: 5 })).status).toBe(409);
    expect((await http.post(`/eventos/${ev.id}/compras`, { caixas: 0 })).status).toBe(400);
  });

  it('respeita preço vigente, mínimo, máximo de dias e Pix não configurado', async () => {
    const { http } = await admin();
    const ev = await eventoSemCompra(http);
    await expect(definirPreco(db, { valorCaixaDiaCentavos: 0 })).rejects.toMatchObject({ status: 400 });
    const p = await definirPreco(db, { valorCaixaDiaCentavos: 6000, minimoCentavos: 100000 });
    expect(p).toMatchObject({ valor_caixa_dia_centavos: 6000, minimo_centavos: 100000, max_dias: 15 });
    expect((await precoVigente(db)).valor_caixa_dia_centavos).toBe(6000);
    expect((await http.post(`/eventos/${ev.id}/compras`, { caixas: 1 })).body.total_centavos).toBe(100000);

    await definirPreco(db, { valorCaixaDiaCentavos: 6000, maxDias: 3 });
    expect((await precoVigente(db)).minimo_centavos).toBe(100000);
    expect((await http.post(`/eventos/${ev.id}/compras`, { caixas: 1 })).status).toBe(400);

    config.billingPix.chave = '';
    expect((await http.post(`/eventos/${ev.id}/compras`, { caixas: 1 })).status).toBe(503);
    config.billingPix.chave = 'chave que não existe';
    expect((await http.post(`/eventos/${ev.id}/compras`, { caixas: 1 })).status).toBe(503);
    expect((await http.get(`/eventos/${ev.id}/compras`)).body[0]).toMatchObject({ status: 'pendente', pix: null });
  });

  it('chave Pix com máscara vai normalizada no QR, com instruções, e o "já paguei" avisa o dono por e-mail', async () => {
    const { http } = await admin();
    const ev = await eventoSemCompra(http);
    Object.assign(config.billingPix, { chave: '(35) 99999-1234', instrucoes: 'Depois de pagar, clique em "Já paguei".' });
    config.ownerEmail = 'dono@fichafacil.com.br';
    try {
      const c = (await http.post(`/eventos/${ev.id}/compras`, { caixas: 1 })).body;
      expect(c.pix_copia_cola).toContain('0114+5535999991234');
      expect(c.pix).toMatchObject({ chave: '+5535999991234', tipo: 'PHONE', instrucoes: expect.stringContaining('Já paguei') });

      await http.post(`/compras/${c.id}/ja-paguei`, { comprovante: 'Pix do João' });
      expect(mailer.send).toHaveBeenCalledTimes(1);
      const msg = mailer.send.mock.calls[0][0];
      expect(msg.to).toBe('dono@fichafacil.com.br');
      expect(msg.subject).toMatch(/R\$\s?250,00/);
      expect(msg.text).toContain(c.txid);
      expect(msg.text).toContain('Pix do João');
      expect(msg.text).toContain('http://localhost:5174/pagamentos');

      // sem observação, o e-mail não traz a linha
      const c2 = (await http.post(`/eventos/${(await eventoSemCompra(http)).id}/compras`, { caixas: 1 })).body;
      await http.post(`/compras/${c2.id}/ja-paguei`, {});
      expect(mailer.send.mock.calls[1][0].text).not.toContain('Observação');
    } finally {
      config.billingPix.instrucoes = '';
    }
  });

  it('só o administrador compra', async () => {
    const { http, organizacao } = await admin();
    const ev = await eventoSemCompra(http);
    const { rows: [u] } = await pool.query(
      "INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, perfil, email_verificado_em) VALUES ($1, 'C', 'c@t.com', 'x', 'conferencia', now()) RETURNING id, organizacao_id",
      [organizacao.id],
    );
    const conf = api(signUser(u));
    expect((await conf.get(`/eventos/${ev.id}/compras`)).status).toBe(200);
    expect((await conf.post(`/eventos/${ev.id}/compras`, { caixas: 1 })).status).toBe(403);
  });
});

describe('limite de caixas', () => {
  it('não passa dos caixas pagos; balcão é livre; reparear revogado ocupa vaga', async () => {
    const { http } = await admin();
    const ev = await eventoSemCompra(http);
    const semCompra = await http.post(`/eventos/${ev.id}/aparelhos`, { numero: 1, nome: 'Caixa 1', modo: 'caixa' });
    expect(semCompra).toMatchObject({ status: 409, body: { detalhes: { motivo: 'limite_caixas' } } });
    expect(semCompra.body.erro).toMatch(/Balcões não pagam/);

    await confirmarCompra(db, (await http.post(`/eventos/${ev.id}/compras`, { caixas: 1 })).body.id, 'x');
    const cx1 = (await http.post(`/eventos/${ev.id}/aparelhos`, { numero: 1, nome: 'Caixa 1', modo: 'caixa' })).body;
    const cheio = await http.post(`/eventos/${ev.id}/aparelhos`, { numero: 2, nome: 'Caixa 2', modo: 'caixa' });
    expect(cheio.status).toBe(409);
    expect(cheio.body.erro).toMatch(/1 caixa pago\./);
    const balcao = (await http.post(`/eventos/${ev.id}/aparelhos`, { numero: 11, nome: 'Balcão', modo: 'balcao' })).body;
    expect((await http.put(`/aparelhos/${balcao.id}`, { modo: 'caixa' })).status).toBe(409);
    expect((await http.put(`/aparelhos/${cx1.id}`, { nome: 'Caixa da entrada' })).status).toBe(200);

    await http.post(`/aparelhos/${cx1.id}/revogar`);
    const cx2 = (await http.post(`/eventos/${ev.id}/aparelhos`, { numero: 2, nome: 'Caixa 2', modo: 'caixa' })).body;
    expect(cx2.modo).toBe('caixa');
    expect((await http.post(`/aparelhos/${cx1.id}/codigo-pareamento`)).status).toBe(409);
    await http.post(`/aparelhos/${cx2.id}/revogar`);
    const { body: { codigo } } = await http.post(`/aparelhos/${cx1.id}/codigo-pareamento`);
    expect(codigo).toMatch(/^\d{6}$/);

    await confirmarCompra(db, (await http.post(`/eventos/${ev.id}/compras`, { caixas: 3 })).body.id, 'x');
    for (const n of [3, 4, 5]) expect((await http.post(`/eventos/${ev.id}/aparelhos`, { numero: n, nome: `Caixa ${n}`, modo: 'caixa' })).status).toBe(201);
    const cheio3 = await http.post(`/eventos/${ev.id}/aparelhos`, { numero: 6, nome: 'Caixa 6', modo: 'caixa' });
    expect(cheio3.body.erro).toMatch(/3 caixas pagos/);
    // o código gerado antes não fura o limite na hora de parear
    const par = await api().post('/app/parear', { codigo });
    expect(par).toMatchObject({ status: 409, body: { detalhes: { motivo: 'limite_caixas' } } });
  });
});
