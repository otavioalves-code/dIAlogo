import type { DatabaseSync } from 'node:sqlite';
import { inTransaction } from './database';
import { createId } from './ids';
import { UserFacingError } from './errors';
import { displayContextUnitId } from './context-units';
import { quarantineReasonLabel } from './ai-schema';
import { countCodePoints, sliceCodePoints } from './text-offsets';
import { ensureCategoryAndCode, translateDecisionError } from './validation';
import type {
  AdjustQuarantineRequest,
  AdjustQuarantineResult,
  AuditLogEntryView,
  ListQuarantineOptions,
  QuarantineEntryView,
  QuarantineOutcome,
} from './types';

interface QuarantineRow {
  id: string;
  material_id: string;
  material_external_code: string;
  material_title: string;
  context_unit_id: string;
  sequence_num: number;
  cu_start_offset: number;
  cu_end_offset: number;
  excerpt_text: string;
  proposed_payload_json: string;
  retention_reason: string;
  generated_at: string;
  outcome: string;
  resolved_at: string | null;
}

interface QuarantineActionTargetRow extends QuarantineRow {
  content_text: string;
}

interface AuditLogRow {
  id: string;
  created_at: string;
  target_entity_type: string;
  target_entity_id: string;
  action_type: string;
  before_state_json: string;
  after_state_json: string;
}

const ENTITY_TYPE_LABELS: Record<string, string> = {
  ai_suggestion: 'Sugestão de IA',
  registration_unit: 'Unidade de Registro',
  code: 'Código',
  category: 'Categoria',
  unit_code: 'Vínculo com Código',
};

const ACTION_TYPE_LABELS: Record<string, string> = {
  aceitar_sugestao: 'Sugestão aceita',
  editar_sugestao: 'Sugestão editada',
  rejeitar_sugestao: 'Sugestão rejeitada',
  criar_manual: 'Codificação manual',
  renomear: 'Renomeação',
  reagrupar: 'Reagrupamento',
  excluir: 'Exclusão',
};

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function extractPayloadInfo(rawJson: string): {
  proposedText: string;
  proposedCodeName: string;
  proposedCategoryName: string;
  proposedSubcategoryName: string;
} {
  const payload = parseJsonObject(rawJson);
  if (!payload) {
    return {
      proposedText: truncate(rawJson, 400),
      proposedCodeName: '',
      proposedCategoryName: '',
      proposedSubcategoryName: '',
    };
  }

  const candidate =
    typeof payload.candidate === 'object' &&
    payload.candidate !== null &&
    !Array.isArray(payload.candidate)
      ? (payload.candidate as Record<string, unknown>)
      : null;

  let proposedText: string;
  let proposedCodeName = '';
  let proposedCategoryName = '';
  let proposedSubcategoryName = '';

  if (candidate) {
    if (typeof candidate.verbatim_quote === 'string' && candidate.verbatim_quote.trim()) {
      proposedText = candidate.verbatim_quote;
    } else {
      proposedText = truncate(JSON.stringify(candidate), 400);
    }
    if (typeof candidate.proposed_code_name === 'string') {
      proposedCodeName = candidate.proposed_code_name.trim();
    }
    if (typeof candidate.proposed_category_name === 'string') {
      proposedCategoryName = candidate.proposed_category_name.trim();
    }
    if (
      proposedCategoryName &&
      typeof candidate.proposed_subcategory_name === 'string'
    ) {
      proposedSubcategoryName = candidate.proposed_subcategory_name.trim();
    }
  } else if (typeof payload.raw_response === 'string' && payload.raw_response.trim()) {
    proposedText = truncate(payload.raw_response, 400);
  } else if (typeof payload.error === 'string' && payload.error.trim()) {
    proposedText = truncate(payload.error, 400);
  } else {
    proposedText = truncate(JSON.stringify(payload), 400);
  }

  return {
    proposedText,
    proposedCodeName,
    proposedCategoryName,
    proposedSubcategoryName,
  };
}

function quarantineOutcome(value: string): QuarantineOutcome {
  if (value === 'ajustada' || value === 'descartada') {
    return value;
  }
  return 'pendente';
}

