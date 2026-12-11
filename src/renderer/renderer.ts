import type {
  AiCodebook,
  AiProviderKind,
  AiSettingsView,
  ContextUnitView,
  DialogoBridge,
  GenerateSuggestionsRequest,
  GenerationProgress,
  GenerationSummary,
  MaterialSummary,
  QuarantineEntryView,
  Result,
  SaveAiSettingsRequest,
  WorkspaceState,
} from '../core/types';
import { countCodePoints } from '../core/text-offsets';
import {
  AI_PROVIDER_DEFAULTS,
  AI_PROVIDER_KINDS,
  AI_PROVIDER_LABELS,
} from '../core/ai-catalog';

declare global {
  interface Window {
    dialogo?: DialogoBridge;
  }
}

let api: DialogoBridge;
let currentMaterialId: string | null = null;
let currentMaterial: MaterialSummary | null = null;
let pendingSplitOffset: number | null = null;
let lastMaterials: MaterialSummary[] = [];
let generationMaterialId: string | null = null;
let generationRunning = false;
let hasStoredKey = false;
let simulatorMode = false;

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Elemento da interface não encontrado: ${id}`);
  }
  return node as T;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function showError(target: HTMLElement, error: unknown): void {
  setMessage(target, messageOf(error), 'error');
}

async function unwrap<T>(promise: Promise<Result<T>>): Promise<T> {
  const result = await promise;
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.value;
}

function setMessage(
  target: HTMLElement,
  text: string,
  kind: 'info' | 'error' | 'success' | null,
): void {
  target.textContent = text;
  if (!text) {
    target.removeAttribute('data-kind');
    return;
  }
  target.setAttribute('data-kind', kind ?? 'info');
}

function splitList(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function showWelcome(): void {
  element('welcome-screen').hidden = false;
  element('workspace-screen').hidden = true;
  element('project-chip').hidden = true;
}

function applyWorkspace(state: WorkspaceState): void {
  element('welcome-screen').hidden = true;
  element('workspace-screen').hidden = false;
  element('project-chip').hidden = false;

  element('project-title-chip').textContent = state.project.title;
  element('project-path-chip').textContent = state.project.filePath;
  element('summary-title').textContent = state.project.title;
  element('summary-path').textContent = state.project.filePath;
  element('summary-objective').textContent = state.project.researchObjective
    ? `Objetivo: ${state.project.researchObjective}`
    : 'Objetivo não informado.';
  element('summary-notes').textContent = state.project.methodologyNotes
    ? `Notas metodológicas: ${state.project.methodologyNotes}`
    : 'Sem notas metodológicas.';

  const ack = element<HTMLInputElement>('anonymization-ack');
  ack.checked = false;
  element<HTMLButtonElement>('import-material').disabled = true;

  element<HTMLInputElement>('question-markers').value =
    state.defaultMarkers.question.join(', ');
  element<HTMLInputElement>('answer-markers').value =
    state.defaultMarkers.answer.join(', ');

  renderMaterials(state.materials);
  element('context-panel').hidden = true;
  element('context-units').replaceChildren();
  currentMaterialId = null;
  currentMaterial = null;
  pendingSplitOffset = null;
  updateSelectionState();
  setMessage(element('import-message'), '', null);
  setMessage(element('materials-message'), '', null);
  setMessage(element('ai-message'), '', null);
  setMessage(element('summary-message'), '', null);
  element('generation-summary-panel').hidden = true;
  element('quarantine-box').hidden = true;
  element('quarantine-list').replaceChildren();
  element('ai-progress-wrap').hidden = true;
  element('replace-pending-wrap').hidden = true;
  element<HTMLInputElement>('replace-pending').checked = false;
  lastMaterials = state.materials;
  populateGenerationMaterials(state.materials, state.materials[0]?.id ?? null);
  void refreshAiSettings();
  void refreshPendingGeneration();
  void refreshNextCode();
}

function renderMaterials(materials: MaterialSummary[]): void {
  const body = element<HTMLTableSectionElement>('materials-body');
  body.replaceChildren();
  element('materials-empty').hidden = materials.length > 0;

  for (const material of materials) {
    const row = document.createElement('tr');
    row.setAttribute('data-testid', 'material-row');
    row.dataset.externalCode = material.externalCode;

    const codeCell = document.createElement('td');
    const code = document.createElement('strong');
    code.textContent = material.externalCode;
    code.setAttribute('data-testid', `material-code-${material.externalCode}`);
    codeCell.append(code);

    const titleCell = document.createElement('td');
    titleCell.textContent = material.title;

    const lengthCell = document.createElement('td');
    lengthCell.textContent = String(material.charLength);

    const shaCell = document.createElement('td');
    const sha = document.createElement('code');
    sha.className = 'sha';
    sha.textContent = material.contentSha256;
    sha.setAttribute('data-testid', `material-sha-${material.externalCode}`);
    shaCell.append(sha);

    const unitCell = document.createElement('td');
    unitCell.textContent = String(material.contextUnitCount);

    const actionCell = document.createElement('td');
    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.className = 'secondary';
    editButton.textContent = 'Editar recortes';
    editButton.setAttribute('data-testid', `edit-units-${material.externalCode}`);
    editButton.addEventListener('click', () => {
      void loadContext(material);
    });
    actionCell.append(editButton);

    row.append(codeCell, titleCell, lengthCell, shaCell, unitCell, actionCell);
    body.append(row);
  }
}

async function refreshNextCode(): Promise<void> {
  try {
    const code = await unwrap(api.nextExternalCode());
    element<HTMLInputElement>('material-code').value = code;
  } catch {
    // Sem projeto aberto ou limite de códigos: a importação ainda valida o código digitado.
  }
}

async function refreshMaterials(preferredId?: string | null): Promise<void> {
  const state = await unwrap(api.getWorkspace());
  if (!state) {
    return;
  }
  lastMaterials = state.materials;
  renderMaterials(state.materials);
  const selected =
    preferredId && state.materials.some((material) => material.id === preferredId)
      ? preferredId
      : generationMaterialId;
  populateGenerationMaterials(state.materials, selected);
  await refreshPendingGeneration();
}

function populateGenerationMaterials(
  materials: MaterialSummary[],
  preferredId: string | null,
): void {
  const select = element<HTMLSelectElement>('generation-material');
  select.replaceChildren();

  if (materials.length === 0) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Nenhum material importado ainda';
    select.append(option);
    select.disabled = true;
    generationMaterialId = null;
    element<HTMLButtonElement>('generate-suggestions').disabled = true;
    element('ai-pending').textContent = '';
    element('replace-pending-wrap').hidden = true;
    return;
  }

  select.disabled = false;
  element<HTMLButtonElement>('generate-suggestions').disabled = generationRunning;
  for (const material of materials) {
    const option = document.createElement('option');
    option.value = material.id;
    option.textContent = `${material.externalCode} — ${material.title}`;
    select.append(option);
  }
  const chosen = materials.find((material) => material.id === preferredId) ??
    materials.find((material) => material.id === generationMaterialId) ??
    materials[0];
  if (chosen) {
    select.value = chosen.id;
    generationMaterialId = chosen.id;
  }
}

function selectedGenerationMaterial(): MaterialSummary | null {
  return (
    lastMaterials.find((material) => material.id === generationMaterialId) ??
    null
  );
}

async function refreshPendingGeneration(): Promise<void> {
  const materialId = generationMaterialId;
  markReplacementCheckbox(false);
  if (!materialId) {
    element('ai-pending').textContent = '';
    return;
  }
  try {
    const pending = await unwrap(api.getPendingGeneration(materialId));
    if (generationMaterialId !== materialId) {
      return;
    }
    if (pending.suggestions > 0 || pending.quarantine > 0) {
      element('ai-pending').textContent =
        `Pendentes neste material: ${pending.suggestions} sugestão(ões) de código e ${pending.quarantine} trecho(s) em atenção.`;
      element('replace-pending-wrap').hidden = false;
    } else {
      element('ai-pending').textContent =
        'Nenhuma sugestão pendente neste material.';
      element('replace-pending-wrap').hidden = true;
    }
  } catch (error) {
    element('ai-pending').textContent = messageOf(error);
  }
}

function markReplacementCheckbox(checked: boolean): void {
  element<HTMLInputElement>('replace-pending').checked = checked;
}

function updateClearKeyState(): void {
  element<HTMLButtonElement>('clear-ai-key').disabled = !hasStoredKey;
}

function applyAiSettings(settings: AiSettingsView): void {
  hasStoredKey = settings.hasStoredKey;
  simulatorMode = settings.simulator;
  element<HTMLSelectElement>('ai-provider').value = settings.provider;
  element<HTMLInputElement>('ai-model').value = settings.model;
  element<HTMLInputElement>('ai-base-url').value = settings.baseUrl;
  element<HTMLInputElement>('ai-remember-key').checked = settings.hasStoredKey;
  updateClearKeyState();
  const parts: string[] = [];
  if (settings.warning) {
    parts.push(settings.warning);
  }
  if (settings.hasStoredKey) {
    parts.push(
      'Há uma chave guardada de forma criptografada neste computador para este provedor. Deixe o campo em branco para usá-la.',
    );
  }
  if (settings.encryptionAvailable && !settings.simulator) {
    parts.push(
      'A chave fica fora do projeto e do Git; ela nunca é devolvida à tela.',
    );
  }
  element('ai-settings-message').textContent = parts.join(' ');
}

async function refreshAiSettings(): Promise<void> {
  try {
    const settings = await unwrap(api.getAiSettings());
    applyAiSettings(settings);
  } catch (error) {
    element('ai-settings-message').textContent = messageOf(error);
  }
}

function applyProviderDefaults(provider: AiProviderKind): void {
  const defaults = AI_PROVIDER_DEFAULTS[provider];
  element<HTMLInputElement>('ai-model').value = defaults.model;
  element<HTMLInputElement>('ai-base-url').value = defaults.baseUrl;
}

function codebookFromForm(): AiCodebook | undefined {
  const codes = splitList(element<HTMLTextAreaElement>('ai-codes').value);
  const categories = splitList(
    element<HTMLTextAreaElement>('ai-categories').value,
  );
  if (codes.length === 0 && categories.length === 0) {
    return undefined;
  }
  return { codes, categories };
}

function settingsRequestFromForm(): SaveAiSettingsRequest {
  return {
    provider: element<HTMLSelectElement>('ai-provider').value as AiProviderKind,
    model: element<HTMLInputElement>('ai-model').value,
    baseUrl: element<HTMLInputElement>('ai-base-url').value,
    apiKey: element<HTMLInputElement>('ai-api-key').value,
    rememberApiKey: element<HTMLInputElement>('ai-remember-key').checked,
  };
}

async function saveSettingsFromForm(showMessage: boolean): Promise<{
  settings: AiSettingsView;
  keyOnlyThisGeneration: boolean;
}> {
  const request = settingsRequestFromForm();
  const typedKey = request.apiKey?.trim() ?? '';
  let effectiveRequest = request;
  let keyOnlyThisGeneration = false;

  if (
    request.rememberApiKey &&
    typedKey &&
    request.provider !== 'local' &&
    !simulatorMode
  ) {
    const keySettings = await unwrap(api.getAiSettings(request.provider));
    if (!keySettings.encryptionAvailable) {
      keyOnlyThisGeneration = true;
      effectiveRequest = {
        provider: request.provider,
        model: request.model,
        baseUrl: request.baseUrl,
        rememberApiKey: false,
      };
    }
  }

  const settings = await unwrap(api.saveAiSettings(effectiveRequest));
  if (request.rememberApiKey && typedKey && !keyOnlyThisGeneration) {
    element<HTMLInputElement>('ai-api-key').value = '';
  }
  applyAiSettings(settings);
  if (showMessage) {
    setMessage(
      element('ai-settings-message'),
      keyOnlyThisGeneration
        ? 'Configuração salva neste computador. A chave não foi guardada porque o armazenamento seguro não está disponível; ela pode ser usada apenas em uma geração com a chave digitada.'
        : request.rememberApiKey && typedKey
          ? 'Configuração salva. A chave foi guardada de forma criptografada neste computador.'
          : 'Configuração salva neste computador.',
      'success',
    );
  }
  return { settings, keyOnlyThisGeneration };
}

function handleProviderChange(): void {
  const provider = element<HTMLSelectElement>('ai-provider').value as AiProviderKind;
  applyProviderDefaults(provider);
  element<HTMLInputElement>('ai-api-key').value = '';
  hasStoredKey = false;
  updateClearKeyState();
  setMessage(element('ai-settings-message'), '', null);
  void refreshStoredKeyState(provider);
}

async function handleClearAiKey(): Promise<void> {
  const provider = element<HTMLSelectElement>('ai-provider').value as AiProviderKind;
  try {
    const settings = await unwrap(api.clearAiKey(provider));
    // Não chamar applyAiSettings: apenas remover a chave guardada não pode
    // sobrescrever provedor, modelo, endereço ou outras edições ainda não salvas.
    hasStoredKey = settings.hasStoredKey;
    updateClearKeyState();
    setMessage(
      element('ai-settings-message'),
      'Chave guardada removida deste computador para este provedor.',
      'success',
    );
  } catch (error) {
    showError(element('ai-settings-message'), error);
  }
}

async function refreshStoredKeyState(provider: AiProviderKind): Promise<void> {
  try {
    const settings = await unwrap(api.getAiSettings(provider));
    const currentlySelected = element<HTMLSelectElement>('ai-provider').value;
    if (currentlySelected !== provider) {
      return;
    }
    hasStoredKey = settings.hasStoredKey;
    element<HTMLInputElement>('ai-remember-key').checked = settings.hasStoredKey;
    updateClearKeyState();
    if (settings.hasStoredKey) {
      element('ai-settings-message').textContent =
        'Há uma chave guardada para este provedor. Deixe o campo em branco para usá-la.';
    }
  } catch {
    // A configuração ainda será validada ao salvar ou gerar.
  }
}

function providerLabel(provider: AiProviderKind): string {
  return AI_PROVIDER_LABELS[provider] ?? provider;
}

async function handleSaveAiSettings(): Promise<void> {
  setMessage(element('ai-settings-message'), 'Salvando a configuração…', 'info');
  try {
    await saveSettingsFromForm(true);
  } catch (error) {
    showError(element('ai-settings-message'), error);
  }
}

function setGenerationBusy(busy: boolean): void {
  generationRunning = busy;
  element<HTMLButtonElement>('generate-suggestions').disabled =
    busy || lastMaterials.length === 0;
  element<HTMLButtonElement>('save-ai-settings').disabled = busy;
}

function updateProgress(progress: GenerationProgress): void {
  const wrapper = element('ai-progress-wrap');
  wrapper.hidden = false;
  const bar = element<HTMLProgressElement>('ai-progress-bar');
  bar.max = Math.max(progress.batchCount, 1);
  bar.value = progress.batchesCompleted;
  const counts =
    progress.phase === 'preparing'
      ? ''
      : ` ${progress.contextsAnalyzed} contexto(s) analisado(s), ${progress.suggestionsCount} sugestão(ões) e ${progress.quarantineCount} trecho(s) em atenção.`;
  element('ai-progress-text').textContent = `${progress.message}${counts}`;
}

function handleGenerationProgress(progress: GenerationProgress): void {
  updateProgress(progress);
}

async function handleGenerateSuggestions(): Promise<void> {
  if (generationRunning) {
    return;
  }
  const materialId = generationMaterialId;
  if (!materialId) {
    setMessage(
      element('ai-message'),
      'Importe um Material de Pesquisa antes de gerar sugestões.',
      'error',
    );
    return;
  }

  const provider = element<HTMLSelectElement>('ai-provider').value as AiProviderKind;
  const typedKey = element<HTMLInputElement>('ai-api-key').value.trim();
  const remember = element<HTMLInputElement>('ai-remember-key').checked;

  let providerHasStoredKey = hasStoredKey;
  if (!simulatorMode && provider !== 'local' && !typedKey) {
    try {
      const keySettings = await unwrap(api.getAiSettings(provider));
      providerHasStoredKey = keySettings.hasStoredKey;
      hasStoredKey = providerHasStoredKey;
      updateClearKeyState();
    } catch (error) {
      showError(element('ai-message'), error);
      return;
    }
  }

  if (!simulatorMode && provider !== 'local' && !typedKey && !providerHasStoredKey) {
    setMessage(
      element('ai-message'),
      'Informe a chave de API do provedor escolhido antes de gerar as sugestões.',
      'error',
    );
    return;
  }

  const pending = await unwrap(api.getPendingGeneration(materialId)).catch(
    (error: unknown) => {
      showError(element('ai-message'), error);
      return null;
    },
  );
  if (!pending) {
    return;
  }
  const replacePending = element<HTMLInputElement>('replace-pending').checked;
  if ((pending.suggestions > 0 || pending.quarantine > 0) && !replacePending) {
    element('replace-pending-wrap').hidden = false;
    setMessage(
      element('ai-message'),
      `Já existem ${pending.suggestions} sugestão(ões) e ${pending.quarantine} trecho(s) em atenção pendentes. Marque a caixa de substituição para gerar novamente sem apagar itens já validados.`,
      'error',
    );
    return;
  }

  setGenerationBusy(true);
  setMessage(element('ai-message'), 'Preparando a geração…', 'info');
  element('generation-summary-panel').hidden = true;
  element('quarantine-box').hidden = true;
  updateProgress({
    phase: 'preparing',
    batchIndex: 0,
    batchCount: 1,
    batchesCompleted: 0,
    contextsAnalyzed: 0,
    suggestionsCount: 0,
    quarantineCount: 0,
    message: 'Preparando os lotes de Unidades de Contexto…',
  });

  try {
    const { keyOnlyThisGeneration } = await saveSettingsFromForm(false);
    const request: GenerateSuggestionsRequest = {
      materialId,
      provider,
      model: element<HTMLInputElement>('ai-model').value,
      baseUrl: element<HTMLInputElement>('ai-base-url').value,
      apiKey: keyOnlyThisGeneration ? typedKey : remember ? '' : typedKey,
      batchSize: Number(element<HTMLSelectElement>('ai-batch-size').value),
      codebook: codebookFromForm(),
      replacePending,
    };
    const summary = await unwrap(api.generateSuggestions(request));
    showGenerationSummary(summary);
    await refreshPendingGeneration();
  } catch (error) {
    showError(element('ai-message'), error);
  } finally {
    setGenerationBusy(false);
  }
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString('pt-BR');
}

function showGenerationSummary(summary: GenerationSummary): void {
  generationMaterialId = summary.materialId;
  element('summary-material').textContent =
    `${summary.materialExternalCode} — ${summary.materialTitle}`;
  element('summary-contexts').textContent = String(summary.contextsAnalyzed);
  element('summary-suggestions').textContent = String(summary.suggestionsCount);
  element('summary-quarantine').textContent = String(summary.quarantineCount);
  element('summary-details').textContent =
    `${summary.batches} lote(s) · ${providerLabel(summary.provider)} · ${summary.model} · ` +
    `${summary.batchSize} Unidade(s) de Contexto por lote · começou em ${formatTimestamp(summary.startedAt)} e terminou em ${formatTimestamp(summary.finishedAt)}.`;
  element('generation-summary-panel').hidden = false;
  element('quarantine-box').hidden = true;
  element('quarantine-list').replaceChildren();
  setMessage(element('summary-message'), '', null);
  setMessage(
    element('ai-message'),
    'Geração concluída. Confira o resumo e escolha por onde começar a revisão.',
    'success',
  );
  element('generation-summary-panel').scrollIntoView({
    behavior: 'smooth',
    block: 'start',
  });
}

function quarantineItem(entry: QuarantineEntryView): HTMLElement {
  const item = document.createElement('li');
  item.className = 'quarantine-item';
  item.setAttribute('data-testid', 'quarantine-item');

  const heading = document.createElement('strong');
  heading.textContent = `${entry.displayId} · `;
  const reason = document.createElement('span');
  reason.className = 'quarantine-reason';
  reason.textContent = entry.reasonLabel;
  item.append(heading, reason);

  const proposed = document.createElement('span');
  proposed.className = 'quarantine-proposed';
  proposed.setAttribute('data-testid', 'quarantine-proposed');
  proposed.textContent = `A IA propôs: ${entry.proposedText}`;
  item.append(proposed);

  const meta = document.createElement('span');
  meta.className = 'quarantine-meta';
  meta.textContent = `${entry.reason} · gerado em ${formatTimestamp(entry.generatedAt)}`;
  item.append(meta);

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Ver o contexto original';
  const original = document.createElement('p');
  original.className = 'quarantine-proposed';
  original.textContent = entry.originalText;
  details.append(summary, original);
  item.append(details);

  return item;
}

async function handleReviewAttention(): Promise<void> {
  const materialId = generationMaterialId;
  if (!materialId) {
    return;
  }
  try {
    const entries = await unwrap(api.listQuarantine(materialId));
    const list = element<HTMLUListElement>('quarantine-list');
    list.replaceChildren();
    if (entries.length === 0) {
      element('quarantine-box').hidden = true;
      setMessage(
        element('summary-message'),
        'Nenhum trecho em atenção pendente neste material.',
        'info',
      );
      return;
    }
    for (const entry of entries) {
      list.append(quarantineItem(entry));
    }
    element('quarantine-box').hidden = false;
    setMessage(
      element('summary-message'),
      `${entries.length} trecho(s) em atenção. Esta lista é somente leitura; a Bandeja completa virá na issue #13.`,
      'info',
    );
    element('quarantine-box').scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  } catch (error) {
    showError(element('summary-message'), error);
  }
}

