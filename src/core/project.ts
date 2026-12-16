import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDatabase, readStorageDiagnostics, inTransaction } from './database';
import { UserFacingError, MATERIAL_NOT_FOUND_MESSAGE } from './errors';
import { createId } from './ids';
import { countCodePoints, sha256Hex } from './normalize';
import { parseMaterialFile } from './material-parser';
import { proposeContextUnits, normalizeMarkers } from './segmentation';
import {
  insertProposedUnits,
  listContextUnits,
  mergeWithPrevious,
  moveBoundary,
  splitAtOffset,
  updateBoundaries,
} from './context-units';
import {
  generateSuggestions,
  getLastGenerationSummary,
  getPendingGeneration,
} from './ai-generation';
import {
  acceptSuggestion,
  createManualCoding,
  editSuggestion,
  getValidationQueue,
  rejectSuggestion,
} from './validation';
import {
  adjustQuarantineItem,
  discardQuarantineItem,
  listAuditTrail,
  listQuarantineEntries,
} from './transversal';
import {
  createCategory,
  createCode,
  getCategoryNodeEvidence,
  getCategoryTree,
  mergeCodes,
  moveCategoryNode,
  renameCode,
} from './category-tree';
import { getExportReadiness } from './export-data';
import { exportProjectFiles } from './export';
import {
  checkProjectPrivacy,
  savePrivacyBlockedTerms,
} from './privacy';
import type {
  AdjustQuarantineRequest,
  AdjustQuarantineResult,
  AiClient,
  AuditLogEntryView,
  CategoryNodeDetailView,
  CategoryTreeView,
  ContextUnitView,
  CreateCategoryRequest,
  CreateCodeRequest,
  CreateManualCodingRequest,
  CreateProjectRequest,
  EditSuggestionRequest,
  ExportProjectRequest,
  ExportProjectResult,
  ExportReadinessView,
  GenerateSuggestionsRequest,
  GenerationProgress,
  GenerationSummary,
  ImportMaterialRequest,
  MaterialSummary,
  MergeCodesRequest,
  MoveCategoryNodeRequest,
  PendingGenerationState,
  PrivacyCheckResult,
  ProjectDetails,
  QuarantineEntryView,
  RenameCodeRequest,
  StorageDiagnostics,
  ValidationQueueView,
} from './types';

interface ProjectRow {
  id: string;
  title: string;
  research_objective: string;
  methodology_notes: string;
  created_at: string;
  updated_at: string;
}

interface MaterialRow {
  id: string;
  external_code: string;
  title: string;
  char_length: number;
  content_sha256: string;
  imported_at: string;
  unit_count: number;
}

const PROJECT_FILE_SUFFIX = '.dialogo.sqlite';

const MATERIAL_SUMMARY_COLUMNS = `
  m.id, m.external_code, m.title, m.char_length, m.content_sha256, m.imported_at,
  (SELECT COUNT(*) FROM context_units cu
    WHERE cu.research_material_id = m.id) AS unit_count`;

function projectFilePath(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new UserFacingError('Informe onde salvar o arquivo do projeto.');
  }
  let candidate = trimmed;
  const lower = candidate.toLowerCase();
  if (!lower.endsWith(PROJECT_FILE_SUFFIX)) {
    candidate = lower.endsWith('.sqlite')
      ? `${candidate.slice(0, -'.sqlite'.length)}${PROJECT_FILE_SUFFIX}`
      : `${candidate}${PROJECT_FILE_SUFFIX}`;
  }
  return path.resolve(candidate);
}

function removeDatabaseFiles(filePath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      if (existsSync(`${filePath}${suffix}`)) {
        unlinkSync(`${filePath}${suffix}`);
      }
    } catch {
      // Melhor esforço: não esconder o erro original.
    }
  }
}

function materialSummary(row: MaterialRow): MaterialSummary {
  return {
    id: String(row.id),
    externalCode: String(row.external_code),
    title: String(row.title),
    charLength: Number(row.char_length),
    contentSha256: String(row.content_sha256),
    importedAt: String(row.imported_at),
    contextUnitCount: Number(row.unit_count),
  };
}

