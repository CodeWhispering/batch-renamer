import '@fontsource/schibsted-grotesk/400.css';
import '@fontsource/schibsted-grotesk/600.css';
import '@fontsource/schibsted-grotesk/800.css';
import '@fontsource/fragment-mono/400.css';
import './style.css';

import { STEP_DEFAULTS, STEP_LABELS, diffParts } from '../server/shared/rename.js';
import { ApiError, get, post, request } from './lib/api.js';
import { $, $$, errorText, fail, fill, fullTime, h, openDialog, closeDialog, relTime, toast, showFieldErrors } from './lib/dom.js';

const STORE = 'rebatiza:painel';
const PAGE = 200;

function loadSaved() {
  try {
    return JSON.parse(localStorage.getItem(STORE)) ?? {};
  } catch {
    return {};
  }
}
const saved = loadSaved();
const state = {
  folder: saved.folder ?? '',
  steps: Array.isArray(saved.steps) && saved.steps.length ? saved.steps : [{ type: 'replace', find: 'IMG_', with: 'Foto ' }, { type: 'extension', mode: 'lower' }],
  sort: saved.sort ?? 'name',
  desc: saved.desc === true,
  recursive: saved.recursive === true,
  onConflict: saved.onConflict === 'number' ? 'number' : 'skip',
  filter: { extensions: [], text: '' },
  exclude: new Set(),
  preview: null,
  error: null,
  config: null,
  seq: 0,
  shown: PAGE,
  lastRun: null,
};
function persist() {
  try {
    localStorage.setItem(STORE, JSON.stringify({ folder: state.folder, steps: state.steps, sort: state.sort, desc: state.desc, recursive: state.recursive, onConflict: state.onConflict }));
  } catch {
    // modo privativo ou armazenamento cheio: segue sem lembrar
  }
}
const body = () => ({ folder: state.folder, steps: state.steps, sort: state.sort, desc: state.desc, recursive: state.recursive, onConflict: state.onConflict, filter: { ...state.filter, exclude: [...state.exclude] } });

// ------------------------------------------------------------------ escolher a pasta
function folderPicker() {
  const input = h('input', { id: 'folder', class: 'folder__input', value: state.folder, spellcheck: 'false', placeholder: 'C:\\Users\\voce\\Pictures\\Viagem', 'aria-label': 'Pasta com os arquivos', 'aria-describedby': 'folder-error' });
  const pick = (p) => {
    input.value = p;
    setFolder(p);
  };
  input.addEventListener('change', () => setFolder(input.value.trim()));
  const chip = (f) => h('button', { type: 'button', class: 'chip', title: f.path, onclick: () => pick(f.path) }, f.label);
  const suggested = state.config?.suggested ?? [];
  const recent = (state.config?.recent ?? []).filter((r) => !suggested.some((s) => s.path === r)).slice(0, 4);
  return h(
    'section',
    { class: 'folder' },
    h('label', { class: 'label', for: 'folder' }, 'Pasta'),
    h('div', { class: 'folder__row' }, input, h('button', { type: 'button', class: 'btn btn--ghost', id: 'browse', onclick: () => browse(input.value || null, pick) }, 'Escolher…')),
    h('p', { class: 'error', id: 'folder-error', role: 'alert' }),
    suggested.length || recent.length ? h('div', { class: 'chips' }, suggested.map(chip), recent.map((r) => chip({ path: r, label: r.split(/[\\/]/).pop() || r }))) : '',
  );
}

function setFolder(path) {
  state.folder = path;
  state.exclude.clear();
  state.filter.extensions = [];
  state.lastRun = null;
  persist();
  schedule(0);
}

async function browse(start, pick) {
  let data;
  try {
    data = await get(`/api/browse${start ? `?path=${encodeURIComponent(start)}` : ''}`);
  } catch {
    data = await get('/api/browse').catch((e) => (fail(e), null));
  }
  if (!data) return;
  openDialog(
    h('h2', {}, 'Escolher pasta'),
    h('p', { class: 'mono path' }, data.path),
    h(
      'ul',
      { class: 'browser', id: 'browser' },
      data.parent ? h('li', {}, h('button', { type: 'button', class: 'browser__item', onclick: () => browse(data.parent, pick) }, '↑ pasta de cima')) : '',
      data.folders.map((f) => h('li', {}, h('button', { type: 'button', class: 'browser__item', onclick: () => browse(f.path, pick) }, h('span', { class: 'browser__icon', 'aria-hidden': 'true' }), f.name))),
    ),
    h('p', { class: 'muted small' }, `${data.files} arquivo(s) nesta pasta.`),
    h('div', { class: 'dialog__actions' }, h('button', { type: 'button', class: 'btn btn--ghost', onclick: closeDialog }, 'Cancelar'), h('button', { type: 'button', class: 'btn', onclick: () => (closeDialog(), pick(data.path)) }, 'Usar esta pasta')),
  );
}

