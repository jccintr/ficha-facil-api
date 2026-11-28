import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { agora, api, cenario, id, parear, pool, sessao, venda } from './helpers.js';
import { createApp } from '../src/app.js';

const push = (cliente, body) => cliente.post('/app/sync/push', body);

/** Cenário com sessão aberta no caixa. */
async function comSessao() {
  const c = await cenario();
  const s = sessao(c.operador.id);
  const r = await push(c.caixa, { sessoes: [s] });
  expect(r.body.aceitos.sessoes).toEqual([s.id]);
  const nova = (opts) => venda({ sessaoId: s.id, operadorId: c.operador.id, ...opts });
  return { ...c, s, nova };
}

const rejeicao = async (c, v) => {
  const res = await push(c.caixa, { vendas: [v] });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.aceitos.vendas).toEqual([]);
  return res.body.rejeitados[0].erro;
};

describe('catálogo do aparelho', () => {
  it('traz evento com chaves do QR, setores, itens ativos, operadores com hash do PIN e setores do balcão', async () => {
    const c = await cenario();
    await c.http.put(`/itens/${c.refri.id}`, { ativo: false });
    await c.http.post(`/eventos/${c.evento.id}/nova-chave`);
    const cat = (await c.balcao.get('/app/catalogo')).body;
    expect(cat.aparelho).toMatchObject({ numero: 3, modo: 'balcao', setores: [c.bebidas.id] });
    expect(cat.evento).toMatchObject({ codigo: c.evento.codigo, status: 'ativo', qr_ativo: true });
    expect(cat.evento.chaves_qr).toHaveLength(2);
    expect(cat.evento).not.toHaveProperty('chave_hmac');
    expect(cat.setores.map((s) => s.prefixo)).toEqual(['L', 'B']);
    expect(cat.itens.map((i) => i.codigo)).toEqual(['CERV', 'XBUR']);
    expect(cat.operadores.map((o) => o.nome)).toEqual(['Ana', 'Bia']);
    expect(cat.operadores[0].pin_hash).toMatch(/^\$2/);
    const cx = (await c.caixa.get('/app/catalogo')).body;
    expect(cx.evento.chaves_qr).toHaveLength(2);
  });

  it('informa os últimos números usados pelo aparelho', async () => {
    const c = await comSessao();
    expect((await c.caixa.get('/app/catalogo')).body.ultimos).toEqual({ fichas: {}, venda_numero: 0 });
    const seqRef = { L: 40, B: 113 };
    const v = c.nova({ seqRef, linhas: [{ item: c.xburger, qtd: 2, setor: 'L' }, { item: c.cerveja, qtd: 1, setor: 'B' }] });
    await push(c.caixa, { vendas: [{ ...v, numero_local: 12 }] });
    expect((await c.caixa.get('/app/catalogo')).body.ultimos).toEqual({ fichas: { B: 114, L: 42 }, venda_numero: 12 });
    expect((await c.balcao.get('/app/catalogo')).body.ultimos).toEqual({ fichas: {}, venda_numero: 0 });
  });

  it('evento sem chave anterior manda uma chave só', async () => {
    const c = await cenario();
    expect((await c.caixa.get('/app/catalogo')).body.evento.chaves_qr).toHaveLength(1);
  });
});

describe('push: regras gerais', () => {
  it('recusa evento em rascunho', async () => {
    const c = await cenario({ ativar: false });
    expect((await push(c.caixa, {})).status).toBe(409);
  });

  it('valida o formato do lote', async () => {
    const c = await cenario();
    const res = await push(c.caixa, { vendas: [{ id: 'x' }] });
    expect(res.status).toBe(400);
  });

  it('lote vazio é aceito', async () => {
    const c = await cenario();
    expect((await push(c.caixa, {})).body).toEqual({
      aceitos: { sessoes: [], movimentos: [], vendas: [], cancelamentos: [], reimpressoes: [], baixas: [] },
      rejeitados: [],
    });
  });

  it('aceita lote atrasado depois do encerramento', async () => {
    const c = await cenario();
    await c.http.post(`/eventos/${c.evento.id}/encerrar`);
    const s = sessao(c.operador.id);
    expect((await push(c.caixa, { sessoes: [s] })).body.aceitos.sessoes).toEqual([s.id]);
  });

  it('erro inesperado do banco vira 500 e é registrado no log', async () => {
    const c = await cenario();
    const erros = [];
    const app = createApp({ logger: { error: (e) => erros.push(e) } });
    const { body: cod } = await c.http.post(`/aparelhos/${c.caixaAp.id}/codigo-pareamento`);
    const { body: par } = await request(app).post('/app/parear').send({ codigo: cod.codigo });
    const res = await request(app).post('/app/sync/push').set('Authorization', `Bearer ${par.token}`)
      .send({ sessoes: [sessao(c.operador.id, { abertura_centavos: 3_000_000_000 })] });
    expect(res.status).toBe(500);
    expect(erros).toHaveLength(1);
  });
});

