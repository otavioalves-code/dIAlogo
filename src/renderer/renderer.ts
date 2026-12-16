import type {
  AdjustQuarantineRequest,
  AiCodebook,
  AiProviderKind,
  AiSettingsView,
  AuditLogEntryView,
  CategoryEvidenceView,
  CategoryNodeDetailView,
  CategoryTreeNodeKind,
  CategoryTreeNodeView,
  CategoryTreeView,
  CodeOriginType,
  ContextUnitView,
  CreateCategoryRequest,
  CreateCodeRequest,
  CreateManualCodingRequest,
  DialogoBridge,
  EditSuggestionRequest,
  ExportProjectResult,
  ExportReadinessView,
  GenerateSuggestionsRequest,
  GenerationProgress,
  GenerationSummary,
  MaterialSummary,
  MergeCodesRequest,
  MoveCategoryNodeRequest,
  QuarantineEntryView,
  RenameCodeRequest,
  Result,
  SaveAiSettingsRequest,
  ValidationContextUnitView,
  ValidationQueueView,
  ValidationSuggestionView,
  WorkspaceState,
} from '../core/types';
import {
  codePointOffsetToUtf16,
  countCodePoints,
} from '../core/text-offsets';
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

interface ValidationEditDraft {
  suggestionId: string;
  contextUnitId: string;
  startOffset: number;
  endOffset: number;
  codeName: string;
  categoryName: string;
  subcategoryName: string;
}

interface ManualCodingDraft {
  contextUnitId: string;
  startOffset: number;
  endOffset: number;
  mode: 'existing' | 'new';
  codeId: string;
  codeName: string;
  categoryName: string;
  subcategoryName: string;
  originType: CodeOriginType;
}

type DrawerCreateMode = 'category' | 'subcategory' | 'code';

let validationQueue: ValidationQueueView | null = null;
let validationFocusUnitId: string | null = null;
let validationSelectedSuggestionId: string | null = null;
let validationEditDraft: ValidationEditDraft | null = null;
let validationLastFocusUnitId: string | null = null;
let validationBusy = false;
let manualCodingDraft: ManualCodingDraft | null = null;
let validationDrawerOpen = false;
let drawerSelectedNodeId: string | null = null;
let drawerSearch = '';
let drawerCreateMode: DrawerCreateMode | null = null;
let drawerCreateName = '';
let drawerCreateParentId = '';
let drawerBusy = false;

interface QuarantineAdjustDraft {
  quarantineId: string;
  contextUnitStartOffset: number;
  contextUnitEndOffset: number;
  startOffset: number;
  endOffset: number;
  codeName: string;
  categoryName: string;
  subcategoryName: string;
}

let quarantineEntries: QuarantineEntryView[] = [];
let quarantineIncludeResolved = false;
let quarantineAdjustDraft: QuarantineAdjustDraft | null = null;
let quarantineBusy = false;
let highlightedContextUnitId: string | null = null;

let categoryTree: CategoryTreeView | null = null;
let selectedTreeNodeId: string | null = null;
let selectedTreeNodeKind: CategoryTreeNodeKind | null = null;
let selectedTreeNodeName: string | null = null;
let treeBusy = false;
let treeDragPayload: { nodeType: 'code' | 'category'; nodeId: string } | null =
  null;
let privacyTermsDirty = false;
let exportBusy = false;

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
  element('transversal-nav').hidden = true;
}

function applyWorkspace(state: WorkspaceState): void {
  element('welcome-screen').hidden = true;
  element('workspace-screen').hidden = false;
  element('project-chip').hidden = false;
  element('transversal-nav').hidden = false;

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
  element('quarantine-panel').hidden = true;
  element('quarantine-list').replaceChildren();
  setMessage(element('quarantine-message'), '', null);
  quarantineEntries = [];
  quarantineIncludeResolved = false;
  quarantineAdjustDraft = null;
  highlightedContextUnitId = null;
  updateQuarantineFilterButtons();
  element('audit-panel').hidden = true;
  element('audit-list').replaceChildren();
  setMessage(element('audit-message'), '', null);
  element('ai-progress-wrap').hidden = true;
  element('replace-pending-wrap').hidden = true;
  element<HTMLInputElement>('replace-pending').checked = false;
  resetValidation();
  element('category-tree-panel').hidden = false;
  resetCategoryTree();
  element('export-panel').hidden = false;
  privacyTermsDirty = false;
  element<HTMLTextAreaElement>('export-privacy-terms').value = '';
  element<HTMLInputElement>('export-dir').value = '';
  setMessage(element('export-privacy-message'), '', null);
  setMessage(element('export-message'), '', null);
  element('export-files-list').hidden = true;
  element('export-files-list').replaceChildren();
  lastMaterials = state.materials;
  populateGenerationMaterials(state.materials, state.materials[0]?.id ?? null);
  void refreshAiSettings();
  void refreshPendingGeneration();
  void refreshQuarantineBadge();
  void refreshNextCode();
  void refreshCategoryTree();
  void refreshExportReadiness();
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
  void refreshExportReadiness();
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
    void refreshQuarantineBadge();
    void refreshExportReadiness();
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
  resetValidation();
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

function updateQuarantineBadgeCount(pendingCount: number): void {
  const badge = element('quarantine-badge');
  badge.textContent = String(pendingCount);
  badge.dataset.count = String(pendingCount);
}

async function refreshQuarantineBadge(): Promise<void> {
  try {
    const pending = await unwrap(api.listQuarantine(undefined, false));
    updateQuarantineBadgeCount(pending.length);
  } catch {
    // Sem projeto aberto ou erro temporário; a abertura da Bandeja reporta detalhes.
  }
}

function updateQuarantineFilterButtons(): void {
  element('quarantine-filter-pending').setAttribute(
    'aria-pressed',
    quarantineIncludeResolved ? 'false' : 'true',
  );
  element('quarantine-filter-all').setAttribute(
    'aria-pressed',
    quarantineIncludeResolved ? 'true' : 'false',
  );
}

function quarantineOutcomeLabel(outcome: QuarantineEntryView['outcome']): string {
  if (outcome === 'ajustada') {
    return 'Ajustada';
  }
  if (outcome === 'descartada') {
    return 'Descartada';
  }
  return 'Pendente';
}

function quarantineDraftPreview(
  entry: QuarantineEntryView,
  draft: QuarantineAdjustDraft,
): string {
  if (
    draft.startOffset < entry.contextUnitStartOffset ||
    draft.endOffset > entry.contextUnitEndOffset
  ) {
    return 'Recorte fora dos limites desta Unidade de Contexto (será bloqueado ao salvar).';
  }
  if (draft.endOffset <= draft.startOffset) {
    return 'Selecione pelo menos um caractere dentro do texto original.';
  }
  const relStart = draft.startOffset - entry.contextUnitStartOffset;
  const relEnd = draft.endOffset - entry.contextUnitStartOffset;
  return `“${codePointSlice(entry.originalText, relStart, relEnd)}”`;
}

function applySelectionToQuarantineDraft(
  entry: QuarantineEntryView,
  textNodeContainer: HTMLElement,
): void {
  const draft = quarantineAdjustDraft;
  if (!draft || draft.quarantineId !== entry.id) {
    return;
  }
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return;
  }
  const range = selection.getRangeAt(0);
  if (
    !textNodeContainer.contains(range.startContainer) ||
    !textNodeContainer.contains(range.endContainer)
  ) {
    return;
  }
  try {
    const startPrefix = document.createRange();
    startPrefix.selectNodeContents(textNodeContainer);
    startPrefix.setEnd(range.startContainer, range.startOffset);
    const endPrefix = document.createRange();
    endPrefix.selectNodeContents(textNodeContainer);
    endPrefix.setEnd(range.endContainer, range.endOffset);
    const start = entry.contextUnitStartOffset + countCodePoints(startPrefix.toString());
    const end = entry.contextUnitStartOffset + countCodePoints(endPrefix.toString());
    if (end > start) {
      draft.startOffset = start;
      draft.endOffset = end;
      renderQuarantineList();
      setMessage(
        element('quarantine-message'),
        'Trecho selecionado. Confira o Código e clique em “Salvar recorte validado”.',
        'info',
      );
    }
  } catch {
    // Ignora seleções inconsistentes do DOM.
  }
}

function createQuarantineAdjustForm(entry: QuarantineEntryView): HTMLElement {
  const draft = quarantineAdjustDraft!;
  const form = document.createElement('div');
  form.className = 'quarantine-adjust-form';
  form.setAttribute('data-testid', 'quarantine-adjust-form');

  const title = document.createElement('h4');
  title.textContent = 'Ajustar o recorte manualmente';

  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent =
    `Selecione com o mouse o trecho literal dentro de ${entry.displayId} (posições ${entry.contextUnitStartOffset} a ${entry.contextUnitEndOffset}) ou ajuste os números abaixo. Recortes fora da Unidade de Contexto são bloqueados.`;

  const selectable = document.createElement('div');
  selectable.className = 'quarantine-selectable';
  selectable.setAttribute('data-testid', 'quarantine-adjust-text');
  selectable.textContent = entry.originalText;
  selectable.addEventListener('mouseup', () => {
    applySelectionToQuarantineDraft(entry, selectable);
  });

  const offsetsRow = document.createElement('div');
  offsetsRow.className = 'quarantine-offsets';

  const startField = document.createElement('div');
  startField.className = 'field';
  const startLabel = document.createElement('label');
  startLabel.htmlFor = `quarantine-start-${entry.id}`;
  startLabel.textContent = 'Início do recorte (posição)';
  const startInput = document.createElement('input');
  startInput.id = `quarantine-start-${entry.id}`;
  startInput.setAttribute('data-testid', 'quarantine-adjust-start');
  startInput.type = 'number';
  startInput.value = String(draft.startOffset);
  startField.append(startLabel, startInput);

  const endField = document.createElement('div');
  endField.className = 'field';
  const endLabel = document.createElement('label');
  endLabel.htmlFor = `quarantine-end-${entry.id}`;
  endLabel.textContent = 'Fim do recorte (posição)';
  const endInput = document.createElement('input');
  endInput.id = `quarantine-end-${entry.id}`;
  endInput.setAttribute('data-testid', 'quarantine-adjust-end');
  endInput.type = 'number';
  endInput.value = String(draft.endOffset);
  endField.append(endLabel, endInput);

  offsetsRow.append(startField, endField);

  const preview = document.createElement('p');
  preview.className = 'validation-edit-preview';
  preview.setAttribute('data-testid', 'quarantine-adjust-preview');
  preview.textContent = `Trecho selecionado: ${quarantineDraftPreview(entry, draft)}`;

  const syncOffsets = (): void => {
    draft.startOffset = Number(startInput.value);
    draft.endOffset = Number(endInput.value);
    preview.textContent = `Trecho selecionado: ${quarantineDraftPreview(entry, draft)}`;
  };
  startInput.addEventListener('input', syncOffsets);
  endInput.addEventListener('input', syncOffsets);

  const codeField = document.createElement('div');
  codeField.className = 'field';
  const codeLabel = document.createElement('label');
  codeLabel.htmlFor = `quarantine-code-${entry.id}`;
  codeLabel.textContent = 'Código';
  const codeInput = document.createElement('input');
  codeInput.id = `quarantine-code-${entry.id}`;
  codeInput.setAttribute('data-testid', 'quarantine-adjust-code');
  codeInput.type = 'text';
  codeInput.value = draft.codeName;
  codeInput.placeholder = 'Ex.: Continuidade do cuidado';
  codeInput.addEventListener('input', () => {
    draft.codeName = codeInput.value;
  });
  codeField.append(codeLabel, codeInput);

  const categoryField = document.createElement('div');
  categoryField.className = 'field';
  const categoryLabel = document.createElement('label');
  categoryLabel.htmlFor = `quarantine-category-${entry.id}`;
  categoryLabel.textContent = 'Categoria (nível 1, opcional)';
  const categoryInput = document.createElement('input');
  categoryInput.id = `quarantine-category-${entry.id}`;
  categoryInput.setAttribute('data-testid', 'quarantine-adjust-category');
  categoryInput.type = 'text';
  categoryInput.value = draft.categoryName;
  categoryInput.addEventListener('input', () => {
    draft.categoryName = categoryInput.value;
  });
  categoryField.append(categoryLabel, categoryInput);

  const subcategoryField = document.createElement('div');
  subcategoryField.className = 'field';
  const subcategoryLabel = document.createElement('label');
  subcategoryLabel.htmlFor = `quarantine-subcategory-${entry.id}`;
  subcategoryLabel.textContent = 'Subcategoria (nível 2, opcional)';
  const subcategoryInput = document.createElement('input');
  subcategoryInput.id = `quarantine-subcategory-${entry.id}`;
  subcategoryInput.setAttribute('data-testid', 'quarantine-adjust-subcategory');
  subcategoryInput.type = 'text';
  subcategoryInput.value = draft.subcategoryName;
  subcategoryInput.addEventListener('input', () => {
    draft.subcategoryName = subcategoryInput.value;
  });
  subcategoryField.append(subcategoryLabel, subcategoryInput);

  const actions = document.createElement('div');
  actions.className = 'row quarantine-card-actions';
  const saveButton = document.createElement('button');
  saveButton.type = 'button';
  saveButton.textContent = 'Salvar recorte validado';
  saveButton.setAttribute('data-testid', 'quarantine-adjust-save');
  saveButton.addEventListener('click', () => {
    void saveQuarantineAdjust();
  });

  const cancelButton = document.createElement('button');
  cancelButton.type = 'button';
  cancelButton.className = 'secondary';
  cancelButton.textContent = 'Cancelar';
  cancelButton.setAttribute('data-testid', 'quarantine-adjust-cancel');
  cancelButton.addEventListener('click', () => {
    quarantineAdjustDraft = null;
    setMessage(element('quarantine-message'), '', null);
    renderQuarantineList();
  });

  actions.append(saveButton, cancelButton);
  form.append(
    title,
    hint,
    selectable,
    offsetsRow,
    preview,
    codeField,
    categoryField,
    subcategoryField,
    actions,
  );
  return form;
}

