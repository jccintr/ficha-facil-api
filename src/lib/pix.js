/**
 * "Pix copia e cola" estático (BR Code, padrão EMV do Banco Central) com valor e identificador da cobrança.
 * Referência: Manual de Padrões para Iniciação do Pix (BR Code).
 */
const campo = (id, valor) => `${id}${String(valor.length).padStart(2, '0')}${valor}`;

/** CRC16-CCITT (polinômio 0x1021, inicial 0xFFFF), em 4 dígitos hexadecimais maiúsculos. */
export function crc16(texto) {
  let crc = 0xffff;
  for (const byte of Buffer.from(texto, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Nome e cidade do recebedor vão sem acento e cortados no tamanho do padrão. */
const limpar = (t, max) => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 .-]/g, '').trim().slice(0, max);

export function brCode({ chave, nome, cidade, valorCentavos, txid, descricao }) {
  const conta = campo('00', 'br.gov.bcb.pix') + campo('01', chave) + (descricao ? campo('02', limpar(descricao, 40)) : '');
  const corpo = campo('00', '01')
    + campo('26', conta)
    + campo('52', '0000')
    + campo('53', '986')
    + campo('54', (valorCentavos / 100).toFixed(2))
    + campo('58', 'BR')
    + campo('59', limpar(nome, 25))
    + campo('60', limpar(cidade, 15))
    + campo('62', campo('05', txid))
    + '6304';
  return corpo + crc16(corpo);
}