// ------------------------------------------------------------------ passos
const select = (value, options, onchange, attrs = {}) => h('select', { ...attrs, onchange: (e) => onchange(e.target.value) }, options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
const TOKENS = [
  ['{nome}', 'nome atual'],
  ['{n:3}', 'número 001'],
  ['{data}', 'data AAAA-MM-DD'],
  ['{hora}', 'hora hh.mm.ss'],
  ['{ano}', 'ano'],
  ['{mes}', 'mês'],
  ['{pasta}', 'nome da pasta'],
  ['{original}', 'nome original'],
];

/** Campos de cada tipo de passo. `set` muda um valor e atualiza a prévia (sem redesenhar a lista, para não perder o foco). */
function stepFields(s, set, redraw) {
  const field = (label, control, hint) => h('label', { class: 'field' }, h('span', { class: 'field__label' }, label), control, hint ? h('small', { class: 'muted' }, hint) : '');
  const text = (key, attrs = {}) => h('input', { type: 'text', value: s[key] ?? '', spellcheck: 'false', ...attrs, oninput: (e) => set(key, e.target.value) });
  const num = (key, min, max) => h('input', { type: 'number', inputmode: 'numeric', min, max, value: s[key] ?? '', oninput: (e) => set(key, e.target.value === '' ? '' : Number(e.target.value)) });
  const check = (key, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(s[key]), onchange: (e) => set(key, e.target.checked) }), label);
  switch (s.type) {
    case 'replace':
      return [field('Procurar', text('find', { placeholder: s.regex ? '(\\d+)' : 'IMG_', 'data-key': 'find' })), field('Trocar por', text('with', { placeholder: s.regex ? 'Foto $1' : '(vazio apaga)' })), h('div', { class: 'checks' }, check('regex', 'Expressão regular'), check('caseSensitive', 'Diferenciar maiúsculas'))];
    case 'insert':
      return [
        field('Texto', text('text', { placeholder: '2025 - ' })),
        h('div', { class: 'row' }, field('Onde', select(s.position, [['start', 'No começo'], ['end', 'No fim'], ['index', 'Na posição']], (v) => (set('position', v), redraw()))), s.position === 'index' ? field('Posição', num('index', 0, 255)) : ''),
      ];
    case 'remove':
      return [h('div', { class: 'row' }, field('Tirar', num('count', 1, 255), 'caracteres'), field('Do', select(s.from, [['start', 'começo'], ['end', 'fim']], (v) => set('from', v))))];
    case 'case':
      return [field('Deixar em', select(s.mode, [['lower', 'minúsculas'], ['upper', 'MAIÚSCULAS'], ['title', 'Formato de Título'], ['sentence', 'Como frase']], (v) => set('mode', v)))];
    case 'clean':
      return [
        h('div', { class: 'checks' }, check('accents', 'Tirar acentos (ã → a)'), check('symbols', 'Tirar símbolos (! & # …)')),
        field('Espaços viram', select(s.spaces, [['-', 'hífen  -'], ['_', 'sublinhado  _'], [' ', 'um espaço só'], ['.', 'ponto  .'], ['none', 'nada (juntar)'], ['keep', 'ficam como estão']], (v) => set('spaces', v))),
      ];
    case 'number':
      return [
        h('div', { class: 'row' }, field('Onde', select(s.position, [['start', 'No começo'], ['end', 'No fim']], (v) => set('position', v))), field('Separador', text('separator', { maxlength: 10, class: 'short' }))),
        h('div', { class: 'row row--3' }, field('Começa em', num('start', 0, 1_000_000)), field('De quanto em quanto', num('step', 1, 1000)), field('Dígitos', num('pad', 1, 8))),
      ];
    case 'template': {
      const input = text('pattern', { placeholder: '{data} {nome}', 'data-key': 'pattern' });
      const insert = (token) => {
        const at = input.selectionStart ?? input.value.length;
        input.value = input.value.slice(0, at) + token + input.value.slice(input.selectionEnd ?? at);
        input.focus();
        input.setSelectionRange(at + token.length, at + token.length);
        set('pattern', input.value);
      };
      return [field('Novo nome', input, 'A data é a da foto (EXIF); sem ela, a do nome do arquivo ou a de modificação.'), h('div', { class: 'tokens', role: 'group', 'aria-label': 'Marcadores' }, TOKENS.map(([t, l]) => h('button', { type: 'button', class: 'token', title: l, onclick: () => insert(t) }, t)))];
    }
    case 'extension':
      return [h('div', { class: 'row' }, field('Extensão', select(s.mode, [['lower', 'minúsculas (.jpg)'], ['upper', 'MAIÚSCULAS (.JPG)'], ['set', 'trocar por…'], ['keep', 'manter']], (v) => (set('mode', v), redraw()))), s.mode === 'set' ? field('Nova', text('value', { placeholder: 'jpg', maxlength: 20, class: 'short' })) : '')];
    default:
      return [];
  }
}

