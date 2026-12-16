import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { displayContextUnitId } from './context-units';
import { UserFacingError } from './errors';
import { getPrivacyBlockedTerms } from './privacy';
import { listAuditTrail, listQuarantineEntries } from './transversal';
import type {
  AuditLogEntryView,
  ExportReadinessView,
  QuarantineEntryView,
} from './types';

export function readAppVersion(): string {
  const candidates = [
    path.resolve(__dirname, '..', '..', 'package.json'),
    path.resolve(process.cwd(), 'package.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (!existsSync(candidate)) {
        continue;
      }
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as {
        version?: unknown;
      };
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // Continua para o fallback seguro.
    }
  }
  return '0.1.0';
}

export interface ProjectExportRecord {
  id: string;
  title: string;
  researchObjective: string;
  methodologyNotes: string;
  createdAt: string;
  updatedAt: string;
}

export interface MaterialExportRecord {
  id: string;
  externalCode: string;
  title: string;
  charLength: number;
  contentSha256: string;
  contentText: string;
  metadata: unknown;
  importedAt: string;
  contextUnitCount: number;
}

export interface ContextUnitExportRecord {
  id: string;
  researchMaterialId: string;
  materialExternalCode: string;
  displayId: string;
  sequenceNum: number;
  startOffset: number;
  endOffset: number;
  excerptText: string;
  speakerTurnNote: string;
  createdAt: string;
}

