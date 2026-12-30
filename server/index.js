/**
 * Painel do Rebatiza em http://localhost:3021 (só nesta máquina). Variáveis: PORT, DATA_DIR.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRenamerServer } from './app.js';
import { loadEnvFile } from './http.js';
import { createRenamer } from './renamer.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
await loadEnvFile(resolve(root, '.env'));
const port = Number(process.env.PORT || 3021);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  console.error('PORT deve ser um número de 1 a 65535.');
  process.exit(1);
}
const renamer = createRenamer(process.env.DATA_DIR ? { dataDir: resolve(process.env.DATA_DIR) } : {});
const dist = resolve(root, 'dist');
const server = createRenamerServer({ renamer, staticDir: existsSync(dist) ? dist : null });
// Sempre 127.0.0.1: o painel mexe nas suas pastas e não deve ficar acessível pela rede.
server.listen(port, '127.0.0.1', () => {
  console.log(`Rebatiza em http://localhost:${port}${existsSync(dist) ? '' : ' (rode npm run build para o painel; a API já responde)'}`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