describe('sessões e movimentos de caixa', () => {
  it('abre, fecha (idempotente) e não deixa reabrir nem alterar o fechamento', async () => {
    const c = await cenario();
    const s = sessao(c.operador.id);
    await push(c.caixa, { sessoes: [s] });
    const fechada = { ...s, fechada_em: agora(60), informado_centavos: 15000 };
    expect((await push(c.caixa, { sessoes: [fechada] })).body.aceitos.sessoes).toEqual([s.id]);
    await push(c.caixa, { sessoes: [{ ...s, fechada_em: agora(90), informado_centavos: 1 }] });
    await push(c.caixa, { sessoes: [s] });
    const { rows } = await pool.query('SELECT fechada_em, informado_centavos FROM sessoes_caixa WHERE id = $1', [s.id]);
    expect(rows[0]).toMatchObject({ informado_centavos: 15000, fechada_em: new Date(agora(60)) });
  });

  it('recusa fechamento incompleto, operador desconhecido, sessão de outro aparelho e aparelho de balcão', async () => {
    const c = await cenario();
    const s = sessao(c.operador.id);
    const outroCaixa = await parear(c.http, (await c.http.post(`/eventos/${c.evento.id}/aparelhos`, { numero: 4, nome: 'C4', modo: 'caixa' })).body.id);
    await push(outroCaixa, { sessoes: [s] });
    const res = await push(c.caixa, {
      sessoes: [s, sessao(c.operador.id, { fechada_em: agora() }), sessao(id())],
    });
    expect(res.body.rejeitados.map((r) => r.erro)).toEqual([
      'Sessão pertence a outro aparelho', 'Fechamento exige data e valor informado', 'Operador desconhecido',
    ]);
    const bal = await push(c.balcao, { sessoes: [sessao(c.operador.id)] });
    expect(bal.body.rejeitados[0].erro).toBe('Operação permitida só para aparelho de caixa');
  });

  it('registra sangria e suprimento de forma idempotente', async () => {
    const c = await comSessao();
    const m = { id: id(), sessao_id: c.s.id, tipo: 'sangria', valor_centavos: 5000, operador_id: c.supervisor.id, criado_em: agora(30), observacao: 'cofre' };
    expect((await push(c.caixa, { movimentos: [m, m] })).body.aceitos.movimentos).toEqual([m.id, m.id]);
    const { rows } = await pool.query('SELECT count(*) AS n FROM movimentos_caixa');
    expect(rows[0].n).toBe(1);
    const semSessao = await push(c.caixa, { movimentos: [{ ...m, id: id(), sessao_id: id() }] });
    expect(semSessao.body.rejeitados[0].erro).toBe('Sessão de caixa não encontrada para este aparelho');
    const semObs = { ...m, id: id(), tipo: 'suprimento', observacao: undefined };
    expect((await push(c.caixa, { movimentos: [semObs] })).body.aceitos.movimentos).toEqual([semObs.id]);
  });
});