export interface CategoryExportRecord {
  id: string;
  projectId: string;
  parentId: string | null;
  level: number;
  name: string;
  definition: string;
  originType: string;
  colorHex: string;
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface CodeExportRecord {
  id: string;
  projectId: string;
  categoryId: string | null;
  name: string;
  description: string;
  originType: string;
  colorHex: string;
  createdAt: string;
  updatedAt: string;
}

export interface RegistrationUnitExportRecord {
  id: string;
  researchMaterialId: string;
  contextUnitId: string;
  startOffset: number;
  endOffset: number;
  verbatimText: string;
  createdBy: string;
  reviewStatus: string;
  createdAt: string;
  updatedAt: string;
}

export interface UnitCodeExportRecord {
  registrationUnitId: string;
  codeId: string;
  sourceSuggestionId: string | null;
  validationSource: string;
  validatedAt: string;
}

export interface AiSuggestionExportRecord {
  id: string;
  projectId: string;
  registrationUnitId: string;
  proposedStartOffset: number;
  proposedEndOffset: number;
  proposedVerbatimText: string;
  proposedCodeName: string;
  proposedCategoryName: string;
  proposedSubcategoryName: string;
  justificationText: string;
  modelName: string;
  decisionStatus: string;
  researcherNote: string;
  createdAt: string;
  decidedAt: string | null;
}

export interface GenerationRunExportRecord {
  id: string;
  projectId: string;
  materialId: string;
  materialExternalCode: string;
  provider: string;
  model: string;
  batchSize: number;
  batchCount: number;
  status: string;
  contextsAnalyzed: number;
  suggestionsCount: number;
  quarantineCount: number;
  errorMessage: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface DecisionScoreboard {
  totalSuggestions: number;
  accepted: number;
  edited: number;
  rejected: number;
  pending: number;
  manualValidated: number;
  quarantinePending: number;
  quarantineAdjusted: number;
  quarantineDiscarded: number;
}

export interface ValidatedLinkExportRow {
  registrationUnitId: string;
  materialId: string;
  materialExternalCode: string;
  contextUnitId: string;
  contextUnitDisplayId: string;
  contextUnitExcerpt: string;
  startOffset: number;
  endOffset: number;
  verbatimText: string;
  codeId: string;
  codeName: string;
  categoryId: string | null;
  rootCategoryId: string | null;
  categoryName: string;
  subcategoryName: string;
  categoryOrder: number;
  subcategoryOrder: number;
  validationSource: string;
  validatedAt: string;
}

export interface CodeFrequencyRow {
  codeId: string;
  rootCategoryId: string | null;
  categoryName: string;
  subcategoryName: string;
  codeName: string;
  count: number;
  percentage: number;
  categoryOrder: number;
  subcategoryOrder: number;
}

export interface QuoteGroup {
  categoryName: string;
  quotes: ValidatedLinkExportRow[];
}

export interface AuditAnnexDecisionRow {
  id: string;
  createdAt: string;
  contextLabel: string;
  proposalSummary: string;
  justificationText: string;
  decisionLabel: string;
  changesSummary: string;
}

export interface ExportSnapshot {
  project: ProjectExportRecord;
  readiness: ExportReadinessView;
  materials: MaterialExportRecord[];
  contextUnits: ContextUnitExportRecord[];
  categories: CategoryExportRecord[];
  codes: CodeExportRecord[];
  registrationUnits: RegistrationUnitExportRecord[];
  unitCodes: UnitCodeExportRecord[];
  aiSuggestions: AiSuggestionExportRecord[];
  generationRuns: GenerationRunExportRecord[];
  scoreboard: DecisionScoreboard;
  validatedLinks: ValidatedLinkExportRow[];
  frequencyRows: CodeFrequencyRow[];
  quoteGroups: QuoteGroup[];
  auditTrail: AuditLogEntryView[];
  auditDecisions: AuditAnnexDecisionRow[];
  quarantineEntries: QuarantineEntryView[];
}

function parseJsonSafe(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const parsed = parseJsonSafe(raw);
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return null;
}

function scalarCount(
  db: DatabaseSync,
  sql: string,
  ...params: Array<string | number>
): number {
  const row = db.prepare(sql).get(...params) as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

/**
 * Devolve os números atuais do projeto para a tela Exportar (etapa 7):
 * pendências de validação, itens na Bandeja de Atenção, vínculos validados e
 * lista salva de termos proibidos.
 */
export function getExportReadiness(
  db: DatabaseSync,
  projectId: string,
): ExportReadinessView {
  const materialsCount = scalarCount(
    db,
    'SELECT COUNT(*) AS n FROM research_materials WHERE project_id = ?',
    projectId,
  );
  const pendingSuggestionsCount = scalarCount(
    db,
    `SELECT COUNT(*) AS n
     FROM ai_suggestions
     WHERE project_id = ? AND decision_status = 'pendente'`,
    projectId,
  );
  const pendingQuarantineCount = scalarCount(
    db,
    `SELECT COUNT(*) AS n
     FROM quarantined_suggestions
     WHERE project_id = ? AND outcome = 'pendente'`,
    projectId,
  );
  const validatedUnitsCount = scalarCount(
    db,
    `SELECT COUNT(*) AS n
     FROM registration_units ru
     JOIN research_materials m ON m.id = ru.research_material_id
     WHERE m.project_id = ? AND ru.review_status = 'validada'`,
    projectId,
  );
  const validatedLinksCount = scalarCount(
    db,
    `SELECT COUNT(*) AS n
     FROM unit_codes uc
     JOIN registration_units ru ON ru.id = uc.registration_unit_id
     JOIN codes c ON c.id = uc.code_id
     WHERE c.project_id = ? AND ru.review_status = 'validada'`,
    projectId,
  );

  return {
    materialsCount,
    pendingSuggestionsCount,
    pendingQuarantineCount,
    validatedUnitsCount,
    validatedLinksCount,
    blockedTerms: getPrivacyBlockedTerms(db, projectId),
  };
}

function summarizeProposal(
  beforeObj: Record<string, unknown> | null,
  fallbackSummary: string,
): string {
  if (!beforeObj || Object.keys(beforeObj).length === 0) {
    return fallbackSummary;
  }
  const parts: string[] = [];
  const codigo = typeof beforeObj.codigo === 'string' ? beforeObj.codigo.trim() : '';
  const categoria =
    typeof beforeObj.categoria === 'string' ? beforeObj.categoria.trim() : '';
  const subcategoria =
    typeof beforeObj.subcategoria === 'string'
      ? beforeObj.subcategoria.trim()
      : '';
  if (codigo) {
    const pathLabel = categoria
      ? subcategoria
        ? `${categoria} > ${subcategoria}`
        : categoria
      : 'Sem categoria';
    parts.push(`Código "${codigo}" (${pathLabel})`);
  }
  const recorte =
    typeof beforeObj.recorte === 'object' &&
    beforeObj.recorte !== null &&
    !Array.isArray(beforeObj.recorte)
      ? (beforeObj.recorte as Record<string, unknown>)
      : null;
  if (recorte && typeof recorte.texto === 'string' && recorte.texto.trim()) {
    parts.push(`Trecho: "${recorte.texto.trim()}"`);
  }
  if (
    typeof beforeObj.texto_ia_proposto === 'string' &&
    beforeObj.texto_ia_proposto.trim()
  ) {
    parts.push(`Proposta: "${beforeObj.texto_ia_proposto.trim()}"`);
  }
  return parts.length > 0 ? parts.join(' | ') : fallbackSummary;
}

function describeEditChanges(
  entry: AuditLogEntryView,
  beforeObj: Record<string, unknown> | null,
  afterObj: Record<string, unknown> | null,
): string {
  if (!beforeObj || !afterObj) {
    return entry.afterSummary;
  }

  if (entry.actionType === 'editar_sugestao') {
    const diffs: string[] = [];
    const beforeCode =
      typeof beforeObj.codigo === 'string' ? beforeObj.codigo.trim() : '';
    const afterCode =
      typeof afterObj.codigo === 'string' ? afterObj.codigo.trim() : '';
    if (beforeCode !== afterCode) {
      diffs.push(`Código: "${beforeCode}" -> "${afterCode}"`);
    }

    const beforeCat =
      typeof beforeObj.categoria === 'string' ? beforeObj.categoria.trim() : '';
    const afterCat =
      typeof afterObj.categoria === 'string' ? afterObj.categoria.trim() : '';
    if (beforeCat !== afterCat) {
      diffs.push(
        `Categoria: "${beforeCat || 'Sem categoria'}" -> "${
          afterCat || 'Sem categoria'
        }"`,
      );
    }

    const beforeSub =
      typeof beforeObj.subcategoria === 'string'
        ? beforeObj.subcategoria.trim()
        : '';
    const afterSub =
      typeof afterObj.subcategoria === 'string'
        ? afterObj.subcategoria.trim()
        : '';
    if (beforeSub !== afterSub) {
      diffs.push(
        `Subcategoria: "${beforeSub || 'Nenhuma'}" -> "${
          afterSub || 'Nenhuma'
        }"`,
      );
    }

    const beforeCut =
      typeof beforeObj.recorte === 'object' &&
      beforeObj.recorte !== null &&
      !Array.isArray(beforeObj.recorte)
        ? (beforeObj.recorte as Record<string, unknown>)
        : null;
    const afterCut =
      typeof afterObj.recorte === 'object' &&
      afterObj.recorte !== null &&
      !Array.isArray(afterObj.recorte)
        ? (afterObj.recorte as Record<string, unknown>)
        : null;
    if (beforeCut && afterCut) {
      const bText = typeof beforeCut.texto === 'string' ? beforeCut.texto : '';
      const aText = typeof afterCut.texto === 'string' ? afterCut.texto : '';
      const bStart = Number(beforeCut.inicio ?? 0);
      const bEnd = Number(beforeCut.fim ?? 0);
      const aStart = Number(afterCut.inicio ?? 0);
      const aEnd = Number(afterCut.fim ?? 0);
      if (bText !== aText || bStart !== aStart || bEnd !== aEnd) {
        diffs.push(
          `Recorte: "${bText}" [${bStart}..${bEnd}] -> "${aText}" [${aStart}..${aEnd}]`,
        );
      }
    }

    return diffs.length > 0
      ? diffs.join('; ')
      : `Validada sem alteração de texto ou código (${entry.afterSummary})`;
  }

  if (entry.actionType === 'renomear') {
    const bName = typeof beforeObj.nome === 'string' ? beforeObj.nome : '';
    const aName = typeof afterObj.nome === 'string' ? afterObj.nome : '';
    if (bName && aName && bName !== aName) {
      return `Nome: "${bName}" -> "${aName}"`;
    }
  }

  if (entry.actionType === 'reagrupar') {
    const bPath =
      typeof beforeObj.categoria_caminho === 'string'
        ? beforeObj.categoria_caminho
        : typeof beforeObj.caminho === 'string'
          ? beforeObj.caminho
          : '';
    const aPath =
      typeof afterObj.categoria_caminho === 'string'
        ? afterObj.categoria_caminho
        : typeof afterObj.caminho === 'string'
          ? afterObj.caminho
          : '';
    if (bPath && aPath && bPath !== aPath) {
      return `Destino: "${bPath}" -> "${aPath}"`;
    }
    const source =
      typeof beforeObj.codigo_origem === 'object' &&
      beforeObj.codigo_origem !== null
        ? (beforeObj.codigo_origem as Record<string, unknown>)
        : null;
    const target =
      typeof afterObj.codigo_destino === 'object' &&
      afterObj.codigo_destino !== null
        ? (afterObj.codigo_destino as Record<string, unknown>)
        : null;
    if (source && target) {
      return `Fusão: "${String(source.nome ?? '')}" -> "${String(
        target.nome ?? '',
      )}"`;
    }
  }

  return entry.afterSummary;
}

export function collectExportSnapshot(
  db: DatabaseSync,
  projectId: string,
): ExportSnapshot {
  const projectRow = db
    .prepare(
      `SELECT id, title, research_objective, methodology_notes, created_at, updated_at
       FROM projects WHERE id = ?`,
    )
    .get(projectId) as
    | {
        id: string;
        title: string;
        research_objective: string;
        methodology_notes: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;
  if (!projectRow) {
    throw new UserFacingError('Projeto não encontrado dentro do arquivo.');
  }
  const project: ProjectExportRecord = {
    id: String(projectRow.id),
    title: String(projectRow.title),
    researchObjective: String(projectRow.research_objective),
    methodologyNotes: String(projectRow.methodology_notes),
    createdAt: String(projectRow.created_at),
    updatedAt: String(projectRow.updated_at),
  };

  const readiness = getExportReadiness(db, projectId);

  const materialRows = db
    .prepare(
      `SELECT m.id, m.external_code, m.title, m.char_length, m.content_sha256,
              m.content_text, m.metadata_json, m.imported_at,
              (SELECT COUNT(*) FROM context_units cu
               WHERE cu.research_material_id = m.id) AS unit_count
       FROM research_materials m
       WHERE m.project_id = ?
       ORDER BY m.imported_at ASC, m.external_code ASC`,
    )
    .all(projectId) as Array<{
    id: string;
    external_code: string;
    title: string;
    char_length: number;
    content_sha256: string;
    content_text: string;
    metadata_json: string;
    imported_at: string;
    unit_count: number;
  }>;
  const materials: MaterialExportRecord[] = materialRows.map((row) => ({
    id: String(row.id),
    externalCode: String(row.external_code),
    title: String(row.title),
    charLength: Number(row.char_length),
    contentSha256: String(row.content_sha256),
    contentText: String(row.content_text),
    metadata: parseJsonSafe(String(row.metadata_json)),
    importedAt: String(row.imported_at),
    contextUnitCount: Number(row.unit_count),
  }));

  const contextRows = db
    .prepare(
      `SELECT cu.id, cu.research_material_id, m.external_code, cu.sequence_num,
              cu.start_offset, cu.end_offset, cu.excerpt_text,
              cu.speaker_turn_note, cu.created_at
       FROM context_units cu
       JOIN research_materials m ON m.id = cu.research_material_id
       WHERE m.project_id = ?
       ORDER BY m.imported_at ASC, m.external_code ASC, cu.sequence_num ASC`,
    )
    .all(projectId) as Array<{
    id: string;
    research_material_id: string;
    external_code: string;
    sequence_num: number;
    start_offset: number;
    end_offset: number;
    excerpt_text: string;
    speaker_turn_note: string;
    created_at: string;
  }>;
  const contextUnits: ContextUnitExportRecord[] = contextRows.map((row) => ({
    id: String(row.id),
    researchMaterialId: String(row.research_material_id),
    materialExternalCode: String(row.external_code),
    displayId: displayContextUnitId(Number(row.sequence_num)),
    sequenceNum: Number(row.sequence_num),
    startOffset: Number(row.start_offset),
    endOffset: Number(row.end_offset),
    excerptText: String(row.excerpt_text),
    speakerTurnNote: String(row.speaker_turn_note),
    createdAt: String(row.created_at),
  }));
  const contextLabelById = new Map(
    contextUnits.map((unit) => [
      unit.id,
      `${unit.materialExternalCode} · ${unit.displayId}`,
    ]),
  );

  const categoryRows = db
    .prepare(
      `SELECT id, project_id, parent_id, level, name, definition, origin_type,
              color_hex, display_order, created_at, updated_at
       FROM categories
       WHERE project_id = ?
       ORDER BY level ASC, display_order ASC, created_at ASC, name ASC`,
    )
    .all(projectId) as Array<{
    id: string;
    project_id: string;
    parent_id: string | null;
    level: number;
    name: string;
    definition: string;
    origin_type: string;
    color_hex: string;
    display_order: number;
    created_at: string;
    updated_at: string;
  }>;
  const categories: CategoryExportRecord[] = categoryRows.map((row) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    parentId: row.parent_id ? String(row.parent_id) : null,
    level: Number(row.level),
    name: String(row.name),
    definition: String(row.definition),
    originType: String(row.origin_type),
    colorHex: String(row.color_hex),
    displayOrder: Number(row.display_order),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }));

  const codeRows = db
    .prepare(
      `SELECT id, project_id, category_id, name, description, origin_type,
              color_hex, created_at, updated_at
       FROM codes
       WHERE project_id = ?
       ORDER BY name ASC, created_at ASC, id ASC`,
    )
    .all(projectId) as Array<{
    id: string;
    project_id: string;
    category_id: string | null;
    name: string;
    description: string;
    origin_type: string;
    color_hex: string;
    created_at: string;
    updated_at: string;
  }>;
  const codes: CodeExportRecord[] = codeRows.map((row) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    categoryId: row.category_id ? String(row.category_id) : null,
    name: String(row.name),
    description: String(row.description),
    originType: String(row.origin_type),
    colorHex: String(row.color_hex),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }));