function toQuarantineEntryView(row: QuarantineRow): QuarantineEntryView {
  const info = extractPayloadInfo(String(row.proposed_payload_json));
  return {
    id: String(row.id),
    materialId: String(row.material_id),
    materialExternalCode: String(row.material_external_code),
    materialTitle: String(row.material_title),
    contextUnitId: String(row.context_unit_id),
    displayId: displayContextUnitId(Number(row.sequence_num)),
    contextUnitStartOffset: Number(row.cu_start_offset),
    contextUnitEndOffset: Number(row.cu_end_offset),
    proposedText: info.proposedText,
    originalText: String(row.excerpt_text),
    proposedCodeName: info.proposedCodeName,
    proposedCategoryName: info.proposedCategoryName,
    proposedSubcategoryName: info.proposedSubcategoryName,
    reason: String(row.retention_reason),
    reasonLabel: quarantineReasonLabel(String(row.retention_reason)),
    generatedAt: String(row.generated_at),
    outcome: quarantineOutcome(String(row.outcome)),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
  };
}

const QUARANTINE_SELECT = `
  SELECT q.id,
         m.id AS material_id,
         m.external_code AS material_external_code,
         m.title AS material_title,
         q.context_unit_id,
         cu.sequence_num,
         cu.start_offset AS cu_start_offset,
         cu.end_offset AS cu_end_offset,
         cu.excerpt_text,
         q.proposed_payload_json,
         q.retention_reason,
         q.generated_at,
         q.outcome,
         q.resolved_at
  FROM quarantined_suggestions q
  JOIN context_units cu ON cu.id = q.context_unit_id
  JOIN research_materials m ON m.id = cu.research_material_id`;

export function listQuarantineEntries(
  db: DatabaseSync,
  projectId: string,
  options: ListQuarantineOptions = {},
): QuarantineEntryView[] {
  const clauses = ['q.project_id = ?'];
  const params: Array<string | number> = [projectId];

  if (options.materialId) {
    clauses.push('cu.research_material_id = ?');
    params.push(options.materialId);
  }
  if (!options.includeResolved) {
    clauses.push(`q.outcome = 'pendente'`);
  }

  const rows = db
    .prepare(
      `${QUARANTINE_SELECT}
       WHERE ${clauses.join(' AND ')}
       ORDER BY CASE WHEN q.outcome = 'pendente' THEN 0 ELSE 1 END ASC,
                q.generated_at DESC,
                q.id DESC`,
    )
    .all(...params) as unknown as QuarantineRow[];

  return rows.map(toQuarantineEntryView);
}

function readQuarantineTarget(
  db: DatabaseSync,
  projectId: string,
  quarantineId: string,
): QuarantineActionTargetRow {
  const row = db
    .prepare(
      `SELECT q.id,
              m.id AS material_id,
              m.external_code AS material_external_code,
              m.title AS material_title,
              m.content_text,
              q.context_unit_id,
              cu.sequence_num,
              cu.start_offset AS cu_start_offset,
              cu.end_offset AS cu_end_offset,
              cu.excerpt_text,
              q.proposed_payload_json,
              q.retention_reason,
              q.generated_at,
              q.outcome,
              q.resolved_at
       FROM quarantined_suggestions q
       JOIN context_units cu ON cu.id = q.context_unit_id
       JOIN research_materials m ON m.id = cu.research_material_id
       WHERE q.id = ? AND q.project_id = ?`,
    )
    .get(quarantineId, projectId) as QuarantineActionTargetRow | undefined;

  if (!row) {
    throw new UserFacingError(
      'Trecho em atenção não encontrado neste projeto. Atualize a Bandeja de Atenção e tente novamente.',
    );
  }
  return row;
}

