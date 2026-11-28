import { Router } from 'express';
import { z } from 'zod';
import { tx } from '../db.js';
import { parse } from '../validate.js';
import { auditUser } from '../lib/audit.js';

/** Dados da organização (só administrador altera; ver lib/perfis.js). */
const router = Router();

router.put('/organizacao', async (req, res) => {
  const { nome } = parse(z.object({ nome: z.string().trim().min(1).max(120) }), req.body);
  const organizacao = await tx(async (db) => {
    const { rows } = await db.query('UPDATE organizacoes SET nome = $2 WHERE id = $1 RETURNING id, nome', [req.user.organizacaoId, nome]);
    await auditUser(db, req.user, { acao: 'alterar', entidade: 'organizacao', entidadeId: req.user.organizacaoId, dados: { nome } });
    return rows[0];
  });
  res.json(organizacao);
});

export default router;
