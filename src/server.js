import { config } from './config.js';
import { createApp } from './app.js';

createApp().listen(config.port, () => console.log(`Ficha Fácil API ouvindo na porta ${config.port}`));
