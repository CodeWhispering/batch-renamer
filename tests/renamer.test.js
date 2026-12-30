import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { rename as fsRename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RenamerError, checkRoot, createRenamer } from '../server/renamer.js';
import { buildJpegWithExif } from '../server/shared/exif.js';

function setup(files = {}) {
  const home = mkdtempSync(join(tmpdir(), 'rebatiza-'));
  const folder = join(home, 'Fotos');
  mkdirSync(folder);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(folder, name, '..'), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  const renamer = createRenamer({ dataDir: join(home, '.rebatiza'), home, now: () => new Date('2026-12-07T12:00:00Z') });
  return { home, folder, renamer, list: (dir = folder) => readdirSync(dir).sort() };
}
const err = async (promise) => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(RenamerError);
    return error;
  }
  throw new Error('não falhou');
};

describe('pastas protegidas', () => {
  it('recusa raiz do disco, a pasta do usuário, pastas de sistema, arquivo e o que não existe', async () => {
    const { home, folder } = setup({ 'a.txt': 'a' });
    expect((await err(checkRoot('/', { home }))).code).toBe('unsafe_folder');
    expect((await err(checkRoot(home, { home }))).message).toMatch(/pasta do usuário inteira/);
    expect((await err(checkRoot('/usr/lib', { home }))).message).toMatch(/sistema ou de programas/);
    expect((await err(checkRoot(join(folder, 'a.txt'), { home }))).code).toBe('not_a_folder');
    expect((await err(checkRoot(join(home, 'nada'), { home }))).status).toBe(404);
    expect((await err(checkRoot('', { home }))).code).toBe('invalid_folder');
    expect(await checkRoot(`"${folder}"`, { home })).toBe(folder);
    expect(await checkRoot('~/Fotos', { home })).toBe(folder);
  });
});