  const regRows = db
    .prepare(
      `SELECT ru.id, ru.research_material_id, ru.context_unit_id, ru.start_offset,
              ru.end_offset, ru.verbatim_text, ru.created_by, ru.review_status,
              ru.created_at, ru.updated_at
       FROM registration_units ru
       JOIN research_materials m ON m.id = ru.research_material_id
       WHERE m.project_id = ?
       ORDER BY m.imported_at ASC, m.external_code ASC, ru.start_offset ASC, ru.id ASC`,
    )
    .all(projectId) as Array<{
    id: string;
    research_material_id: string;
    context_unit_id: string;
    start_offset: number;
    end_offset: number;
    verbatim_text: string;
    created_by: string;
    review_status: string;
    created_at: string;
    updated_at: string;
  }>;
  const registrationUnits: RegistrationUnitExportRecord[] = regRows.map(
    (row) => ({
      id: String(row.id),
      researchMaterialId: String(row.research_material_id),
      contextUnitId: String(row.context_unit_id),
      startOffset: Number(row.start_offset),
      endOffset: Number(row.end_offset),
      verbatimText: String(row.verbatim_text),
      createdBy: String(row.created_by),
      reviewStatus: String(row.review_status),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }),
  );

  const unitCodeRows = db
    .prepare(
      `SELECT uc.registration_unit_id, uc.code_id, uc.source_suggestion_id,
              uc.validation_source, uc.validated_at
       FROM unit_codes uc
       JOIN codes c ON c.id = uc.code_id
       WHERE c.project_id = ?
       ORDER BY uc.validated_at ASC, uc.registration_unit_id ASC, uc.code_id ASC`,
    )
    .all(projectId) as Array<{
    registration_unit_id: string;
    code_id: string;
    source_suggestion_id: string | null;
    validation_source: string;
    validated_at: string;
  }>;
  const unitCodes: UnitCodeExportRecord[] = unitCodeRows.map((row) => ({
    registrationUnitId: String(row.registration_unit_id),
    codeId: String(row.code_id),
    sourceSuggestionId: row.source_suggestion_id
      ? String(row.source_suggestion_id)
      : null,
    validationSource: String(row.validation_source),
    validatedAt: String(row.validated_at),
  }));