/**
 * Fronteira de casos de uso do núcleo do dIAlogo.
 * Tanto os canais `contextBridge` quanto os testes automatizados usam esta classe.
 */
export class DialogoProject {
  private constructor(
    private readonly db: DatabaseSync,
    readonly filePath: string,
    private readonly projectId: string,
  ) {}

  static create(request: CreateProjectRequest): DialogoProject {
    const filePath = projectFilePath(request.filePath);
    if (existsSync(filePath)) {
      throw new UserFacingError(
        'Já existe um arquivo nesse caminho. Use "Abrir projeto existente" para retomar o projeto ou escolha outro nome.',
      );
    }
    const directory = path.dirname(filePath);
    if (!existsSync(directory)) {
      throw new UserFacingError(
        'A pasta escolhida não existe. Escolha uma pasta existente do seu computador.',
      );
    }
    const title = request.title.trim();
    if (!title) {
      throw new UserFacingError('Informe o título da pesquisa.');
    }

    let db: DatabaseSync | null = null;
    try {
      db = openDatabase(filePath, { createSchema: true });
      const projectId = createId();
      db.prepare(
        `INSERT INTO projects (id, title, research_objective, methodology_notes)
         VALUES (?, ?, ?, ?)`,
      ).run(
        projectId,
        title,
        request.researchObjective.trim(),
        request.methodologyNotes.trim(),
      );
      return new DialogoProject(db, filePath, projectId);
    } catch (error) {
      db?.close();
      removeDatabaseFiles(filePath);
      throw error;
    }
  }

