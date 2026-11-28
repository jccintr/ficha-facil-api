import { HttpError } from '../errors.js';

/** Limite simples em memória por IP (suficiente para uma instância). `max` pode ser um número ou uma função. */
export function rateLimit({ max, windowMs, now = Date.now }) {
  const hits = new Map();
  return (req, _res, next) => {
    const t = now();
    const key = req.ip;
    const entry = hits.get(key);
    if (!entry || t - entry.start >= windowMs) {
      hits.set(key, { start: t, count: 1 });
      return next();
    }
    entry.count += 1;
    if (entry.count > (typeof max === 'function' ? max() : max)) return next(new HttpError(429, 'Muitas tentativas. Aguarde um instante.'));
    return next();
  };
}