function drawSteps() {
  const list = $('#steps');
  if (!list) return;
  const move = (i, d) => {
    const [s] = state.steps.splice(i, 1);
    state.steps.splice(i + d, 0, s);
    changed(true);
  };
  fill(
    list,
    state.steps.map((s, i) =>
      h(
        'li',
        { class: `step${s.enabled === false ? ' step--off' : ''}${state.error?.step === i + 1 ? ' step--error' : ''}`, dataset: { type: s.type } },
        h(
          'header',
          { class: 'step__head' },
          h('span', { class: 'step__n', 'aria-hidden': 'true' }, String(i + 1)),
          h('h3', { class: 'step__title' }, STEP_LABELS[s.type]),
          h('label', { class: 'switch', title: s.enabled === false ? 'Ligar este passo' : 'Desligar este passo' }, h('input', { type: 'checkbox', checked: s.enabled !== false, 'aria-label': `Passo ${i + 1} ligado`, onchange: (e) => ((s.enabled = e.target.checked), changed(true)) }), h('i', { 'aria-hidden': 'true' })),
          h('button', { type: 'button', class: 'icon', title: 'Subir', 'aria-label': `Subir passo ${i + 1}`, disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
          h('button', { type: 'button', class: 'icon', title: 'Descer', 'aria-label': `Descer passo ${i + 1}`, disabled: i === state.steps.length - 1, onclick: () => move(i, 1) }, '↓'),
          h('button', { type: 'button', class: 'icon icon--x', title: 'Tirar', 'aria-label': `Tirar passo ${i + 1}`, onclick: () => (state.steps.splice(i, 1), changed(true)) }, '×'),
        ),
        h(
          'div',
          { class: 'step__body' },
          stepFields(
            s,
            (k, v) => {
              s[k] = v;
              changed(false);
            },
            () => changed(true),
          ),
        ),
        state.error?.step === i + 1 ? h('p', { class: 'step__error', role: 'alert' }, state.error.message) : '',
      ),
    ),
    state.steps.length ? '' : h('li', { class: 'empty empty--steps' }, 'Nenhum passo ainda. Adicione um abaixo ou comece de um modelo.'),
  );
}

function changed(structural) {
  persist();
  if (structural) drawSteps();
  schedule();
}

// ------------------------------------------------------------------ prévia
let timer;
function schedule(delay = 250) {
  clearTimeout(timer);
  timer = setTimeout(refresh, delay);
}

async function refresh() {
  const seq = ++state.seq;
  const hadError = Boolean(state.error);
  if (!state.folder) {
    state.preview = null;
    state.error = null;
    drawPreview();
    return;
  }
  $('#preview')?.setAttribute('aria-busy', 'true');
  try {
    const p = await post('/api/preview', body());
    if (seq !== state.seq) return; // chegou uma resposta mais nova
    state.preview = p;
    state.error = null;
    if (p.root !== state.folder && $('#folder')) {
      state.folder = p.root;
      $('#folder').value = p.root;
      persist();
    }
  } catch (error) {
    if (seq !== state.seq) return;
    state.error = { message: errorText(error), code: error instanceof ApiError ? error.code : 'error', step: error?.details?.step ?? null };
    if (!state.error.step) state.preview = null;
  } finally {
    if (seq === state.seq) $('#preview')?.removeAttribute('aria-busy');
  }
  if (seq !== state.seq) return;
  if (hadError || state.error?.step) drawSteps();
  drawPreview();
}

const STATUS = {
  ok: ['muda', ''],
  renamed: ['ganhou número', 'warn'],
  same: ['já está certo', 'same'],
  conflict: ['conflito', 'bad'],
  invalid: ['nome inválido', 'bad'],
};

function tape(from, to, status) {
  const cls = `tape${status === 'same' ? ' tape--same' : status === 'conflict' || status === 'invalid' ? ' tape--bad' : ''}`;
  if (status === 'same') return h('span', { class: cls }, to);
  return h('span', { class: cls }, diffParts(from, to).map((p) => (p.changed ? h('mark', {}, p.text) : p.text)));
}

function drawPreview() {
  const box = $('#preview');
  if (!box) return;
  const folderError = $('#folder-error');
  if (folderError) folderError.textContent = state.error && !state.error.step && /folder|unsafe/.test(state.error.code) ? state.error.message : '';
  if (!state.folder) {
    fill(box, h('div', { class: 'placeholder' }, h('span', { class: 'tape tape--big', 'aria-hidden': 'true' }, 'sua-pasta-aqui'), h('p', {}, 'Escolha uma pasta para ver, ao vivo, como cada arquivo vai se chamar.'), h('p', { class: 'muted small' }, 'Nada é renomeado até você confirmar. E dá para desfazer.')));
    updateGo();
    return;
  }
  if (state.error && !state.error.step && !state.preview) {
    fill(box, h('div', { class: 'placeholder placeholder--error' }, h('p', { role: 'alert' }, state.error.message)));
    updateGo();
    return;
  }
  const p = state.preview;
  if (!p) return;
  const c = p.counts;
  const excluded = p.outside.filter((o) => o.reason === 'desmarcado');
  const rows = p.items.slice(0, state.shown);
  const extChips = Object.entries(p.extensions).sort((a, b) => b[1] - a[1]);
  fill(
    box,
    state.lastRun ? doneBanner() : '',
    h(
      'div',
      { class: 'filters' },
      h('label', { class: 'search' }, h('span', { class: 'sr-only' }, 'Filtrar por nome'), h('input', { id: 'filter-text', type: 'search', placeholder: 'Filtrar: IMG_*, *.jpg, férias…', value: state.filter.text, oninput: (e) => ((state.filter.text = e.target.value), schedule()) })),
      h(
        'div',
        { class: 'exts', role: 'group', 'aria-label': 'Só estas extensões' },
        extChips.map(([ext, n]) => {
          const on = state.filter.extensions.includes(ext);
          return h('button', { type: 'button', class: `ext${on ? ' ext--on' : ''}`, 'aria-pressed': String(on), onclick: () => toggleExt(ext) }, ext, h('small', {}, String(n)));
        }),
      ),
    ),
    h(
      'p',
      { class: 'summary', id: 'summary' },
      h('b', {}, `${c.rename} de ${c.chosen}`),
      ' mudam de nome',
      c.same ? h('span', { class: 'pill pill--same' }, `${c.same} já certo(s)`) : '',
      c.adjusted ? h('span', { class: 'pill pill--warn' }, `${c.adjusted} com número`) : '',
      c.conflict ? h('span', { class: 'pill pill--bad' }, `${c.conflict} em conflito`) : '',
      c.invalid ? h('span', { class: 'pill pill--bad' }, `${c.invalid} inválido(s)`) : '',
      c.outside - excluded.length ? h('span', { class: 'pill' }, `${c.outside - excluded.length} fora do filtro`) : '',
      p.links ? h('span', { class: 'pill', title: 'Atalhos não são renomeados' }, `${p.links} atalho(s) ignorado(s)`) : '',
    ),
    c.conflict && state.onConflict === 'skip' ? h('p', { class: 'hint' }, 'Arquivos em conflito ficam com o nome atual. ', h('button', { type: 'button', class: 'link', id: 'use-number', onclick: () => setConflict('number') }, 'Acrescentar " (2)" em vez disso')) : '',
    state.error?.step ? h('p', { class: 'hint hint--bad' }, 'A prévia abaixo é de antes do último ajuste: corrija o passo ', h('b', {}, String(state.error.step)), '.') : '',
    p.items.length
      ? h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'names', id: 'names' },
            h('thead', {}, h('tr', {}, h('th', { scope: 'col', class: 'names__pick' }, h('span', { class: 'sr-only' }, 'Incluir')), h('th', { scope: 'col' }, 'Nome atual'), h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'vira')), h('th', { scope: 'col' }, 'Nome novo'))),
            h(
              'tbody',
              {},
              rows.map((it) => {
                const [label, tone] = STATUS[it.status];
                const shownTo = it.status === 'conflict' || it.status === 'invalid' ? it.wanted : it.to;
                return h(
                  'tr',
                  { class: `row--${it.status}` },
                  h('td', { class: 'names__pick' }, h('input', { type: 'checkbox', checked: true, 'aria-label': `Incluir ${it.path}`, onchange: () => toggleExclude(it.path) })),
                  h('td', { class: 'mono names__from' }, it.dir ? h('span', { class: 'muted' }, `${it.dir}/`) : '', it.from),
                  h('td', { class: 'names__arrow', 'aria-hidden': 'true' }, '→'),
                  h('td', { class: 'names__to' }, tape(it.from, shownTo, it.status), it.status !== 'ok' ? h('span', { class: `status${tone ? ` status--${tone}` : ''}`, title: it.reason ?? '' }, it.reason && it.status !== 'same' ? it.reason : label) : ''),
                );
              }),
              excluded.map((o) =>
                h(
                  'tr',
                  { class: 'row--off' },
                  h('td', { class: 'names__pick' }, h('input', { type: 'checkbox', checked: false, 'aria-label': `Incluir ${o.path}`, onchange: () => toggleExclude(o.path) })),
                  h('td', { class: 'mono names__from' }, o.path),
                  h('td', { class: 'names__arrow', 'aria-hidden': 'true' }),
                  h('td', { class: 'names__to muted' }, 'desmarcado: fica como está'),
                ),
              ),
            ),
          ),
          p.items.length > state.shown ? h('button', { type: 'button', class: 'btn btn--ghost more', onclick: () => ((state.shown += PAGE), drawPreview()) }, `Mostrar mais ${Math.min(PAGE, p.items.length - state.shown)} de ${p.items.length - state.shown}`) : '',
        )
      : h('p', { class: 'empty' }, c.total ? 'Nenhum arquivo combina com o filtro.' : 'Esta pasta não tem arquivos.'),
  );
  updateGo();
}

