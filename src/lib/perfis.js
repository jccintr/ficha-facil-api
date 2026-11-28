import { forbidden } from '../errors.js';

/** Escritas liberadas também ao perfil conferência: conciliação e resolução de alertas. */
const ESCRITA_CONFERENCIA = [/^\/eventos\/[^/]+\/conciliacoes$/, /^\/alertas\/[^/]+$/];

/**
 * Regras dos perfis do painel:
 * - administrador: tudo;
 * - conferência: consulta tudo (inclusive auditoria) e registra conciliações e resolve alertas;
 * - leitura: só consulta (sem auditoria);
 * - usuários e convites: só administrador.
 */
export function podeAcessar(perfil, method, path) {
  if (perfil === 'administrador') return true;
  if (/^\/usuarios(\/|$)/.test(path)) return false;
  if (method === 'GET' || method === 'HEAD') return perfil === 'conferencia' || path !== '/auditoria';
  return perfil === 'conferencia' && ESCRITA_CONFERENCIA.some((r) => r.test(path));
}

export function exigirPerfil(req, _res, next) {
  if (!podeAcessar(req.user.perfil, req.method, req.path)) throw forbidden('O seu perfil não permite esta ação');
  next();
}
