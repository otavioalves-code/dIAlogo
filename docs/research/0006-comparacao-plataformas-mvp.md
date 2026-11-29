# Pesquisa Técnica: Comparação de Plataformas para o MVP com Uso Local, Privacidade e SQLite em Arquivo

- **Ticket de referência:** [#6 — \[Research\] Comparação de Plataformas para o MVP com Uso Local, Privacidade e SQLite em Arquivo](https://github.com/otavioalves-code/dIAlogo/issues/6)
- **Mapa arquitetural:** [#1 — \[MAP\] dIAlogo — Especificação e Arquitetura do Protótipo Funcional (MVP)](https://github.com/otavioalves-code/dIAlogo/issues/1)
- **Documentos de domínio e contratos respeitados:** `GLOSSARY.md`, `docs/adr/0001-protagonismo-pesquisador-analise-indutiva.md`, `docs/adr/0002-rastreabilidade-e-interface-painel-dividido.md` e as decisões registradas nas Issues [#2](https://github.com/otavioalves-code/dIAlogo/issues/2), [#3](https://github.com/otavioalves-code/dIAlogo/issues/3), [#4](https://github.com/otavioalves-code/dIAlogo/issues/4) e [#5](https://github.com/otavioalves-code/dIAlogo/issues/5)

---

## 1. Pergunta Investigada, Síntese da Recomendação e Tradução de Termos

### Pergunta do Ticket

> *Qual plataforma de aplicação (ex.: aplicativo desktop com Electron ou Tauri, aplicação web local executada no navegador com servidor embutido, ou aplicativo nativo) melhor atende ao MVP do dIAlogo, considerando execução totalmente local sem dependência de nuvem, privacidade dos dados anonimizados, persistência em SQLite em arquivo único e o fluxo de trabalho em painel dividido?*

### Recomendação Clara

Para o primeiro protótipo funcional (MVP) distribuível do **dIAlogo**, recomenda-se construir um **aplicativo desktop com Electron** (executado 100% localmente, com isolamento de janela ativado e acesso direto ao arquivo `.dialogo.sqlite` pelo processo principal).

Em segundo lugar, caso reduzir ao máximo o tamanho do instalador e o consumo de memória RAM seja prioridade absoluta e a equipe já domine a linguagem **Rust**, a alternativa recomendada é **Tauri v2** (com comandos SQLite nativos em Rust).

**Por que não escolher as demais como entrega principal do MVP:**

- **Aplicação web local no navegador com servidor embutido** (ex.: servidor Python ou Node.js em `127.0.0.1` + navegador): funciona bem para testes rápidos de quem programa, mas traz atrito para estudantes da área da saúde (gerenciar servidor em segundo plano, risco de fechar a aba sem encerrar o programa, múltiplas abas abertas e exposição de uma porta HTTP local para outras abas do mesmo navegador). Além disso, se rodar 100% no navegador sem servidor (via SQLite WebAssembly + OPFS), o banco fica escondido dentro da área privada do navegador, contrariando a exigência prática de ter o arquivo `.dialogo.sqlite` visível na pasta do pesquisador.
- **Aplicativo nativo puro** (como WinUI 3 exclusivo para Windows, SwiftUI exclusivo para macOS, ou toolkits como Qt/PySide6 e Tkinter): prende o projeto a um único sistema operacional ou exige refazer do zero, fora da tecnologia web, toda a interação rica da tela dividida já desenhada em HTML na [Issue #4](https://github.com/otavioalves-code/dIAlogo/issues/4) (grifos coloridos com traço tracejado ou cheio, seleção literal de trechos, ajuste arrastando as pontas do grifo e gaveta sobreposta).

### Tradução de Termos Técnicos para Estudantes da Área da Saúde

- **Plataforma de aplicação:** o "formato" em que o programa é construído e entregue (um programa instalável de computador, uma página aberta no navegador ou um aplicativo feito especificamente para Windows/Mac).
- **Aplicativo desktop (*desktop app*):** programa instalado no computador (Windows, macOS ou Linux) que abre em sua própria janela, sem precisar abrir o navegador nem digitar comandos.
- **Electron:** tecnologia que empacota um motor de navegador (**Chromium**) e um motor de execução local (**Node.js**) dentro do próprio aplicativo, permitindo usar telas feitas em HTML/CSS/JavaScript com acesso direto às pastas e ao SQLite do computador.
- **Tauri (v2):** tecnologia parecida na aparência com o Electron, mas que usa o navegador já embutido no sistema operacional (**WebView**, como o Edge WebView2 no Windows) junto com um núcleo em linguagem **Rust**, gerando instaladores bem menores.
- **WebView:** componente do próprio sistema operacional (Windows, macOS ou Linux) usado para mostrar uma tela feita em HTML dentro de uma janela de aplicativo comum.
- **Servidor local embutido (`127.0.0.1` / `localhost`):** um mini-programa que roda escondido no computador do pesquisador e "serve" as telas para o navegador padrão (Chrome, Edge, Firefox) sem usar internet; `127.0.0.1` é o endereço que aponta exclusivamente para a própria máquina.
- **SQLite WASM + OPFS:** versão do SQLite que roda dentro do navegador guardando dados em uma pasta oculta e isolada chamada *Origin Private File System* (OPFS), que não aparece diretamente como arquivo comum na pasta do usuário.
- **Isolamento de contexto (*Context Isolation* e *Sandbox*):** barreiras de segurança dentro do aplicativo que impedem que a camada visual da tela acesse diretamente pastas ou comandos do sistema operacional sem passar por uma lista fechada de permissões.
- **Assinatura digital de código (*Code Signing*):** "carimbo" criptográfico oficial aplicado ao instalador para que o Windows (SmartScreen) ou o macOS (Gatekeeper) e os antivírus reconheçam o programa como legítimo e não exibam alertas de arquivo suspeito.

---

## 2. Critérios do MVP que Balizam a Comparação

Conforme o [Map #1](https://github.com/otavioalves-code/dIAlogo/issues/1), as especificações já fechadas impõem cinco exigências concretas à escolha da plataforma:

1. **Execução totalmente local sem dependência de nuvem:** o aplicativo deve abrir materiais de pesquisa locais (`.txt` e `.docx`), rodar o alinhador determinístico local ([Issue #3](https://github.com/otavioalves-code/dIAlogo/issues/3)), gravar decisões localmente e gerar relatórios `.docx`, matrizes `.csv` e pacotes `.json` sem depender de servidor remoto do dIAlogo ([Issue #5](https://github.com/otavioalves-code/dIAlogo/issues/5)). Quando o pesquisador usar IA, a arquitetura deve aceitar tanto provedores configurados por ele quanto modelos locais *offline* no próprio computador.
2. **Privacidade dos dados anonimizados:** conforme o `AGENTS.md`, o projeto opera estritamente com dados fictícios ou previamente anonimizados. Ainda assim, a plataforma precisa evitar vazamento acidental em nuvem, exposição de dados em pastas de sincronização automática ou acesso indevido por outras páginas abertas no navegador, além de proteger o banco `.dialogo.sqlite` e seus arquivos temporários (`WAL` / *journal*) na máquina local ([Issue #2](https://github.com/otavioalves-code/dIAlogo/issues/2)).
3. **Persistência em SQLite em arquivo único (`.dialogo.sqlite`):** conforme a [Issue #2](https://github.com/otavioalves-code/dIAlogo/issues/2), o projeto usa arquivo único SQLite local com tabelas `STRICT`, `PRAGMA foreign_keys = ON;` por conexão, `PRAGMA journal_mode = WAL;`, transações ACID e *triggers* que garantem imutabilidade do texto original (`content_sha256`) e contenção estrita da `Unidade de Registro` dentro da `Unidade de Contexto`. O pesquisador precisa localizar esse arquivo na pasta escolhida para cópia de segurança.
4. **Fluxo de trabalho em painel dividido (*split-view*):** conforme o [ADR 0002](../../docs/adr/0002-rastreabilidade-e-interface-painel-dividido.md) e a [Issue #4](https://github.com/otavioalves-code/dIAlogo/issues/4), o MVP possui sete telas com fila guiada na tela de validação: texto à esquerda com grifos em oito cores por `Categoria`, diferença de traço (sublinhado tracejado para pendente e linha cheia para validado), reabertura de cartão ao clicar no grifo, edição do recorte **arrastando as pontas** ou **selecionando trecho novo com o mouse**, cartões de sugestão à direita, **gaveta sobreposta** da árvore `Categoria > Subcategoria > Código` com *drag-and-drop*, e **bandeja de atenção** para itens em quarentena.
5. **Público-alvo não programador:** estudantes e pesquisadores da área da saúde precisam instalar e abrir o aplicativo com simplicidade, sem configurar variáveis de ambiente, servidores ou comandos em terminal.

---

## 3. Análise Detalhada das Opções de Plataforma

### 3.1. Aplicativo Desktop com Electron

Segundo a documentação oficial do Electron ([Process Model](https://www.electronjs.org/docs/latest/tutorial/process-model)), a plataforma combina um **Main Process** (processo principal em **Node.js**, com acesso total ao sistema de arquivos e diálogos nativos do sistema operacional) e **Renderer Processes** (janelas baseadas em **Chromium** para a interface visual em HTML, CSS e JavaScript). Na configuração moderna recomendada ([Security](https://www.electronjs.org/docs/latest/tutorial/security); [Context Isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation)), a janela visual roda isolada (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`) e conversa com o núcleo Node.js apenas por funções específicas expostas via `contextBridge` em um script *preload*.

**Vantagens:**
- **Consistência absoluta do painel dividido:** como o próprio Chromium vai empacotado junto com o programa, grifos coloridos, sublinhados tracejados/cheios, seleção de texto por pontos de código Unicode (`Array.from`), gaveta sobreposta, contraste acessível e *drag-and-drop* comportam-se de modo idêntico no Windows, macOS e Linux, reaproveitando diretamente a base web do protótipo da Issue #4.
- **Execução local e privacidade sem porta de rede exposta:** o aplicativo abre diretamente arquivos `.dialogo.sqlite`, `.txt`, `.docx`, `.csv` e `.json` nas pastas escolhidas pelo pesquisador por meio de janelas nativas de seleção de arquivo, sem iniciar nenhum servidor HTTP local (`127.0.0.1`) que pudesse ser sondado por outras abas de navegador. Os *Fuses* de compilação (`@electron/fuses`) permitem ainda travar recursos de depuração no pacote final ([Security](https://www.electronjs.org/docs/latest/tutorial/security)).
- **Linguagem única do começo ao fim (TypeScript/JavaScript):** interface visual, alinhador determinístico da Issue #3, leitura/geração de `.docx` e persistência SQLite compartilham a mesma pilha, reduzindo o esforço de desenvolvimento do MVP.
- **SQLite em arquivo único:** nas versões atuais do Electron que embutem Node.js 22+ (como Electron 39+ com Node.js 22.20+), o módulo nativo `node:sqlite` (`DatabaseSync` / `Database`) já vem compilado dentro do próprio runtime, dispensando compilação C++ externa ([Node.js `node:sqlite`](https://nodejs.org/api/sqlite.html)); caso se prefira uma biblioteca madura como `better-sqlite3`, o Electron Forge recompila o módulo nativo automaticamente para a ABI correta do Electron ([Using Native Node Modules](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)).

**Limitações:**
- **Tamanho do instalador e consumo de memória RAM:** por embutir Chromium e Node.js completos, o pacote distribuído costuma ultrapassar 100–150 MB em disco e consumir mais memória RAM do que alternativas baseadas no WebView do sistema.
- **Atenção à estabilidade do `node:sqlite` vs. ABI de módulos nativos:** na documentação oficial do Node.js, `node:sqlite` está em estágio *Release Candidate* (`1.2`), enquanto bibliotecas externas em C++ (como `better-sqlite3`) dependem da ABI específica do Electron e precisam ser recompiladas com `@electron/rebuild` ou Electron Forge sempre que a versão do Electron muda ([Using Native Node Modules](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)). Além disso, binários `.node` não executam diretamente de dentro de arquivos `.asar` e devem ser desempacotados pelo empacotador.
- **Manutenção e assinatura digital:** como carrega uma cópia do Chromium, o projeto precisa atualizar o Electron periodicamente para incorporar correções de segurança e deve assinar digitalmente os instaladores para evitar bloqueios do Windows SmartScreen e macOS Gatekeeper ([Application Distribution](https://www.electronjs.org/docs/latest/tutorial/application-distribution)).

**Necessidades de instalação:**
- **Usuário final:** instala um único pacote (`.exe` no Windows, `.dmg` no macOS ou `.AppImage`/`.deb` no Linux). **Não precisa instalar navegador específico, WebView2, Python nem Node.js**, funcionando 100% *offline* após instalado.
- **Ambiente de desenvolvimento/build:** Node.js + ferramentas de empacotamento (Electron Forge ou Electron Builder); se usar módulo nativo C++ externo ao `node:sqlite`, exige ferramentas de compilação C/C++ da plataforma.

---

### 3.2. Aplicativo Desktop com Tauri (v2)

De acordo com a arquitetura oficial do Tauri v2 ([Tauri Architecture](https://v2.tauri.app/concept/architecture/)), o aplicativo separa um núcleo escrito em **Rust** (que acessa disco, banco de dados e janelas do sistema) da interface web exibida pelo **WebView nativo do sistema operacional**: **Microsoft Edge WebView2** no Windows, **WKWebView** no macOS e **WebKitGTK** no Linux. A comunicação entre tela e núcleo é controlada por arquivos declarativos de permissão chamados **Capabilities** ([Tauri Capabilities](https://v2.tauri.app/security/capabilities/)).

**Vantagens:**
- **Pacote muito leve e menor consumo de RAM:** ao não empacotar um Chromium inteiro, um aplicativo Tauri v2 parte de poucas centenas de kilobytes a poucos megabytes (mesmo incluindo o SQLite estático no binário Rust).
- **Segurança granular e execução local sem servidor HTTP:** nenhuma porta de rede local é aberta, e as janelas visuais só acessam comandos explicitamente autorizados nos arquivos em `src-tauri/capabilities/` ([Tauri Capabilities](https://v2.tauri.app/security/capabilities/)).
- **SQLite em arquivo único no disco:** o plugin oficial `tauri-plugin-sql` (com a *feature* `sqlite`, baseado em `sqlx`) ou comandos Rust diretos gravam o arquivo `.dialogo.sqlite` diretamente na pasta escolhida pelo pesquisador ([Tauri SQL Plugin](https://v2.tauri.app/plugin/sql/)).
- **Painel dividido em HTML/CSS/JS:** preserva a flexibilidade visual do protótipo web da Issue #4.

**Limitações:**
- **Duas linguagens e maior complexidade para o MVP:** exige desenvolver e manter código em **Rust** (para o backend local, alinhador ou manipulação de arquivos) e **TypeScript/JavaScript** (para a interface).
- **Cuidado específico com `tauri-plugin-sql` e `PRAGMA foreign_keys = ON;`:** o plugin oficial usa *pool* de conexões assíncronas via `sqlx` ([Tauri SQL Plugin](https://v2.tauri.app/plugin/sql/)). Como o SQLite desabilita chaves estrangeiras por padrão em cada nova conexão, rodar o `PRAGMA` apenas na migração inicial pode não garantir sua ativação em conexões recém-abertas do *pool* — exigindo configuração cuidadosa por conexão ou implementação direta de comandos Rust (por exemplo com `rusqlite`) para cumprir com segurança os *triggers* e transações da Issue #2.
- **Variações entre WebViews por sistema operacional:** embora no Windows o `WebView2` use Chromium moderno, no macOS (`WKWebView`) e especialmente no Linux (`WebKitGTK`, que varia conforme a distribuição) podem surgir diferenças sutis de CSS, seleção de texto e renderização.
- **Manipulação de `.docx`:** gerar relatórios Word formatados e ler `.docx` de entrada (Issues #1 e #5) tem bibliotecas muito mais maduras e simples em Python (`python-docx`) ou JavaScript/Node.js do que em Rust puro.

**Necessidades de instalação:**
- **Usuário final:** instalador `.msi` (via WiX Toolset) ou `-setup.exe` (via NSIS) no Windows ([Tauri Windows Installer](https://v2.tauri.app/distribute/windows-installer/)). No Windows 11 e Windows 10 atualizado, o **Microsoft Edge WebView2 Runtime** geralmente já está pré-instalado; em máquinas sem ele, o instalador padrão usa o *Evergreen Bootstrapper* (que baixa o runtime pela internet na instalação) ou exige embutir o instalador *offline* / *Fixed Version*, aumentando o tamanho do pacote ([Microsoft WebView2 Distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)). No Linux exige `webkit2gtk` instalado no sistema.
- **Ambiente de desenvolvimento/build:** Rust toolchain, Node.js, Microsoft C++ Build Tools e, para gerar `.msi` no Windows, o recurso opcional `VBSCRIPT` habilitado ([Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/); [Tauri Windows Installer](https://v2.tauri.app/distribute/windows-installer/)).

---

### 3.3. Aplicação Web Local no Navegador com Servidor Embutido

Neste modelo, um servidor local leve — por exemplo em **Python** (com o módulo padrão `sqlite3`, abrindo o navegador automaticamente via `webbrowser`, [Python `sqlite3`](https://docs.python.org/3/library/sqlite3.html); [Python `webbrowser`](https://docs.python.org/3/library/webbrowser.html)) ou em **Node.js** (com `node:sqlite` e `node:http`, [Node.js `node:sqlite`](https://nodejs.org/api/sqlite.html)) — escuta apenas na interface local `127.0.0.1` (*loopback*) e entrega a interface HTML/CSS/JS ao navegador padrão do computador.

**Distinção essencial (vs. aplicativo 100% no navegador sem servidor):** uma alternativa sem servidor seria rodar SQLite compilado em WebAssembly (**SQLite WASM**) gravando no **OPFS** (*Origin Private File System*) do navegador. Contudo, a documentação oficial do SQLite WASM registra limitações severas para o caso do dIAlogo ([SQLite WASM Persistence](https://sqlite.org/wasm/doc/trunk/persistence.md)):
1. O OPFS síncrono exige execução dentro de um **Web Worker**;
2. O modo `opfs` padrão exige cabeçalhos HTTP `Cross-Origin-Opener-Policy: same-origin` e `Cross-Origin-Embedder-Policy: require-corp`, enquanto o modo `opfs-sahpool` bloqueia exclusivamente o banco para uma única aba;
3. Os arquivos do OPFS ficam em uma pasta oculta gerenciada pelo navegador, sujeita a cotas e eventual descarte, **sem gerar um arquivo `.dialogo.sqlite` visível e copiável na pasta do pesquisador** (exigindo exportação/download manual para backup). Por isso, no navegador, apenas a variante **com servidor local embutido** atende ao contrato de arquivo único da Issue #2.

**Vantagens:**
- **Prototipagem muito rápida no desenvolvimento (especialmente em Python):** Python já inclui `sqlite3` na biblioteca padrão ([Python `sqlite3`](https://docs.python.org/3/library/sqlite3.html)), conta seus textos nativamente por pontos de código Unicode (casando 1:1 com o `length()` do SQLite na Issue #3) e possui ecossistema consolidado para `.docx`; em Node.js moderno, `node:sqlite` + **Single Executable Applications (`node:sea`)** também permitem empacotar em binário único sem addons C++ externos ([Node.js SEA](https://nodejs.org/api/single-executable-applications.html)).
- **Painel dividido com toda a expressividade da Web:** usa HTML/CSS/JS diretamente no navegador do usuário.
- **Pacote enxuto como código-fonte:** sem embutir motor de navegador.

**Limitações:**
- **Riscos de segurança por porta HTTP local e outras abas:** embora endereços `localhost` / `127.0.0.1` sejam tratados pelos navegadores como **contexto seguro** ([MDN Secure Contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)), qualquer servidor HTTP escutando em `127.0.0.1` fica acessível a requisições vindas de **outras abas abertas** no mesmo navegador. Isso exige implementar proteção contra CSRF, validação estrita do cabeçalho `Host`/`Origin` e token de sessão por inicialização. Além disso, a documentação oficial do Python adverte expressamente que `http.server` **não é recomendado para produção** por implementar apenas verificações básicas de segurança ([Python `http.server`](https://docs.python.org/3/library/http.server.html)).
- **Atrito de ciclo de vida para não programadores:** fechar a aba do navegador não encerra automaticamente o servidor em segundo plano (ou exige mecanismo de *heartbeat* para desligamento seguro); abrir duas abas pode criar disputa de fila guiada; e o navegador não entrega o caminho real do sistema de arquivos ao servidor ao usar um `<input type="file">`, dificultando escolher diretamente onde salvar o `.dialogo.sqlite` sem diálogo nativo auxiliar ou diretório fixo.
- **Empacotamento e falsos positivos de antivírus:** distribuir código Python solto obrigaria estudantes da saúde a instalar Python e rodar comandos no terminal. Empacotar com **PyInstaller** (`--onefile`) elimina a necessidade de Python instalado, mas a documentação oficial alerta que o PyInstaller **não é compilador cruzado** (exige gerar o pacote separadamente em Windows, macOS e Linux) e que seus executáveis frequentemente disparam **falsos positivos em softwares antivírus** se não forem assinados digitalmente ([PyInstaller Docs](https://pyinstaller.org/en/stable/)).

**Necessidades de instalação:**
- **Sem empacotamento (modo script):** requer Python 3 (em algumas distribuições Linux, pacotes separados para `sqlite3`/`tk`) ou Node.js instalados no computador + instalação de dependências + navegador moderno atualizado.
- **Empacotado (PyInstaller ou Node SEA):** dispensa Python/Node na máquina final, mas ainda depende do navegador já instalado no computador do usuário e de assinatura digital para evitar bloqueio por antivírus/SmartScreen.

---

### 3.4. Aplicativo Nativo (WinUI 3, SwiftUI, Qt/PySide6 ou Tkinter)

Nesta abordagem, tanto a lógica quanto a interface gráfica são construídas diretamente com os controles visuais nativos de um sistema operacional (como **WinUI 3** em C# para Windows ou **SwiftUI** para macOS) ou por meio de *toolkits* multiplataforma nativos (como **Qt for Python / PySide6** ou **Tkinter**).

**Vantagens:**
- **Desempenho, integração nativa e privacidade sem camada web:** consumo enxuto de memória em WinUI 3/SwiftUI, diálogos nativos de arquivo, ausência de servidor HTTP local e acesso direto ao SQLite (`Microsoft.Data.Sqlite` no .NET, [Microsoft Learn SQLite](https://learn.microsoft.com/en-us/dotnet/standard/data/sqlite/); `QSqlDatabase` com driver `QSQLITE` no Qt, [PySide6 `QSqlDatabase`](https://doc.qt.io/qtforpython-6/PySide6/QtSql/QSqlDatabase.html); `sqlite3` no Python/Tkinter).
- **Controles básicos de painel dividido existem na biblioteca:** `QSplitter` no Qt ([PySide6 `QSplitter`](https://doc.qt.io/qtforpython-6/PySide6/QtWidgets/QSplitter.html)), `NavigationSplitView`/`HSplitView` no SwiftUI ([SwiftUI `NavigationSplitView`](https://developer.apple.com/documentation/swiftui/navigationsplitview)) e `ttk.PanedWindow` no Tkinter ([Python `tkinter.ttk`](https://docs.python.org/3/library/tkinter.ttk.html)).

**Limitações:**
- **Fragmentação por sistema operacional (WinUI 3 e SwiftUI):** segundo a documentação oficial da Microsoft e da Apple, o **WinUI 3** é exclusivo de Windows 10/11 ([WinUI 3](https://learn.microsoft.com/en-us/windows/apps/winui/winui3/)) e o **SwiftUI** é exclusivo dos sistemas Apple ([SwiftUI](https://developer.apple.com/documentation/swiftui/navigationsplitview)). Atender estudantes em Windows e macOS exigiria escrever e manter **dois aplicativos completamente diferentes**.
- **Alto custo para reproduzir a tela dividida interativa da Issue #4:** embora existam contêineres divididos básicos (`QSplitter`, `ttk.PanedWindow`), a tela de validação do **dIAlogo** exige grifos inline em oito cores diferenciando **traço tracejado vs. linha cheia**, clique direto no grifo para reabrir o cartão, **arraste das pontas do grifo** para ajustar recortes, gaveta sobreposta animada com *drag-and-drop* e acessibilidade de contraste AA. Implementar e depurar essas interações em widgets de texto ricos nativos (`QTextEdit`, `RichEditBox` ou `tk.Text`) custa muito mais esforço do que em HTML/CSS/DOM — além de inutilizar o protótipo já validado na Issue #4.
- **Licenciamento e distribuição multiplataforma (Qt / PySide6 / Tkinter):** no PySide6, a distribuição usa `pyside6-deploy` (via Nuitka) ou PyInstaller por sistema operacional ([PySide6](https://doc.qt.io/qtforpython-6/)), gera pacotes pesados (dezenas de megabytes), exige atenção aos termos da licença LGPL/GPL do Qt e, no Linux com Tkinter, pode depender de instalação separada de `python3-tk` ([Python `tkinter`](https://docs.python.org/3/library/tkinter.ttk.html)).

**Necessidades de instalação:**
- **WinUI 3:** Windows 10/11 + Windows App SDK Runtime (ou pacote *self-contained* maior); no desenvolvimento exige Visual Studio e cargas C++/.NET ([WinUI 3](https://learn.microsoft.com/en-us/windows/apps/winui/winui3/)).
- **SwiftUI:** exclusivo de macOS; exige Xcode para compilar e Developer ID da Apple para distribuição fora da App Store.
- **PySide6 / Tkinter:** requer empacotamento nativo por SO para usuários finais sem Python instalado.

---

## 4. Tabela Comparativa Consolidada

| Critério (Ticket #6) | Electron (Desktop) (**Recomendado**) | Tauri v2 (Desktop) (Alternativa enxuta) | Web Local com Servidor Embutido (Navegador) | Aplicativo Nativo (WinUI 3 / SwiftUI / Qt / Tkinter) |
| :--- | :--- | :--- | :--- | :--- |
| **Execução 100% local (sem nuvem)** | **Sim.** Roda totalmente *offline* em processo local; integra provedores de IA opcionais ou LLMs locais. | **Sim.** Roda totalmente *offline* em processo Rust local. | **Sim**, como processo em `127.0.0.1` + navegador local (mas requer gerenciar processo em segundo plano). | **Sim.** Execução local nativa sem dependência de nuvem. |
| **Privacidade e superfície de ataque local** | **Alta.** Sem servidor HTTP aberto para outras abas; `contextIsolation`, `sandbox` e *Fuses* isolam a janela visual. | **Muito alta.** Sem servidor HTTP aberto; *Capabilities* restringem cada comando por janela. | **Média.** Porta em `127.0.0.1` fica acessível a outras abas do navegador se não houver proteção CSRF / `Host` / token. | **Muito alta.** Sem servidor HTTP local nem navegador intermediário. |
| **SQLite em arquivo único (`.dialogo.sqlite`)** | **Direto na pasta do usuário.** Via `node:sqlite` (Node 22+) ou `better-sqlite3` recompilado; suporta `WAL` e `foreign_keys`. | **Direto na pasta do usuário.** Via Rust (`rusqlite`) ou `tauri-plugin-sql` (atenção ao `PRAGMA` por conexão no pool `sqlx`). | **Direto na pasta do usuário** (com servidor Python/Node). *(Já SQLite WASM+OPFS no navegador puro fica oculto e fere este critério.)* | **Direto na pasta do usuário.** Via driver nativo (`Microsoft.Data.Sqlite`, `QSQLITE` ou `sqlite3`). |
| **Painel dividido (`ADR 0002` / Issue #4)** | **Excelente e idêntico entre SOs.** Chromium embutido preserva exatamente o protótipo HTML, grifos e arraste de pontas. | **Muito bom**, usando WebView do SO (pequenas diferenças possíveis entre `WebView2`, `WKWebView` e `WebKitGTK`). | **Muito bom**, dependente do navegador instalado no computador do pesquisador. | **Custoso no MVP.** Exige reescrever grifos interativos, traço tracejado/cheio e gaveta fora do DOM web. |
| **Instalação para usuário final (saúde)** | **Simples (1 clique).** Instalador único traz tudo embutido; não exige navegador específico, Python ou Node.js. | **Simples**, com instalador muito leve; no Windows depende do `WebView2` (já presente no Win 11/10 recente ou baixado no setup). | **Maior atrito.** Script exige Python/Node + terminal; empacotado (PyInstaller) sofre com falsos positivos de antivírus. | **Variável.** WinUI 3 e SwiftUI excluem outros SOs; Qt/Tkinter exigem empacotador por SO. |
| **Esforço e risco técnico no MVP** | **Baixo/Moderado.** Pilha única JS/TS e bibliotecas maduras para `.docx` e `.csv`. Custo principal: tamanho (~100–150+ MB) e RAM. | **Moderado/Alto.** Exige Rust + JS/TS, build nativo por SO e cuidado com ecossistema `.docx` e *pool* SQL. | **Muito baixo em dev / Médio em distribuição.** Bom para protótipo de laboratório, frágil para entrega final a leigos. | **Alto.** Código duplicado por SO (WinUI/SwiftUI) ou alto esforço de UI customizada (Qt/Tkinter). |

---

## 5. Recomendação Final e Diretrizes de Adoção no MVP

### Decisão Recomendada

1. **Adotar Electron como plataforma do MVP distribuível do dIAlogo.** Ele resolve simultaneamente o perfil não programador do pesquisador (instalador único sem terminal), a consistência visual exata do painel dividido em Windows, macOS e Linux, a gravação direta do arquivo `.dialogo.sqlite` na pasta escolhida pelo usuário e o uso de uma única pilha (TypeScript/JavaScript) para interface, alinhador Unicode da Issue #3 e exportadores `.docx`/`.csv`/`.json` da Issue #5.
2. **Endurecimento obrigatório de segurança e privacidade no Electron:**
   - Manter `contextIsolation: true`, `nodeIntegration: false` e `sandbox: true` em todas as janelas ([Security](https://www.electronjs.org/docs/latest/tutorial/security));
   - Não carregar conteúdo web remoto arbitrário; servir ativos locais empacotados e expor apenas operações estritas via `contextBridge` (`preload`);
   - Executar todas as consultas SQLite, leitura de `.txt`/`.docx`, exportação e gravação em disco no processo principal (ou *Utility Process*), abrindo `.dialogo.sqlite` sempre com `PRAGMA foreign_keys = ON;` e `PRAGMA journal_mode = WAL;` (conforme Issue #2);
   - Usar diálogos nativos do sistema operacional para que o pesquisador escolha explicitamente onde guardar o arquivo `.dialogo.sqlite` (recomendando pasta local fora de sincronização automática em nuvem, conforme Issue #2) e usar `@electron/fuses` no pacote final.
3. **Escolha da biblioteca SQLite dentro do Electron:**
   - Avaliar na etapa de implementação entre `better-sqlite3` empacotado via Electron Forge / `@electron/rebuild` (API síncrona madura e amplamente testada com transações e *triggers*) ou o módulo embutido `node:sqlite` (disponível em versões do Electron que trazem Node.js 22+, observando seu estágio *Release Candidate* na documentação oficial do Node.js).
4. **Critério objetivo de revisão da escolha (quando considerar Tauri v2):**
   - Caso a equipe de desenvolvimento tenha fluência em Rust e queira priorizar instaladores muito menores (alguns megabytes) e menor uso de memória RAM, migrar a camada de casca desktop para **Tauri v2** aproveita quase integralmente a mesma interface web (HTML/CSS/JS), desde que se implemente o acesso SQLite e a manipulação de `.docx` diretamente em comandos Rust controlados por *Capabilities* (evitando depender de conexão em *pool* sem `PRAGMA foreign_keys = ON` garantido).

---

## 6. Limitações e Riscos desta Pesquisa

- Esta pesquisa compara as arquiteturas a partir de documentação oficial e dos contratos definidos nas Issues #1 a #5; **nenhum código de aplicativo ou teste de desempenho foi implementado** nesta etapa.
- O tamanho exato do instalador final (Electron vs. Tauri vs. PyInstaller) depende das bibliotecas escolhidas na implementação (por exemplo, inclusão de componentes de UI e exportadores `.docx`) e da estratégia de assinatura digital para Windows e macOS.
- A escolha de plataforma **não substitui** a regra permanente de usar apenas dados fictícios, sintéticos ou verdadeiramente anonimizados e de buscar orientação do professor sobre LGPD e ética em pesquisa caso haja qualquer necessidade futura envolvendo dados reais de saúde (`AGENTS.md`).

---

## 7. Referências e Fontes Primárias Verificadas

Todas as fontes abaixo foram consultadas diretamente em documentação oficial (acesso verificado em 29/11/2026):

1. **Electron — Process Model:** [https://www.electronjs.org/docs/latest/tutorial/process-model](https://www.electronjs.org/docs/latest/tutorial/process-model)
2. **Electron — Context Isolation:** [https://www.electronjs.org/docs/latest/tutorial/context-isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation)
3. **Electron — Security Recommendations:** [https://www.electronjs.org/docs/latest/tutorial/security](https://www.electronjs.org/docs/latest/tutorial/security)
4. **Electron — Using Native Node Modules:** [https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)
5. **Electron — Application Distribution:** [https://www.electronjs.org/docs/latest/tutorial/application-distribution](https://www.electronjs.org/docs/latest/tutorial/application-distribution)
6. **Tauri v2 — Architecture:** [https://v2.tauri.app/concept/architecture/](https://v2.tauri.app/concept/architecture/)
7. **Tauri v2 — Prerequisites:** [https://v2.tauri.app/start/prerequisites/](https://v2.tauri.app/start/prerequisites/)
8. **Tauri v2 — SQL Plugin (`tauri-plugin-sql`):** [https://v2.tauri.app/plugin/sql/](https://v2.tauri.app/plugin/sql/)
9. **Tauri v2 — Capabilities & Security:** [https://v2.tauri.app/security/capabilities/](https://v2.tauri.app/security/capabilities/)
10. **Tauri v2 — Windows Installer Distribution:** [https://v2.tauri.app/distribute/windows-installer/](https://v2.tauri.app/distribute/windows-installer/)
11. **Microsoft Learn — Distribution of an app and the WebView2 Runtime:** [https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)
12. **SQLite WASM — Persistent Storage Options (OPFS):** [https://sqlite.org/wasm/doc/trunk/persistence.md](https://sqlite.org/wasm/doc/trunk/persistence.md)
13. **Node.js — `node:sqlite` Built-in Module:** [https://nodejs.org/api/sqlite.html](https://nodejs.org/api/sqlite.html)
14. **Node.js — Single Executable Applications:** [https://nodejs.org/api/single-executable-applications.html](https://nodejs.org/api/single-executable-applications.html)
15. **MDN Web Docs — Secure Contexts (`localhost` / loopback):** [https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts)
16. **Python Standard Library — `sqlite3`:** [https://docs.python.org/3/library/sqlite3.html](https://docs.python.org/3/library/sqlite3.html)
17. **Python Standard Library — `http.server`:** [https://docs.python.org/3/library/http.server.html](https://docs.python.org/3/library/http.server.html)
18. **Python Standard Library — `webbrowser`:** [https://docs.python.org/3/library/webbrowser.html](https://docs.python.org/3/library/webbrowser.html)
19. **Python Standard Library — `tkinter.ttk` (`PanedWindow`):** [https://docs.python.org/3/library/tkinter.ttk.html](https://docs.python.org/3/library/tkinter.ttk.html)
20. **PyInstaller Official Documentation:** [https://pyinstaller.org/en/stable/](https://pyinstaller.org/en/stable/)
21. **Microsoft Learn — Windows App SDK / WinUI 3:** [https://learn.microsoft.com/en-us/windows/apps/winui/winui3/](https://learn.microsoft.com/en-us/windows/apps/winui/winui3/)
22. **Microsoft Learn — SQLite in .NET (`Microsoft.Data.Sqlite`):** [https://learn.microsoft.com/en-us/dotnet/standard/data/sqlite/](https://learn.microsoft.com/en-us/dotnet/standard/data/sqlite/)
23. **Qt for Python (PySide6) — `QSplitter` & `QSqlDatabase`:** [https://doc.qt.io/qtforpython-6/PySide6/QtWidgets/QSplitter.html](https://doc.qt.io/qtforpython-6/PySide6/QtWidgets/QSplitter.html) · [https://doc.qt.io/qtforpython-6/PySide6/QtSql/QSqlDatabase.html](https://doc.qt.io/qtforpython-6/PySide6/QtSql/QSqlDatabase.html)
24. **Apple Developer Documentation — `NavigationSplitView`:** [https://developer.apple.com/documentation/swiftui/navigationsplitview](https://developer.apple.com/documentation/swiftui/navigationsplitview)