function handleStartValidation(): void {
  setMessage(
    element('summary-message'),
    'A fila de validação em painel dividido será construída na issue #11. Por enquanto, as sugestões permanecem guardadas como pendentes no projeto e nada foi aceito nem descartado.',
    'info',
  );
}

async function handleViewContexts(): Promise<void> {
  const material =
    selectedGenerationMaterial() ??
    lastMaterials.find((item) => item.id === generationMaterialId) ??
    null;
  if (!material) {
    setMessage(
      element('summary-message'),
      'O material não está mais disponível. Reabra o projeto para continuar.',
      'error',
    );
    return;
  }
  await loadContext(material);
}

async function loadContext(material: MaterialSummary): Promise<void> {
  const panel = element('context-panel');
  panel.hidden = false;
  currentMaterial = material;
  currentMaterialId = material.id;
  try {
    const units = await unwrap(api.listContextUnits(material.id));
    element('context-material-label').textContent = `${material.externalCode} — ${material.title}`;
    renderUnits(units);
    setMessage(
      element('context-message'),
      `Este material tem ${units.length} Unidades de Contexto. Arraste uma divisória ou selecione um trecho para ajustar.`,
      'info',
    );
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    showError(element('context-message'), error);
  }
}

function renderUnits(units: ContextUnitView[]): void {
  const container = element('context-units');
  container.replaceChildren();

  if (units.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'Nenhuma Unidade de Contexto neste material.';
    container.append(empty);
    updateSelectionState();
    return;
  }

  units.forEach((unit, index) => {
    if (index > 0) {
      container.append(createDivider(unit));
    }
    container.append(createUnitCard(unit, index));
  });
  updateSelectionState();
}