  const suggestionRows = db
    .prepare(
      `SELECT id, project_id, registration_unit_id, proposed_start_offset,
              proposed_end_offset, proposed_verbatim_text, proposed_code_name,
              proposed_category_name, proposed_subcategory_name,
              justification_text, model_name, decision_status, researcher_note,
              created_at, decided_at
       FROM ai_suggestions
       WHERE project_id = ?
       ORDER BY created_at ASC, id ASC`,
    )
    .all(projectId) as Array<{
    id: string;
    project_id: string;
    registration_unit_id: string;
    proposed_start_offset: number;
    proposed_end_offset: number;
    proposed_verbatim_text: string;
    proposed_code_name: string;
    proposed_category_name: string;
    proposed_subcategory_name: string;
    justification_text: string;
    model_name: string;
    decision_status: string;
    researcher_note: string;
    created_at: string;
    decided_at: string | null;
  }>;
  const aiSuggestions: AiSuggestionExportRecord[] = suggestionRows.map(
    (row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      registrationUnitId: String(row.registration_unit_id),
      proposedStartOffset: Number(row.proposed_start_offset),
      proposedEndOffset: Number(row.proposed_end_offset),
      proposedVerbatimText: String(row.proposed_verbatim_text),
      proposedCodeName: String(row.proposed_code_name),
      proposedCategoryName: String(row.proposed_category_name),
      proposedSubcategoryName: String(row.proposed_subcategory_name),
      justificationText: String(row.justification_text),
      modelName: String(row.model_name),
      decisionStatus: String(row.decision_status),
      researcherNote: String(row.researcher_note),
      createdAt: String(row.created_at),
      decidedAt: row.decided_at ? String(row.decided_at) : null,
    }),
  );

  const runRows = db
    .prepare(
      `SELECT gr.id, gr.project_id, gr.material_id, m.external_code,
              gr.provider, gr.model, gr.batch_size, gr.batch_count, gr.status,
              gr.contexts_analyzed, gr.suggestions_count, gr.quarantine_count,
              gr.error_message, gr.started_at, gr.finished_at
       FROM generation_runs gr
       JOIN research_materials m ON m.id = gr.material_id
       WHERE gr.project_id = ?
       ORDER BY gr.started_at ASC, gr.id ASC`,
    )
    .all(projectId) as Array<{
    id: string;
    project_id: string;
    material_id: string;
    external_code: string;
    provider: string;
    model: string;
    batch_size: number;
    batch_count: number;
    status: string;
    contexts_analyzed: number;
    suggestions_count: number;
    quarantine_count: number;
    error_message: string;
    started_at: string;
    finished_at: string | null;
  }>;
  const generationRuns: GenerationRunExportRecord[] = runRows.map((row) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    materialId: String(row.material_id),
    materialExternalCode: String(row.external_code),
    provider: String(row.provider),
    model: String(row.model),
    batchSize: Number(row.batch_size),
    batchCount: Number(row.batch_count),
    status: String(row.status),
    contextsAnalyzed: Number(row.contexts_analyzed),
    suggestionsCount: Number(row.suggestions_count),
    quarantineCount: Number(row.quarantine_count),
    errorMessage: String(row.error_message),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
  }));

  const quarantineEntries = listQuarantineEntries(db, projectId, {
    includeResolved: true,
  });

  const scoreboard: DecisionScoreboard = {
    totalSuggestions: aiSuggestions.length,
    accepted: aiSuggestions.filter((item) => item.decisionStatus === 'aceita')
      .length,
    edited: aiSuggestions.filter((item) => item.decisionStatus === 'editada')
      .length,
    rejected: aiSuggestions.filter((item) => item.decisionStatus === 'rejeitada')
      .length,
    pending: aiSuggestions.filter((item) => item.decisionStatus === 'pendente')
      .length,
    manualValidated: unitCodes.filter(
      (link) => link.validationSource === 'manual_pesquisador',
    ).length,
    quarantinePending: quarantineEntries.filter(
      (entry) => entry.outcome === 'pendente',
    ).length,
    quarantineAdjusted: quarantineEntries.filter(
      (entry) => entry.outcome === 'ajustada',
    ).length,
    quarantineDiscarded: quarantineEntries.filter(
      (entry) => entry.outcome === 'descartada',
    ).length,
  };

  // Apenas vínculos validados entram nos resultados, matriz, frequências e citações.
  const validatedRows = db
    .prepare(
      `SELECT ru.id AS registration_unit_id,
              m.id AS material_id,
              m.external_code AS material_external_code,
              cu.id AS context_unit_id,
              cu.sequence_num,
              cu.excerpt_text AS context_unit_excerpt,
              ru.start_offset,
              ru.end_offset,
              ru.verbatim_text,
              c.id AS code_id,
              c.name AS code_name,
              c.category_id,
              CASE
                WHEN cat.level = 1 THEN cat.id
                WHEN cat.level = 2 THEN cat.parent_id
                ELSE NULL
              END AS root_category_id,
              COALESCE(
                CASE
                  WHEN cat.level = 1 THEN cat.name
                  WHEN cat.level = 2 THEN parent.name
                  ELSE ''
                END,
                ''
              ) AS category_name,
              COALESCE(
                CASE WHEN cat.level = 2 THEN cat.name ELSE '' END,
                ''
              ) AS subcategory_name,
              COALESCE(
                CASE
                  WHEN cat.level = 1 THEN cat.display_order
                  WHEN cat.level = 2 THEN parent.display_order
                  ELSE 999999
                END,
                999999
              ) AS category_order,
              COALESCE(
                CASE WHEN cat.level = 2 THEN cat.display_order ELSE -1 END,
                -1
              ) AS subcategory_order,
              uc.validation_source,
              uc.validated_at
       FROM unit_codes uc
       JOIN registration_units ru ON ru.id = uc.registration_unit_id
       JOIN context_units cu ON cu.id = ru.context_unit_id
       JOIN research_materials m ON m.id = ru.research_material_id
       JOIN codes c ON c.id = uc.code_id
       LEFT JOIN categories cat ON cat.id = c.category_id
       LEFT JOIN categories parent ON parent.id = cat.parent_id
       WHERE c.project_id = ? AND ru.review_status = 'validada'
       ORDER BY m.imported_at ASC, m.external_code ASC, cu.sequence_num ASC,
                ru.start_offset ASC, uc.validated_at ASC, c.name ASC`,
    )
    .all(projectId) as Array<{
    registration_unit_id: string;
    material_id: string;
    material_external_code: string;
    context_unit_id: string;
    sequence_num: number;
    context_unit_excerpt: string;
    start_offset: number;
    end_offset: number;
    verbatim_text: string;
    code_id: string;
    code_name: string;
    category_id: string | null;
    root_category_id: string | null;
    category_name: string;
    subcategory_name: string;
    category_order: number;
    subcategory_order: number;
    validation_source: string;
    validated_at: string;
  }>;

  const validatedLinks: ValidatedLinkExportRow[] = validatedRows.map((row) => ({
    registrationUnitId: String(row.registration_unit_id),
    materialId: String(row.material_id),
    materialExternalCode: String(row.material_external_code),
    contextUnitId: String(row.context_unit_id),
    contextUnitDisplayId: displayContextUnitId(Number(row.sequence_num)),
    contextUnitExcerpt: String(row.context_unit_excerpt),
    startOffset: Number(row.start_offset),
    endOffset: Number(row.end_offset),
    verbatimText: String(row.verbatim_text),
    codeId: String(row.code_id),
    codeName: String(row.code_name),
    categoryId: row.category_id ? String(row.category_id) : null,
    rootCategoryId: row.root_category_id ? String(row.root_category_id) : null,
    categoryName: String(row.category_name),
    subcategoryName: String(row.subcategory_name),
    categoryOrder: Number(row.category_order),
    subcategoryOrder: Number(row.subcategory_order),
    validationSource: String(row.validation_source),
    validatedAt: String(row.validated_at),
  }));

  const freqMap = new Map<string, CodeFrequencyRow>();
  const totalValidatedLinks = validatedLinks.length;
  for (const link of validatedLinks) {
    const existing = freqMap.get(link.codeId);
    if (existing) {
      existing.count += 1;
    } else {
      freqMap.set(link.codeId, {
        codeId: link.codeId,
        rootCategoryId: link.rootCategoryId,
        categoryName: link.categoryName,
        subcategoryName: link.subcategoryName,
        codeName: link.codeName,
        count: 1,
        percentage: 0,
        categoryOrder: link.categoryOrder,
        subcategoryOrder: link.subcategoryOrder,
      });
    }
  }
  const frequencyRows = Array.from(freqMap.values())
    .map((entry) => ({
      ...entry,
      percentage:
        totalValidatedLinks > 0
          ? (entry.count * 100) / totalValidatedLinks
          : 0,
    }))
    .sort((a, b) => {
      if (a.categoryOrder !== b.categoryOrder) {
        return a.categoryOrder - b.categoryOrder;
      }
      const catCmp = (a.categoryName || 'zzz').localeCompare(
        b.categoryName || 'zzz',
        'pt-BR',
      );
      if (catCmp !== 0) {
        return catCmp;
      }
      if (a.subcategoryOrder !== b.subcategoryOrder) {
        return a.subcategoryOrder - b.subcategoryOrder;
      }
      const subCmp = a.subcategoryName.localeCompare(b.subcategoryName, 'pt-BR');
      if (subCmp !== 0) {
        return subCmp;
      }
      return a.codeName.localeCompare(b.codeName, 'pt-BR');
    });

  const groupMap = new Map<string, ValidatedLinkExportRow[]>();
  const orderedCategoryKeys = [
    ...new Set(
      frequencyRows.map((row) => row.rootCategoryId ?? '__sem_categoria__'),
    ),
  ];
  for (const categoryKey of orderedCategoryKeys) {
    groupMap.set(categoryKey, []);
  }
  for (const link of validatedLinks) {
    const key = link.rootCategoryId ?? '__sem_categoria__';
    const list = groupMap.get(key) ?? [];
    list.push(link);
    groupMap.set(key, list);
  }
  const quoteGroups: QuoteGroup[] = Array.from(groupMap.entries()).map(
    ([categoryKey, quotes]) => ({
      categoryName:
        quotes[0]?.categoryName ||
        frequencyRows.find(
          (row) => (row.rootCategoryId ?? '__sem_categoria__') === categoryKey,
        )?.categoryName ||
        'Sem categoria',
      quotes,
    }),
  );

  const suggestionsById = new Map(
    aiSuggestions.map((suggestion) => [suggestion.id, suggestion]),
  );
  const regUnitsById = new Map(
    registrationUnits.map((unit) => [unit.id, unit]),
  );
  const auditTrail = listAuditTrail(db, projectId);
  const auditDecisions: AuditAnnexDecisionRow[] = auditTrail.map((entry) => {
    const beforeObj = parseJsonObject(entry.beforeStateJson);
    const afterObj = parseJsonObject(entry.afterStateJson);
    const suggestion =
      entry.targetEntityType === 'ai_suggestion'
        ? suggestionsById.get(entry.targetEntityId)
        : undefined;

    let contextLabel = '';
    const stateContextId =
      typeof (afterObj ?? beforeObj)?.unidade_contexto_id === 'string'
        ? String((afterObj ?? beforeObj)!.unidade_contexto_id)
        : '';
    if (stateContextId && contextLabelById.has(stateContextId)) {
      contextLabel = contextLabelById.get(stateContextId)!;
    } else if (suggestion) {
      const unit = regUnitsById.get(suggestion.registrationUnitId);
      if (unit && contextLabelById.has(unit.contextUnitId)) {
        contextLabel = contextLabelById.get(unit.contextUnitId)!;
      }
    }
    if (!contextLabel) {
      contextLabel = entry.targetEntityTypeLabel;
    }

    const proposalSummary = suggestion
      ? summarizeProposal(beforeObj, entry.beforeSummary)
      : entry.actionType === 'criar_manual' &&
          beforeObj &&
          Object.keys(beforeObj).length === 0
        ? 'Criação manual pelo pesquisador (sem proposta da IA)'
        : summarizeProposal(beforeObj, entry.beforeSummary);

    const justificationText = suggestion
      ? suggestion.justificationText
      : beforeObj?.origem === 'bandeja_atencao'
        ? `Retenção na Bandeja de Atenção: ${String(
            beforeObj.motivo_retencao ?? 'verificação local',
          )}`
        : '— (ação manual do pesquisador)';

    const changesSummary = describeEditChanges(entry, beforeObj, afterObj);

    return {
      id: entry.id,
      createdAt: entry.createdAt,
      contextLabel,
      proposalSummary,
      justificationText,
      decisionLabel: entry.actionLabel,
      changesSummary,
    };
  });

  return {
    project,
    readiness,
    materials,
    contextUnits,
    categories,
    codes,
    registrationUnits,
    unitCodes,
    aiSuggestions,
    generationRuns,
    scoreboard,
    validatedLinks,
    frequencyRows,
    quoteGroups,
    auditTrail,
    auditDecisions,
    quarantineEntries,
  };
}
