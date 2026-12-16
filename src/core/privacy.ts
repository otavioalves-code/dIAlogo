import type { DatabaseSync } from 'node:sqlite';
import { inTransaction } from './database';
import { createId } from './ids';
import { UserFacingError } from './errors';
import { displayContextUnitId } from './context-units';
import { utf16OffsetToCodePoint } from './text-offsets';
import type { PrivacyCheckResult, PrivacyViolation } from './types';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collapseWhitespace(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ');
}

function buildSnippet(text: string, matchIndex: number, matchLength: number): string {
  const windowBefore = 38;
  const windowAfter = 38;
  let start = Math.max(0, matchIndex - windowBefore);
  let end = Math.min(text.length, matchIndex + matchLength + windowAfter);
  const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;
  if (start > 0 && isLowSurrogate(text.charCodeAt(start))) {
    start -= 1;
  }
  if (end < text.length && isLowSurrogate(text.charCodeAt(end))) {
    end += 1;
  }
  const matched = text.slice(matchIndex, matchIndex + matchLength);
  const before = collapseWhitespace(text.slice(start, matchIndex)).trimStart();
  const after = collapseWhitespace(
    text.slice(matchIndex + matchLength, end),
  ).trimEnd();
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${before}${matched}${after}${suffix}`;
}

function collectJsonStringValues(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    if (value.trim()) {
      out.push(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectJsonStringValues(item, out);
    }
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectJsonStringValues(entry, out);
    }
  }
}

function jsonStringValues(rawJson: string): string[] {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    const values: string[] = [];
    collectJsonStringValues(parsed, values);
    return values;
  } catch {
    return rawJson.trim() ? [rawJson] : [];
  }
}

function parseJsonObject(rawJson: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Normaliza a lista de termos proibidos (Unicode NFC, remove espaços extras e
 * duplicatas sem diferenciar maiúsculas/minúsculas).
 */
export function normalizePrivacyTerms(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of terms) {
    const clean = raw.normalize('NFC').trim();
    if (!clean) {
      continue;
    }
    const key = clean.toLocaleLowerCase('pt-BR');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    normalized.push(clean);
  }
  return normalized;
}

export function getPrivacyBlockedTerms(
  db: DatabaseSync,
  projectId: string,
): string[] {
  const rows = db
    .prepare(
      `SELECT term
       FROM privacy_blocked_terms
       WHERE project_id = ?
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(projectId) as Array<{ term: string }>;
  return rows.map((row) => String(row.term));
}

export function savePrivacyBlockedTerms(
  db: DatabaseSync,
  projectId: string,
  terms: readonly string[],
): string[] {
  const normalized = normalizePrivacyTerms(terms);
  inTransaction(db, () => {
    db.prepare('DELETE FROM privacy_blocked_terms WHERE project_id = ?').run(
      projectId,
    );
    const insert = db.prepare(
      `INSERT INTO privacy_blocked_terms (id, project_id, term)
       VALUES (?, ?, ?)`,
    );
    for (const term of normalized) {
      insert.run(createId(), projectId, term);
    }
  });
  return normalized;
}

interface ContextRange {
  startOffset: number;
  endOffset: number;
  label: string;
}

interface SearchTarget {
  text: string;
  locationLabel: string;
  contextUnitLabel: string | null;
  contextRanges?: ContextRange[];
}

interface CompiledTerm {
  term: string;
  regex: RegExp;
}

