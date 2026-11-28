import { describe, expect, it } from 'vitest';
import { agora, admin, cenario, criarEvento, id, pool, sessao, venda } from './helpers.js';

const FAKE = '6f1c2a4e-1111-4a5b-8c9d-123456789abc';

/**
 * Evento com movimento: sessão fechada no caixa 2 com 3 vendas (uma cancelada), sangria, suprimento,
 * duas baixas (uma dupla), reimpressão e alertas.
 */
async function movimento() {
  const c = await cenario();
  const seqRef = {};
  const s = sessao(c.operador.id, { aberta_em: agora(-30) });
  const v1 = venda({ sessaoId: s.id, operadorId: c.operador.id, seqRef, minutos: 0, linhas: [{ item: c.xburger, qtd: 2, setor: 'L' }, { item: c.cerveja, qtd: 3, modo: 'unica', setor: 'B' }] });
  const v2 = venda({
    sessaoId: s.id, operadorId: c.operador.id, seqRef, minutos: 70, linhas: [{ item: c.refri, qtd: 1, setor: 'B' }],
    pagamentos: [{ id: id(), forma: 'pix', valor_centavos: 600 }],
  });
  const v3 = venda({
    sessaoId: s.id, operadorId: c.operador.id, seqRef, minutos: 80, linhas: [{ item: c.cerveja, qtd: 1, setor: 'B' }],
    pagamentos: [{ id: id(), forma: 'credito', valor_centavos: 1000 }],
  });
  await c.caixa.post('/app/sync/push', {
    sessoes: [s],
    movimentos: [
      { id: id(), sessao_id: s.id, tipo: 'suprimento', valor_centavos: 2000, operador_id: c.supervisor.id, criado_em: agora(10) },
      { id: id(), sessao_id: s.id, tipo: 'sangria', valor_centavos: 5000, operador_id: c.supervisor.id, criado_em: agora(20) },
    ],
    vendas: [v1, v2, v3],
    cancelamentos: [{ venda_id: v3.id, cancelada_por: c.supervisor.id, cancelada_em: agora(85), motivo: 'erro' }],
    reimpressoes: [{ id: id(), ficha_id: v1.fichas[0].id, operador_id: c.supervisor.id, criada_em: agora(5) }],
  });
  await c.caixa.post('/app/sync/push', { sessoes: [{ ...s, fechada_em: agora(120), informado_centavos: 15000 }] });
  const b = (codigo, min) => ({ id: id(), codigo, operador_id: c.operador.id, baixada_em: agora(min), valida: true });
  await c.balcao.post('/app/sync/push', { baixas: [b('B2-001', 2), b('B2-001', 3), b('L2-001', 4)] });
  return { ...c, s, v1, v2, v3 };
}

describe('painel', () => {
  it('resume vendas, setores, itens, fichas, aparelhos e alertas', async () => {
    const c = await movimento();
    const p = (await c.http.get(`/eventos/${c.evento.id}/painel`)).body;
    expect(p).toMatchObject({ vendas: 2, total_centavos: 8600, canceladas: 1, alertas_abertos: 1 });
    expect(p.por_setor).toEqual([
      { id: c.lanches.id, nome: 'Lanches', total_centavos: 5000 },
      { id: c.bebidas.id, nome: 'Bebidas', total_centavos: 3600 },
    ]);
    expect(p.top_itens.map((i) => [i.nome, i.quantidade])).toEqual([['Cerveja', 3], ['X-Burger', 2], ['Refrigerante', 1]]);
    expect(p.fichas).toEqual({ emitidas: 5, canceladas: 1, baixadas: 2 });
    expect(p.aparelhos.map((a) => [a.numero, a.online])).toEqual([[2, true], [3, true]]);
  });

  it('evento sem movimento', async () => {
    const { http } = await admin();
    const ev = await criarEvento(http);
    await http.post(`/eventos/${ev.id}/aparelhos`, { numero: 1, nome: 'Nunca pareado', modo: 'caixa' });
    const p = (await http.get(`/eventos/${ev.id}/painel`)).body;
    expect(p).toMatchObject({ vendas: 0, total_centavos: 0, canceladas: 0, por_setor: [], top_itens: [], alertas_abertos: 0 });
    expect(p.aparelhos[0].online).toBe(false);
    expect((await http.get(`/eventos/${FAKE}/painel`)).status).toBe(404);
  });
});

