import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import { enviar, mailer, semEnvio } from '../src/lib/mailer.js';
import { api } from './helpers.js';

const msg = { to: 'a@a.com', subject: 'Assunto', text: 'Corpo' };

describe('mailer', () => {
  afterEach(() => {
    config.smtp.host = '';
    mailer.reset();
  });

  it('sem SMTP monta a mensagem e mostra no console', async () => {
    vi.restoreAllMocks();
    mailer.reset();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const r = await mailer.send(msg);
    expect(JSON.parse(r.message)).toMatchObject({ subject: 'Assunto', to: [{ address: 'a@a.com' }] });
    expect(info).toHaveBeenCalledWith(expect.stringContaining('[e-mail] para a@a.com'));
    expect(mailer.transport()).toBe(mailer.transport());
  });

  it('com SMTP usa o servidor configurado', async () => {
    vi.restoreAllMocks();
    mailer.reset();
    config.smtp.host = 'smtp.exemplo.com';
    const t = mailer.transport();
    expect(t.options).toMatchObject({ host: 'smtp.exemplo.com', port: 465, secure: true });
    const sendMail = vi.spyOn(t, 'sendMail').mockResolvedValue({ messageId: '1' });
    const info = vi.spyOn(console, 'info');
    await mailer.send(msg);
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ from: config.smtp.from, to: 'a@a.com' }));
    expect(info).not.toHaveBeenCalled();
  });

  it('enviar registra a falha sem lançar', async () => {
    mailer.send.mockRejectedValue(new Error('SMTP fora'));
    const logger = { error: vi.fn() };
    await expect(enviar(msg, logger)).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ message: 'SMTP fora' }));
  });
});

describe('pedido de código sem e-mail', () => {
  it('em desenvolvimento explica no console por que não mandou; com SMTP fica quieto', () => {
    const logger = { info: vi.fn() };
    semEnvio('x@y.com', 'não há usuário ativo com este e-mail', logger);
    expect(logger.info).toHaveBeenCalledWith('[e-mail] nenhum código enviado para x@y.com: não há usuário ativo com este e-mail');
    const host = config.smtp.host;
    config.smtp.host = 'smtp.exemplo.com';
    try {
      semEnvio('x@y.com', 'motivo', logger);
      expect(logger.info).toHaveBeenCalledTimes(1);
    } finally {
      config.smtp.host = host;
    }
  });

  it('as rotas públicas dizem o motivo no console (a resposta continua igual)', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const cad = await api().post('/auth/cadastro', { organizacao: 'Paróquia', nome: 'Ana', email: 'ana@teste.com', senha: 'senha-forte-1' });
    expect(cad.status).toBe(201);
    expect((await api().post('/auth/esqueci-senha', { email: 'ana@teste.com' })).status).toBe(204);
    expect((await api().post('/auth/esqueci-senha', { email: 'ninguem@teste.com' })).status).toBe(204);
    expect((await api().post('/auth/reenviar-codigo', { email: 'ninguem@teste.com' })).status).toBe(204);
    expect((await api().post('/plataforma/esqueci-senha', { email: 'ninguem@teste.com' })).status).toBe(204);
    const linhas = info.mock.calls.map((c) => c[0]);
    expect(linhas).toEqual([
      expect.stringContaining('ana@teste.com: a conta ainda não foi confirmada'),
      expect.stringContaining('ninguem@teste.com: não há usuário ativo com este e-mail no painel'),
      expect.stringContaining('ninguem@teste.com: não há usuário ativo com este e-mail'),
      expect.stringContaining('não há administrador da plataforma ativo'),
    ]);
    info.mockRestore();
  });
});
