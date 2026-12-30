/**
 * API local do Rebatiza. Escuta só em 127.0.0.1 e aceita apenas pedidos:
 *  - com Host localhost/127.0.0.1 (protege contra DNS rebinding);
 *  - com o cabeçalho X-Rebatiza (um site qualquer não consegue mandar sem o preflight de CORS,
 *    que o servidor não libera). Assim, abrir um site malicioso não renomeia os seus arquivos.
 */
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';
import { HttpError, createHttpServer, createRouter, readJson, sendJson } from './http.js';
import { RenamerError } from './renamer.js';

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** Pastas sugeridas: as que existem entre Imagens, Downloads, Documentos e Área de Trabalho. */
export function suggestedFolders(home = homedir()) {
  const names = [
    ['Pictures', 'Imagens'],
    ['Imagens', 'Imagens'],
    ['Downloads', 'Downloads'],
    ['Documents', 'Documentos'],
    ['Documentos', 'Documentos'],
    ['Desktop', 'Área de Trabalho'],
    ['Área de Trabalho', 'Área de Trabalho'],
    ['Music', 'Músicas'],
    ['Músicas', 'Músicas'],
  ];
  const seen = new Set();
  return names.map(([dir, label]) => ({ path: join(home, dir), label })).filter((f) => existsSync(f.path) && !seen.has(f.label) && seen.add(f.label));
}

/**
 * @param {{ renamer: ReturnType<import('./renamer.js').createRenamer>, staticDir?: string|null, home?: string, now?: () => number }} o
 */
export function createRenamerServer({ renamer, staticDir = null, home = homedir(), now = () => Date.now() }) {
  const guard = (handler) => async (ctx) => {
    const host = String(ctx.req.headers.host ?? '');
    if (!LOCAL_HOST.test(host)) throw new HttpError(403, 'forbidden_host', 'O Rebatiza só atende pelo endereço local (localhost).');
    if (ctx.req.headers['x-rebatiza'] !== '1') throw new HttpError(403, 'missing_header', 'Pedido sem o cabeçalho X-Rebatiza: use o painel ou a linha de comando.');
    try {
      return await handler(ctx);
    } catch (error) {
      if (error instanceof RenamerError) throw new HttpError(error.status, error.code, error.message, error.details);
      throw error;
    }
  };
  const LIMIT = { limit: 2 * 1024 * 1024 }; // a lista de desmarcados pode ser grande

  const router = createRouter()
    .get('/api/health', ({ res }) => sendJson(res, 200, { status: 'ok' }))
    .get('/api/config', guard(async ({ res }) => sendJson(res, 200, { presets: await renamer.allPresets(), recent: (await renamer.getConfig()).recent, suggested: suggestedFolders(home) })))
    .post('/api/presets', guard(async ({ req, res }) => {
      const r = await renamer.savePreset(await readJson(req, { limit: 64 * 1024 }));
      sendJson(res, r.replaced ? 200 : 201, r.preset);
    }))
    .delete('/api/presets/:id', guard(async ({ res, params }) => {
      await renamer.deletePreset(params.id);
      res.writeHead(204).end();
    }))
    /** Navegar pelas pastas para escolher (o navegador não entrega o caminho de uma pasta). */
    .get('/api/browse', guard(async ({ res, query }) => {
      const path = resolve(query.get('path') || home);
      let entries;
      try {
        entries = await readdir(path, { withFileTypes: true });
      } catch {
        throw new HttpError(404, 'folder_not_found', `Não foi possível abrir "${path}".`);
      }
      const folders = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$')).map((e) => ({ name: e.name, path: join(path, e.name) })).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      const files = entries.filter((e) => e.isFile() && !e.name.startsWith('.')).length;
      sendJson(res, 200, { path, parent: parse(path).root === path ? null : dirname(path), folders: folders.slice(0, 500), files });
    }))
    .post('/api/preview', guard(async ({ req, res }) => {
      const b = await readJson(req, LIMIT);
      sendJson(res, 200, await renamer.preview(b?.folder, b ?? {}));
    }))
    .post('/api/rename', guard(async ({ req, res }) => {
      const b = await readJson(req, LIMIT);
      sendJson(res, 200, await renamer.apply(b?.folder, b ?? {}));
    }))
    .get('/api/history', guard(async ({ res, query }) => sendJson(res, 200, await renamer.history(query.get('folder') || null))))
    .post('/api/undo', guard(async ({ req, res }) => {
      const b = await readJson(req);
      sendJson(res, 200, await renamer.undo(b?.runId));
    }));

  return createHttpServer({ router, staticDir, corsOrigins: [], rateLimit: { limit: 1200, windowMs: 60_000 }, now });
}