function toggleExt(ext) {
  const list = state.filter.extensions;
  state.filter.extensions = list.includes(ext) ? list.filter((e) => e !== ext) : [...list, ext];
  schedule(0);
}
function toggleExclude(path) {
  if (state.exclude.has(path)) state.exclude.delete(path);
  else state.exclude.add(path);
  schedule(0);
}
function setConflict(v) {
  state.onConflict = v;
  persist();
  const sel = $('#on-conflict');
  if (sel) sel.value = v;
  schedule(0);
}

function updateGo() {
  const btn = $('#go');
  if (!btn) return;
  const n = state.preview && !state.error ? state.preview.counts.rename : 0;
  btn.disabled = !n;
  btn.textContent = n ? `Renomear ${n} arquivo${n === 1 ? '' : 's'}` : 'Renomear';
  $('#go-note').textContent = state.error?.step ? 'Corrija o passo marcado para continuar.' : n ? 'O plano é refeito na hora: se a pasta mudou, vale o que estiver nela.' : state.folder ? 'Nenhum nome muda com estes passos.' : '';
}

function doneBanner() {
  const r = state.lastRun;
  return h(
    'div',
    { class: 'done', id: 'done', role: 'status' },
    h('p', {}, h('b', {}, `${r.renamed} arquivo(s) renomeado(s).`), r.failed.length ? ` ${r.failed.length} não puderam ser renomeados.` : '', r.skipped ? ` ${r.skipped} ficaram como estavam (conflito ou nome inválido).` : ''),
    r.failed.length ? h('ul', { class: 'failed' }, r.failed.slice(0, 10).map((f) => h('li', {}, h('span', { class: 'mono' }, f.path), ` — ${f.reason}`))) : '',
    r.id && !r.undone ? h('button', { type: 'button', class: 'btn btn--ghost', id: 'undo-last', onclick: () => undoRun(r.id, () => ((r.undone = true), refresh())) }, 'Desfazer') : r.undone ? h('p', { class: 'muted' }, 'Desfeito: os nomes voltaram.') : '',
  );
}

