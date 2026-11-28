import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { notFound } from '../errors.js';
import { parse, idParam } from '../validate.js';
import { auditUser } from '../lib/audit.js';
import { bumpCatalogoOrg } from '../lib/scope.js';

/** Operadores (caixas, balconistas e supervisores) da organização. Login no app por PIN. */
const router = Router();

const COLS = 'id, nome, papel, ativo, created_at';
// custo baixo de propósito: o PIN é conferido offline no aparelho
const hashPin = (pin) => bcrypt.hash(pin, 8);

const pin = z.string().regex(/^\d{4,6}$/, 'O PIN deve ter de 4 a 6 dígitos');
const base = { nome: z.string().trim().min(1).max(60), papel: z.enum(['operador', 'supervisor']) };
const createSchema = z.object({ ...base, pin });
const updateSchema = z.object({ ...base, pin, ativo: z.boolean() }).partial();

async function get(db, orgId, id) {
  const { rows } = await db.query(`SELECT ${COLS} FROM operadores WHERE id = $1 AND organizacao_id = $2`, [id, orgId]);
  if (!rows[0]) throw notFound('Operador');
  return rows[0];
}

router.get('/', async (req, res) => {
  const { rows } = await query(`SELECT ${COLS} FROM operadores WHERE organizacao_id = $1 ORDER BY nome`, [req.user.organizacaoId]);
  res.json(rows);
});

router.post('/', async (req, res) => {
  const data = parse(createSchema, req.body);
  const pinHash = await hashPin(data.pin);
  const operador = await tx(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO operadores (organizacao_id, nome, papel, pin_hash) VALUES ($1, $2, $3, $4) RETURNING ${COLS}`,
      [req.user.organizacaoId, data.nome, data.papel, pinHash],
    );
    await bumpCatalogoOrg(db, req.user.organizacaoId);
    await auditUser(db, req.user, { acao: 'criar', entidade: 'operador', entidadeId: rows[0].id, dados: { nome: data.nome, papel: data.papel } });
    return rows[0];
  });
  res.status(201).json(operador);
});

router.put('/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { pin: novoPin, ...data } = parse(updateSchema, req.body);
  const pinHash = novoPin ? await hashPin(novoPin) : null;
  const operador = await tx(async (db) => {
    const atual = await get(db, req.user.organizacaoId, id);
    const m = { ...atual, ...data };
    const { rows } = await db.query(
      `UPDATE operadores SET nome = $2, papel = $3, ativo = $4, pin_hash = COALESCE($5, pin_hash) WHERE id = $1 RETURNING ${COLS}`,
      [id, m.nome, m.papel, m.ativo, pinHash],
    );
    await bumpCatalogoOrg(db, req.user.organizacaoId);
    await auditUser(db, req.user, { acao: 'alterar', entidade: 'operador', entidadeId: id, dados: { ...data, pin_alterado: Boolean(novoPin) } });
    return rows[0];
  });
  res.json(operador);
});

router.delete('/:id', async (req, res) => {
  const { id } = parse(idParam, req.params);
  await tx(async (db) => {
    const atual = await get(db, req.user.organizacaoId, id);
    await db.query('DELETE FROM operadores WHERE id = $1', [id]);
    await bumpCatalogoOrg(db, req.user.organizacaoId);
    await auditUser(db, req.user, { acao: 'excluir', entidade: 'operador', entidadeId: id, dados: { nome: atual.nome } });
  });
  res.status(204).end();
});

export default router;
