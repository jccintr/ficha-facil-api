import { config } from '../config.js';
import { normalizePixKey } from '../lib/chave-pix.js';

/**
 * Pix do dono da plataforma (variáveis BILLING_PIX_*). Não há gateway: o dinheiro cai direto na chave e quem confirma
 * é o dono, no backoffice. `configurado: false` traz o motivo (sem chave, ou chave que não dá para entender).
 */
export function pixDaPlataforma() {
  const { chave, tipo, recebedor, cidade, instrucoes } = config.billingPix;
  if (!chave) return { configurado: false, motivo: 'Defina BILLING_PIX_KEY na API para receber as compras.' };
  const n = normalizePixKey(chave, tipo);
  if (!n.ok) return { configurado: false, chave, motivo: `BILLING_PIX_KEY: ${n.message}` };
  return { configurado: true, chave: n.key, tipo: n.type, recebedor, cidade, instrucoes: instrucoes || null };
}

/** O que o cliente vê junto da cobrança em aberto: para quem pagar e como. */
export function pixParaCliente() {
  const p = pixDaPlataforma();
  return p.configurado ? { chave: p.chave, tipo: p.tipo, recebedor: p.recebedor, instrucoes: p.instrucoes } : null;
}