async function go() {
  const btn = $('#go');
  btn.disabled = true;
  btn.textContent = 'Renomeando…';
  try {
    const r = await post('/api/rename', body());
    state.lastRun = r;
    state.exclude.clear();
    state.config.recent = [state.folder, ...state.config.recent.filter((x) => x !== state.folder)];
    await refresh();
    toast(`${r.renamed} arquivo(s) renomeado(s).`);
  } catch (error) {
    fail(error);
    updateGo();
  }
}

async function undoRun(id, after) {
  try {
    const r = await post('/api/undo', { runId: id });
    toast(r.kept.length ? `${r.restored} voltaram; ${r.kept.length} ficaram (veja o histórico).` : `${r.restored} arquivo(s) voltaram ao nome anterior.`);
    after?.(r);
  } catch (error) {
    fail(error);
  }
}

// ------------------------------------------------------------------ modelos
function applyPreset(p) {
  state.steps = structuredClone(p.steps);
  if (p.options?.sort) state.sort = p.options.sort;
  state.desc = p.options?.desc === true;
  persist();
}

function savePresetDialog() {
  const form = h(
    'form',
    {
      class: 'form',
      onsubmit: async (e) => {
        e.preventDefault();
        const data = new FormData(form);
        try {
          await post('/api/presets', { name: data.get('name'), description: data.get('description'), steps: state.steps, options: { sort: state.sort, desc: state.desc } });
          state.config = await get('/api/config');
          closeDialog();
          drawPresetSelect();
          toast('Modelo salvo.');
        } catch (error) {
          if (!showFieldErrors(form, error)) $('[data-error="form"]', form).textContent = errorText(error);
        }
      },
    },
    h('h2', {}, 'Salvar como modelo'),
    h('p', { class: 'muted small' }, `${state.steps.length} passo(s) e a ordem "${SORT_LABEL[state.sort]}". Um modelo com o mesmo nome é substituído.`),
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Nome'), h('input', { name: 'name', required: true, maxlength: 80, autocomplete: 'off', id: 'preset-name' }), h('small', { class: 'error', 'data-error': 'name' })),
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Descrição (opcional)'), h('input', { name: 'description', maxlength: 200, autocomplete: 'off' })),
    h('p', { class: 'error', 'data-error': 'form', role: 'alert' }),
    h('div', { class: 'dialog__actions' }, h('button', { type: 'button', class: 'btn btn--ghost', onclick: closeDialog }, 'Cancelar'), h('button', { type: 'submit', class: 'btn' }, 'Salvar')),
  );
  openDialog(form);
  $('#preset-name')?.focus();
}