  static open(filePathInput: string): DialogoProject {
    const trimmed = filePathInput.trim();
    if (!trimmed) {
      throw new UserFacingError('Informe o arquivo do projeto que deseja abrir.');
    }
    const filePath = path.resolve(trimmed);
    if (!existsSync(filePath)) {
      throw new UserFacingError(
        'Arquivo de projeto não encontrado. Confira o caminho e tente novamente.',
      );
    }

    let db: DatabaseSync | null = null;
    try {
      db = openDatabase(filePath, { createSchema: false });
      const row = db
        .prepare('SELECT id FROM projects ORDER BY created_at ASC LIMIT 1')
        .get() as { id?: string } | undefined;
      if (!row?.id) {
        db.close();
        throw new UserFacingError(
          'Este arquivo não contém um projeto dIAlogo. Escolha um arquivo .dialogo.sqlite criado pelo aplicativo.',
        );
      }
      return new DialogoProject(db, filePath, String(row.id));
    } catch (error) {
      db?.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  getDetails(): ProjectDetails {
    const row = this.db
      .prepare(
        `SELECT id, title, research_objective, methodology_notes, created_at, updated_at
         FROM projects WHERE id = ?`,
      )
      .get(this.projectId) as ProjectRow | undefined;
    if (!row) {
      throw new UserFacingError('Projeto não encontrado dentro do arquivo.');
    }
    return {
      id: String(row.id),
      title: String(row.title),
      researchObjective: String(row.research_objective),
      methodologyNotes: String(row.methodology_notes),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      filePath: this.filePath,
    };
  }

  listMaterials(): MaterialSummary[] {
    const rows = this.db
      .prepare(
        `SELECT ${MATERIAL_SUMMARY_COLUMNS}
         FROM research_materials m
         WHERE m.project_id = ?
         ORDER BY m.imported_at ASC, m.external_code ASC`,
      )
      .all(this.projectId) as unknown as MaterialRow[];
    return rows.map(materialSummary);
  }

  nextExternalCode(): string {
    const rows = this.db
      .prepare(
        'SELECT external_code FROM research_materials WHERE project_id = ?',
      )
      .all(this.projectId) as Array<{ external_code: string }>;
    const used = new Set(rows.map((row) => String(row.external_code)));
    for (let index = 1; index <= 999; index += 1) {
      const code = `E${String(index).padStart(2, '0')}`;
      if (!used.has(code)) {
        return code;
      }
    }
    throw new UserFacingError('Limite de códigos sintéticos atingido neste projeto.');
  }

  async importMaterial(request: ImportMaterialRequest): Promise<MaterialSummary> {
    const materialPath = request.filePath.trim();
    if (!materialPath) {
      throw new UserFacingError('Escolha o arquivo do Material de Pesquisa.');
    }
    const absolutePath = path.resolve(materialPath);
    if (!existsSync(absolutePath)) {
      throw new UserFacingError(
        'Arquivo do Material de Pesquisa não encontrado. Confira o caminho e tente novamente.',
      );
    }

    const externalCode = (
      request.externalCode.trim() || this.nextExternalCode()
    ).toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{0,23}$/.test(externalCode)) {
      throw new UserFacingError(
        'Use um código sintético curto, com letras, números, hífen ou sublinhado (por exemplo, E01).',
      );
    }

    const markers = normalizeMarkers({
      question: request.questionMarkers,
      answer: request.answerMarkers,
    });
    const parsed = await parseMaterialFile(absolutePath);
    if (parsed.text.trim() === '') {
      throw new UserFacingError(
        'O arquivo não contém texto legível. Verifique se o material foi salvo corretamente.',
      );
    }

    const title =
      (request.title?.trim() || path.basename(absolutePath, path.extname(absolutePath))
      ).slice(0, 200) || externalCode;
    const units = proposeContextUnits({
      text: parsed.text,
      paragraphStarts: parsed.paragraphStarts,
      boldParagraphStarts: parsed.boldParagraphStarts,
      markers,
    });

    const materialId = createId();
    const metadata = JSON.stringify({
      source_file_name: path.basename(absolutePath),
      turn_markers: markers,
    });

    try {
      inTransaction(this.db, () => {
        this.db
          .prepare(
            `INSERT INTO research_materials
               (id, project_id, external_code, title, content_text, char_length,
                content_sha256, metadata_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            materialId,
            this.projectId,
            externalCode,
            title,
            parsed.text,
            countCodePoints(parsed.text),
            sha256Hex(parsed.text),
            metadata,
          );
        insertProposedUnits(this.db, materialId, parsed.text, units);
      });
    } catch (error) {
      if (
        error instanceof Error &&
        /UNIQUE constraint failed: research_materials/i.test(error.message)
      ) {
        throw new UserFacingError(
          `Já existe um Material de Pesquisa com o código ${externalCode} neste projeto.`,
        );
      }
      throw error;
    }

    return this.getMaterial(materialId);
  }

  private getMaterial(materialId: string): MaterialSummary {
    const row = this.db
      .prepare(
        `SELECT ${MATERIAL_SUMMARY_COLUMNS}
         FROM research_materials m
         WHERE m.id = ? AND m.project_id = ?`,
      )
      .get(materialId, this.projectId) as MaterialRow | undefined;
    if (!row) {
      throw new UserFacingError(MATERIAL_NOT_FOUND_MESSAGE);
    }
    return materialSummary(row);
  }

  private assertMaterial(materialId: string): void {
    const row = this.db
      .prepare(
        'SELECT id FROM research_materials WHERE id = ? AND project_id = ?',
      )
      .get(materialId, this.projectId);
    if (!row) {
      throw new UserFacingError(MATERIAL_NOT_FOUND_MESSAGE);
    }
  }

  listContextUnits(materialId: string): ContextUnitView[] {
    this.assertMaterial(materialId);
    return listContextUnits(this.db, materialId);
  }

  updateContextUnits(
    materialId: string,
    boundaries: number[],
  ): ContextUnitView[] {
    this.assertMaterial(materialId);
    return updateBoundaries(this.db, materialId, boundaries);
  }

  mergeWithPrevious(materialId: string, unitId: string): ContextUnitView[] {
    this.assertMaterial(materialId);
    return mergeWithPrevious(this.db, materialId, unitId);
  }

  splitAt(materialId: string, offset: number): ContextUnitView[] {
    this.assertMaterial(materialId);
    return splitAtOffset(this.db, materialId, offset);
  }

  moveBoundary(
    materialId: string,
    unitId: string,
    offset: number,
  ): ContextUnitView[] {
    this.assertMaterial(materialId);
    return moveBoundary(this.db, materialId, unitId, offset);
  }

  async generateSuggestions(
    request: GenerateSuggestionsRequest,
    client: AiClient,
    onProgress?: (progress: GenerationProgress) => void,
  ): Promise<GenerationSummary> {
    return generateSuggestions(this.db, this.projectId, request, {
      client,
      onProgress,
    });
  }

  getPendingGeneration(materialId: string): PendingGenerationState {
    this.assertMaterial(materialId);
    return getPendingGeneration(this.db, this.projectId, materialId);
  }

  getLastGenerationSummary(materialId: string): GenerationSummary | null {
    this.assertMaterial(materialId);
    return getLastGenerationSummary(this.db, this.projectId, materialId);
  }

  listQuarantine(
    materialId?: string,
    includeResolved = false,
  ): QuarantineEntryView[] {
    if (materialId) {
      this.assertMaterial(materialId);
    }
    return listQuarantineEntries(this.db, this.projectId, {
      materialId,
      includeResolved,
    });
  }

  adjustQuarantine(request: AdjustQuarantineRequest): AdjustQuarantineResult {
    return adjustQuarantineItem(this.db, this.projectId, request);
  }

  discardQuarantine(quarantineId: string): QuarantineEntryView {
    return discardQuarantineItem(this.db, this.projectId, quarantineId);
  }

  listAuditTrail(): AuditLogEntryView[] {
    return listAuditTrail(this.db, this.projectId);
  }

  getValidationQueue(materialId: string): ValidationQueueView {
    this.assertMaterial(materialId);
    return getValidationQueue(this.db, this.projectId, materialId);
  }

  acceptSuggestion(suggestionId: string): ValidationQueueView {
    return acceptSuggestion(this.db, this.projectId, suggestionId);
  }

  editSuggestion(request: EditSuggestionRequest): ValidationQueueView {
    return editSuggestion(this.db, this.projectId, request);
  }

  rejectSuggestion(suggestionId: string): ValidationQueueView {
    return rejectSuggestion(this.db, this.projectId, suggestionId);
  }

  createManualCoding(request: CreateManualCodingRequest): ValidationQueueView {
    return createManualCoding(this.db, this.projectId, request);
  }

  getCategoryTree(): CategoryTreeView {
    return getCategoryTree(this.db, this.projectId);
  }

  createCategory(request: CreateCategoryRequest): CategoryTreeView {
    return createCategory(this.db, this.projectId, request);
  }

  createCode(request: CreateCodeRequest): CategoryTreeView {
    return createCode(this.db, this.projectId, request);
  }

  getCategoryNodeEvidence(nodeId: string): CategoryNodeDetailView {
    return getCategoryNodeEvidence(this.db, this.projectId, nodeId);
  }

  moveCategoryNode(request: MoveCategoryNodeRequest): CategoryTreeView {
    return moveCategoryNode(this.db, this.projectId, request);
  }

  renameCode(request: RenameCodeRequest): CategoryTreeView {
    return renameCode(this.db, this.projectId, request);
  }

  mergeCodes(request: MergeCodesRequest): CategoryTreeView {
    return mergeCodes(this.db, this.projectId, request);
  }

  getExportReadiness(): ExportReadinessView {
    return getExportReadiness(this.db, this.projectId);
  }

  savePrivacyTerms(terms: string[]): string[] {
    return savePrivacyBlockedTerms(this.db, this.projectId, terms);
  }

  checkPrivacy(terms?: string[]): PrivacyCheckResult {
    return checkProjectPrivacy(this.db, this.projectId, terms);
  }

  async exportProject(
    request: ExportProjectRequest,
  ): Promise<ExportProjectResult> {
    return exportProjectFiles(this.db, this.projectId, request);
  }

  getStorageDiagnostics(): StorageDiagnostics {
    return readStorageDiagnostics(this.db);
  }
}
