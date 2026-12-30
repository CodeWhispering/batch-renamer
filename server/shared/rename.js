/**
 * O coração do Rebatiza, sem tocar no disco: aplica a lista de passos (substituir, inserir,
 * maiúsculas, limpar, numerar, modelo, extensão) a cada arquivo e monta o plano com os
 * problemas já resolvidos — nomes que o Windows não aceita, dois arquivos com o mesmo nome
 * final e nomes que já existem na pasta (sem diferenciar maiúsculas, como o Windows).
 *
 * A simulação e a execução usam este mesmo plano, então o que aparece na tela é o que acontece.
 */

export class RenameError extends Error {
  constructor(message, step = null) {
    super(message);
    this.step = step;
  }
}

export const MAX_STEPS = 20;
const MAX_TEXT = 255;

/** Tipos de passo e os valores padrão de cada um (o painel monta o formulário a partir disto). */
export const STEP_DEFAULTS = {
  replace: { find: '', with: '', regex: false, caseSensitive: false },
  insert: { text: '', position: 'start', index: 0 },
  remove: { from: 'start', count: 1 },
  case: { mode: 'lower' },
  clean: { accents: true, spaces: '-', symbols: true },
  number: { position: 'start', start: 1, step: 1, pad: 2, separator: ' ' },
  template: { pattern: '{data} {nome}' },
  extension: { mode: 'lower', value: '' },
};

export const STEP_LABELS = {
  replace: 'Substituir texto',
  insert: 'Inserir texto',
  remove: 'Remover caracteres',
  case: 'Maiúsculas e minúsculas',
  clean: 'Limpar o nome',
  number: 'Numerar',
  template: 'Modelo com marcadores',
  extension: 'Extensão',
};

// ------------------------------------------------------------------ nomes válidos
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?$/i;
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/;

/** Motivo pelo qual o nome não serve (no Windows, que é o mais restritivo), ou null. */
export function invalidReason(name) {
  if (!name || !name.trim()) return 'o nome ficaria vazio';
  if (name === '.' || name === '..') return 'nome reservado';
  const bad = FORBIDDEN.exec(name);
  if (bad) return bad[0].charCodeAt(0) < 32 ? 'tem caractere de controle' : `tem o caractere ${bad[0]}, que o Windows não aceita`;
  if (RESERVED.test(name)) return `"${name.split('.')[0].toUpperCase()}" é um nome reservado do Windows`;
  if (/[. ]$/.test(name)) return 'termina com ponto ou espaço (o Windows não aceita)';
  if (new TextEncoder().encode(name).length > 255) return 'nome longo demais (mais de 255 bytes)';
  return null;
}

/** Chave para comparar nomes como o Windows e o macOS: sem diferenciar maiúsculas e na mesma forma Unicode. */
export const nameKey = (name) => name.normalize('NFC').toLowerCase();

export function splitName(name) {
  const i = name.lastIndexOf('.');
  if (i <= 0) return { stem: name, ext: '' }; // ".gitignore" e "LEIAME" não têm extensão
  return { stem: name.slice(0, i), ext: name.slice(i + 1) };
}
export const joinName = (stem, ext) => (ext ? `${stem}.${ext}` : stem);

/** Comparação "natural": foto2 vem antes de foto10. */
const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
export const naturalCompare = (a, b) => collator.compare(a, b);

// ------------------------------------------------------------------ datas
/**
 * Data de um nome como "IMG_20240314_102231", "WhatsApp Image 2024-03-14 at 10.22.31",
 * "Screenshot 2024-03-14 102231" ou "PXL_20240314_132231123". Devolve componentes (hora local).
 */
