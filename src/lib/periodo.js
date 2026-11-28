import { config } from '../config.js';

/** Data (aaaa-mm-dd) e hora (hh:mm) de um instante no fuso da plataforma. */
function local(instante, timeZone) {
  const partes = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(instante)).map((p) => [p.type, p.value]));
  return { data: `${partes.year}-${partes.month}-${partes.day}`, hora: `${partes.hour}:${partes.minute}` };
}

const diasEntre = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * Dias de evento cobrados (caixa-dia). Do dia em que abre até o último dia de vendas; fechar à meia-noite ou de
 * madrugada (antes do horário de abrir) conta como o dia anterior. Sem início ou fim, 0.
 */
export function diasDoEvento(inicio, fim, timeZone = config.timezone) {
  if (!inicio || !fim) return 0;
  const i = local(inicio, timeZone);
  const f = local(fim, timeZone);
  const viraNoite = f.hora <= i.hora && f.data > i.data;
  return Math.max(0, diasEntre(i.data, f.data) - (viraNoite ? 1 : 0) + 1);
}
