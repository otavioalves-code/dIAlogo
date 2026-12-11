import type { DatabaseSync } from 'node:sqlite';
import { inTransaction } from './database';
import { createId } from './ids';
import { UserFacingError, MATERIAL_NOT_FOUND_MESSAGE } from './errors';
import {
  displayContextUnitId,
  readMaterialText,
} from './context-units';
import {
  EXTRACTION_JSON_SCHEMA,
  coherentCategoryNames,
  parseExtractionResponse,
  quarantineReasonLabel,
  type InvalidCandidate,
} from './ai-schema';
import {
  alignCandidate,
  type AlignableContextUnit,
  type AlignmentResult,
} from './ai-aligner';
import {
  buildExtractionPrompt,
  buildRepairPrompt,
  createPromptSuffix,
  type ExtractionPrompt,
} from './ai-prompt';
import { defaultBaseUrl, isAiProvider } from './ai-providers';
import type {
  AiCandidateUnit,
  AiClient,
  AiCodebook,
  AiCompletionRequest,
  AiProviderKind,
  GenerateSuggestionsRequest,
  GenerationProgress,
  GenerationSummary,
  PendingGenerationState,
  QuarantineEntryView,
} from './types';

interface MaterialContextRow {
  id: string;
  external_code: string;
  title: string;
  content_text: string;
}

interface ContextUnitRow {
  id: string;
  sequence_num: number;
  start_offset: number;
  end_offset: number;
  excerpt_text: string;
}

interface GenerationRunRow {
  id: string;
  material_id: string;
  provider: string;
  model: string;
  batch_size: number;
  batch_count: number;
  status: string;
  contexts_analyzed: number;
  suggestions_count: number;
  quarantine_count: number;
  started_at: string;
  finished_at: string | null;
  external_code: string;
  material_title: string;
}

interface EvaluatedCandidate {
  candidate: AiCandidateUnit;
  alignment: AlignmentResult;
}

interface Evaluation {
  raw: string;
  structureError: string | null;
  candidates: EvaluatedCandidate[];
  invalidCandidates: InvalidCandidate[];
  /** Unidades confirmadas em `analyzed_context_unit_ids`. */
  analyzedCount: number;
}

interface BatchCounts {
  analyzed: number;
  saved: number;
  quarantined: number;
}

function assertMaterial(
  db: DatabaseSync,
  projectId: string,
  materialId: string,
): MaterialContextRow {
  const row = db
    .prepare(
      `SELECT m.id, m.external_code, m.title, m.content_text
       FROM research_materials m
       WHERE m.id = ? AND m.project_id = ?`,
    )
    .get(materialId, projectId) as MaterialContextRow | undefined;
  if (!row) {
    throw new UserFacingError(MATERIAL_NOT_FOUND_MESSAGE);
  }
  return row;
}

function readContextUnits(
  db: DatabaseSync,
  materialId: string,
): ContextUnitRow[] {
  return db
    .prepare(
      `SELECT id, sequence_num, start_offset, end_offset, excerpt_text
       FROM context_units
       WHERE research_material_id = ?
       ORDER BY sequence_num ASC`,
    )
    .all(materialId) as unknown as ContextUnitRow[];
}

function readCodebook(
  db: DatabaseSync,
  projectId: string,
  extra: AiCodebook | undefined,
): AiCodebook {
  const codeRows = db
    .prepare('SELECT name FROM codes WHERE project_id = ? ORDER BY name')
    .all(projectId) as Array<{ name: string }>;
  const categoryRows = db
    .prepare('SELECT name FROM categories WHERE project_id = ? ORDER BY level, name')
    .all(projectId) as Array<{ name: string }>;

  const seenCodes = new Set<string>();
  const seenCategories = new Set<string>();
  const codes: string[] = [];
  const categories: string[] = [];

  const add = (target: string[], seen: Set<string>, value: string): void => {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) {
      return;
    }
    seen.add(key);
    target.push(trimmed);
  };

  for (const row of codeRows) {
    add(codes, seenCodes, row.name);
  }
  for (const row of categoryRows) {
    add(categories, seenCategories, row.name);
  }
  for (const code of extra?.codes ?? []) {
    add(codes, seenCodes, code);
  }
  for (const category of extra?.categories ?? []) {
    add(categories, seenCategories, category);
  }

  return { codes, categories };
}

