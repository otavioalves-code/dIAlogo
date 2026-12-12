import type { DatabaseSync } from 'node:sqlite';
import { inTransaction } from './database';
import { createId } from './ids';
import { UserFacingError, MATERIAL_NOT_FOUND_MESSAGE } from './errors';
import { displayContextUnitId } from './context-units';
import { countCodePoints, sliceCodePoints } from './text-offsets';
import type {
  EditSuggestionRequest,
  ValidationContextUnitView,
  ValidationCounts,
  ValidationDecisionStatus,
  ValidationLegendEntry,
  ValidationQueueView,
  ValidationReviewStatus,
  ValidationSuggestionView,
} from './types';

export interface CategoryColor {
  hex: string;
  label: string;
}

/**
 * Paleta fixa de 8 cores. Todas foram escolhidas com contraste AA sobre fundo
 * branco; o estado do grifo é comunicado pelo traço e por texto, nunca só pela
 * cor.
 */
export const CATEGORY_PALETTE: readonly CategoryColor[] = [
  { hex: '#1D4ED8', label: 'azul' },
  { hex: '#B91C1C', label: 'vermelho' },
  { hex: '#047857', label: 'verde' },
  { hex: '#7C3AED', label: 'violeta' },
  { hex: '#B45309', label: 'âmbar' },
  { hex: '#BE185D', label: 'rosa' },
  { hex: '#0E7490', label: 'ciano' },
  { hex: '#4D7C0F', label: 'oliva' },
];

export const UNCATEGORIZED_COLOR: CategoryColor = {
  hex: '#4B5563',
  label: 'cinza',
};

const REVIEW_LABELS: Record<ValidationReviewStatus, string> = {
  pendente_ia: 'Pendente',
  validada: 'Validada',
  rejeitada: 'Rejeitada',
};

interface MaterialRow {
  id: string;
  external_code: string;
  title: string;
}

interface QueueRow {
  context_unit_id: string;
  sequence_num: number;
  cu_start_offset: number;
  cu_end_offset: number;
  excerpt_text: string;
  speaker_turn_note: string;
  registration_unit_id: string;
  start_offset: number;
  end_offset: number;
  verbatim_text: string;
  review_status: string;
  suggestion_id: string;
  proposed_code_name: string;
  proposed_category_name: string;
  proposed_subcategory_name: string;
  justification_text: string;
  decision_status: string;
}

interface DecisionTargetRow {
  suggestion_id: string;
  registration_unit_id: string;
  context_unit_id: string;
  material_id: string;
  cu_start_offset: number;
  cu_end_offset: number;
  start_offset: number;
  end_offset: number;
  verbatim_text: string;
  review_status: string;
  proposed_code_name: string;
  proposed_category_name: string;
  proposed_subcategory_name: string;
  justification_text: string;
  decision_status: string;
  content_text: string;
}

interface CategoryLink {
  codeId: string;
  codeName: string;
  categoryId: string | null;
  rootCategoryId: string | null;
  categoryName: string;
  subcategoryName: string;
  color: CategoryColor;
}

function normalizeHex(value: string): string {
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : CATEGORY_PALETTE[0]!.hex;
}

function paletteEntry(index: number): CategoryColor {
  const length = CATEGORY_PALETTE.length;
  return CATEGORY_PALETTE[((index % length) + length) % length]!;
}

function colorLabelForHex(hex: string): string {
  const match = CATEGORY_PALETTE.find(
    (entry) => entry.hex.toLowerCase() === hex.toLowerCase(),
  );
  return match?.label ?? 'personalizada';
}

/**
 * Cor estável por Categoria raiz. Categorias já criadas mantêm a cor gravada;
 * propostas ainda pendentes recebem a cor pela ordem em que a IA as apresentou.
 */