function quarantineItem(entry: QuarantineEntryView): HTMLElement {
  const card = document.createElement('article');
  card.className = 'quarantine-card';
  card.setAttribute('data-testid', 'quarantine-item');
  card.dataset.quarantineId = entry.id;
  card.dataset.outcome = entry.outcome;

  const head = document.createElement('div');
  head.className = 'quarantine-card-head';

  const heading = document.createElement('strong');
  heading.textContent = `${entry.materialExternalCode} · ${entry.displayId}`;

  const metaRight = document.createElement('div');
  metaRight.className = 'row';
  const badge = document.createElement('span');
  badge.className = `quarantine-outcome outcome-${entry.outcome}`;
  badge.setAttribute('data-testid', 'quarantine-outcome');
  badge.textContent = quarantineOutcomeLabel(entry.outcome);

  const time = document.createElement('span');
  time.className = 'quarantine-meta';
  time.setAttribute('data-testid', 'quarantine-generated-at');
  time.textContent = `gerado em ${formatTimestamp(entry.generatedAt)}`;
  metaRight.append(badge, time);
  head.append(heading, metaRight);

  const reasonBox = document.createElement('p');
  reasonBox.className = 'quarantine-reason-box';
  reasonBox.setAttribute('data-testid', 'quarantine-reason');
  reasonBox.textContent = `Motivo da retenção: ${entry.reasonLabel} (${entry.reason})`;

  const compare = document.createElement('div');
  compare.className = 'quarantine-compare';
  compare.setAttribute('data-testid', 'quarantine-compare');

  const proposedPane = document.createElement('div');
  proposedPane.className = 'quarantine-pane';
  const proposedTitle = document.createElement('h4');
  proposedTitle.textContent = 'O que a IA escreveu';
  const proposedText = document.createElement('p');
  proposedText.className = 'quarantine-pane-text';
  proposedText.setAttribute('data-testid', 'quarantine-proposed');
  proposedText.textContent = entry.proposedText;
  proposedPane.append(proposedTitle, proposedText);

  if (entry.proposedCodeName) {
    const proposedMeta = document.createElement('p');
    proposedMeta.className = 'quarantine-meta';
    const cat = entry.proposedCategoryName
      ? entry.proposedSubcategoryName
        ? `${entry.proposedCategoryName} > ${entry.proposedSubcategoryName}`
        : entry.proposedCategoryName
      : 'Sem Categoria';
    proposedMeta.textContent = `Código sugerido: ${entry.proposedCodeName} · ${cat}`;
    proposedPane.append(proposedMeta);
  }

  const originalPane = document.createElement('div');
  originalPane.className = 'quarantine-pane';
  const originalTitle = document.createElement('h4');
  originalTitle.textContent = `O que existe no texto original (${entry.displayId})`;
  const originalText = document.createElement('p');
  originalText.className = 'quarantine-pane-text';
  originalText.setAttribute('data-testid', 'quarantine-original');
  originalText.textContent = entry.originalText;
  originalPane.append(originalTitle, originalText);

  compare.append(proposedPane, originalPane);

  const actions = document.createElement('div');
  actions.className = 'row quarantine-card-actions';

  const viewButton = document.createElement('button');
  viewButton.type = 'button';
  viewButton.className = 'secondary';
  viewButton.textContent = 'Ver no texto';
  viewButton.setAttribute('data-testid', 'quarantine-view-in-text');
  viewButton.addEventListener('click', () => {
    void viewQuarantineInText(entry);
  });
  actions.append(viewButton);

  if (entry.outcome === 'pendente') {
    const adjustButton = document.createElement('button');
    adjustButton.type = 'button';
    adjustButton.textContent = 'Ajustar o recorte manualmente';
    adjustButton.setAttribute('data-testid', 'quarantine-adjust-open');
    adjustButton.addEventListener('click', () => {
      startQuarantineAdjust(entry);
    });

    const discardButton = document.createElement('button');
    discardButton.type = 'button';
    discardButton.className = 'secondary';
    discardButton.textContent = 'Descartar esta sugestão';
    discardButton.setAttribute('data-testid', 'quarantine-discard');
    discardButton.addEventListener('click', () => {
      void discardQuarantineEntry(entry);
    });

    actions.append(adjustButton, discardButton);
  } else if (entry.resolvedAt) {
    const resolvedMeta = document.createElement('span');
    resolvedMeta.className = 'quarantine-meta';
    resolvedMeta.textContent = `Resolvido em ${formatTimestamp(entry.resolvedAt)}`;
    actions.append(resolvedMeta);
  }

  card.append(head, reasonBox, compare, actions);

  if (
    entry.outcome === 'pendente' &&
    quarantineAdjustDraft?.quarantineId === entry.id
  ) {
    card.append(createQuarantineAdjustForm(entry));
  }

  return card;
}

function renderQuarantineList(): void {
  const list = element('quarantine-list');
  list.replaceChildren();

  if (quarantineEntries.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.setAttribute('data-testid', 'quarantine-empty');
    empty.textContent = quarantineIncludeResolved
      ? 'Nenhum trecho em atenção registrado neste projeto.'
      : 'Nenhum trecho em atenção pendente neste projeto.';
    list.append(empty);
    return;
  }

  for (const entry of quarantineEntries) {
    list.append(quarantineItem(entry));
  }
}

async function openQuarantineTray(options?: {
  includeResolved?: boolean;
  scroll?: boolean;
}): Promise<void> {
  if (typeof options?.includeResolved === 'boolean') {
    quarantineIncludeResolved = options.includeResolved;
  }
  updateQuarantineFilterButtons();
  const panel = element('quarantine-panel');
  panel.hidden = false;

  try {
    quarantineEntries = await unwrap(
      api.listQuarantine(undefined, quarantineIncludeResolved),
    );
    if (
      quarantineAdjustDraft &&
      !quarantineEntries.some(
        (item) =>
          item.id === quarantineAdjustDraft?.quarantineId &&
          item.outcome === 'pendente',
      )
    ) {
      quarantineAdjustDraft = null;
    }
    renderQuarantineList();
    await refreshQuarantineBadge();
    setMessage(
      element('quarantine-message'),
      quarantineEntries.length === 0
        ? quarantineIncludeResolved
          ? 'Nenhum trecho em atenção registrado neste projeto.'
          : 'Nenhum trecho em atenção pendente.'
        : `${quarantineEntries.length} trecho(s) em atenção exibido(s).`,
      'info',
    );
    if (options?.scroll !== false) {
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (error) {
    showError(element('quarantine-message'), error);
  }
}

function startQuarantineAdjust(entry: QuarantineEntryView): void {
  quarantineAdjustDraft = {
    quarantineId: entry.id,
    contextUnitStartOffset: entry.contextUnitStartOffset,
    contextUnitEndOffset: entry.contextUnitEndOffset,
    startOffset: entry.contextUnitStartOffset,
    endOffset: entry.contextUnitEndOffset,
    codeName: entry.proposedCodeName,
    categoryName: entry.proposedCategoryName,
    subcategoryName: entry.proposedSubcategoryName,
  };
  setMessage(
    element('quarantine-message'),
    `Selecione o trecho literal dentro de ${entry.displayId}, informe o Código e salve o recorte validado.`,
    'info',
  );
  renderQuarantineList();
}

async function saveQuarantineAdjust(): Promise<void> {
  const draft = quarantineAdjustDraft;
  if (!draft || quarantineBusy) {
    return;
  }
  const request: AdjustQuarantineRequest = {
    quarantineId: draft.quarantineId,
    codeName: draft.codeName,
    categoryName: draft.categoryName,
    subcategoryName: draft.subcategoryName,
    startOffset: draft.startOffset,
    endOffset: draft.endOffset,
  };

  quarantineBusy = true;
  try {
    await unwrap(api.adjustQuarantine(request));
    quarantineAdjustDraft = null;
    quarantineEntries = await unwrap(
      api.listQuarantine(undefined, quarantineIncludeResolved),
    );
    renderQuarantineList();
    setMessage(
      element('quarantine-message'),
      'Recorte validado e salvo como Unidade de Registro com Código. O desfecho foi registrado na Trilha de Auditoria.',
      'success',
    );
    void refreshQuarantineBadge();
    void refreshPendingGeneration();
    void refreshCategoryTree();
    void refreshExportReadiness();
    if (!element('audit-panel').hidden) {
      void refreshAuditTrail();
    }
  } catch (error) {
    showError(element('quarantine-message'), error);
  } finally {
    quarantineBusy = false;
  }
}

async function discardQuarantineEntry(entry: QuarantineEntryView): Promise<void> {
  if (quarantineBusy) {
    return;
  }
  quarantineBusy = true;
  try {
    await unwrap(api.discardQuarantine(entry.id));
    if (quarantineAdjustDraft?.quarantineId === entry.id) {
      quarantineAdjustDraft = null;
    }
    quarantineEntries = await unwrap(
      api.listQuarantine(undefined, quarantineIncludeResolved),
    );
    renderQuarantineList();
    setMessage(
      element('quarantine-message'),
      `Sugestão de ${entry.displayId} descartada. O histórico foi preservado na Bandeja e na Trilha de Auditoria, sem entrar na árvore de categorias.`,
      'success',
    );
    void refreshQuarantineBadge();
    void refreshPendingGeneration();
    void refreshCategoryTree();
    void refreshExportReadiness();
    if (!element('audit-panel').hidden) {
      void refreshAuditTrail();
    }
  } catch (error) {
    showError(element('quarantine-message'), error);
  } finally {
    quarantineBusy = false;
  }
}

async function viewQuarantineInText(entry: QuarantineEntryView): Promise<void> {
  let material =
    lastMaterials.find((item) => item.id === entry.materialId) ?? null;
  if (!material) {
    const state = await unwrap(api.getWorkspace());
    if (state) {
      lastMaterials = state.materials;
      material =
        state.materials.find((item) => item.id === entry.materialId) ?? null;
    }
  }
  if (!material) {
    setMessage(
      element('quarantine-message'),
      'Material não encontrado neste projeto.',
      'error',
    );
    return;
  }
  await loadContext(material, entry.contextUnitId);
}

async function handleReviewAttention(): Promise<void> {
  await openQuarantineTray({ includeResolved: false, scroll: true });
}

function createAuditEntryItem(entry: AuditLogEntryView): HTMLElement {
  const item = document.createElement('li');
  item.className = 'audit-entry';
  item.setAttribute('data-testid', 'audit-entry');
  item.dataset.actionType = entry.actionType;
  item.dataset.entityType = entry.targetEntityType;

  const head = document.createElement('div');
  head.className = 'audit-entry-head';

  const left = document.createElement('div');
  left.className = 'row';
  const badge = document.createElement('span');
  badge.className = 'audit-action-badge';
  badge.setAttribute('data-testid', 'audit-action');
  badge.textContent = entry.actionLabel;

  const entity = document.createElement('span');
  entity.className = 'audit-entity';
  entity.setAttribute('data-testid', 'audit-entity');
  entity.textContent = `${entry.targetEntityTypeLabel} (${entry.targetEntityId.slice(0, 8)})`;
  left.append(badge, entity);

  const time = document.createElement('span');
  time.className = 'audit-time';
  time.setAttribute('data-testid', 'audit-time');
  time.textContent = formatTimestamp(entry.createdAt);

  head.append(left, time);

  const summary = document.createElement('p');
  summary.className = 'audit-summary';
  summary.setAttribute('data-testid', 'audit-summary');
  summary.textContent = entry.summary;

  const diff = document.createElement('div');
  diff.className = 'audit-diff';

  const beforeBox = document.createElement('div');
  beforeBox.className = 'audit-diff-box';
  beforeBox.setAttribute('data-testid', 'audit-before');
  const beforeLabel = document.createElement('strong');
  beforeLabel.textContent = 'Antes';
  const beforeText = document.createElement('span');
  beforeText.textContent = entry.beforeSummary;
  beforeBox.append(beforeLabel, beforeText);

  const afterBox = document.createElement('div');
  afterBox.className = 'audit-diff-box';
  afterBox.setAttribute('data-testid', 'audit-after');
  const afterLabel = document.createElement('strong');
  afterLabel.textContent = 'Depois';
  const afterText = document.createElement('span');
  afterText.textContent = entry.afterSummary;
  afterBox.append(afterLabel, afterText);

  diff.append(beforeBox, afterBox);
  item.append(head, summary, diff);
  return item;
}

async function refreshAuditTrail(): Promise<void> {
  try {
    const entries = await unwrap(api.listAuditTrail());
    const list = element('audit-list');
    list.replaceChildren();
    if (entries.length === 0) {
      setMessage(
        element('audit-message'),
        'Nenhuma decisão registrada ainda neste projeto.',
        'info',
      );
      return;
    }
    for (const entry of entries) {
      list.append(createAuditEntryItem(entry));
    }
    setMessage(
      element('audit-message'),
      `${entries.length} decisão(ões) registrada(s) em ordem cronológica.`,
      'info',
    );
  } catch (error) {
    showError(element('audit-message'), error);
  }
}

async function openAuditTrail(): Promise<void> {
  const panel = element('audit-panel');
  panel.hidden = false;
  await refreshAuditTrail();
  panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function resetValidation(): void {
  validationQueue = null;
  validationFocusUnitId = null;
  validationSelectedSuggestionId = null;
  validationEditDraft = null;
  validationLastFocusUnitId = null;
  validationBusy = false;
  manualCodingDraft = null;
  validationDrawerOpen = false;
  drawerSelectedNodeId = null;
  drawerSearch = '';
  drawerCreateMode = null;
  drawerCreateName = '';
  drawerCreateParentId = '';
  drawerBusy = false;
  element('validation-panel').hidden = true;
  element('validation-units').replaceChildren();
  element('validation-cards').replaceChildren();
  element('validation-legend').replaceChildren();
  element('validation-palette-warning').hidden = true;
  element('validation-palette-warning').textContent = '';
  element('validation-manual-form').hidden = true;
  element('validation-manual-form').replaceChildren();
  element('validation-drawer').hidden = true;
  element('validation-drawer-search').replaceChildren();
  element<HTMLInputElement>('validation-drawer-search').value = '';
  element('validation-drawer-tree').replaceChildren();
  element('validation-drawer-create').hidden = true;
  element('validation-drawer-selection').textContent =
    'Selecione uma Categoria, Subcategoria ou Código.';
  element<HTMLButtonElement>('validation-drawer-use').disabled = true;
  setMessage(element('validation-drawer-message'), '', null);
  setMessage(element('validation-message'), '', null);
  element('validation-step').textContent = 'Unidade de Contexto 0 de 0';
  element('validation-focus-summary').textContent = '';
}

function setValidationMessage(
  text: string,
  kind: 'info' | 'error' | 'success' | null,
): void {
  setMessage(element('validation-message'), text, kind);
}

function validationFocusIndex(): number {
  const queue = validationQueue;
  if (!queue || queue.units.length === 0) {
    return 0;
  }
  const index = queue.units.findIndex(
    (unit) => unit.id === validationFocusUnitId,
  );
  return index >= 0 ? index : 0;
}

function currentValidationUnit(): ValidationContextUnitView | null {
  const queue = validationQueue;
  if (!queue || queue.units.length === 0) {
    return null;
  }
  return queue.units[validationFocusIndex()] ?? null;
}

function categoryPath(suggestion: ValidationSuggestionView): string {
  if (!suggestion.categoryName) {
    return 'Sem Categoria';
  }
  return suggestion.subcategoryName
    ? `${suggestion.categoryName} > ${suggestion.subcategoryName}`
    : suggestion.categoryName;
}

function highlightDescription(suggestion: ValidationSuggestionView): string {
  return (
    `Grifo do Código ${suggestion.codeName}; Categoria ${categoryPath(suggestion)}; ` +
    `status ${suggestion.reviewStatusLabel.toLowerCase()}; cor ${suggestion.colorLabel}. ` +
    'Clique para abrir o cartão correspondente.'
  );
}

function applyValidationQueue(
  queue: ValidationQueueView,
  preserveFocus: boolean,
): void {
  const previousFocus = validationFocusUnitId;
  const previousSelection = validationSelectedSuggestionId;
  validationQueue = queue;

  const focusStillExists =
    preserveFocus && queue.units.some((unit) => unit.id === previousFocus);
  if (!focusStillExists) {
    const first = queue.units[0] ?? null;
    validationFocusUnitId = first?.id ?? null;
    validationSelectedSuggestionId =
      first?.suggestions.find(
        (suggestion) => suggestion.reviewStatus === 'pendente_ia',
      )?.suggestionId ?? null;
    validationEditDraft = null;
  } else if (
    previousSelection &&
    !queue.units.some((unit) =>
      unit.suggestions.some(
        (suggestion) => suggestion.suggestionId === previousSelection,
      ),
    )
  ) {
    validationSelectedSuggestionId = null;
  }

  if (validationEditDraft) {
    const draft = validationEditDraft;
    const unit = queue.units.find((item) => item.id === draft.contextUnitId);
    if (
      !unit ||
      !unit.suggestions.some(
        (suggestion) => suggestion.suggestionId === draft.suggestionId,
      )
    ) {
      validationEditDraft = null;
    }
  }

  renderValidation();
}

function renderValidation(): void {
  const queue = validationQueue;
  if (!queue) {
    element('validation-panel').hidden = true;
    return;
  }
  element('validation-panel').hidden = false;
  element('validation-material').textContent =
    `${queue.materialExternalCode} — ${queue.materialTitle}`;
  element('validation-score-accepted').textContent = String(
    queue.counts.accepted,
  );
  element('validation-score-edited').textContent = String(queue.counts.edited);
  element('validation-score-rejected').textContent = String(
    queue.counts.rejected,
  );

  const index = validationFocusIndex();
  const unit = queue.units[index] ?? null;
  element('validation-step').textContent = unit
    ? `Unidade de Contexto ${index + 1} de ${queue.units.length}`
    : 'Unidade de Contexto 0 de 0';
  element('validation-focus-summary').textContent = unit
    ? ` · ${unit.displayId} · ${unit.reviewedCount} de ${unit.totalCount} sugestão(ões) revisada(s)`
    : '';
  element<HTMLButtonElement>('validation-previous').disabled = index <= 0;
  element<HTMLButtonElement>('validation-next').disabled =
    queue.units.length === 0;

  renderValidationLegend(queue);
  renderValidationUnits(queue);
  renderValidationCards(unit);
  renderValidationManualForm(unit);
  if (validationDrawerOpen) {
    renderValidationDrawer();
  }

  if (unit && validationLastFocusUnitId !== unit.id) {
    validationLastFocusUnitId = unit.id;
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(
          '[data-testid="validation-context"][data-focus="true"]',
        )
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }
}

function renderValidationLegend(queue: ValidationQueueView): void {
  const container = element('validation-legend');
  container.replaceChildren();

  if (queue.legend.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'hint';
    empty.textContent = 'Nenhuma Categoria aparece nesta fila.';
    container.append(empty);
  } else {
    for (const entry of queue.legend) {
      const item = document.createElement('span');
      item.className = 'validation-legend-item';
      item.setAttribute('data-testid', 'validation-legend-item');
      item.dataset.category = entry.categoryName;
      item.dataset.color = entry.colorHex;

      const swatch = document.createElement('span');
      swatch.className = 'validation-swatch';
      swatch.style.background = entry.colorHex;
      swatch.setAttribute('aria-hidden', 'true');

      const label = document.createElement('span');
      label.textContent = `${entry.categoryName || 'Sem categoria'} (${entry.colorLabel}) · ${entry.suggestionCount}`;

      item.append(swatch, label);
      container.append(item);
    }
  }

  const warning = element('validation-palette-warning');
  warning.hidden = !queue.paletteOverflow;
  warning.textContent = queue.paletteOverflow
    ? 'Este material usa mais de 8 Categorias. A paleta fixa tem 8 cores, então algumas Categorias compartilham a mesma cor. Use o nome na legenda e a descrição acessível de cada grifo para não depender apenas da cor.'
    : '';
}

function renderValidationUnits(queue: ValidationQueueView): void {
  const container = element('validation-units');
  container.replaceChildren();
  const focusIndex = validationFocusIndex();

  queue.units.forEach((unit, index) => {
    const article = document.createElement('article');
    article.className = 'validation-unit';
    article.setAttribute('data-testid', 'validation-context');
    article.dataset.unitId = unit.id;
    article.dataset.startOffset = String(unit.startOffset);
    article.dataset.endOffset = String(unit.endOffset);
    article.dataset.focus = index === focusIndex ? 'true' : 'false';
    article.dataset.position =
      index < focusIndex ? 'previous' : index > focusIndex ? 'next' : 'focus';
    if (index < focusIndex) {
      article.classList.add('is-previous');
    } else if (index > focusIndex) {
      article.classList.add('is-next');
    } else {
      article.classList.add('is-focus');
      article.setAttribute('aria-current', 'true');
    }

    const head = document.createElement('div');
    head.className = 'validation-unit-head';
    const id = document.createElement('span');
    id.className = 'unit-id';
    id.textContent = unit.displayId;
    const note = document.createElement('span');
    note.className = 'unit-note';
    note.textContent = unit.speakerTurnNote || 'sem marcador de turno';
    const progress = document.createElement('span');
    progress.className = 'unit-note';
    progress.textContent = `${unit.reviewedCount} de ${unit.totalCount} revisada(s)`;
    head.append(id, note, progress);
    article.append(head);

    appendValidationText(article, unit, index === focusIndex);
    container.append(article);
  });
}

function appendValidationText(
  container: HTMLElement,
  unit: ValidationContextUnitView,
  isFocus: boolean,
): void {
  const span = document.createElement('span');
  span.className = 'validation-unit-text';
  span.setAttribute('data-unit-text', '');
  span.dataset.start = String(unit.startOffset);
  span.dataset.unitId = unit.id;

  const text = unit.excerptText;
  const textLength = countCodePoints(text);
  const ranges = unit.suggestions
    .filter((suggestion) => suggestion.reviewStatus !== 'rejeitada')
    .map((suggestion) => {
      const startRel = Math.max(0, suggestion.startOffset - unit.startOffset);
      const endRel = Math.min(textLength, suggestion.endOffset - unit.startOffset);
      return {
        suggestion,
        startRel,
        endRel,
        startUtf16: codePointOffsetToUtf16(text, startRel),
        endUtf16: codePointOffsetToUtf16(text, endRel),
      };
    })
    .filter((range) => range.endRel > range.startRel);

  const draft =
    isFocus && validationEditDraft?.contextUnitId === unit.id
      ? validationEditDraft
      : null;
  let draftStartUtf16: number | null = null;
  let draftEndUtf16: number | null = null;
  if (draft) {
    const startRel = Math.max(0, draft.startOffset - unit.startOffset);
    const endRel = Math.min(textLength, draft.endOffset - unit.startOffset);
    draftStartUtf16 = codePointOffsetToUtf16(text, startRel);
    draftEndUtf16 = codePointOffsetToUtf16(text, endRel);
  }

  const boundaries = new Set<number>([0, text.length]);
  for (const range of ranges) {
    boundaries.add(range.startUtf16);
    boundaries.add(range.endUtf16);
  }
  if (draftStartUtf16 !== null) {
    boundaries.add(draftStartUtf16);
  }
  if (draftEndUtf16 !== null) {
    boundaries.add(draftEndUtf16);
  }
  const sorted = Array.from(boundaries).sort((left, right) => left - right);

  for (let index = 0; index < sorted.length - 1; index += 1) {
    const start = sorted[index]!;
    const end = sorted[index + 1]!;
    if (end <= start) {
      continue;
    }

    if (draftStartUtf16 !== null && start === draftStartUtf16) {
      span.append(createValidationHandle(unit, 'start'));
    }

    const active = ranges
      .filter((range) => range.startUtf16 <= start && range.endUtf16 >= end)
      .sort((left, right) => {
        const priority = (suggestion: ValidationSuggestionView): number => {
          if (suggestion.source === 'manual') {
            return 0;
          }
          return suggestion.reviewStatus === 'pendente_ia' ? 1 : 2;
        };
        return priority(left.suggestion) - priority(right.suggestion);
      });
    const content = text.slice(start, end);

    if (active.length === 0) {
      span.append(document.createTextNode(content));
    } else {
      const primary = active[0]!.suggestion;
      const highlight = document.createElement('span');
      highlight.className =
        primary.reviewStatus === 'validada'
          ? 'validation-highlight is-validated'
          : 'validation-highlight is-pending';
      if (primary.source === 'manual') {
        highlight.classList.add('is-manual');
      }
      if (
        draftStartUtf16 !== null &&
        draftEndUtf16 !== null &&
        start >= draftStartUtf16 &&
        end <= draftEndUtf16
      ) {
        highlight.classList.add('is-draft');
      }
      highlight.style.setProperty('--highlight-color', primary.colorHex);
      highlight.setAttribute('data-testid', 'validation-highlight');
      highlight.dataset.suggestionId = primary.suggestionId;
      highlight.dataset.source = primary.source;
      highlight.dataset.status = primary.reviewStatus;
      highlight.dataset.colorHex = primary.colorHex;
      highlight.setAttribute('role', 'button');
      highlight.tabIndex = 0;
      const description = highlightDescription(primary);
      highlight.setAttribute('aria-label', description);
      highlight.title = description;
      highlight.textContent = content;
      highlight.addEventListener('click', () => {
        openValidationSuggestion(primary.suggestionId);
      });
      highlight.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openValidationSuggestion(primary.suggestionId);
        }
      });
      span.append(highlight);
    }

    if (draftEndUtf16 !== null && end === draftEndUtf16) {
      span.append(createValidationHandle(unit, 'end'));
    }
  }

  container.append(span);
}