export function dateFromName(name) {
  const m = /(?:^|[^\d])((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:(?:[ _T-]|\s*at\s*)([01]\d|2[0-3])[-_.:h]?([0-5]\d)[-_.:m]?([0-5]\d)(?:\d{3})?)?(?!\d)/.exec(name);
  if (!m) return null;
  const [, y, M, d, hh = '00', mm = '00', ss = '00'] = m;
  if (Number(d) > new Date(Number(y), Number(M), 0).getDate()) return null;
  return { y: +y, M: +M, d: +d, h: +hh, m: +mm, s: +ss, source: 'nome' };
}

export function dateFromMs(ms) {
  const t = new Date(ms);
  return { y: t.getFullYear(), M: t.getMonth() + 1, d: t.getDate(), h: t.getHours(), m: t.getMinutes(), s: t.getSeconds(), source: 'modificado' };
}

/** "AAAA-MM-DD", "DD.MM.AA", "AAAAMMDD hhmmss"… */
export function formatDate(c, format) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return format.replace(/AAAA|AA|MM|DD|hh|mm|ss/g, (t) => ({ AAAA: p(c.y, 4), AA: p(c.y % 100), MM: p(c.M), DD: p(c.d), hh: p(c.h), mm: p(c.m), ss: p(c.s) })[t]);
}

/** A data que vale para o arquivo: a da foto (EXIF), a do nome, ou a de modificação. */
export const fileDate = (f) => f.taken ?? dateFromName(f.name) ?? dateFromMs(f.mtime ?? 0);

// ------------------------------------------------------------------ validação dos passos
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
function int(v, { min, max, fallback, label, step }) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new RenameError(`Passo ${step}: ${label} deve ser um número inteiro de ${min} a ${max}.`, step);
  return n;
}
function str(v, step, label, { max = MAX_TEXT } = {}) {
  const s = v === undefined || v === null ? '' : String(v);
  if (s.length > max) throw new RenameError(`Passo ${step}: ${label} longo demais (máximo ${max} caracteres).`, step);
  return s;
}

const TOKEN = /\{([a-zç]+)(?::([^{}]*))?\}/gi;
const TOKENS = new Set(['nome', 'original', 'n', 'data', 'hora', 'ano', 'mes', 'mês', 'dia', 'pasta', 'ext']);

/** Confere e completa os passos. Lança RenameError com o número do passo e o que está errado. */
export function normalizeSteps(input) {
  if (!Array.isArray(input)) throw new RenameError('Os passos devem ser uma lista.');
  if (input.length > MAX_STEPS) throw new RenameError(`No máximo ${MAX_STEPS} passos.`);
  return input.map((raw, i) => {
    const step = i + 1;
    const type = raw?.type;
    if (!Object.hasOwn(STEP_DEFAULTS, type)) throw new RenameError(`Passo ${step}: tipo desconhecido "${type}".`, step);
    const o = { ...STEP_DEFAULTS[type], ...raw };
    const out = { type, enabled: raw.enabled !== false };
    switch (type) {
      case 'replace':
        out.find = str(o.find, step, 'o texto a procurar', { max: 500 });
        out.with = str(o.with, step, 'o texto novo');
        out.regex = o.regex === true;
        out.caseSensitive = o.caseSensitive === true;
        if (out.enabled && !out.find) throw new RenameError(`Passo ${step}: informe o texto a procurar.`, step);
        if (out.regex) {
          try {
            new RegExp(out.find, 'u');
          } catch (error) {
            throw new RenameError(`Passo ${step}: expressão regular inválida (${error.message.replace(/^Invalid regular expression: /, '')}).`, step);
          }
        }
        break;
      case 'insert':
        out.text = str(o.text, step, 'o texto');
        out.position = oneOf(o.position, ['start', 'end', 'index'], 'start');
        out.index = int(o.index, { min: 0, max: 255, fallback: 0, label: 'a posição', step });
        break;
      case 'remove':
        out.from = oneOf(o.from, ['start', 'end'], 'start');
        out.count = int(o.count, { min: 1, max: 255, fallback: 1, label: 'a quantidade', step });
        break;
      case 'case':
        out.mode = oneOf(o.mode, ['lower', 'upper', 'title', 'sentence'], 'lower');
        break;
      case 'clean':
        out.accents = o.accents !== false;
        out.symbols = o.symbols !== false;
        out.spaces = oneOf(o.spaces, ['-', '_', ' ', '.', 'keep', 'none'], '-');
        break;
      case 'number':
        out.position = oneOf(o.position, ['start', 'end'], 'start');
        out.start = int(o.start, { min: 0, max: 1_000_000, fallback: 1, label: 'o início', step });
        out.step = int(o.step, { min: 1, max: 1000, fallback: 1, label: 'o incremento', step });
        out.pad = int(o.pad, { min: 1, max: 8, fallback: 2, label: 'a quantidade de dígitos', step });
        out.separator = str(o.separator, step, 'o separador', { max: 10 });
        break;
      case 'template': {
        out.pattern = str(o.pattern, step, 'o modelo');
        if (out.enabled && !out.pattern.trim()) throw new RenameError(`Passo ${step}: o modelo está vazio.`, step);
        for (const [, name, arg] of out.pattern.matchAll(TOKEN)) {
          const key = name.toLowerCase();
          if (!TOKENS.has(key)) throw new RenameError(`Passo ${step}: marcador desconhecido {${name}}. Use {nome}, {n}, {data}, {hora}, {ano}, {mes}, {dia}, {pasta} ou {original}.`, step);
          if (key === 'n' && arg !== undefined && !/^\d$/.test(arg)) throw new RenameError(`Passo ${step}: em {n:3}, o número é a quantidade de dígitos (1 a 9).`, step);
        }
        break;
      }
      case 'extension':
        out.mode = oneOf(o.mode, ['lower', 'upper', 'set', 'keep'], 'lower');
        out.value = str(o.value, step, 'a extensão', { max: 20 }).replace(/^\.+/, '');
        if (out.enabled && out.mode === 'set' && out.value && invalidReason(`a.${out.value}`)) throw new RenameError(`Passo ${step}: extensão "${out.value}" inválida.`, step);
        break;
      default:
    }
    return out;
  });
}

