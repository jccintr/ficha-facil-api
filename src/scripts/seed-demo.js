// Uso: npm run seed:demo [-- <minutos de validade dos códigos de pareamento>]
import { pool } from '../db.js';
import { resumoDemo, seedDemo } from '../services/demo.js';

const minutos = Number(process.argv[2]) || 60;
try {
  console.log(resumoDemo(await seedDemo({ minutos })));
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
