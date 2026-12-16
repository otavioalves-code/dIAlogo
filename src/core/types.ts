export interface TurnMarkers {
  question: string[];
  answer: string[];
}

export interface CreateProjectRequest {
  filePath: string;
  title: string;
  researchObjective: string;
  methodologyNotes: string;
}

export interface ProjectDetails {
  id: string;
  title: string;
  researchObjective: string;
  methodologyNotes: string;
  createdAt: string;
  updatedAt: string;
  filePath: string;
}

export interface MaterialSummary {
  id: string;
  externalCode: string;
  title: string;
  charLength: number;
  contentSha256: string;
  importedAt: string;
  contextUnitCount: number;
}

export interface ImportMaterialRequest {
  filePath: string;
  externalCode: string;
  title?: string;
  questionMarkers?: string[];
  answerMarkers?: string[];
}

export interface ContextUnitView {
  id: string;
  displayId: string;
  sequenceNum: number;
  startOffset: number;
  endOffset: number;
  excerptText: string;
  speakerTurnNote: string;
}

export interface WorkspaceState {
  project: ProjectDetails;
  materials: MaterialSummary[];
  defaultMarkers: TurnMarkers;
}

/** Provedores compatíveis com saída estruturada aceitos pelo aplicativo. */
export type AiProviderKind = 'openai' | 'gemini' | 'anthropic' | 'local';

export interface AiPreferences {
  provider: AiProviderKind;
  model: string;
  baseUrl: string;
}

export interface AiSettingsView extends AiPreferences {
  /** Indica que existe uma chave criptografada guardada neste computador. */
  hasStoredKey: boolean;
  /** `true` apenas em testes automatizados: usa o simulador local, sem rede. */
  simulator: boolean;
  /** `false` quando o sistema operacional não oferece armazenamento seguro. */
  encryptionAvailable: boolean;
  warning: string;
}

export interface SaveAiSettingsRequest extends AiPreferences {
  /** Chave digitada agora. Nunca é devolvida ao renderer. */
  apiKey?: string;
  rememberApiKey: boolean;
}

export interface AiCodebook {
  codes: string[];
  categories: string[];
}

export interface GenerateSuggestionsRequest {
  materialId: string;
  provider: AiProviderKind;
  model: string;
  baseUrl?: string;
  /**
   * Chave digitada para esta geração. Quando vazia, o processo principal usa a
   * chave criptografada guardada no computador (se existir).
   */
  apiKey?: string;
  /** Quantidade de Unidades de Contexto por chamada (1 a 5). */
  batchSize: number;
  codebook?: AiCodebook;
  /** Confirmação explícita para substituir sugestões ainda pendentes. */
  replacePending: boolean;
}

export type GenerationProgressPhase =
  | 'preparing'
  | 'batch'
  | 'repair'
  | 'saving'
  | 'finished';

export interface GenerationProgress {
  phase: GenerationProgressPhase;
  batchIndex: number;
  batchCount: number;
  /** Lotes já concluídos; só aumenta quando um lote termina. */
  batchesCompleted: number;
  contextsAnalyzed: number;
  suggestionsCount: number;
  quarantineCount: number;
  message: string;
}

export interface GenerationSummary {
  runId: string;
  materialId: string;
  materialExternalCode: string;
  materialTitle: string;
  provider: AiProviderKind;
  model: string;
  batchSize: number;
  batches: number;
  contextsAnalyzed: number;
  suggestionsCount: number;
  quarantineCount: number;
  startedAt: string;
  finishedAt: string;
}

export interface PendingGenerationState {
  suggestions: number;
  quarantine: number;
}

export type QuarantineOutcome = 'pendente' | 'ajustada' | 'descartada';

export interface QuarantineEntryView {
  id: string;
  materialId: string;
  materialExternalCode: string;
  materialTitle: string;
  contextUnitId: string;
  displayId: string;
  contextUnitStartOffset: number;
  contextUnitEndOffset: number;
  proposedText: string;
  originalText: string;
  proposedCodeName: string;
  proposedCategoryName: string;
  proposedSubcategoryName: string;
  reason: string;
  reasonLabel: string;
  generatedAt: string;
  outcome: QuarantineOutcome;
  resolvedAt: string | null;
}

