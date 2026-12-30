/**
 * Sobe o Rebatiza real numa "casa" temporária com uma pasta de fotos de verdade (JPEG com a
 * data no EXIF). Imprime HOME= e PORT=. Modelos e histórico ficam em <casa>/.rebatiza.
 */
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRenamerServer } from '../../server/app.js';
import { createRenamer } from '../../server/renamer.js';
import { buildJpegWithExif } from '../../server/shared/exif.js';

const home = mkdtempSync(join(tmpdir(), 'rebatiza-casa-'));
const viagem = join(home, 'Pictures', 'Viagem');
mkdirSync(viagem, { recursive: true });
mkdirSync(join(home, 'Documents'));
writeFileSync(join(viagem, 'IMG_0001.JPG'), buildJpegWithExif('2026:03:14 10:22:31'));
writeFileSync(join(viagem, 'IMG_0002.JPG'), buildJpegWithExif('2026:03:14 09:05:00'));
writeFileSync(join(viagem, 'IMG_0003.jpg'), 'sem exif');
utimesSync(join(viagem, 'IMG_0003.jpg'), new Date(2026, 2, 16, 8, 0, 0), new Date(2026, 2, 16, 8, 0, 0));
writeFileSync(join(viagem, 'Roteiro da Viagem.PDF'), 'pdf');
writeFileSync(join(viagem, 'WhatsApp Image 2026-03-15 at 18.40.12.jpeg'), 'zap');

const renamer = createRenamer({ dataDir: join(home, '.rebatiza'), home });
const server = createRenamerServer({ renamer, home });
server.listen(0, '127.0.0.1', () => console.log(`HOME=${home}\nPORT=${server.address().port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