function collectSearchTargets(
  db: DatabaseSync,
  projectId: string,
): SearchTarget[] {
  const targets: SearchTarget[] = [];

  const contextRows = db
    .prepare(
      `SELECT cu.id, cu.sequence_num, cu.start_offset,
              cu.end_offset, m.external_code
       FROM context_units cu
       JOIN research_materials m ON m.id = cu.research_material_id
       WHERE m.project_id = ?
       ORDER BY m.imported_at ASC, m.external_code ASC, cu.sequence_num ASC`,
    )
    .all(projectId) as Array<{
    id: string;
    sequence_num: number;
    start_offset: number;
    end_offset: number;
    external_code: string;
  }>;

  const contextLabelsById = new Map<string, string>();
  const contextRangesByCode = new Map<string, ContextRange[]>();
  for (const row of contextRows) {
    const externalCode = String(row.external_code);
    const label = `${externalCode} · ${displayContextUnitId(
      Number(row.sequence_num),
    )}`;
    contextLabelsById.set(String(row.id), label);
    const ranges = contextRangesByCode.get(externalCode) ?? [];
    ranges.push({
      startOffset: Number(row.start_offset),
      endOffset: Number(row.end_offset),
      label,
    });
    contextRangesByCode.set(externalCode, ranges);
  }

  const materialRows = db
    .prepare(
      `SELECT external_code, title, content_text, metadata_json
       FROM research_materials
       WHERE project_id = ?
       ORDER BY imported_at ASC, external_code ASC`,
    )
    .all(projectId) as Array<{
    external_code: string;
    title: string;
    content_text: string;
    metadata_json: string;
  }>;
  for (const row of materialRows) {
    const code = String(row.external_code);
    targets.push(
      {
        text: code,
        locationLabel: `no código do material ${code}`,
        contextUnitLabel: null,
      },
      {
        text: String(row.title),
        locationLabel: `no título do material ${code}`,
        contextUnitLabel: null,
      },
    );
    for (const metaValue of jsonStringValues(String(row.metadata_json))) {
      targets.push({
        text: metaValue,
        locationLabel: `nos metadados do material ${code}`,
        contextUnitLabel: null,
      });
    }
    // O texto integral do material é conferido sempre, inclusive para detectar
    // termos partidos entre duas Unidades de Contexto.
    targets.push({
      text: String(row.content_text),
      locationLabel: `no texto do material ${code}`,
      contextUnitLabel: null,
      contextRanges: contextRangesByCode.get(code) ?? [],
    });
  }

  const projectRow = db
    .prepare(
      `SELECT title, research_objective, methodology_notes
       FROM projects
       WHERE id = ?`,
    )
    .get(projectId) as
    | {
        title: string;
        research_objective: string;
        methodology_notes: string;
      }
    | undefined;
  if (projectRow) {
    targets.push(
      {
        text: String(projectRow.title),
        locationLabel: 'no título do projeto',
        contextUnitLabel: null,
      },
      {
        text: String(projectRow.research_objective),
        locationLabel: 'no objetivo do projeto',
        contextUnitLabel: null,
      },
      {
        text: String(projectRow.methodology_notes),
        locationLabel: 'nas notas metodológicas do projeto',
        contextUnitLabel: null,
      },
    );
  }

  const categoryRows = db
    .prepare(
      `SELECT name, definition, level
       FROM categories
       WHERE project_id = ?
       ORDER BY level ASC, display_order ASC, name ASC`,
    )
    .all(projectId) as Array<{
    name: string;
    definition: string;
    level: number;
  }>;
  for (const row of categoryRows) {
    const kindLabel = Number(row.level) === 2 ? 'Subcategoria' : 'Categoria';
    const locationLabel = `na ${kindLabel} "${String(row.name)}"`;
    targets.push(
      { text: String(row.name), locationLabel, contextUnitLabel: null },
      { text: String(row.definition), locationLabel, contextUnitLabel: null },
    );
  }

  const codeRows = db
    .prepare(
      `SELECT name, description
       FROM codes
       WHERE project_id = ?
       ORDER BY name ASC`,
    )
    .all(projectId) as Array<{ name: string; description: string }>;
  for (const row of codeRows) {
    const locationLabel = `no Código "${String(row.name)}"`;
    targets.push(
      { text: String(row.name), locationLabel, contextUnitLabel: null },
      { text: String(row.description), locationLabel, contextUnitLabel: null },
    );
  }

  const regRows = db
    .prepare(
      `SELECT ru.verbatim_text, ru.context_unit_id, m.external_code
       FROM registration_units ru
       JOIN research_materials m ON m.id = ru.research_material_id
       WHERE m.project_id = ?
       ORDER BY m.external_code ASC, ru.start_offset ASC`,
    )
    .all(projectId) as Array<{
    verbatim_text: string;
    context_unit_id: string;
    external_code: string;
  }>;
  for (const row of regRows) {
    targets.push({
      text: String(row.verbatim_text),
      locationLabel: `em uma Unidade de Registro (${String(row.external_code)})`,
      contextUnitLabel:
        contextLabelsById.get(String(row.context_unit_id)) ?? null,
    });
  }

  const suggestionRows = db
    .prepare(
      `SELECT s.proposed_verbatim_text, s.proposed_code_name,
              s.proposed_category_name, s.proposed_subcategory_name,
              s.justification_text, s.researcher_note,
              ru.context_unit_id, m.external_code
       FROM ai_suggestions s
       JOIN registration_units ru ON ru.id = s.registration_unit_id
       JOIN research_materials m ON m.id = ru.research_material_id
       WHERE s.project_id = ?
       ORDER BY s.created_at ASC, s.id ASC`,
    )
    .all(projectId) as Array<{
    proposed_verbatim_text: string;
    proposed_code_name: string;
    proposed_category_name: string;
    proposed_subcategory_name: string;
    justification_text: string;
    researcher_note: string;
    context_unit_id: string;
    external_code: string;
  }>;
  for (const row of suggestionRows) {
    const contextUnitLabel =
      contextLabelsById.get(String(row.context_unit_id)) ?? null;
    const locationLabel = `em uma sugestão da IA (${String(row.external_code)})`;
    for (const value of [
      row.proposed_verbatim_text,
      row.proposed_code_name,
      row.proposed_category_name,
      row.proposed_subcategory_name,
      row.justification_text,
      row.researcher_note,
    ]) {
      targets.push({ text: String(value), locationLabel, contextUnitLabel });
    }
  }

  const quarantineRows = db
    .prepare(
      `SELECT q.proposed_payload_json, q.retention_reason, q.context_unit_id,
              m.external_code
       FROM quarantined_suggestions q
       JOIN context_units cu ON cu.id = q.context_unit_id
       JOIN research_materials m ON m.id = cu.research_material_id
       WHERE q.project_id = ?
       ORDER BY q.generated_at ASC, q.id ASC`,
    )
    .all(projectId) as Array<{
    proposed_payload_json: string;
    retention_reason: string;
    context_unit_id: string;
    external_code: string;
  }>;
  for (const row of quarantineRows) {
    const contextUnitLabel =
      contextLabelsById.get(String(row.context_unit_id)) ?? null;
    const locationLabel = `nos dados propostos de um item da Bandeja de Atenção (${String(row.external_code)})`;
    for (const value of jsonStringValues(String(row.proposed_payload_json))) {
      targets.push({ text: value, locationLabel, contextUnitLabel });
    }
    targets.push({
      text: String(row.retention_reason),
      locationLabel,
      contextUnitLabel,
    });
  }

  const auditRows = db
    .prepare(
      `SELECT before_state_json, after_state_json
       FROM researcher_decisions_log
       WHERE project_id = ?
       ORDER BY created_at ASC, rowid ASC`,
    )
    .all(projectId) as Array<{
    before_state_json: string;
    after_state_json: string;
  }>;
  for (const row of auditRows) {
    const afterObj = parseJsonObject(String(row.after_state_json));
    const beforeObj = parseJsonObject(String(row.before_state_json));
    const stateObj = afterObj ?? beforeObj;
    const unitId =
      typeof stateObj?.unidade_contexto_id === 'string'
        ? stateObj.unidade_contexto_id
        : '';
    let contextUnitLabel = unitId ? contextLabelsById.get(unitId) ?? null : null;
    if (!contextUnitLabel && stateObj) {
      const mat =
        typeof stateObj.material_codigo === 'string'
          ? stateObj.material_codigo.trim()
          : '';
      const cu =
        typeof stateObj.unidade_contexto === 'string'
          ? stateObj.unidade_contexto.trim()
          : '';
      if (mat && cu) {
        contextUnitLabel = `${mat} · ${cu}`;
      } else if (cu) {
        contextUnitLabel = cu;
      }
    }
    const locationLabel = 'em um registro da Trilha de Auditoria';
    for (const rawJson of [row.before_state_json, row.after_state_json]) {
      for (const value of jsonStringValues(String(rawJson))) {
        targets.push({ text: value, locationLabel, contextUnitLabel });
      }
    }
  }

  const runRows = db
    .prepare(
      `SELECT provider, model, error_message
       FROM generation_runs
       WHERE project_id = ?
       ORDER BY started_at ASC, id ASC`,
    )
    .all(projectId) as Array<{
    provider: string;
    model: string;
    error_message: string;
  }>;
  for (const row of runRows) {
    const locationLabel = 'no histórico de geração com IA';
    for (const value of [row.provider, row.model, row.error_message]) {
      targets.push({
        text: String(value),
        locationLabel,
        contextUnitLabel: null,
      });
    }
  }

  return targets;
}

