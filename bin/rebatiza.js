#!/usr/bin/env node
/**
 * Rebatiza na linha de comando. Os passos são aplicados na ordem em que aparecem.
 *
 *   rebatiza simular  <pasta> [passos] [opções]   mostra os nomes novos (não mexe em nada)
 *   rebatiza renomear <pasta> [passos] [opções]   renomeia (pede confirmação; -s pula a pergunta)
 *   rebatiza modelos                              lista os modelos (prontos e salvos)
 *   rebatiza historico [pasta]                    execuções registradas
 *   rebatiza desfazer [pasta | execução]          volta os nomes (padrão: a última execução)
 *   rebatiza painel                               abre o painel em http://localhost:3021
 */
import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { createRenamer } from '../server/renamer.js';
import { nameKey } from '../server/shared/rename.js';

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = paint(1);
const dim = paint(2);
const green = paint(32);
const yellow = paint(33);
const red = paint(31);

const USAGE = `Uso:
  rebatiza simular  <pasta> [passos] [opções]   mostra os nomes novos (não mexe em nada)
  rebatiza renomear <pasta> [passos] [opções]   renomeia (pede confirmação; -s pula a pergunta)
  rebatiza modelos                              lista os modelos (prontos e salvos no painel)
  rebatiza historico [pasta]                    execuções registradas
  rebatiza desfazer [pasta | execução]          volta os nomes (padrão: a última execução)
  rebatiza painel                               abre o painel em http://localhost:3021

Passos (aplicados na ordem em que aparecem; mexem no nome sem a extensão):
  --modelo "<nome>"            começa pelos passos de um modelo (veja "rebatiza modelos")
  --substituir <de> <para>     troca um texto (sem diferenciar maiúsculas)
  --regex <expressão> <para>   troca com expressão regular ($1, $2… no texto novo)
  --prefixo <texto>            --sufixo <texto>
  --remover-inicio <n>         --remover-fim <n>
  --minusculas  --maiusculas  --titulo  --frase
  --limpar <-|_|espaco|manter> tira acentos e símbolos; espaços viram o separador
  --numerar  --numerar-fim     número no começo ou no fim (ajuste com --inicio, --digitos, --sep)
  --padrao "<modelo>"          ex.: "{data} {hora}", "{pasta} {n:3}", "{nome} - {data:DD-MM-AAAA}"
  --ext <minusculas|maiusculas|nova>

Opções:
  --ordem nome|data|modificado|tamanho   ordem para numerar (padrão: nome)   --decrescente
  --tipos jpg,png      só essas extensões        --filtro "IMG_*"   só os nomes que combinam
  --subpastas          inclui as subpastas       --numerar-conflitos   nome já usado ganha " (2)"
  -s, --sim            não pergunta antes de renomear`;

const need = (argv, i, flag) => {
  const v = argv[i];
  if (v === undefined) throw new Error(`${flag} precisa de um valor.`);
  return v;
};
const num = (v, flag) => {
  if (!/^\d+$/.test(String(v))) throw new Error(`${flag} precisa de um número.`);
  return Number(v);
};