function createDivider(unit: ContextUnitView): HTMLElement {
  const divider = document.createElement('div');
  divider.className = 'divider';
  divider.setAttribute('data-testid', 'divider');
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-label', `Divisória antes de ${unit.displayId}`);
  divider.tabIndex = 0;
  divider.dataset.unitId = unit.id;
  divider.textContent = '↕ arraste para ajustar o corte';

  divider.addEventListener('pointerdown', (event: PointerEvent) => {
    startDividerDrag(event, divider, unit);
  });

  divider.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
      return;
    }
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 10 : -10;
    const materialId = currentMaterialId;
    if (!materialId) {
      return;
    }
    void applyBoundaryMove(materialId, unit.id, unit.startOffset + delta);
  });

  return divider;
}

function startDividerDrag(
  event: PointerEvent,
  divider: HTMLElement,
  unit: ContextUnitView,
): void {
  if (event.button !== 0 || !currentMaterialId) {
    return;
  }
  const materialId = currentMaterialId;
  event.preventDefault();
  divider.classList.add('dragging');
  document.body.classList.add('dragging-divider');

  let lastX = event.clientX;
  let lastY = event.clientY;

  const onMove = (moveEvent: PointerEvent): void => {
    lastX = moveEvent.clientX;
    lastY = moveEvent.clientY;
  };
  const onUp = (): void => {
    window.removeEventListener('pointermove', onMove);
    divider.classList.remove('dragging');
    document.body.classList.remove('dragging-divider');
    const offset = caretOffsetAt(lastX, lastY);
    if (offset === null) {
      return;
    }
    void applyBoundaryMove(materialId, unit.id, offset);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp, { once: true });
}

