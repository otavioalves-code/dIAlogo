# dIAlogo

Aplicativo desktop local de apoio à Análise de Conteúdo segundo Laurence Bardin,
com protagonismo do pesquisador. O MVP cobre todas as **etapas 1 a 7** do fluxo:
criar/reabrir projeto, importar Material de Pesquisa, revisar a divisão inicial
em Unidades de Contexto, gerar sugestões com IA, conferir o resumo, validar
cada sugestão na fila guiada em painel dividido, reorganizar a árvore de
Categorias, Subcategorias e Códigos, executar a trava local de privacidade e
exportar os resultados científicos e portáteis.

> **Privacidade:** use somente dados fictícios, sintéticos ou anonimizados.
> O dIAlogo não anonimiza textos automaticamente e não envia dados para
> servidores próprios. Na geração por IA, ao provedor escolhido são enviados o
> **texto, o código e o título do material selecionado**, identificadores das
> Unidades de Contexto e os Códigos e Categorias de referência já existentes ou
> informados por você; o restante da análise fica no arquivo `.dialogo.sqlite`
> do pesquisador. A chave de API nunca é gravada no projeto nem no Git.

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
5. No painel **Gerar sugestões com IA (etapa 4)**, escolha o Material de
   Pesquisa, o provedor (OpenAI, Google Gemini, Anthropic ou modelo local
   compatível com OpenAI), o modelo e o tamanho do lote (1 a 5 Unidades de
   Contexto por chamada). O livro de códigos é opcional: os Códigos e Categorias
   já existentes no projeto entram no prompt, e listas digitadas na tela valem
   apenas para aquela geração, sem criar registros oficiais.
6. Informe a chave de API quando o provedor exigir. Se marcar **Guardar a chave
   criptografada neste computador**, ela fica no armazenamento seguro do sistema
   operacional (`safeStorage` do Electron), fora do projeto e do Git, e nunca
   volta para a tela. Um modelo local não precisa de chave.
7. Clique em **Gerar sugestões**. A IA devolve apenas citações, Códigos,
   Categorias e justificativas; o aplicativo confere localmente cada citação no
   texto original e calcula as posições. Trechos que não aparecem literalmente
   (paráfrases, ambiguidades ou respostas fora do contrato) vão para a lista de
   **trechos em atenção**, em vez de serem gravados como sugestão.
8. Ao final, o **Resumo da geração (etapa 5a)** mostra quantos contextos foram
   analisados, quantas sugestões de código aguardam revisão e quantos trechos
   estão em atenção. As ações **Começar validação**, **Ver os contextos antes** e
   **Revisar trecho em atenção** levam ao próximo passo.
9. **Começar validação** abre a **fila guiada (etapa 5b)** em painel dividido. À
   esquerda fica o texto do material, com uma Unidade de Contexto em foco, as
   anteriores visíveis e as seguintes atenuadas; à direita ficam os cartões da
   unidade em foco. O topo mostra `Unidade de Contexto X de Y`, o placar de
   decisões e os botões **Anterior** e **Concluir e ir para o próximo contexto**.
   Nada avança sozinho.
10. Cada grifo usa a cor fixa da Categoria, e a legenda fica sempre visível.
    Traço tracejado = sugestão pendente; traço contínuo = validada; sem grifo =
    rejeitada. Clique em um grifo para reabrir o cartão correspondente. Se houver
    mais de 8 Categorias, a tela avisa que algumas cores se repetem e que o nome
    na legenda e a descrição acessível também identificam o grifo.
11. Nos cartões, use **Aceitar**, **Editar** ou **Rejeitar**. **Aceitar** grava a
    Unidade de Registro como validada, cria ou reutiliza Código, Categoria e
    Subcategoria (máximo 2 níveis) e registra a decisão. **Editar** permite
    renomear o Código, trocar ou criar a Categoria/Subcategoria e redefinir o
    trecho arrastando as pontas do grifo ou selecionando outro trecho com o
    mouse; recortes que ultrapassam a Unidade de Contexto são bloqueados com uma
    explicação em linguagem simples. **Rejeitar** remove o grifo e não cria
    vínculo com Código. Toda decisão fica na trilha de auditoria do
    `.dialogo.sqlite`.
12. Para codificar algo que a IA não sugeriu, use **+ Codificar manualmente
    este contexto**: selecione com o mouse um trecho dentro da Unidade de
    Contexto em foco (recortes que saem dela são bloqueados), informe o Código e,
    se quiser, a Categoria/Subcategoria. O trecho é salvo já validado, ligado ao
    Código e registrado na trilha de auditoria. Categorias novas recebem a
    próxima cor livre da paleta, a mesma regra usada pela gaveta.