function createValidationHandle(
  unit: ValidationContextUnitView,
  edge: 'start' | 'end',
): HTMLElement {
  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = `validation-handle validation-handle-${edge}`;
  handle.setAttribute('data-testid', `validation-handle-${edge}`);
  handle.setAttribute(
    'aria-label',
    edge === 'start'
      ? 'Arraste para ajustar o início do recorte'
      : 'Arraste para ajustar o fim do recorte',
  );
  handle.title =
    edge === 'start'
      ? 'Arraste para ajustar o início do recorte'
      : 'Arraste para ajustar o fim do recorte';
  // O glifo é desenhado por CSS para não virar nó de texto: assim ele não
  // desloca os offsets de código do ponto calculado pela seleção do mouse.
  handle.addEventListener('pointerdown', (event: PointerEvent) => {
    startValidationHandleDrag(event, unit, edge);
  });
  return handle;
}

function startValidationHandleDrag(
  event: PointerEvent,
  unit: ValidationContextUnitView,
  edge: 'start' | 'end',
): void {
  if (event.button !== 0 || !validationEditDraft) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  document.body.classList.add('dragging-validation-handle');

  const onMove = (moveEvent: PointerEvent): void => {
    const draft = validationEditDraft;
    if (!draft) {
      return;
    }
    const offset = caretOffsetAt(moveEvent.clientX, moveEvent.clientY);
    if (offset === null) {
      return;
    }
    if (edge === 'start') {
      draft.startOffset = Math.max(
        unit.startOffset,
        Math.min(offset, draft.endOffset - 1),
      );
    } else {
      draft.endOffset = Math.max(
        draft.startOffset + 1,
        Math.min(offset, unit.endOffset),
      );
    }
    renderValidation();
  };
  const onUp = (): void => {
    window.removeEventListener('pointermove', onMove);
    document.body.classList.remove('dragging-validation-handle');
    setValidationMessage(
      'Recorte ajustado. Confira o trecho no cartão e clique em “Salvar edição”.',
      'info',
    );
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp, { once: true });
}

function renderValidationCards(unit: ValidationContextUnitView | null): void {
  const container = element('validation-cards');
  container.replaceChildren();

  if (!unit) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'Nenhuma Unidade de Contexto em foco.';
    container.append(empty);
    return;
  }

  if (unit.suggestions.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent =
      'Nenhuma sugestão de código da IA nesta Unidade de Contexto.';
    container.append(empty);
    return;
  }

  for (const suggestion of unit.suggestions) {
    if (
      validationEditDraft &&
      validationEditDraft.contextUnitId === unit.id &&
      validationEditDraft.suggestionId === suggestion.suggestionId
    ) {
      container.append(createValidationEditCard(suggestion));
    } else {
      container.append(createValidationCard(suggestion));
    }
  }
}

function validationButton(
  label: string,
  testId: string,
  className: string,
  handler: () => void,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.setAttribute('data-testid', testId);
  button.addEventListener('click', handler);
  return button;
}

function createValidationCard(
  suggestion: ValidationSuggestionView,
): HTMLElement {
  const card = document.createElement('article');
  card.className = `validation-card status-${suggestion.reviewStatus}`;
  card.setAttribute('data-testid', 'validation-card');
  card.dataset.suggestionId = suggestion.suggestionId;
  card.dataset.status = suggestion.reviewStatus;
  card.dataset.source = suggestion.source;
  card.dataset.codeName = suggestion.codeName;
  if (suggestion.source === 'manual') {
    card.classList.add('is-manual');
  }
  if (validationSelectedSuggestionId === suggestion.suggestionId) {
    card.classList.add('is-selected');
  }

  const head = document.createElement('div');
  head.className = 'validation-card-head';
  const code = document.createElement('strong');
  code.className = 'validation-code';
  code.textContent = suggestion.codeName;
  code.setAttribute('data-testid', 'validation-card-code');
  const status = document.createElement('span');
  status.className = 'validation-status';
  status.textContent = suggestion.reviewStatusLabel;
  status.setAttribute('data-testid', 'validation-card-status');
  head.append(code, status);

  const source = document.createElement('span');
  source.className = 'validation-source';
  source.setAttribute('data-testid', 'validation-card-source');
  source.textContent =
    suggestion.source === 'manual' ? 'Manual do pesquisador' : 'Sugestão da IA';
  head.append(source);

  const path = document.createElement('p');
  path.className = 'validation-path';
  path.textContent = categoryPath(suggestion);
  path.setAttribute('data-testid', 'validation-card-category');

  const quote = document.createElement('blockquote');
  quote.className = 'validation-quote';
  quote.textContent = `“${suggestion.verbatimText}”`;
  quote.setAttribute('data-testid', 'validation-quote');

  const justification = document.createElement('p');
  justification.className = 'validation-justification';
  justification.textContent = suggestion.justificationText;
  justification.setAttribute('data-testid', 'validation-justification');

  if (suggestion.source === 'manual') {
    const note = document.createElement('p');
    note.className = 'validation-manual-note';
    note.setAttribute('data-testid', 'validation-manual-note');
    note.textContent =
      'Codificação manual já validada. Não há decisão de IA pendente neste cartão.';
    card.append(head, path, quote, justification, note);
    return card;
  }

  const actions = document.createElement('div');
  actions.className = 'row validation-card-actions';
  const accept = validationButton(
    'Aceitar',
    'validation-accept',
    '',
    () => {
      void acceptValidationSuggestion(suggestion.suggestionId);
    },
  );
  accept.disabled = suggestion.decisionStatus === 'aceita';
  const edit = validationButton(
    'Editar',
    'validation-edit',
    'secondary',
    () => {
      startValidationEdit(suggestion);
    },
  );
  const reject = validationButton(
    'Rejeitar',
    'validation-reject',
    'secondary',
    () => {
      void rejectValidationSuggestion(suggestion.suggestionId);
    },
  );
  reject.disabled = suggestion.decisionStatus === 'rejeitada';
  actions.append(accept, edit, reject);

  card.append(head, path, quote, justification, actions);
  return card;
}