describe('relatórios', () => {
  it('vendas por item, com filtros de período, caixa e setor', async () => {
    const c = await movimento();
    const url = `/eventos/${c.evento.id}/relatorios/itens`;
    const todos = (await c.http.get(url)).body;
    expect(todos.map((r) => [r.codigo, r.quantidade, r.total_centavos])).toEqual([['XBUR', 2, 5000], ['CERV', 3, 3000], ['REFR', 1, 600]]);
    const periodo = (await c.http.get(`${url}?de=${encodeURIComponent(agora(60))}&ate=${encodeURIComponent(agora(75))}`)).body;
    expect(periodo.map((r) => r.codigo)).toEqual(['REFR']);
    expect((await c.http.get(`${url}?setor_id=${c.lanches.id}`)).body.map((r) => r.codigo)).toEqual(['XBUR']);
    expect((await c.http.get(`${url}?aparelho_id=${c.balcaoAp.id}`)).body).toEqual([]);
    expect((await c.http.get(`${url}?de=ontem`)).status).toBe(400);
  });

  it('exporta CSV', async () => {
    const c = await movimento();
    const res = await c.http.get(`/eventos/${c.evento.id}/relatorios/itens?formato=csv`);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/vendas-por-item\.csv/);
    expect(res.text.split('\r\n')[1]).toBe('Lanches;XBUR;X-Burger;2;5000');
  });

  it('pagamentos, horas e caixas', async () => {
    const c = await movimento();
    const base = `/eventos/${c.evento.id}/relatorios`;
    expect((await c.http.get(`${base}/pagamentos`)).body).toEqual([
      { forma: 'dinheiro', vendas: 1, total_centavos: 8000 },
      { forma: 'pix', vendas: 1, total_centavos: 600 },
    ]);
    // 22:00 UTC = 19:00 em Brasília; a 2ª venda é 70 minutos depois
    expect((await c.http.get(`${base}/horas`)).body).toEqual([
      { hora: '2027-02-13 19:00', vendas: 1, total_centavos: 8000 },
      { hora: '2027-02-13 20:00', vendas: 1, total_centavos: 600 },
    ]);
    expect((await c.http.get(`${base}/caixas`)).body).toEqual([
      expect.objectContaining({ numero: 2, operador: 'Ana', vendas: 2, total_centavos: 8600 }),
    ]);
    for (const r of ['pagamentos', 'horas', 'caixas', 'fichas', 'reimpressoes']) {
      const csv = await c.http.get(`${base}/${r}?formato=csv`);
      expect(csv.status, r).toBe(200);
      expect(csv.text.startsWith('﻿')).toBe(true);
    }
  });

  it('fichas por setor e reimpressões', async () => {
    const c = await movimento();
    const base = `/eventos/${c.evento.id}/relatorios`;
    expect((await c.http.get(`${base}/fichas`)).body).toEqual([
      expect.objectContaining({ setor: 'Lanches', emitidas: 2, baixadas: 1, pendentes: 1, canceladas: 0 }),
      expect.objectContaining({ setor: 'Bebidas', emitidas: 3, baixadas: 1, pendentes: 1, canceladas: 1 }),
    ]);
    expect((await c.http.get(`${base}/fichas?setor_id=${c.bebidas.id}`)).body).toHaveLength(1);
    const reimp = (await c.http.get(`${base}/reimpressoes`)).body;
    expect(reimp).toEqual([expect.objectContaining({ codigo: 'L2-001', caixa: 2, operador: 'Bia' })]);
  });
});

describe('alertas', () => {
  it('lista, filtra, resolve e reabre', async () => {
    const c = await movimento();
    const url = `/eventos/${c.evento.id}/alertas`;
    const [alerta] = (await c.http.get(url)).body;
    expect(alerta).toMatchObject({ tipo: 'baixa_duplicada', resolvido: false });
    const resolvido = (await c.http.patch(`/alertas/${alerta.id}`, { resolvido: true })).body;
    expect(resolvido).toMatchObject({ resolvido: true, resolvido_por: c.usuario.id, resolvido_em: expect.any(String) });
    expect((await c.http.get(`${url}?resolvido=false`)).body).toEqual([]);
    expect((await c.http.get(`${url}?resolvido=true`)).body).toHaveLength(1);
    expect((await c.http.patch(`/alertas/${alerta.id}`, { resolvido: false })).body).toMatchObject({ resolvido: false, resolvido_por: null });
    expect((await c.http.patch(`/alertas/${FAKE}`, { resolvido: true })).status).toBe(404);
    expect((await c.http.get(`/eventos/${FAKE}/alertas`)).status).toBe(404);
  });
});

