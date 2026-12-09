# dIAlogo

Aplicativo desktop local de apoio à Análise de Conteúdo segundo Laurence Bardin,
com protagonismo do pesquisador. O MVP será construído em fatias; esta entrega
cobre as **etapas 1 a 3** do fluxo: criar/reabrir projeto, importar Material de
Pesquisa e revisar a divisão inicial em Unidades de Contexto.

> **Privacidade:** use somente dados fictícios, sintéticos ou anonimizados.
> O dIAlogo não anonimiza textos automaticamente e não envia dados para
> servidores próprios. Toda a análise fica no arquivo `.dialogo.sqlite` do
> pesquisador.

## Requisitos

- Node.js 24 ou superior (o mesmo runtime embutido no Electron).
- npm.
- Windows, macOS ou Linux com suporte ao Electron.

O banco usa o módulo `node:sqlite` embutido no Electron (SQLite nativo, sem
dependência binária externa).

## Instalação e uso

```bash
npm install
npm start
```

`npm start` compila o aplicativo e abre a janela do Electron. Na tela inicial:

1. Informe o caminho do arquivo `.dialogo.sqlite` (ou use “Escolher onde
   salvar…”), o título, o objetivo e as notas metodológicas e clique em
   **Criar projeto**.
   Para retomar, informe o caminho existente e clique em **Abrir projeto existente**.
2. Marque o aviso obrigatório de anonimização prévia para liberar a importação.
3. Importe um `.txt` (UTF-8) ou `.docx`. O texto é normalizado (UTF-8, quebras
   `\n`, Unicode NFC), recebe um código sintético (`E01`, `E02`…) e tem o
   `SHA-256` exibido na lista de materiais.
4. Clique em **Editar recortes** para revisar as Unidades de Contexto: arraste
   a divisória entre dois blocos, use **Juntar com o anterior** ou clique no
   ponto desejado do texto e use **Separar aqui**.

## Scripts

| Comando               | O que faz                                                        |
| --------------------- | ---------------------------------------------------------------- |
| `npm run build`       | Compila processo principal, preload e interface para `dist/`.    |
| `npm start`           | Compila e abre o aplicativo Electron.                            |
| `npm run typecheck`   | Verifica tipos do núcleo, interface, preload e testes.            |
| `npm run lint`        | Analisa o código com ESLint.                                     |
| `npm test`            | Compila e executa todos os testes automatizados.                 |
| `npm run test:core`   | Executa apenas os testes da fronteira do núcleo (SQLite real).   |
| `npm run test:e2e`    | Compila e executa os testes ponta a ponta na janela Electron.    |

Os testes usam somente dados sintéticos (por exemplo, `E01_SINTETICO`) e não
exigem credenciais de IA.

> Observação de ambiente: se a variável `ELECTRON_RUN_AS_NODE` estiver definida
> no terminal, o Electron inicia como Node puro e a janela não abre. Remova-a
> (`Remove-Item Env:ELECTRON_RUN_AS_NODE` no PowerShell) antes de `npm start`.
> A suíte ponta a ponta remove essa variável automaticamente do processo filho.

## Arquitetura

```text
src/
  core/       regras de negócio, SQLite, normalização, .docx e segmentação
  main/       processo principal do Electron e canais IPC
  preload/    ponte segura exposta ao renderer via contextBridge
  renderer/   interface HTML/CSS/TypeScript sem acesso direto ao Node
tests/
  core/       testes da fronteira de casos de uso contra .dialogo.sqlite real
  e2e/        testes ponta a ponta na janela Electron com Playwright
```

- A janela roda com `contextIsolation: true`, `nodeIntegration: false` e
  `sandbox: true`. O renderer só acessa o objeto `window.dialogo` exposto pelo
  `contextBridge`; não há servidor HTTP local.
- `src/core/project.ts` (`DialogoProject`) é a fronteira de casos de uso usada
  tanto pelos canais IPC quanto pelos testes do núcleo.
- O arquivo `.dialogo.sqlite` aplica `PRAGMA foreign_keys = ON`,
  `PRAGMA journal_mode = WAL` e `PRAGMA synchronous = NORMAL` em cada conexão,
  com tabelas `STRICT`, *triggers* de imutabilidade do texto após demarcação de
  Unidades de Contexto, contenção de Unidades de Registro, hierarquia de
  categorias em 2 níveis e vínculo com Código apenas para Unidade validada.
- A divisão inicial é determinística e local: marcadores de turno
  (`Entrevistador:`/`Entrevistadora:`, `Pesquisador:`/`Pesquisadora:`,
  `Entrevistado:`/`Entrevistada:`, `Participante:`, `E:`, `P:` — configuráveis
  na importação) ou parágrafos inteiramente em negrito no `.docx`; na ausência
  de marcadores, usa blocos separados por linha em branco. O texto anterior à
  primeira pergunta vira um bloco próprio no topo, sem remover nenhum caractere.
  No `.docx`, todo parágrafo inteiramente em negrito é tratado como uma
  pergunta e o bloco correspondente aparece identificado como **pergunta em
  negrito**; evite usar negrito em respostas ou títulos para não criar cortes
  extras.
- `start_offset`, `end_offset` e `char_length` usam **pontos de código
  Unicode**, a mesma unidade de `length()` e `substr()` do SQLite. Assim,
  `substr(content_text, start_offset + 1, end_offset - start_offset)` devolve
  exatamente o `excerpt_text` gravado, inclusive com emojis.

## Escopo atual

Incluído: etapas 1 a 3 (projeto, importação e recortes manuais).

Fora desta entrega: geração por IA, quarentena, validação em painel dividido,
árvore de categorias, trilha de auditoria, trava de privacidade e exportação
(issues seguintes do MVP).

## Aceite manual

Além dos testes automatizados, o aceite final exige abrir o aplicativo, criar
um projeto sintético, importar `.txt` e `.docx`, ajustar recortes e reabrir o
arquivo `.dialogo.sqlite` para conferir a persistência.
