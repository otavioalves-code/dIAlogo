import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { UserFacingError } from './errors';
import {
  collectExportSnapshot,
  readAppVersion,
  type ExportSnapshot,
} from './export-data';
import { buildAuditAnnexDocx, buildResearchReportDocx } from './export-docx';
import {
  assertPrivacyClear,
  getPrivacyBlockedTerms,
  normalizePrivacyTerms,
  savePrivacyBlockedTerms,
} from './privacy';
import type {
  ExportProjectRequest,
  ExportProjectResult,
  ExportedFileInfo,
} from './types';

export const EXPORT_FILE_NAMES = {
  report_docx: 'dialogo-relatorio-pesquisa.docx',
  audit_docx: 'dialogo-anexo-auditoria.docx',
  matrix_csv: 'dialogo-matriz-codificacao.csv',
  frequencies_csv: 'dialogo-frequencias.csv',
  project_json: 'dialogo-projeto.json',
} as const;

const UTF8_BOM = '\uFEFF';
const CSV_DELIMITER = ';';

/**
 * Formata uma célula segundo a RFC 4180 usando `;` como delimitador.
 */
export function formatCsvCell(value: string | number): string {
  const text = String(value);
  if (
    text.includes(CSV_DELIMITER) ||
    text.includes('"') ||
    text.includes('\r') ||
    text.includes('\n')
  ) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number)[])[],
): string {
  const lines = [headers, ...rows].map((row) =>
    row.map(formatCsvCell).join(CSV_DELIMITER),
  );
  return `${UTF8_BOM}${lines.join('\r\n')}\r\n`;
}

export function buildCodingMatrixCsv(snapshot: ExportSnapshot): string {
  const headers = [
    'material',
    'context_unit_id',
    'start_offset',
    'end_offset',
    'texto_trecho',
    'codigo',
    'categoria',
    'subcategoria',
    'data_decisao',
  ];
  const rows = snapshot.validatedLinks.map((link) => [
    link.materialExternalCode,
    link.contextUnitDisplayId,
    link.startOffset,
    link.endOffset,
    link.verbatimText,
    link.codeName,
    link.categoryName,
    link.subcategoryName,
    link.validatedAt,
  ]);
  return buildCsv(headers, rows);
}

export function buildFrequenciesCsv(snapshot: ExportSnapshot): string {
  const headers = [
    'categoria',
    'subcategoria',
    'codigo',
    'contagem',
    'porcentagem',
  ];
  const rows = snapshot.frequencyRows.map((row) => [
    row.categoryName || 'Sem categoria',
    row.subcategoryName,
    row.codeName,
    row.count,
    row.percentage.toFixed(2),
  ]);
  return buildCsv(headers, rows);
}

