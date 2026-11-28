import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildQr, formatCodigo, parseCodigo, verifyQr } from '../src/lib/ficha.js';
import { rand, safeEqual, sha256, signQr } from '../src/lib/crypto.js';
import { toCsv } from '../src/lib/csv.js';
import { rateLimit } from '../src/lib/rateLimit.js';
import { HttpError, badRequest, conflict, forbidden, notFound, toResponse, unauthorized } from '../src/errors.js';
import { parse, uuid } from '../src/validate.js';
import pg from 'pg';
import { fresh, migrate } from '../src/migrate.js';
import { pool } from '../src/db.js';

describe('código da ficha', () => {
  it('formata com ao menos 3 dígitos', () => {
    expect(formatCodigo('L', 2, 27)).toBe('L2-027');
    expect(formatCodigo('B', 12, 1234)).toBe('B12-1234');
  });

  it('decompõe códigos válidos e recusa inválidos', () => {
    expect(parseCodigo('L2-027')).toEqual({ prefixo: 'L', caixa: 2, seq: 27 });
    expect(parseCodigo('B12-1234')).toEqual({ prefixo: 'B', caixa: 12, seq: 1234 });
    for (const c of ['l2-027', 'L2-27', 'L123-001', 'L-001', 'LL2-001', '']) expect(parseCodigo(c)).toBeNull();
  });
});

describe('QR assinado', () => {
  const ficha = { evento: 'CRN27S', codigo: 'L2-027', itens: [{ codigo: 'XBUR', quantidade: 1 }, { codigo: 'XSAL', quantidade: 2 }] };

  it('gera e valida com a chave atual, com vários itens', () => {
    const qr = buildQr(ficha, 'chave');
    expect(qr).toMatch(/^FF2\|CRN27S\|L2-027\|XBUR:1,XSAL:2\|[0-9a-f]{12}$/);
    expect(verifyQr(qr, ['chave'])).toEqual(ficha);
    const um = buildQr({ evento: 'E', codigo: 'B2-001', itens: [{ codigo: 'CERV', quantidade: 3 }] }, 'k');
    expect(verifyQr(um, ['k'])).toEqual({ evento: 'E', codigo: 'B2-001', itens: [{ codigo: 'CERV', quantidade: 3 }] });
  });

  it('aceita a chave anterior e ignora chaves vazias', () => {
    const qr = buildQr(ficha, 'antiga');
    expect(verifyQr(qr, ['nova', null, 'antiga'])).toEqual(ficha);
  });

  it('recusa assinatura errada, conteúdo alterado e formato inválido', () => {
    const qr = buildQr(ficha, 'chave');
    expect(verifyQr(qr, ['outra'])).toBeNull();
    expect(verifyQr(qr.replace('XSAL:2', 'XSAL:9'), ['chave'])).toBeNull();
    expect(verifyQr('FF2|a|b', ['chave'])).toBeNull();
    expect(verifyQr(qr.replace('FF2', 'FF1'), ['chave'])).toBeNull();
    expect(verifyQr(qr.replace('XBUR:1', 'XBUR:0'), ['chave'])).toBeNull();
    expect(verifyQr(qr.replace('XBUR:1,', ''), ['chave'])).toBeNull();
    expect(verifyQr('FF2|E|L2-001|xbur:1|abcdefabcdef', ['chave'])).toBeNull();
  });
});

