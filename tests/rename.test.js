import { describe, expect, it } from 'vitest';
import { buildJpegWithExif, readExifDate } from '../server/shared/exif.js';
import { BUILTIN_PRESETS, RenameError, applySteps, buildRenamePlan, dateFromName, diffParts, formatDate, invalidReason, matchFilter, normalizeSteps, sortFiles } from '../server/shared/rename.js';

const file = (name, extra = {}) => ({ path: extra.dir ? `${extra.dir}/${name}` : name, dir: '', name, size: 10, mtime: new Date(2025, 0, 2, 3, 4, 5).getTime(), ...extra });
const rename = (name, steps, index = 0, extra) => applySteps(file(name, extra), normalizeSteps(steps), index);
const plan = (names, steps, o = {}) => buildRenamePlan(names.map((n) => (typeof n === 'string' ? file(n) : n)), { steps: normalizeSteps(steps), ...o });

describe('passos', () => {
  it('substituir: texto simples (sem diferenciar maiúsculas, "$" literal) e expressão regular com grupos', () => {
    expect(rename('IMG_0001.JPG', [{ type: 'replace', find: 'img_', with: 'Férias ' }])).toBe('Férias 0001.JPG');
    expect(rename('preço.txt', [{ type: 'replace', find: 'preço', with: 'R$1' }])).toBe('R$1.txt');
    expect(rename('2024-03-14 nota.pdf', [{ type: 'replace', find: '(\\d{4})-(\\d{2})-(\\d{2})', with: '$3.$2.$1', regex: true }])).toBe('14.03.2024 nota.pdf');
    expect(rename('Foto foto.jpg', [{ type: 'replace', find: 'foto', with: 'x', caseSensitive: true }])).toBe('Foto x.jpg');
    // o passo mexe só no nome: a extensão fica
    expect(rename('a.jpg.jpg', [{ type: 'replace', find: '.jpg', with: '' }])).toBe('a.jpg');
  });

  it('inserir, remover, maiúsculas (título em português) e extensão', () => {
    expect(rename('relatorio.pdf', [{ type: 'insert', text: '2025 - ', position: 'start' }, { type: 'insert', text: ' (final)', position: 'end' }])).toBe('2025 - relatorio (final).pdf');
    expect(rename('abcdef.txt', [{ type: 'insert', text: '-', position: 'index', index: 3 }])).toBe('abc-def.txt');
    expect(rename('DSC_1234.JPG', [{ type: 'remove', from: 'start', count: 4 }, { type: 'extension', mode: 'lower' }])).toBe('1234.jpg');
    expect(rename('copia (1).txt', [{ type: 'remove', from: 'end', count: 4 }])).toBe('copia.txt');
    expect(rename('CONTRATO DE ALUGUEL DA SALA.docx', [{ type: 'case', mode: 'title' }])).toBe('Contrato de Aluguel da Sala.docx');
    expect(rename('ÁRVORE DE NATAL.txt', [{ type: 'case', mode: 'sentence' }])).toBe('Árvore de natal.txt');
    expect(rename('Leia-me.TXT', [{ type: 'case', mode: 'upper' }])).toBe('LEIA-ME.TXT');
    expect(rename('nota.jpeg', [{ type: 'extension', mode: 'set', value: '.jpg' }])).toBe('nota.jpg');
    expect(rename('LEIAME', [{ type: 'extension', mode: 'upper' }])).toBe('LEIAME');
  });

  it('limpar: acentos, símbolos e separadores repetidos', () => {
    const web = [{ type: 'clean', accents: true, symbols: true, spaces: '-' }, { type: 'case', mode: 'lower' }];
    expect(rename('Relatório Final (Cópia) — Ação & Reação!.PDF', web)).toBe('relatorio-final-(copia)-acao-reacao.PDF');
    expect(rename('  São   Paulo _ 2025 .txt', [{ type: 'clean', spaces: '_' }])).toBe('Sao_Paulo_2025.txt');
    expect(rename('Straße Ærø.txt', [{ type: 'clean', spaces: 'keep', symbols: false }])).toBe('Strasse AEro.txt');
    expect(rename('a b.txt', [{ type: 'clean', spaces: 'none' }])).toBe('ab.txt');
  });

  it('numerar com início, incremento, dígitos e posição', () => {
    const steps = [{ type: 'number', start: 10, step: 5, pad: 3, separator: '_', position: 'end' }];
    expect(rename('foto.jpg', steps, 0)).toBe('foto_010.jpg');
    expect(rename('foto.jpg', steps, 2)).toBe('foto_020.jpg');
    expect(rename('foto.jpg', [{ type: 'number' }], 8)).toBe('09 foto.jpg');
  });

  it('modelo com marcadores: nome, número, data da foto/nome/modificação, pasta', () => {
    const taken = { y: 2026, M: 3, d: 14, h: 10, m: 22, s: 31, source: 'foto' };
    expect(rename('IMG_4512.JPG', [{ type: 'template', pattern: '{data} {hora}' }], 0, { taken })).toBe('2026-03-14 10.22.31.JPG');
    expect(rename('IMG_4512.JPG', [{ type: 'template', pattern: '{data:DD.MM.AA} {original}' }], 0, { taken })).toBe('14.03.26 IMG_4512.JPG');
    // sem EXIF: data do nome (WhatsApp) e, se não tiver, a de modificação
    expect(rename('WhatsApp Image 2024-12-25 at 19.05.11.jpeg', [{ type: 'template', pattern: '{ano}/{mes}' }])).toBe('2024/12.jpeg');
    expect(rename('sem data.txt', [{ type: 'template', pattern: '{data}_{hora:hhmmss}_{nome}' }])).toBe('2025-01-02_030405_sem data.txt');
    expect(rename('a.txt', [{ type: 'template', pattern: '{pasta} {n:3}' }], 6, { dir: 'Fotos/Viagem' })).toBe('Viagem 007.txt');
    expect(rename('a.txt', [{ type: 'template', pattern: '{pasta}-{n}' }], 0, { rootName: 'Raiz' })).toBe('Raiz-1.txt');
  });

  it('valida os passos explicando o problema e o número do passo', () => {
    const err = (steps) => {
      try {
        normalizeSteps(steps);
      } catch (error) {
        expect(error).toBeInstanceOf(RenameError);
        return error.message;
      }
      throw new Error('não falhou');
    };
    expect(err([{ type: 'case' }, { type: 'replace', find: '(', regex: true }])).toMatch(/^Passo 2: expressão regular inválida/);
    expect(err([{ type: 'template', pattern: '{autor}' }])).toMatch(/marcador desconhecido \{autor\}/);
    expect(err([{ type: 'template', pattern: '{n:x}' }])).toMatch(/quantidade de dígitos/);
    expect(err([{ type: 'number', pad: 12 }])).toMatch(/dígitos deve ser um número inteiro de 1 a 8/);
    expect(err([{ type: 'replace', find: '' }])).toMatch(/informe o texto a procurar/);
    expect(err([{ type: 'voar' }])).toMatch(/tipo desconhecido/);
    expect(err(Array.from({ length: 21 }, () => ({ type: 'case' })))).toMatch(/No máximo 20/);
    // passo desligado pode estar incompleto e não muda nada
    expect(rename('a.txt', [{ type: 'replace', find: '', enabled: false }])).toBe('a.txt');
  });
});