async function runUnitAction(
  action: Promise<Result<ContextUnitView[]>>,
  successMessage: string,
  onSuccess?: () => void,
): Promise<void> {
  try {
    const units = await unwrap(action);
    onSuccess?.();
    renderUnits(units);
    setMessage(element('context-message'), successMessage, 'success');
  } catch (error) {
    showError(element('context-message'), error);
  }
}

async function applyBoundaryMove(
  materialId: string,
  unitId: string,
  offset: number,
): Promise<void> {
  await runUnitAction(
    api.moveBoundary(materialId, unitId, offset),
    'Divisória ajustada. Nenhum caractere foi removido do texto.',
  );
}

function createUnitCard(unit: ContextUnitView, index: number): HTMLElement {
  const article = document.createElement('article');
  article.className = 'unit';
  article.setAttribute('data-testid', 'context-unit');
  article.dataset.unitId = unit.id;

  const head = document.createElement('div');
  head.className = 'unit-head';

  const id = document.createElement('span');
  id.className = 'unit-id';
  id.textContent = unit.displayId;

  const note = document.createElement('span');
  note.className = 'unit-note';
  note.textContent = unit.speakerTurnNote || 'sem marcador de turno';

  const spacer = document.createElement('span');
  spacer.className = 'spacer';

  head.append(id, note, spacer);

  if (index > 0) {
    const merge = document.createElement('button');
    merge.type = 'button';
    merge.className = 'secondary';
    merge.textContent = 'Juntar com o anterior';
    merge.setAttribute('data-testid', `merge-${unit.displayId}`);
    merge.addEventListener('click', () => {
      const materialId = currentMaterialId;
      if (!materialId) {
        return;
      }
      void mergePrevious(materialId, unit.id);
    });
    head.append(merge);
  }

  const text = document.createElement('div');
  text.className = 'unit-text';
  const span = document.createElement('span');
  span.setAttribute('data-unit-text', '');
  span.dataset.start = String(unit.startOffset);
  span.dataset.unitId = unit.id;
  span.textContent = unit.excerptText;
  text.append(span);

  article.append(head, text);
  return article;
}