export function getPendingGeneration(
  db: DatabaseSync,
  projectId: string,
  materialId: string,
): PendingGenerationState {
  const suggestions = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM ai_suggestions s
       JOIN registration_units ru ON ru.id = s.registration_unit_id
       WHERE s.project_id = ?
         AND ru.research_material_id = ?
         AND s.decision_status = 'pendente'`,
    )
    .get(projectId, materialId) as { n?: number } | undefined;
  const quarantine = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM quarantined_suggestions q
       JOIN context_units cu ON cu.id = q.context_unit_id
       WHERE q.project_id = ?
         AND cu.research_material_id = ?
         AND q.outcome = 'pendente'`,
    )
    .get(projectId, materialId) as { n?: number } | undefined;

  return {
    suggestions: Number(suggestions?.n ?? 0),
    quarantine: Number(quarantine?.n ?? 0),
  };
}

function clearPendingGeneration(
  db: DatabaseSync,
  projectId: string,
  materialId: string,
): void {
  inTransaction(db, () => {
    db.prepare(
      `DELETE FROM quarantined_suggestions
       WHERE project_id = ? AND outcome = 'pendente'
         AND context_unit_id IN (
           SELECT id FROM context_units WHERE research_material_id = ?
         )`,
    ).run(projectId, materialId);
    db.prepare(
      `DELETE FROM ai_suggestions
       WHERE project_id = ? AND decision_status = 'pendente'
         AND registration_unit_id IN (
           SELECT id FROM registration_units
           WHERE research_material_id = ? AND created_by = 'ia'
         )`,
    ).run(projectId, materialId);
    db.prepare(
      `DELETE FROM registration_units
       WHERE research_material_id = ? AND created_by = 'ia'
         AND review_status = 'pendente_ia'
         AND id NOT IN (SELECT registration_unit_id FROM ai_suggestions)
         AND id NOT IN (SELECT registration_unit_id FROM unit_codes)`,
    ).run(materialId);
  });
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

function safeJson(value: unknown, max = 6000): string {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return JSON.stringify({ erro: 'Não foi possível serializar o conteúdo.' });
  }
  if (serialized === undefined) {
    return JSON.stringify({ erro: 'Não foi possível serializar o conteúdo.' });
  }
  if (serialized.length <= max) {
    return serialized;
  }
  // Nunca cortar o JSON pronto: `quarantined_suggestions` exige JSON válido.
  // O payload de fallback mantém uma prévia segura do conteúdo original.
  return JSON.stringify({
    truncado: true,
    previa: truncate(serialized, max),
  });
}

function evaluateResponse(
  raw: string,
  batchUnits: ContextUnitRow[],
  materialText: string,
): Evaluation {
  const expectedIds = batchUnits.map((unit) => unit.id);
  const expected = new Set(expectedIds);
  const parsed = parseExtractionResponse(raw, expectedIds);

  if (parsed.topLevelError) {
    return {
      raw,
      structureError: parsed.topLevelError,
      candidates: [],
      invalidCandidates: [],
      analyzedCount: 0,
    };
  }

  const analyzed = new Set(parsed.analyzedIds);
  const missing = expectedIds.filter((id) => !analyzed.has(id));
  const extra = parsed.analyzedIds.filter((id) => !expected.has(id));
  const unitById = new Map(batchUnits.map((unit) => [unit.id, unit]));

  const candidates: EvaluatedCandidate[] = [];
  for (const candidate of parsed.candidates) {
    const unit = unitById.get(candidate.context_unit_id);
    if (!unit) {
      continue;
    }
    const alignable: AlignableContextUnit = {
      id: unit.id,
      displayId: displayContextUnitId(unit.sequence_num),
      startOffset: unit.start_offset,
      endOffset: unit.end_offset,
    };
    candidates.push({
      candidate,
      alignment: alignCandidate(materialText, alignable, candidate),
    });
  }

  let structureError: string | null = null;
  if (missing.length > 0) {
    structureError = `A IA não confirmou a análise das Unidades: ${missing.join(', ')}.`;
  } else if (extra.length > 0) {
    structureError = `A IA indicou Unidades fora do lote: ${extra.join(', ')}.`;
  }

  return {
    raw,
    structureError,
    candidates,
    invalidCandidates: parsed.invalidCandidates,
    analyzedCount: expectedIds.filter((id) => analyzed.has(id)).length,
  };
}

function needsRepair(evaluation: Evaluation): boolean {
  return (
    evaluation.structureError !== null ||
    evaluation.invalidCandidates.length > 0 ||
    evaluation.candidates.some((item) => !item.alignment.ok)
  );
}

