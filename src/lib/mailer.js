import nodemailer from 'nodemailer';
import { config } from '../config.js';

let transport;

/**
 * Envio de e-mails. Com SMTP_HOST definido usa o SMTP (porta 465 = TLS direto); sem ele, monta a mensagem
 * sem enviar e mostra no console (útil em desenvolvimento). Objeto para poder ser substituído nos testes.
 */
export const mailer = {
  transport() {
    if (!transport) {
      const { host, port, user, pass } = config.smtp;
      transport = host
        ? nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } })
        : nodemailer.createTransport({ jsonTransport: true });
    }
    return transport;
  },
  /** Descarta o transporte atual (para recriar depois de mudar a configuração). */
  reset() {
    transport = undefined;
  },
  async send({ to, subject, text }) {
    const info = await mailer.transport().sendMail({ from: config.smtp.from, to, subject, text });
    if (!config.smtp.host) console.info(`[e-mail] para ${to} — ${subject}\n${text}\n`);
    return info;
  },
};

/** Envia sem derrubar a requisição: se o SMTP falhar, registra o erro (o usuário pode pedir o reenvio). */
export async function enviar(msg, logger = console) {
  try {
    await mailer.send(msg);
  } catch (err) {
    logger.error(err);
  }
}

/**
 * Pedido de código que não gerou e-mail (e-mail não cadastrado, conta não confirmada...). A resposta da API é a mesma
 * de propósito, para não revelar quais e-mails existem; em desenvolvimento (sem SMTP), o motivo aparece no console.
 */
export function semEnvio(email, motivo, logger = console) {
  if (!config.smtp.host) logger.info(`[e-mail] nenhum código enviado para ${email}: ${motivo}`);
}