async function mergePrevious(materialId: string, unitId: string): Promise<void> {
  await runUnitAction(
    api.mergeWithPrevious(materialId, unitId),
    'Unidades de Contexto juntadas.',
  );
}

function caretOffsetAt(x: number, y: number): number | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (clientX: number, clientY: number) => Range | null;
    caretPositionFromPoint?: (
      clientX: number,
      clientY: number,
    ) => { offsetNode: Node; offset: number } | null;
  };

  let node: Node | null = null;
  let offset = 0;

  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  } else if (typeof doc.caretPositionFromPoint === 'function') {
    const position = doc.caretPositionFromPoint(x, y);
    if (position) {
      node = position.offsetNode;
      offset = position.offset;
    }
  }

  if (!node) {
    return null;
  }
  return offsetFromDomPoint(node, offset);
}

function offsetFromDomPoint(node: Node, offset: number): number | null {
  const domElement =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const span = domElement?.closest<HTMLElement>('[data-unit-text]');
  if (!span) {
    return null;
  }
  const start = Number(span.dataset.start);
  if (!Number.isInteger(start)) {
    return null;
  }
  try {
    const prefix = document.createRange();
    prefix.selectNodeContents(span);
    prefix.setEnd(node, offset);
    return start + countCodePoints(prefix.toString());
  } catch {
    return null;
  }
}