function repairProblems(
  evaluation: Evaluation,
  batchUnits: ContextUnitRow[],
): string[] {
  const problems: string[] = [];
  if (evaluation.structureError) {
    problems.push(evaluation.structureError);
  }
  const unitById = new Map(batchUnits.map((unit) => [unit.id, unit]));
  for (const invalid of evaluation.invalidCandidates.slice(0, 20)) {
    const reason = quarantineReasonLabel(invalid.reason);
    problems.push(
      `Sugestão com formato inválido (${reason}): ${safeJson(invalid.raw, 400)}`,
    );
  }
  for (const item of evaluation.candidates.slice(0, 20)) {
    if (item.alignment.ok) {
      continue;
    }
    const unit = unitById.get(item.candidate.context_unit_id);
    const display = unit ? displayContextUnitId(unit.sequence_num) : 'desconhecida';
    problems.push(
      `A citação "${truncate(item.candidate.verbatim_quote, 120)}" não foi localizada literalmente na Unidade ${display}. ${item.alignment.detail}`,
    );
  }
  if (problems.length === 0) {
    problems.push('A resposta anterior não seguiu o contrato JSON.');
  }
  return problems;
}

async function obtainEvaluation(
  client: AiClient,
  completion: Omit<AiCompletionRequest, 'userPrompt'>,
  prompt: ExtractionPrompt,
  batchUnits: ContextUnitRow[],
  materialText: string,
  onProgress: ((progress: GenerationProgress) => void) | undefined,
  progressBase: Omit<GenerationProgress, 'phase' | 'message'>,
  batchIndex: number,
  batchCount: number,
): Promise<Evaluation> {
  const first = await client.complete({
    ...completion,
    userPrompt: prompt.userPrompt,
  });
  const evaluation = evaluateResponse(first, batchUnits, materialText);
  if (!needsRepair(evaluation)) {
    return evaluation;
  }

  onProgress?.({
    ...progressBase,
    phase: 'repair',
    batchIndex,
    batchCount,
    message: `Revisando uma resposta do lote ${batchIndex} de ${batchCount}…`,
  });
  const repaired = await client.complete({
    ...completion,
    userPrompt: buildRepairPrompt({
      originalPrompt: prompt.userPrompt,
      previousResponse: first,
      problems: repairProblems(evaluation, batchUnits),
      tagSuffix: prompt.tagSuffix,
    }),
  });
  return evaluateResponse(repaired, batchUnits, materialText);
}

function insertQuarantine(
  db: DatabaseSync,
  projectId: string,
  contextUnitId: string,
  reason: string,
  payload: unknown,
): void {
  db.prepare(
    `INSERT INTO quarantined_suggestions
       (id, project_id, context_unit_id, proposed_payload_json, retention_reason)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(createId(), projectId, contextUnitId, safeJson(payload), reason);
}

function saveAlignedCandidate(
  db: DatabaseSync,
  projectId: string,
  materialId: string,
  model: string,
  unit: ContextUnitRow,
  candidate: AiCandidateUnit,
  alignment: Extract<AlignmentResult, { ok: true }>,
): void {
  const { category, subcategory } = coherentCategoryNames(candidate);
  inTransaction(db, () => {
    const registrationUnitId = createId();
    db.prepare(
      `INSERT INTO registration_units
         (id, research_material_id, context_unit_id, start_offset, end_offset,
          verbatim_text, created_by, review_status)
       VALUES (?, ?, ?, ?, ?, ?, 'ia', 'pendente_ia')`,
    ).run(
      registrationUnitId,
      materialId,
      unit.id,
      alignment.startOffset,
      alignment.endOffset,
      alignment.verbatimText,
    );
    db.prepare(
      `INSERT INTO ai_suggestions
         (id, project_id, registration_unit_id, proposed_start_offset,
          proposed_end_offset, proposed_verbatim_text, proposed_code_name,
          proposed_category_name, proposed_subcategory_name, justification_text,
          model_name, decision_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendente')`,
    ).run(
      createId(),
      projectId,
      registrationUnitId,
      alignment.startOffset,
      alignment.endOffset,
      alignment.verbatimText,
      candidate.proposed_code_name.trim(),
      category,
      subcategory,
      candidate.justification_text,
      model,
    );
  });
}

