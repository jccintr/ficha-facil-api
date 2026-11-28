import { z } from 'zod';
import { badRequest } from './errors.js';

z.config(z.locales.ptBR());

/** Valida `data` com o schema zod; lança 400 com os campos inválidos. */
export function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw badRequest('Dados inválidos', result.error.issues.map((i) => ({ campo: i.path.join('.'), mensagem: i.message })));
  }
  return result.data;
}

export const uuid = z.uuid();
export const idParam = z.object({ id: uuid });
export const centavos = z.number().int().min(0);
export const dataHora = z.iso.datetime({ offset: true });