function drawPresetSelect() {
  const slot = $('#preset-slot');
  if (!slot) return;
  fill(
    slot,
    h(
      'select',
      {
        id: 'preset',
        'aria-label': 'Começar de um modelo',
        onchange: (e) => {
          const p = state.config.presets.find((x) => x.id === e.target.value);
          e.target.value = '';
          if (!p) return;
          applyPreset(p);
          drawOptions();
          changed(true);
          toast(`Modelo "${p.name}" carregado.`);
        },
      },
      h('option', { value: '' }, 'Usar um modelo…'),
      state.config.presets.map((p) => h('option', { value: p.id }, p.name)),
    ),
  );
}

// ------------------------------------------------------------------ página Renomear
const SORT_LABEL = { name: 'nome', date: 'data (foto/nome)', modified: 'modificação', size: 'tamanho' };

function drawOptions() {
  const box = $('#options');
  if (!box) return;
  fill(
    box,
    h('label', { class: 'opt' }, h('input', { type: 'checkbox', id: 'recursive', checked: state.recursive, onchange: (e) => ((state.recursive = e.target.checked), persist(), schedule(0)) }), 'Incluir subpastas'),
    h('label', { class: 'opt' }, h('span', {}, 'Ordem'), select(state.sort, Object.entries(SORT_LABEL), (v) => ((state.sort = v), persist(), schedule(0)), { id: 'sort' }), h('button', { type: 'button', class: `icon icon--sort${state.desc ? ' is-desc' : ''}`, id: 'desc', 'aria-pressed': String(state.desc), title: state.desc ? 'Decrescente' : 'Crescente', 'aria-label': 'Ordem decrescente', onclick: () => ((state.desc = !state.desc), persist(), drawOptions(), schedule(0)) }, state.desc ? '↓' : '↑')),
    h('label', { class: 'opt' }, h('span', {}, 'Nome já usado'), select(state.onConflict, [['skip', 'deixar como está'], ['number', 'acrescentar (2)']], (v) => setConflict(v), { id: 'on-conflict' })),
  );
}