function processEvaluation(
  db: DatabaseSync,
  projectId: string,
  materialId: string,
  model: string,
  batchUnits: ContextUnitRow[],
  evaluation: Evaluation,
  seen: Set<string>,
): BatchCounts {
  if (evaluation.structureError) {
    for (const unit of batchUnits) {
      insertQuarantine(db, projectId, unit.id, 'INVALID_RESPONSE', {
        error: evaluation.structureError,
        raw_response: truncate(evaluation.raw, 6000),
        batch_context_unit_ids: batchUnits.map((item) => item.id),
      });
    }
    return {
      analyzed: evaluation.analyzedCount,
      saved: 0,
      quarantined: batchUnits.length,
    };
  }

  let saved = 0;
  let quarantined = 0;
  const batchIds = new Set(batchUnits.map((unit) => unit.id));
  const fallbackUnit = batchUnits[0]!;
  const unitById = new Map(batchUnits.map((unit) => [unit.id, unit]));

  for (const invalid of evaluation.invalidCandidates) {
    const target =
      invalid.contextUnitId && batchIds.has(invalid.contextUnitId)
        ? invalid.contextUnitId
        : fallbackUnit.id;
    insertQuarantine(db, projectId, target, invalid.reason, {
      candidate: invalid.raw,
      reason: invalid.reason,
    });
    quarantined += 1;
  }

  for (const item of evaluation.candidates) {
    const unit = unitById.get(item.candidate.context_unit_id);
    if (!unit) {
      insertQuarantine(
        db,
        projectId,
        fallbackUnit.id,
        'CONTEXT_UNIT_NOT_IN_BATCH',
        { candidate: item.candidate },
      );
      quarantined += 1;
      continue;
    }

    if (!item.alignment.ok) {
      insertQuarantine(db, projectId, unit.id, item.alignment.reason, {
        candidate: item.candidate,
        alignment: {
          reason: item.alignment.reason,
          detail: item.alignment.detail,
          dice: item.alignment.dice ?? null,
        },
      });
      quarantined += 1;
      continue;
    }

    const key = [
      unit.id,
      item.alignment.startOffset,
      item.alignment.endOffset,
      item.candidate.proposed_code_name.trim().toLowerCase(),
    ].join(':');
    if (seen.has(key)) {
      insertQuarantine(db, projectId, unit.id, 'DUPLICATE_CANDIDATE', {
        candidate: item.candidate,
      });
      quarantined += 1;
      continue;
    }

    try {
      saveAlignedCandidate(
        db,
        projectId,
        materialId,
        model,
        unit,
        item.candidate,
        item.alignment,
      );
      seen.add(key);
      saved += 1;
    } catch (error) {
      insertQuarantine(db, projectId, unit.id, 'DB_ERROR', {
        candidate: item.candidate,
        error: error instanceof Error ? error.message : String(error),
      });
      quarantined += 1;
    }
  }

  return { analyzed: evaluation.analyzedCount, saved, quarantined };
}

function updateRunCounts(
  db: DatabaseSync,
  runId: string,
  contextsAnalyzed: number,
  suggestionsCount: number,
  quarantineCount: number,
): void {
  db.prepare(
    `UPDATE generation_runs
     SET contexts_analyzed = ?, suggestions_count = ?, quarantine_count = ?
     WHERE id = ?`,
  ).run(contextsAnalyzed, suggestionsCount, quarantineCount, runId);
}

function readSummary(
  db: DatabaseSync,
  projectId: string,
  runId: string,
): GenerationSummary {
  const row = db
    .prepare(
      `SELECT g.id, g.material_id, g.provider, g.model, g.batch_size,
              g.batch_count, g.status, g.contexts_analyzed, g.suggestions_count,
              g.quarantine_count, g.started_at, g.finished_at, m.external_code,
              m.title AS material_title
       FROM generation_runs g
       JOIN research_materials m ON m.id = g.material_id
       WHERE g.id = ? AND g.project_id = ?`,
    )
    .get(runId, projectId) as GenerationRunRow | undefined;
  if (!row) {
    throw new UserFacingError('Resumo da geração não encontrado.');
  }
  return {
    runId: String(row.id),
    materialId: String(row.material_id),
    materialExternalCode: String(row.external_code),
    materialTitle: String(row.material_title),
    provider: row.provider as AiProviderKind,
    model: String(row.model),
    batchSize: Number(row.batch_size),
    batches: Number(row.batch_count),
    contextsAnalyzed: Number(row.contexts_analyzed),
    suggestionsCount: Number(row.suggestions_count),
    quarantineCount: Number(row.quarantine_count),
    startedAt: String(row.started_at),
    finishedAt: String(row.finished_at ?? row.started_at),
  };
}