13. **Abrir árvore de categorias** mostra a **Gaveta da árvore** ao lado da fila,
    sem perder a Unidade de Contexto em revisão. Nela é possível buscar pelo
    nome, criar **+ Nova categoria**, **+ Nova subcategoria** (no máximo dois
    níveis) ou **+ Novo código a priori**, e usar **Usar esta categoria** para
    preencher o cartão ou o formulário manual. Cada criação aparece na trilha de
    auditoria com o nome e o nível do item. **Fechar (Esc)** recolhe a gaveta.
14. A **árvore de categorias (etapa 6)** fica sempre visível no projeto e mostra
    **Categoria > Subcategoria > Código**, com no máximo dois níveis de Categoria.
    Códigos ainda sem Categoria aparecem em uma lista própria, e as contagens
    consideram somente Unidades de Registro validadas. Clique em qualquer nó para
    ver os trechos literais que o sustentam, a Unidade de Contexto de origem e o
    botão **Abrir no texto**, que reabre o grifo correspondente na leitura.
    Arraste um Código para outra Categoria, Subcategoria ou para “Sem categoria”,
    arraste uma Subcategoria para outra Categoria principal, ou use **Mover
    para…**. **Renomear Código** preserva os vínculos e **Fundir Código** transfere
    os trechos para o destino em uma única transação, sem duplicar vínculos.
    Renomeações e movimentações também ficam na trilha de auditoria.
15. A tela **Exportar (etapa 7)** permite exportar a qualquer momento como
    fotografia do estado atual, exibindo antes as contagens explícitas de
    trechos pendentes de decisão, itens na Bandeja de Atenção e vínculos
    validados. A **trava local de privacidade** permite cadastrar termos
    proibidos (um por linha, preservando vírgulas em nomes como `Silva, Maria`)
    e varre **todo o projeto** (materiais, objetivo, notas, sugestões, Bandeja
    de Atenção, Códigos, Categorias e trilha de auditoria) antes de gerar
    qualquer arquivo, sem enviar dados para fora. Para remover a trava, apague
    os termos e clique em **Salvar termos proibidos** (limpar a caixa sem salvar
    mantém a lista salva). Quando aprovada, a exportação grava na pasta escolhida:
    - `dialogo-relatorio-pesquisa.docx`: 4 seções fixas (Identificação com
      `SHA-256` e versão do app; Como a análise foi feita com tamanho dos lotes,
      total de sugestões, placar e aviso de protagonismo do pesquisador;
      Resultados `Categoria > Subcategoria > Código` calculados apenas sobre
      vínculos validados; Citações agrupadas por categoria com trecho em
      destaque, Unidade de Contexto completa e identificador `E01 · CU-003`,
      omitindo pendentes, rejeitados e quarentena).
    - `dialogo-anexo-auditoria.docx`: tabela cronológica de decisões (proposta,
      justificativa, decisão e alterações nas edições) e registro completo da
      Bandeja de Atenção com seus desfechos.
    - `dialogo-matriz-codificacao.csv` e `dialogo-frequencias.csv`: RFC 4180,
      separador `;`, UTF-8 com BOM (`start_offset`/`end_offset` locais e
      frequências exatas).
    - `dialogo-projeto.json`: RFC 8259, UTF-8 sem BOM, com entidades, hierarquia
      e vínculos estáveis.

Os quatro provedores usam **Structured Outputs** com o mesmo contrato JSON
Schema Draft 2020-12 portátil. O texto do material é escapado dentro de tags XML
com sufixo aleatório por chamada, e o prompt trata todo o conteúdo como dado de
pesquisa, nunca como instrução.

Para testar a interface sem rede nem chave, inicie com o simulador determinístico:

```powershell
$env:DIALOGO_AI_SIMULATOR = "1"
npm start
Remove-Item Env:DIALOGO_AI_SIMULATOR
```

O simulador produz respostas previsíveis para o material sintético
`E01_SINTETICO` (2 sugestões e 1 trecho em atenção) e é o mesmo usado nos testes.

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
exigem credenciais de IA: a geração é exercitada com o simulador determinístico
e com clientes roteirizados, sem chamadas de rede. O cenário de geração da suíte
ponta a ponta roda o Electron com `DIALOGO_AI_SIMULATOR=1` em um diretório de
dados isolado.

> Observação de ambiente: se a variável `ELECTRON_RUN_AS_NODE` estiver definida
> no terminal, o Electron inicia como Node puro e a janela não abre. Remova-a
> (`Remove-Item Env:ELECTRON_RUN_AS_NODE` no PowerShell) antes de `npm start`.
> A suíte ponta a ponta remove essa variável automaticamente do processo filho.

## Arquitetura