function showRename(root) {
  const add = select('', [['', '+ Adicionar passo'], ...Object.entries(STEP_LABELS)], (type) => {
    if (!type) return;
    state.steps.push({ type, ...structuredClone(STEP_DEFAULTS[type]) });
    add.value = '';
    changed(true);
    // foca o primeiro campo do passo novo
    $$('#steps .step').at(-1)?.querySelector('input, select')?.focus();
  }, { id: 'add-step', 'aria-label': 'Adicionar passo', class: 'add' });
  fill(
    root,
    h('section', { class: 'setup' }, folderPicker(), h('div', { class: 'options', id: 'options' })),
    h(
      'div',
      { class: 'workbench' },
      h(
        'section',
        { class: 'panel panel--steps', 'aria-labelledby': 'steps-title' },
        h('header', { class: 'panel__head' }, h('h2', { id: 'steps-title' }, 'Passos'), h('div', { id: 'preset-slot' })),
        h('p', { class: 'muted small' }, 'Aplicados de cima para baixo, no nome sem a extensão.'),
        h('ol', { class: 'steps', id: 'steps' }),
        h('div', { class: 'panel__foot' }, add, h('button', { type: 'button', class: 'btn btn--ghost', id: 'save-preset', onclick: () => (state.steps.length ? savePresetDialog() : toast('Adicione pelo menos um passo.')) }, 'Salvar como modelo')),
      ),
      h('section', { class: 'panel panel--preview', 'aria-labelledby': 'preview-title' }, h('header', { class: 'panel__head' }, h('h2', { id: 'preview-title' }, 'Prévia')), h('div', { id: 'preview', 'aria-live': 'polite' })),
    ),
    h('footer', { class: 'gobar' }, h('p', { class: 'muted small', id: 'go-note' }), h('button', { type: 'button', class: 'btn btn--big', id: 'go', disabled: true, onclick: go }, 'Renomear')),
  );
  drawOptions();
  drawPresetSelect();
  drawSteps();
  drawPreview();
  if (state.folder) return refresh();
  return undefined;
}

// ------------------------------------------------------------------ histórico
async function showHistory(root) {
  const data = await get('/api/history');
  fill(
    root,
    h('header', { class: 'page__head' }, h('h1', {}, 'Histórico'), h('p', { class: 'muted' }, 'Cada renomeação fica registrada neste computador (em ~/.rebatiza). Desfazer só devolve o nome dos arquivos que não mudaram desde então.')),
    data.runs.length
      ? h(
          'ul',
          { class: 'runs', id: 'runs' },
          data.runs.map((r) =>
            h(
              'li',
              { class: `run${r.undoneAt ? ' run--undone' : ''}` },
              h('div', { class: 'run__main' }, h('p', { class: 'run__title' }, h('b', {}, `${r.renamed} arquivo(s)`), ' em ', h('span', { class: 'mono' }, r.root)), h('p', { class: 'muted small' }, h('time', { datetime: r.at, title: fullTime(r.at) }, relTime(r.at)), r.failed ? ` · ${r.failed} não renomeado(s)` : '', ` · ${r.steps.map((t) => STEP_LABELS[t]).join(' → ')}`), h('ul', { class: 'run__sample' }, r.sample.map((s) => h('li', { class: 'mono' }, s.from.split('/').pop(), h('span', { 'aria-hidden': 'true' }, ' → '), h('span', { class: 'sr-only' }, ' virou '), s.to.split('/').pop())))),
              r.undoneAt ? h('p', { class: 'run__state' }, `Desfeita ${relTime(r.undoneAt)}`, r.undo?.kept.length ? ` · ${r.undo.kept.length} ficaram` : '') : r.renamed ? h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => undoRun(r.id, () => showHistory(root)) }, 'Desfazer') : '',
            ),
          ),
        )
      : h('p', { class: 'empty' }, 'Nenhuma renomeação ainda.'),
  );
}