describe('nomes, datas e filtros', () => {
  it('recusa o que o Windows não aceita', () => {
    expect(invalidReason('a:b.txt')).toMatch(/caractere :/);
    expect(invalidReason('CON.txt')).toMatch(/reservado/);
    expect(invalidReason('lpt1')).toMatch(/reservado/);
    expect(invalidReason('fim.')).toMatch(/termina com ponto/);
    expect(invalidReason('fim ')).toMatch(/termina com ponto ou espaço/);
    expect(invalidReason('.txt'.padStart(300, 'a'))).toMatch(/longo demais/);
    expect(invalidReason('')).toMatch(/vazio/);
    expect(invalidReason('console.txt')).toBeNull();
    expect(invalidReason('Relatório (2).pdf')).toBeNull();
  });

  it('acha a data em nomes de câmera, celular e captura de tela', () => {
    expect(dateFromName('IMG_20240314_102231.jpg')).toMatchObject({ y: 2024, M: 3, d: 14, h: 10, m: 22, s: 31 });
    expect(dateFromName('PXL_20231201_090807123.jpg')).toMatchObject({ y: 2023, M: 12, d: 1, h: 9, m: 8, s: 7 });
    expect(dateFromName('Screenshot 2025-06-30 214501.png')).toMatchObject({ y: 2025, M: 6, d: 30, h: 21, m: 45, s: 1 });
    expect(dateFromName('WhatsApp Image 2024-02-29 at 08.00.00.jpeg')).toMatchObject({ y: 2024, M: 2, d: 29 });
    expect(dateFromName('2023-02-29.txt')).toBeNull(); // não existe
    expect(dateFromName('pedido 12345678.pdf')).toBeNull();
    expect(formatDate({ y: 2026, M: 1, d: 5, h: 7, m: 8, s: 9 }, 'AAAAMMDD-hhmmss')).toBe('20260105-070809');
  });

  it('lê a data da foto no EXIF (little e big endian) e ignora o que não é JPEG', () => {
    expect(readExifDate(buildJpegWithExif('2026:03:14 10:22:31'))).toEqual({ y: 2026, M: 3, d: 14, h: 10, m: 22, s: 31, source: 'foto' });
    expect(readExifDate(buildJpegWithExif('2019:12:31 23:59:58', { bigEndian: true }))).toMatchObject({ y: 2019, M: 12, d: 31 });
    expect(readExifDate(buildJpegWithExif('0000:00:00 00:00:00'))).toBeNull();
    expect(readExifDate(Buffer.from('não é imagem'))).toBeNull();
    expect(readExifDate(buildJpegWithExif('2026:03:14 10:22:31').subarray(0, 30))).toBeNull(); // cortado
  });

  it('filtro por texto ou curinga e ordem natural', () => {
    expect(matchFilter('IMG_001.JPG', 'img_*')).toBe(true);
    expect(matchFilter('foto.png', '*.jpg')).toBe(false);
    expect(matchFilter('Relatório.pdf', 'relat')).toBe(true);
    const sorted = sortFiles([file('foto10.jpg'), file('foto2.jpg'), file('foto1.jpg')]);
    expect(sorted.map((f) => f.name)).toEqual(['foto1.jpg', 'foto2.jpg', 'foto10.jpg']);
    const bySize = sortFiles([file('a', { size: 3 }), file('b', { size: 1 })], 'size', true);
    expect(bySize.map((f) => f.name)).toEqual(['a', 'b']);
  });

  it('marca o que mudou no nome', () => {
    expect(diffParts('IMG_0001.JPG', 'Férias 0001.jpg')).toEqual([
      { text: 'Férias ', changed: true },
      { text: '0001.', changed: false },
      { text: 'jpg', changed: true },
    ]);
    expect(diffParts('LEIAME', 'leia-me')).toEqual([{ text: 'leia-me', changed: true }]);
    expect(diffParts('foto.jpg', 'foto-01.jpg')).toEqual([{ text: 'foto', changed: false }, { text: '-01', changed: true }, { text: '.jpg', changed: false }]);
    expect(diffParts('igual', 'igual')).toEqual([{ text: 'igual', changed: false }]);
  });
});