function createValidationEditCard(
  suggestion: ValidationSuggestionView,
): HTMLElement {
  const draft = validationEditDraft;
  if (!draft) {
    return createValidationCard(suggestion);
  }

  const card = document.createElement('article');
  card.className = 'validation-card is-editing';
  card.setAttribute('data-testid', 'validation-card');
  card.dataset.suggestionId = suggestion.suggestionId;
  card.dataset.status = suggestion.reviewStatus;
  card.dataset.codeName = draft.codeName;
  if (validationSelectedSuggestionId === suggestion.suggestionId) {
    card.classList.add('is-selected');
  }

  const title = document.createElement('h4');
  title.textContent = 'Editar sugestão';
  card.append(title);

  const codeField = document.createElement('div');
  codeField.className = 'field';
  const codeLabel = document.createElement('label');
  codeLabel.htmlFor = 'validation-edit-code';
  codeLabel.textContent = 'Código';
  const codeInput = document.createElement('input');
  codeInput.id = 'validation-edit-code';
  codeInput.setAttribute('data-testid', 'validation-edit-code');
  codeInput.type = 'text';
  codeInput.value = draft.codeName;
  codeInput.addEventListener('input', () => {
    draft.codeName = codeInput.value;
  });
  codeField.append(codeLabel, codeInput);

  const categoryField = document.createElement('div');
  categoryField.className = 'field';
  const categoryLabel = document.createElement('label');
  categoryLabel.htmlFor = 'validation-edit-category';
  categoryLabel.textContent = 'Categoria (nível 1)';
  const categoryInput = document.createElement('input');
  categoryInput.id = 'validation-edit-category';
  categoryInput.setAttribute('data-testid', 'validation-edit-category');
  categoryInput.type = 'text';
  categoryInput.value = draft.categoryName;
  categoryInput.addEventListener('input', () => {
    draft.categoryName = categoryInput.value;
  });
  categoryField.append(categoryLabel, categoryInput);

  const subcategoryField = document.createElement('div');
  subcategoryField.className = 'field';
  const subcategoryLabel = document.createElement('label');
  subcategoryLabel.htmlFor = 'validation-edit-subcategory';
  subcategoryLabel.textContent = 'Subcategoria (nível 2, opcional)';
  const subcategoryInput = document.createElement('input');
  subcategoryInput.id = 'validation-edit-subcategory';
  subcategoryInput.setAttribute('data-testid', 'validation-edit-subcategory');
  subcategoryInput.type = 'text';
  subcategoryInput.value = draft.subcategoryName;
  subcategoryInput.addEventListener('input', () => {
    draft.subcategoryName = subcategoryInput.value;
  });
  subcategoryField.append(subcategoryLabel, subcategoryInput);

  const preview = document.createElement('p');
  preview.className = 'validation-edit-preview';
  preview.setAttribute('data-testid', 'validation-edit-preview');
  preview.textContent = `Trecho em edição: “${validationDraftText(suggestion, draft)}”`;

  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent =
    'Arraste as pontas do grifo no texto à esquerda ou selecione um novo trecho com o mouse dentro desta Unidade de Contexto. A Categoria e a Subcategoria são criadas ou reaproveitadas ao salvar.';

  const actions = document.createElement('div');
  actions.className = 'row validation-card-actions';
  const save = validationButton(
    'Salvar edição',
    'validation-save-edit',
    '',
    () => {
      void saveValidationEdit();
    },
  );
  const cancel = validationButton(
    'Cancelar',
    'validation-cancel-edit',
    'secondary',
    () => {
      validationEditDraft = null;
      setValidationMessage('', null);
      renderValidation();
    },
  );
  actions.append(save, cancel);

  card.append(
    codeField,
    categoryField,
    subcategoryField,
    preview,
    hint,
    actions,
  );
  return card;
}

function validationDraftText(
  suggestion: ValidationSuggestionView,
  draft: ValidationEditDraft,
): string {
  const unit = validationQueue?.units.find(
    (item) => item.id === draft.contextUnitId,
  );
  if (!unit) {
    return suggestion.verbatimText;
  }
  const startRel = Math.max(0, draft.startOffset - unit.startOffset);
  const endRel = Math.min(countCodePoints(unit.excerptText), draft.endOffset - unit.startOffset);
  if (endRel <= startRel) {
    return '';
  }
  return codePointSlice(unit.excerptText, startRel, endRel);
}

function codePointSlice(text: string, start: number, end: number): string {
  const startUtf16 = codePointOffsetToUtf16(text, Math.max(0, start));
  const endUtf16 = codePointOffsetToUtf16(text, Math.max(start, end));
  return text.slice(startUtf16, endUtf16);
}

function startValidationEdit(suggestion: ValidationSuggestionView): void {
  validationSelectedSuggestionId = suggestion.suggestionId;
  manualCodingDraft = null;
  validationEditDraft = {
    suggestionId: suggestion.suggestionId,
    contextUnitId: suggestion.contextUnitId,
    startOffset: suggestion.startOffset,
    endOffset: suggestion.endOffset,
    codeName: suggestion.codeName,
    categoryName: suggestion.categoryName,
    subcategoryName: suggestion.subcategoryName,
  };
  renderValidation();
  setValidationMessage(
    'Edição aberta. Ajuste o recorte no texto ou selecione outro trecho com o mouse, altere os campos e clique em “Salvar edição”.',
    'info',
  );
}

/* Codificação manual e Gaveta da Árvore (etapa 5b) */

function manualDraftPreviewText(
  unit: ValidationContextUnitView,
  draft: ManualCodingDraft,
): string {
  const textLength = countCodePoints(unit.excerptText);
  const startRel = Math.max(0, draft.startOffset - unit.startOffset);
  const endRel = Math.min(textLength, draft.endOffset - unit.startOffset);
  if (endRel <= startRel) {
    return '';
  }
  return codePointSlice(unit.excerptText, startRel, endRel);
}

function setDrawerMessage(
  text: string,
  kind: 'info' | 'error' | 'success' | null,
): void {
  setMessage(element('validation-drawer-message'), text, kind);
}

function openManualCoding(): void {
  const unit = currentValidationUnit();
  if (!unit) {
    setValidationMessage(
      'Abra uma Unidade de Contexto na fila antes de codificar manualmente.',
      'error',
    );
    return;
  }
  validationEditDraft = null;
  let startOffset = unit.startOffset;
  let endOffset = unit.endOffset;
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
    const offsets = rangeOffsetsInUnit(selection.getRangeAt(0), unit);
    if (offsets && offsets.end > offsets.start) {
      startOffset = offsets.start;
      endOffset = offsets.end;
    }
  }
  manualCodingDraft = {
    contextUnitId: unit.id,
    startOffset,
    endOffset,
    mode: 'new',
    codeId: '',
    codeName: '',
    categoryName: '',
    subcategoryName: '',
    originType: 'indutivo',
  };
  renderValidation();
  setValidationMessage(
    'Codificação manual aberta. Selecione outro trecho dentro desta Unidade de Contexto ou confira o recorte e preencha o Código.',
    'info',
  );
  requestAnimationFrame(() => {
    element('validation-manual-form').scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  });
}

function renderValidationManualForm(
  unit: ValidationContextUnitView | null,
): void {
  const container = element('validation-manual-form');
  container.replaceChildren();
  const draft = manualCodingDraft;
  if (!unit || !draft || draft.contextUnitId !== unit.id) {
    container.hidden = true;
    return;
  }
  container.hidden = false;

  const title = document.createElement('h4');
  title.textContent = 'Codificar manualmente este contexto';
  container.append(title);

  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent =
    'Selecione um trecho no texto à esquerda ou use o recorte atual. A Unidade de Registro será salva já validada, com origem manual do pesquisador.';
  container.append(hint);

  const preview = document.createElement('p');
  preview.className = 'validation-manual-preview';
  preview.setAttribute('data-testid', 'validation-manual-preview');
  const text = manualDraftPreviewText(unit, draft);
  preview.textContent = text
    ? `Trecho selecionado: “${text}” (posições ${draft.startOffset}–${draft.endOffset})`
    : 'Nenhum trecho selecionado. Selecione uma passagem com texto.';
  container.append(preview);

  const modeField = document.createElement('div');
  modeField.className = 'field';
  const modeLabel = document.createElement('label');
  modeLabel.htmlFor = 'validation-manual-mode';
  modeLabel.textContent = 'Como codificar';
  const modeSelect = document.createElement('select');
  modeSelect.id = 'validation-manual-mode';
  modeSelect.setAttribute('data-testid', 'validation-manual-mode');
  const newOption = document.createElement('option');
  newOption.value = 'new';
  newOption.textContent = 'Criar um novo Código';
  const existingOption = document.createElement('option');
  existingOption.value = 'existing';
  existingOption.textContent = 'Usar um Código existente';
  modeSelect.append(newOption, existingOption);
  modeSelect.value = draft.mode;
  modeSelect.addEventListener('change', () => {
    draft.mode = modeSelect.value === 'existing' ? 'existing' : 'new';
    renderValidationManualForm(currentValidationUnit());
  });
  modeField.append(modeLabel, modeSelect);
  container.append(modeField);

  if (draft.mode === 'existing') {
    const codeField = document.createElement('div');
    codeField.className = 'field';
    const codeLabel = document.createElement('label');
    codeLabel.htmlFor = 'validation-manual-code';
    codeLabel.textContent = 'Código existente';
    const select = document.createElement('select');
    select.id = 'validation-manual-code';
    select.setAttribute('data-testid', 'validation-manual-code');
    const codes = categoryTree
      ? flattenTree(categoryTree).filter((node) => node.kind === 'code')
      : [];
    if (codes.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'Nenhum Código cadastrado ainda';
      select.append(option);
    } else {
      for (const code of codes) {
        const option = document.createElement('option');
        option.value = code.id;
        option.textContent = `${code.name} — ${drawerNodePath(categoryTree!, code)}`;
        select.append(option);
      }
      if (codes.some((code) => code.id === draft.codeId)) {
        select.value = draft.codeId;
      } else {
        draft.codeId = codes[0]!.id;
        select.value = draft.codeId;
      }
    }
    select.addEventListener('change', () => {
      draft.codeId = select.value;
    });
    codeField.append(codeLabel, select);
    container.append(codeField);
  } else {
    const codeField = document.createElement('div');
    codeField.className = 'field';
    const codeLabel = document.createElement('label');
    codeLabel.htmlFor = 'validation-manual-code-name';
    codeLabel.textContent = 'Nome do novo Código';
    const codeInput = document.createElement('input');
    codeInput.id = 'validation-manual-code-name';
    codeInput.setAttribute('data-testid', 'validation-manual-code-name');
    codeInput.type = 'text';
    codeInput.value = draft.codeName;
    codeInput.addEventListener('input', () => {
      draft.codeName = codeInput.value;
    });
    codeField.append(codeLabel, codeInput);
    container.append(codeField);

    const categoryField = document.createElement('div');
    categoryField.className = 'field';
    const categoryLabel = document.createElement('label');
    categoryLabel.htmlFor = 'validation-manual-category';
    categoryLabel.textContent = 'Categoria principal (nível 1, opcional)';
    const categoryInput = document.createElement('input');
    categoryInput.id = 'validation-manual-category';
    categoryInput.setAttribute('data-testid', 'validation-manual-category');
    categoryInput.type = 'text';
    categoryInput.value = draft.categoryName;
    categoryInput.addEventListener('input', () => {
      draft.categoryName = categoryInput.value;
    });
    categoryField.append(categoryLabel, categoryInput);
    container.append(categoryField);

    const subcategoryField = document.createElement('div');
    subcategoryField.className = 'field';
    const subcategoryLabel = document.createElement('label');
    subcategoryLabel.htmlFor = 'validation-manual-subcategory';
    subcategoryLabel.textContent = 'Subcategoria (nível 2, opcional)';
    const subcategoryInput = document.createElement('input');
    subcategoryInput.id = 'validation-manual-subcategory';
    subcategoryInput.setAttribute(
      'data-testid',
      'validation-manual-subcategory',
    );
    subcategoryInput.type = 'text';
    subcategoryInput.value = draft.subcategoryName;
    subcategoryInput.addEventListener('input', () => {
      draft.subcategoryName = subcategoryInput.value;
    });
    subcategoryField.append(subcategoryLabel, subcategoryInput);
    container.append(subcategoryField);

    const originField = document.createElement('div');
    originField.className = 'field';
    const originLabel = document.createElement('label');
    originLabel.htmlFor = 'validation-manual-origin';
    originLabel.textContent = 'Origem do novo Código';
    const originSelect = document.createElement('select');
    originSelect.id = 'validation-manual-origin';
    originSelect.setAttribute('data-testid', 'validation-manual-origin');
    const inductive = document.createElement('option');
    inductive.value = 'indutivo';
    inductive.textContent = 'Indutivo (nasce do material)';
    const apriori = document.createElement('option');
    apriori.value = 'a_priori';
    apriori.textContent = 'A priori (vem do referencial teórico)';
    originSelect.append(inductive, apriori);
    originSelect.value = draft.originType;
    originSelect.addEventListener('change', () => {
      draft.originType =
        originSelect.value === 'a_priori' ? 'a_priori' : 'indutivo';
    });
    originField.append(originLabel, originSelect);
    container.append(originField);
  }

  const actions = document.createElement('div');
  actions.className = 'row validation-card-actions';
  const save = validationButton(
    'Salvar codificação manual',
    'validation-manual-save',
    '',
    () => {
      void saveManualCoding();
    },
  );
  const drawer = validationButton(
    'Escolher Categoria na árvore',
    'validation-manual-drawer-open',
    'secondary',
    () => {
      openValidationDrawer();
    },
  );
  const cancel = validationButton(
    'Cancelar',
    'validation-manual-cancel',
    'secondary',
    () => {
      manualCodingDraft = null;
      setValidationMessage('', null);
      renderValidation();
    },
  );
  actions.append(save, drawer, cancel);
  container.append(actions);
}