export function getLastGenerationSummary(
  db: DatabaseSync,
  projectId: string,
  materialId: string,
): GenerationSummary | null {
  const row = db
    .prepare(
      `SELECT id FROM generation_runs
       WHERE project_id = ? AND material_id = ? AND status = 'concluida'
       ORDER BY started_at DESC, id DESC
       LIMIT 1`,
    )
    .get(projectId, materialId) as { id?: string } | undefined;
  return row?.id ? readSummary(db, projectId, row.id) : null;
}

function proposedTextFromPayload(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) {
    return truncate(String(payload), 400);
  }
  const record = payload as Record<string, unknown>;
  const candidate = record.candidate;
  if (typeof candidate === 'object' && candidate !== null) {
    const quote = (candidate as Record<string, unknown>).verbatim_quote;
    if (typeof quote === 'string' && quote.trim()) {
      return quote;
    }
    return truncate(safeJson(candidate, 400), 400);
  }
  const raw = record.raw_response;
  if (typeof raw === 'string' && raw.trim()) {
    return truncate(raw, 400);
  }
  return truncate(safeJson(payload, 400), 400);
}

export function listQuarantine(
  db: DatabaseSync,
  projectId: string,
  materialId: string,
): QuarantineEntryView[] {
  const rows = db
    .prepare(
      `SELECT q.id, q.context_unit_id, q.proposed_payload_json,
              q.retention_reason, q.generated_at, cu.sequence_num,
              cu.excerpt_text
       FROM quarantined_suggestions q
       JOIN context_units cu ON cu.id = q.context_unit_id
       WHERE q.project_id = ? AND cu.research_material_id = ?
         AND q.outcome = 'pendente'
       ORDER BY q.generated_at DESC, q.id DESC`,
    )
    .all(projectId, materialId) as unknown as Array<{
    id: string;
    context_unit_id: string;
    proposed_payload_json: string;
    retention_reason: string;
    generated_at: string;
    sequence_num: number;
    excerpt_text: string;
  }>;

  return rows.map((row) => {
    let payload: unknown;
    try {
      payload = JSON.parse(row.proposed_payload_json) as unknown;
    } catch {
      payload = { raw_response: row.proposed_payload_json };
    }
    return {
      id: String(row.id),
      contextUnitId: String(row.context_unit_id),
      displayId: displayContextUnitId(Number(row.sequence_num)),
      proposedText: proposedTextFromPayload(payload),
      originalText: String(row.excerpt_text),
      reason: String(row.retention_reason),
      reasonLabel: quarantineReasonLabel(String(row.retention_reason)),
      generatedAt: String(row.generated_at),
    };
  });
}

function chunkUnits(
  units: ContextUnitRow[],
  batchSize: number,
): ContextUnitRow[][] {
  const batches: ContextUnitRow[][] = [];
  for (let index = 0; index < units.length; index += batchSize) {
    batches.push(units.slice(index, index + batchSize));
  }
  return batches;
}

export interface GenerateSuggestionsOptions {
  client: AiClient;
  onProgress?: (progress: GenerationProgress) => void;
  /** Usado apenas em testes para deixar as tags XML previsíveis. */
  tagSuffix?: string;
}