describe('plano', () => {
  it('numera na ordem escolhida e separa o que fica igual', () => {
    const p = plan(['b.jpg', 'a.jpg', '01 c.jpg'], [{ type: 'replace', find: '^\\d+ ', with: '', regex: true }, { type: 'number' }]);
    expect(p.items.map((i) => [i.from, i.to, i.status])).toEqual([
      ['01 c.jpg', '01 c.jpg', 'same'],
      ['a.jpg', '02 a.jpg', 'ok'],
      ['b.jpg', '03 b.jpg', 'ok'],
    ]);
    expect(p.counts).toMatchObject({ chosen: 3, rename: 2, same: 1 });
  });

  it('dois arquivos com o mesmo nome final: o segundo fica como está (ou ganha " (2)")', () => {
    const steps = [{ type: 'replace', find: '-(final|v2)', with: '', regex: true }];
    const skip = plan(['ata-final.docx', 'ata-v2.docx'], steps);
    expect(skip.items.map((i) => [i.to, i.status])).toEqual([
      ['ata.docx', 'ok'],
      ['ata-v2.docx', 'conflict'],
    ]);
    expect(skip.items[1].reason).toMatch(/outro arquivo ficaria com o mesmo nome/);
    const num = plan(['ata-final.docx', 'ata-v2.docx'], steps, { onConflict: 'number' });
    expect(num.items.map((i) => i.to)).toEqual(['ata.docx', 'ata (2).docx']);
    expect(num.counts.adjusted).toBe(1);
  });

  it('nome que já existe na pasta, sem diferenciar maiúsculas; arquivo fora do filtro ocupa o nome', () => {
    const p = plan(['Foto.PNG', 'foto.jpg', 'x.jpg'], [{ type: 'template', pattern: 'foto' }, { type: 'extension', mode: 'lower' }], { filter: { extensions: ['jpg'] } });
    // "foto.jpg" já se chama foto.jpg (igual); "x.jpg" quer foto.jpg → conflito
    expect(p.items.map((i) => [i.from, i.status])).toEqual([
      ['foto.jpg', 'same'],
      ['x.jpg', 'conflict'],
    ]);
    expect(p.outside).toEqual([{ path: 'Foto.PNG', reason: 'fora do filtro' }]);
    const q = plan(['Foto.PNG', 'x.png'], [{ type: 'template', pattern: 'FOTO' }, { type: 'extension', mode: 'lower' }], { filter: { text: 'x' } });
    expect(q.items[0]).toMatchObject({ status: 'conflict', reason: 'já existe um arquivo com esse nome na pasta' });
  });

  it('trocas e sequências que se sobrepõem não são conflito (a renomeação é em duas etapas)', () => {
    const swap = plan(['a.txt', 'b.txt'], [{ type: 'replace', find: '^([ab])$', with: 'x$1', regex: true }, { type: 'replace', find: '^xa$', with: 'b', regex: true }, { type: 'replace', find: '^xb$', with: 'a', regex: true }]);
    expect(swap.items.map((i) => [i.from, i.to, i.status])).toEqual([
      ['a.txt', 'b.txt', 'ok'],
      ['b.txt', 'a.txt', 'ok'],
    ]);
    const shift = plan(['1.txt', '2.txt', '3.txt'], [{ type: 'template', pattern: '{n}' }, { type: 'number', start: 2, pad: 1, separator: '', position: 'start' }, { type: 'remove', from: 'end', count: 1 }]);
    expect(shift.items.map((i) => i.to)).toEqual(['2.txt', '3.txt', '4.txt']);
    expect(shift.counts.conflict).toBe(0);
    // mudar só maiúsculas do próprio nome não é conflito
    expect(plan(['FOTO.JPG'], [{ type: 'case', mode: 'lower' }, { type: 'extension', mode: 'lower' }]).items[0]).toMatchObject({ to: 'foto.jpg', status: 'ok' });
  });

  it('quem desiste de mudar volta a ocupar o próprio nome (e derruba quem queria esse nome)', () => {
    // a quer virar "b"; b quer virar "c", que já existe fora do lote → b fica, e a também
    const q = plan(['a.txt', 'b.txt', 'c.txt'], [{ type: 'template', pattern: '{nome}{nome}' }, { type: 'replace', find: '^aa$', with: 'b', regex: true }, { type: 'replace', find: '^bb$', with: 'c', regex: true }], { filter: { exclude: ['c.txt'] } });
    expect(q.items.map((i) => [i.from, i.to, i.status])).toEqual([
      ['a.txt', 'a.txt', 'conflict'],
      ['b.txt', 'b.txt', 'conflict'],
    ]);
  });

  it('nome inválido não é renomeado e explica o motivo', () => {
    const p = plan(['nota.txt'], [{ type: 'insert', text: 'cliente: ', position: 'start' }]);
    expect(p.items[0]).toMatchObject({ status: 'invalid', to: 'cliente: nota.txt' });
    expect(p.items[0].reason).toMatch(/caractere :/);
    expect(p.counts.invalid).toBe(1);
  });

  it('os modelos prontos são válidos', () => {
    for (const preset of BUILTIN_PRESETS) expect(() => normalizeSteps(preset.steps)).not.toThrow();
    const web = BUILTIN_PRESETS.find((p) => p.id === 'para-web');
    expect(applySteps(file('Relatório Final (Cópia).PDF'), normalizeSteps(web.steps), 0)).toBe('relatorio-final-(copia).pdf');
  });
});
