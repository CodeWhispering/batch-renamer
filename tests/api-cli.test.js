import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { main, parseArgs } from '../bin/rebatiza.js';
import { createRenamerServer } from '../server/app.js';
import { createRenamer } from '../server/renamer.js';

const HOME = join(tmpdir(), 'casa-que-nao-existe');
let dir;
let ren;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rebatiza-'));
  ren = createRenamer({ dataDir: `${dir}-dados`, home: HOME });
  for (const n of ['IMG_0003.JPG', 'IMG_0001.JPG', 'IMG_0002.JPG', 'Leia-me.txt']) writeFileSync(join(dir, n), n);
});
const list = () => readdirSync(dir).sort();

describe('API local', () => {
  let server;
  let base;
  beforeAll(async () => {
    const proxy = new Proxy({}, { get: (_, k) => (...a) => ren[k](...a) }); // cada teste usa o seu renamer
    server = createRenamerServer({ renamer: proxy, home: HOME });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));
  const call = async (method, path, body, headers = { 'X-Rebatiza': '1' }) => {
    const res = await fetch(base + path, { method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const steps = [{ type: 'replace', find: 'IMG_', with: 'Viagem ' }, { type: 'extension', mode: 'lower' }];

  it('protege contra outros sites: exige o cabeçalho X-Rebatiza e Host local', async () => {
    expect((await call('POST', '/api/rename', { folder: dir, steps }, {})).body.error.code).toBe('missing_header');
    const rebinding = await new Promise((ok) => {
      const req = request(`${base}/api/rename`, { method: 'POST', headers: { Host: 'evil.example', 'X-Rebatiza': '1', 'Content-Type': 'application/json' } }, (res) => (res.resume(), ok(res.statusCode)));
      req.end(JSON.stringify({ folder: dir, steps }));
    });
    expect(rebinding).toBe(403);
    const pre = await fetch(`${base}/api/rename`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-rebatiza' } });
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    expect(list()).toEqual(['IMG_0001.JPG', 'IMG_0002.JPG', 'IMG_0003.JPG', 'Leia-me.txt']);
  });

  it('simula, renomeia, lista o histórico e desfaz', async () => {
    const p = (await call('POST', '/api/preview', { folder: dir, steps, filter: { text: 'img_*', exclude: ['IMG_0002.JPG'] } })).body;
    expect(p.items.map((i) => i.to)).toEqual(['Viagem 0001.jpg', 'Viagem 0003.jpg']);
    expect(p.outside).toEqual([
      { path: 'IMG_0002.JPG', reason: 'desmarcado' },
      { path: 'Leia-me.txt', reason: 'fora do filtro' },
    ]);
    const r = (await call('POST', '/api/rename', { folder: dir, steps, filter: { text: 'img_*', exclude: ['IMG_0002.JPG'] } })).body;
    expect(r).toMatchObject({ renamed: 2, failed: [] });
    expect(list()).toEqual(['IMG_0002.JPG', 'Leia-me.txt', 'Viagem 0001.jpg', 'Viagem 0003.jpg']);
    const h = (await call('GET', `/api/history?folder=${encodeURIComponent(dir)}`)).body;
    expect(h.runs[0]).toMatchObject({ id: r.id, renamed: 2, sample: [{ from: 'IMG_0001.JPG', to: 'Viagem 0001.jpg' }, { from: 'IMG_0003.JPG', to: 'Viagem 0003.jpg' }] });
    expect((await call('GET', '/api/history')).body.runs).toHaveLength(1); // todas as pastas
    expect((await call('POST', '/api/undo', { runId: r.id })).body.restored).toBe(2);
    expect(list()).toEqual(['IMG_0001.JPG', 'IMG_0002.JPG', 'IMG_0003.JPG', 'Leia-me.txt']);
    expect((await call('GET', '/api/config')).body).toMatchObject({ recent: [dir], suggested: [] });
  });

  it('modelos pela API e erros explicados', async () => {
    const created = await call('POST', '/api/presets', { name: 'Viagem', steps });
    expect(created.status).toBe(201);
    expect((await call('POST', '/api/presets', { name: 'viagem', steps })).status).toBe(200);
    const cfg = (await call('GET', '/api/config')).body;
    expect(cfg.presets.map((p) => p.name)).toContain('viagem'); // substituído pelo mesmo nome (sem diferenciar maiúsculas)
    expect((await call('DELETE', `/api/presets/${created.body.id}`)).status).toBe(204);
    expect((await call('DELETE', '/api/presets/para-web')).status).toBe(404);
    expect((await call('POST', '/api/presets', { name: '', steps })).body.error).toMatchObject({ code: 'validation_failed', details: { name: 'Dê um nome ao modelo.' } });
    expect((await call('POST', '/api/preview', { folder: '/', steps })).body.error.code).toBe('unsafe_folder');
    expect((await call('POST', '/api/preview', { folder: dir, steps: [{ type: 'case' }, { type: 'template', pattern: '{x}' }] })).body.error).toMatchObject({ code: 'invalid_steps', details: { step: 2 } });
    expect((await call('POST', '/api/preview', { folder: dir, steps, filter: { extensions: 'jpg' } })).body.error.code).toBe('invalid_filter');
  });

  it('navega pelas pastas para escolher', async () => {
    mkdirSync(join(dir, 'Clientes'));
    mkdirSync(join(dir, '.oculta'));
    const b = (await call('GET', `/api/browse?path=${encodeURIComponent(dir)}`)).body;
    expect(b).toMatchObject({ path: dir, folders: [{ name: 'Clientes', path: join(dir, 'Clientes') }], files: 4 });
    expect(b.parent).toBe(resolve(dir, '..'));
  });
});

describe('linha de comando', () => {
  const run = async (args, answer) => {
    const out = [];
    const code = await main(args, { renamer: ren, log: (s = '') => out.push(String(s)), ask: answer && (async () => answer) });
    return { code, text: out.join('\n') };
  };

  it('lê os passos na ordem em que aparecem', () => {
    const a = parseArgs(['simular', 'x', '--substituir', 'IMG_', 'Foto ', '--numerar', '--inicio', '5', '--digitos', '3', '--ext', 'minusculas', '--ordem', 'data', '--tipos', 'jpg, png']);
    expect(a.steps).toEqual([
      { type: 'replace', find: 'IMG_', with: 'Foto ' },
      { type: 'number', position: 'start', start: 5, step: 1, pad: 3, separator: ' ' },
      { type: 'extension', mode: 'lower' },
    ]);
    expect(a.options).toMatchObject({ sort: 'date', filter: { extensions: ['jpg', 'png'] } });
    expect(() => parseArgs(['simular', 'x', '--inicio', '2'])).toThrow(/depois de --numerar/);
    expect(() => parseArgs(['simular', 'x', '--limpar', 'nada'])).toThrow(/--limpar aceita/);
  });

  it('simular mostra os nomes e não mexe; renomear pergunta antes; desfazer volta', async () => {
    const s = await run(['simular', dir, '--tipos', 'jpg', '--padrao', 'Viagem {n:2}', '--ext', 'minusculas']);
    expect(s.code).toBe(0);
    expect(s.text).toContain('3 arquivo(s) no lote, 3 mudam de nome');
    expect(s.text).toContain('IMG_0001.JPG → Viagem 01.jpg');
    expect(s.text).toContain('1 fora do filtro');
    expect((await run(['renomear', dir, '--minusculas'], 'n')).text).toContain('Cancelado. Nada foi renomeado.');
    expect(list()).toEqual(['IMG_0001.JPG', 'IMG_0002.JPG', 'IMG_0003.JPG', 'Leia-me.txt']);
    const r = await run(['renomear', dir, '--modelo', 'para a web'], 's');
    expect(r.text).toContain('4 arquivo(s) renomeados');
    expect(r.text).toMatch(/Para desfazer: rebatiza desfazer [\w-]+/);
    expect(list()).toEqual(['img_0001.jpg', 'img_0002.jpg', 'img_0003.jpg', 'leia-me.txt']);
    expect((await run(['historico', dir])).text).toMatch(/4 arquivo\(s\)/);
    expect((await run(['desfazer', dir])).text).toContain('4 arquivo(s) voltaram ao nome anterior');
    expect(list()).toEqual(['IMG_0001.JPG', 'IMG_0002.JPG', 'IMG_0003.JPG', 'Leia-me.txt']);
    expect((await run(['desfazer', dir])).text).toContain('Nada para desfazer');
  });

  it('conflitos aparecem na simulação; erros de uso', async () => {
    const s = await run(['simular', dir, '--padrao', 'igual']);
    expect(s.text).toMatch(/IMG_0002\.JPG → igual\.JPG — outro arquivo ficaria com o mesmo nome \(fica como está\)/);
    expect((await run(['simular', dir, '--padrao', 'igual', '--numerar-conflitos'])).text).toContain('igual (2).JPG (nome já usado: ganhou número)');
    expect((await run(['simular', dir])).text).toContain('Diga como renomear');
    expect((await run(['simular', '--minusculas'])).text).toContain('Informe a pasta');
    expect((await run(['simular', dir, '--modelo', 'inexistente'])).text).toContain('não encontrado');
    expect((await run(['simular', dir, '--regex', '(', 'x'])).text).toMatch(/expressão regular inválida/);
    expect((await run(['modelos'])).text).toContain('Fotos pela data em que foram tiradas (pronto)');
    expect((await run(['qualquer'])).code).toBe(2);
    expect((await run([])).text).toContain('Uso:');
  });

  it('o comando de verdade (processo separado) com -s', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rebatiza-casa-'));
    const { stdout } = await promisify(execFile)(process.execPath, [resolve(__dirname, '../bin/rebatiza.js'), 'renomear', dir, '--tipos', 'jpg', '--substituir', 'img_', 'Foto ', '-s'], { env: { ...process.env, NO_COLOR: '1', HOME: home, USERPROFILE: home } });
    expect(stdout).toContain('3 arquivo(s) renomeados');
    expect(list()).toEqual(['Foto 0001.JPG', 'Foto 0002.JPG', 'Foto 0003.JPG', 'Leia-me.txt']);
    expect(readdirSync(join(home, '.rebatiza', 'historico'))).toHaveLength(1);
  });
});