export async function generateSuggestions(
  db: DatabaseSync,
  projectId: string,
  request: GenerateSuggestionsRequest,
  options: GenerateSuggestionsOptions,
): Promise<GenerationSummary> {
  if (!isAiProvider(request.provider)) {
    throw new UserFacingError('Escolha um provedor de IA válido.');
  }
  if (!request.model.trim()) {
    throw new UserFacingError('Informe o modelo de IA que será usado.');
  }
  if (
    !Number.isInteger(request.batchSize) ||
    request.batchSize < 1 ||
    request.batchSize > 5
  ) {
    throw new UserFacingError(
      'Escolha lotes de 1 a 5 Unidades de Contexto por chamada.',
    );
  }

  const material = assertMaterial(db, projectId, request.materialId);
  const units = readContextUnits(db, request.materialId);
  if (units.length === 0) {
    throw new UserFacingError(
      'Este material ainda não tem Unidades de Contexto. Revise os recortes antes de gerar sugestões.',
    );
  }

  const pending = getPendingGeneration(db, projectId, request.materialId);
  if ((pending.suggestions > 0 || pending.quarantine > 0) && !request.replacePending) {
    throw new UserFacingError(
      `Este material já tem ${pending.suggestions} sugestão(ões) e ${pending.quarantine} trecho(s) em atenção aguardando revisão. Marque a opção de substituir os itens pendentes para gerar novamente.`,
    );
  }
  if (request.replacePending) {
    clearPendingGeneration(db, projectId, request.materialId);
  }

  const materialText = readMaterialText(db, request.materialId);
  const batches = chunkUnits(units, request.batchSize);
  const runId = createId();
  db.prepare(
    `INSERT INTO generation_runs
       (id, project_id, material_id, provider, model, batch_size, batch_count,
        status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'em_andamento')`,
  ).run(
    runId,
    projectId,
    request.materialId,
    request.provider,
    request.model.trim(),
    request.batchSize,
    batches.length,
  );

  const codebook = readCodebook(db, projectId, request.codebook);
  const completion: Omit<AiCompletionRequest, 'userPrompt'> = {
    systemPrompt: '',
    schema: EXTRACTION_JSON_SCHEMA,
    provider: request.provider,
    model: request.model.trim(),
    baseUrl: request.baseUrl?.trim() || defaultBaseUrl(request.provider),
    apiKey: request.apiKey?.trim() ?? '',
  };

  let contextsAnalyzed = 0;
  let suggestionsCount = 0;
  let quarantineCount = 0;
  let batchesCompleted = 0;
  const seen = new Set<string>();
  const onProgress = options.onProgress;

  const progressBase = (): Omit<GenerationProgress, 'phase' | 'message'> => ({
    batchIndex: 0,
    batchCount: batches.length,
    batchesCompleted,
    contextsAnalyzed,
    suggestionsCount,
    quarantineCount,
  });

  onProgress?.({
    ...progressBase(),
    phase: 'preparing',
    message: 'Preparando os lotes de Unidades de Contexto…',
  });

  try {
    for (let index = 0; index < batches.length; index += 1) {
      const batch = batches[index]!;
      const prompt = buildExtractionPrompt({
        materialExternalCode: material.external_code,
        materialTitle: material.title,
        contextUnits: batch.map((unit) => ({
          id: unit.id,
          displayId: displayContextUnitId(unit.sequence_num),
          excerptText: unit.excerpt_text,
        })),
        codebook,
        tagSuffix: options.tagSuffix ?? createPromptSuffix(),
      });

      onProgress?.({
        ...progressBase(),
        phase: 'batch',
        batchIndex: index + 1,
        message: `Analisando lote ${index + 1} de ${batches.length}…`,
      });

      const evaluation = await obtainEvaluation(
        options.client,
        { ...completion, systemPrompt: prompt.systemPrompt },
        prompt,
        batch,
        materialText,
        onProgress,
        progressBase(),
        index + 1,
        batches.length,
      );

      onProgress?.({
        ...progressBase(),
        phase: 'saving',
        batchIndex: index + 1,
        message: `Guardando as sugestões do lote ${index + 1} de ${batches.length}…`,
      });

      const counts = processEvaluation(
        db,
        projectId,
        request.materialId,
        completion.model,
        batch,
        evaluation,
        seen,
      );
      contextsAnalyzed += counts.analyzed;
      suggestionsCount += counts.saved;
      quarantineCount += counts.quarantined;
      updateRunCounts(
        db,
        runId,
        contextsAnalyzed,
        suggestionsCount,
        quarantineCount,
      );

      batchesCompleted = index + 1;
      onProgress?.({
        ...progressBase(),
        phase: 'batch',
        batchIndex: index + 1,
        message: `Lote ${index + 1} de ${batches.length} concluído.`,
      });
    }

    db.prepare(
      `UPDATE generation_runs
       SET status = 'concluida',
           finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    ).run(runId);

    const summary = readSummary(db, projectId, runId);
    batchesCompleted = batches.length;
    onProgress?.({
      phase: 'finished',
      batchIndex: batches.length,
      batchCount: batches.length,
      batchesCompleted,
      contextsAnalyzed,
      suggestionsCount,
      quarantineCount,
      message: 'Geração concluída.',
    });
    return summary;
  } catch (error) {
    try {
      db.prepare(
        `UPDATE generation_runs
         SET status = 'falhou',
             error_message = ?,
             finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(
        truncate(error instanceof Error ? error.message : String(error), 1000),
        runId,
      );
    } catch {
      // Preservar o erro original, mesmo que o registro de falha não seja possível.
    }
    throw error;
  }
}