describe('sessões de caixa', () => {
  it('calcula esperado e diferença do fechamento', async () => {
    const c = await movimento();
    const extra = sessao(c.operador.id);
    await c.caixa.post('/app/sync/push', { sessoes: [extra] });
    const lista = (await c.http.get(`/eventos/${c.evento.id}/sessoes-caixa`)).body;
    const fechada = lista.find((x) => x.id === c.s.id);
    // abertura 100,00 + dinheiro 80,00 + suprimento 20,00 − sangria 50,00 = 150,00
    expect(fechada).toMatchObject({
      caixa: 2, operador: 'Ana', abertura_centavos: 10000, dinheiro_centavos: 8000, pix_centavos: 600, debito_centavos: 0,
      credito_centavos: 0, suprimentos_centavos: 2000, sangrias_centavos: 5000, esperado_centavos: 15000, informado_centavos: 15000, diferenca_centavos: 0,
    });
    expect(lista.find((x) => x.id === extra.id)).toMatchObject({ esperado_centavos: 10000, informado_centavos: null, diferenca_centavos: null });
    expect((await c.http.get(`/eventos/${FAKE}/sessoes-caixa`)).status).toBe(404);
  });
});

describe('conciliação', () => {
  it('compara registrado e conferido por forma', async () => {
    const c = await movimento();
    const url = `/eventos/${c.evento.id}/conciliacoes`;
    const antes = (await c.http.get(url)).body;
    expect(antes.formas).toEqual([
      { forma: 'pix', registrado_centavos: 600, conferido_centavos: null, diferenca_centavos: null },
      { forma: 'debito', registrado_centavos: 0, conferido_centavos: null, diferenca_centavos: null },
      { forma: 'credito', registrado_centavos: 0, conferido_centavos: null, diferenca_centavos: null },
    ]);
    const l = (await c.http.post(url, { forma: 'pix', conferido_centavos: 500, observacao: 'extrato' })).body;
    expect(l).toMatchObject({ registrado_centavos: 600, conferido_centavos: 500 });
    await c.http.post(url, { forma: 'pix', conferido_centavos: 600 });
    const depois = (await c.http.get(url)).body;
    expect(depois.formas[0]).toEqual({ forma: 'pix', registrado_centavos: 600, conferido_centavos: 600, diferenca_centavos: 0 });
    expect(depois.lancamentos).toHaveLength(2);
    expect(depois.lancamentos[0]).toMatchObject({ usuario: 'Admin', observacao: null });
    expect((await c.http.post(url, { forma: 'dinheiro', conferido_centavos: 1 })).status).toBe(400);
    expect((await c.http.post(`/eventos/${FAKE}/conciliacoes`, { forma: 'pix', conferido_centavos: 1 })).status).toBe(404);
    expect((await c.http.get(`/eventos/${FAKE}/conciliacoes`)).status).toBe(404);
  });
});

describe('auditoria', () => {
  it('lista da organização com filtros por evento, data e limite', async () => {
    const c = await movimento();
    const todas = (await c.http.get('/auditoria')).body;
    expect(todas.length).toBeGreaterThan(5);
    const doEvento = (await c.http.get(`/auditoria?evento_id=${c.evento.id}`)).body;
    expect(doEvento.every((a) => a.evento_id === c.evento.id)).toBe(true);
    expect(doEvento.some((a) => a.acao === 'cancelar')).toBe(true);
    expect((await c.http.get('/auditoria?limite=2')).body).toHaveLength(2);
    await pool.query("UPDATE auditoria SET criado_em = now() - interval '1 day' WHERE acao = 'criar' AND entidade = 'evento'");
    const antigas = (await c.http.get(`/auditoria?antes=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}`)).body;
    expect(antigas.map((a) => a.entidade)).toEqual(['evento']);
    expect((await c.http.get(`/auditoria?evento_id=${FAKE}`)).status).toBe(404);
  });
});