/**
 * Varre todo o projeto localmente (sem rede) em busca de ocorrências dos
 * termos proibidos antes da geração de qualquer arquivo de exportação.
 */
export function findPrivacyViolations(
  db: DatabaseSync,
  projectId: string,
  terms: readonly string[],
): PrivacyViolation[] {
  const normalized = normalizePrivacyTerms(terms);
  if (normalized.length === 0) {
    return [];
  }
  const compiled: CompiledTerm[] = normalized.map((term) => ({
    term,
    regex: new RegExp(escapeRegExp(term), 'giu'),
  }));
  const targets = collectSearchTargets(db, projectId);
  const violations: PrivacyViolation[] = [];

  for (const target of targets) {
    if (!target.text.trim()) {
      continue;
    }
    const textNfc = target.text.normalize('NFC');
    for (const entry of compiled) {
      entry.regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = entry.regex.exec(textNfc)) !== null) {
        if (match[0].length === 0) {
          entry.regex.lastIndex += 1;
          continue;
        }
        let contextUnitLabel = target.contextUnitLabel;
        if (
          !contextUnitLabel &&
          target.contextRanges &&
          target.contextRanges.length > 0
        ) {
          const startCodePoint = utf16OffsetToCodePoint(textNfc, match.index);
          const endCodePoint = utf16OffsetToCodePoint(
            textNfc,
            match.index + match[0].length,
          );
          const containing = target.contextRanges.find(
            (candidate) =>
              startCodePoint >= candidate.startOffset &&
              endCodePoint <= candidate.endOffset,
          );
          if (containing) {
            contextUnitLabel = containing.label;
          } else {
            const overlapping = target.contextRanges.filter(
              (candidate) =>
                startCodePoint < candidate.endOffset &&
                endCodePoint > candidate.startOffset,
            );
            if (overlapping.length > 0) {
              contextUnitLabel = overlapping
                .map((candidate) => candidate.label)
                .join(' e ');
            }
          }
        }
        violations.push({
          term: entry.term,
          locationLabel: target.locationLabel,
          contextUnitLabel,
          snippet: buildSnippet(textNfc, match.index, match[0].length),
        });
      }
    }
  }

  return violations;
}