export function parseArgs(argv) {
  const out = { command: argv[0], folder: null, runId: null, preset: null, steps: [], options: { sort: 'name', desc: false, recursive: false, onConflict: 'skip', filter: { extensions: [], text: '' } }, yes: false };
  const lastNumber = (flag) => {
    const s = [...out.steps].reverse().find((x) => x.type === 'number');
    if (!s) throw new Error(`${flag} vem depois de --numerar.`);
    return s;
  };
  for (let i = 1; i < argv.length; i += 1) {
    const a = argv[i];
    switch (a) {
      case '--modelo':
        if (out.preset || out.steps.length) throw new Error('--modelo deve vir antes dos outros passos (e uma vez só).');
        out.preset = need(argv, ++i, a);
        break;
      case '--substituir':
        out.steps.push({ type: 'replace', find: need(argv, ++i, a), with: need(argv, ++i, a) });
        break;
      case '--regex':
        out.steps.push({ type: 'replace', find: need(argv, ++i, a), with: need(argv, ++i, a), regex: true });
        break;
      case '--prefixo':
        out.steps.push({ type: 'insert', text: need(argv, ++i, a), position: 'start' });
        break;
      case '--sufixo':
        out.steps.push({ type: 'insert', text: need(argv, ++i, a), position: 'end' });
        break;
      case '--remover-inicio':
      case '--remover-fim':
        out.steps.push({ type: 'remove', from: a === '--remover-inicio' ? 'start' : 'end', count: num(need(argv, ++i, a), a) });
        break;
      case '--minusculas':
      case '--maiusculas':
      case '--titulo':
      case '--frase':
        out.steps.push({ type: 'case', mode: { '--minusculas': 'lower', '--maiusculas': 'upper', '--titulo': 'title', '--frase': 'sentence' }[a] });
        break;
      case '--limpar': {
        const v = need(argv, ++i, a);
        const spaces = { '-': '-', _: '_', espaco: ' ', espaço: ' ', manter: 'keep' }[v];
        if (!spaces) throw new Error('--limpar aceita "-", "_", "espaco" ou "manter".');
        out.steps.push({ type: 'clean', accents: true, symbols: true, spaces });
        break;
      }
      case '--numerar':
      case '--numerar-fim':
        out.steps.push({ type: 'number', position: a === '--numerar' ? 'start' : 'end', start: 1, step: 1, pad: 2, separator: ' ' });
        break;
      case '--inicio':
        lastNumber(a).start = num(need(argv, ++i, a), a);
        break;
      case '--digitos':
      case '--dígitos':
        lastNumber(a).pad = num(need(argv, ++i, a), a);
        break;
      case '--sep':
        lastNumber(a).separator = need(argv, ++i, a);
        break;
      case '--padrao':
      case '--padrão':
        out.steps.push({ type: 'template', pattern: need(argv, ++i, a) });
        break;
      case '--ext': {
        const v = need(argv, ++i, a);
        out.steps.push(v === 'minusculas' || v === 'maiusculas' ? { type: 'extension', mode: v === 'minusculas' ? 'lower' : 'upper' } : { type: 'extension', mode: 'set', value: v });
        break;
      }
      case '--ordem': {
        const v = need(argv, ++i, a);
        const sort = { nome: 'name', data: 'date', modificado: 'modified', tamanho: 'size' }[v];
        if (!sort) throw new Error('--ordem aceita nome, data, modificado ou tamanho.');
        out.options.sort = sort;
        out.sortGiven = true;
        break;
      }
      case '--decrescente':
        out.options.desc = true;
        break;
      case '--tipos':
        out.options.filter.extensions = need(argv, ++i, a).split(',').map((s) => s.trim()).filter(Boolean);
        break;
      case '--filtro':
        out.options.filter.text = need(argv, ++i, a);
        break;
      case '--subpastas':
        out.options.recursive = true;
        break;
      case '--numerar-conflitos':
        out.options.onConflict = 'number';
        break;
      case '-s':
      case '--sim':
        out.yes = true;
        break;
      default:
        if (a.startsWith('-')) throw new Error(`Opção desconhecida: ${a}`);
        if (!out.folder) out.folder = a;
        else if (!out.runId) out.runId = a;
        else throw new Error(`Argumento a mais: ${a}`);
    }
  }
  return out;
}

const STATUS = { ok: '', renamed: ' (nome já usado: ganhou número)', conflict: ' (fica como está)', invalid: ' (nome inválido)' };

function printPreview(p, log) {
  const c = p.counts;
  log(`${bold(p.root)}: ${c.chosen} arquivo(s) no lote, ${bold(c.rename)} mudam de nome${c.same ? `, ${c.same} já estão certos` : ''}${c.outside ? dim(`, ${c.outside} fora do filtro`) : ''}`);
  const shown = p.items.filter((it) => it.status !== 'same');
  for (const it of shown.slice(0, 25)) {
    const where = it.dir ? dim(`${it.dir}/`) : '';
    const line = `  ${where}${it.from} ${dim('→')} ${it.status === 'conflict' || it.status === 'invalid' ? it.wanted : it.to}`;
    log(it.status === 'conflict' || it.status === 'invalid' ? `${yellow(line)}${yellow(` — ${it.reason}${STATUS[it.status]}`)}` : `${line}${it.status === 'renamed' ? yellow(STATUS.renamed) : ''}`);
  }
  if (shown.length > 25) log(dim(`  … e mais ${shown.length - 25}`));
}

async function confirm(question, ask) {
  if (ask) return ask(question);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(question);
  rl.close();
  return a;
}

