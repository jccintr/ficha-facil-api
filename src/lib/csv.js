const cell = (value) => {
  if (value === null || value === undefined) return '';
  const s = value instanceof Date ? value.toISOString() : String(value);
  return /[";\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

/** CSV separado por ponto e vírgula (abre direto no Excel em pt-BR), com BOM para acentos. */
export function toCsv(columns, rows) {
  const lines = [columns.map((c) => cell(c.label)).join(';')];
  for (const row of rows) lines.push(columns.map((c) => cell(row[c.key])).join(';'));
  return `﻿${lines.join('\r\n')}\r\n`;
}
