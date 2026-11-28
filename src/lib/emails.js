/** Textos dos e-mails enviados pela plataforma. */
export const CODIGO_TTL_MIN = 15;
export const CONVITE_TTL_DIAS = 7;

const rodape = '\n\n—\nFicha Fácil · fichas impressas para eventos\nEste é um e-mail automático, não responda.';

export const emails = {
  verificacao: ({ to, nome, codigo }) => ({
    to,
    subject: `${codigo} é o seu código de ativação do Ficha Fácil`,
    text: `Olá, ${nome}!\n\nPara ativar a sua conta no Ficha Fácil, use o código:\n\n    ${codigo}\n\n`
      + `Ele vale por ${CODIGO_TTL_MIN} minutos. Se você não criou esta conta, ignore este e-mail.${rodape}`,
  }),
  recuperacao: ({ to, nome, codigo }) => ({
    to,
    subject: `${codigo} é o seu código para redefinir a senha do Ficha Fácil`,
    text: `Olá, ${nome}!\n\nRecebemos um pedido para redefinir a sua senha. Use o código:\n\n    ${codigo}\n\n`
      + `Ele vale por ${CODIGO_TTL_MIN} minutos. Se você não fez o pedido, ignore este e-mail: a sua senha continua a mesma.${rodape}`,
  }),
  recuperacaoPlataforma: ({ to, nome, codigo }) => ({
    to,
    subject: `${codigo} é o seu código para redefinir a senha do backoffice do Ficha Fácil`,
    text: `Olá, ${nome}!\n\nRecebemos um pedido para redefinir a senha do backoffice da plataforma. Use o código:\n\n    ${codigo}\n\n`
      + `Ele vale por ${CODIGO_TTL_MIN} minutos. Se não foi você, ignore este e-mail e confira quem tem acesso à sua caixa de entrada.${rodape}`,
  }),
  convite: ({ to, nome, organizacao, convidadoPor, perfil, link }) => ({
    to,
    subject: `Convite para o painel de ${organizacao} no Ficha Fácil`,
    text: `Olá, ${nome}!\n\n${convidadoPor} convidou você para acessar o painel de ${organizacao} no Ficha Fácil `
      + `com o perfil ${perfil}.\n\nPara criar a sua senha e entrar, acesse:\n\n    ${link}\n\n`
      + `O convite vale por ${CONVITE_TTL_DIAS} dias.${rodape}`,
  }),
};

/** Aviso ao dono da plataforma (OWNER_EMAIL): um cliente disse que pagou o Pix. */
export const avisoPagamento = ({ to, organizacao, evento, total, txid, comprovante, link }) => ({
  to,
  subject: `Pagamento informado: ${organizacao} (${total})`,
  text: `${organizacao} avisou que pagou ${total} pelos caixas-dia de ${evento}.\n\n`
    + `Identificador do Pix: ${txid}\n${comprovante ? `Observação do cliente: ${comprovante}\n` : ''}`
    + `\nConfira no extrato e confirme em:\n\n    ${link}${rodape}`,
});

export const PERFIL_NOME = { administrador: 'Administrador', conferencia: 'Conferência', leitura: 'Leitura' };
