import { describe, expect, it } from 'vitest';
import { api, pool } from './helpers.js';
import { DEMO, resumoDemo, seedDemo } from '../src/services/demo.js';

describe('seed:demo', () => {
  it('cria a demo completa e utilizável', async () => {
    const r = await seedDemo({ minutos: 30 });
    expect(r.criado).toBe(true);
    expect(r.aparelhos.map((a) => [a.numero, a.modo, a.pareado])).toEqual([[1, 'caixa', false], [2, 'caixa', false], [11, 'balcao', false], [12, 'balcao', false]]);
    expect(r.aparelhos.every((a) => /^\d{6}$/.test(a.codigo))).toBe(true);
    const restante = new Date(r.aparelhos[0].expira_em) - Date.now();
    expect(restante).toBeGreaterThan(29 * 60_000);
    expect(restante).toBeLessThanOrEqual(30 * 60_000);

    // login no backoffice com o admin da demo
    const login = await api().post('/auth/login', { email: DEMO.admin.email, senha: DEMO.admin.senha });
    expect(login.status).toBe(200);
    const evento = (await api(login.body.token).get('/eventos')).body[0];
    expect(evento).toMatchObject({ codigo: 'DEMO', status: 'ativo' });

    // pareia o balcão de bebidas e confere o catálogo
    const par = await api().post('/app/parear', { codigo: r.aparelhos[3].codigo });
    const cat = (await api(par.body.token).get('/app/catalogo')).body;
    expect(cat.setores.map((s) => s.prefixo)).toEqual(['L', 'B', 'D']);
    expect(cat.itens).toHaveLength(10);
    expect(cat.setores.map((s) => s.modo_padrao)).toEqual(['unica', 'individual', 'individual']);
    expect(cat.operadores.map((o) => o.nome)).toEqual(['Ana', 'Bia', 'Caio']);
    expect(cat.aparelho.setores).toHaveLength(2);
  });

  it('rodar de novo só renova os códigos dos aparelhos não pareados', async () => {
    const r1 = await seedDemo();
    await api().post('/app/parear', { codigo: r1.aparelhos[0].codigo });
    const r2 = await seedDemo();
    expect(r2.criado).toBe(false);
    expect(r2.aparelhos[0]).toMatchObject({ pareado: true, codigo: null, expira_em: null });
    expect(r2.aparelhos[1].codigo).toMatch(/^\d{6}$/);
    const { rows } = await pool.query('SELECT count(*) AS n FROM eventos');
    expect(rows[0].n).toBe(1);
  });

  it('monta o resumo para o terminal', async () => {
    const r = await seedDemo();
    const texto = resumoDemo(r);
    expect(texto).toContain('Demo criada.');
    expect(texto).toContain('demo@fichafacil.com.br / demo1234');
    expect(texto).toContain('Bia    supervisor 9999');
    expect(texto).toMatch(/ 1 {2}Caixa 1 +caixa {3}código \d{6}/);
    expect(texto).toContain('Códigos válidos até');
    const todosPareados = { ...r, criado: false, aparelhos: r.aparelhos.map((a) => ({ ...a, pareado: true, codigo: null, expira_em: null })) };
    const t2 = resumoDemo(todosPareados);
    expect(t2).toContain('A demo já existia');
    expect(t2).toContain('já pareado');
    expect(t2).not.toContain('Códigos válidos até');
  });
});
