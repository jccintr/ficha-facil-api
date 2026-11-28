import { z } from 'zod';

/** Regras de setor e item, as mesmas no cardápio da organização e no catálogo de cada evento. */
export const modo = z.enum(['individual', 'unica']);
export const tipo = z.enum(['preparo', 'pronta_entrega']);
export const prefixo = z.string().trim().toUpperCase().regex(/^[A-Z]$/, 'Use uma única letra');
export const itemCodigo = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,8}$/, 'Use de 1 a 8 letras ou números');
export const nomeImpressao = z.string().trim().min(1).max(20);