function computeSelectionOffset(): number | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return null;
  }
  const range = selection.getRangeAt(0);
  return offsetFromDomPoint(range.startContainer, range.startOffset);
}

function updateSelectionState(): void {
  pendingSplitOffset = computeSelectionOffset();
  const button = element<HTMLButtonElement>('split-selection');
  button.disabled = !currentMaterialId || pendingSplitOffset === null;
}

async function splitAtSelection(): Promise<void> {
  const materialId = currentMaterialId;
  const offset = pendingSplitOffset ?? computeSelectionOffset();
  if (!materialId || offset === null) {
    setMessage(
      element('context-message'),
      'Clique no ponto do texto onde deseja separar e use “Separar aqui”.',
      'error',
    );
    return;
  }
  await runUnitAction(
    api.splitAt(materialId, offset),
    'Unidade de Contexto separada no ponto selecionado.',
    () => window.getSelection()?.removeAllRanges(),
  );
}

async function handleCreateProject(): Promise<void> {
  setMessage(element('welcome-message'), '', null);
  try {
    const state = await unwrap(
      api.createProject({
        filePath: element<HTMLInputElement>('project-path').value,
        title: element<HTMLInputElement>('project-title').value,
        researchObjective: element<HTMLTextAreaElement>('project-objective').value,
        methodologyNotes: element<HTMLTextAreaElement>('project-notes').value,
      }),
    );
    applyWorkspace(state);
  } catch (error) {
    showError(element('welcome-message'), error);
  }
}

