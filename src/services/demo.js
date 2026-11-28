import bcrypt from 'bcryptjs';
import { tx } from '../db.js';
import { rand } from '../lib/crypto.js';
import { gerarCodigoPareamento } from '../lib/pareamento.js';

export const DEMO = {
  organizacao: 'Ficha Fácil — Demonstração',
  admin: { nome: 'Admin Demo', email: 'demo@fichafacil.com.br', senha: 'demo1234' },
  evento: { nome: 'Festa Demo', nome_curto: 'FESTA DEMO', codigo: 'DEMO' },
  setores: [
    {
      nome: 'Lanches', prefixo: 'L', tipo: 'preparo', modo: 'unica',
      itens: [['X-Burger', 'XBUR', 2500], ['X-Salada', 'XSAL', 2800], ['Pastel', 'PAST', 900], ['Espetinho', 'ESPT', 1200]],
    },
    {
      nome: 'Bebidas', prefixo: 'B', tipo: 'pronta_entrega', modo: 'individual',
      itens: [['Cerveja', 'CERV', 1000], ['Refrigerante', 'REFR', 600], ['Água', 'AGUA', 400], ['Caipirinha', 'CAIP', 1500]],
    },
    {
      nome: 'Doces', prefixo: 'D', tipo: 'pronta_entrega', modo: 'individual',
      itens: [['Algodão-doce', 'ALGD', 800], ['Pipoca', 'PIPO', 700]],
    },
  ],
  operadores: [
    { nome: 'Ana', papel: 'operador', pin: '1111' },
    { nome: 'Caio', papel: 'operador', pin: '2222' },
    { nome: 'Bia', papel: 'supervisor', pin: '9999' },
  ],
  aparelhos: [
    { numero: 1, nome: 'Caixa 1', modo: 'caixa', setores: [] },
    { numero: 2, nome: 'Caixa 2', modo: 'caixa', setores: [] },
    { numero: 11, nome: 'Balcão Lanches', modo: 'balcao', setores: ['L'] },
    { numero: 12, nome: 'Balcão Bebidas e Doces', modo: 'balcao', setores: ['B', 'D'] },
  ],
};

async function criar(db) {
  const { rows: [org] } = await db.query('INSERT INTO organizacoes (nome) VALUES ($1) RETURNING id', [DEMO.organizacao]);
  await db.query(
    'INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, email_verificado_em) VALUES ($1, $2, $3, $4, now())',
    [org.id, DEMO.admin.nome, DEMO.admin.email, await bcrypt.hash(DEMO.admin.senha, 10)],
  );
  const { rows: [evento] } = await db.query(
    `INSERT INTO eventos (organizacao_id, nome, nome_curto, codigo, qr_ativo, chave_hmac, status, dias_contratados, caixas_contratados)
     VALUES ($1, $2, $3, $4, true, $5, 'ativo', 30, 2) RETURNING id`,
    [org.id, DEMO.evento.nome, DEMO.evento.nome_curto, DEMO.evento.codigo, rand.hmacKey()],
  );
  const setorId = {};
  for (const [ordem, s] of DEMO.setores.entries()) {
    const { rows: [setor] } = await db.query(
      'INSERT INTO setores (evento_id, nome, prefixo, tipo, modo_padrao, ordem) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [evento.id, s.nome, s.prefixo, s.tipo, s.modo, ordem],
    );
    setorId[s.prefixo] = setor.id;
    for (const [i, [nome, codigo, preco]] of s.itens.entries()) {
      await db.query(
        `INSERT INTO itens (evento_id, setor_id, nome, nome_impressao, codigo, preco_centavos, ordem)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [evento.id, setor.id, nome, nome.toUpperCase(), codigo, preco, i],
      );
    }
  }
  for (const o of DEMO.operadores) {
    await db.query(
      'INSERT INTO operadores (organizacao_id, nome, papel, pin_hash) VALUES ($1, $2, $3, $4)',
      [org.id, o.nome, o.papel, await bcrypt.hash(o.pin, 8)],
    );
  }
  for (const a of DEMO.aparelhos) {
    const { rows: [ap] } = await db.query(
      'INSERT INTO aparelhos (evento_id, numero, nome, modo) VALUES ($1, $2, $3, $4) RETURNING id',
      [evento.id, a.numero, a.nome, a.modo],
    );
    for (const prefixo of a.setores) {
      await db.query('INSERT INTO aparelho_setores (aparelho_id, setor_id) VALUES ($1, $2)', [ap.id, setorId[prefixo]]);
    }
  }
  return evento.id;
}

/**
 * Cria (uma vez) uma organização de demonstração com evento ativo, cardápio, operadores e aparelhos.
 * Se a demo já existe, só gera novos códigos de pareamento para os aparelhos ainda não pareados.
 */
export async function seedDemo({ minutos = 60 } = {}) {
  return tx(async (db) => {
    const { rows: [existente] } = await db.query(
      `SELECT e.id FROM eventos e JOIN usuarios u ON u.organizacao_id = e.organizacao_id
        WHERE u.email = $1 AND e.codigo = $2`,
      [DEMO.admin.email, DEMO.evento.codigo],
    );
    const criado = !existente;
    const eventoId = existente?.id ?? (await criar(db));
    const { rows: aparelhos } = await db.query(
      'SELECT id, numero, nome, modo, token_hash IS NOT NULL AS pareado FROM aparelhos WHERE evento_id = $1 ORDER BY numero',
      [eventoId],
    );
    const lista = [];
    for (const a of aparelhos) {
      const codigo = a.pareado ? null : await gerarCodigoPareamento(db, a.id, minutos);
      lista.push({ numero: a.numero, nome: a.nome, modo: a.modo, pareado: a.pareado, codigo: codigo?.codigo ?? null, expira_em: codigo?.expira_em ?? null });
    }
    return { criado, eventoId, admin: DEMO.admin, operadores: DEMO.operadores, aparelhos: lista };
  });
}

/** Texto amigável com o resultado do seed (usado pelo script). */
export function resumoDemo(r) {
  const linhas = [
    r.criado ? 'Demo criada.' : 'A demo já existia: códigos de pareamento renovados.',
    '',
    `Painel do cliente: ${r.admin.email} / ${r.admin.senha}`,
    '',
    'Operadores (PIN):',
    ...r.operadores.map((o) => `  ${o.nome.padEnd(6)} ${o.papel.padEnd(10)} ${o.pin}`),
    '',
    'Aparelhos:',
    ...r.aparelhos.map((a) => `  ${String(a.numero).padStart(2)}  ${a.nome.padEnd(24)} ${a.modo.padEnd(7)} ${a.pareado ? 'já pareado' : `código ${a.codigo}`}`),
  ];
  const expira = r.aparelhos.find((a) => a.expira_em)?.expira_em;
  if (expira) linhas.push('', `Códigos válidos até ${new Date(expira).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.`);
  return linhas.join('\n');
}