// ------------------------------------------------------------------ modelos
function stepSummary(s) {
  switch (s.type) {
    case 'replace':
      return `"${s.find}" → "${s.with ?? ''}"${s.regex ? ' (regex)' : ''}`;
    case 'template':
      return s.pattern;
    case 'case':
      return { lower: 'minúsculas', upper: 'MAIÚSCULAS', title: 'Título', sentence: 'frase' }[s.mode ?? 'lower'];
    case 'extension':
      return s.mode === 'set' ? `.${s.value}` : { lower: '.minúsculas', upper: '.MAIÚSCULAS', keep: 'manter' }[s.mode ?? 'lower'];
    case 'clean':
      return `sem acentos, espaços → "${s.spaces ?? '-'}"`;
    case 'insert':
      return `"${s.text}" ${{ start: 'no começo', end: 'no fim', index: `na posição ${s.index}` }[s.position ?? 'start']}`;
    case 'number':
      return `${String(s.start ?? 1).padStart(s.pad ?? 2, '0')}… ${s.position === 'end' ? 'no fim' : 'no começo'}`;
    case 'remove':
      return `${s.count ?? 1} do ${s.from === 'end' ? 'fim' : 'começo'}`;
    default:
      return '';
  }
}

async function showPresets(root) {
  state.config = await get('/api/config');
  fill(
    root,
    h('header', { class: 'page__head' }, h('h1', {}, 'Modelos'), h('p', { class: 'muted' }, 'Combinações de passos prontas para usar. Monte os passos em Renomear e use "Salvar como modelo" para criar os seus.')),
    h(
      'ul',
      { class: 'presets', id: 'presets' },
      state.config.presets.map((p) =>
        h(
          'li',
          { class: 'preset' },
          h('h2', {}, p.name, p.builtin ? h('span', { class: 'pill' }, 'pronto') : ''),
          p.description ? h('p', { class: 'muted' }, p.description) : '',
          h('ol', { class: 'preset__steps' }, p.steps.map((s) => h('li', {}, h('b', {}, STEP_LABELS[s.type]), ' ', h('span', { class: 'mono' }, stepSummary(s))))),
          h(
            'div',
            { class: 'preset__actions' },
            h('button', { type: 'button', class: 'btn', onclick: () => (applyPreset(p), (location.hash = '#renomear')) }, 'Usar'),
            p.builtin
              ? ''
              : h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn--ghost btn--danger',
                    onclick: async () => {
                      if (!window.confirm(`Apagar o modelo "${p.name}"?`)) return;
                      try {
                        await request(`/api/presets/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
                        toast('Modelo apagado.');
                        showPresets(root);
                      } catch (error) {
                        fail(error);
                      }
                    },
                  },
                  'Apagar',
                ),
          ),
        ),
      ),
    ),
  );
}

// ------------------------------------------------------------------ rotas
const ROUTES = { renomear: showRename, historico: showHistory, modelos: showPresets };

async function route() {
  const name = location.hash.slice(1) || 'renomear';
  const show = ROUTES[name] ?? showRename;
  for (const a of $$('.nav a')) a.toggleAttribute('aria-current', a.getAttribute('href') === `#${name in ROUTES ? name : 'renomear'}`);
  const main = $('#main');
  main.dataset.page = name in ROUTES ? name : 'renomear';
  document.body.dataset.state = 'loading';
  try {
    await show(main);
  } catch (error) {
    fill(main, h('p', { class: 'placeholder placeholder--error', role: 'alert' }, errorText(error)));
  }
  document.body.dataset.state = 'ready';
}

async function start() {
  try {
    state.config = await get('/api/config');
  } catch (error) {
    state.config = { presets: [], recent: [], suggested: [] };
    fail(error);
  }
  window.addEventListener('hashchange', route);
  await route();
}
start();