describe('crypto', () => {
  it('gera valores aleatórios no formato esperado', () => {
    expect(rand.pairingCode()).toMatch(/^\d{6}$/);
    expect(rand.token()).toMatch(/^[\w-]{43}$/);
    expect(rand.hmacKey()).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256('x')).toHaveLength(64);
    expect(signQr('abc', 'k')).toHaveLength(12);
  });

  it('compara em tempo constante, inclusive tamanhos diferentes', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('csv', () => {
  it('usa ; com BOM e escapa células', () => {
    const csv = toCsv(
      [{ key: 'a', label: 'A' }, { key: 'b', label: 'B;x' }],
      [{ a: 'texto "aspas"', b: null }, { a: new Date('2027-02-13T22:00:00Z'), b: 'linha\nquebrada' }, { a: 5 }],
    );
    expect(csv).toBe('﻿A;"B;x"\r\n"texto ""aspas""";\r\n2027-02-13T22:00:00.000Z;"linha\nquebrada"\r\n5;\r\n');
  });
});

describe('rate limit', () => {
  it('bloqueia acima do máximo e libera na janela seguinte', () => {
    let t = 0;
    const mw = rateLimit({ max: 2, windowMs: 1000, now: () => t });
    const call = () => { let err; mw({ ip: '1' }, {}, (e) => { err = e; }); return err; };
    expect(call()).toBeUndefined();
    expect(call()).toBeUndefined();
    expect(call()).toMatchObject({ status: 429 });
    t = 1000;
    expect(call()).toBeUndefined();
  });

  it('aceita o máximo como função e usa o relógio real por padrão', () => {
    const mw = rateLimit({ max: () => 1, windowMs: 60_000 });
    const next = vi.fn();
    mw({ ip: '2' }, {}, next);
    mw({ ip: '2' }, {}, next);
    expect(next).toHaveBeenNthCalledWith(1);
    expect(next.mock.calls[1][0]).toMatchObject({ status: 429 });
  });
});

describe('erros', () => {
  it('traduz cada tipo de erro', () => {
    expect(toResponse(badRequest('x', [1]))).toEqual({ status: 400, body: { erro: 'x', detalhes: [1] } });
    expect(toResponse(unauthorized())).toEqual({ status: 401, body: { erro: 'Não autenticado' } });
    expect(toResponse(forbidden()).status).toBe(403);
    expect(toResponse(notFound()).body.erro).toBe('Registro não encontrado');
    expect(toResponse(conflict('c')).status).toBe(409);
    expect(toResponse({ type: 'entity.parse.failed' })).toEqual({ status: 400, body: { erro: 'JSON inválido' } });
    expect(toResponse({ type: 'entity.too.large' }).status).toBe(413);
    expect(toResponse({ code: '23505', detail: 'd' })).toEqual({ status: 409, body: { erro: 'Registro duplicado', detalhes: 'd' } });
    expect(toResponse({ code: '23503' }).status).toBe(409);
    expect(toResponse(new Error('boom'))).toEqual({ status: 500, body: { erro: 'Erro interno' } });
    expect(toResponse(undefined).status).toBe(500);
    expect(new HttpError(418, 't')).toBeInstanceOf(Error);
  });

  it('parse lança 400 com os campos', () => {
    expect(parse(uuid, '6f1c2a4e-1111-4a5b-8c9d-123456789abc')).toBeTruthy();
    expect(() => parse(uuid, 'x')).toThrow(expect.objectContaining({ status: 400, detalhes: [expect.objectContaining({ campo: '' })] }));
  });
});

describe('config', () => {
  it('exige as variáveis obrigatórias e aplica padrões', async () => {
    const env = { ...process.env };
    try {
      vi.resetModules();
      delete process.env.JWT_SECRET;
      await expect(import('../src/config.js')).rejects.toThrow('JWT_SECRET');
      vi.resetModules();
      Object.assign(process.env, { JWT_SECRET: 's', RATE_LIMIT_MAX: '3', PORT: '8080', PAIRING_TTL_MINUTES: '5', CORS_ORIGIN: 'http://a', JWT_EXPIRES_IN: '1h', REPORT_TIMEZONE: 'UTC' });
      const { config } = await import('../src/config.js');
      expect(config).toMatchObject({ rateLimitMax: 3, port: 8080, pairingTtlMinutes: 5, corsOrigin: 'http://a', jwtExpiresIn: '1h', timezone: 'UTC' });
      vi.resetModules();
      for (const k of ['RATE_LIMIT_MAX', 'PORT', 'PAIRING_TTL_MINUTES', 'CORS_ORIGIN', 'JWT_EXPIRES_IN', 'REPORT_TIMEZONE']) delete process.env[k];
      const { config: padrao } = await import('../src/config.js');
      expect(padrao).toMatchObject({ rateLimitMax: 10, port: 3000, pairingTtlMinutes: 10, corsOrigin: '*', jwtExpiresIn: '12h', timezone: 'America/Sao_Paulo' });
    } finally {
      process.env = env;
      vi.resetModules();
    }
  });
});

describe('migrações', () => {
  it('não reaplica o que já foi aplicado', async () => {
    expect(await migrate(pool)).toEqual([]);
  });

  it('aplica arquivos novos em ordem, ignora o que não é .sql e desfaz em caso de erro', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mig-'));
    await writeFile(path.join(dir, '900_ok.sql'), 'CREATE TABLE tmp_mig_ok (x int);');
    await writeFile(path.join(dir, 'leia-me.txt'), 'ignorado');
    try {
      expect(await migrate(pool, dir)).toEqual(['900_ok.sql']);
      await writeFile(path.join(dir, '901_ruim.sql'), 'CREATE TABLE tmp_mig_ruim (x int); SELECT * FROM nao_existe;');
      await expect(migrate(pool, dir)).rejects.toThrow('Falha na migração 901_ruim.sql');
      const { rows } = await pool.query("SELECT to_regclass('tmp_mig_ruim') AS t");
      expect(rows[0].t).toBeNull();
    } finally {
      await pool.query("DROP TABLE IF EXISTS tmp_mig_ok; DELETE FROM schema_migrations WHERE nome LIKE '90%'");
    }
  });
});

describe('migrate:fresh', () => {
  it('apaga tabelas e views (até as que não vieram de migração) e aplica tudo de novo, num banco separado', async () => {
    await pool.query('DROP DATABASE IF EXISTS ff_fresh_teste');
    await pool.query('CREATE DATABASE ff_fresh_teste');
    const url = new URL(process.env.DATABASE_URL);
    url.pathname = '/ff_fresh_teste';
    const outro = new pg.Pool({ connectionString: url.toString() });
    try {
      // banco vazio: nada para apagar
      const primeiro = await fresh(outro);
      expect(primeiro.apagadas).toEqual([]);
      expect(primeiro.aplicadas).toContain('001_inicial.sql');

      await outro.query("INSERT INTO organizacoes (nome) VALUES ('Paróquia')");
      await outro.query('CREATE TABLE "solta ""x""" (a int); CREATE VIEW v_orgs AS SELECT nome FROM organizacoes');
      const segundo = await fresh(outro);
      expect(segundo.apagadas).toEqual(expect.arrayContaining(['organizacoes', 'schema_migrations', 'solta "x"']));
      expect(segundo.aplicadas).toEqual(primeiro.aplicadas);
      expect((await outro.query('SELECT count(*)::int AS n FROM organizacoes')).rows[0].n).toBe(0);
      expect((await outro.query("SELECT to_regclass('v_orgs') AS v")).rows[0].v).toBeNull();
    } finally {
      await outro.end();
      await pool.query('DROP DATABASE IF EXISTS ff_fresh_teste');
    }
  });
});