export interface ListQuarantineOptions {
  materialId?: string;
  includeResolved?: boolean;
}

export interface AdjustQuarantineRequest {
  quarantineId: string;
  codeName: string;
  categoryName: string;
  subcategoryName: string;
  /** Posições absolutas no Material de Pesquisa, em pontos de código. */
  startOffset: number;
  endOffset: number;
}

export interface AdjustQuarantineResult {
  quarantineId: string;
  registrationUnitId: string;
  codeId: string;
  verbatimText: string;
  outcome: QuarantineOutcome;
}

export interface AuditLogEntryView {
  id: string;
  createdAt: string;
  targetEntityType: string;
  targetEntityTypeLabel: string;
  targetEntityId: string;
  actionType: string;
  actionLabel: string;
  summary: string;
  beforeSummary: string;
  afterSummary: string;
  beforeStateJson: string;
  afterStateJson: string;
}

/** Candidato exatamente como o contrato JSON Schema exige (sem offsets). */
export interface AiCandidateUnit {
  context_unit_id: string;
  verbatim_quote: string;
  prefix_anchor: string | null;
  suffix_anchor: string | null;
  justification_text: string;
  coding_basis: 'indutivo' | 'a_priori';
  proposed_code_name: string;
  proposed_category_name: string | null;
  proposed_subcategory_name: string | null;
}

export interface AiExtractionResponse {
  analyzed_context_unit_ids: string[];
  candidate_units: AiCandidateUnit[];
}

/**
 * Pedido enviado à borda externa de IA. O simulador determinístico dos testes
 * implementa esta mesma interface; o núcleo nunca depende de um provedor real.
 */
export interface AiCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  schema: Record<string, unknown>;
  provider: AiProviderKind;
  model: string;
  baseUrl: string;
  apiKey: string;
}

export interface AiClient {
  complete(request: AiCompletionRequest): Promise<string>;
}

export interface StorageDiagnostics {
  foreignKeys: number;
  journalMode: string;
  synchronous: number;
  strictTables: string[];
}

/** Estado de revisão da Unidade de Registro durante a validação. */
export type ValidationReviewStatus = 'pendente_ia' | 'validada' | 'rejeitada';

/** Decisão registrada em `ai_suggestions`. */
export type ValidationDecisionStatus =
  | 'pendente'
  | 'aceita'
  | 'editada'
  | 'rejeitada';

/** Origem metodológica de um Código ou Categoria. */
export type CodeOriginType = 'indutivo' | 'a_priori';

export type ValidationCodingSource = 'ia' | 'manual';

export interface ValidationSuggestionView {
  suggestionId: string;
  registrationUnitId: string;
  contextUnitId: string;
  /** `manual` identifica uma Unidade de Registro codificada pelo pesquisador. */
  source: ValidationCodingSource;
  /** Posições absolutas no Material de Pesquisa, em pontos de código. */
  startOffset: number;
  endOffset: number;
  verbatimText: string;
  codeName: string;
  categoryName: string;
  subcategoryName: string;
  justificationText: string;
  reviewStatus: ValidationReviewStatus;
  reviewStatusLabel: string;
  decisionStatus: ValidationDecisionStatus;
  /** Cor fixa da Categoria raiz; o estado é indicado pelo traço, não pela cor. */
  colorHex: string;
  colorLabel: string;
}

export interface ValidationContextUnitView extends ContextUnitView {
  suggestions: ValidationSuggestionView[];
  reviewedCount: number;
  totalCount: number;
}

export interface ValidationLegendEntry {
  categoryName: string;
  colorHex: string;
  colorLabel: string;
  suggestionCount: number;
  uncategorized: boolean;
}

export interface ValidationCounts {
  accepted: number;
  edited: number;
  rejected: number;
  pending: number;
  total: number;
}

export interface ValidationQueueView {
  materialId: string;
  materialExternalCode: string;
  materialTitle: string;
  units: ValidationContextUnitView[];
  legend: ValidationLegendEntry[];
  paletteOverflow: boolean;
  counts: ValidationCounts;
}