async function handleOpenProject(): Promise<void> {
  setMessage(element('welcome-message'), '', null);
  try {
    const state = await unwrap(
      api.openProject(element<HTMLInputElement>('project-path').value),
    );
    applyWorkspace(state);
  } catch (error) {
    showError(element('welcome-message'), error);
  }
}

async function handleImport(): Promise<void> {
  const ack = element<HTMLInputElement>('anonymization-ack');
  if (!ack.checked) {
    setMessage(
      element('import-message'),
      'Confirme o aviso de anonimização prévia antes de importar o material.',
      'error',
    );
    return;
  }

  const button = element<HTMLButtonElement>('import-material');
  button.disabled = true;
  setMessage(element('import-message'), 'Importando e dividindo o material…', 'info');

  try {
    const material = await unwrap(
      api.importMaterial({
        filePath: element<HTMLInputElement>('material-path').value,
        externalCode: element<HTMLInputElement>('material-code').value,
        title: element<HTMLInputElement>('material-title').value,
        questionMarkers: splitList(
          element<HTMLInputElement>('question-markers').value,
        ),
        answerMarkers: splitList(element<HTMLInputElement>('answer-markers').value),
      }),
    );

    setMessage(
      element('import-message'),
      `Material ${material.externalCode} importado com ${material.contextUnitCount} Unidades de Contexto. SHA-256: ${material.contentSha256}`,
      'success',
    );
    element<HTMLInputElement>('material-path').value = '';
    element<HTMLInputElement>('material-title').value = '';
    await refreshMaterials(material.id);
    await refreshNextCode();
  } catch (error) {
    showError(element('import-message'), error);
  } finally {
    button.disabled = !ack.checked;
  }
}

