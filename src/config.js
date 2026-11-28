/** Configuração lida das variáveis de ambiente (ver .env.example). */
function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Variável de ambiente ${name} não definida`);
  return value;
}

export const config = {
  port: Number(process.env.PORT) || 3000,
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: required('JWT_SECRET'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  pairingTtlMinutes: Number(process.env.PAIRING_TTL_MINUTES) || 10,
  timezone: process.env.REPORT_TIMEZONE || 'America/Sao_Paulo',
  // tentativas por minuto e por IP no login e no pareamento
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX) || 10,
  // endereço do painel web do cliente (usado nos links dos e-mails de convite)
  painelUrl: (process.env.PAINEL_URL || 'http://localhost:5173').replace(/\/+$/, ''),
  // SMTP (Hostinger: smtp.hostinger.com, porta 465). Sem SMTP_HOST, os e-mails saem no console.
  // endereço do backoffice da plataforma (link no e-mail de "já paguei")
  backofficeUrl: (process.env.BACKOFFICE_URL || 'http://localhost:5174').replace(/\/+$/, ''),
  // Cobrança manual por Pix, mesmo padrão do Delivroo e do OdontoApp: a chave é a do dono da plataforma.
  // Sem BILLING_PIX_KEY a compra de caixas-dia fica indisponível. Os testes trocam estes valores em config.billingPix.
  /* v8 ignore start */
  billingPix: {
    chave: process.env.BILLING_PIX_KEY || '',
    tipo: process.env.BILLING_PIX_KEY_TYPE || null, // CPF | CNPJ | PHONE | EMAIL | RANDOM (só quando a chave puder ser lida de dois jeitos)
    recebedor: process.env.BILLING_PIX_BENEFICIARY || 'Ficha Facil',
    cidade: process.env.BILLING_PIX_CITY || 'Brazopolis',
    instrucoes: process.env.BILLING_PIX_INSTRUCTIONS || '',
  },
  // recebe o aviso quando um cliente informa que pagou
  ownerEmail: process.env.OWNER_EMAIL || '',
  /* v8 ignore stop */
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT) || 465,
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'Ficha Fácil <nao-responda@fichafacil.com.br>',
  },
};