// ------------------------------------------------------------------ aplicar os passos
const SMALL = new Set(['a', 'à', 'ao', 'aos', 'as', 'com', 'da', 'das', 'de', 'do', 'dos', 'e', 'em', 'na', 'nas', 'no', 'nos', 'o', 'os', 'ou', 'para', 'por', 'sem']);
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function changeCase(s, mode) {
  if (mode === 'lower') return s.toLocaleLowerCase('pt-BR');
  if (mode === 'upper') return s.toLocaleUpperCase('pt-BR');
  if (mode === 'sentence') {
    const lower = s.toLocaleLowerCase('pt-BR');
    return lower.replace(/\p{L}/u, (c) => c.toLocaleUpperCase('pt-BR'));
  }
  // título: cada palavra com maiúscula, menos "de", "da", "e"… (a não ser a primeira)
  let first = true;
  return s.toLocaleLowerCase('pt-BR').replace(/\p{L}[\p{L}\p{M}'’]*/gu, (w) => {
    const out = !first && SMALL.has(w) ? w : w[0].toLocaleUpperCase('pt-BR') + w.slice(1);
    first = false;
    return out;
  });
}

function clean(s, o) {
  let out = s;
  if (o.accents) out = out.normalize('NFD').replace(/\p{M}+/gu, '').replace(/ß/g, 'ss').replace(/[Ææ]/g, (c) => (c === 'Æ' ? 'AE' : 'ae')).replace(/[Øø]/g, (c) => (c === 'Ø' ? 'O' : 'o')).normalize('NFC');
  if (o.symbols) out = out.replace(/[^\p{L}\p{N}\p{M}\s\-_.()[\]]+/gu, ' ');
  if (o.spaces !== 'keep') {
    const sep = o.spaces === 'none' ? '' : o.spaces;
    out = out.replace(/\s+/g, sep);
    if (sep) {
      // separadores repetidos ou misturados ("a - b", "a__b") viram um só
      const run = new RegExp(`(?:\\s*[-_.]\\s*)*${escapeRegExp(sep)}(?:\\s*[-_.]\\s*)*`, 'g');
      out = out.replace(run, sep);
    }
  } else {
    out = out.replace(/\s{2,}/g, ' ');
  }
  return out.replace(/^[\s\-_.]+|[\s\-_.]+$/g, '');
}

