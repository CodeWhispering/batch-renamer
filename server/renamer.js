/**
 * A parte que mexe no disco: lê a pasta (com a data das fotos), monta o plano
 * (shared/rename.js), renomeia em duas etapas e registra cada execução para poder desfazer.
 *
 * O registro fica em ~/.rebatiza/historico, fora da pasta renomeada: o Rebatiza não cria
 * nada nas suas pastas.
 */
import { randomBytes } from 'node:crypto';
import { open, lstat, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path';
import vm from 'node:vm';
import { readExifDate } from './shared/exif.js';
import { BUILTIN_PRESETS, RenameError, SORTS, buildRenamePlan, nameKey, normalizeSteps } from './shared/rename.js';

export class RenamerError extends Error {
  constructor(code, message, status = 400, details) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const MAX_FILES = 20_000;
const SKIP = new Set(['desktop.ini', 'thumbs.db', '.ds_store', 'icon\r']);
const PHOTO = /\.(jpe?g|jfif)$/i;
const PLAN_TIMEOUT_MS = 1500;

/**
 * Pasta que pode ter os arquivos renomeados: existe, é pasta e não é a raiz do disco, a pasta
 * do usuário inteira nem uma pasta de sistema ou de programas (renomear ali quebraria programas).
 */
export async function checkRoot(input, { home = homedir() } = {}) {
  const raw = String(input ?? '').trim().replace(/^"(.*)"$/, '$1');
  if (!raw) throw new RenamerError('invalid_folder', 'Informe a pasta.');
  const root = resolve(raw.replace(/^~(?=$|[\\/])/, home));
  let st;
  try {
    st = await stat(root);
  } catch {
    throw new RenamerError('folder_not_found', `A pasta "${root}" não existe.`, 404);
  }
  if (!st.isDirectory()) throw new RenamerError('not_a_folder', `"${root}" é um arquivo, não uma pasta.`);
  const norm = (p) => resolve(p).toLowerCase().replace(/[\\/]+$/, '');
  if (parse(root).root === root) throw new RenamerError('unsafe_folder', 'A raiz do disco não pode ser renomeada: escolha uma pasta, como Imagens ou Documentos.');
  const blocked = [home, join(home, 'AppData'), join(home, 'Library'), join(home, '.config'), join(home, '.rebatiza'), 'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData', '/usr', '/etc', '/bin', '/sbin', '/var', '/System', '/Applications', '/opt', '/boot'];
  const r = norm(root);
  for (const b of blocked) {
    const nb = norm(b);
    if (r === nb || (nb !== norm(home) && r.startsWith(`${nb}${sep}`))) {
      throw new RenamerError('unsafe_folder', r === norm(home) ? 'A pasta do usuário inteira não pode ser renomeada: escolha uma pasta dentro dela.' : `"${root}" é uma pasta de sistema ou de programas e não pode ser renomeada.`);
    }
  }
  return root;
}

const toRel = (root, p) => relative(root, p).split(sep).join('/');

async function photoDate(path) {
  let fh;
  try {
    fh = await open(path, 'r');
    const buf = Buffer.alloc(128 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return readExifDate(buf.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await fh?.close();
  }
}

/** Lista os arquivos (sem ocultos, de sistema, atalhos e temporários do próprio Rebatiza). */
export async function scan(root, { recursive = false } = {}) {
  const files = [];
  let links = 0;
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isSymbolicLink()) {
        links += 1;
        continue;
      }
      if (e.isDirectory()) {
        if (recursive && !e.name.startsWith('.') && !e.name.startsWith('$')) await walk(full);
        continue;
      }
      if (!e.isFile() || e.name.startsWith('.') || e.name.startsWith('~$') || SKIP.has(e.name.toLowerCase())) continue;
      if (files.length >= MAX_FILES) throw new RenamerError('too_many_files', `Mais de ${MAX_FILES.toLocaleString('pt-BR')} arquivos: escolha uma pasta menor ou não inclua as subpastas.`);
      const st = await lstat(full);
      const rel = toRel(root, full);
      const d = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      files.push({ path: rel, dir: d, name: e.name, size: st.size, mtime: st.mtimeMs, taken: PHOTO.test(e.name) ? await photoDate(full) : null });
    }
  }
  await walk(root);
  return { files, links };
}

/**
 * Monta o plano com tempo limite: uma expressão regular mal escrita (como "(a+)+$") pode levar
 * minutos; aqui ela é interrompida e o erro é explicado.
 */
export function safePlan(files, options) {
  try {
    return vm.runInNewContext('run()', { run: () => buildRenamePlan(files, options) }, { timeout: PLAN_TIMEOUT_MS });
  } catch (error) {
    if (error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new RenamerError('plan_timeout', 'A simulação demorou demais: provavelmente uma expressão regular com repetições aninhadas, como (a+)+. Simplifique a expressão.', 422);
    throw error;
  }
}

/** Confere as opções vindas do painel ou da linha de comando. */
export function readOptions(b = {}) {
  let steps;
  try {
    steps = normalizeSteps(b.steps ?? []);
  } catch (error) {
    if (error instanceof RenameError) throw new RenamerError('invalid_steps', error.message, 422, error.step ? { step: error.step } : undefined);
    throw error;
  }
  const filter = b.filter ?? {};
  if (filter.extensions !== undefined && !Array.isArray(filter.extensions)) throw new RenamerError('invalid_filter', '"filter.extensions" deve ser uma lista.', 422);
  if (filter.exclude !== undefined && !Array.isArray(filter.exclude)) throw new RenamerError('invalid_filter', '"filter.exclude" deve ser uma lista.', 422);
  return {
    steps,
    sort: SORTS.includes(b.sort) ? b.sort : 'name',
    desc: b.desc === true,
    recursive: b.recursive === true,
    onConflict: b.onConflict === 'number' ? 'number' : 'skip',
    filter: { extensions: (filter.extensions ?? []).map(String).slice(0, 50), text: String(filter.text ?? '').slice(0, 200), exclude: (filter.exclude ?? []).map(String).slice(0, MAX_FILES) },
  };
}

/**
 * @param {{ dataDir?: string, now?: () => Date, rename?: typeof rename, home?: string }} [deps]
 */
export function createRenamer({ dataDir = join(homedir(), '.rebatiza'), now = () => new Date(), rename: move = rename, home = homedir() } = {}) {
  const configFile = join(dataDir, 'config.json');
  const journalDir = join(dataDir, 'historico');

  // ------------------------------------------------------------------ configuração e modelos
  async function getConfig() {
    let saved = {};
    try {
      saved = JSON.parse(await readFile(configFile, 'utf8'));
    } catch {
      saved = {};
    }
    return { presets: saved.presets ?? [], recent: saved.recent ?? [] };
  }
  async function writeConfig(next) {
    await mkdir(dataDir, { recursive: true });
    await writeFile(configFile, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  }
  async function remember(root) {
    const c = await getConfig();
    await writeConfig({ ...c, recent: [root, ...c.recent.filter((r) => r !== root)].slice(0, 8) });
  }
  const allPresets = async () => [...BUILTIN_PRESETS.map((p) => ({ ...p, builtin: true })), ...(await getConfig()).presets];

  async function savePreset(input) {
    const name = String(input?.name ?? '').trim();
    if (!name) throw new RenamerError('validation_failed', 'Dê um nome ao modelo.', 422, { name: 'Dê um nome ao modelo.' });
    if (name.length > 80) throw new RenamerError('validation_failed', 'Nome do modelo longo demais.', 422, { name: 'No máximo 80 caracteres.' });
    const opts = readOptions({ steps: input.steps, sort: input.options?.sort, desc: input.options?.desc });
    if (!opts.steps.length) throw new RenamerError('validation_failed', 'O modelo não tem nenhum passo.', 422);
    const c = await getConfig();
    if (BUILTIN_PRESETS.some((p) => nameKey(p.name) === nameKey(name))) throw new RenamerError('validation_failed', 'Já existe um modelo pronto com esse nome.', 422, { name: 'Já existe um modelo pronto com esse nome.' });
    const existing = c.presets.find((p) => nameKey(p.name) === nameKey(name));
    const preset = { id: existing?.id ?? `m-${randomBytes(4).toString('hex')}`, name, description: String(input.description ?? '').slice(0, 200), steps: opts.steps, options: { sort: opts.sort, desc: opts.desc } };
    await writeConfig({ ...c, presets: [...c.presets.filter((p) => p.id !== preset.id), preset].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')) });
    return { preset, replaced: Boolean(existing) };
  }
  async function deletePreset(id) {
    const c = await getConfig();
    if (!c.presets.some((p) => p.id === id)) throw new RenamerError('preset_not_found', BUILTIN_PRESETS.some((p) => p.id === id) ? 'Os modelos prontos não podem ser apagados.' : 'Modelo não encontrado.', 404);
    await writeConfig({ ...c, presets: c.presets.filter((p) => p.id !== id) });
  }

  // ------------------------------------------------------------------ simular
  async function preview(folder, input = {}) {
    const root = await checkRoot(folder, { home });
    const o = readOptions(input);
    const { files, links } = await scan(root, { recursive: o.recursive });
    const plan = safePlan(files.map((f) => ({ ...f, rootName: basename(root) })), o);
    return { root, options: { sort: o.sort, desc: o.desc, recursive: o.recursive, onConflict: o.onConflict }, ...plan, links };
  }

  // ------------------------------------------------------------------ renomear
  async function exists(p) {
    try {
      await lstat(p);
      return true;
    } catch {
      return false;
    }
  }

  const reasonOf = (error) => (error.code === 'EBUSY' || error.code === 'EPERM' || error.code === 'EACCES' ? 'arquivo em uso ou sem permissão (feche o programa que está com ele aberto)' : error.code === 'ENOENT' ? 'o arquivo sumiu antes de ser renomeado' : `não foi possível renomear (${error.code ?? error.message})`);

  /**
   * Renomeia em duas etapas: primeiro cada arquivo ganha um nome temporário, depois o nome
   * final. Assim funcionam trocas (a→b e b→a), sequências que se sobrepõem (1→2, 2→3) e
   * mudanças só de maiúsculas no Windows ("FOTO.JPG" → "foto.jpg").
   * Se o nome final aparecer ocupado na hora (arquivo novo), o arquivo volta ao nome original.
   */
  async function renameAll(root, pairs, tag) {
    const staged = [];
    const failed = [];
    for (const [i, p] of pairs.entries()) {
      const from = join(root, ...p.from.split('/'));
      const temp = join(dirname(from), `.rebatiza-${tag}-${i}.tmp`);
      try {
        await move(from, temp);
        staged.push({ ...p, temp });
      } catch (error) {
        failed.push({ path: p.from, reason: reasonOf(error) });
      }
    }
    const done = [];
    for (const p of staged) {
      const to = join(root, ...p.to.split('/'));
      const back = join(root, ...p.from.split('/'));
      try {
        if (await exists(to)) throw Object.assign(new Error('ocupado'), { code: 'EEXIST' });
        await move(p.temp, to);
        done.push(p);
      } catch (error) {
        try {
          await move(p.temp, back);
        } catch {
          // não deveria acontecer (o nome original foi liberado por este arquivo); o temporário fica e o desfazer o encontra
        }
        failed.push({ path: p.from, reason: error.code === 'EEXIST' ? `apareceu outro arquivo chamado "${p.to.split('/').pop()}"; ficou com o nome antigo` : reasonOf(error) });
      }
    }
    return { done, failed };
  }

  async function apply(folder, input = {}) {
    const p = await preview(folder, input);
    const pairs = p.items.filter((it) => it.status === 'ok' || it.status === 'renamed').map((it) => ({ from: it.path, to: it.dir ? `${it.dir}/${it.to}` : it.to, size: it.size }));
    const id = `${now().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
    if (!pairs.length) return { id: null, renamed: 0, failed: [], skipped: p.counts.conflict + p.counts.invalid };
    const run = { id, at: now().toISOString(), root: p.root, options: p.options, steps: readOptions(input).steps, renamed: [], failed: [], state: 'renomeando', undoneAt: null };
    await mkdir(journalDir, { recursive: true });
    const file = join(journalDir, `${id}.json`);
    // registra antes de mexer: se o computador desligar no meio, o desfazer sabe onde está cada arquivo
    await writeFile(file, `${JSON.stringify({ ...run, pending: pairs.map((x, i) => ({ ...x, temp: `.rebatiza-${id}-${i}.tmp` })) }, null, 2)}\n`);
    const { done, failed } = await renameAll(p.root, pairs, id);
    Object.assign(run, { renamed: done.map(({ from, to, size }) => ({ from, to, size })), failed, state: 'concluído' });
    await writeFile(file, `${JSON.stringify(run, null, 2)}\n`);
    await remember(p.root);
    return { id, renamed: done.length, failed, skipped: p.counts.conflict + p.counts.invalid };
  }

  // ------------------------------------------------------------------ histórico e desfazer
  async function readRuns() {
    let names = [];
    try {
      names = (await readdir(journalDir)).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const runs = [];
    for (const n of names) {
      try {
        runs.push(JSON.parse(await readFile(join(journalDir, n), 'utf8')));
      } catch {
        // registro corrompido: ignora
      }
    }
    return runs.sort((a, b) => b.at.localeCompare(a.at));
  }

  async function history(folder) {
    const root = folder ? await checkRoot(folder, { home }) : null;
    const runs = (await readRuns()).filter((r) => !root || nameKey(r.root) === nameKey(root));
    return {
      root,
      runs: runs.slice(0, 200).map((r) => ({ id: r.id, at: r.at, root: r.root, renamed: r.renamed.length, failed: r.failed.length, state: r.state, sample: r.renamed.slice(0, 3), steps: r.steps.map((s) => s.type), undoneAt: r.undoneAt, undo: r.undo ?? null })),
    };
  }

  /**
   * Devolve os nomes de uma execução: só para os arquivos que ainda têm o nome novo e o mesmo
   * tamanho. Também em duas etapas (desfaz trocas). Se o nome antigo já estiver ocupado por
   * outro arquivo, volta com " (2)".
   */
  async function undo(runId) {
    if (!/^[\w-]{10,80}$/.test(String(runId ?? ''))) throw new RenamerError('invalid_run', 'Execução inválida.');
    const file = join(journalDir, `${runId}.json`);
    let run;
    try {
      run = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      throw new RenamerError('run_not_found', 'Execução não encontrada no histórico.', 404);
    }
    if (run.undoneAt) throw new RenamerError('already_undone', 'Esta execução já foi desfeita.', 409);
    const root = run.root;
    const kept = [];
    const pairs = [];
    // execução interrompida: arquivos que ficaram com o nome temporário voltam ao original
    const interrupted = run.state !== 'concluído' && Array.isArray(run.pending);
    const finished = [];
    for (const pend of interrupted ? run.pending : []) {
      const temp = join(root, ...pend.from.split('/').slice(0, -1), pend.temp);
      if (await exists(temp)) pairs.push({ from: toRel(root, temp), to: pend.from, size: pend.size });
      else if (await exists(join(root, ...pend.to.split('/')))) finished.push(pend); // já tinha passado da segunda etapa
    }
    const renamed = interrupted ? finished : run.renamed;
    for (const m of renamed) {
      const at = join(root, ...m.to.split('/'));
      try {
        if ((await stat(at)).size !== m.size) {
          kept.push({ path: m.to, reason: 'foi alterado depois de renomeado' });
          continue;
        }
      } catch {
        kept.push({ path: m.to, reason: 'não está mais com esse nome' });
        continue;
      }
      pairs.push({ from: m.to, to: m.from, size: m.size });
    }
    // nome antigo ocupado por um arquivo que não faz parte desta volta: " (2)". Compara pela
    // identidade do arquivo (inode), porque "TRES.txt" e "tres.txt" são o mesmo arquivo no
    // Windows e dois arquivos diferentes no Linux.
    const identity = async (p) => {
      try {
        const st = await stat(p, { bigint: true });
        return `${st.dev}:${st.ino}`;
      } catch {
        return null;
      }
    };
    const leaving = new Set();
    for (const x of pairs) leaving.add(await identity(join(root, ...x.from.split('/'))));
    for (const x of pairs) {
      const { dir, name, ext } = parse(x.to);
      for (let n = 2; ; n += 1) {
        const id = await identity(join(root, ...x.to.split('/')));
        if (id === null || leaving.has(id)) break;
        x.to = `${dir ? `${dir}/` : ''}${name} (${n})${ext}`;
      }
    }
    const { done, failed } = await renameAll(root, pairs, `u${runId.slice(-6)}`);
    run.undoneAt = now().toISOString();
    run.undo = { restored: done.length, kept: [...kept, ...failed] };
    await writeFile(file, `${JSON.stringify(run, null, 2)}\n`);
    return { restored: done.length, kept: run.undo.kept };
  }

  return { getConfig, allPresets, savePreset, deletePreset, preview, apply, history, undo, remember };
}
