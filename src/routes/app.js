import { Router } from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { badRequest } from '../errors.js';
import { parse } from '../validate.js';
import { rand, sha256 } from '../lib/crypto.js';
import { rateLimit } from '../lib/rateLimit.js';
import { config } from '../config.js';
import { requireDevice } from '../middleware/auth.js';
import { pull, pullSchema, push, pushSchema } from '../services/sync.js';
import { assertLimiteCaixas } from '../services/compras.js';
import { assertLimiteTreino, TREINO } from '../services/treino.js';

/** Rotas usadas pelo app de operação (caixa e balcão). */
const router = Router();

router.post('/parear', rateLimit({ max: () => config.rateLimitMax, windowMs: 60_000 }), async (req, res) => {
  const { codigo } = parse(z.object({ codigo: z.string().regex(/^\d{6}$/, 'O código tem 6 dígitos') }), req.body);
  const token = rand.token();
  const result = await tx(async (db) => {
    // caixa revogado que volta a ser pareado ocupa de novo uma vaga de caixa
    const { rows: [revogado] } = await db.query(
      `SELECT a.id, a.evento_id, a.modo, e.treino FROM aparelhos a JOIN eventos e ON e.id = a.evento_id
        WHERE a.codigo_pareamento = $1 AND a.codigo_expira_em > now() AND a.revogado FOR UPDATE OF a`,
      [codigo],
    );
    if (revogado?.treino) await assertLimiteTreino(db, revogado.evento_id, revogado.modo, revogado.id);
    else if (revogado?.modo === 'caixa') await assertLimiteCaixas(db, revogado.evento_id, revogado.id);
    const { rows } = await db.query(
      `UPDATE aparelhos a SET token_hash = $2, pareado_em = now(), ultimo_contato = now(), revogado = false,
              codigo_pareamento = NULL, codigo_expira_em = NULL
         FROM eventos e
        WHERE a.codigo_pareamento = $1 AND a.codigo_expira_em > now() AND e.id = a.evento_id AND e.status <> 'encerrado'
        RETURNING a.id, a.numero, a.nome, a.modo, e.id AS evento_id, e.nome AS evento_nome`,
      [codigo, sha256(token)],
    );
    if (!rows[0]) throw badRequest('Código inválido ou expirado');
    return rows[0];
  });
  res.json({
    token,
    aparelho: { id: result.id, numero: result.numero, nome: result.nome, modo: result.modo },
    evento: { id: result.evento_id, nome: result.evento_nome },
  });
});

router.use(requireDevice);

/** Tudo o que o aparelho precisa para operar offline. */
router.get('/catalogo', async (req, res) => {
  const { eventoId, organizacaoId, id } = req.device;
  const [evento, setores, itens, operadores, atendidos, sequencias, vendas] = await Promise.all([
    query(`SELECT id, nome, nome_curto, codigo, status, qr_ativo, catalogo_versao, chave_hmac, chave_hmac_anterior, treino,
                  CASE WHEN treino THEN ${TREINO.fichas} END AS limite_fichas_treino,
                  (SELECT count(*) FROM fichas f WHERE f.evento_id = eventos.id) AS fichas_emitidas
             FROM eventos WHERE id = $1`, [eventoId]),
    query('SELECT id, nome, prefixo, tipo, modo_padrao, ordem FROM setores WHERE evento_id = $1 ORDER BY ordem, nome', [eventoId]),
    query(`SELECT id, setor_id, nome, nome_impressao, codigo, preco_centavos, ordem
             FROM itens WHERE evento_id = $1 AND ativo ORDER BY ordem, nome`, [eventoId]),
    query('SELECT id, nome, papel, pin_hash FROM operadores WHERE organizacao_id = $1 AND ativo ORDER BY nome', [organizacaoId]),
    query('SELECT setor_id FROM aparelho_setores WHERE aparelho_id = $1 ORDER BY setor_id', [id]),
    // últimos números já usados por este aparelho: o app continua daí (ex.: depois de reinstalado)
    query(`SELECT s.prefixo, max(split_part(f.codigo, '-', 2)::int) AS ultimo
             FROM fichas f JOIN setores s ON s.id = f.setor_id
             JOIN vendas v ON v.id = f.venda_id
            WHERE v.aparelho_id = $1 GROUP BY s.prefixo ORDER BY s.prefixo`, [id]),
    query('SELECT COALESCE(max(numero_local), 0) AS ultimo FROM vendas WHERE aparelho_id = $1', [id]),
  ]);
  const { chave_hmac: chave, chave_hmac_anterior: anterior, ...ev } = evento.rows[0];
  res.json({
    aparelho: { id, numero: req.device.numero, nome: req.device.nome, modo: req.device.modo, setores: atendidos.rows.map((r) => r.setor_id) },
    evento: { ...ev, chaves_qr: [chave, anterior].filter(Boolean) },
    setores: setores.rows,
    itens: itens.rows,
    operadores: operadores.rows,
    ultimos: {
      fichas: Object.fromEntries(sequencias.rows.map((r) => [r.prefixo, r.ultimo])),
      venda_numero: vendas.rows[0].ultimo,
    },
    servidor_em: new Date().toISOString(),
  });
});

router.post('/sync/push', async (req, res) => {
  const payload = parse(pushSchema, req.body);
  res.json(await push(req.device, payload));
});

router.get('/sync/pull', async (req, res) => {
  const params = parse(pullSchema, req.query);
  res.json(await pull({ query }, req.device, params));
});

export default router;
