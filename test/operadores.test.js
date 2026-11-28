import bcrypt from 'bcryptjs';
import { describe, expect, it } from 'vitest';
import { admin, cenario, pool, sessao } from './helpers.js';

describe('operadores', () => {
  it('cria, lista, altera (com e sem PIN) e exclui', async () => {
    const { http } = await admin();
    const op = (await http.post('/operadores', { nome: 'Ana', papel: 'operador', pin: '1234' })).body;
    expect(op).not.toHaveProperty('pin_hash');
    expect((await http.get('/operadores')).body).toHaveLength(1);
    const hash = async () => (await pool.query('SELECT pin_hash FROM operadores WHERE id = $1', [op.id])).rows[0].pin_hash;
    expect(await bcrypt.compare('1234', await hash())).toBe(true);
    expect((await http.put(`/operadores/${op.id}`, { papel: 'supervisor', ativo: false })).body).toMatchObject({ papel: 'supervisor', ativo: false });
    expect(await bcrypt.compare('1234', await hash())).toBe(true);
    await http.put(`/operadores/${op.id}`, { pin: '554433' });
    expect(await bcrypt.compare('554433', await hash())).toBe(true);
    const { rows } = await pool.query("SELECT dados FROM auditoria WHERE entidade = 'operador' AND acao = 'alterar' ORDER BY criado_em");
    expect(rows.map((r) => r.dados.pin_alterado)).toEqual([false, true]);
    expect((await http.delete(`/operadores/${op.id}`)).status).toBe(204);
    expect((await http.put(`/operadores/${op.id}`, { nome: 'x' })).status).toBe(404);
  });

  it('valida o PIN', async () => {
    const { http } = await admin();
    expect((await http.post('/operadores', { nome: 'A', papel: 'operador', pin: '12' })).status).toBe(400);
    expect((await http.post('/operadores', { nome: 'A', papel: 'gerente', pin: '1234' })).status).toBe(400);
  });

  it('não exclui operador que já registrou operações', async () => {
    const c = await cenario();
    await c.caixa.post('/app/sync/push', { sessoes: [sessao(c.operador.id)] });
    const res = await c.http.delete(`/operadores/${c.operador.id}`);
    expect(res.status).toBe(409);
  });

  it('isola as organizações', async () => {
    const a = await admin();
    const b = await admin();
    const op = (await a.http.post('/operadores', { nome: 'Ana', papel: 'operador', pin: '1234' })).body;
    expect((await b.http.delete(`/operadores/${op.id}`)).status).toBe(404);
  });
});