export function adjustQuarantineItem(
  db: DatabaseSync,
  projectId: string,
  request: AdjustQuarantineRequest,
): AdjustQuarantineResult {
  const target = readQuarantineTarget(db, projectId, request.quarantineId);
  if (target.outcome !== 'pendente') {
    throw new UserFacingError(
      'Este trecho em atenção já foi resolvido e não pode ser ajustado novamente.',
    );
  }

  const startOffset = Number(request.startOffset);
  const endOffset = Number(request.endOffset);
  if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset)) {
    throw new UserFacingError(
      'O recorte precisa apontar para posições inteiras do texto.',
    );
  }
  if (endOffset <= startOffset) {
    throw new UserFacingError(
      'Selecione um trecho com pelo menos um caractere para validar o recorte.',
    );
  }

  const materialLength = countCodePoints(target.content_text);
  if (startOffset < 0 || endOffset > materialLength) {
    throw new UserFacingError(
      'O recorte escolhido ultrapassa os limites da Unidade de Contexto. Selecione um trecho dentro desta Unidade e tente novamente.',
    );
  }

  const verbatimText = sliceCodePoints(target.content_text, startOffset, endOffset);
  if (!verbatimText.trim()) {
    throw new UserFacingError(
      'O trecho selecionado está vazio. Escolha uma passagem com texto literal.',
    );
  }

  const codeName = request.codeName.trim();
  const categoryName = request.categoryName.trim();
  const subcategoryName = request.subcategoryName.trim();
  const displayId = displayContextUnitId(Number(target.sequence_num));
  const payloadInfo = extractPayloadInfo(String(target.proposed_payload_json));
  const registrationUnitId = createId();
  let codeId = '';

  const beforeState = {
    origem: 'bandeja_atencao',
    quarentena_id: target.id,
    material_codigo: target.material_external_code,
    unidade_contexto_id: target.context_unit_id,
    unidade_contexto: displayId,
    motivo_retencao: target.retention_reason,
    texto_ia_proposto: payloadInfo.proposedText,
    desfecho: target.outcome,
  };

  try {
    inTransaction(db, () => {
      const link = ensureCategoryAndCode(
        db,
        projectId,
        codeName,
        categoryName,
        subcategoryName,
        { updateExistingCode: Boolean(categoryName) },
      );
      codeId = link.codeId;

      // O trigger `trg_registration_units_containment_insert` bloqueia recortes
      // fora da Unidade de Contexto no próprio SQLite, revertendo toda a transação.
      db.prepare(
        `INSERT INTO registration_units
           (id, research_material_id, context_unit_id, start_offset, end_offset,
            verbatim_text, created_by, review_status)
         VALUES (?, ?, ?, ?, ?, ?, 'pesquisador', 'validada')`,
      ).run(
        registrationUnitId,
        target.material_id,
        target.context_unit_id,
        startOffset,
        endOffset,
        verbatimText,
      );

      db.prepare(
        `INSERT INTO unit_codes
           (registration_unit_id, code_id, source_suggestion_id, validation_source,
            validated_at)
         VALUES (?, ?, NULL, 'manual_pesquisador', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      ).run(registrationUnitId, link.codeId);

      db.prepare(
        `UPDATE quarantined_suggestions
         SET outcome = 'ajustada',
             resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(target.id);

      const afterState = {
        origem: 'bandeja_atencao',
        quarentena_id: target.id,
        material_codigo: target.material_external_code,
        unidade_contexto_id: target.context_unit_id,
        unidade_contexto: displayId,
        unidade_registro_id: registrationUnitId,
        recorte: {
          inicio: startOffset,
          fim: endOffset,
          texto: verbatimText,
        },
        codigo: link.codeName,
        codigo_id: link.codeId,
        categoria: link.categoryName,
        subcategoria: link.subcategoryName,
        categoria_id: link.categoryId,
        categoria_raiz_id: link.rootCategoryId,
        status_revisao: 'validada',
        validacao: 'manual_pesquisador',
        desfecho: 'ajustada',
      };

      db.prepare(
        `INSERT INTO researcher_decisions_log
           (id, project_id, target_entity_type, target_entity_id, action_type,
            before_state_json, after_state_json)
         VALUES (?, ?, 'registration_unit', ?, 'criar_manual', ?, ?)`,
      ).run(
        createId(),
        projectId,
        registrationUnitId,
        JSON.stringify(beforeState),
        JSON.stringify(afterState),
      );
    });
  } catch (error) {
    translateDecisionError(error);
  }

  return {
    quarantineId: target.id,
    registrationUnitId,
    codeId,
    verbatimText,
    outcome: 'ajustada',
  };
}