function fillTemplate(pattern, ctx) {
  return pattern.replace(TOKEN, (_, name, arg) => {
    const key = name.toLowerCase();
    const date = () => ctx.date();
    switch (key) {
      case 'nome':
        return ctx.stem;
      case 'original':
        return ctx.originalStem;
      case 'ext':
        return ctx.ext;
      case 'n':
        return String(ctx.counter).padStart(arg ? Number(arg) : 1, '0');
      case 'data':
        return formatDate(date(), arg || 'AAAA-MM-DD');
      case 'hora':
        return formatDate(date(), arg || 'hh.mm.ss');
      case 'ano':
        return formatDate(date(), 'AAAA');
      case 'mes':
      case 'mês':
        return formatDate(date(), 'MM');
      case 'dia':
        return formatDate(date(), 'DD');
      case 'pasta':
        return ctx.folder;
      default:
        return '';
    }
  });
}

/**
 * Aplica os passos a um arquivo. Os passos mexem no nome sem a extensão; o passo "Extensão"
 * mexe só nela. `index` é a posição do arquivo na ordem escolhida (para numerar).
 */
export function applySteps(file, steps, index) {
  const original = splitName(file.name);
  let { stem, ext } = original;
  let cachedDate;
  const folder = file.dir ? file.dir.split('/').pop() : (file.rootName ?? '');
  for (const s of steps) {
    if (!s.enabled) continue;
    const counter = (s.start ?? 1) + index * (s.step ?? 1);
    switch (s.type) {
      case 'replace': {
        const flags = `g${s.caseSensitive ? '' : 'i'}u`;
        const re = new RegExp(s.regex ? s.find : escapeRegExp(s.find), flags);
        // no modo simples, "$" no texto novo é literal; no modo expressão regular, $1 funciona
        stem = stem.replace(re, s.regex ? s.with : () => s.with);
        break;
      }
      case 'insert':
        if (s.position === 'start') stem = s.text + stem;
        else if (s.position === 'end') stem += s.text;
        else {
          const chars = [...stem];
          chars.splice(Math.min(s.index, chars.length), 0, s.text);
          stem = chars.join('');
        }
        break;
      case 'remove': {
        const chars = [...stem];
        stem = (s.from === 'start' ? chars.slice(s.count) : chars.slice(0, Math.max(0, chars.length - s.count))).join('');
        break;
      }
      case 'case':
        stem = changeCase(stem, s.mode);
        break;
      case 'clean':
        stem = clean(stem, s);
        break;
      case 'number': {
        const n = String(counter).padStart(s.pad, '0');
        stem = s.position === 'start' ? `${n}${s.separator}${stem}` : `${stem}${s.separator}${n}`;
        break;
      }
      case 'template':
        stem = fillTemplate(s.pattern, { stem, originalStem: original.stem, ext, counter: 1 + index, folder, date: () => (cachedDate ??= fileDate(file)) });
        break;
      case 'extension':
        if (!ext && s.mode !== 'set') break;
        ext = s.mode === 'lower' ? ext.toLowerCase() : s.mode === 'upper' ? ext.toUpperCase() : s.mode === 'set' ? s.value : ext;
        break;
      default:
    }
  }
  return joinName(stem, ext);
}

// ------------------------------------------------------------------ ordem, filtro e plano
export const SORTS = ['name', 'date', 'modified', 'size'];

export function sortFiles(files, sort = 'name', desc = false) {
  const by = {
    name: (a, b) => naturalCompare(a.path, b.path),
    date: (a, b) => formatDate(fileDate(a), 'AAAAMMDDhhmmss').localeCompare(formatDate(fileDate(b), 'AAAAMMDDhhmmss')) || naturalCompare(a.path, b.path),
    modified: (a, b) => a.mtime - b.mtime || naturalCompare(a.path, b.path),
    size: (a, b) => a.size - b.size || naturalCompare(a.path, b.path),
  }[sort] ?? ((a, b) => naturalCompare(a.path, b.path));
  const out = [...files].sort(by);
  return desc ? out.reverse() : out;
}

