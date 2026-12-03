const fs = require('fs');
const path = require('path');
const { isPathInside } = require('./security');

/**
 * Guarda na pasta de exportações um arquivo que o SERVIDOR entregou (exportação do painel de BI para a Central de Downloads).
 * Só grava dentro da pasta de exportações, com nome limpo e extensão da lista, e nunca por cima de outro arquivo (nome ganha data e hora
 * e, se ainda assim existir, um número). O conteúdo chega em base64; o tamanho é limitado.
 */
const TYPES = new Set(['xlsx', 'csv', 'json', 'pdf']);
const MAX_BYTES = 6 * 1024 * 1024;

function storeExportFile({ baseDir, fileName, fileType, data, now = new Date() }) {
  const type = String(fileType || '').toLowerCase();
  if (!TYPES.has(type)) return { ok: false, error: 'Formato não aceito.' };
  if (typeof data !== 'string' || !data) return { ok: false, error: 'Arquivo vazio.' };
  if (Math.floor((data.length * 3) / 4) > MAX_BYTES) return { ok: false, error: 'Arquivo grande demais.' };
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_BYTES) return { ok: false, error: 'Arquivo inválido.' };

  const stem = String(fileName || '').replace(/\.[A-Za-z0-9]+$/, '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 100) || 'painel';
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
  try {
    fs.mkdirSync(baseDir, { recursive: true });
    let localPath = path.join(baseDir, `bi_${stem}_${stamp}.${type}`);
    for (let n = 2; fs.existsSync(localPath) && n < 100; n++) localPath = path.join(baseDir, `bi_${stem}_${stamp}_${n}.${type}`);
    if (fs.existsSync(localPath) || !isPathInside(baseDir, localPath)) return { ok: false, error: 'Não foi possível escolher o nome do arquivo.' };
    fs.writeFileSync(localPath, bytes, { flag: 'wx' });
    return { ok: true, localPath, size: bytes.length };
  } catch (e) {
    return { ok: false, error: 'Não foi possível gravar o arquivo na pasta de exportações.' };
  }
}

module.exports = { storeExportFile, MAX_BYTES };
