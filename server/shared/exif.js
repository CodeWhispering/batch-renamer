/**
 * Lê a data em que a foto foi tirada (EXIF DateTimeOriginal) do começo de um JPEG.
 * Só o necessário: segmento APP1 "Exif", cabeçalho TIFF (II ou MM), IFD0 e a sub-IFD Exif.
 * Devolve componentes { y, M, d, h, m, s } na hora da câmera, ou null.
 */
const DATE_TIME_ORIGINAL = 0x9003;
const DATE_TIME_DIGITIZED = 0x9004;
const DATE_TIME = 0x0132;
const EXIF_IFD = 0x8769;

export function parseExifDateText(text) {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text ?? '');
  if (!m) return null;
  const [y, M, d, h, mi, s] = m.slice(1).map(Number);
  if (y < 1900 || M < 1 || M > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null; // "0000:00:00 00:00:00" = sem data
  return { y, M, d, h, m: mi, s, source: 'foto' };
}

/** Procura o segmento APP1 com o EXIF; devolve { tiff: offset do cabeçalho TIFF, end } ou null. */
function findExif(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null; // não é JPEG
  let p = 2;
  while (p + 4 <= buf.length) {
    if (buf[p] !== 0xff) return null;
    const marker = buf[p + 1];
    if (marker === 0xd9 || marker === 0xda) return null; // fim da imagem / começo dos dados: não tem EXIF
    const len = buf.readUInt16BE(p + 2);
    if (len < 2) return null;
    if (marker === 0xe1 && p + 10 <= buf.length && buf.toString('latin1', p + 4, p + 10) === 'Exif\0\0') {
      return { tiff: p + 10, end: Math.min(buf.length, p + 2 + len) };
    }
    p += 2 + len;
  }
  return null;
}

export function readExifDate(buf) {
  try {
    const found = findExif(buf);
    if (!found) return null;
    const { tiff, end } = found;
    const order = buf.toString('latin1', tiff, tiff + 2);
    if (order !== 'II' && order !== 'MM') return null;
    const le = order === 'II';
    const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
    const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
    if (u16(tiff + 2) !== 42) return null;

    /** Lê as entradas de uma IFD: Map(tag → { type, count, valueOffset }). */
    const readIfd = (offset) => {
      const at = tiff + offset;
      if (offset < 8 || at + 2 > end) return new Map();
      const n = u16(at);
      const tags = new Map();
      for (let i = 0; i < n && at + 2 + i * 12 + 12 <= end; i += 1) {
        const e = at + 2 + i * 12;
        tags.set(u16(e), { type: u16(e + 2), count: u32(e + 4), value: e + 8 });
      }
      return tags;
    };
    const ascii = (entry) => {
      if (!entry || entry.type !== 2) return null;
      const start = entry.count > 4 ? tiff + u32(entry.value) : entry.value;
      if (start + entry.count > end) return null;
      return buf.toString('latin1', start, start + entry.count).replace(/\0.*$/s, '');
    };

    const ifd0 = readIfd(u32(tiff + 4));
    const exifPointer = ifd0.get(EXIF_IFD);
    const sub = exifPointer ? readIfd(u32(exifPointer.value)) : new Map();
    return parseExifDateText(ascii(sub.get(DATE_TIME_ORIGINAL))) ?? parseExifDateText(ascii(sub.get(DATE_TIME_DIGITIZED))) ?? parseExifDateText(ascii(ifd0.get(DATE_TIME)));
  } catch {
    return null; // arquivo cortado ou estranho: segue sem a data da foto
  }
}

/**
 * Monta um JPEG mínimo com EXIF (para testes e para as capturas de tela). Não é uma imagem
 * visível, só o cabeçalho com a data, que é o que o Rebatiza lê.
 */
export function buildJpegWithExif(dateText, { bigEndian = false, padding = 0 } = {}) {
  const le = !bigEndian;
  const date = Buffer.from(`${dateText}\0`, 'latin1'); // 20 bytes
  const tiff = Buffer.alloc(8 + 2 + 12 + 4 + 2 + 12 + 4 + date.length);
  const w16 = (v, o) => (le ? tiff.writeUInt16LE(v, o) : tiff.writeUInt16BE(v, o));
  const w32 = (v, o) => (le ? tiff.writeUInt32LE(v, o) : tiff.writeUInt32BE(v, o));
  tiff.write(le ? 'II' : 'MM', 0, 'latin1');
  w16(42, 2);
  w32(8, 4); // IFD0
  w16(1, 8); // uma entrada: ponteiro da sub-IFD Exif
  w16(EXIF_IFD, 10);
  w16(4, 12);
  w32(1, 14);
  w32(26, 18); // sub-IFD logo depois
  w32(0, 22);
  w16(1, 26); // uma entrada: DateTimeOriginal
  w16(DATE_TIME_ORIGINAL, 28);
  w16(2, 30);
  w32(date.length, 32);
  w32(44, 36);
  w32(0, 40);
  date.copy(tiff, 44);
  const app1Len = 2 + 6 + tiff.length;
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, app1Len >> 8, app1Len & 0xff]), Buffer.from('Exif\0\0', 'latin1'), tiff]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.alloc(padding), Buffer.from([0xff, 0xd9])]);
}