async function saveManualCoding(): Promise<void> {
  const draft = manualCodingDraft;
  const unit = currentValidationUnit();
  if (!draft || !unit || draft.contextUnitId !== unit.id || validationBusy) {
    return;
  }
  if (draft.endOffset <= draft.startOffset) {
    setValidationMessage(
      'Selecione um trecho com pelo menos um caractere para codificar.',
      'error',
    );
    return;
  }
  const request: CreateManualCodingRequest = {
    contextUnitId: unit.id,
    startOffset: draft.startOffset,
    endOffset: draft.endOffset,
  };
  if (draft.mode === 'existing') {
    if (!draft.codeId) {
      setValidationMessage(
        'Escolha um Código existente ou crie um novo Código.',
        'error',
      );
      return;
    }
    request.codeId = draft.codeId;
  } else {
    if (!draft.codeName.trim()) {
      setValidationMessage(
        'Informe o nome do novo Código antes de salvar a codificação manual.',
        'error',
      );
      return;
    }
    if (!draft.categoryName.trim() && draft.subcategoryName.trim()) {
      setValidationMessage(
        'Informe a Categoria principal antes de criar uma Subcategoria (máximo de 2 níveis).',
        'error',
      );
      return;
    }
    request.codeName = draft.codeName;
    request.categoryName = draft.categoryName;
    request.subcategoryName = draft.subcategoryName;
    request.originType = draft.originType;
  }

  validationBusy = true;
  try {
    const queue = await unwrap(api.createManualCoding(request));
    manualCodingDraft = null;
    applyValidationQueue(queue, true);
    setValidationMessage(
      'Codificação manual salva: o trecho já está validado, ligado ao Código e registrado na trilha de auditoria.',
      'success',
    );
    void refreshPendingGeneration();
    if (!element('audit-panel').hidden) {
      void refreshAuditTrail();
    }
    void refreshCategoryTree();
    void refreshExportReadiness();
  } catch (error) {
    showError(element('validation-message'), error);
  } finally {
    validationBusy = false;
  }
}

function normalizedSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function drawerNodePath(
  tree: CategoryTreeView,
  node: CategoryTreeNodeView,
): string {
  const flat = flattenTree(tree);
  if (node.kind === 'category') {
    return node.name;
  }
  if (node.kind === 'subcategory') {
    const parent = flat.find((candidate) => candidate.id === node.parentId);
    return parent ? `${parent.name} > ${node.name}` : node.name;
  }
  const parent = node.categoryId
    ? flat.find((candidate) => candidate.id === node.categoryId)
    : null;
  if (!parent) {
    return `Sem categoria > ${node.name}`;
  }
  if (parent.kind === 'subcategory') {
    const root = flat.find((candidate) => candidate.id === parent.parentId);
    return `${root ? `${root.name} > ` : ''}${parent.name} > ${node.name}`;
  }
  return `${parent.name} > ${node.name}`;
}

function filterDrawerNode(
  node: CategoryTreeNodeView,
  query: string,
): CategoryTreeNodeView | null {
  const children = node.children
    .map((child) => filterDrawerNode(child, query))
    .filter((child): child is CategoryTreeNodeView => child !== null);
  if (normalizedSearch(node.name).includes(query) || children.length > 0) {
    return { ...node, children };
  }
  return null;
}

function filteredDrawerTree(tree: CategoryTreeView): CategoryTreeView {
  const query = normalizedSearch(drawerSearch);
  if (!query) {
    return tree;
  }
  return {
    categories: tree.categories
      .map((node) => filterDrawerNode(node, query))
      .filter((node): node is CategoryTreeNodeView => node !== null),
    uncategorizedCodes: tree.uncategorizedCodes
      .map((node) => filterDrawerNode(node, query))
      .filter((node): node is CategoryTreeNodeView => node !== null),
    totalValidated: tree.totalValidated,
  };
}

function openValidationDrawer(): void {
  if (!validationQueue) {
    setValidationMessage(
      'Abra a fila de validação antes de usar a Gaveta da Árvore.',
      'error',
    );
    return;
  }
  validationDrawerOpen = true;
  element('validation-drawer').hidden = false;
  renderValidationDrawer();
  setDrawerMessage('', null);
  void refreshCategoryTree();
  requestAnimationFrame(() => {
    element<HTMLInputElement>('validation-drawer-search').focus();
  });
}

function closeValidationDrawer(): void {
  validationDrawerOpen = false;
  drawerCreateMode = null;
  element('validation-drawer').hidden = true;
}

function selectDrawerNode(node: CategoryTreeNodeView): void {
  drawerSelectedNodeId = node.id;
  renderValidationDrawer();
}

function useDrawerCategory(): void {
  const tree = categoryTree;
  const node = tree && drawerSelectedNodeId
    ? findTreeNode(tree, drawerSelectedNodeId)
    : null;
  if (!tree || !node) {
    setDrawerMessage('Selecione um nó da árvore primeiro.', 'error');
    return;
  }
  const path = drawerCategoryPath(tree, node);
  let applied = false;
  if (manualCodingDraft) {
    manualCodingDraft.categoryName = path.categoryName;
    manualCodingDraft.subcategoryName = path.subcategoryName;
    if (manualCodingDraft.mode === 'existing') {
      if (node.kind === 'code') {
        // Quem já escolheu "Usar um Código existente" reaproveita este Código.
        manualCodingDraft.codeId = node.id;
      } else {
        manualCodingDraft.mode = 'new';
        manualCodingDraft.codeId = '';
      }
    }
    // No modo "Criar um novo Código" o nome digitado é preservado; a Gaveta só
    // define onde ele ficará na árvore.
    applied = true;
  }
  if (validationEditDraft) {
    validationEditDraft.categoryName = path.categoryName;
    validationEditDraft.subcategoryName = path.subcategoryName;
    applied = true;
  }
  if (!applied) {
    setDrawerMessage(
      'Abra a codificação manual ou a edição de um cartão para aplicar esta Categoria.',
      'error',
    );
    return;
  }
  closeValidationDrawer();
  renderValidation();
  setValidationMessage(
    `Categoria aplicada: ${path.categoryName || 'Sem Categoria'}${path.subcategoryName ? ` > ${path.subcategoryName}` : ''}.`,
    'success',
  );
}

function drawerCategoryPath(
  tree: CategoryTreeView,
  node: CategoryTreeNodeView,
): { categoryName: string; subcategoryName: string } {
  if (node.kind === 'category') {
    return { categoryName: node.name, subcategoryName: '' };
  }
  if (node.kind === 'subcategory') {
    const parent = node.parentId ? findTreeNode(tree, node.parentId) : null;
    return {
      categoryName: parent?.name ?? '',
      subcategoryName: node.name,
    };
  }
  const parent = node.categoryId ? findTreeNode(tree, node.categoryId) : null;
  if (!parent) {
    return { categoryName: '', subcategoryName: '' };
  }
  if (parent.kind === 'subcategory') {
    const root = parent.parentId
      ? findTreeNode(tree, parent.parentId)
      : null;
    return {
      categoryName: root?.name ?? '',
      subcategoryName: parent.name,
    };
  }
  return { categoryName: parent.name, subcategoryName: '' };
}

function renderValidationDrawer(): void {
  if (!validationDrawerOpen) {
    return;
  }
  const tree = categoryTree;
  const container = element('validation-drawer-tree');
  container.replaceChildren();

  if (!tree) {
    const loading = document.createElement('p');
    loading.className = 'hint';
    loading.textContent = 'Carregando a árvore de categorias…';
    container.append(loading);
  } else {
    const filtered = filteredDrawerTree(tree);
    const hasNodes =
      filtered.categories.length > 0 ||
      filtered.uncategorizedCodes.length > 0;
    if (!hasNodes) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = normalizedSearch(drawerSearch)
        ? 'Nenhuma Categoria, Subcategoria ou Código corresponde à busca.'
        : 'Nenhuma Categoria ou Código ainda. Use os botões acima para criar.';
      container.append(empty);
    } else {
      container.append(renderDrawerList(filtered.categories, true));
      if (filtered.uncategorizedCodes.length > 0) {
        const heading = document.createElement('h4');
        heading.textContent = 'Códigos sem categoria';
        container.append(
          heading,
          renderDrawerList(filtered.uncategorizedCodes, true),
        );
      }
    }
  }

  const selected =
    tree && drawerSelectedNodeId
      ? findTreeNode(tree, drawerSelectedNodeId)
      : null;
  if (!selected && drawerSelectedNodeId) {
    drawerSelectedNodeId = null;
  }
  const selection = element('validation-drawer-selection');
  selection.textContent = selected
    ? `Selecionado: ${drawerNodePath(tree!, selected)} · ${treeCountLabel(selected.validatedCount)}.`
    : 'Selecione uma Categoria, Subcategoria ou Código.';
  element<HTMLButtonElement>('validation-drawer-use').disabled =
    !selected || (!manualCodingDraft && !validationEditDraft);

  renderDrawerCreateForm();
}

function renderDrawerList(
  nodes: CategoryTreeNodeView[],
  isRoot: boolean,
): HTMLUListElement {
  const list = document.createElement('ul');
  list.className = isRoot ? 'drawer-list is-root' : 'drawer-list';
  list.setAttribute('role', 'group');
  for (const node of nodes) {
    list.append(createDrawerNode(node));
  }
  return list;
}

function createDrawerNode(node: CategoryTreeNodeView): HTMLLIElement {
  const item = document.createElement('li');
  item.className = `drawer-node drawer-node-${node.kind}`;
  item.setAttribute('data-testid', 'drawer-tree-node');
  item.dataset.nodeId = node.id;
  item.dataset.nodeKind = node.kind;
  item.dataset.nodeName = node.name;
  item.dataset.validatedCount = String(node.validatedCount);
  if (drawerSelectedNodeId === node.id) {
    item.classList.add('is-selected');
  }

  const row = document.createElement('div');
  row.className = 'drawer-node-row';
  const label = document.createElement('button');
  label.type = 'button';
  label.className = 'drawer-node-label';
  label.setAttribute('data-testid', 'drawer-tree-select');
  const kind = document.createElement('span');
  kind.className = 'drawer-node-kind';
  kind.textContent =
    node.kind === 'code'
      ? 'Código'
      : node.kind === 'subcategory'
        ? 'Subcategoria'
        : 'Categoria';
  const name = document.createElement('span');
  name.setAttribute('data-testid', 'drawer-tree-node-name');
  name.textContent = node.name;
  label.append(kind, name);
  label.addEventListener('click', () => {
    selectDrawerNode(node);
  });
  const count = document.createElement('span');
  count.className = 'drawer-node-count';
  count.setAttribute('data-testid', 'drawer-tree-count');
  count.textContent = String(node.validatedCount);
  count.title = treeCountLabel(node.validatedCount);
  row.append(label, count);
  item.append(row);

  if (node.children.length > 0) {
    item.append(renderDrawerList(node.children, false));
  }
  return item;
}

function renderDrawerCreateForm(): void {
  const container = element('validation-drawer-create');
  const mode = drawerCreateMode;
  if (!mode) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  const title = element('validation-drawer-create-title');
  title.textContent =
    mode === 'category'
      ? 'Nova Categoria principal'
      : mode === 'subcategory'
        ? 'Nova Subcategoria'
        : 'Novo Código a priori';

  const nameInput = element<HTMLInputElement>('validation-drawer-create-name');
  nameInput.value = drawerCreateName;

  const parentField = element('validation-drawer-create-parent-field');
  const parentSelect = element<HTMLSelectElement>(
    'validation-drawer-create-parent',
  );
  parentSelect.replaceChildren();
  const tree = categoryTree;
  if (mode === 'category' || !tree) {
    parentField.hidden = true;
  } else {
    parentField.hidden = false;
    if (mode === 'subcategory') {
      for (const root of tree.categories) {
        const option = document.createElement('option');
        option.value = root.id;
        option.textContent = root.name;
        parentSelect.append(option);
      }
    } else {
      const none = document.createElement('option');
      none.value = '';
      none.textContent = 'Sem categoria';
      parentSelect.append(none);
      for (const root of tree.categories) {
        const rootOption = document.createElement('option');
        rootOption.value = root.id;
        rootOption.textContent = root.name;
        parentSelect.append(rootOption);
        for (const child of root.children) {
          if (child.kind !== 'subcategory') {
            continue;
          }
          const subOption = document.createElement('option');
          subOption.value = child.id;
          subOption.textContent = `${root.name} > ${child.name}`;
          parentSelect.append(subOption);
        }
      }
    }
    const options = Array.from(parentSelect.options).map(
      (option) => option.value,
    );
    if (!options.includes(drawerCreateParentId)) {
      drawerCreateParentId = options[0] ?? '';
    }
    parentSelect.value = drawerCreateParentId;
  }
}

function startDrawerCreate(mode: DrawerCreateMode): void {
  drawerCreateMode = mode;
  drawerCreateName = '';
  const tree = categoryTree;
  const selected =
    tree && drawerSelectedNodeId ? findTreeNode(tree, drawerSelectedNodeId) : null;
  if (mode === 'subcategory') {
    drawerCreateParentId =
      selected?.kind === 'category'
        ? selected.id
        : selected?.kind === 'subcategory'
          ? (selected.parentId ?? '')
          : (tree?.categories[0]?.id ?? '');
  } else if (mode === 'code') {
    drawerCreateParentId =
      selected?.kind === 'category' || selected?.kind === 'subcategory'
        ? selected.id
        : selected?.kind === 'code'
          ? (selected.categoryId ?? '')
          : '';
  } else {
    drawerCreateParentId = '';
  }
  renderValidationDrawer();
  requestAnimationFrame(() => {
    element<HTMLInputElement>('validation-drawer-create-name').focus();
  });
}

