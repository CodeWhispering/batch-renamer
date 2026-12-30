// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawnTestServer } from './helpers/spawn-server.js';

const nodeFetch = globalThis.fetch;
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
let server;
let home;
let viagem;

async function waitFor(check, { timeout = 4000, message = 'condição' } = {}) {
  const start = Date.now();
  for (;;) {
    try {
      const value = check();
      if (value) return value;
    } catch {
      // ainda não
    }
    if (Date.now() - start > timeout) throw new Error(`tempo esgotado esperando ${message} | ${document.querySelector('#preview')?.textContent?.slice(0, 300)} | ${document.querySelector('#toast')?.textContent}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
function text(s, root) {
  const el = typeof s === 'string' ? $(s, root) : s;
  if (!el) return undefined;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const out = [];
  while (walker.nextNode()) out.push(walker.currentNode.nodeValue);
  return out.join('').replace(/\s+/g, ' ').trim();
}
const ready = () => waitFor(() => document.body.dataset.state === 'ready', { message: 'página pronta' });
function go(hash) {
  const changed = new Promise((r) => window.addEventListener('hashchange', r, { once: true }));
  location.hash = hash;
  return changed.then(() => new Promise((r) => setTimeout(r, 0))).then(ready);
}
const button = (label, root = document) => $$('button', root).find((b) => b.textContent.trim() === label);
const files = () => readdirSync(viagem).sort();
/** Linhas da prévia: "nome atual → nome novo [situação]". */
const rows = () => $$('#names tbody tr').map((tr) => `${text('.names__from', tr)} → ${text('.names__to', tr)}`);
const summary = () => text('#summary');
/** Espera a prévia refletir uma mudança (a prévia é atualizada ~250 ms depois de digitar). */
const previewWith = (check, message) => waitFor(() => $('#preview')?.getAttribute('aria-busy') !== 'true' && check(), { message });
const type = (input, value) => {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const choose = (sel, value) => {
  sel.value = value;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
};
const hideToast = () => ($('#toast').hidden = true);
const toastText = () => waitFor(() => !$('#toast').hidden && $('#toast').textContent, { message: 'aviso' });
const stepCard = (n) => $$('#steps .step')[n - 1];

beforeAll(async () => {
  server = await spawnTestServer(path.resolve(__dirname, 'helpers/test-server.mjs'));
  home = /HOME=(.+)/.exec(server.output)[1].trim();
  viagem = path.join(home, 'Pictures', 'Viagem');
  globalThis.fetch = (p, init) => nodeFetch(server.base + p, init);
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
  window.confirm = vi.fn(() => true);
  localStorage.clear();
  document.documentElement.innerHTML = readFileSync(path.resolve(__dirname, '../index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  await import('../src/main.js');
  await ready();
});
afterAll(() => server?.stop());

describe('painel', () => {
  it('sem pasta, explica; escolhendo a pasta sugerida, mostra a prévia com o que muda marcado', async () => {
    expect(text('#preview')).toContain('Escolha uma pasta');
    expect($('#go').disabled).toBe(true);
    // passos iniciais de exemplo: "IMG_" → "Foto " e extensão em minúsculas
    expect($$('#steps .step').map((s) => text('.step__title', s))).toEqual(['Substituir texto', 'Extensão']);
    // o atalho "Imagens" abre a pasta Pictures, que só tem a subpasta Viagem
    button('Imagens').click();
    await previewWith(() => text('#preview').includes('Esta pasta não tem arquivos.'), 'pasta Imagens');
    expect($('#folder').value).toBe(path.join(home, 'Pictures'));
    $('#folder').value = viagem;
    $('#folder').dispatchEvent(new Event('change'));
    await previewWith(() => $('#names'), 'prévia');
    expect(rows()).toEqual([
      'IMG_0001.JPG → Foto 0001.jpg',
      'IMG_0002.JPG → Foto 0002.jpg',
      'IMG_0003.jpg → Foto 0003.jpg',
      'Roteiro da Viagem.PDF → Roteiro da Viagem.pdf',
      'WhatsApp Image 2026-03-15 at 18.40.12.jpeg → WhatsApp Image 2026-03-15 at 18.40.12.jpegjá está certo',
    ]);
    expect(summary()).toMatch(/^4 de 5 mudam de nome\s*1 já certo/);
    expect($$('#names tbody tr')[0].querySelector('.tape mark').textContent).toBe('Foto ');
    expect($('#go').textContent).toBe('Renomear 4 arquivos');
    expect($('#folder').value).toBe(viagem);
    expect(files()).toContain('IMG_0001.JPG'); // a prévia não mexe em nada
  });

  it('digitar num passo, adicionar e desligar passos atualiza a prévia ao vivo', async () => {
    type($('[data-key="find"]', stepCard(1)), 'img_000');
    await previewWith(() => rows()[0] === 'IMG_0001.JPG → Foto 1.jpg', 'troca nova');
    choose($('#add-step'), 'number');
    await previewWith(() => $$('#steps .step').length === 3 && rows()[0] === 'IMG_0001.JPG → 01 Foto 1.jpg', 'passo de numerar');
    expect(rows()[3]).toBe('Roteiro da Viagem.PDF → 04 Roteiro da Viagem.pdf');
    // desligar o passo 3 (numerar)
    const sw = $('.switch input', stepCard(3));
    sw.checked = false;
    sw.dispatchEvent(new Event('change', { bubbles: true }));
    await previewWith(() => rows()[0] === 'IMG_0001.JPG → Foto 1.jpg', 'passo desligado');
    expect(stepCard(3).classList.contains('step--off')).toBe(true);
    // subir o passo 3 e tirá-lo
    button('↑', stepCard(3)).click();
    expect(text('.step__title', stepCard(2))).toBe('Numerar');
    button('×', stepCard(2)).click();
    expect($$('#steps .step')).toHaveLength(2);
  });

  it('passo com erro fica marcado, explica e bloqueia o botão', async () => {
    const card = stepCard(1);
    $$('.check input', card)[0].click(); // expressão regular
    type($('[data-key="find"]', card), '(IMG');
    await waitFor(() => $('.step__error'), { message: 'erro no passo' });
    expect(text('.step__error')).toMatch(/expressão regular inválida/);
    expect(stepCard(1).classList.contains('step--error')).toBe(true);
    expect($('#go').disabled).toBe(true);
    expect(text('#go-note')).toBe('Corrija o passo marcado para continuar.');
    type($('[data-key="find"]', stepCard(1)), 'IMG_(\\d+)');
    type($$('.field input', stepCard(1))[1], 'Foto $1');
    await previewWith(() => !$('.step__error') && rows()[0] === 'IMG_0001.JPG → Foto 0001.jpg', 'erro corrigido');
    expect($('#go').disabled).toBe(false);
  });

  it('conflito: mostra o motivo e oferece acrescentar " (2)"; filtros e desmarcar', async () => {
    // modelo que dá o mesmo nome para todos
    choose($('#add-step'), 'template');
    type($('[data-key="pattern"]', stepCard(3)), 'Viagem');
    await previewWith(() => /em conflito/.test(summary()), 'conflitos');
    expect(rows()[1]).toBe('IMG_0002.JPG → Viagem.jpgoutro arquivo ficaria com o mesmo nome');
    button('Acrescentar " (2)" em vez disso').click();
    await previewWith(() => rows()[1] === 'IMG_0002.JPG → Viagem (2).jpgnome já usado: ganhou um número', 'conflito numerado');
    expect($('#on-conflict').value).toBe('number');
    // só .jpg e .jpeg
    button('jpg3').click();
    await previewWith(() => rows().length === 3, 'filtro de extensão');
    expect(summary()).toContain('2 fora do filtro');
    $$('.ext').find((b) => b.textContent.startsWith('jpg')).click();
    // filtro por texto
    type($('#filter-text'), 'IMG_*');
    await previewWith(() => rows().length === 3 && rows()[2].startsWith('IMG_0003'), 'filtro de texto');
    // desmarcar um arquivo: ele vai para o fim, riscado, e deixa de ocupar a numeração
    $('#names tbody tr input').click();
    await previewWith(() => rows().at(-1) === 'IMG_0001.JPG → desmarcado: fica como está', 'desmarcado');
    expect(rows()[0]).toBe('IMG_0002.JPG → Viagem.jpg');
    type($('#filter-text'), '');
    $$('#names tbody tr').at(-1).querySelector('input').click();
    await previewWith(() => rows().length === 5 && !rows().some((r) => r.includes('desmarcado')), 'remarcado');
  });

  it('renomeia de verdade e desfaz pelo aviso', async () => {
    // fica só o modelo "Viagem {n:2}" com a extensão em minúsculas
    button('×', stepCard(1)).click();
    type($('[data-key="pattern"]', stepCard(2)), 'Viagem {n:2}');
    await previewWith(() => rows()[0] === 'IMG_0001.JPG → Viagem 01.jpg', 'modelo numerado');
    hideToast();
    $('#go').click();
    await waitFor(() => $('#done'), { message: 'resultado' });
    expect(await toastText()).toBe('5 arquivo(s) renomeado(s).');
    expect(files()).toEqual(['Viagem 01.jpg', 'Viagem 02.jpg', 'Viagem 03.jpg', 'Viagem 04.pdf', 'Viagem 05.jpeg']);
    expect(text('#done')).toContain('5 arquivo(s) renomeado(s).');
    hideToast();
    $('#undo-last').click();
    expect(await toastText()).toBe('5 arquivo(s) voltaram ao nome anterior.');
    await waitFor(() => text('#done')?.includes('Desfeito'), { message: 'desfeito' });
    expect(files()).toEqual(['IMG_0001.JPG', 'IMG_0002.JPG', 'IMG_0003.jpg', 'Roteiro da Viagem.PDF', 'WhatsApp Image 2026-03-15 at 18.40.12.jpeg']);
  });

  it('modelo pronto "Fotos pela data": usa o EXIF, a data do nome do WhatsApp e a de modificação', async () => {
    hideToast();
    choose($('#preset'), 'fotos-por-data');
    expect(await toastText()).toContain('Fotos pela data em que foram tiradas');
    expect($('#sort').value).toBe('date');
    await previewWith(() => rows()[0]?.startsWith('IMG_0002.JPG → 2026-03-14 09.05.00.jpg'), 'datas');
    expect(rows().slice(0, 3)).toEqual(['IMG_0002.JPG → 2026-03-14 09.05.00.jpg', 'IMG_0001.JPG → 2026-03-14 10.22.31.jpg', 'WhatsApp Image 2026-03-15 at 18.40.12.jpeg → 2026-03-15 18.40.12.jpeg']);
    expect(rows()[3]).toBe('IMG_0003.jpg → 2026-03-16 08.00.00.jpg');
  });

  it('salva os passos como modelo, usa e apaga na página Modelos', async () => {
    $('#save-preset').click();
    const form = await waitFor(() => $('#dialog[open] form'), { message: 'formulário' });
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => text('[data-error="name"]', form), { message: 'erro do nome' });
    expect(text('[data-error="name"]', form)).toBe('Dê um nome ao modelo.');
    $('#preset-name').value = 'Álbum por data';
    hideToast();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(await toastText()).toBe('Modelo salvo.');
    expect($$('#preset option').map((o) => o.textContent)).toContain('Álbum por data');

    await go('#modelos');
    const card = $$('#presets .preset').find((p) => text('h2', p) === 'Álbum por data');
    expect(text('.preset__steps', card)).toContain('Modelo com marcadores {data} {hora}');
    expect($$('#presets .preset').filter((p) => button('Apagar', p))).toHaveLength(1); // os prontos não se apagam
    hideToast();
    button('Apagar', card).click();
    expect(await toastText()).toBe('Modelo apagado.');
    await waitFor(() => !$$('#presets .preset').some((p) => text('h2', p) === 'Álbum por data'), { message: 'modelo apagado' });
    button('Usar', $$('#presets .preset').find((p) => text('h2', p).startsWith('Para a web'))).click();
    await ready();
    await previewWith(() => rows()[3] === 'Roteiro da Viagem.PDF → roteiro-da-viagem.pdf', 'modelo para a web');
  });

  it('histórico com desfazer; escolher pasta pelo navegador; pasta perigosa explicada', async () => {
    hideToast();
    $('#go').click();
    expect(await toastText()).toBe('5 arquivo(s) renomeado(s).');
    await go('#historico');
    const runs = $$('#runs .run');
    expect(runs).toHaveLength(2);
    expect(text(runs[0])).toContain('5 arquivo(s) em');
    expect(text(runs[0])).toContain('IMG_0001.JPG → virou img_0001.jpg');
    expect(text(runs[1])).toMatch(/Desfeita/);
    hideToast();
    button('Desfazer', runs[0]).click();
    await waitFor(() => $$('#runs .run')[0].classList.contains('run--undone'), { message: 'desfeita' });
    expect(files()).toContain('Roteiro da Viagem.PDF');

    await go('#renomear');
    await previewWith(() => $('#names'), 'prévia');
    $('#browse').click();
    await waitFor(() => $('#browser'), { message: 'navegador de pastas' });
    expect(text('.path')).toBe(viagem);
    button('↑ pasta de cima').click();
    await waitFor(() => text('.path') === path.join(home, 'Pictures'), { message: 'pasta de cima' });
    button('↑ pasta de cima').click();
    await waitFor(() => text('.path') === home, { message: 'casa' });
    $$('.browser__item').find((b) => b.textContent === 'Documents').click();
    await waitFor(() => text('.path') === path.join(home, 'Documents'), { message: 'Documentos' });
    button('Usar esta pasta').click();
    await previewWith(() => text('#preview').includes('Esta pasta não tem arquivos.'), 'pasta vazia');

    const input = $('#folder');
    input.value = home;
    input.dispatchEvent(new Event('change'));
    await waitFor(() => text('#folder-error'), { message: 'erro da pasta' });
    expect(text('#folder-error')).toMatch(/pasta do usuário inteira/);
    expect($('#go').disabled).toBe(true);
  });
});
