export class HttpError extends Error {
  constructor(status, message, detalhes) {
    super(message);
    this.status = status;
    this.detalhes = detalhes;
  }
}

export const badRequest = (msg, detalhes) => new HttpError(400, msg, detalhes);
export const unauthorized = (msg = 'Não autenticado') => new HttpError(401, msg);
export const forbidden = (msg = 'Sem permissão', detalhes) => new HttpError(403, msg, detalhes);
export const notFound = (what = 'Registro') => new HttpError(404, `${what} não encontrado`);
export const conflict = (msg, detalhes) => new HttpError(409, msg, detalhes);

/** Traduz um erro qualquer em { status, body }. */
export function toResponse(err) {
  if (err instanceof HttpError) {
    return { status: err.status, body: { erro: err.message, ...(err.detalhes ? { detalhes: err.detalhes } : {}) } };
  }
  if (err?.type === 'entity.parse.failed') return { status: 400, body: { erro: 'JSON inválido' } };
  if (err?.type === 'entity.too.large') return { status: 413, body: { erro: 'Requisição muito grande' } };
  if (err?.code === '23505') return { status: 409, body: { erro: 'Registro duplicado', detalhes: err.detail } };
  if (err?.code === '23503') return { status: 409, body: { erro: 'Registro em uso ou referência inexistente', detalhes: err.detail } };
  return { status: 500, body: { erro: 'Erro interno' } };
}