async function confirmDrawerCreate(): Promise<void> {
  const mode = drawerCreateMode;
  if (!mode || drawerBusy) {
    return;
  }
  const name = drawerCreateName.trim();
  if (!name) {
    setDrawerMessage('Informe o nome antes de criar.', 'error');
    return;
  }
  if (mode === 'subcategory' && !drawerCreateParentId) {
    setDrawerMessage(
      'Escolha uma Categoria principal para receber a Subcategoria.',
      'error',
    );
    return;
  }
  drawerBusy = true;
  try {
    let tree: CategoryTreeView;
    if (mode === 'category') {
      const request: CreateCategoryRequest = {
        name,
        originType: 'a_priori',
      };
      tree = await unwrap(api.createCategory(request));
    } else if (mode === 'subcategory') {
      const request: CreateCategoryRequest = {
        name,
        parentId: drawerCreateParentId,
        originType: 'a_priori',
      };
      tree = await unwrap(api.createCategory(request));
    } else {
      const request: CreateCodeRequest = {
        name,
        categoryId: drawerCreateParentId || null,
        originType: 'a_priori',
      };
      tree = await unwrap(api.createCode(request));
    }
    drawerCreateMode = null;
    drawerCreateName = '';
    drawerCreateParentId = '';
    drawerSearch = '';
    element<HTMLInputElement>('validation-drawer-search').value = '';
    applyCategoryTree(tree);
    const createdKind: CategoryTreeNodeKind =
      mode === 'category'
        ? 'category'
        : mode === 'subcategory'
          ? 'subcategory'
          : 'code';
    const created = flattenTree(tree).find(
      (node) => node.kind === createdKind && node.name === name,
    );
    drawerSelectedNodeId = created?.id ?? null;
    renderValidationDrawer();
    setDrawerMessage(
      mode === 'category'
        ? 'Categoria principal criada como a priori e registrada na trilha de auditoria.'
        : mode === 'subcategory'
          ? 'Subcategoria criada como a priori e registrada na trilha de auditoria.'
          : 'Código a priori criado e registrado na trilha de auditoria.',
      'success',
    );
    if (!element('audit-panel').hidden) {
      void refreshAuditTrail();
    }
  } catch (error) {
    showError(element('validation-drawer-message'), error);
  } finally {
    drawerBusy = false;
  }
}

async function acceptValidationSuggestion(suggestionId: string): Promise<void> {
  if (validationBusy) {
    return;
  }
  validationBusy = true;
  try {
    const queue = await unwrap(api.acceptSuggestion(suggestionId));
    applyValidationQueue(queue, true);
    validationSelectedSuggestionId = suggestionId;
    renderValidation();
    setValidationMessage(
      'Sugestão aceita: o Código foi vinculado à Categoria e a Unidade de Registro ficou validada. A decisão foi registrada na trilha de auditoria.',
      'success',
    );
    void refreshPendingGeneration();
    if (!element('audit-panel').hidden) {
      void refreshAuditTrail();
    }
    void refreshCategoryTree();
    void refreshExportReadiness();
  } catch (error) {
    showError(element('validation-message'), error);
  } finally {
    validationBusy = false;
  }
}

async function rejectValidationSuggestion(suggestionId: string): Promise<void> {
  if (validationBusy) {
    return;
  }
  validationBusy = true;
  try {
    const queue = await unwrap(api.rejectSuggestion(suggestionId));
    applyValidationQueue(queue, true);
    setValidationMessage(
      'Sugestão rejeitada: o grifo saiu do texto e nada foi vinculado a um Código. A decisão foi registrada na trilha de auditoria.',
      'success',
    );
    void refreshPendingGeneration();
    void refreshExportReadiness();
    if (!element('audit-panel').hidden) {
      void refreshAuditTrail();
    }
  } catch (error) {
    showError(element('validation-message'), error);
  } finally {
    validationBusy = false;
  }
}

async function saveValidationEdit(): Promise<void> {
  const draft = validationEditDraft;
  if (!draft || validationBusy) {
    return;
  }
  if (!draft.codeName.trim()) {
    setValidationMessage('Informe o nome do Código antes de salvar.', 'error');
    return;
  }
  if (!draft.categoryName.trim() && draft.subcategoryName.trim()) {
    setValidationMessage(
      'Informe a Categoria principal antes de criar uma Subcategoria (máximo de 2 níveis).',
      'error',
    );
    return;
  }

  const request: EditSuggestionRequest = {
    suggestionId: draft.suggestionId,
    codeName: draft.codeName,
    categoryName: draft.categoryName,
    subcategoryName: draft.subcategoryName,
    startOffset: draft.startOffset,
    endOffset: draft.endOffset,
  };

  validationBusy = true;
  try {
    const queue = await unwrap(api.editSuggestion(request));
    validationEditDraft = null;
    applyValidationQueue(queue, true);
    setValidationMessage(
      'Edição salva: Código, Categoria e recorte atualizados. A decisão foi registrada na trilha de auditoria.',
      'success',
    );
    void refreshPendingGeneration();
    if (!element('audit-panel').hidden) {
      void refreshAuditTrail();
    }
    void refreshCategoryTree();
    void refreshExportReadiness();
  } catch (error) {
    showError(element('validation-message'), error);
  } finally {
    validationBusy = false;
  }
}

function openValidationSuggestion(suggestionId: string): void {
  const queue = validationQueue;
  if (!queue) {
    return;
  }
  const unit = queue.units.find((item) =>
    item.suggestions.some(
      (suggestion) => suggestion.suggestionId === suggestionId,
    ),
  );
  if (!unit) {
    return;
  }
  const targetIndex = queue.units.findIndex((item) => item.id === unit.id);
  if (targetIndex > validationFocusIndex()) {
    setValidationMessage(
      'Esta Unidade de Contexto ainda não está em foco. Use “Concluir e ir para o próximo contexto” para avançar.',
      'info',
    );
    return;
  }
  if (
    validationEditDraft &&
    validationEditDraft.suggestionId !== suggestionId
  ) {
    validationEditDraft = null;
  }
  validationFocusUnitId = unit.id;
  validationSelectedSuggestionId = suggestionId;
  renderValidation();
  requestAnimationFrame(() => {
    const card = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="validation-card"]'),
    ).find((element) => element.dataset.suggestionId === suggestionId);
    card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

function handleValidationSelection(): void {
  const unit = currentValidationUnit();
  if (!unit) {
    return;
  }
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return;
  }
  const offsets = rangeOffsetsInUnit(selection.getRangeAt(0), unit);
  if (!offsets || offsets.end <= offsets.start) {
    return;
  }

  const manual = manualCodingDraft;
  if (manual && manual.contextUnitId === unit.id) {
    manual.startOffset = offsets.start;
    manual.endOffset = offsets.end;
    renderValidation();
    setValidationMessage(
      'Novo trecho selecionado para a codificação manual. Confira a prévia e clique em “Salvar codificação manual”.',
      'info',
    );
    return;
  }

  const draft = validationEditDraft;
  if (!draft || unit.id !== draft.contextUnitId) {
    return;
  }
  draft.startOffset = offsets.start;
  draft.endOffset = offsets.end;
  renderValidation();
  setValidationMessage(
    'Novo trecho selecionado. Confira a prévia e clique em “Salvar edição”.',
    'info',
  );
}

function rangeOffsetsInUnit(
  range: Range,
  unit: ValidationContextUnitView,
): { start: number; end: number } | null {
  const startSpan = unitTextSpanFor(range.startContainer);
  const endSpan = unitTextSpanFor(range.endContainer);
  if (!startSpan || !endSpan) {
    return null;
  }
  const startBase = Number(startSpan.dataset.start);
  const endBase = Number(endSpan.dataset.start);
  if (!Number.isInteger(startBase) || !Number.isInteger(endBase)) {
    return null;
  }
  // A seleção pode atravessar a borda da Unidade em foco; nesse caso os offsets
  // passam dos limites e o SQLite bloqueia a gravação com uma explicação. Só
  // ignoramos seleções que não tocam a Unidade em foco.
  if (
    startSpan.dataset.unitId !== unit.id &&
    endSpan.dataset.unitId !== unit.id
  ) {
    return null;
  }
  try {
    const startPrefix = document.createRange();
    startPrefix.selectNodeContents(startSpan);
    startPrefix.setEnd(range.startContainer, range.startOffset);
    const endPrefix = document.createRange();
    endPrefix.selectNodeContents(endSpan);
    endPrefix.setEnd(range.endContainer, range.endOffset);
    const start = startBase + countCodePoints(startPrefix.toString());
    const end = endBase + countCodePoints(endPrefix.toString());
    return { start, end };
  } catch {
    return null;
  }
}

function unitTextSpanFor(node: Node): HTMLElement | null {
  const element =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement;
  return element?.closest<HTMLElement>('[data-unit-text]') ?? null;
}

function moveValidationFocus(delta: number): void {
  const queue = validationQueue;
  if (!queue || queue.units.length === 0) {
    return;
  }
  const current = currentValidationUnit();
  const pending =
    current?.suggestions.filter(
      (suggestion) => suggestion.reviewStatus === 'pendente_ia',
    ).length ?? 0;
  const index = validationFocusIndex() + delta;
  if (index < 0) {
    setValidationMessage(
      'Esta já é a primeira Unidade de Contexto da fila.',
      'info',
    );
    return;
  }
  if (index >= queue.units.length) {
    setValidationMessage(
      'Você chegou ao fim da fila. Revise as decisões ou use “Anterior” para voltar a uma Unidade de Contexto.',
      'info',
    );
    return;
  }
  validationFocusUnitId = queue.units[index]!.id;
  validationSelectedSuggestionId = null;
  validationEditDraft = null;
  manualCodingDraft = null;
  renderValidation();
  setValidationMessage(
    pending > 0
      ? `Atenção: ${pending} sugestão(ões) da Unidade anterior ainda estavam pendentes. Use “Anterior” para voltar quando quiser.`
      : '',
    pending > 0 ? 'info' : null,
  );
}

async function openValidation(materialId: string): Promise<void> {
  try {
    const queue = await unwrap(api.getValidationQueue(materialId));
    if (queue.units.length === 0) {
      setMessage(
        element('summary-message'),
        'Nenhuma sugestão de código da IA para validar neste material. Se houver trechos em atenção, use “Revisar trecho em atenção”.',
        'info',
      );
      return;
    }
    validationQueue = null;
    validationFocusUnitId = null;
    validationSelectedSuggestionId = null;
    validationEditDraft = null;
    validationLastFocusUnitId = null;
    manualCodingDraft = null;
    closeValidationDrawer();
    applyValidationQueue(queue, false);
    setValidationMessage('', null);
    setMessage(element('summary-message'), '', null);
    element('validation-panel').hidden = false;
    element('validation-panel').scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  } catch (error) {
    showError(element('summary-message'), error);
  }
}