describe('simular e renomear no disco', () => {
  it('a simulação lê a data das fotos e não mexe em nada', async () => {
    const { folder, renamer, list } = setup({ 'IMG_0002.JPG': buildJpegWithExif('2026:03:14 10:22:31'), 'IMG_0001.JPG': buildJpegWithExif('2026:03:14 09:00:00'), 'desktop.ini': 'x', '.oculto': 'x', 'Novo Documento.txt': 'x' });
    const p = await renamer.preview(folder, { steps: [{ type: 'template', pattern: '{data} {hora}' }, { type: 'extension', mode: 'lower' }], sort: 'date', filter: { extensions: ['jpg'] } });
    expect(p.items.map((i) => [i.from, i.to])).toEqual([
      ['IMG_0001.JPG', '2026-03-14 09.00.00.jpg'],
      ['IMG_0002.JPG', '2026-03-14 10.22.31.jpg'],
    ]);
    expect(p.outside).toEqual([{ path: 'Novo Documento.txt', reason: 'fora do filtro' }]);
    expect(p.extensions).toEqual({ jpg: 2, txt: 1 }); // ocultos e de sistema nem aparecem
    expect(list()).toEqual(['.oculto', 'IMG_0001.JPG', 'IMG_0002.JPG', 'Novo Documento.txt', 'desktop.ini']);
  });

  it('renomeia preservando conteúdo e data, registra fora da pasta e desfaz tudo', async () => {
    const { home, folder, renamer, list } = setup({ 'b.txt': 'conteúdo B', 'a.txt': 'conteúdo A', 'c.txt': 'C' });
    const old = new Date(2020, 5, 1);
    utimesSync(join(folder, 'a.txt'), old, old);
    // troca a↔b (duas etapas) e numera o c
    const steps = [{ type: 'replace', find: '^a$', with: 'tmp', regex: true }, { type: 'replace', find: '^b$', with: 'a', regex: true }, { type: 'replace', find: '^tmp$', with: 'b', regex: true }, { type: 'replace', find: '^c$', with: 'c-01', regex: true }];
    const r = await renamer.apply(folder, { steps });
    expect(r).toMatchObject({ renamed: 3, failed: [], skipped: 0 });
    expect(list()).toEqual(['a.txt', 'b.txt', 'c-01.txt']);
    expect(readFileSync(join(folder, 'b.txt'), 'utf8')).toBe('conteúdo A');
    expect(readFileSync(join(folder, 'a.txt'), 'utf8')).toBe('conteúdo B');
    expect(statSync(join(folder, 'b.txt')).mtime.getTime()).toBe(old.getTime());
    expect(existsSync(join(home, '.rebatiza', 'historico', `${r.id}.json`))).toBe(true);

    const h = await renamer.history(folder);
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]).toMatchObject({ id: r.id, renamed: 3, state: 'concluído', undoneAt: null });
    expect(h.runs[0].steps).toEqual(['replace', 'replace', 'replace', 'replace']);

    const u = await renamer.undo(r.id);
    expect(u).toEqual({ restored: 3, kept: [] });
    expect(list()).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(readFileSync(join(folder, 'a.txt'), 'utf8')).toBe('conteúdo A');
    expect((await err(renamer.undo(r.id))).code).toBe('already_undone');
    expect((await err(renamer.undo('../../etc'))).code).toBe('invalid_run');
    expect((await renamer.getConfig()).recent).toEqual([folder]);
  });

  it('desfazer não devolve o que mudou e não sobrescreve quem ocupou o nome antigo', async () => {
    const { folder, renamer, list } = setup({ 'um.txt': '1', 'dois.txt': '2', 'tres.txt': '3' });
    const r = await renamer.apply(folder, { steps: [{ type: 'case', mode: 'upper' }] });
    expect(list()).toEqual(['DOIS.txt', 'TRES.txt', 'UM.txt']);
    writeFileSync(join(folder, 'DOIS.txt'), 'editado depois'); // mudou de tamanho
    writeFileSync(join(folder, 'tres.txt'), 'novo arquivo com o nome antigo');
    const u = await renamer.undo(r.id);
    expect(u.restored).toBe(2);
    expect(u.kept).toEqual([{ path: 'DOIS.txt', reason: 'foi alterado depois de renomeado' }]);
    expect(list()).toEqual(['DOIS.txt', 'tres (2).txt', 'tres.txt', 'um.txt']);
    expect(readFileSync(join(folder, 'tres.txt'), 'utf8')).toBe('novo arquivo com o nome antigo');
  });

  it('subpastas: cada arquivo é renomeado dentro da própria pasta', async () => {
    const { folder, renamer, list } = setup({ 'Viagem/x.jpg': 'a', 'Viagem/y.jpg': 'b', 'Natal/z.jpg': 'c', 'solto.jpg': 'd' });
    const r = await renamer.apply(folder, { steps: [{ type: 'template', pattern: '{pasta} {n:2}' }], recursive: true });
    expect(r.renamed).toBe(4);
    expect(list(join(folder, 'Viagem'))).toEqual(['Viagem 03.jpg', 'Viagem 04.jpg']);
    expect(list(join(folder, 'Natal'))).toEqual(['Natal 01.jpg']);
    expect(list()).toContain('Fotos 02.jpg');
  });

  it('arquivo em uso e nome ocupado na hora: os outros seguem e o arquivo fica com o nome antigo', async () => {
    const base = setup({ 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c' });
    const renamer = createRenamer({
      dataDir: join(base.home, '.rebatiza'),
      home: base.home,
      rename: async (from, to) => {
        if (from.endsWith('a.txt')) throw Object.assign(new Error('em uso'), { code: 'EBUSY' });
        // alguém cria "novo-c.txt" entre a simulação e a execução
        if (from.endsWith('c.txt')) writeFileSync(join(base.folder, 'novo-c.txt'), 'intruso');
        return fsRename(from, to);
      },
    });
    const r = await renamer.apply(base.folder, { steps: [{ type: 'insert', text: 'novo-' }] });
    expect(r.renamed).toBe(1);
    expect(r.failed).toEqual([
      { path: 'a.txt', reason: 'arquivo em uso ou sem permissão (feche o programa que está com ele aberto)' },
      { path: 'c.txt', reason: 'apareceu outro arquivo chamado "novo-c.txt"; ficou com o nome antigo' },
    ]);
    expect(base.list()).toEqual(['a.txt', 'c.txt', 'novo-b.txt', 'novo-c.txt']);
    expect(readFileSync(join(base.folder, 'novo-c.txt'), 'utf8')).toBe('intruso');
  });

  it('execução interrompida no meio: o desfazer acha os nomes temporários', async () => {
    const { home, folder, renamer, list } = setup({ 'x.txt': 'x' });
    // como se o computador tivesse desligado entre as duas etapas
    writeFileSync(join(folder, '.rebatiza-r1-0.tmp'), 'a');
    writeFileSync(join(folder, 'B.txt'), 'b');
    mkdirSync(join(home, '.rebatiza', 'historico'), { recursive: true });
    const run = { id: '2026-12-07T10-00-00-000Z-abcdef', at: '2026-12-07T10:00:00.000Z', root: folder, options: {}, steps: [], renamed: [], failed: [], state: 'renomeando', undoneAt: null, pending: [{ from: 'a.txt', to: 'A.txt', size: 1, temp: '.rebatiza-r1-0.tmp' }, { from: 'b.txt', to: 'B.txt', size: 1, temp: '.rebatiza-r1-1.tmp' }] };
    writeFileSync(join(home, '.rebatiza', 'historico', `${run.id}.json`), JSON.stringify(run));
    expect(await renamer.undo(run.id)).toEqual({ restored: 2, kept: [] });
    expect(list()).toEqual(['a.txt', 'b.txt', 'x.txt']);
  });

  it('erros explicados: passo inválido, expressão regular lenta demais, nada para renomear', async () => {
    const { folder, renamer } = setup({ [`${'a'.repeat(34)}!.txt`]: 'x', 'b.txt': 'b' });
    const bad = await err(renamer.preview(folder, { steps: [{ type: 'replace', find: '[', regex: true }] }));
    expect(bad).toMatchObject({ code: 'invalid_steps', status: 422, details: { step: 1 } });
    const slow = await err(renamer.preview(folder, { steps: [{ type: 'replace', find: '(a+)+$', with: '', regex: true }] }));
    expect(slow.code).toBe('plan_timeout');
    expect(slow.message).toMatch(/expressão regular/);
    expect(await renamer.apply(folder, { steps: [{ type: 'case', mode: 'lower' }] })).toMatchObject({ id: null, renamed: 0 });
  }, 15_000);
});

