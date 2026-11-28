import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** Geradores aleatórios agrupados num objeto para poderem ser substituídos nos testes. */
export const rand = {
  token: () => randomBytes(32).toString('base64url'),
  hmacKey: () => randomBytes(32).toString('hex'),
  pairingCode: () => String(randomInt(0, 1_000_000)).padStart(6, '0'),
  emailCode: () => String(randomInt(0, 1_000_000)).padStart(6, '0'),
};

/** Assinatura do QR: HMAC-SHA256 do conteúdo, 12 primeiros caracteres hexadecimais. */
export const signQr = (content, key) => createHmac('sha256', key).update(content).digest('hex').slice(0, 12);

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