function handleStartValidation(): void {
  const materialId = generationMaterialId;
  if (!materialId) {
    setMessage(
      element('summary-message'),
      'Escolha um Material de Pesquisa gerado antes de começar a validação.',
      'error',
    );
    return;
  }
  void openValidation(materialId);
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

async function loadContext(
  material: MaterialSummary,
  highlightUnitId: string | null = null,
): Promise<void> {
  const panel = element('context-panel');
  panel.hidden = false;
  currentMaterial = material;
  currentMaterialId = material.id;
  highlightedContextUnitId = highlightUnitId;
  try {
    const units = await unwrap(api.listContextUnits(material.id));
    element('context-material-label').textContent = `${material.externalCode} — ${material.title}`;
    renderUnits(units);
    const highlightedUnit = highlightUnitId
      ? units.find((item) => item.id === highlightUnitId) ?? null
      : null;
    setMessage(
      element('context-message'),
      highlightedUnit
        ? `Mostrando ${highlightedUnit.displayId} (${material.externalCode}) no painel de leitura.`
        : `Este material tem ${units.length} Unidades de Contexto. Arraste uma divisória ou selecione um trecho para ajustar.`,
      'info',
    );
    if (highlightedUnit) {
      requestAnimationFrame(() => {
        const target = Array.from(
          document.querySelectorAll<HTMLElement>('[data-testid="context-unit"]'),
        ).find((node) => node.dataset.unitId === highlightedUnit.id);
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    } else {
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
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
  if (highlightedContextUnitId === unit.id) {
    article.classList.add('is-highlighted');
    article.dataset.highlighted = 'true';
  }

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

/* Árvore de categorias (etapa 6) */

function setTreeMessage(
  text: string,
  kind: 'info' | 'error' | 'success' | null,
): void {
  setMessage(element('category-tree-message'), text, kind);
}

function resetCategoryTree(): void {
  categoryTree = null;
  selectedTreeNodeId = null;
  selectedTreeNodeKind = null;
  selectedTreeNodeName = null;
  treeBusy = false;
  treeDragPayload = null;
  element('category-tree').replaceChildren();
  element('uncategorized-codes').replaceChildren();
  element('uncategorized-drop').hidden = true;
  element('category-tree-empty').hidden = false;
  element('tree-actions').hidden = true;
  element('tree-rename').hidden = true;
  element('tree-merge').hidden = true;
  element('tree-evidence').replaceChildren();
  element('tree-detail-title').textContent = 'Trechos validados do nó';
  element('tree-detail-summary').textContent = '';
  setTreeMessage('', null);
}

function flattenTree(tree: CategoryTreeView): CategoryTreeNodeView[] {
  const nodes: CategoryTreeNodeView[] = [];
  const visit = (node: CategoryTreeNodeView): void => {
    nodes.push(node);
    for (const child of node.children) {
      visit(child);
    }
  };
  tree.categories.forEach(visit);
  tree.uncategorizedCodes.forEach(visit);
  return nodes;
}

function findTreeNode(
  tree: CategoryTreeView,
  nodeId: string,
): CategoryTreeNodeView | null {
  return flattenTree(tree).find((node) => node.id === nodeId) ?? null;
}

function applyCategoryTree(tree: CategoryTreeView): void {
  categoryTree = tree;
  if (selectedTreeNodeId && !findTreeNode(tree, selectedTreeNodeId)) {
    selectedTreeNodeId = null;
    selectedTreeNodeKind = null;
    selectedTreeNodeName = null;
  }
  if (drawerSelectedNodeId && !findTreeNode(tree, drawerSelectedNodeId)) {
    drawerSelectedNodeId = null;
  }
  renderCategoryTree();
  if (validationQueue) {
    if (manualCodingDraft) {
      renderValidation();
    } else if (validationDrawerOpen) {
      renderValidationDrawer();
    }
  }
  if (selectedTreeNodeId) {
    void loadCategoryNodeDetail();
  } else {
    renderTreeDetailEmpty();
  }
}

async function refreshCategoryTree(showConfirmation = false): Promise<void> {
  try {
    const tree = await unwrap(api.getCategoryTree());
    applyCategoryTree(tree);
    void refreshExportReadiness();
    if (showConfirmation) {
      setTreeMessage(
        `Árvore atualizada: ${tree.totalValidated} Unidade(s) de Registro validada(s) no projeto.`,
        'success',
      );
    }
  } catch (error) {
    showError(element('category-tree-message'), error);
  }
}

function treeCountLabel(count: number): string {
  return `${count} unidade${count === 1 ? '' : 's'} de registro validada${count === 1 ? '' : 's'}`;
}

function renderCategoryTree(): void {
  const container = element('category-tree');
  container.replaceChildren();
  const tree = categoryTree;
  if (!tree) {
    element('category-tree-empty').hidden = false;
    element('uncategorized-drop').hidden = true;
    return;
  }

  const hasNodes =
    tree.categories.length > 0 || tree.uncategorizedCodes.length > 0;
  element('category-tree-empty').hidden = hasNodes;

  if (tree.categories.length > 0) {
    const list = document.createElement('ul');
    list.className = 'tree-list';
    list.setAttribute('role', 'group');
    for (const category of tree.categories) {
      list.append(createTreeNode(category));
    }
    container.append(list);
  }

  const hasCodes = flattenTree(tree).some((node) => node.kind === 'code');
  const uncategorized = element('uncategorized-drop');
  uncategorized.hidden = !hasCodes;
  const uncategorizedCodes = element('uncategorized-codes');
  uncategorizedCodes.replaceChildren();
  element('uncategorized-empty').hidden = !(
    hasCodes && tree.uncategorizedCodes.length === 0
  );
  if (tree.uncategorizedCodes.length > 0) {
    const list = document.createElement('ul');
    list.className = 'tree-list';
    list.setAttribute('role', 'group');
    for (const code of tree.uncategorizedCodes) {
      list.append(createTreeNode(code));
    }
    uncategorizedCodes.append(list);
  }
}

function createTreeNode(node: CategoryTreeNodeView): HTMLLIElement {
  const item = document.createElement('li');
  item.className = `tree-node tree-node-${node.kind}`;
  item.setAttribute('role', 'treeitem');
  item.setAttribute('data-testid', 'tree-node');
  item.dataset.nodeId = node.id;
  item.dataset.nodeType = node.kind;
  item.dataset.nodeName = node.name;
  item.dataset.validatedCount = String(node.validatedCount);
  if (node.children.length > 0) {
    item.setAttribute('aria-expanded', 'true');
  }
  item.setAttribute(
    'aria-selected',
    selectedTreeNodeId === node.id ? 'true' : 'false',
  );
  if (selectedTreeNodeId === node.id) {
    item.classList.add('is-selected');
  }

  const row = document.createElement('div');
  row.className = 'tree-node-row';

  const label = document.createElement('button');
  label.type = 'button';
  label.className = 'tree-node-label';
  label.setAttribute('data-testid', 'tree-node-label');
  label.setAttribute(
    'aria-label',
    `${node.kind === 'code' ? 'Código' : node.kind === 'subcategory' ? 'Subcategoria' : 'Categoria'} ${node.name}, ${treeCountLabel(node.validatedCount)}`,
  );
  const name = document.createElement('span');
  name.className = 'tree-node-name';
  name.textContent = node.name;
  label.append(name);
  label.addEventListener('click', () => {
    selectCategoryTreeNode(node);
  });
  row.append(label);

  const count = document.createElement('span');
  count.className = 'tree-count';
  count.setAttribute('data-testid', 'tree-count');
  count.textContent = String(node.validatedCount);
  count.title = treeCountLabel(node.validatedCount);
  row.append(count);

  item.append(row);

  const draggable = node.kind === 'code' || node.kind === 'subcategory';
  if (draggable) {
    item.draggable = true;
    item.addEventListener('dragstart', (event) => {
      event.stopPropagation();
      const payload = {
        nodeType: node.kind === 'code' ? ('code' as const) : ('category' as const),
        nodeId: node.id,
      };
      treeDragPayload = payload;
      event.dataTransfer?.setData(
        'application/x-dialogo-tree-node',
        JSON.stringify(payload),
      );
      event.dataTransfer?.setData('text/plain', `${node.kind}:${node.name}`);
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
      }
      item.classList.add('is-dragging');
    });
    item.addEventListener('dragend', (event) => {
      event.stopPropagation();
      treeDragPayload = null;
      item.classList.remove('is-dragging');
      document
        .querySelectorAll('.tree-node.is-drop-target, .tree-uncategorized.is-drop-target')
        .forEach((target) => target.classList.remove('is-drop-target'));
    });
  }

  if (node.kind === 'category' || node.kind === 'subcategory') {
    item.addEventListener('dragover', (event) => {
      const payload = treeDragPayload ?? readTreeDragPayload(event);
      if (!payload || payload.nodeId === node.id) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move';
      }
      item.classList.add('is-drop-target');
    });
    item.addEventListener('dragleave', () => {
      item.classList.remove('is-drop-target');
    });
    item.addEventListener('drop', (event) => {
      event.preventDefault();
      event.stopPropagation();
      item.classList.remove('is-drop-target');
      const payload = readTreeDragPayload(event) ?? treeDragPayload;
      if (!payload || payload.nodeId === node.id) {
        return;
      }
      if (node.kind === 'subcategory' && payload.nodeType === 'category') {
        setTreeMessage(
          'Uma Subcategoria só pode ser movida para uma Categoria principal.',
          'error',
        );
        return;
      }
      void moveTreeNode(payload, node.id);
    });
  }

  if (node.children.length > 0) {
    const children = document.createElement('ul');
    children.className = 'tree-list tree-children';
    children.setAttribute('role', 'group');
    for (const child of node.children) {
      children.append(createTreeNode(child));
    }
    item.append(children);
  }

  return item;
}

function readTreeDragPayload(
  event: DragEvent,
): { nodeType: 'code' | 'category'; nodeId: string } | null {
  const raw = event.dataTransfer?.getData('application/x-dialogo-tree-node');
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as {
      nodeType?: unknown;
      nodeId?: unknown;
    };
    if (
      (parsed.nodeType === 'code' || parsed.nodeType === 'category') &&
      typeof parsed.nodeId === 'string'
    ) {
      return { nodeType: parsed.nodeType, nodeId: parsed.nodeId };
    }
  } catch {
    return null;
  }
  return null;
}

function attachUncategorizedDropHandlers(): void {
  const zone = element('uncategorized-drop');
  zone.addEventListener('dragover', (event) => {
    const payload = treeDragPayload ?? readTreeDragPayload(event);
    if (!payload || payload.nodeType !== 'code') {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    zone.classList.add('is-drop-target');
  });
  zone.addEventListener('dragleave', () => {
    zone.classList.remove('is-drop-target');
  });
  zone.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    zone.classList.remove('is-drop-target');
    const payload = readTreeDragPayload(event) ?? treeDragPayload;
    if (!payload) {
      return;
    }
    if (payload.nodeType !== 'code') {
      setTreeMessage(
        'Somente Códigos podem ficar sem categoria; Subcategorias precisam de uma Categoria principal.',
        'error',
      );
      return;
    }
    void moveTreeNode(payload, null);
  });
}

function selectCategoryTreeNode(node: CategoryTreeNodeView): void {
  selectedTreeNodeId = node.id;
  selectedTreeNodeKind = node.kind;
  selectedTreeNodeName = node.name;
  renderCategoryTree();
  element('tree-detail-title').textContent = node.name;
  element('tree-detail-summary').textContent = 'Carregando trechos validados…';
  element('tree-actions').hidden = true;
  element('tree-evidence').replaceChildren();
  void loadCategoryNodeDetail();
}

function renderTreeDetailEmpty(): void {
  element('tree-detail-title').textContent = 'Trechos validados do nó';
  element('tree-detail-summary').textContent =
    'Selecione uma Categoria, Subcategoria ou Código para ver os trechos validados que o sustentam.';
  element('tree-actions').hidden = true;
  element('tree-evidence').replaceChildren();
}

async function loadCategoryNodeDetail(): Promise<void> {
  const nodeId = selectedTreeNodeId;
  if (!nodeId) {
    renderTreeDetailEmpty();
    return;
  }
  try {
    const detail = await unwrap(api.getCategoryNodeEvidence(nodeId));
    if (selectedTreeNodeId !== nodeId) {
      return;
    }
    renderTreeDetail(detail);
  } catch (error) {
    showError(element('category-tree-message'), error);
  }
}

function renderTreeDetail(detail: CategoryNodeDetailView): void {
  selectedTreeNodeKind = detail.kind;
  selectedTreeNodeName = detail.name;
  element('tree-detail-title').textContent = detail.name;
  element('tree-detail-summary').textContent =
    `${treeCountLabel(detail.validatedCount)} ${detail.validatedCount === 1 ? 'sustenta' : 'sustentam'} este nó.`;  element('tree-actions').hidden = false;
  element('tree-move').hidden = detail.kind === 'category';
  element('tree-rename').hidden = detail.kind !== 'code';
  element('tree-merge').hidden = detail.kind !== 'code';

  const container = element('tree-evidence');
  container.replaceChildren();
  if (detail.evidence.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent =
      'Nenhum trecho validado sustenta este nó ainda. Aceite ou edite sugestões para criar vínculos.';
    container.append(empty);
    return;
  }

  for (const evidence of detail.evidence) {
    container.append(createTreeEvidenceItem(evidence));
  }
}

function createTreeEvidenceItem(evidence: CategoryEvidenceView): HTMLElement {
  const item = document.createElement('article');
  item.className = 'tree-evidence-item';
  item.setAttribute('data-testid', 'tree-evidence-item');
  item.dataset.registrationUnitId = evidence.registrationUnitId;

  const quote = document.createElement('blockquote');
  quote.className = 'tree-evidence-text';
  quote.setAttribute('data-testid', 'tree-evidence-text');
  quote.textContent = `“${evidence.verbatimText}”`;
  item.append(quote);

  const meta = document.createElement('p');
  meta.className = 'tree-evidence-meta';
  meta.setAttribute('data-testid', 'tree-evidence-context');
  meta.textContent =
    `${evidence.materialExternalCode} · ${evidence.contextUnitDisplayId} · Código: ${evidence.codeName}`;
  item.append(meta);

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Ver Unidade de Contexto completa';
  const context = document.createElement('p');
  context.className = 'tree-evidence-context-text';
  context.setAttribute('data-testid', 'tree-evidence-context-text');
  context.textContent = evidence.contextUnitExcerpt;
  details.append(summary, context);
  item.append(details);

  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'secondary';
  open.setAttribute('data-testid', 'tree-evidence-open');
  open.textContent = 'Abrir no texto';
  open.setAttribute(
    'aria-label',
    `Abrir no texto o trecho validado em ${evidence.contextUnitDisplayId} do material ${evidence.materialExternalCode}`,
  );
  open.addEventListener('click', () => {
    void openEvidenceInText(evidence);
  });
  item.append(open);

  return item;
}

async function openEvidenceInText(evidence: CategoryEvidenceView): Promise<void> {
  try {
    const queue =
      validationQueue && validationQueue.materialId === evidence.materialId
        ? validationQueue
        : await unwrap(api.getValidationQueue(evidence.materialId));
    const unit = queue.units.find(
      (candidate) => candidate.id === evidence.contextUnitId,
    );
    if (!unit) {
      setTreeMessage(
        `A Unidade de Contexto ${evidence.contextUnitDisplayId} não está na fila de validação deste material. Reabra a validação para conferir o texto.`,
        'error',
      );
      return;
    }
    validationQueue = queue;
    validationFocusUnitId = unit.id;
    validationSelectedSuggestionId =
      unit.suggestions.find(
        (suggestion) =>
          suggestion.registrationUnitId === evidence.registrationUnitId,
      )?.suggestionId ?? null;
    validationEditDraft = null;
    validationLastFocusUnitId = null;
    renderValidation();
    element('validation-panel').hidden = false;
    element('validation-panel').scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
    requestAnimationFrame(() => {
      const suggestionId = validationSelectedSuggestionId;
      const highlight = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-testid="validation-highlight"]',
        ),
      ).find((node) => node.dataset.suggestionId === suggestionId);
      (highlight ??
        document.querySelector<HTMLElement>(
          '[data-testid="validation-context"][data-focus="true"]',
        ))?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    setTreeMessage(
      `Material ${evidence.materialExternalCode} aberto em ${evidence.contextUnitDisplayId} com o trecho grifado.`,
      'success',
    );
  } catch (error) {
    showError(element('category-tree-message'), error);
  }
}

async function moveTreeNode(
  payload: { nodeType: 'code' | 'category'; nodeId: string },
  targetCategoryId: string | null,
): Promise<boolean> {
  if (treeBusy) {
    return false;
  }
  const currentNode = categoryTree
    ? findTreeNode(categoryTree, payload.nodeId)
    : null;
  const currentParent =
    payload.nodeType === 'code'
      ? (currentNode?.categoryId ?? null)
      : (currentNode?.parentId ?? null);
  if (currentNode && currentParent === targetCategoryId) {
    setTreeMessage('Este nó já está no destino escolhido.', 'info');
    return true;
  }
  treeBusy = true;
  try {
    const request: MoveCategoryNodeRequest = {
      nodeType: payload.nodeType,
      nodeId: payload.nodeId,
      targetCategoryId,
    };
    const tree = await unwrap(api.moveCategoryNode(request));
    applyCategoryTree(tree);
    setTreeMessage(
      targetCategoryId
        ? 'Nó movido. A árvore continua com no máximo dois níveis de Categoria.'
        : 'Código movido para “Sem categoria”. Todos os trechos validados foram preservados.',
      'success',
    );
    return true;
  } catch (error) {
    showError(element('category-tree-message'), error);
    return false;
  } finally {
    treeBusy = false;
  }
}

function openMoveDialog(): void {
  const nodeId = selectedTreeNodeId;
  const kind = selectedTreeNodeKind;
  const tree = categoryTree;
  if (!nodeId || !kind || !tree) {
    return;
  }
  if (kind === 'category') {
    setTreeMessage(
      'Categorias principais não podem ser movidas para dentro de outra Categoria.',
      'error',
    );
    return;
  }
  const select = element<HTMLSelectElement>('move-target');
  select.replaceChildren();
  setMessage(element('move-message'), '', null);
  const hint = element('move-dialog-hint');

  if (kind === 'code') {
    hint.textContent =
      `Mover o Código “${selectedTreeNodeName ?? ''}” para uma Categoria, Subcategoria ou deixar sem categoria.`;
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'Sem categoria';
    select.append(none);
    for (const root of tree.categories) {
      const rootOption = document.createElement('option');
      rootOption.value = root.id;
      rootOption.textContent = root.name;
      select.append(rootOption);
      for (const subcategory of root.children.filter(
        (child) => child.kind === 'subcategory',
      )) {
        const subOption = document.createElement('option');
        subOption.value = subcategory.id;
        subOption.textContent = `${root.name} > ${subcategory.name}`;
        select.append(subOption);
      }
    }
    const current =
      findTreeNode(tree, nodeId)?.categoryId ?? null;
    select.value = current ?? '';
  } else {
    hint.textContent =
      `Mover a Subcategoria “${selectedTreeNodeName ?? ''}” para outra Categoria principal.`;
    for (const root of tree.categories) {
      const option = document.createElement('option');
      option.value = root.id;
      option.textContent = root.name;
      select.append(option);
    }
    select.value = findTreeNode(tree, nodeId)?.parentId ?? '';
  }

  if (select.options.length === 0) {
    setTreeMessage(
      kind === 'code'
        ? 'Crie uma Categoria principal antes de mover este Código; você também pode deixá-lo sem categoria.'
        : 'Crie outra Categoria principal antes de mover esta Subcategoria.',
      'error',
    );
    return;
  }
  element<HTMLDialogElement>('move-dialog').showModal();
}

async function confirmMove(): Promise<void> {
  const nodeId = selectedTreeNodeId;
  const kind = selectedTreeNodeKind;
  if (!nodeId || (kind !== 'code' && kind !== 'subcategory')) {
    return;
  }
  const target = element<HTMLSelectElement>('move-target').value || null;
  if (kind === 'subcategory' && !target) {
    setMessage(
      element('move-message'),
      'Escolha uma Categoria principal para receber a Subcategoria.',
      'error',
    );
    return;
  }
  element<HTMLButtonElement>('move-confirm').disabled = true;
  try {
    const moved = await moveTreeNode(
      {
        nodeType: kind === 'code' ? 'code' : 'category',
        nodeId,
      },
      target,
    );
    if (moved) {
      element<HTMLDialogElement>('move-dialog').close();
    } else {
      const reason =
        element('category-tree-message').textContent?.trim() ??
        'Não foi possível mover o nó.';
      setMessage(element('move-message'), reason, 'error');
    }
  } finally {
    element<HTMLButtonElement>('move-confirm').disabled = false;
  }
}

function openRenameDialog(): void {
  if (selectedTreeNodeKind !== 'code' || !selectedTreeNodeId) {
    return;
  }
  const input = element<HTMLInputElement>('rename-code-input');
  input.value = selectedTreeNodeName ?? '';
  setMessage(element('rename-code-message'), '', null);
  element<HTMLDialogElement>('rename-code-dialog').showModal();
  input.focus();
}

async function confirmRenameCode(): Promise<void> {
  const codeId = selectedTreeNodeId;
  if (!codeId || selectedTreeNodeKind !== 'code') {
    return;
  }
  const request: RenameCodeRequest = {
    codeId,
    name: element<HTMLInputElement>('rename-code-input').value,
  };
  const button = element<HTMLButtonElement>('rename-code-confirm');
  button.disabled = true;
  try {
    const tree = await unwrap(api.renameCode(request));
    element<HTMLDialogElement>('rename-code-dialog').close();
    applyCategoryTree(tree);
    setTreeMessage(
      'Código renomeado. Os trechos validados e a trilha de auditoria foram preservados.',
      'success',
    );
  } catch (error) {
    showError(element('rename-code-message'), error);
  } finally {
    button.disabled = false;
  }
}

function openMergeDialog(): void {
  const nodeId = selectedTreeNodeId;
  const tree = categoryTree;
  if (selectedTreeNodeKind !== 'code' || !nodeId || !tree) {
    return;
  }
  const select = element<HTMLSelectElement>('merge-target');
  select.replaceChildren();
  setMessage(element('merge-codes-message'), '', null);
  const others = flattenTree(tree).filter(
    (node) => node.kind === 'code' && node.id !== nodeId,
  );
  for (const code of others) {
    const option = document.createElement('option');
    option.value = code.id;
    option.textContent = code.name;
    select.append(option);
  }
  element('merge-codes-hint').textContent =
    `Fundir o Código “${selectedTreeNodeName ?? ''}” em outro Código. O Código de origem será removido depois de transferir os vínculos.`;
  if (others.length === 0) {
    setTreeMessage(
      'É preciso ter pelo menos dois Códigos para fundir. Crie ou edite outro Código primeiro.',
      'error',
    );
    return;
  }
  element<HTMLDialogElement>('merge-codes-dialog').showModal();
}

async function confirmMergeCodes(): Promise<void> {
  const sourceCodeId = selectedTreeNodeId;
  if (!sourceCodeId || selectedTreeNodeKind !== 'code') {
    return;
  }
  const targetCodeId = element<HTMLSelectElement>('merge-target').value;
  if (!targetCodeId || targetCodeId === sourceCodeId) {
    setMessage(
      element('merge-codes-message'),
      'Escolha um Código de destino diferente do Código de origem.',
      'error',
    );
    return;
  }
  const targetName =
    element<HTMLSelectElement>('merge-target').selectedOptions[0]?.textContent ??
    '';
  const request: MergeCodesRequest = { sourceCodeId, targetCodeId };
  const button = element<HTMLButtonElement>('merge-codes-confirm');
  button.disabled = true;
  try {
    const tree = await unwrap(api.mergeCodes(request));
    element<HTMLDialogElement>('merge-codes-dialog').close();
    selectedTreeNodeId = targetCodeId;
    selectedTreeNodeKind = 'code';
    selectedTreeNodeName = targetName;
    applyCategoryTree(tree);
    setTreeMessage(
      'Códigos fundidos em uma transação única. Os trechos validados foram preservados sem duplicar vínculos.',
      'success',
    );
  } catch (error) {
    showError(element('merge-codes-message'), error);
  } finally {
    button.disabled = false;
  }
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
    resetValidation();
    setMessage(element('ai-message'), '', null);
    void refreshPendingGeneration();
  });

  element('open-quarantine-tray').addEventListener('click', () => {
    void openQuarantineTray({ scroll: true });
  });
  element('quarantine-filter-pending').addEventListener('click', () => {
    void openQuarantineTray({ includeResolved: false, scroll: false });
  });
  element('quarantine-filter-all').addEventListener('click', () => {
    void openQuarantineTray({ includeResolved: true, scroll: false });
  });
  element('quarantine-close').addEventListener('click', () => {
    element('quarantine-panel').hidden = true;
    quarantineAdjustDraft = null;
  });
  element('open-audit-trail').addEventListener('click', () => {
    void openAuditTrail();
  });
  element('audit-refresh').addEventListener('click', () => {
    void refreshAuditTrail();
  });
  element('audit-close').addEventListener('click', () => {
    element('audit-panel').hidden = true;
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
  element('validation-previous').addEventListener('click', () => {
    moveValidationFocus(-1);
  });
  element('validation-next').addEventListener('click', () => {
    moveValidationFocus(1);
  });
  element('validation-units').addEventListener('mouseup', () => {
    handleValidationSelection();
  });
  element('validation-manual-open').addEventListener('click', () => {
    openManualCoding();
  });
  element('validation-drawer-open').addEventListener('click', () => {
    openValidationDrawer();
  });
  element('validation-drawer-close').addEventListener('click', () => {
    closeValidationDrawer();
  });
  element<HTMLInputElement>('validation-drawer-search').addEventListener(
    'input',
    (event) => {
      drawerSearch = (event.target as HTMLInputElement).value;
      renderValidationDrawer();
    },
  );
  element('validation-drawer-new-category').addEventListener('click', () => {
    startDrawerCreate('category');
  });
  element('validation-drawer-new-subcategory').addEventListener('click', () => {
    startDrawerCreate('subcategory');
  });
  element('validation-drawer-new-code').addEventListener('click', () => {
    startDrawerCreate('code');
  });
  element<HTMLInputElement>('validation-drawer-create-name').addEventListener(
    'input',
    (event) => {
      drawerCreateName = (event.target as HTMLInputElement).value;
    },
  );
  element<HTMLSelectElement>('validation-drawer-create-parent').addEventListener(
    'change',
    (event) => {
      drawerCreateParentId = (event.target as HTMLSelectElement).value;
    },
  );
  element('validation-drawer-create-confirm').addEventListener('click', () => {
    void confirmDrawerCreate();
  });
  element('validation-drawer-create-cancel').addEventListener('click', () => {
    drawerCreateMode = null;
    drawerCreateName = '';
    drawerCreateParentId = '';
    renderValidationDrawer();
  });
  element('validation-drawer-use').addEventListener('click', () => {
    useDrawerCategory();
  });
  document.addEventListener('keydown', (event) => {
    if (
      event.key === 'Escape' &&
      validationDrawerOpen &&
      !element('validation-panel').hidden &&
      !document.querySelector('dialog[open]')
    ) {
      event.preventDefault();
      closeValidationDrawer();
    }
  });

  element('reload-category-tree').addEventListener('click', () => {
    void refreshCategoryTree(true);
  });
  attachUncategorizedDropHandlers();
  element('tree-move').addEventListener('click', openMoveDialog);
  element('tree-rename').addEventListener('click', openRenameDialog);
  element('tree-merge').addEventListener('click', openMergeDialog);
  element('move-confirm').addEventListener('click', () => {
    void confirmMove();
  });
  element('move-cancel').addEventListener('click', () => {
    element<HTMLDialogElement>('move-dialog').close();
  });
  element('rename-code-confirm').addEventListener('click', () => {
    void confirmRenameCode();
  });
  element('rename-code-cancel').addEventListener('click', () => {
    element<HTMLDialogElement>('rename-code-dialog').close();
  });
  element('merge-codes-confirm').addEventListener('click', () => {
    void confirmMergeCodes();
  });
  element('merge-codes-cancel').addEventListener('click', () => {
    element<HTMLDialogElement>('merge-codes-dialog').close();
  });

  element('jump-to-export').addEventListener('click', () => {
    element('export-panel').hidden = false;
    void refreshExportReadiness();
    element('export-panel').scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    });
  });
  element('choose-export-dir').addEventListener('click', () => {
    void choosePath('chooseExportDirectory', 'export-dir', 'export-message');
  });
  element<HTMLTextAreaElement>('export-privacy-terms').addEventListener(
    'input',
    () => {
      privacyTermsDirty = true;
    },
  );
  element('export-save-terms').addEventListener('click', () => {
    void handleSavePrivacyTerms();
  });
  element('export-check-privacy').addEventListener('click', () => {
    void handleCheckPrivacy();
  });
  element('export-run').addEventListener('click', () => {
    void handleExportProject();
  });

  document.addEventListener('selectionchange', updateSelectionState);
}