export interface EditSuggestionRequest {
  suggestionId: string;
  codeName: string;
  categoryName: string;
  subcategoryName: string;
  /** Novo recorte absoluto no Material de Pesquisa, em pontos de código. */
  startOffset: number;
  endOffset: number;
}

/**
 * Codificação manual direta na fila 5b. Quando `codeId` é informado, o trecho é
 * vinculado ao Código existente; caso contrário, um novo Código é criado com o
 * nome, a Categoria e a Subcategoria informados.
 */
export interface CreateManualCodingRequest {
  contextUnitId: string;
  /** Posições absolutas no Material de Pesquisa, em pontos de código. */
  startOffset: number;
  endOffset: number;
  codeId?: string | null;
  codeName?: string;
  categoryName?: string;
  subcategoryName?: string;
  originType?: CodeOriginType;
}

export interface CreateCategoryRequest {
  name: string;
  /** `null` cria uma Categoria principal; um id cria uma Subcategoria. */
  parentId?: string | null;
  originType: CodeOriginType;
}

export interface CreateCodeRequest {
  name: string;
  categoryId?: string | null;
  originType: CodeOriginType;
}

export type CategoryTreeNodeKind = 'category' | 'subcategory' | 'code';

/** Nó da árvore de categorias, sempre com no máximo dois níveis de Categoria. */
export interface CategoryTreeNodeView {
  id: string;
  kind: CategoryTreeNodeKind;
  name: string;
  /** Categoria pai (para Subcategoria) ou Categoria/Subcategoria do Código. */
  parentId: string | null;
  /** Categoria ou Subcategoria onde o Código está diretamente vinculado. */
  categoryId: string | null;
  colorHex: string;
  /** Quantidade de Unidades de Registro validadas que sustentam este nó. */
  validatedCount: number;
  children: CategoryTreeNodeView[];
}

export interface CategoryTreeView {
  categories: CategoryTreeNodeView[];
  uncategorizedCodes: CategoryTreeNodeView[];
  /** Unidades de Registro validadas distintas em todo o projeto. */
  totalValidated: number;
}

export interface CategoryEvidenceView {
  registrationUnitId: string;
  codeId: string;
  codeName: string;
  materialId: string;
  materialExternalCode: string;
  materialTitle: string;
  contextUnitId: string;
  contextUnitDisplayId: string;
  contextUnitExcerpt: string;
  speakerTurnNote: string;
  startOffset: number;
  endOffset: number;
  verbatimText: string;
  validatedAt: string;
}

export interface CategoryNodeDetailView {
  nodeId: string;
  kind: CategoryTreeNodeKind;
  name: string;
  validatedCount: number;
  evidence: CategoryEvidenceView[];
}

export interface MoveCategoryNodeRequest {
  nodeType: 'code' | 'category';
  nodeId: string;
  /** `null` deixa um Código sem categoria; Subcategorias só aceitam Categoria raiz. */
  targetCategoryId: string | null;
}

export interface RenameCodeRequest {
  codeId: string;
  name: string;
}

export interface MergeCodesRequest {
  sourceCodeId: string;
  targetCodeId: string;
}

export interface PrivacyViolation {
  term: string;
  locationLabel: string;
  contextUnitLabel: string | null;
  snippet: string;
}

export interface PrivacyCheckResult {
  ok: boolean;
  termsCount: number;
  violations: PrivacyViolation[];
}

export interface ExportReadinessView {
  materialsCount: number;
  pendingSuggestionsCount: number;
  pendingQuarantineCount: number;
  validatedUnitsCount: number;
  validatedLinksCount: number;
  blockedTerms: string[];
}

export interface ExportProjectRequest {
  outputDir: string;
  /** Lista opcional de termos proibidos para atualizar antes de verificar/exportar. */
  blockedTerms?: string[];
}

export type ExportedFileKind =
  | 'report_docx'
  | 'audit_docx'
  | 'matrix_csv'
  | 'frequencies_csv'
  | 'project_json';

export interface ExportedFileInfo {
  kind: ExportedFileKind;
  fileName: string;
  filePath: string;
}