/** "*.jpg" / "IMG_*" / texto simples (contém). Sem diferenciar maiúsculas. */
export function matchFilter(name, text) {
  const t = String(text ?? '').trim();
  if (!t) return true;
  if (!/[*?]/.test(t)) return nameKey(name).includes(nameKey(t));
  const re = new RegExp(`^${t.split('').map((c) => (c === '*' ? '.*' : c === '?' ? '.' : escapeRegExp(c))).join('')}$`, 'iu');
  return re.test(name);
}

/**
 * Monta o plano.
 * @param {Array<{path:string, dir:string, name:string, size:number, mtime:number, taken?:object}>} files
 *   arquivos da pasta (todos, inclusive os que ficam de fora: eles ocupam nomes)
 * @param {object} o
 * @param {Array} o.steps passos já normalizados
 * @param {{extensions?:string[], text?:string, exclude?:string[]}} [o.filter]
 * @param {'skip'|'number'} [o.onConflict] nome já usado: deixar o arquivo como está ou acrescentar " (2)"
 */
export function buildRenamePlan(files, { steps, sort = 'name', desc = false, filter = {}, onConflict = 'skip' } = {}) {
  const exts = new Set((filter.extensions ?? []).map((e) => String(e).replace(/^\.+/, '').toLowerCase()).filter(Boolean));
  const excluded = new Set(filter.exclude ?? []);
  const chosen = [];
  const others = [];
  for (const f of files) {
    const ext = splitName(f.name).ext.toLowerCase();
    const inFilter = (!exts.size || exts.has(ext)) && matchFilter(f.name, filter.text);
    if (inFilter && !excluded.has(f.path)) chosen.push(f);
    else others.push({ ...f, reason: inFilter ? 'desmarcado' : 'fora do filtro' });
  }
  const ordered = sortFiles(chosen, sort, desc);
  const items = ordered.map((f, i) => {
    const to = applySteps(f, steps, i);
    const reason = to === f.name ? null : invalidReason(to);
    return { path: f.path, dir: f.dir, from: f.name, to, wanted: to, size: f.size, status: to === f.name ? 'same' : reason ? 'invalid' : 'ok', reason };
  });

  // Nomes ocupados por pasta: os arquivos de fora e os que não vão mudar de nome. Um arquivo
  // que muda libera o nome dele (a renomeação é feita em duas etapas, então trocas como
  // a→b e b→a funcionam). Repete até estabilizar: um arquivo que desiste de mudar volta a ocupar o nome.
  const key = (dir, name) => `${dir}\u0000${nameKey(name)}`;
  for (let round = 0; round <= items.length; round += 1) {
    const taken = new Set(others.map((f) => key(f.dir, f.name)));
    for (const it of items) if (it.status !== 'ok' && it.status !== 'renamed') taken.add(key(it.dir, it.from));
    let changed = false;
    for (const it of items) {
      if (it.status !== 'ok' && it.status !== 'renamed') continue;
      // só a diferença de maiúsculas no próprio nome não é conflito ("foto.JPG" → "foto.jpg")
      if (!taken.has(key(it.dir, it.wanted))) {
        it.to = it.wanted;
        it.status = 'ok';
        taken.add(key(it.dir, it.to));
        continue;
      }
      if (onConflict === 'number') {
        const { stem, ext } = splitName(it.wanted);
        let n = 2;
        while (taken.has(key(it.dir, joinName(`${stem} (${n})`, ext)))) n += 1;
        it.to = joinName(`${stem} (${n})`, ext);
        it.status = it.to === it.from ? 'same' : 'renamed';
        taken.add(key(it.dir, it.to));
      } else {
        it.status = 'conflict';
        it.to = it.from;
        it.reason = items.some((o) => o !== it && o.dir === it.dir && nameKey(o.wanted) === nameKey(it.wanted)) ? 'outro arquivo ficaria com o mesmo nome' : 'já existe um arquivo com esse nome na pasta';
        changed = true;
        break; // recomeça: este arquivo agora ocupa o próprio nome
      }
    }
    if (!changed) break;
  }
  for (const it of items) if (it.status === 'renamed') it.reason = 'nome já usado: ganhou um número';

  const counts = { total: files.length, chosen: items.length, rename: 0, same: 0, conflict: 0, invalid: 0, adjusted: 0, outside: others.length };
  for (const it of items) {
    if (it.status === 'ok' || it.status === 'renamed') counts.rename += 1;
    if (it.status === 'renamed') counts.adjusted += 1;
    if (it.status === 'same') counts.same += 1;
    if (it.status === 'conflict') counts.conflict += 1;
    if (it.status === 'invalid') counts.invalid += 1;
  }
  const extensions = {};
  for (const f of files) {
    const e = splitName(f.name).ext.toLowerCase() || '(sem extensão)';
    extensions[e] = (extensions[e] ?? 0) + 1;
  }
  return { items, outside: others.map((f) => ({ path: f.path, reason: f.reason })), counts, extensions };
}