export function buildPortableJson(
  snapshot: ExportSnapshot,
  appVersion: string,
  exportedAt: string,
): string {
  const payload = {
    schema_version: '1.0',
    app_version: appVersion,
    exported_at: exportedAt,
    project: {
      id: snapshot.project.id,
      title: snapshot.project.title,
      research_objective: snapshot.project.researchObjective,
      methodology_notes: snapshot.project.methodologyNotes,
      created_at: snapshot.project.createdAt,
      updated_at: snapshot.project.updatedAt,
    },
    research_materials: snapshot.materials.map((material) => ({
      id: material.id,
      external_code: material.externalCode,
      title: material.title,
      char_length: material.charLength,
      content_sha256: material.contentSha256,
      content_text: material.contentText,
      metadata: material.metadata,
      imported_at: material.importedAt,
    })),
    context_units: snapshot.contextUnits.map((unit) => ({
      id: unit.id,
      research_material_id: unit.researchMaterialId,
      display_id: unit.displayId,
      sequence_num: unit.sequenceNum,
      start_offset: unit.startOffset,
      end_offset: unit.endOffset,
      excerpt_text: unit.excerptText,
      speaker_turn_note: unit.speakerTurnNote,
      created_at: unit.createdAt,
    })),
    categories: snapshot.categories.map((category) => ({
      id: category.id,
      project_id: category.projectId,
      parent_id: category.parentId,
      level: category.level,
      name: category.name,
      definition: category.definition,
      origin_type: category.originType,
      color_hex: category.colorHex,
      display_order: category.displayOrder,
      created_at: category.createdAt,
      updated_at: category.updatedAt,
    })),
    codes: snapshot.codes.map((code) => ({
      id: code.id,
      project_id: code.projectId,
      category_id: code.categoryId,
      name: code.name,
      description: code.description,
      origin_type: code.originType,
      color_hex: code.colorHex,
      created_at: code.createdAt,
      updated_at: code.updatedAt,
    })),
    registration_units: snapshot.registrationUnits.map((unit) => ({
      id: unit.id,
      research_material_id: unit.researchMaterialId,
      context_unit_id: unit.contextUnitId,
      start_offset: unit.startOffset,
      end_offset: unit.endOffset,
      verbatim_text: unit.verbatimText,
      created_by: unit.createdBy,
      review_status: unit.reviewStatus,
      created_at: unit.createdAt,
      updated_at: unit.updatedAt,
    })),
    unit_codes: snapshot.unitCodes.map((link) => ({
      registration_unit_id: link.registrationUnitId,
      code_id: link.codeId,
      source_suggestion_id: link.sourceSuggestionId,
      validation_source: link.validationSource,
      validated_at: link.validatedAt,
    })),
    ai_suggestions: snapshot.aiSuggestions.map((suggestion) => ({
      id: suggestion.id,
      project_id: suggestion.projectId,
      registration_unit_id: suggestion.registrationUnitId,
      proposed_start_offset: suggestion.proposedStartOffset,
      proposed_end_offset: suggestion.proposedEndOffset,
      proposed_verbatim_text: suggestion.proposedVerbatimText,
      proposed_code_name: suggestion.proposedCodeName,
      proposed_category_name: suggestion.proposedCategoryName,
      proposed_subcategory_name: suggestion.proposedSubcategoryName,
      justification_text: suggestion.justificationText,
      model_name: suggestion.modelName,
      decision_status: suggestion.decisionStatus,
      researcher_note: suggestion.researcherNote,
      created_at: suggestion.createdAt,
      decided_at: suggestion.decidedAt,
    })),
    generation_runs: snapshot.generationRuns.map((run) => ({
      id: run.id,
      project_id: run.projectId,
      material_id: run.materialId,
      provider: run.provider,
      model: run.model,
      batch_size: run.batchSize,
      batch_count: run.batchCount,
      status: run.status,
      contexts_analyzed: run.contextsAnalyzed,
      suggestions_count: run.suggestionsCount,
      quarantine_count: run.quarantineCount,
      error_message: run.errorMessage,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
    })),
    quarantined_suggestions: snapshot.quarantineEntries.map((entry) => ({
      id: entry.id,
      context_unit_id: entry.contextUnitId,
      display_id: entry.displayId,
      material_external_code: entry.materialExternalCode,
      proposed_text: entry.proposedText,
      proposed_code_name: entry.proposedCodeName,
      proposed_category_name: entry.proposedCategoryName,
      proposed_subcategory_name: entry.proposedSubcategoryName,
      retention_reason: entry.reason,
      generated_at: entry.generatedAt,
      outcome: entry.outcome,
      resolved_at: entry.resolvedAt,
    })),
    researcher_decisions_log: snapshot.auditTrail.map((entry) => ({
      id: entry.id,
      created_at: entry.createdAt,
      target_entity_type: entry.targetEntityType,
      target_entity_id: entry.targetEntityId,
      action_type: entry.actionType,
      before_state: parseJsonSafe(entry.beforeStateJson),
      after_state: parseJsonSafe(entry.afterStateJson),
    })),
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

function parseJsonSafe(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

export async function exportProjectFiles(
  db: DatabaseSync,
  projectId: string,
  request: ExportProjectRequest,
): Promise<ExportProjectResult> {
  const trimmedDir = String(request.outputDir ?? '').trim();
  if (!trimmedDir) {
    throw new UserFacingError(
      'Escolha uma pasta do computador para salvar os arquivos exportados.',
    );
  }
  const outputDir = path.resolve(trimmedDir);

  const savedTerms = getPrivacyBlockedTerms(db, projectId);
  const requestedTerms =
    request.blockedTerms !== undefined
      ? normalizePrivacyTerms(request.blockedTerms)
      : [];
  // Lista vazia/ausente na exportação não apaga a trava salva: para limpar a
  // lista, o pesquisador usa explicitamente o canal de salvar termos.
  const terms = requestedTerms.length > 0 ? requestedTerms : savedTerms;

  // A trava local de privacidade precisa aprovar todo o projeto antes de gerar
  // ou gravar qualquer arquivo. A lista só é persistida se a trava aprovar.
  assertPrivacyClear(db, projectId, terms);
  if (requestedTerms.length > 0) {
    savePrivacyBlockedTerms(db, projectId, requestedTerms);
  }

  const snapshot = collectExportSnapshot(db, projectId);
  const appVersion = readAppVersion();
  const exportedAt = new Date().toISOString();

  const [reportBuffer, auditBuffer] = await Promise.all([
    buildResearchReportDocx(snapshot, appVersion, exportedAt),
    buildAuditAnnexDocx(snapshot, appVersion, exportedAt),
  ]);
  const matrixCsv = buildCodingMatrixCsv(snapshot);
  const frequenciesCsv = buildFrequenciesCsv(snapshot);
  const projectJson = buildPortableJson(snapshot, appVersion, exportedAt);

  try {
    await mkdir(outputDir, { recursive: true });
    const entries: Array<{
      kind: ExportedFileInfo['kind'];
      fileName: string;
      content: Buffer | string;
    }> = [
      {
        kind: 'report_docx',
        fileName: EXPORT_FILE_NAMES.report_docx,
        content: reportBuffer,
      },
      {
        kind: 'audit_docx',
        fileName: EXPORT_FILE_NAMES.audit_docx,
        content: auditBuffer,
      },
      {
        kind: 'matrix_csv',
        fileName: EXPORT_FILE_NAMES.matrix_csv,
        content: matrixCsv,
      },
      {
        kind: 'frequencies_csv',
        fileName: EXPORT_FILE_NAMES.frequencies_csv,
        content: frequenciesCsv,
      },
      {
        kind: 'project_json',
        fileName: EXPORT_FILE_NAMES.project_json,
        content: projectJson,
      },
    ];

    const files: ExportedFileInfo[] = [];
    for (const entry of entries) {
      const filePath = path.join(outputDir, entry.fileName);
      if (typeof entry.content === 'string') {
        await writeFile(filePath, entry.content, 'utf8');
      } else {
        await writeFile(filePath, entry.content);
      }
      files.push({
        kind: entry.kind,
        fileName: entry.fileName,
        filePath,
      });
    }

    return {
      outputDir,
      exportedAt,
      appVersion,
      pendingSuggestionsCount: snapshot.readiness.pendingSuggestionsCount,
      pendingQuarantineCount: snapshot.readiness.pendingQuarantineCount,
      validatedLinksCount: snapshot.validatedLinks.length,
      files,
    };
  } catch (error) {
    if (error instanceof UserFacingError) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new UserFacingError(
      `Não foi possível gravar os arquivos na pasta escolhida. Verifique as permissões e tente novamente. (${detail})`,
    );
  }
}
