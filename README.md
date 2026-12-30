![Rebatiza — renomeador de arquivos em lote](.github/banner.png)

# Rebatiza — renomeador de arquivos em lote

[![Testes](https://github.com/CodeWhispering/batch-renamer/actions/workflows/testes.yml/badge.svg)](https://github.com/CodeWhispering/batch-renamer/actions/workflows/testes.yml)

Renomeia muitos arquivos de uma vez combinando **passos**: substituir texto (inclusive com expressão regular), inserir, remover, mudar maiúsculas, limpar acentos e símbolos, numerar, montar o nome com a **data em que a foto foi tirada** e ajustar a extensão. A **prévia é ao vivo**: cada mudança mostra na hora como cada arquivo vai se chamar, com o trecho alterado marcado. Os conflitos são resolvidos antes de renomear e tudo pode ser **desfeito**.

Funciona pela linha de comando e por um painel no navegador, que roda só no seu computador. É feito em Node.js, sem dependências de produção, e funciona no Windows, no Linux e no macOS.

![Rebatiza — fotos de viagem renomeadas pela data do EXIF, com prévia ao vivo](screenshots/desktop.png)

## O problema

Renomear 300 fotos `IMG_4501.JPG` para algo como `2026-04-11 09.14.02 Lisboa.jpg` à mão é inviável. Os scripts prontos costumam falhar justamente nos casos difíceis:

- duas fotos tiradas no mesmo segundo ficam com o mesmo nome;
- um nome novo já existe na pasta;
- o Windows recusa o caractere `:`;
- trocar `a`→`b` e `b`→`a` apaga um dos arquivos;
- `FOTO.JPG` → `foto.jpg` não funciona no Windows.

E quase nenhum deixa voltar atrás. O Rebatiza trata cada um desses casos:

| Regra | Como funciona |
|---|---|
| **Prévia antes** | A tabela mostra o nome atual e o novo (o trecho que muda fica marcado), atualizada ~250 ms depois de cada ajuste. Ao renomear, o plano é refeito na hora, porque a pasta pode ter mudado |
| **Conflitos resolvidos antes** | Dois arquivos com o mesmo nome final, ou um nome que já existe na pasta (sem diferenciar maiúsculas, como o Windows), não são renomeados e o motivo aparece. Também dá para escolher acrescentar " (2)". Se um arquivo desiste de mudar, ele volta a ocupar o próprio nome, e o plano é recalculado até estabilizar |
| **Nomes que o Windows aceita** | Os caracteres `<>:"/\|?*`, nomes reservados (`CON`, `PRN`, `NUL`, `COM1`…), nomes terminados em ponto ou espaço e nomes com mais de 255 bytes são recusados, com a explicação |
| **Duas etapas** | Primeiro cada arquivo ganha um nome temporário, depois o final. Assim funcionam trocas (a↔b), sequências que se sobrepõem (1→2, 2→3) e mudanças só de maiúsculas |
| **Desfazer de verdade** | Cada execução fica registrada em `~/.rebatiza/historico`, fora das suas pastas. Desfazer só devolve o nome dos arquivos que ainda estão com o nome novo e com o mesmo tamanho. Se alguém ocupou o nome antigo, o arquivo volta com " (2)" |
| **Execução interrompida** | O registro é gravado antes de mexer em qualquer arquivo. Se o computador desligar no meio, o desfazer acha os nomes temporários e devolve cada arquivo |
| **Arquivo em uso** | Se um arquivo não pode ser renomeado (aberto em outro programa), os outros seguem e o motivo aparece. Se o nome final aparecer ocupado na hora, o arquivo fica com o nome antigo |
| **Expressão regular segura** | Uma expressão que demora demais (como `(a+)+$`) é interrompida em 1,5 s, com a explicação, em vez de travar o programa |
| **Pastas protegidas** | A raiz do disco, a pasta do usuário inteira e pastas de sistema ou de programas são recusadas |

## Passos

| Passo | Exemplo |
|---|---|
| Substituir texto | `IMG_` → `Foto `; com expressão regular: `(\d{4})-(\d{2})-(\d{2})` → `$3.$2.$1` |
| Inserir texto | `2025 - ` no começo, ` (final)` no fim ou numa posição |
| Remover caracteres | os 4 primeiros (`DSC_1234` → `1234`) ou os últimos |
| Maiúsculas e minúsculas | minúsculas, MAIÚSCULAS, Formato de Título (sem "de", "da", "e"…), como frase |
| Limpar o nome | sem acentos (`ã` → `a`, `ß` → `ss`), sem símbolos e espaços → `-`, `_`, `.` ou nada |
| Numerar | no começo ou no fim, com início, incremento, dígitos e separador |
| Modelo com marcadores | `{data} {hora}`, `{pasta} {n:3}`, `{nome} - {data:DD-MM-AAAA}`, `{ano}/{mes}`, `{original}` |
| Extensão | minúsculas, MAIÚSCULAS ou outra |

A **data** de `{data}` vem, nesta ordem:

1. do EXIF da foto (DateTimeOriginal, lido direto do JPEG, sem biblioteca);
2. do nome do arquivo (`IMG_20240314_102231`, `PXL_…`, `WhatsApp Image 2024-03-14 at 10.22.31`, `Screenshot 2024-03-14 102231`);
3. da data de modificação.

A **ordem** (nome natural, data, modificação ou tamanho, crescente ou decrescente) decide a numeração. Dá para **filtrar** por extensão ou por nome (`IMG_*`, `*.jpg`, `férias`) e **desmarcar** arquivos um a um.

**Modelos prontos:** Fotos pela data em que foram tiradas, Para a web (`relatorio-final-copia.pdf`), Numerar em sequência (`Viagem 001.jpg`) e Nomes em formato de título. Os seus passos podem ser salvos como modelo.

## Linha de comando

Os passos são aplicados na ordem em que aparecem.

```bash
npm run rebatiza -- simular "C:\Users\voce\Pictures\Lisboa" --modelo "Fotos pela data em que foram tiradas" --sufixo " Lisboa"
npm run rebatiza -- renomear ~/Documentos/contratos --modelo "para a web"
npm run rebatiza -- renomear ./scans --tipos pdf --padrao "{pasta} {n:3}" --ordem modificado
npm run rebatiza -- renomear ./fotos --regex "^DSC_(\d+)$" "Foto $1" --ext minusculas -s
npm run rebatiza -- desfazer                       # a última execução
```

Com `npm link`, o comando vira `rebatiza …`.

| Comando | O que faz |
|---|---|
| `simular <pasta> [passos]` | Mostra os nomes novos (não mexe em nada) |
| `renomear <pasta> [passos]` | Mostra e pergunta antes (`-s` pula a pergunta) |
| `modelos` | Lista os modelos prontos e os salvos no painel |
| `historico [pasta]` | Execuções registradas |
| `desfazer [pasta \| execução]` | Volta os nomes (padrão: a última execução) |
| `painel` | Abre o painel em http://localhost:3021 |

**Passos:**

- `--modelo`
- `--substituir <de> <para>` e `--regex <expressão> <para>`
- `--prefixo` e `--sufixo`
- `--remover-inicio` e `--remover-fim`
- `--minusculas`, `--maiusculas`, `--titulo` e `--frase`
- `--limpar <-|_|espaco|manter>`
- `--numerar` e `--numerar-fim` (com `--inicio`, `--digitos` e `--sep`)
- `--padrao`
- `--ext`

**Opções:**

- `--ordem nome|data|modificado|tamanho` e `--decrescente`
- `--tipos jpg,png` e `--filtro "IMG_*"`
- `--subpastas`
- `--numerar-conflitos`

A saída é colorida; `NO_COLOR=1` desliga as cores. Rode `rebatiza` sem argumentos para ver a ajuda completa.

## Painel

> **No Windows:** dois cliques em `iniciar.bat` instalam as dependências (só na primeira vez) e abrem o projeto.

```bash
npm install
npm run build
npm start        # http://localhost:3021
```

O painel **escuta só em 127.0.0.1**. Além disso, a API recusa pedidos sem o cabeçalho `X-Rebatiza` e com `Host` que não seja local. Assim, um site aberto no navegador não consegue renomear os seus arquivos: um pedido de outro site com cabeçalho próprio exige uma liberação (CORS) que o servidor não dá, e a checagem do Host protege contra DNS rebinding.

O painel lembra no navegador a última pasta e os passos. Para desenvolver: `npm run dev` (API em :3021 e Vite em :5173).

## Configuração

Modelos salvos, pastas recentes e histórico ficam em `~/.rebatiza` (dá para mudar com `DATA_DIR`). O Rebatiza não cria nada dentro das pastas que renomeia. Veja `.env.example`.

## Tecnologias

- **Node.js 20+** (`node:fs`, `node:vm` para o tempo limite das expressões regulares, `node:http`, `node:readline`). Não há dependências de produção.
- O plano é **código puro** (`server/shared/rename.js`): simulação, execução e painel usam o mesmo plano. O leitor de EXIF (`server/shared/exif.js`) lê só o cabeçalho do JPEG.
- Infraestrutura HTTP compartilhada pelos projetos desde o #30.
- Painel em JavaScript sem framework, com **Vite**. Fontes Schibsted Grotesk e Fragment Mono (Fontsource).
- **Vitest** + **jsdom** nos testes.

## Estrutura

```
batch-renamer/
├── bin/rebatiza.js         # Linha de comando
├── server/
│   ├── shared/rename.js    # Passos, nomes válidos, datas, filtros, conflitos, plano (puro)
│   ├── shared/exif.js      # Data da foto no EXIF do JPEG
│   ├── renamer.js          # Ler a pasta, renomear em duas etapas, registrar, desfazer, modelos
│   ├── app.js              # API local protegida (Host e X-Rebatiza), navegador de pastas
│   └── index.js · http.js
├── src/                    # Painel: main.js, style.css, lib/
└── tests/
```

## Testes

```bash
npm test
```

50 testes:

- **Passos e plano**:
  - cada tipo de passo, inclusive regex com `$1` e `$` literal no modo simples;
  - título em português;
  - limpeza de acentos e separadores;
  - marcadores e formatos de data;
  - validação com o número do passo;
  - nomes que o Windows recusa;
  - datas em nomes de câmera, celular e WhatsApp;
  - **EXIF little e big endian**;
  - filtros e ordem natural;
  - **conflitos (mesmo nome final, nome existente sem diferenciar maiúsculas, quem desiste ocupa o próprio nome)**;
  - **trocas e sequências sobrepostas**;
  - modelos prontos.
- **Disco de verdade** (pastas temporárias):
  - pastas protegidas;
  - simular sem mexer;
  - **trocar a↔b preservando conteúdo e data, e desfazer tudo**;
  - desfazer sem devolver o que mudou e sem sobrescrever;
  - subpastas;
  - arquivo em uso e nome ocupado na hora;
  - **execução interrompida no meio**;
  - **expressão regular lenta interrompida**;
  - modelos.
- **API e linha de comando**:
  - **proteção contra outros sites e DNS rebinding**;
  - prévia, renomear, histórico e desfazer;
  - modelos;
  - erros explicados;
  - navegador de pastas;
  - leitura dos passos na ordem;
  - CLI com confirmação;
  - o comando de verdade em processo separado.
- **Painel (jsdom)** contra o servidor real, numa pasta de fotos de verdade:
  - prévia com o trecho marcado;
  - **prévia ao vivo ao digitar, adicionar, desligar e reordenar passos**;
  - passo com erro;
  - conflito com " (2)";
  - filtros e desmarcar;
  - renomear e desfazer;
  - modelo de fotos pela data;
  - salvar e apagar modelo;
  - histórico;
  - navegador de pastas;
  - pasta perigosa.
- **Infraestrutura HTTP** compartilhada.

## Capturas de tela

As capturas usam uma pasta de fotos de verdade, criada numa pasta temporária com arquivos fictícios: JPEGs com a data no EXIF (inclusive duas fotos da mesma rajada, no mesmo segundo), imagens do WhatsApp, um vídeo e um PDF.

| Conflito antes de resolver | Renomeado, com desfazer | Histórico | Modelos | Celular |
|---|---|---|---|---|
| ![Duas fotos no mesmo segundo](screenshots/conflict.png) | ![Concluído](screenshots/done.png) | ![Execuções](screenshots/history.png) | ![Modelos](screenshots/presets.png) | ![Prévia no celular](screenshots/mobile.png) |

## Licença

MIT