export function checkProjectPrivacy(
  db: DatabaseSync,
  projectId: string,
  terms?: readonly string[],
): PrivacyCheckResult {
  const effectiveTerms =
    terms !== undefined
      ? normalizePrivacyTerms(terms)
      : getPrivacyBlockedTerms(db, projectId);
  const violations = findPrivacyViolations(db, projectId, effectiveTerms);
  return {
    ok: violations.length === 0,
    termsCount: effectiveTerms.length,
    violations,
  };
}

export function formatPrivacyBlockedMessage(
  violations: readonly PrivacyViolation[],
): string {
  const preview = violations.slice(0, 3);
  const lines = preview.map(
    (violation) =>
      `• Termo "${violation.term}" encontrado ${violation.locationLabel} (Unidade de Contexto: ${
        violation.contextUnitLabel ?? 'não identificada'
      }) no trecho: "${violation.snippet}"`,
  );
  const remaining = violations.length - preview.length;
  if (remaining > 0) {
    lines.push(
      `• E mais ${remaining} ocorrência(s) em outras partes do projeto.`,
    );
  }
  return [
    'Exportação bloqueada pela trava local de privacidade: nenhum arquivo foi gerado nem enviado para fora.',
    `Foram encontradas ${violations.length} ocorrência(s) de termos proibidos no projeto:`,
    ...lines,
  ].join('\n');
}

export function assertPrivacyClear(
  db: DatabaseSync,
  projectId: string,
  terms: readonly string[],
): void {
  const violations = findPrivacyViolations(db, projectId, terms);
  if (violations.length > 0) {
    throw new UserFacingError(formatPrivacyBlockedMessage(violations));
  }
}