function diffText(before, after) {
  const a = [...before];
  const b = [...after];
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p += 1;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s += 1;
  return [
    { text: b.slice(0, p).join(''), changed: false },
    { text: b.slice(p, b.length - s).join(''), changed: true },
    { text: b.slice(b.length - s).join(''), changed: false },
  ];
}

/**
 * Partes de um nome que mudaram: [{text, changed}]. O nome e a extensão são comparados
 * separados, para "IMG_0001.JPG" → "Foto 0001.jpg" marcar só "Foto" e "jpg".
 */
export function diffParts(before, after) {
  const x = splitName(before);
  const y = splitName(after);
  const parts = x.ext && y.ext ? [...diffText(x.stem, y.stem), { text: '.', changed: false }, ...diffText(x.ext, y.ext)] : diffText(before, after);
  // junta pedaços vizinhos do mesmo tipo e tira os vazios
  const out = [];
  for (const part of parts) {
    if (!part.text) continue;
    const last = out.at(-1);
    if (last && last.changed === part.changed) last.text += part.text;
    else out.push({ ...part });
  }
  return out;
}

/** Modelos que já vêm prontos. */
export const BUILTIN_PRESETS = [
  {
    id: 'fotos-por-data',
    name: 'Fotos pela data em que foram tiradas',
    description: 'IMG_4512.JPG → 2026-03-14 10.22.31.jpg (usa a data da foto; se não tiver, a do nome ou a de modificação)',
    steps: [{ type: 'template', pattern: '{data} {hora}' }, { type: 'extension', mode: 'lower' }],
    options: { sort: 'date' },
  },
  {
    id: 'para-web',
    name: 'Para a web',
    description: 'Relatório Final (Cópia).PDF → relatorio-final-copia.pdf: sem acentos, minúsculas e hífens',
    steps: [{ type: 'clean', accents: true, symbols: true, spaces: '-' }, { type: 'case', mode: 'lower' }, { type: 'extension', mode: 'lower' }],
    options: { sort: 'name' },
  },
  {
    id: 'sequencia',
    name: 'Numerar em sequência',
    description: 'Nome da pasta + número: Viagem 001.jpg, Viagem 002.jpg… na ordem dos nomes',
    steps: [{ type: 'template', pattern: '{pasta} {n:3}' }, { type: 'extension', mode: 'lower' }],
    options: { sort: 'name' },
  },
  {
    id: 'titulo',
    name: 'Nomes em formato de título',
    description: 'contrato_de_aluguel_RUA-DAS-FLORES.docx → Contrato de Aluguel Rua das Flores.docx',
    steps: [{ type: 'replace', find: '[_-]+', with: ' ', regex: true }, { type: 'case', mode: 'title' }, { type: 'clean', accents: false, symbols: false, spaces: ' ' }],
    options: { sort: 'name' },
  },
];
