import { describe, it, expect } from 'vitest';
import { normalizePixKey } from '../src/lib/chave-pix.js';

// mesmos casos do OdontoApp, de onde veio a validação da chave
describe('normalizePixKey', () => {
  const ok = (raw, key, type, hint) => expect(normalizePixKey(raw, hint)).toEqual({ ok: true, key, type });

  it('CPF com máscara vira só dígitos', () => ok('529.982.247-25', '52998224725', 'CPF'));
  it('CNPJ com máscara vira só dígitos', () => ok('11.222.333/0001-81', '11222333000181', 'CNPJ'));
  it('CNPJ alfanumérico (2026) fica em maiúsculas', () => ok('12.abc.345/01de-35', '12ABC34501DE35', 'CNPJ'));
  it('telefone com máscara ganha +55', () => ok('(35) 99999-1234', '+5535999991234', 'PHONE'));
  it('telefone com +55 e espaços', () => ok('+55 35 99999-1234', '+5535999991234', 'PHONE'));
  it('e-mail vai para minúsculas', () => ok('  Loja@Email.COM ', 'loja@email.com', 'EMAIL'));
  it('chave aleatória vai para minúsculas, com os hífens', () => {
    ok('3F2A9C1E-8B7D-4E6A-9C1D-2B3A4F5E6D7C', '3f2a9c1e-8b7d-4e6a-9c1d-2b3a4f5e6d7c', 'RANDOM');
    ok('3F2A9C1E8B7D4E6A9C1D2B3A4F5E6D7C', '3f2a9c1e-8b7d-4e6a-9c1d-2b3a4f5e6d7c', 'RANDOM');
  });

  it('11 dígitos que só servem como telefone são telefone', () => ok('35999991234', '+5535999991234', 'PHONE'));
  it('11 dígitos que só servem como CPF são CPF', () => ok('11144477735', '11144477735', 'CPF'));

  describe('CPF x telefone', () => {
    const both = '35999990076'; // CPF válido e também tem cara de celular

    it('sem pista é ambígua e devolve as duas opções', () => {
      const r = normalizePixKey(both);
      expect(r).toMatchObject({ ok: false, code: 'PIX_KEY_AMBIGUOUS' });
      expect(r.candidates.map((c) => c.type).sort()).toEqual(['CPF', 'PHONE']);
    });
    it('a máscara resolve', () => {
      ok('359.999.900-76', both, 'CPF');
      ok('(35) 99999-0076', '+5535999990076', 'PHONE');
    });
    it('a dica de tipo resolve', () => {
      ok(both, both, 'CPF', 'CPF');
      ok(both, '+5535999990076', 'PHONE', 'PHONE');
    });
  });

  it('recusa o que não dá para entender', () => {
    for (const bad of ['12345', 'abc', '111.111.111-11', '529.982.247-26', 'sem arroba.com', '(35) 3333-1234', '+1 202 555 0100']) {
      expect(normalizePixKey(bad), bad).toMatchObject({ ok: false, code: 'PIX_KEY_INVALID' });
    }
  });
  it('vazio e dica incompatível', () => {
    expect(normalizePixKey('  ')).toMatchObject({ ok: false, code: 'PIX_KEY_EMPTY' });
    expect(normalizePixKey('loja@email.com', 'CPF')).toMatchObject({ ok: false, code: 'PIX_KEY_INVALID' });
    expect(normalizePixKey('loja@email.com', 'XYZ')).toMatchObject({ ok: false, code: 'PIX_KEY_INVALID' });
  });
});

describe('casos de borda', () => {
  it('dígitos verificadores que dão resto 10 (CPF) ou menor que 2 (CNPJ) viram 0', () => {
    expect(normalizePixKey('000.000.037-00')).toEqual({ ok: true, key: '00000003700', type: 'CPF' });
    expect(normalizePixKey('00.007.919/0001-07')).toEqual({ ok: true, key: '00007919000107', type: 'CNPJ' });
  });

  it('e-mail malformado, texto sem nada útil e símbolos soltos são recusados', () => {
    expect(normalizePixKey('a@b')).toMatchObject({ ok: false, code: 'PIX_KEY_INVALID' });
    expect(normalizePixKey('...')).toMatchObject({ ok: false, code: 'PIX_KEY_INVALID' });
    expect(normalizePixKey('abc$def')).toMatchObject({ ok: false, code: 'PIX_KEY_INVALID' });
  });

  it('telefone com 55 na frente e sem o +', () => {
    expect(normalizePixKey('5535999991234')).toEqual({ ok: true, key: '+5535999991234', type: 'PHONE' });
  });

  it('valor que não é texto e chave grande demais', () => {
    expect(normalizePixKey(null)).toMatchObject({ ok: false, code: 'PIX_KEY_EMPTY' });
    expect(normalizePixKey('a'.repeat(141))).toMatchObject({ ok: false, code: 'PIX_KEY_INVALID' });
  });
});
