import { pool } from '../db.js';
import { migrate } from '../migrate.js';

const applied = await migrate(pool);
console.log(applied.length ? `Migrações aplicadas: ${applied.join(', ')}` : 'Banco já está atualizado');
await pool.end();
