import { safeEqual, signQr } from './crypto.js';

/** Código da ficha: <prefixo do setor><nº do caixa>-<sequencial com ao menos 3 dígitos>. Ex.: L2-027 */
export const formatCodigo = (prefixo, caixa, seq) => `${prefixo}${caixa}-${String(seq).padStart(3, '0')}`;

const CODIGO_RE = /^([A-Z])(\d{1,2})-(\d{3,})$/;

/** Decompõe um código em { prefixo, caixa, seq } ou devolve null. */
export function parseCodigo(codigo) {
  const m = CODIGO_RE.exec(codigo);
  if (!m) return null;
  return { prefixo: m[1], caixa: Number(m[2]), seq: Number(m[3]) };
}

/**
 * Conteúdo do QR: FF2|evento|codigo|ITEM:QTD,ITEM:QTD|assinatura
 * Ex.: FF2|DEMO|L1-027|XBUR:1,XSAL:1|9f2c4a1be07d — o balcão mostra os itens sem precisar de internet.
 */
export function buildQr({ evento, codigo, itens }, key) {
  const lista = itens.map((i) => `${i.codigo}:${i.quantidade}`).join(',');
  const content = ['FF2', evento, codigo, lista].join('|');
  return `${content}|${signQr(content, key)}`;
}

const ITENS_RE = /^[A-Z0-9]{1,8}:[1-9]\d*(,[A-Z0-9]{1,8}:[1-9]\d*)*$/;

/**
 * Valida um QR com a chave atual ou a anterior do evento.
 * Devolve { evento, codigo, itens: [{ codigo, quantidade }] } ou null se o formato ou a assinatura não conferem.
 */
export function verifyQr(qr, keys) {
  const parts = String(qr).split('|');
  if (parts.length !== 5 || parts[0] !== 'FF2' || !ITENS_RE.test(parts[3])) return null;
  const content = parts.slice(0, 4).join('|');
  const ok = keys.filter(Boolean).some((key) => safeEqual(signQr(content, key), parts[4]));
  if (!ok) return null;
  const itens = parts[3].split(',').map((p) => {
    const [codigo, quantidade] = p.split(':');
    return { codigo, quantidade: Number(quantidade) };
  });
  return { evento: parts[1], codigo: parts[2], itens };
}