function wireEvents(): void {
  element('create-project').addEventListener('click', () => {
    void handleCreateProject();
  });
  element('open-project').addEventListener('click', () => {
    void handleOpenProject();
  });
  element('choose-project-save').addEventListener('click', () => {
    void choosePath('chooseProjectSavePath', 'project-path', 'welcome-message');
  });
  element('choose-project-file').addEventListener('click', () => {
    void choosePath('chooseProjectFile', 'project-path', 'welcome-message');
  });
  element('choose-material-file').addEventListener('click', () => {
    void choosePath('chooseMaterialFile', 'material-path', 'import-message');
  });

  element<HTMLInputElement>('anonymization-ack').addEventListener('change', () => {
    const ack = element<HTMLInputElement>('anonymization-ack');
    element<HTMLButtonElement>('import-material').disabled = !ack.checked;
  });

  element('import-material').addEventListener('click', () => {
    void handleImport();
  });

  const splitButton = element<HTMLButtonElement>('split-selection');
  splitButton.addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
  splitButton.addEventListener('click', () => {
    void splitAtSelection();
  });

  element('reload-units').addEventListener('click', () => {
    if (currentMaterial) {
      void loadContext(currentMaterial);
    }
  });

  element('generation-material').addEventListener('change', () => {
    const select = element<HTMLSelectElement>('generation-material');
    generationMaterialId = select.value || null;
    element('generation-summary-panel').hidden = true;
    element('quarantine-box').hidden = true;
    setMessage(element('ai-message'), '', null);
    void refreshPendingGeneration();
  });

  element('ai-provider').addEventListener('change', handleProviderChange);
  element('save-ai-settings').addEventListener('click', () => {
    void handleSaveAiSettings();
  });
  element('clear-ai-key').addEventListener('click', () => {
    void handleClearAiKey();
  });
  element('generate-suggestions').addEventListener('click', () => {
    void handleGenerateSuggestions();
  });
  element('review-attention').addEventListener('click', () => {
    void handleReviewAttention();
  });
  element('start-validation').addEventListener('click', handleStartValidation);
  element('view-contexts').addEventListener('click', () => {
    void handleViewContexts();
  });

  document.addEventListener('selectionchange', updateSelectionState);
}

async function choosePath(
  method: 'chooseProjectSavePath' | 'chooseProjectFile' | 'chooseMaterialFile',
  inputId: string,
  messageId: string,
): Promise<void> {
  try {
    const chosen = await unwrap(api[method]());
    if (chosen) {
      element<HTMLInputElement>(inputId).value = chosen;
    }
  } catch (error) {
    showError(element(messageId), error);
  }
}

function populateAiProviders(): void {
  const select = element<HTMLSelectElement>('ai-provider');
  select.replaceChildren();
  for (const provider of AI_PROVIDER_KINDS) {
    const option = document.createElement('option');
    option.value = provider;
    option.textContent = AI_PROVIDER_LABELS[provider];
    select.append(option);
  }
}

async function main(): Promise<void> {
  if (!window.dialogo) {
    const welcome = document.getElementById('welcome-screen');
    if (welcome) {
      welcome.textContent =
        'Falha de segurança: o canal seguro do aplicativo não foi carregado. Feche e abra o dIAlogo novamente.';
    }
    return;
  }

  api = window.dialogo;
  populateAiProviders();
  wireEvents();
  api.onGenerationProgress(handleGenerationProgress);
  updateSelectionState();

  try {
    const state = await unwrap(api.getWorkspace());
    if (state) {
      applyWorkspace(state);
    } else {
      showWelcome();
    }
  } catch (error) {
    showError(element('welcome-message'), error);
  }
}

void main();
