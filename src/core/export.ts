import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from 'docx';
import { UserFacingError } from './errors';
import { createId } from './ids';
import { utf16OffsetToCodePoint } from './text-offsets';
import type { ExportResult, ExportStatus, PrivacyTerm } from './types';

type Row = Record<string, unknown>;
const value = (input: unknown): string => String(input ?? '');
const jsonText = (input: unknown): string => {
  if (input == null) return '';
  try { return JSON.stringify(JSON.parse(String(input)), null, 2); }
  catch { return String(input); }
};
const csvField = (input: unknown): string => {
  const raw = value(input);
  return /[;"\r\n]/.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw;
};
const csvFile = (headers: string[], rows: Row[], fields: string[]): Buffer =>
  Buffer.from('\ufeff' + [headers, ...rows.map((row) => fields.map((field) => csvField(row[field])))].map((line) => line.join(';')).join('\r\n') + '\r\n', 'utf8');

function aggregateFrequencies(rows: Row[]): Row[] {
  const counts = new Map<string, Row>();
  for (const row of rows) {
    const key = [row.category, row.subcategory, row.code].map(value).join('\u0000');
    const current = counts.get(key) ?? { category: row.category, subcategory: row.subcategory, code: row.code, count: 0 };
    current.count = Number(current.count) + 1;
    counts.set(key, current);
  }
  return [...counts.values()].map((row) => ({ ...row, percentage: rows.length ? (Number(row.count) / rows.length * 100).toFixed(2) : '0.00' }));
}

function readStatus(db: DatabaseSync, projectId: string): ExportStatus {
  const pending = db.prepare(`SELECT COUNT(*) AS count FROM registration_units ru JOIN research_materials m ON m.id = ru.research_material_id WHERE m.project_id = ? AND ru.review_status = 'pendente_ia'`).get(projectId) as Row;
  const attention = db.prepare(`SELECT COUNT(*) AS count FROM quarantined_suggestions WHERE project_id = ? AND outcome = 'pendente'`).get(projectId) as Row;
  return { pendingRegistrationUnits: Number(pending.count), attentionItems: Number(attention.count) };
}

export function getExportStatus(db: DatabaseSync, projectId: string): ExportStatus {
  return readStatus(db, projectId);
}

export function listProhibitedTerms(db: DatabaseSync, projectId: string): PrivacyTerm[] {
  return (db.prepare('SELECT id, term, created_at FROM prohibited_terms WHERE project_id = ? ORDER BY term COLLATE NOCASE, id').all(projectId) as Row[])
    .map((row) => ({ id: value(row.id), term: value(row.term), createdAt: value(row.created_at) }));
}

export function saveProhibitedTerms(db: DatabaseSync, projectId: string, terms: string[]): PrivacyTerm[] {
  const normalized = [...new Set(terms.map((term) => term.normalize('NFC').trim()).filter(Boolean))];
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM prohibited_terms WHERE project_id = ?').run(projectId);
    const insert = db.prepare('INSERT INTO prohibited_terms (id, project_id, term) VALUES (?, ?, ?)');
    normalized.forEach((term) => insert.run(createId(), projectId, term));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return listProhibitedTerms(db, projectId);
}

interface PrivacyOccurrence { location: string; context: string; excerpt: string; term: string }
function findPrivacyOccurrence(db: DatabaseSync, projectId: string, terms: PrivacyTerm[]): PrivacyOccurrence | null {
  if (!terms.length) return null;

  // The portable JSON contains all project entities, and the documents/CSVs
  // repeat many of their text fields. Check the exported entity text so a term
  // in project notes, a decision, or a quarantined proposal cannot bypass the
  // gate merely because it is absent from the original material body.
  const entities = portableEntities(db, projectId);
  const contexts = entities.context_units ?? [];
  const contextById = new Map(contexts.map((row) => [value(row.id), row]));
  const registrationUnits = entities.registration_units ?? [];
  const registrationById = new Map(registrationUnits.map((row) => [value(row.id), row]));
  const contextFor = (row: Row): Row | undefined => {
    const contextId = row.context_unit_id ?? registrationById.get(value(row.registration_unit_id))?.context_unit_id;
    const direct = contextById.get(value(contextId));
    if (direct) return direct;
    if (row.target_entity_type === 'registration_unit') {
      const registration = registrationById.get(value(row.target_entity_id));
      if (registration) return contextById.get(value(registration.context_unit_id));
    }
    for (const stateField of ['before_state_json', 'after_state_json']) {
      try {
        const state = JSON.parse(value(row[stateField])) as Row;
        const stateContextId = state.unidade_contexto_id ?? state.context_unit_id;
        const stateRegistrationId = state.unidade_registro_id ?? state.registration_unit_id;
        const fromState = contextById.get(value(stateContextId)) ?? registrationById.get(value(stateRegistrationId));
        const context = fromState && (fromState.context_unit_id ? contextById.get(value(fromState.context_unit_id)) : fromState);
        if (context) return context;
      } catch { /* Some log entries contain empty or legacy state snapshots. */ }
    }
    return undefined;
  };

  for (const [entityName, rows] of Object.entries(entities)) {
    for (const row of rows) {
      const relatedContext = contextFor(row);
      const location = `${entityName}${row.external_code ? ` ${value(row.external_code)}` : ''}`;
      for (const [field, raw] of Object.entries(row)) {
        if (typeof raw !== 'string' || ['id', 'project_id', 'research_material_id', 'material_id', 'context_unit_id', 'registration_unit_id'].includes(field)) continue;
        for (const term of terms) {
          const escapedTerm = term.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const match = new RegExp(escapedTerm, 'iu').exec(raw);
          if (!match || match.index === undefined) continue;
          const isMaterialBody = entityName === 'research_materials' && field === 'content_text';
          const codePointIndex = isMaterialBody ? utf16OffsetToCodePoint(raw, match.index) : -1;
          const matchingContext = entityName === 'context_units'
            ? row
            : isMaterialBody
            ? contexts.find((context) => context.research_material_id === row.id && codePointIndex >= Number(context.start_offset) && codePointIndex < Number(context.end_offset))
            : relatedContext;
          return {
            location: `${location}.${field}`,
            context: matchingContext ? `CU-${String(matchingContext.sequence_num).padStart(3, '0')}` : 'sem Unidade de Contexto',
            excerpt: matchingContext ? value(matchingContext.excerpt_text) : raw,
            term: term.term,
          };
        }
      }
    }
  }
  return null;
}

function privacyCheck(db: DatabaseSync, projectId: string): void {
  const occurrence = findPrivacyOccurrence(db, projectId, listProhibitedTerms(db, projectId));
  if (!occurrence) return;
  throw new UserFacingError(`Exportação bloqueada pela trava de privacidade. O termo “${occurrence.term}” aparece em ${occurrence.location} · ${occurrence.context}. Conteúdo completo: “${occurrence.excerpt}”. Remova o termo desse conteúdo ou atualize a lista de termos proibidos.`);
}

function table(rows: string[][]): Table {
  return new Table({ rows: rows.map((row) => new TableRow({ children: row.map((cell) => new TableCell({ children: [new Paragraph(cell)] })) })) });
}

function appVersion(): string {
  // Keep the report version aligned with package.json without relying on renderer state.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return String((require('../../package.json') as { version?: string }).version ?? 'desconhecida');
}

function researchDoc(db: DatabaseSync, projectId: string): Promise<Buffer> {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as Row;
  const materials = db.prepare('SELECT * FROM research_materials WHERE project_id = ? ORDER BY external_code').all(projectId) as Row[];
  const runs = db.prepare(`SELECT batch_size, COUNT(*) AS run_count, SUM(suggestions_count) AS suggestions, SUM(contexts_analyzed) AS contexts FROM generation_runs WHERE project_id = ? AND status = 'concluida' GROUP BY batch_size ORDER BY batch_size`).all(projectId) as Row[];
  const decisions = db.prepare(`SELECT s.decision_status, COUNT(*) AS count FROM ai_suggestions s WHERE s.project_id = ? GROUP BY s.decision_status`).all(projectId) as Row[];
  const suggestionTotal = decisions.reduce((sum, row) => sum + Number(row.count), 0);
  const decisionCounts = new Map(decisions.map((row) => [value(row.decision_status), Number(row.count)]));
  const manualCounts = db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN ru.review_status = 'validada' THEN 1 ELSE 0 END) AS validated,
      SUM(CASE WHEN ru.review_status = 'rejeitada' THEN 1 ELSE 0 END) AS rejected
    FROM registration_units ru JOIN research_materials m ON m.id = ru.research_material_id
    WHERE m.project_id = ? AND ru.created_by = 'pesquisador'`).get(projectId) as Row;
  const countRows = db.prepare(`SELECT cat.name AS category, sub.name AS subcategory, c.name AS code
    FROM unit_codes uc JOIN registration_units ru ON ru.id = uc.registration_unit_id JOIN research_materials m ON m.id = ru.research_material_id
    JOIN codes c ON c.id = uc.code_id LEFT JOIN categories sub ON sub.id = c.category_id
    LEFT JOIN categories cat ON cat.id = CASE WHEN sub.level = 2 THEN sub.parent_id ELSE sub.id END
    WHERE ru.review_status = 'validada' AND m.project_id = ? ORDER BY category, subcategory, code`).all(projectId) as Row[];
  const frequencyRows = aggregateFrequencies(countRows);
  const citations = db.prepare(`SELECT m.external_code, cu.sequence_num, cu.excerpt_text AS context_text, ru.verbatim_text,
      c.name AS code, cat.name AS category, sub.name AS subcategory
    FROM unit_codes uc JOIN registration_units ru ON ru.id = uc.registration_unit_id JOIN research_materials m ON m.id = ru.research_material_id
    JOIN context_units cu ON cu.id = ru.context_unit_id JOIN codes c ON c.id = uc.code_id LEFT JOIN categories sub ON sub.id = c.category_id
    LEFT JOIN categories cat ON cat.id = CASE WHEN sub.level = 2 THEN sub.parent_id ELSE sub.id END
    WHERE m.project_id = ? AND ru.review_status = 'validada' ORDER BY category, subcategory, code, m.external_code, cu.sequence_num`).all(projectId) as Row[];
  const methods = runs.length
    ? runs.map((row) => `Lote de ${value(row.batch_size)} Unidade(s) de Contexto: ${value(row.run_count)} geração(ões), ${value(row.contexts)} contextos analisados e ${value(row.suggestions)} sugestões.`).join('\n')
    : 'Nenhuma geração concluída registrada.';
  const citationParagraphs: Paragraph[] = [];
  let citationCategory = '';
  for (const row of citations) {
    const category = value(row.category) || 'Sem categoria';
    if (category !== citationCategory) {
      citationParagraphs.push(new Paragraph({ text: category, heading: HeadingLevel.HEADING_2 }));
      citationCategory = category;
    }
    citationParagraphs.push(new Paragraph({ children: [
      new TextRun({ text: `${value(row.subcategory) || '—'} > ${value(row.code)} · ${value(row.external_code)} · CU-${String(row.sequence_num).padStart(3, '0')}`, bold: true }),
      new TextRun({ text: `\n${value(row.verbatim_text)}`, bold: true }),
      new TextRun(`\n${value(row.context_text)}`),
    ] }));
  }
  return Packer.toBuffer(new Document({ sections: [{ children: [
    new Paragraph({ text: 'Relatório de pesquisa', heading: HeadingLevel.TITLE }),
    new Paragraph({ text: '1. Identificação', heading: HeadingLevel.HEADING_1 }),
    new Paragraph(`Projeto: ${value(project.title)}\nVersão do aplicativo: ${appVersion()}\nMateriais de Pesquisa e SHA-256:\n${materials.map((m) => `${value(m.external_code)} — ${value(m.content_sha256)}`).join('\n')}`),
    new Paragraph({ text: '2. Como a análise foi feita', heading: HeadingLevel.HEADING_1 }),
    new Paragraph(`${methods}\nTotal de sugestões: ${suggestionTotal}. Placar das sugestões de IA: ${decisionCounts.get('aceita') ?? 0} aceitas, ${decisionCounts.get('editada') ?? 0} editadas, ${decisionCounts.get('rejeitada') ?? 0} rejeitadas e ${decisionCounts.get('pendente') ?? 0} pendentes. Codificações manuais: ${Number(manualCounts.total) || 0} registradas, ${Number(manualCounts.validated) || 0} validadas e ${Number(manualCounts.rejected) || 0} rejeitadas.\nO protagonismo do pesquisador foi preservado: sugestões não se tornam vínculos validados sem decisão humana.`),
    new Paragraph({ text: '3. Resultados', heading: HeadingLevel.HEADING_1 }),
    table([['Categoria', 'Subcategoria', 'Código', 'Contagem', 'Porcentagem'], ...frequencyRows.map((row) => [value(row.category) || 'Sem categoria', value(row.subcategory), value(row.code), value(row.count), `${value(row.percentage)}%`])]),
    new Paragraph({ text: '4. Citações', heading: HeadingLevel.HEADING_1 }),
    ...(citationParagraphs.length ? citationParagraphs : [new Paragraph('Nenhum vínculo validado para citação.')]),
  ] }] }));
}

function auditDoc(db: DatabaseSync, projectId: string): Promise<Buffer> {
  const decisions = db.prepare(`SELECT l.created_at, l.target_entity_type, l.target_entity_id, l.action_type, l.before_state_json, l.after_state_json,
      s.proposed_verbatim_text, s.proposed_code_name, s.proposed_category_name, s.proposed_subcategory_name, s.justification_text, s.researcher_note
    FROM researcher_decisions_log l LEFT JOIN ai_suggestions s ON s.id = l.target_entity_id
    WHERE l.project_id = ? ORDER BY l.created_at, l.rowid`).all(projectId) as Row[];
  const attention = db.prepare(`SELECT q.generated_at, q.proposed_payload_json, q.retention_reason, q.outcome, q.resolved_at,
      m.external_code, cu.sequence_num FROM quarantined_suggestions q JOIN context_units cu ON cu.id = q.context_unit_id
      JOIN research_materials m ON m.id = cu.research_material_id WHERE q.project_id = ? ORDER BY q.generated_at, q.id`).all(projectId) as Row[];
  const decisionRows = decisions.map((row) => {
    const parseState = (input: unknown): Row => {
      try { return JSON.parse(value(input)) as Row; } catch { return {}; }
    };
    const before = parseState(row.before_state_json);
    const after = parseState(row.after_state_json);
    const proposal = after.recorte ?? before.recorte;
    const proposalText = [
      proposal && typeof proposal === 'object' ? (proposal as Row).texto : '',
      after.codigo ?? before.codigo ?? row.proposed_code_name,
      after.categoria ?? before.categoria ?? row.proposed_category_name,
      after.subcategoria ?? before.subcategoria ?? row.proposed_subcategory_name,
      row.justification_text,
    ].map(value).filter(Boolean).join('\n');
    return [value(row.created_at), `${value(row.target_entity_type)} · ${value(row.target_entity_id)} · ${value(row.action_type)}`,
      proposalText, value(row.researcher_note), jsonText(row.before_state_json), jsonText(row.after_state_json)];
  });
  const attentionRows = attention.map((row) => [value(row.generated_at), `${value(row.external_code)} · CU-${String(row.sequence_num).padStart(3, '0')}`,
    jsonText(row.proposed_payload_json), value(row.retention_reason), `${value(row.outcome)}${row.resolved_at ? ` (${value(row.resolved_at)})` : ''}`]);
  return Packer.toBuffer(new Document({ sections: [{ children: [
    new Paragraph({ text: 'Anexo metodológico de auditoria', heading: HeadingLevel.TITLE }),
    new Paragraph({ text: 'Trilha cronológica de decisões', heading: HeadingLevel.HEADING_1 }),
    table([['Data', 'Alvo e decisão', 'Proposta da IA e justificativa', 'Nota do pesquisador', 'Estado anterior', 'Estado posterior'], ...(decisionRows.length ? decisionRows : [['', 'Nenhuma decisão registrada', '', '', '', '']])]),
    new Paragraph({ text: 'Bandeja de Atenção', heading: HeadingLevel.HEADING_1 }),
    table([['Data', 'Origem', 'Texto e dados da IA', 'Motivo da retenção', 'Desfecho'], ...(attentionRows.length ? attentionRows : [['', '', 'Nenhum item registrado', '', '']])]),
  ] }] }));
}

function portableEntities(db: DatabaseSync, projectId: string): Record<string, Row[]> {
  const entities: Record<string, Row[]> = {};
  const ordered = (sql: string) => db.prepare(sql).all(projectId) as Row[];
  entities.projects = ordered('SELECT * FROM projects WHERE id = ? ORDER BY id');
  entities.research_materials = ordered('SELECT * FROM research_materials WHERE project_id = ? ORDER BY external_code, id');
  entities.generation_runs = ordered('SELECT * FROM generation_runs WHERE project_id = ? ORDER BY started_at, id');
  entities.context_units = ordered('SELECT cu.* FROM context_units cu JOIN research_materials m ON m.id = cu.research_material_id WHERE m.project_id = ? ORDER BY m.external_code, cu.sequence_num, cu.id');
  entities.registration_units = ordered('SELECT ru.* FROM registration_units ru JOIN research_materials m ON m.id = ru.research_material_id WHERE m.project_id = ? ORDER BY m.external_code, ru.start_offset, ru.id');
  entities.categories = ordered('SELECT * FROM categories WHERE project_id = ? ORDER BY level, parent_id, display_order, name, id');
  entities.codes = ordered('SELECT * FROM codes WHERE project_id = ? ORDER BY name, id');
  entities.ai_suggestions = ordered('SELECT * FROM ai_suggestions WHERE project_id = ? ORDER BY created_at, id');
  entities.unit_codes = ordered('SELECT uc.* FROM unit_codes uc JOIN registration_units ru ON ru.id = uc.registration_unit_id JOIN research_materials m ON m.id = ru.research_material_id WHERE m.project_id = ? ORDER BY m.external_code, ru.start_offset, uc.code_id');
  entities.quarantined_suggestions = ordered('SELECT * FROM quarantined_suggestions WHERE project_id = ? ORDER BY generated_at, id');
  entities.researcher_decisions_log = ordered('SELECT * FROM researcher_decisions_log WHERE project_id = ? ORDER BY created_at, id');
  // Privacy rules stay local and must not leak into the portable research copy.
  return entities;
}

export async function exportProject(db: DatabaseSync, projectId: string, directory: string): Promise<ExportResult> {
  const target = path.resolve(directory.trim());
  if (!directory.trim()) throw new UserFacingError('Escolha uma pasta para exportar.');
  privacyCheck(db, projectId);
  const currentStatus = readStatus(db, projectId);
  const entities = portableEntities(db, projectId);
  const validRows = db.prepare(`SELECT m.external_code AS material, cu.id AS context_unit_id, ru.start_offset, ru.end_offset, ru.verbatim_text AS text,
      c.name AS code, cat.name AS category, sub.name AS subcategory, uc.validated_at AS decision_date
    FROM unit_codes uc JOIN registration_units ru ON ru.id = uc.registration_unit_id JOIN research_materials m ON m.id = ru.research_material_id
    JOIN context_units cu ON cu.id = ru.context_unit_id JOIN codes c ON c.id = uc.code_id LEFT JOIN categories sub ON sub.id = c.category_id
    LEFT JOIN categories cat ON cat.id = CASE WHEN sub.level = 2 THEN sub.parent_id ELSE sub.id END
    WHERE m.project_id = ? AND ru.review_status = 'validada' ORDER BY m.external_code, cu.sequence_num, ru.start_offset, c.name`).all(projectId) as Row[];
  const frequencyRows = aggregateFrequencies(validRows);
  const result: ExportResult = {
    researchReportPath: path.join(target, 'dialogo-relatorio-pesquisa.docx'),
    auditReportPath: path.join(target, 'dialogo-anexo-auditoria.docx'),
    codingMatrixPath: path.join(target, 'dialogo-matriz-codificacao.csv'),
    frequenciesPath: path.join(target, 'dialogo-frequencias.csv'),
    portableJsonPath: path.join(target, 'dialogo-projeto.json'),
    status: currentStatus,
  };
  const reportPromise = researchDoc(db, projectId);
  const auditPromise = auditDoc(db, projectId);
  const portableJson = JSON.stringify({ format: 'dIAlogo-portable-project', schemaVersion: 1, exportedAt: new Date().toISOString(), entities }, null, 2);
  mkdirSync(target, { recursive: true });
  writeFileSync(result.researchReportPath, await reportPromise);
  writeFileSync(result.auditReportPath, await auditPromise);
  writeFileSync(result.codingMatrixPath, csvFile(['material', 'context_unit_id', 'start_offset', 'end_offset', 'texto', 'codigo', 'categoria', 'subcategoria', 'data_decisao'], validRows, ['material', 'context_unit_id', 'start_offset', 'end_offset', 'text', 'code', 'category', 'subcategory', 'decision_date']));
  writeFileSync(result.frequenciesPath, csvFile(['categoria', 'subcategoria', 'codigo', 'contagem', 'porcentagem'], frequencyRows, ['category', 'subcategory', 'code', 'count', 'percentage']));
  writeFileSync(result.portableJsonPath, portableJson, 'utf8');
  return result;
}
