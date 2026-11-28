import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../errors.js';
import { parse } from '../validate.js';
import { requireUser } from '../middleware/auth.js';
import { rateLimit } from '../lib/rateLimit.js';
import { sha256 } from '../lib/crypto.js';
import { emails } from '../lib/emails.js';
import { enviar, semEnvio } from '../lib/mailer.js';
import { config } from '../config.js';
import { criarAdmin, emailSchema, hashSenha, senhaSchema } from '../services/admin.js';
import { conferirCodigo, criarCodigo, sessao, usuarioPorEmail } from '../services/contas.js';

/** Autenticação do painel: cadastro, verificação do e-mail, login, recuperação de senha e aceite de convite. */
const router = Router();

const limite = () => rateLimit({ max: () => config.rateLimitMax, windowMs: 60_000 });
const codigo = z.string().trim().regex(/^\d{6}$/, 'O código tem 6 dígitos');

const cadastroSchema = z.object({
  organizacao: z.string().trim().min(1).max(120),
  nome: z.string().trim().min(1).max(120),
  email: emailSchema,
  senha: senhaSchema,
});
const loginSchema = z.object({ email: emailSchema, senha: z.string().min(1) });
const emailBody = z.object({ email: emailSchema });
const verificarSchema = z.object({ email: emailSchema, codigo });
const redefinirSchema = z.object({ email: emailSchema, codigo, senha: senhaSchema });
const aceitarSchema = z.object({ nome: z.string().trim().min(1).max(120).optional(), senha: senhaSchema });
const tokenParam = z.object({ token: z.string().min(20).max(100) });

const naoVerificada = () => forbidden('Conta não verificada. Confira o código enviado para o seu e-mail.', { motivo: 'conta_nao_verificada' });
const bloqueada = () => forbidden('Organização bloqueada. Entre em contato com o suporte.', { motivo: 'organizacao_bloqueada' });

async function enviarVerificacao(user) {
  const c = await criarCodigo({ query }, user.id, 'verificacao');
  await enviar(emails.verificacao({ to: user.email, nome: user.nome, codigo: c }));
}

/** Cadastro público: cria a organização e o primeiro administrador e envia o código de ativação. */
router.post('/cadastro', limite(), async (req, res) => {
  const data = parse(cadastroSchema, req.body);
  const { rows } = await query('SELECT 1 FROM usuarios WHERE email = $1', [data.email]);
  if (rows[0]) throw conflict('Este e-mail já está cadastrado');
  const { usuario } = await criarAdmin(data, { verificado: false });
  await enviarVerificacao(usuario);
  res.status(201).json({ email: usuario.email });
});

/** Confere o código de ativação e já devolve a sessão. */
router.post('/verificar-conta', limite(), async (req, res) => {
  const data = parse(verificarSchema, req.body);
  const user = await usuarioPorEmail(data.email);
  if (!user) throw badRequest('Código inválido ou expirado');
  if (user.email_verificado_em) throw conflict('Esta conta já foi verificada');
  await conferirCodigo(user.id, 'verificacao', data.codigo);
  await query('UPDATE usuarios SET email_verificado_em = now() WHERE id = $1', [user.id]);
  res.json(await sessao(user.id));
});

/** Reenvia o código de ativação. Responde 204 sempre, para não revelar quais e-mails existem. */
router.post('/reenviar-codigo', limite(), async (req, res) => {
  const { email } = parse(emailBody, req.body);
  const user = await usuarioPorEmail(email);
  if (user && !user.email_verificado_em) await enviarVerificacao(user);
  else semEnvio(email, user ? 'a conta já está confirmada (use o login ou "Esqueci a senha")' : 'não há usuário ativo com este e-mail');
  res.status(204).end();
});

router.post('/login', limite(), async (req, res) => {
  const { email, senha } = parse(loginSchema, req.body);
  const user = await usuarioPorEmail(email);
  if (!user || !(await bcrypt.compare(senha, user.senha_hash))) throw unauthorized('E-mail ou senha inválidos');
  if (!user.email_verificado_em) throw naoVerificada();
  if (user.bloqueada) throw bloqueada();
  res.json(await sessao(user.id));
});

/** Envia o código de recuperação. Responde 204 sempre. */
router.post('/esqueci-senha', limite(), async (req, res) => {
  const { email } = parse(emailBody, req.body);
  const user = await usuarioPorEmail(email);
  if (user?.email_verificado_em) {
    const c = await criarCodigo({ query }, user.id, 'recuperacao');
    await enviar(emails.recuperacao({ to: user.email, nome: user.nome, codigo: c }));
  } else {
    semEnvio(email, user ? 'a conta ainda não foi confirmada (confirme o cadastro primeiro)' : 'não há usuário ativo com este e-mail no painel');
  }
  res.status(204).end();
});