export function categoryColor(
  db: DatabaseSync,
  projectId: string,
  categoryName: string,
): CategoryColor {
  const name = categoryName.trim();
  if (!name) {
    return UNCATEGORIZED_COLOR;
  }
  const existing = db
    .prepare(
      `SELECT color_hex FROM categories
       WHERE project_id = ? AND parent_id IS NULL AND level = 1 AND name = ?
       ORDER BY created_at ASC, id ASC LIMIT 1`,
    )
    .get(projectId, name) as { color_hex?: string } | undefined;
  if (existing?.color_hex) {
    const hex = normalizeHex(String(existing.color_hex));
    return { hex, label: colorLabelForHex(hex) };
  }

  const proposed = db
    .prepare(
      `SELECT s.proposed_category_name AS name, MIN(s.created_at) AS first_at
       FROM ai_suggestions s
       WHERE s.project_id = ? AND trim(s.proposed_category_name) <> ''
       GROUP BY s.proposed_category_name
       ORDER BY first_at ASC, s.proposed_category_name ASC`,
    )
    .all(projectId) as Array<{ name: string }>;
  const index = proposed.findIndex(
    (row) => String(row.name).trim() === name,
  );
  return paletteEntry(index >= 0 ? index : 0);
}

function reviewStatus(value: string): ValidationReviewStatus {
  return value === 'validada' || value === 'rejeitada' ? value : 'pendente_ia';
}

function decisionStatus(value: string): ValidationDecisionStatus {
  return value === 'aceita' || value === 'editada' || value === 'rejeitada'
    ? value
    : 'pendente';
}

function readMaterial(
  db: DatabaseSync,
  projectId: string,
  materialId: string,
): MaterialRow {
  const row = db
    .prepare(
      `SELECT id, external_code, title
       FROM research_materials
       WHERE id = ? AND project_id = ?`,
    )
    .get(materialId, projectId) as MaterialRow | undefined;
  if (!row) {
    throw new UserFacingError(MATERIAL_NOT_FOUND_MESSAGE);
  }
  return row;
}

export function getValidationQueue(
  db: DatabaseSync,
  projectId: string,
  materialId: string,
): ValidationQueueView {
  const material = readMaterial(db, projectId, materialId);
  const rows = db
    .prepare(
      `SELECT cu.id AS context_unit_id, cu.sequence_num,
              cu.start_offset AS cu_start_offset, cu.end_offset AS cu_end_offset,
              cu.excerpt_text, cu.speaker_turn_note,
              ru.id AS registration_unit_id, ru.start_offset, ru.end_offset,
              ru.verbatim_text, ru.review_status,
              s.id AS suggestion_id, s.proposed_code_name,
              s.proposed_category_name, s.proposed_subcategory_name,
              s.justification_text, s.decision_status
       FROM context_units cu
       JOIN registration_units ru ON ru.context_unit_id = cu.id
       JOIN ai_suggestions s ON s.registration_unit_id = ru.id
       WHERE cu.research_material_id = ? AND s.project_id = ?
       ORDER BY cu.sequence_num ASC, ru.start_offset ASC,
                s.created_at ASC, s.id ASC`,
    )
    .all(materialId, projectId) as unknown as QueueRow[];

  const units = new Map<string, ValidationContextUnitView>();
  const legend = new Map<string, ValidationLegendEntry>();
  const counts: ValidationCounts = {
    accepted: 0,
    edited: 0,
    rejected: 0,
    pending: 0,
    total: 0,
  };

  for (const row of rows) {
    const categoryName = String(row.proposed_category_name ?? '').trim();
    const color = categoryColor(db, projectId, categoryName);
    const status = reviewStatus(String(row.review_status));
    const decision = decisionStatus(String(row.decision_status));
    const suggestion: ValidationSuggestionView = {
      suggestionId: String(row.suggestion_id),
      registrationUnitId: String(row.registration_unit_id),
      contextUnitId: String(row.context_unit_id),
      startOffset: Number(row.start_offset),
      endOffset: Number(row.end_offset),
      verbatimText: String(row.verbatim_text),
      codeName: String(row.proposed_code_name),
      categoryName,
      subcategoryName: String(row.proposed_subcategory_name ?? '').trim(),
      justificationText: String(row.justification_text),
      reviewStatus: status,
      reviewStatusLabel: REVIEW_LABELS[status],
      decisionStatus: decision,
      colorHex: color.hex,
      colorLabel: color.label,
    };

    let unit = units.get(suggestion.contextUnitId);
    if (!unit) {
      unit = {
        id: String(row.context_unit_id),
        displayId: displayContextUnitId(Number(row.sequence_num)),
        sequenceNum: Number(row.sequence_num),
        startOffset: Number(row.cu_start_offset),
        endOffset: Number(row.cu_end_offset),
        excerptText: String(row.excerpt_text),
        speakerTurnNote: String(row.speaker_turn_note),
        suggestions: [],
        reviewedCount: 0,
        totalCount: 0,
      };
      units.set(suggestion.contextUnitId, unit);
    }
    unit.suggestions.push(suggestion);
    unit.totalCount += 1;
    if (status !== 'pendente_ia') {
      unit.reviewedCount += 1;
    }

    if (decision === 'aceita') {
      counts.accepted += 1;
    } else if (decision === 'editada') {
      counts.edited += 1;
    } else if (decision === 'rejeitada') {
      counts.rejected += 1;
    } else {
      counts.pending += 1;
    }
    counts.total += 1;

    // A legenda e o aviso de paleta acompanham apenas o que está visível no
    // texto: uma Categoria cujos grifos foram todos rejeitados sai da legenda.
    if (status !== 'rejeitada') {
      const legendKey = categoryName;
      const entry = legend.get(legendKey);
      if (entry) {
        entry.suggestionCount += 1;
      } else {
        legend.set(legendKey, {
          categoryName,
          colorHex: color.hex,
          colorLabel: color.label,
          suggestionCount: 1,
          uncategorized: !categoryName,
        });
      }
    }
  }

  const legendEntries = Array.from(legend.values());
  return {
    materialId: String(material.id),
    materialExternalCode: String(material.external_code),
    materialTitle: String(material.title),
    units: Array.from(units.values()),
    legend: legendEntries,
    paletteOverflow:
      legendEntries.filter((entry) => !entry.uncategorized).length >
      CATEGORY_PALETTE.length,
    counts,
  };
}