describe('vendas', () => {
  it('grava venda com fichas individuais, única e de preparo, com pagamento misto', async () => {
    const c = await comSessao();
    const v = c.nova({
      nome_cliente: 'Maria',
      linhas: [
        { item: c.xburger, qtd: 2, setor: 'L' },
        { item: c.cerveja, qtd: 3, modo: 'unica', setor: 'B' },
        { item: c.refri, qtd: 2, setor: 'B' },
      ],
      pagamentos: [
        { id: id(), forma: 'dinheiro', valor_centavos: 5000, recebido_centavos: 5500 },
        { id: id(), forma: 'pix', valor_centavos: 4200 },
      ],
    });
    const res = await push(c.caixa, { vendas: [v, v] });
    expect(res.body).toMatchObject({ aceitos: { vendas: [v.id, v.id] }, rejeitados: [] });
    const { rows } = await pool.query('SELECT codigo, quantidade, tem_canhoto FROM fichas ORDER BY codigo');
    expect(rows).toEqual([
      { codigo: 'B2-001', quantidade: 3, tem_canhoto: false },
      { codigo: 'B2-002', quantidade: 1, tem_canhoto: false },
      { codigo: 'B2-003', quantidade: 1, tem_canhoto: false },
      { codigo: 'L2-001', quantidade: 1, tem_canhoto: true },
      { codigo: 'L2-002', quantidade: 1, tem_canhoto: true },
    ]);
    const { rows: [vd] } = await pool.query('SELECT nome_cliente, total_centavos, troco_centavos FROM vendas');
    expect(vd).toEqual({ nome_cliente: 'Maria', total_centavos: 9200, troco_centavos: 500 });
  });

  it('venda de valor zero sem pagamento', async () => {
    const c = await comSessao();
    await c.http.put(`/itens/${c.refri.id}`, { preco_centavos: 0 });
    const refri = { ...c.refri, preco_centavos: 0 };
    const v = c.nova({ linhas: [{ item: refri, qtd: 1, setor: 'B' }], pagamentos: [] });
    expect((await push(c.caixa, { vendas: [v] })).body.aceitos.vendas).toEqual([v.id]);
  });

  it('recusa venda de outro aparelho com o mesmo id e venda sem sessão', async () => {
    const c = await comSessao();
    const v = c.nova({ linhas: [{ item: c.refri, qtd: 1, setor: 'B' }] });
    await push(c.caixa, { vendas: [v] });
    const outroAp = (await c.http.post(`/eventos/${c.evento.id}/aparelhos`, { numero: 4, nome: 'C4', modo: 'caixa' })).body;
    const outro = await parear(c.http, outroAp.id);
    expect((await push(outro, { vendas: [v] })).body.rejeitados[0].erro).toBe('Venda pertence a outro aparelho');
    expect(await rejeicao(c, { ...c.nova({ linhas: [{ item: c.refri, qtd: 1, setor: 'B' }] }), sessao_id: id() }))
      .toBe('Sessão de caixa não encontrada para este aparelho');
    expect(await rejeicao(c, { ...c.nova({ linhas: [{ item: c.refri, qtd: 1, setor: 'B' }] }), operador_id: id() })).toBe('Operador desconhecido');
  });

  it('confere totais, pagamentos e troco', async () => {
    const c = await comSessao();
    const linhas = [{ item: c.refri, qtd: 2, setor: 'B' }];
    expect(await rejeicao(c, { ...c.nova({ linhas }), total_centavos: 1 })).toBe('Total da venda não confere com os itens');
    expect(await rejeicao(c, c.nova({ linhas, pagamentos: [{ id: id(), forma: 'pix', valor_centavos: 100 }] }))).toBe('Pagamentos não fecham o total da venda');
    expect(await rejeicao(c, c.nova({ linhas, pagamentos: [{ id: id(), forma: 'dinheiro', valor_centavos: 1200 }] }))).toBe('Valor recebido em dinheiro inválido');
    expect(await rejeicao(c, c.nova({ linhas, pagamentos: [{ id: id(), forma: 'dinheiro', valor_centavos: 1200, recebido_centavos: 1000 }] }))).toBe('Valor recebido em dinheiro inválido');
    expect(await rejeicao(c, c.nova({ linhas, pagamentos: [{ id: id(), forma: 'debito', valor_centavos: 1200, recebido_centavos: 1200 }] }))).toBe('Valor recebido só se aplica a dinheiro');
    expect(await rejeicao(c, { ...c.nova({ linhas }), troco_centavos: 50 })).toBe('Troco não confere');
  });

  it('confere as fichas geradas', async () => {
    const c = await comSessao();
    const linhas = [{ item: c.refri, qtd: 2, setor: 'B' }];

    const semItem = c.nova({ linhas });
    semItem.fichas[0].itens[0].venda_item_id = id();
    expect(await rejeicao(c, semItem)).toBe('Ficha aponta para item que não está na venda');

    const itemDeFora = c.nova({ linhas });
    itemDeFora.itens[0].item_id = id();
    expect(await rejeicao(c, itemDeFora)).toBe('Item não pertence a este evento');

    const misturada = c.nova({ linhas: [{ item: c.xburger, qtd: 1, setor: 'L' }, { item: c.refri, qtd: 1, setor: 'B' }] });
    misturada.fichas[0].itens.push(misturada.fichas[1].itens[0]);
    misturada.fichas.pop();
    expect(await rejeicao(c, misturada)).toBe('Uma ficha só pode ter itens do mesmo setor');

    for (const codigo of ['X2-001', 'B9-001', 'B2-1', 'L2-001']) {
      const v = c.nova({ linhas });
      v.fichas[0].codigo = codigo;
      expect(await rejeicao(c, v)).toBe(`Código de ficha inválido: ${codigo}`);
    }

    const canhoto = c.nova({ linhas });
    canhoto.fichas[0].tem_canhoto = true;
    expect(await rejeicao(c, canhoto)).toBe('Canhoto só existe (e é obrigatório) em itens de preparo');
    const semCanhoto = c.nova({ linhas: [{ item: c.xburger, qtd: 1, setor: 'L' }] });
    semCanhoto.fichas[0].tem_canhoto = false;
    expect(await rejeicao(c, semCanhoto)).toBe('Canhoto só existe (e é obrigatório) em itens de preparo');

    const faltando = c.nova({ linhas });
    faltando.fichas.pop();
    expect(await rejeicao(c, faltando)).toBe('Fichas não correspondem à quantidade dos itens');

    const sobrando = c.nova({ linhas, modo: 'unica' });
    sobrando.fichas[0].itens[0].quantidade = 3;
    sobrando.fichas[0].valor_centavos = 1800;
    expect(await rejeicao(c, sobrando)).toBe('Fichas não correspondem à quantidade dos itens');

    const valor = c.nova({ linhas });
    valor.fichas[1].valor_centavos = 1;
    expect(await rejeicao(c, valor)).toBe('Valor da ficha não confere');
  });

  it('aceita qualquer divisão coerente: ficha única com itens diferentes ou uma por unidade', async () => {
    const c = await comSessao();
    const xsalada = (await c.http.post(`/setores/${c.lanches.id}/itens`, { nome: 'X-Salada', codigo: 'XSAL', preco_centavos: 2800 })).body;
    const juntos = c.nova({
      juntar: ['L'],
      linhas: [{ item: c.xburger, qtd: 1, setor: 'L' }, { item: xsalada, qtd: 1, setor: 'L' }, { item: c.refri, qtd: 1, setor: 'B' }, { item: c.cerveja, qtd: 2, modo: 'unica', setor: 'B' }],
    });
    expect((await push(c.caixa, { vendas: [juntos] })).body.rejeitados).toEqual([]);
    const { rows } = await pool.query(
      `SELECT f.codigo, f.quantidade, f.valor_centavos, f.tem_canhoto, count(fi.*) AS itens
         FROM fichas f JOIN ficha_itens fi ON fi.ficha_id = f.id GROUP BY f.id ORDER BY f.codigo`,
    );
    expect(rows).toEqual([
      { codigo: 'B2-001', quantidade: 1, valor_centavos: 600, tem_canhoto: false, itens: 1 },
      { codigo: 'B2-002', quantidade: 2, valor_centavos: 2000, tem_canhoto: false, itens: 1 },
      { codigo: 'L2-001', quantidade: 2, valor_centavos: 5300, tem_canhoto: true, itens: 2 },
    ]);
  });

  it('código de ficha repetido no evento é recusado', async () => {
    const c = await comSessao();
    const a = c.nova({ linhas: [{ item: c.refri, qtd: 1, setor: 'B' }] });
    const b = c.nova({ linhas: [{ item: c.refri, qtd: 1, setor: 'B' }] });
    const res = await push(c.caixa, { vendas: [a, b] });
    expect(res.body.aceitos.vendas).toEqual([a.id]);
    expect(res.body.rejeitados).toEqual([{ tipo: 'vendas', id: b.id, erro: 'Registro duplicado' }]);
    const { rows } = await pool.query('SELECT count(*) AS n FROM vendas');
    expect(rows[0].n).toBe(1);
  });

  it('balcão não vende', async () => {
    const c = await comSessao();
    const v = c.nova({ linhas: [{ item: c.refri, qtd: 1, setor: 'B' }] });
    expect((await push(c.balcao, { vendas: [v] })).body.rejeitados[0].erro).toBe('Operação permitida só para aparelho de caixa');
  });
});