/** Troca a senha com o código de recuperação. As sessões abertas antes da troca deixam de valer. */
router.post('/redefinir-senha', limite(), async (req, res) => {
  const data = parse(redefinirSchema, req.body);
  const user = await usuarioPorEmail(data.email);
  if (!user?.email_verificado_em) throw badRequest('Código inválido ou expirado');
  await conferirCodigo(user.id, 'recuperacao', data.codigo);
  await query('UPDATE usuarios SET senha_hash = $2, senha_alterada_em = now() WHERE id = $1', [user.id, await hashSenha(data.senha)]);
  res.status(204).end();
});

const CONVITE_SQL = `SELECT c.*, o.nome AS organizacao_nome, o.bloqueada FROM convites c JOIN organizacoes o ON o.id = c.organizacao_id
                      WHERE c.token_hash = $1 AND c.aceito_em IS NULL AND c.expira_em > now()`;

/** Dados do convite para a tela de aceite (pública, pelo token do link). */
router.get('/convites/:token', async (req, res) => {
  const { token } = parse(tokenParam, req.params);
  const { rows: [c] } = await query(CONVITE_SQL, [sha256(token)]);
  if (!c) throw notFound('Convite');
  res.json({ organizacao: c.organizacao_nome, nome: c.nome, email: c.email, perfil: c.perfil });
});

/** Aceita o convite: cria o usuário (e-mail já confirmado pelo link) e devolve a sessão. */
router.post('/convites/:token/aceitar', limite(), async (req, res) => {
  const { token } = parse(tokenParam, req.params);
  const data = parse(aceitarSchema, req.body);
  const senhaHash = await hashSenha(data.senha);
  const usuarioId = await tx(async (db) => {
    const { rows: [c] } = await db.query(`${CONVITE_SQL} FOR UPDATE OF c`, [sha256(token)]);
    if (!c) throw notFound('Convite');
    if (c.bloqueada) throw bloqueada();
    const { rows: existe } = await db.query('SELECT 1 FROM usuarios WHERE email = $1', [c.email]);
    if (existe[0]) throw conflict('Este e-mail já tem uma conta');
    const { rows: [u] } = await db.query(
      `INSERT INTO usuarios (organizacao_id, nome, email, senha_hash, perfil, email_verificado_em)
       VALUES ($1, $2, $3, $4, $5, now()) RETURNING id`,
      [c.organizacao_id, data.nome ?? c.nome, c.email, senhaHash, c.perfil],
    );
    await db.query('UPDATE convites SET aceito_em = now() WHERE id = $1', [c.id]);
    return u.id;
  });
  res.status(201).json(await sessao(usuarioId));
});

router.get('/me', requireUser, async (req, res) => {
  const { usuario, organizacao } = await sessao(req.user.id);
  res.json({ ...usuario, organizacao });
});

/** O próprio usuário muda o nome (qualquer perfil). */
router.put('/me', requireUser, async (req, res) => {
  const { nome } = parse(z.object({ nome: z.string().trim().min(1).max(120) }), req.body);
  await query('UPDATE usuarios SET nome = $2 WHERE id = $1', [req.user.id, nome]);
  const { usuario, organizacao } = await sessao(req.user.id);
  res.json({ ...usuario, organizacao });
});

/**
 * Troca a senha estando logado. As outras sessões (outros navegadores) deixam de valer;
 * esta continua com o token novo devolvido aqui.
 */
router.post('/trocar-senha', requireUser, limite(), async (req, res) => {
  const { senha_atual: atual, senha_nova: nova } = parse(z.object({ senha_atual: z.string().min(1), senha_nova: senhaSchema }), req.body);
  const { rows: [u] } = await query('SELECT senha_hash FROM usuarios WHERE id = $1', [req.user.id]);
  if (!(await bcrypt.compare(atual, u.senha_hash))) throw badRequest('A senha atual não confere', [{ campo: 'senha_atual', mensagem: 'A senha atual não confere' }]);
  // arredonda para o segundo: o token novo, emitido no mesmo segundo, continua valendo; os anteriores caem
  await query("UPDATE usuarios SET senha_hash = $2, senha_alterada_em = date_trunc('second', now()) WHERE id = $1", [req.user.id, await hashSenha(nova)]);
  res.json(await sessao(req.user.id));
});

export default router;