export function discardQuarantineItem(
  db: DatabaseSync,
  projectId: string,
  quarantineId: string,
): QuarantineEntryView {
  const target = readQuarantineTarget(db, projectId, quarantineId);
  if (target.outcome !== 'pendente') {
    throw new UserFacingError('Este trecho em atenção já foi resolvido.');
  }

  const displayId = displayContextUnitId(Number(target.sequence_num));
  const payloadInfo = extractPayloadInfo(String(target.proposed_payload_json));

  const beforeState = {
    origem: 'bandeja_atencao',
    quarentena_id: target.id,
    material_codigo: target.material_external_code,
    unidade_contexto_id: target.context_unit_id,
    unidade_contexto: displayId,
    motivo_retencao: target.retention_reason,
    texto_ia_proposto: payloadInfo.proposedText,
    desfecho: target.outcome,
  };

  const afterState = {
    origem: 'bandeja_atencao',
    quarentena_id: target.id,
    material_codigo: target.material_external_code,
    unidade_contexto_id: target.context_unit_id,
    unidade_contexto: displayId,
    motivo_retencao: target.retention_reason,
    desfecho: 'descartada',
  };

  inTransaction(db, () => {
    db.prepare(
      `UPDATE quarantined_suggestions
       SET outcome = 'descartada',
           resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    ).run(target.id);

    db.prepare(
      `INSERT INTO researcher_decisions_log
         (id, project_id, target_entity_type, target_entity_id, action_type,
          before_state_json, after_state_json)
       VALUES (?, ?, 'ai_suggestion', ?, 'rejeitar_sugestao', ?, ?)`,
    ).run(
      createId(),
      projectId,
      target.id,
      JSON.stringify(beforeState),
      JSON.stringify(afterState),
    );
  });

  const updated = readQuarantineTarget(db, projectId, quarantineId);
  return toQuarantineEntryView(updated);
}

const METHODOLOGICAL_ORIGIN_LABELS: Record<string, string> = {
  a_priori: 'a priori',
  indutiva: 'indutiva',
  indutivo: 'indutivo',
};

/**
 * Resumo legível dos registros criados pela Gaveta da Árvore (Categoria,
 * Subcategoria ou Código), que gravam `nome` e `nivel` em vez dos campos da
 * fila de validação.
 */
function summarizeTreeDrawerState(state: Record<string, unknown>): string | null {
  const name = typeof state.nome === 'string' ? state.nome.trim() : '';
  if (!name) {
    return null;
  }
  const parts: string[] = [];
  if (typeof state.nivel === 'number') {
    const parentName =
      typeof state.categoria_pai_nome === 'string'
        ? state.categoria_pai_nome.trim()
        : '';
    parts.push(
      state.nivel === 2
        ? parentName
          ? `Subcategoria "${name}" (em ${parentName})`
          : `Subcategoria "${name}"`
        : `Categoria principal "${name}"`,
    );
  } else {
    const path =
      typeof state.categoria_caminho === 'string'
        ? state.categoria_caminho.trim()
        : '';
    parts.push(path ? `Código "${name}" (${path})` : `Código "${name}"`);
  }
  const origin =
    typeof state.origem_metodologica === 'string'
      ? METHODOLOGICAL_ORIGIN_LABELS[state.origem_metodologica] ??
        state.origem_metodologica
      : '';
  if (origin) {
    parts.push(`origem: ${origin}`);
  }
  return parts.join(' · ');
}

function summarizeState(state: Record<string, unknown> | null): string {
  if (!state) {
    return 'Sem detalhes registrados.';
  }
  if (Object.keys(state).length === 0) {
    return 'Ainda não existia.';
  }
  if (state.origem === 'gaveta_arvore') {
    const treeSummary = summarizeTreeDrawerState(state);
    if (treeSummary) {
      return treeSummary;
    }
  }

  const parts: string[] = [];
  const material = typeof state.material_codigo === 'string' ? state.material_codigo : '';
  const contextUnit = typeof state.unidade_contexto === 'string' ? state.unidade_contexto : '';
  if (material && contextUnit) {
    parts.push(`${material} · ${contextUnit}`);
  } else if (contextUnit) {
    parts.push(contextUnit);
  }

  if (typeof state.desfecho === 'string' && state.desfecho) {
    parts.push(`desfecho: ${state.desfecho}`);
  }
  if (typeof state.status_decisao === 'string' && state.status_decisao) {
    parts.push(`decisão: ${state.status_decisao}`);
  } else if (typeof state.status_revisao === 'string' && state.status_revisao) {
    parts.push(`status: ${state.status_revisao}`);
  }

  if (typeof state.codigo === 'string' && state.codigo.trim()) {
    const category = typeof state.categoria === 'string' ? state.categoria.trim() : '';
    const subcategory =
      typeof state.subcategoria === 'string' ? state.subcategoria.trim() : '';
    const path = category
      ? subcategory
        ? `${category} > ${subcategory}`
        : category
      : '';
    parts.push(path ? `Código "${state.codigo}" (${path})` : `Código "${state.codigo}"`);
  }

  const recorte =
    typeof state.recorte === 'object' &&
    state.recorte !== null &&
    !Array.isArray(state.recorte)
      ? (state.recorte as Record<string, unknown>)
      : null;
  if (recorte && typeof recorte.texto === 'string' && recorte.texto.trim()) {
    parts.push(`trecho “${truncate(recorte.texto.trim(), 80)}”`);
  } else if (
    typeof state.texto_ia_proposto === 'string' &&
    state.texto_ia_proposto.trim()
  ) {
    parts.push(`proposta da IA “${truncate(state.texto_ia_proposto.trim(), 80)}”`);
  }

  if (parts.length === 0) {
    return truncate(JSON.stringify(state), 160);
  }
  return parts.join(' · ');
}

function actionLabelFor(
  actionType: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): string {
  const fromQuarantine =
    before?.origem === 'bandeja_atencao' || after?.origem === 'bandeja_atencao';
  if (fromQuarantine) {
    if (actionType === 'criar_manual') {
      return 'Ajuste manual na Bandeja de Atenção';
    }
    if (actionType === 'rejeitar_sugestao') {
      return 'Descarte na Bandeja de Atenção';
    }
  }
  if (actionType === 'criar_manual' && after?.origem === 'gaveta_arvore') {
    if (typeof after.nivel === 'number') {
      return after.nivel === 2
        ? 'Subcategoria criada na Gaveta da Árvore'
        : 'Categoria criada na Gaveta da Árvore';
    }
    return 'Código criado na Gaveta da Árvore';
  }
  return ACTION_TYPE_LABELS[actionType] ?? actionType;
}

function entityLabelFor(
  targetEntityType: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): string {
  const fromQuarantine =
    before?.origem === 'bandeja_atencao' || after?.origem === 'bandeja_atencao';
  if (fromQuarantine && targetEntityType === 'ai_suggestion') {
    return 'Trecho em Atenção (Quarentena)';
  }
  return ENTITY_TYPE_LABELS[targetEntityType] ?? targetEntityType;
}

export function listAuditTrail(
  db: DatabaseSync,
  projectId: string,
): AuditLogEntryView[] {
  const rows = db
    .prepare(
      `SELECT id, created_at, target_entity_type, target_entity_id,
              action_type, before_state_json, after_state_json
       FROM researcher_decisions_log
       WHERE project_id = ?
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(projectId) as unknown as AuditLogRow[];

  return rows.map((row) => {
    const beforeObj = parseJsonObject(String(row.before_state_json));
    const afterObj = parseJsonObject(String(row.after_state_json));
    const actionLabel = actionLabelFor(String(row.action_type), beforeObj, afterObj);
    const entityLabel = entityLabelFor(
      String(row.target_entity_type),
      beforeObj,
      afterObj,
    );
    const beforeSummary = summarizeState(beforeObj);
    const afterSummary = summarizeState(afterObj);

    return {
      id: String(row.id),
      createdAt: String(row.created_at),
      targetEntityType: String(row.target_entity_type),
      targetEntityTypeLabel: entityLabel,
      targetEntityId: String(row.target_entity_id),
      actionType: String(row.action_type),
      actionLabel,
      summary: `${actionLabel} — ${afterSummary}`,
      beforeSummary,
      afterSummary,
      beforeStateJson: String(row.before_state_json),
      afterStateJson: String(row.after_state_json),
    };
  });
}