describe('cancelamentos e reimpressões', () => {
  it('supervisor cancela a venda e as fichas; repetir é inofensivo', async () => {
    const c = await comSessao();
    const v = c.nova({ linhas: [{ item: c.refri, qtd: 2, setor: 'B' }] });
    await push(c.caixa, { vendas: [v] });
    const canc = { venda_id: v.id, cancelada_por: c.supervisor.id, cancelada_em: agora(5), motivo: 'Cliente desistiu' };
    expect((await push(c.caixa, { cancelamentos: [canc, canc] })).body.aceitos.cancelamentos).toEqual([v.id, v.id]);
    const { rows } = await pool.query('SELECT status FROM fichas');
    expect(rows.every((r) => r.status === 'cancelada')).toBe(true);
    const feed = await pool.query("SELECT dados FROM feed WHERE tipo = 'cancelamento'");
    expect(feed.rows).toEqual([{ dados: { venda_id: v.id, codigos: ['B2-001', 'B2-002'] } }]);
    const aud = await pool.query("SELECT ator_tipo, ator_id FROM auditoria WHERE acao = 'cancelar'");
    expect(aud.rows).toEqual([{ ator_tipo: 'operador', ator_id: c.supervisor.id }]);
  });

  it('recusa sem supervisor e venda de outro aparelho', async () => {
    const c = await comSessao();
    const v = c.nova({ linhas: [{ item: c.refri, qtd: 1, setor: 'B' }] });
    await push(c.caixa, { vendas: [v] });
    const res = await push(c.caixa, {
      cancelamentos: [
        { venda_id: v.id, cancelada_por: c.operador.id, cancelada_em: agora(), motivo: 'x' },
        { venda_id: id(), cancelada_por: c.supervisor.id, cancelada_em: agora(), motivo: 'x' },
      ],
    });
    expect(res.body.rejeitados.map((r) => r.erro)).toEqual(['Cancelamento exige supervisor', 'Venda não encontrada para este aparelho']);
  });

  it('cancelar depois da baixa gera alerta', async () => {
    const c = await comSessao();
    const v = c.nova({ linhas: [{ item: c.refri, qtd: 2, setor: 'B' }] });
    await push(c.caixa, { vendas: [v] });
    await push(c.balcao, { baixas: [{ id: id(), codigo: 'B2-002', operador_id: c.operador.id, baixada_em: agora(3), valida: true }] });
    await push(c.caixa, { cancelamentos: [{ venda_id: v.id, cancelada_por: c.supervisor.id, cancelada_em: agora(5), motivo: 'x' }] });
    const { rows } = await pool.query('SELECT tipo, codigo FROM alertas');
    expect(rows).toEqual([{ tipo: 'cancelamento_apos_baixa', codigo: 'B2-002' }]);
  });

  it('registra reimpressão uma vez só e audita', async () => {
    const c = await comSessao();
    const v = c.nova({ linhas: [{ item: c.refri, qtd: 1, setor: 'B' }] });
    await push(c.caixa, { vendas: [v] });
    const r = { id: id(), ficha_id: v.fichas[0].id, operador_id: c.supervisor.id, criada_em: agora(2) };
    expect((await push(c.caixa, { reimpressoes: [r, r] })).body.aceitos.reimpressoes).toEqual([r.id, r.id]);
    const { rows } = await pool.query('SELECT impressoes FROM fichas');
    expect(rows[0].impressoes).toBe(2);
    expect((await pool.query("SELECT count(*) AS n FROM auditoria WHERE acao = 'reimprimir'")).rows[0].n).toBe(1);
    const fora = await push(c.caixa, { reimpressoes: [{ ...r, id: id(), ficha_id: id() }] });
    expect(fora.body.rejeitados[0].erro).toBe('Ficha não encontrada para este aparelho');
  });
});