```text
src/
  core/       regras de negócio, SQLite, normalização, .docx e segmentação
              pipeline de IA (prompt, schema, alinhador, geração e simulador)
  main/       processo principal do Electron, canais IPC e chave segura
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
- A geração por IA trabalha em lotes de 1 a 5 Unidades de Contexto e segue três
  camadas: prompt Bardin com dados isolados, contrato JSON Schema validado e
  alinhador determinístico. O alinhador aceita `EXACT_MATCH`,
  `EXACT_MATCH_DISAMBIGUATED` e `NORMALIZED_RECONSTRUCTED` (somente diferenças
  tipográficas, com similaridade Sørensen-Dice de pelo menos 0,92); o restante
  vai para quarentena. Uma resposta problemática recebe no máximo uma tentativa
  de reparo antes de ser retida.
- Sugestões alinhadas viram `registration_units` com `created_by = 'ia'` e
  `review_status = 'pendente_ia'`, ligadas a `ai_suggestions` com
  `decision_status = 'pendente'`. Nada é aceito automaticamente. Ao gerar de
  novo, é possível substituir apenas os itens pendentes, preservando os já
  validados.
- A fila guiada (etapa 5b) fica em `src/core/validation.ts` e devolve uma visão
  completa da validação ao renderer. Ela monta a fila apenas com Unidades de
  Contexto que têm sugestão, mantém uma cor estável por Categoria raiz e limita a
  paleta a 8 cores com aviso e legenda. Aceitar grava `review_status =
  'validada'` e `unit_codes` com origem `ia_aceita`; editar grava `ia_editada` e o
  estado antes/depois; rejeitar remove vínculos e marca `rejeitada`. Os *triggers*
  do SQLite bloqueiam recortes fora da Unidade de Contexto e vínculo com Código
  em Unidade não validada.
- A árvore de categorias (etapa 6) fica em `src/core/category-tree.ts` e também
  passa por `DialogoProject`. Ela monta Categoria > Subcategoria > Código,
  separa Códigos sem categoria, conta apenas Unidades de Registro validadas e
  fornece os trechos com posições para abrir o grifo. Mover, renomear e fundir
  usam transações do SQLite; o schema limita as Categorias a dois níveis e a
  fusão preserva os vínculos sem duplicar pares `(unidade, código)`.
- As preferências de IA ficam no diretório de dados do aplicativo. A chave é
  criptografada com `safeStorage`; quando o sistema não oferece armazenamento
  seguro, ela pode ser usada apenas naquela geração, sem ser guardada.
- A exportação e a trava de privacidade (etapa 7) ficam em `src/core/privacy.ts`,
  `src/core/export-data.ts`, `src/core/export-docx.ts` e `src/core/export.ts`,
  orquestradas por `DialogoProject`. A trava verifica localmente todas as
  entidades do projeto antes de gravar qualquer arquivo em disco.

## Escopo atual

Incluído: etapas 1 a 7 (projeto, importação, recortes manuais, geração de
sugestões com IA, quarentena, resumo da geração, fila guiada de validação com
persistência, árvore de categorias com inspeção de trechos, movimentação,
renomeação e fusão de Códigos, codificação manual direta, Gaveta da árvore,
Bandeja de Atenção, Trilha de Auditoria, trava local de privacidade em todo o
projeto e exportação em `.docx`, `.csv` e `.json` — issue #15).

Limitação conhecida (issue #12): a fila guiada só lista Unidades de Contexto que
têm sugestão da IA ou codificação manual já gravada. Uma Unidade de Contexto que
a IA ignorou por completo não aparece na fila, então o botão
`+ Codificar manualmente este contexto` não a alcança. Fica como melhoria futura.

Limitação conhecida (issue #12): as cores das Categorias propostas pela IA e
ainda pendentes seguem a ordem em que aparecem. Se você rejeitar todas as
sugestões de uma Categoria proposta, ou editar a sugestão mais antiga de uma
Categoria proposta para outra Categoria, as pendentes podem mudar de cor durante
a revisão (as que vêm depois sobem uma posição ou trocam de lugar). Rejeitar só
parte das sugestões não muda cores. Categorias já aceitas ou criadas mantêm a cor gravada.

## Aceite manual

Além dos testes automatizados, o aceite final exige abrir o aplicativo, criar
um projeto sintético, importar `.txt` e `.docx`, ajustar recortes, gerar
sugestões com o simulador (ou um provedor real, se houver chave), conferir o
resumo 5a e a lista de trechos em atenção, percorrer a fila guiada aceitando,
editando e rejeitando sugestões, codificar manualmente um trecho, criar e usar
Categorias e Códigos pela Gaveta da árvore, reabrir um cartão pelo grifo, abrir a árvore de
categorias, inspecionar trechos, arrastar ou mover um Código, renomear e fundir
Códigos e reabrir o arquivo `.dialogo.sqlite` para conferir decisões, vínculos e
auditoria. Na etapa 7, conferir as contagens de pendências, testar o bloqueio da
trava local de privacidade com um termo presente no projeto, limpar o termo,
exportar para uma pasta e abrir os cinco arquivos gerados (`.docx` no Word ou
LibreOffice, `.csv` no Excel em português e `.json` em editor UTF-8).
