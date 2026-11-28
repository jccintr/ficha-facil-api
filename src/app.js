import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { query } from './db.js';
import { notFound, toResponse } from './errors.js';
import { requireUser } from './middleware/auth.js';
import { exigirPerfil } from './lib/perfis.js';
import authRoutes from './routes/auth.js';
import eventosRoutes from './routes/eventos.js';
import catalogoRoutes from './routes/catalogo.js';
import operadoresRoutes from './routes/operadores.js';
import aparelhosRoutes from './routes/aparelhos.js';
import relatoriosRoutes from './routes/relatorios.js';
import appRoutes from './routes/app.js';
import usuariosRoutes from './routes/usuarios.js';
import cardapioRoutes from './routes/cardapio.js';
import comprasRoutes from './routes/compras.js';
import organizacaoRoutes from './routes/organizacao.js';
import plataformaRoutes from './routes/plataforma.js';

export function createApp({ logger = console } = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(cors({ origin: config.corsOrigin === '*' ? '*' : config.corsOrigin.split(',').map((o) => o.trim()) }));
  app.use(express.json({ limit: '2mb' }));

  app.get('/health', async (_req, res) => {
    await query('SELECT 1');
    res.json({ ok: true });
  });

  app.use('/auth', authRoutes);
  app.use('/app', appRoutes);
  app.use('/plataforma', plataformaRoutes);

  app.use(requireUser);
  app.use(exigirPerfil);
  app.use(usuariosRoutes);
  app.use(cardapioRoutes);
  app.use(comprasRoutes);
  app.use(organizacaoRoutes);
  app.use('/eventos', eventosRoutes);
  app.use('/operadores', operadoresRoutes);
  app.use(catalogoRoutes);
  app.use(aparelhosRoutes);
  app.use(relatoriosRoutes);

  app.use((_req, _res, next) => next(notFound('Rota')));

  app.use((err, _req, res, _next) => {
    const { status, body } = toResponse(err);
    if (status === 500) logger.error(err);
    res.status(status).json(body);
  });

  return app;
}