describe('baixas no balcão', () => {
  const baixa = (c, extra = {}) => ({ id: id(), codigo: 'B2-001', operador_id: c.operador.id, baixada_em: agora(10), valida: true, ...extra });

  it('registra baixa válida, publica no feed e é idempotente', async () => {
    const c = await cenario();
    const b = baixa(c);
    expect((await push(c.balcao, { baixas: [b, b] })).body.aceitos.baixas).toEqual([b.id, b.id]);
    expect((await pool.query('SELECT count(*) AS n FROM feed')).rows[0].n).toBe(1);
  });

  it('registra recusa com motivo e não publica no feed', async () => {
    const c = await cenario();
    const ok = baixa(c, { valida: false, motivo_recusa: 'já utilizada' });
    const res = await push(c.balcao, { baixas: [ok, baixa(c, { valida: false })] });
    expect(res.body.aceitos.baixas).toEqual([ok.id]);
    expect(res.body.rejeitados[0].erro).toBe('Baixa recusada exige o motivo');
    expect((await pool.query('SELECT count(*) AS n FROM feed')).rows[0].n).toBe(0);
  });

  it('recusa código inválido, operador desconhecido e aparelho de caixa', async () => {
    const c = await cenario();
    const res = await push(c.balcao, { baixas: [baixa(c, { codigo: 'lixo' }), baixa(c, { operador_id: id() })] });
    expect(res.body.rejeitados.map((r) => r.erro)).toEqual(['Código de ficha inválido: lixo', 'Operador desconhecido']);
    expect((await push(c.caixa, { baixas: [baixa(c)] })).body.rejeitados[0].erro).toBe('Operação permitida só para aparelho de balcão');
  });

  it('baixa dupla em balcões offline: vale a mais antiga e gera alerta', async () => {
    const c = await cenario();
    const ap = (await c.http.post(`/eventos/${c.evento.id}/aparelhos`, { numero: 4, nome: 'Balcão 2', modo: 'balcao' })).body;
    const balcao2 = await parear(c.http, ap.id);
    const tarde = baixa(c, { baixada_em: agora(20) });
    const cedo = baixa(c, { baixada_em: agora(15) });
    await push(c.balcao, { baixas: [tarde] });
    await push(balcao2, { baixas: [cedo] });
    const { rows } = await pool.query('SELECT id, duplicada FROM baixas ORDER BY baixada_em');
    expect(rows).toEqual([{ id: cedo.id, duplicada: false }, { id: tarde.id, duplicada: true }]);
    const alerta = (await pool.query('SELECT tipo, codigo, detalhes FROM alertas')).rows[0];
    expect(alerta).toMatchObject({ tipo: 'baixa_duplicada', codigo: 'B2-001' });
    expect(alerta.detalhes.baixas.map((b) => b.id)).toEqual([cedo.id, tarde.id]);
  });
});