function nextDisplayOrder(
  db: DatabaseSync,
  projectId: string,
  parentId: string | null,
): number {
  const row = parentId
    ? (db
        .prepare(
          `SELECT COALESCE(MAX(display_order), -1) + 1 AS next
           FROM categories WHERE project_id = ? AND parent_id = ?`,
        )
        .get(projectId, parentId) as { next?: number } | undefined)
    : (db
        .prepare(
          `SELECT COALESCE(MAX(display_order), -1) + 1 AS next
           FROM categories WHERE project_id = ? AND parent_id IS NULL`,
        )
        .get(projectId) as { next?: number } | undefined);
  return Number(row?.next ?? 0);
}

interface ExistingCodeRow {
  id: string;
  category_id: string | null;
  color_hex: string;
}

export function ensureCategoryAndCode(
  db: DatabaseSync,
  projectId: string,
  codeNameValue: string,
  categoryNameValue: string,
  subcategoryNameValue: string,
  options: { updateExistingCode: boolean },
): CategoryLink {
  const codeName = codeNameValue.trim();
  const categoryName = categoryNameValue.trim();
  const subcategoryName = subcategoryNameValue.trim();
  if (!codeName) {
    throw new UserFacingError('Informe o nome do Código antes de salvar.');
  }
  if (!categoryName && subcategoryName) {
    throw new UserFacingError(
      'Informe a Categoria principal antes de criar uma Subcategoria (máximo de 2 níveis).',
    );
  }

  const existingCode = db
    .prepare(
      `SELECT id, category_id, color_hex FROM codes
       WHERE project_id = ? AND name = ?
       ORDER BY created_at ASC, id ASC LIMIT 1`,
    )
    .get(projectId, codeName) as ExistingCodeRow | undefined;

  // No Aceitar, um Código já existente é apenas vinculado: a Categoria, a cor e
  // a origem escolhidas anteriormente pelo pesquisador permanecem intactas.
  if (existingCode?.id && !options.updateExistingCode) {
    const categoryId = existingCode.category_id
      ? String(existingCode.category_id)
      : null;
    let rootCategoryId: string | null = null;
    if (categoryId) {
      const category = db
        .prepare(
          `SELECT id, parent_id, level FROM categories
           WHERE id = ? AND project_id = ?`,
        )
        .get(categoryId, projectId) as
        | { id: string; parent_id: string | null; level: number }
        | undefined;
      if (category) {
        if (Number(category.level) === 1) {
          rootCategoryId = String(category.id);
        } else if (category.parent_id) {
          rootCategoryId = String(category.parent_id);
        }
      }
    }
    const hex = normalizeHex(String(existingCode.color_hex));
    return {
      codeId: String(existingCode.id),
      codeName,
      categoryId,
      rootCategoryId,
      categoryName,
      subcategoryName,
      color: { hex, label: colorLabelForHex(hex) },
    };
  }

  const color = categoryColor(db, projectId, categoryName);

  let rootCategoryId: string | null = null;
  let categoryId: string | null = null;

  if (categoryName) {
    const existingRoot = db
      .prepare(
        `SELECT id FROM categories
         WHERE project_id = ? AND parent_id IS NULL AND level = 1 AND name = ?
         ORDER BY created_at ASC, id ASC LIMIT 1`,
      )
      .get(projectId, categoryName) as { id?: string } | undefined;
    if (existingRoot?.id) {
      rootCategoryId = String(existingRoot.id);
    } else {
      rootCategoryId = createId();
      db.prepare(
        `INSERT INTO categories
           (id, project_id, parent_id, level, name, definition, origin_type,
            color_hex, display_order)
         VALUES (?, ?, NULL, 1, ?, '', 'indutiva', ?, ?)`,
      ).run(
        rootCategoryId,
        projectId,
        categoryName,
        color.hex,
        nextDisplayOrder(db, projectId, null),
      );
    }
    categoryId = rootCategoryId;

    if (subcategoryName) {
      const existingSub = db
        .prepare(
          `SELECT id FROM categories
           WHERE project_id = ? AND parent_id = ? AND level = 2 AND name = ?
           ORDER BY created_at ASC, id ASC LIMIT 1`,
        )
        .get(projectId, rootCategoryId, subcategoryName) as
        | { id?: string }
        | undefined;
      if (existingSub?.id) {
        categoryId = String(existingSub.id);
      } else {
        categoryId = createId();
        db.prepare(
          `INSERT INTO categories
             (id, project_id, parent_id, level, name, definition, origin_type,
              color_hex, display_order)
           VALUES (?, ?, ?, 2, ?, '', 'indutiva', ?, ?)`,
        ).run(
          categoryId,
          projectId,
          rootCategoryId,
          subcategoryName,
          color.hex,
          nextDisplayOrder(db, projectId, rootCategoryId),
        );
      }
    }
  }

  let codeId: string;
  if (existingCode?.id) {
    codeId = String(existingCode.id);
    db.prepare(
      `UPDATE codes
       SET category_id = ?, origin_type = 'indutivo', color_hex = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    ).run(categoryId, color.hex, codeId);
  } else {
    codeId = createId();
    db.prepare(
      `INSERT INTO codes
         (id, project_id, category_id, name, description, origin_type, color_hex)
       VALUES (?, ?, ?, ?, '', 'indutivo', ?)`,
    ).run(codeId, projectId, categoryId, codeName, color.hex);
  }

  return {
    codeId,
    codeName,
    categoryId,
    rootCategoryId,
    categoryName,
    subcategoryName,
    color,
  };
}

function readDecisionTarget(
  db: DatabaseSync,
  projectId: string,
  suggestionId: string,
): DecisionTargetRow {
  const row = db
    .prepare(
      `SELECT s.id AS suggestion_id, ru.id AS registration_unit_id,
              cu.id AS context_unit_id, m.id AS material_id,
              cu.start_offset AS cu_start_offset,
              cu.end_offset AS cu_end_offset,
              ru.start_offset, ru.end_offset, ru.verbatim_text,
              ru.review_status, s.proposed_code_name,
              s.proposed_category_name, s.proposed_subcategory_name,
              s.justification_text, s.decision_status, m.content_text
       FROM ai_suggestions s
       JOIN registration_units ru ON ru.id = s.registration_unit_id
       JOIN context_units cu ON cu.id = ru.context_unit_id
       JOIN research_materials m ON m.id = ru.research_material_id
       WHERE s.id = ? AND s.project_id = ?`,
    )
    .get(suggestionId, projectId) as DecisionTargetRow | undefined;
  if (!row) {
    throw new UserFacingError(
      'Sugestão não encontrada neste projeto. Reabra a fila de validação e tente novamente.',
    );
  }
  return row;
}

function stateOf(
  row: DecisionTargetRow,
  status: ValidationReviewStatus,
  decision: ValidationDecisionStatus,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    sugestao_id: row.suggestion_id,
    unidade_registro_id: row.registration_unit_id,
    unidade_contexto_id: row.context_unit_id,
    recorte: {
      inicio: row.start_offset,
      fim: row.end_offset,
      texto: row.verbatim_text,
    },
    codigo: row.proposed_code_name,
    categoria: row.proposed_category_name,
    subcategoria: row.proposed_subcategory_name,
    status_revisao: status,
    status_decisao: decision,
    ...extra,
  };
}

function logDecision(
  db: DatabaseSync,
  projectId: string,
  suggestionId: string,
  action: 'aceitar_sugestao' | 'editar_sugestao' | 'rejeitar_sugestao',
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): void {
  db.prepare(
    `INSERT INTO researcher_decisions_log
       (id, project_id, target_entity_type, target_entity_id, action_type,
        before_state_json, after_state_json)
     VALUES (?, ?, 'ai_suggestion', ?, ?, ?, ?)`,
  ).run(
    createId(),
    projectId,
    suggestionId,
    action,
    JSON.stringify(before),
    JSON.stringify(after),
  );
}

function upsertUnitCode(
  db: DatabaseSync,
  registrationUnitId: string,
  codeId: string,
  suggestionId: string,
  source: 'ia_aceita' | 'ia_editada',
): void {
  db.prepare(
    `INSERT INTO unit_codes
       (registration_unit_id, code_id, source_suggestion_id, validation_source,
        validated_at)
     VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT (registration_unit_id, code_id) DO UPDATE SET
       source_suggestion_id = excluded.source_suggestion_id,
       validation_source = excluded.validation_source,
       validated_at = excluded.validated_at`,
  ).run(registrationUnitId, codeId, suggestionId, source);
}

export function translateDecisionError(error: unknown): never {
  if (error instanceof UserFacingError) {
    throw error;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/fora da unidade de contexto/i.test(message)) {
    throw new UserFacingError(
      'O recorte escolhido ultrapassa os limites da Unidade de Contexto. Ajuste as pontas do grifo para dentro do texto desta Unidade e tente novamente.',
    );
  }
  if (/vinculo com codigo exige unidade de registro validada/i.test(message)) {
    throw new UserFacingError(
      'Só é possível vincular um Código a um trecho validado. Aceite ou edite a sugestão antes de criar o vínculo.',
    );
  }
  if (/subcategoria exige categoria raiz/i.test(message)) {
    throw new UserFacingError(
      'A Subcategoria precisa ficar dentro de uma Categoria principal do mesmo projeto (máximo de 2 níveis).',
    );
  }
  throw error;
}

export function acceptSuggestion(
  db: DatabaseSync,
  projectId: string,
  suggestionId: string,
): ValidationQueueView {
  const row = readDecisionTarget(db, projectId, suggestionId);
  const before = stateOf(row, reviewStatus(row.review_status), decisionStatus(row.decision_status));
  try {
    inTransaction(db, () => {
      const link = ensureCategoryAndCode(
        db,
        projectId,
        row.proposed_code_name,
        row.proposed_category_name,
        row.proposed_subcategory_name,
        { updateExistingCode: false },
      );
      db.prepare(
        `UPDATE registration_units
         SET review_status = 'validada',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(row.registration_unit_id);
      db.prepare(
        `DELETE FROM unit_codes
         WHERE source_suggestion_id = ? AND code_id <> ?`,
      ).run(suggestionId, link.codeId);
      upsertUnitCode(
        db,
        row.registration_unit_id,
        link.codeId,
        suggestionId,
        'ia_aceita',
      );
      db.prepare(
        `UPDATE ai_suggestions
         SET decision_status = 'aceita',
             proposed_code_name = ?,
             proposed_category_name = ?,
             proposed_subcategory_name = ?,
             decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(
        link.codeName,
        link.categoryName,
        link.subcategoryName,
        suggestionId,
      );
      logDecision(
        db,
        projectId,
        suggestionId,
        'aceitar_sugestao',
        before,
        stateOf(row, 'validada', 'aceita', {
          codigo: link.codeName,
          codigo_id: link.codeId,
          categoria_id: link.categoryId,
          categoria_raiz_id: link.rootCategoryId,
          validacao: 'ia_aceita',
        }),
      );
    });
  } catch (error) {
    translateDecisionError(error);
  }
  return getValidationQueue(db, projectId, row.material_id);
}

export function rejectSuggestion(
  db: DatabaseSync,
  projectId: string,
  suggestionId: string,
): ValidationQueueView {
  const row = readDecisionTarget(db, projectId, suggestionId);
  const before = stateOf(row, reviewStatus(row.review_status), decisionStatus(row.decision_status));
  try {
    inTransaction(db, () => {
      db.prepare(
        'DELETE FROM unit_codes WHERE source_suggestion_id = ?',
      ).run(suggestionId);
      db.prepare(
        `UPDATE registration_units
         SET review_status = 'rejeitada',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(row.registration_unit_id);
      db.prepare(
        `UPDATE ai_suggestions
         SET decision_status = 'rejeitada',
             decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(suggestionId);
      logDecision(
        db,
        projectId,
        suggestionId,
        'rejeitar_sugestao',
        before,
        stateOf(row, 'rejeitada', 'rejeitada'),
      );
    });
  } catch (error) {
    translateDecisionError(error);
  }
  return getValidationQueue(db, projectId, row.material_id);
}

export function editSuggestion(
  db: DatabaseSync,
  projectId: string,
  request: EditSuggestionRequest,
): ValidationQueueView {
  const row = readDecisionTarget(db, projectId, request.suggestionId);
  const startOffset = Number(request.startOffset);
  const endOffset = Number(request.endOffset);
  if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset)) {
    throw new UserFacingError(
      'O recorte precisa apontar para posições inteiras do texto.',
    );
  }
  if (endOffset <= startOffset) {
    throw new UserFacingError(
      'Selecione um trecho com pelo menos um caractere para salvar a edição.',
    );
  }
  const materialLength = countCodePoints(row.content_text);
  if (startOffset < 0 || endOffset > materialLength) {
    throw new UserFacingError(
      'O recorte precisa ficar dentro do texto do Material de Pesquisa.',
    );
  }
  const verbatimText = sliceCodePoints(row.content_text, startOffset, endOffset);
  if (!verbatimText.trim()) {
    throw new UserFacingError(
      'O trecho selecionado está vazio. Escolha uma passagem com texto.',
    );
  }

  const before = stateOf(row, reviewStatus(row.review_status), decisionStatus(row.decision_status));
  const codeName = request.codeName.trim();
  const categoryName = request.categoryName.trim();
  const subcategoryName = request.subcategoryName.trim();
  try {
    inTransaction(db, () => {
      const link = ensureCategoryAndCode(
        db,
        projectId,
        codeName,
        categoryName,
        subcategoryName,
        { updateExistingCode: true },
      );
      // O trigger do SQLite confere a contenção na Unidade de Contexto. Se o
      // recorte passar das pontas, a transação inteira é revertida.
      db.prepare(
        `UPDATE registration_units
         SET start_offset = ?, end_offset = ?, verbatim_text = ?,
             review_status = 'validada',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(startOffset, endOffset, verbatimText, row.registration_unit_id);
      db.prepare(
        `DELETE FROM unit_codes
         WHERE source_suggestion_id = ? AND code_id <> ?`,
      ).run(request.suggestionId, link.codeId);
      upsertUnitCode(
        db,
        row.registration_unit_id,
        link.codeId,
        request.suggestionId,
        'ia_editada',
      );
      db.prepare(
        `UPDATE ai_suggestions
         SET proposed_start_offset = ?, proposed_end_offset = ?,
             proposed_verbatim_text = ?, proposed_code_name = ?,
             proposed_category_name = ?, proposed_subcategory_name = ?,
             decision_status = 'editada',
             decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(
        startOffset,
        endOffset,
        verbatimText,
        codeName,
        categoryName,
        subcategoryName,
        request.suggestionId,
      );
      logDecision(
        db,
        projectId,
        request.suggestionId,
        'editar_sugestao',
        before,
        stateOf(
          {
            ...row,
            proposed_code_name: codeName,
            proposed_category_name: categoryName,
            proposed_subcategory_name: subcategoryName,
            start_offset: startOffset,
            end_offset: endOffset,
            verbatim_text: verbatimText,
          },
          'validada',
          'editada',
          {
            codigo_id: link.codeId,
            categoria_id: link.categoryId,
            categoria_raiz_id: link.rootCategoryId,
            validacao: 'ia_editada',
          },
        ),
      );
    });
  } catch (error) {
    translateDecisionError(error);
  }
  return getValidationQueue(db, projectId, row.material_id);
}