export async function main(argv = process.argv.slice(2), { renamer = createRenamer(), log = console.log, ask = null } = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    log(red(error.message));
    return 2;
  }
  const requireFolder = () => {
    if (!args.folder) throw Object.assign(new Error('Informe a pasta. Ex.: rebatiza simular "C:\\Users\\voce\\Pictures\\Viagem" --padrao "{data} {hora}"'), { usage: true });
  };
  /** Passos do modelo (se houver) + os passos da linha de comando. */
  const request = async () => {
    let steps = args.steps;
    const options = { ...args.options };
    if (args.preset) {
      const all = await renamer.allPresets();
      const p = all.find((x) => x.id === args.preset || nameKey(x.name) === nameKey(args.preset));
      if (!p) throw new Error(`Modelo "${args.preset}" não encontrado. Veja a lista com: rebatiza modelos`);
      steps = [...p.steps, ...steps];
      if (!args.sortGiven && p.options?.sort) options.sort = p.options.sort;
    }
    if (!steps.length) throw Object.assign(new Error('Diga como renomear: um --modelo ou passos como --padrao, --substituir, --minusculas… (rebatiza sem argumentos mostra todos).'), { usage: true });
    return { ...options, steps };
  };
  try {
    switch (args.command) {
      case 'simular': {
        requireFolder();
        const p = await renamer.preview(args.folder, await request());
        printPreview(p, log);
        log(p.counts.rename ? dim('\nNada foi renomeado. Para renomear: rebatiza renomear <pasta> (com os mesmos passos).') : green('\nNenhum nome muda.'));
        return 0;
      }
      case 'renomear': {
        requireFolder();
        const req = await request();
        const p = await renamer.preview(args.folder, req);
        if (!p.counts.rename) {
          printPreview(p, log);
          log(green('Nenhum nome muda.'));
          return 0;
        }
        printPreview(p, log);
        if (!args.yes && !/^s(im)?$/i.test(String(await confirm(`\nRenomear ${p.counts.rename} arquivo(s)? [s/N] `, ask)).trim())) {
          log('Cancelado. Nada foi renomeado.');
          return 1;
        }
        const r = await renamer.apply(args.folder, req);
        log(green(`\n${r.renamed} arquivo(s) renomeados.`));
        for (const f of r.failed) log(red(`  Não renomeado: ${f.path} — ${f.reason}`));
        if (r.id) log(dim(`Para desfazer: rebatiza desfazer ${r.id}`));
        return r.failed.length ? 3 : 0;
      }
      case 'modelos': {
        for (const p of await renamer.allPresets()) log(`${bold(p.name)}${p.builtin ? dim(' (pronto)') : ''}${p.description ? `\n  ${dim(p.description)}` : ''}`);
        return 0;
      }
      case 'historico': {
        const h = await renamer.history(args.folder);
        if (!h.runs.length) log('Nenhuma execução registrada.');
        for (const r of h.runs) log(`${r.id}  ${new Date(r.at).toLocaleString('pt-BR')}  ${r.renamed} arquivo(s)  ${dim(r.root)}${r.undoneAt ? dim('  (desfeita)') : ''}`);
        return 0;
      }
      case 'desfazer': {
        let id = args.folder && /^\d{4}-\d{2}-\d{2}T[\w-]+$/.test(args.folder) ? args.folder : null;
        if (!id) {
          const last = (await renamer.history(args.folder)).runs.find((r) => !r.undoneAt && r.renamed);
          if (!last) {
            log('Nada para desfazer.');
            return 1;
          }
          id = last.id;
        }
        const r = await renamer.undo(id);
        log(green(`${r.restored} arquivo(s) voltaram ao nome anterior.`));
        for (const k of r.kept) log(yellow(`  Ficou: ${k.path} — ${k.reason}`));
        return 0;
      }
      case 'painel':
        await import('../server/index.js');
        return 0;
      default:
        log(USAGE);
        return args.command ? 2 : 0;
    }
  } catch (error) {
    log(red(error.message));
    return error.usage ? 2 : 1;
  }
}

// executado direto (node bin/rebatiza.js, npm run rebatiza ou o comando "rebatiza" instalado)
const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (isMain) {
  main().then((code) => {
    if (process.argv[2] !== 'painel') process.exitCode = code;
  });
}