describe('modelos', () => {
  it('salva, substitui pelo mesmo nome, lista com os prontos e apaga', async () => {
    const { renamer } = setup();
    const { preset } = await renamer.savePreset({ name: 'Notas fiscais', steps: [{ type: 'insert', text: 'NF ' }], options: { sort: 'modified' } });
    expect(preset).toMatchObject({ name: 'Notas fiscais', options: { sort: 'modified', desc: false } });
    const again = await renamer.savePreset({ name: 'notas FISCAIS', steps: [{ type: 'case', mode: 'upper' }] });
    expect(again).toMatchObject({ replaced: true, preset: { id: preset.id } });
    const all = await renamer.allPresets();
    expect(all.filter((p) => p.builtin)).toHaveLength(4);
    expect(all.filter((p) => !p.builtin).map((p) => p.steps[0].type)).toEqual(['case']);
    expect((await err(renamer.savePreset({ name: '', steps: [] }))).details).toEqual({ name: 'Dê um nome ao modelo.' });
    expect((await err(renamer.savePreset({ name: 'Para a web', steps: [{ type: 'case' }] }))).message).toMatch(/modelo pronto/);
    expect((await err(renamer.savePreset({ name: 'x', steps: [] }))).message).toMatch(/nenhum passo/);
    expect((await err(renamer.deletePreset('para-web'))).message).toMatch(/prontos não podem ser apagados/);
    await renamer.deletePreset(preset.id);
    expect((await renamer.allPresets()).some((p) => !p.builtin)).toBe(false);
  });
});