function privacyTermsFromInput(): string[] {
  return element<HTMLTextAreaElement>('export-privacy-terms')
    .value.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function applyExportReadiness(readiness: ExportReadinessView): void {
  element('export-pending-count').textContent = String(
    readiness.pendingSuggestionsCount,
  );
  element('export-quarantine-count').textContent = String(
    readiness.pendingQuarantineCount,
  );
  element('export-validated-count').textContent = String(
    readiness.validatedLinksCount,
  );

  const warning = element('export-readiness-warning');
  if (
    readiness.pendingSuggestionsCount > 0 ||
    readiness.pendingQuarantineCount > 0
  ) {
    warning.textContent =
      `Aviso: ainda há ${readiness.pendingSuggestionsCount} trecho(s) pendente(s) de validação e ` +
      `${readiness.pendingQuarantineCount} item(ns) na Bandeja de Atenção. ` +
      'Você pode exportar agora como fotografia do estado atual; apenas vínculos validados entram nos resultados e citações.';
  } else {
    warning.textContent =
      'Nenhum trecho pendente de validação e nenhum item pendente na Bandeja de Atenção.';
  }

  if (!privacyTermsDirty) {
    element<HTMLTextAreaElement>('export-privacy-terms').value =
      readiness.blockedTerms.join('\n');
  }
}

async function refreshExportReadiness(): Promise<void> {
  try {
    const readiness = await unwrap(api.getExportReadiness());
    applyExportReadiness(readiness);
  } catch {
    // Sem projeto aberto ainda.
  }
}

async function handleSavePrivacyTerms(): Promise<void> {
  if (exportBusy) {
    return;
  }
  setMessage(element('export-privacy-message'), '', null);
  try {
    const saved = await unwrap(api.savePrivacyTerms(privacyTermsFromInput()));
    privacyTermsDirty = false;
    element<HTMLTextAreaElement>('export-privacy-terms').value = saved.join('\n');
    setMessage(
      element('export-privacy-message'),
      saved.length === 0
        ? 'Lista de termos proibidos limpa e salva no projeto.'
        : `Lista salva com ${saved.length} termo(s) proibido(s).`,
      'success',
    );
  } catch (error) {
    showError(element('export-privacy-message'), error);
  }
}

async function handleCheckPrivacy(): Promise<void> {
  if (exportBusy) {
    return;
  }
  setMessage(element('export-privacy-message'), '', null);
  try {
    const terms = privacyTermsFromInput();
    const check = await unwrap(
      api.checkPrivacy(terms.length > 0 ? terms : undefined),
    );
    if (check.termsCount === 0) {
      setMessage(
        element('export-privacy-message'),
        'Nenhum termo proibido informado na lista para verificação.',
        'info',
      );
      return;
    }
    if (check.ok) {
      setMessage(
        element('export-privacy-message'),
        `Nenhum dos ${check.termsCount} termo(s) proibido(s) foi encontrado no projeto. A trava local liberou a exportação.`,
        'success',
      );
      return;
    }
    const lines = check.violations
      .slice(0, 3)
      .map(
        (violation) =>
          `• Termo "${violation.term}" encontrado ${violation.locationLabel} (Unidade de Contexto: ${
            violation.contextUnitLabel ?? 'não identificada'
          }) no trecho: "${violation.snippet}"`,
      );
    if (check.violations.length > 3) {
      lines.push(
        `• E mais ${check.violations.length - 3} ocorrência(s) em outras partes do projeto.`,
      );
    }
    setMessage(
      element('export-privacy-message'),
      `Atenção: foram encontradas ${check.violations.length} ocorrência(s) de termos proibidos no projeto:\n${lines.join('\n')}`,
      'error',
    );
  } catch (error) {
    showError(element('export-privacy-message'), error);
  }
}

function renderExportedFiles(result: ExportProjectResult): void {
  const list = element('export-files-list');
  list.replaceChildren();
  for (const file of result.files) {
    const item = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = file.fileName;
    const pathSpan = document.createElement('code');
    pathSpan.textContent = file.filePath;
    item.append(name, ' — ', pathSpan);
    list.append(item);
  }
  list.hidden = result.files.length === 0;
}

async function handleExportProject(): Promise<void> {
  if (exportBusy) {
    return;
  }
  const outputDir = element<HTMLInputElement>('export-dir').value;
  const button = element<HTMLButtonElement>('export-run');
  exportBusy = true;
  button.disabled = true;
  setMessage(
    element('export-message'),
    'Conferindo a trava local de privacidade e gerando os arquivos…',
    'info',
  );
  setMessage(element('export-privacy-message'), '', null);
  element('export-files-list').hidden = true;
  element('export-files-list').replaceChildren();

  try {
    const terms = privacyTermsFromInput();
    const result = await unwrap(
      api.exportProject({
        outputDir,
        blockedTerms: terms,
      }),
    );
    privacyTermsDirty = false;
    renderExportedFiles(result);
    await refreshExportReadiness();
    setMessage(
      element('export-message'),
      `Exportação concluída em ${result.outputDir} com ${result.files.length} arquivo(s) ` +
        `(${result.validatedLinksCount} vínculo(s) validado(s), ${result.pendingSuggestionsCount} trecho(s) pendente(s), ` +
        `${result.pendingQuarantineCount} item(ns) na Bandeja de Atenção).`,
      'success',
    );
  } catch (error) {
    const msg = messageOf(error);
    showError(element('export-message'), error);
    if (/trava local de privacidade/i.test(msg)) {
      setMessage(element('export-privacy-message'), msg, 'error');
    }
  } finally {
    exportBusy = false;
    button.disabled = false;
  }
}

async function choosePath(
  method:
    | 'chooseProjectSavePath'
    | 'chooseProjectFile'
    | 'chooseMaterialFile'
    | 'chooseExportDirectory',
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