describe('pull', () => {
  it('entrega o feed em ordem, com cursor e paginação', async () => {
    const c = await cenario();
    const codigos = ['B2-001', 'B2-002', 'B2-003'];
    await push(c.balcao, { baixas: codigos.map((codigo, i) => ({ id: id(), codigo, operador_id: c.operador.id, baixada_em: agora(i), valida: true })) });
    const p1 = (await c.caixa.get('/app/sync/pull?limite=2')).body;
    expect(p1).toMatchObject({ mais: true, evento_status: 'ativo', catalogo_versao: expect.any(Number) });
    expect(p1.eventos.map((e) => e.dados.codigo)).toEqual(['B2-001', 'B2-002']);
    expect(p1.eventos[0].dados).toMatchObject({ aparelho_numero: expect.any(Number), aparelho_nome: expect.any(String) }); // o balcão mostra onde a ficha já foi entregue
    const p2 = (await c.caixa.get(`/app/sync/pull?desde=${p1.cursor}&limite=2`)).body;
    expect(p2.eventos.map((e) => e.dados.codigo)).toEqual(['B2-003']);
    expect(p2.mais).toBe(false);
    const p3 = (await c.caixa.get(`/app/sync/pull?desde=${p2.cursor}`)).body;
    expect(p3).toMatchObject({ eventos: [], cursor: p2.cursor, mais: false });
    expect((await c.caixa.get('/app/sync/pull?desde=-1')).status).toBe(400);
  });

  it('não mistura eventos', async () => {
    const a = await cenario();
    const b = await cenario();
    await push(a.balcao, { baixas: [{ id: id(), codigo: 'B2-001', operador_id: a.operador.id, baixada_em: agora(), valida: true }] });
    expect((await b.balcao.get('/app/sync/pull')).body.eventos).toEqual([]);
    expect((await api().get('/app/sync/pull')).status).toBe(401);
  });
});