export interface ExportProjectResult {
  outputDir: string;
  exportedAt: string;
  appVersion: string;
  pendingSuggestionsCount: number;
  pendingQuarantineCount: number;
  validatedLinksCount: number;
  files: ExportedFileInfo[];
}

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

export interface DialogoBridge {
  chooseProjectSavePath(): Promise<Result<string | null>>;
  chooseProjectFile(): Promise<Result<string | null>>;
  chooseMaterialFile(): Promise<Result<string | null>>;
  createProject(request: CreateProjectRequest): Promise<Result<WorkspaceState>>;
  openProject(filePath: string): Promise<Result<WorkspaceState>>;
  getWorkspace(): Promise<Result<WorkspaceState | null>>;
  nextExternalCode(): Promise<Result<string>>;
  importMaterial(request: ImportMaterialRequest): Promise<Result<MaterialSummary>>;
  listContextUnits(materialId: string): Promise<Result<ContextUnitView[]>>;
  mergeWithPrevious(
    materialId: string,
    unitId: string,
  ): Promise<Result<ContextUnitView[]>>;
  splitAt(materialId: string, offset: number): Promise<Result<ContextUnitView[]>>;
  moveBoundary(
    materialId: string,
    unitId: string,
    offset: number,
  ): Promise<Result<ContextUnitView[]>>;
  getAiSettings(provider?: AiProviderKind): Promise<Result<AiSettingsView>>;
  saveAiSettings(request: SaveAiSettingsRequest): Promise<Result<AiSettingsView>>;
  clearAiKey(provider: AiProviderKind): Promise<Result<AiSettingsView>>;
  getPendingGeneration(
    materialId: string,
  ): Promise<Result<PendingGenerationState>>;
  generateSuggestions(
    request: GenerateSuggestionsRequest,
  ): Promise<Result<GenerationSummary>>;
  listQuarantine(
    materialId?: string,
    includeResolved?: boolean,
  ): Promise<Result<QuarantineEntryView[]>>;
  adjustQuarantine(
    request: AdjustQuarantineRequest,
  ): Promise<Result<AdjustQuarantineResult>>;
  discardQuarantine(
    quarantineId: string,
  ): Promise<Result<QuarantineEntryView>>;
  listAuditTrail(): Promise<Result<AuditLogEntryView[]>>;
  /** Assina o progresso real dos lotes; devolve a função para cancelar. */
  onGenerationProgress(
    callback: (progress: GenerationProgress) => void,
  ): () => void;
  getValidationQueue(
    materialId: string,
  ): Promise<Result<ValidationQueueView>>;
  acceptSuggestion(suggestionId: string): Promise<Result<ValidationQueueView>>;
  editSuggestion(
    request: EditSuggestionRequest,
  ): Promise<Result<ValidationQueueView>>;
  rejectSuggestion(suggestionId: string): Promise<Result<ValidationQueueView>>;
  createManualCoding(
    request: CreateManualCodingRequest,
  ): Promise<Result<ValidationQueueView>>;
  getCategoryTree(): Promise<Result<CategoryTreeView>>;
  createCategory(
    request: CreateCategoryRequest,
  ): Promise<Result<CategoryTreeView>>;
  createCode(request: CreateCodeRequest): Promise<Result<CategoryTreeView>>;
  getCategoryNodeEvidence(
    nodeId: string,
  ): Promise<Result<CategoryNodeDetailView>>;
  moveCategoryNode(
    request: MoveCategoryNodeRequest,
  ): Promise<Result<CategoryTreeView>>;
  renameCode(request: RenameCodeRequest): Promise<Result<CategoryTreeView>>;
  mergeCodes(request: MergeCodesRequest): Promise<Result<CategoryTreeView>>;
  chooseExportDirectory(): Promise<Result<string | null>>;
  getExportReadiness(): Promise<Result<ExportReadinessView>>;
  savePrivacyTerms(terms: string[]): Promise<Result<string[]>>;
  checkPrivacy(terms?: string[]): Promise<Result<PrivacyCheckResult>>;
  exportProject(request: ExportProjectRequest): Promise<Result<ExportProjectResult>>;
}
