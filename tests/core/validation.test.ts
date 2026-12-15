import { afterEach, describe, expect, it } from 'vitest';
import { parsePromptUnits } from '../../src/core/ai-simulator';
import { DialogoProject } from '../../src/core/project';
import { CATEGORY_PALETTE } from '../../src/core/validation';
import { sliceCodePoints } from '../../src/core/text-offsets';
import type {
  AiClient,
  AiCompletionRequest,
  ContextUnitView,
  GenerateSuggestionsRequest,
  ValidationSuggestionView,
} from '../../src/core/types';
import {
  SYNTHETIC_TXT,
  cleanupTestState,
  createSyntheticProject,
  openRawDatabase,
  readMaterialContent,
  tempDir,
  writeTxt,
} from './helpers';

type PromptUnit = ReturnType<typeof parsePromptUnits>[number];

interface CandidateSpec {
  codeName: string;
  categoryName: string;
  subcategoryName?: string;
}

const opened: DialogoProject[] = [];
const directories: string[] = [];

afterEach(() => {
  cleanupTestState(opened, directories);
});

async function importedProject(
  content = SYNTHETIC_TXT,
  externalCode = 'E01_SINTETICO',
): Promise<{
  project: DialogoProject;
  materialId: string;
  units: ContextUnitView[];
  materialText: string;
}> {
  const directory = tempDir();
  directories.push(directory);
  const project = createSyntheticProject(directory, opened, {
    researchObjective: 'Compreender o acolhimento em um serviço fictício.',
    methodologyNotes: 'Análise de Conteúdo segundo Bardin.',
  });
  const materialPath = writeTxt(directory, 'entrevista.txt', content);
  const material = await project.importMaterial({
    filePath: materialPath,
    externalCode,
  });
  return {
    project,
    materialId: material.id,
    units: project.listContextUnits(material.id),
    materialText: readMaterialContent(project.filePath, externalCode),
  };
}

function request(materialId: string): GenerateSuggestionsRequest {
  return {
    materialId,
    provider: 'local',
    model: 'modelo-simulado',
    baseUrl: 'http://localhost:11434/v1',
    apiKey: '',
    batchSize: 1,
    replacePending: false,
  };
}

function firstLine(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return line ?? text.trim();
}

/**
 * Cliente de IA controlado pelo teste: uma Unidade de Contexto por chamada
 * (batchSize 1). Assim o teste sabe exatamente qual Categoria cada sugestão
 * recebe, sem rede e sem depender das heurísticas do simulador.
 */
function scriptedClient(
  spec: (unit: PromptUnit, callIndex: number) => CandidateSpec,
): { client: AiClient; calls: AiCompletionRequest[] } {
  const calls: AiCompletionRequest[] = [];
  const client: AiClient = {
    async complete(input) {
      calls.push(input);
      const units = parsePromptUnits(input.userPrompt);
      const callIndex = calls.length - 1;
      return JSON.stringify({
        analyzed_context_unit_ids: units.map((unit) => unit.id),
        candidate_units: units.map((unit, position) => {
          const candidate = spec(unit, callIndex + position);
          return {
            context_unit_id: unit.id,
            verbatim_quote: firstLine(unit.text),
            prefix_anchor: null,
            suffix_anchor: null,
            justification_text: `Justificativa sintética do teste ${callIndex + position + 1}.`,
            coding_basis: 'indutivo',
            proposed_code_name: candidate.codeName,
            proposed_category_name: candidate.categoryName,
            proposed_subcategory_name: candidate.subcategoryName ?? null,
          };
        }),
      });
    },
  };
  return { client, calls };
}

async function generate(
  project: DialogoProject,
  materialId: string,
  spec: (unit: PromptUnit, callIndex: number) => CandidateSpec,
): Promise<void> {
  const { client } = scriptedClient(spec);
  const summary = await project.generateSuggestions(request(materialId), client);
  expect(summary.quarantineCount).toBe(0);
  expect(summary.suggestionsCount).toBe(summary.contextsAnalyzed);
}

function defaultSpec(_unit: PromptUnit, callIndex: number): CandidateSpec {
  return callIndex % 2 === 0
    ? {
        codeName: 'Acolhimento',
        categoryName: 'Experiência de cuidado',
        subcategoryName: 'Recepção',
      }
    : {
        codeName: 'Continuidade do cuidado',
        categoryName: 'Organização do cuidado',
      };
}

function rows<T>(
  projectFile: string,
  sql: string,
  ...params: Array<string | number>
): T[] {
  const db = openRawDatabase(projectFile);
  try {
    return db.prepare(sql).all(...params) as unknown as T[];
  } finally {
    db.close();
  }
}

function runSql(
  projectFile: string,
  sql: string,
  ...params: Array<string | number>
): void {
  const db = openRawDatabase(projectFile);
  try {
    db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}

function firstSuggestion(
  project: DialogoProject,
  materialId: string,
): ValidationSuggestionView {
  const queue = project.getValidationQueue(materialId);
  const suggestion = queue.units[0]?.suggestions[0];
  if (!suggestion) {
    throw new Error('Sugestão sintética não encontrada na fila');
  }
  return suggestion;
}

function suggestionAt(
  project: DialogoProject,
  materialId: string,
  unitIndex: number,
): ValidationSuggestionView {
  const queue = project.getValidationQueue(materialId);
  const suggestion = queue.units[unitIndex]?.suggestions[0];
  if (!suggestion) {
    throw new Error(`Sugestão sintética não encontrada na unidade ${unitIndex}`);
  }
  return suggestion;
}

describe('fila guiada de validação (etapa 5b)', () => {
  it('monta a fila só com unidades que têm sugestão e mantém cores estáveis', async () => {
    const { project, materialId } = await importedProject();

    expect(project.getValidationQueue(materialId)).toMatchObject({
      units: [],
      legend: [],
      paletteOverflow: false,
      counts: {
        accepted: 0,
        edited: 0,
        rejected: 0,
        pending: 0,
        total: 0,
      },
    });

    await generate(project, materialId, defaultSpec);
    const queue = project.getValidationQueue(materialId);
    expect(queue.units).toHaveLength(3);
    expect(queue.units.map((unit) => unit.displayId)).toEqual([
      'CU-001',
      'CU-002',
      'CU-003',
    ]);
    expect(queue.units.every((unit) => unit.suggestions.length === 1)).toBe(true);
    expect(queue.counts).toEqual({
      accepted: 0,
      edited: 0,
      rejected: 0,
      pending: 3,
      total: 3,
    });
    expect(queue.paletteOverflow).toBe(false);
    expect(queue.legend).toHaveLength(2);

    for (const unit of queue.units) {
      const suggestion = unit.suggestions[0]!;
      const legendEntry = queue.legend.find(
        (entry) => entry.categoryName === suggestion.categoryName,
      );
      expect(legendEntry).toBeTruthy();
      expect(suggestion.colorHex).toBe(legendEntry?.colorHex);
      expect(suggestion.reviewStatus).toBe('pendente_ia');
      expect(suggestion.decisionStatus).toBe('pendente');
      expect(CATEGORY_PALETTE.map((entry) => entry.hex)).toContain(
        suggestion.colorHex,
      );
    }

    const again = project.getValidationQueue(materialId);
    expect(again.legend.map((entry) => entry.colorHex)).toEqual(
      queue.legend.map((entry) => entry.colorHex),
    );
  });

  it('aceita a sugestão, cria Categoria e Código e registra a auditoria', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, defaultSpec);
    const suggestion = firstSuggestion(project, materialId);

    const queue = project.acceptSuggestion(suggestion.suggestionId);
    expect(queue.counts.accepted).toBe(1);
    expect(queue.counts.pending).toBe(2);
    expect(queue.units[0]?.reviewedCount).toBe(1);
    expect(queue.units[0]?.suggestions[0]).toMatchObject({
      reviewStatus: 'validada',
      decisionStatus: 'aceita',
    });

    const registration = rows<{
      review_status: string;
      start_offset: number;
      end_offset: number;
    }>(
      project.filePath,
      'SELECT review_status, start_offset, end_offset FROM registration_units WHERE id = ?',
      suggestion.registrationUnitId,
    )[0];
    expect(registration).toMatchObject({
      review_status: 'validada',
      start_offset: suggestion.startOffset,
      end_offset: suggestion.endOffset,
    });

    const decision = rows<{ decision_status: string }>(
      project.filePath,
      'SELECT decision_status FROM ai_suggestions WHERE id = ?',
      suggestion.suggestionId,
    )[0];
    expect(decision).toEqual({ decision_status: 'aceita' });

    const categories = rows<{
      id: string;
      name: string;
      level: number;
      parent_id: string | null;
      color_hex: string;
    }>(
      project.filePath,
      `SELECT id, name, level, parent_id, color_hex
       FROM categories ORDER BY level ASC, name ASC`,
    );
    expect(categories.map((category) => category.name)).toEqual([
      'Experiência de cuidado',
      'Recepção',
    ]);
    expect(categories[0]).toMatchObject({
      level: 1,
      parent_id: null,
      color_hex: suggestion.colorHex,
    });
    expect(categories[1]).toMatchObject({
      level: 2,
      parent_id: categories[0]?.id,
    });

    const code = rows<{
      name: string;
      category_id: string;
      color_hex: string;
    }>(
      project.filePath,
      `SELECT c.name, c.category_id, c.color_hex
       FROM codes c WHERE c.project_id = (
         SELECT project_id FROM research_materials WHERE id = ?
       )`,
      materialId,
    )[0];
    expect(code?.name).toBe('Acolhimento');
    expect(code?.category_id).toBeTruthy();
    expect(code?.color_hex).toBe(suggestion.colorHex);

    const links = rows<{
      validation_source: string;
      source_suggestion_id: string;
      code_name: string;
    }>(
      project.filePath,
      `SELECT uc.validation_source, uc.source_suggestion_id, c.name AS code_name
       FROM unit_codes uc JOIN codes c ON c.id = uc.code_id`,
    );
    expect(links).toEqual([
      {
        validation_source: 'ia_aceita',
        source_suggestion_id: suggestion.suggestionId,
        code_name: 'Acolhimento',
      },
    ]);

    const audit = rows<{
      action_type: string;
      before_state_json: string;
      after_state_json: string;
    }>(
      project.filePath,
      `SELECT action_type, before_state_json, after_state_json
       FROM researcher_decisions_log ORDER BY created_at ASC`,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.action_type).toBe('aceitar_sugestao');
    expect(JSON.parse(audit[0]!.before_state_json)).toMatchObject({
      status_revisao: 'pendente_ia',
      status_decisao: 'pendente',
    });
    expect(JSON.parse(audit[0]!.after_state_json)).toMatchObject({
      status_revisao: 'validada',
      status_decisao: 'aceita',
      validacao: 'ia_aceita',
    });
  });

  it('reaproveita Código existente no Aceitar sem recategorizar e o Editar continua aplicando', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, (_unit, callIndex) => {
      if (callIndex === 0) {
        return { codeName: 'Acolhimento', categoryName: 'Categoria A' };
      }
      if (callIndex === 1) {
        return { codeName: 'Acolhimento', categoryName: 'Categoria B' };
      }
      return { codeName: 'Outro código', categoryName: 'Categoria C' };
    });

    const queue = project.getValidationQueue(materialId);
    const first = queue.units[0]!.suggestions[0]!;
    const second = queue.units[1]!.suggestions[0]!;
    project.acceptSuggestion(first.suggestionId);

    const codeBefore = rows<{
      id: string;
      name: string;
      category_id: string | null;
      color_hex: string;
      origin_type: string;
    }>(
      project.filePath,
      `SELECT id, name, category_id, color_hex, origin_type
       FROM codes WHERE name = 'Acolhimento'`,
    )[0]!;
    expect(codeBefore.origin_type).toBe('indutivo');
    expect(codeBefore.category_id).toBeTruthy();

    project.acceptSuggestion(second.suggestionId);

    const codeAfter = rows<{
      id: string;
      name: string;
      category_id: string | null;
      color_hex: string;
      origin_type: string;
    }>(
      project.filePath,
      `SELECT id, name, category_id, color_hex, origin_type
       FROM codes WHERE name = 'Acolhimento'`,
    )[0];
    expect(codeAfter).toEqual(codeBefore);
    expect(
      rows<{ name: string }>(
        project.filePath,
        'SELECT name FROM categories ORDER BY name ASC',
      ).map((category) => category.name),
    ).toEqual(['Categoria A']);
    expect(
      rows<{ code_id: string; total: number }>(
        project.filePath,
        `SELECT code_id, COUNT(*) AS total FROM unit_codes
         GROUP BY code_id`,
      ),
    ).toEqual([{ code_id: codeBefore.id, total: 2 }]);

    const unit = project.getValidationQueue(materialId).units[1]!;
    project.editSuggestion({
      suggestionId: second.suggestionId,
      codeName: 'Acolhimento',
      categoryName: 'Categoria B',
      subcategoryName: 'Sub B',
      startOffset: unit.startOffset,
      endOffset: unit.endOffset - 1,
    });
    const codeEdited = rows<{ category_name: string }>(
      project.filePath,
      `SELECT cat.name AS category_name
       FROM codes c JOIN categories cat ON cat.id = c.category_id
       WHERE c.name = 'Acolhimento'`,
    )[0];
    expect(codeEdited).toEqual({ category_name: 'Sub B' });
    expect(
      rows<{ name: string; level: number }>(
        project.filePath,
        `SELECT name, level FROM categories
         WHERE name IN ('Categoria B', 'Sub B')
         ORDER BY level ASC`,
      ),
    ).toEqual([
      { name: 'Categoria B', level: 1 },
      { name: 'Sub B', level: 2 },
    ]);
  });

  it('edita Código, Categoria e recorte e guarda o estado antes/depois', async () => {
    const { project, materialId, materialText } = await importedProject();
    await generate(project, materialId, defaultSpec);
    const suggestion = suggestionAt(project, materialId, 1);
    const unit = project.getValidationQueue(materialId).units[1]!;
    const startOffset = unit.startOffset;
    const endOffset = unit.endOffset - 1;
    const expectedText = sliceCodePoints(materialText, startOffset, endOffset);

    const queue = project.editSuggestion({
      suggestionId: suggestion.suggestionId,
      codeName: 'Escuta ativa',
      categoryName: 'Comunicação',
      subcategoryName: 'Escuta',
      startOffset,
      endOffset,
    });

    expect(queue.counts.edited).toBe(1);
    expect(queue.units[1]?.suggestions[0]).toMatchObject({
      codeName: 'Escuta ativa',
      categoryName: 'Comunicação',
      subcategoryName: 'Escuta',
      verbatimText: expectedText,
      startOffset,
      endOffset,
      reviewStatus: 'validada',
      decisionStatus: 'editada',
    });

    const registration = rows<{
      review_status: string;
      start_offset: number;
      end_offset: number;
      verbatim_text: string;
    }>(
      project.filePath,
      `SELECT review_status, start_offset, end_offset, verbatim_text
       FROM registration_units WHERE id = ?`,
      suggestion.registrationUnitId,
    )[0];
    expect(registration).toEqual({
      review_status: 'validada',
      start_offset: startOffset,
      end_offset: endOffset,
      verbatim_text: expectedText,
    });

    const editedSuggestion = rows<{
      decision_status: string;
      proposed_start_offset: number;
      proposed_end_offset: number;
      proposed_verbatim_text: string;
      proposed_code_name: string;
      proposed_category_name: string;
      proposed_subcategory_name: string;
    }>(
      project.filePath,
      `SELECT decision_status, proposed_start_offset, proposed_end_offset,
              proposed_verbatim_text, proposed_code_name,
              proposed_category_name, proposed_subcategory_name
       FROM ai_suggestions WHERE id = ?`,
      suggestion.suggestionId,
    )[0];
    expect(editedSuggestion).toMatchObject({
      decision_status: 'editada',
      proposed_start_offset: startOffset,
      proposed_end_offset: endOffset,
      proposed_verbatim_text: expectedText,
      proposed_code_name: 'Escuta ativa',
      proposed_category_name: 'Comunicação',
      proposed_subcategory_name: 'Escuta',
    });

    const links = rows<{ validation_source: string; code_name: string }>(
      project.filePath,
      `SELECT uc.validation_source, c.name AS code_name
       FROM unit_codes uc JOIN codes c ON c.id = uc.code_id`,
    );
    expect(links).toEqual([
      { validation_source: 'ia_editada', code_name: 'Escuta ativa' },
    ]);

    const categories = rows<{ name: string; level: number }>(
      project.filePath,
      'SELECT name, level FROM categories ORDER BY level ASC, name ASC',
    );
    expect(categories).toEqual([
      { name: 'Comunicação', level: 1 },
      { name: 'Escuta', level: 2 },
    ]);

    const audit = rows<{
      action_type: string;
      before_state_json: string;
      after_state_json: string;
    }>(
      project.filePath,
      `SELECT action_type, before_state_json, after_state_json
       FROM researcher_decisions_log ORDER BY created_at ASC`,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.action_type).toBe('editar_sugestao');
    const before = JSON.parse(audit[0]!.before_state_json) as {
      recorte: { inicio: number; fim: number; texto: string };
    };
    const after = JSON.parse(audit[0]!.after_state_json) as {
      recorte: { inicio: number; fim: number; texto: string };
      codigo: string;
      status_decisao: string;
    };
    expect(before.recorte).toEqual({
      inicio: suggestion.startOffset,
      fim: suggestion.endOffset,
      texto: suggestion.verbatimText,
    });
    expect(after.recorte).toEqual({
      inicio: startOffset,
      fim: endOffset,
      texto: expectedText,
    });
    expect(after.codigo).toBe('Escuta ativa');
    expect(after.status_decisao).toBe('editada');
  });

  it('bloqueia recorte fora da Unidade de Contexto e desfaz a transação', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, defaultSpec);
    const suggestion = suggestionAt(project, materialId, 1);
    const unit = project.getValidationQueue(materialId).units[1]!;

    expect(() =>
      project.editSuggestion({
        suggestionId: suggestion.suggestionId,
        codeName: 'Fora da unidade',
        categoryName: 'Categoria indevida',
        subcategoryName: '',
        startOffset: unit.startOffset,
        endOffset: unit.endOffset + 1,
      }),
    ).toThrow(/ultrapassa os limites da Unidade de Contexto/i);

    expect(() =>
      project.editSuggestion({
        suggestionId: suggestion.suggestionId,
        codeName: 'Fora da unidade',
        categoryName: 'Categoria indevida',
        subcategoryName: '',
        startOffset: unit.startOffset - 1,
        endOffset: unit.endOffset - 1,
      }),
    ).toThrow(/ultrapassa os limites da Unidade de Contexto/i);

    const registration = rows<{
      review_status: string;
      start_offset: number;
      end_offset: number;
      verbatim_text: string;
    }>(
      project.filePath,
      `SELECT review_status, start_offset, end_offset, verbatim_text
       FROM registration_units WHERE id = ?`,
      suggestion.registrationUnitId,
    )[0];
    expect(registration).toEqual({
      review_status: 'pendente_ia',
      start_offset: suggestion.startOffset,
      end_offset: suggestion.endOffset,
      verbatim_text: suggestion.verbatimText,
    });

    const decision = rows<{ decision_status: string }>(
      project.filePath,
      'SELECT decision_status FROM ai_suggestions WHERE id = ?',
      suggestion.suggestionId,
    )[0];
    expect(decision).toEqual({ decision_status: 'pendente' });

    expect(
      rows(project.filePath, 'SELECT id FROM codes WHERE name = ?', 'Fora da unidade'),
    ).toEqual([]);
    expect(
      rows(
        project.filePath,
        'SELECT id FROM categories WHERE name = ?',
        'Categoria indevida',
      ),
    ).toEqual([]);
    expect(
      rows(project.filePath, 'SELECT id FROM researcher_decisions_log'),
    ).toEqual([]);
    expect(rows(project.filePath, 'SELECT * FROM unit_codes')).toEqual([]);
  });

  it('rejeita, remove o vínculo e o trigger impede unit_codes sem validação', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, defaultSpec);
    const suggestion = firstSuggestion(project, materialId);

    project.acceptSuggestion(suggestion.suggestionId);
    expect(rows(project.filePath, 'SELECT * FROM unit_codes')).toHaveLength(1);

    const queue = project.rejectSuggestion(suggestion.suggestionId);
    expect(queue.counts.rejected).toBe(1);
    expect(queue.counts.accepted).toBe(0);
    expect(queue.units[0]?.suggestions[0]).toMatchObject({
      reviewStatus: 'rejeitada',
      decisionStatus: 'rejeitada',
    });

    const registration = rows<{ review_status: string }>(
      project.filePath,
      'SELECT review_status FROM registration_units WHERE id = ?',
      suggestion.registrationUnitId,
    )[0];
    expect(registration).toEqual({ review_status: 'rejeitada' });
    expect(rows(project.filePath, 'SELECT * FROM unit_codes')).toEqual([]);

    const audit = rows<{ action_type: string }>(
      project.filePath,
      `SELECT action_type FROM researcher_decisions_log ORDER BY created_at ASC`,
    );
    expect(audit.map((row) => row.action_type)).toEqual([
      'aceitar_sugestao',
      'rejeitar_sugestao',
    ]);

    const projectId = rows<{ project_id: string }>(
      project.filePath,
      'SELECT project_id FROM research_materials WHERE id = ?',
      materialId,
    )[0]?.project_id;
    if (!projectId) {
      throw new Error('Projeto sintético não encontrado');
    }
    const codeId = 'code-sintetico-rejeitado';
    runSql(
      project.filePath,
      `INSERT INTO codes (id, project_id, name, origin_type)
       VALUES (?, ?, 'Código sintético', 'indutivo')`,
      codeId,
      projectId,
    );
    expect(() =>
      runSql(
        project.filePath,
        `INSERT INTO unit_codes
           (registration_unit_id, code_id, validation_source)
         VALUES (?, ?, 'manual_pesquisador')`,
        suggestion.registrationUnitId,
        codeId,
      ),
    ).toThrow(/vinculo com codigo exige unidade de registro validada/i);
    expect(rows(project.filePath, 'SELECT * FROM unit_codes')).toEqual([]);
  });

  it('avisa quando há mais de 8 Categorias e mantém a paleta fixa', async () => {
    const paragraphs = Array.from(
      { length: 10 },
      (_, index) => `Parágrafo sintético número ${index + 1} do relato fictício.`,
    );
    const content = paragraphs.join('\n\n');
    const { project, materialId } = await importedProject(content);

    await generate(project, materialId, (_unit, callIndex) => ({
      codeName: `Código ${callIndex + 1}`,
      categoryName: `Categoria ${callIndex + 1}`,
    }));

    const queue = project.getValidationQueue(materialId);
    expect(queue.units).toHaveLength(10);
    expect(queue.legend).toHaveLength(10);
    expect(queue.paletteOverflow).toBe(true);
    expect(new Set(queue.legend.map((entry) => entry.colorHex)).size).toBe(
      CATEGORY_PALETTE.length,
    );
    for (const entry of queue.legend) {
      expect(CATEGORY_PALETTE.map((color) => color.hex)).toContain(
        entry.colorHex,
      );
    }

    for (const unit of queue.units.slice(-3)) {
      const suggestion = unit.suggestions[0];
      if (!suggestion) {
        throw new Error('Sugestão sintética não encontrada na unidade');
      }
      project.rejectSuggestion(suggestion.suggestionId);
    }
    const filtered = project.getValidationQueue(materialId);
    expect(filtered.legend).toHaveLength(7);
    expect(filtered.paletteOverflow).toBe(false);
    expect(filtered.legend.map((entry) => entry.categoryName)).not.toContain(
      'Categoria 10',
    );
  });
});

describe('codificação manual direta (etapa 5b)', () => {
  it('salva Unidade de Registro validada dentro da Unidade de Contexto', async () => {
    const { project, units, materialText } = await importedProject();
    const unit = units[0]!;
    const startOffset = unit.startOffset;
    const endOffset = Math.min(unit.startOffset + 14, unit.endOffset);
    const expectedText = sliceCodePoints(materialText, startOffset, endOffset);

    const queue = project.createManualCoding({
      contextUnitId: unit.id,
      startOffset,
      endOffset,
      codeName: 'Escuta manual',
      categoryName: 'Categoria manual',
      subcategoryName: 'Sub manual',
      originType: 'a_priori',
    });

    expect(queue.units).toHaveLength(1);
    const suggestion = queue.units[0]?.suggestions[0];
    expect(suggestion).toMatchObject({
      source: 'manual',
      codeName: 'Escuta manual',
      categoryName: 'Categoria manual',
      subcategoryName: 'Sub manual',
      startOffset,
      endOffset,
      verbatimText: expectedText,
      reviewStatus: 'validada',
      reviewStatusLabel: 'Validada',
      decisionStatus: 'aceita',
    });
    expect(suggestion?.suggestionId).toMatch(/^manual:/);
    expect(queue.counts).toEqual({
      accepted: 0,
      edited: 0,
      rejected: 0,
      pending: 0,
      total: 0,
    });
    expect(queue.units[0]).toMatchObject({
      reviewedCount: 1,
      totalCount: 1,
    });

    const registration = rows<{
      created_by: string;
      review_status: string;
      start_offset: number;
      end_offset: number;
      verbatim_text: string;
    }>(
      project.filePath,
      `SELECT created_by, review_status, start_offset, end_offset,
              verbatim_text
       FROM registration_units`,
    );
    expect(registration).toEqual([
      {
        created_by: 'pesquisador',
        review_status: 'validada',
        start_offset: startOffset,
        end_offset: endOffset,
        verbatim_text: expectedText,
      },
    ]);

    const links = rows<{
      validation_source: string;
      source_suggestion_id: string | null;
    }>(
      project.filePath,
      'SELECT validation_source, source_suggestion_id FROM unit_codes',
    );
    expect(links).toEqual([
      {
        validation_source: 'manual_pesquisador',
        source_suggestion_id: null,
      },
    ]);

    const categories = rows<{
      name: string;
      level: number;
      origin_type: string;
    }>(
      project.filePath,
      'SELECT name, level, origin_type FROM categories ORDER BY level ASC, name ASC',
    );
    expect(categories).toEqual([
      { name: 'Categoria manual', level: 1, origin_type: 'a_priori' },
      { name: 'Sub manual', level: 2, origin_type: 'a_priori' },
    ]);

    const codes = rows<{ name: string; origin_type: string }>(
      project.filePath,
      'SELECT name, origin_type FROM codes',
    );
    expect(codes).toEqual([
      { name: 'Escuta manual', origin_type: 'a_priori' },
    ]);

    const audit = rows<{
      action_type: string;
      target_entity_type: string;
      after_state_json: string;
    }>(
      project.filePath,
      `SELECT action_type, target_entity_type, after_state_json
       FROM researcher_decisions_log`,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action_type: 'criar_manual',
      target_entity_type: 'registration_unit',
    });
    expect(JSON.parse(audit[0]!.after_state_json)).toMatchObject({
      origem: 'tela_validacao',
      unidade_contexto_id: unit.id,
      recorte: { inicio: startOffset, fim: endOffset, texto: expectedText },
      codigo: 'Escuta manual',
      validacao: 'manual_pesquisador',
      criado_por: 'pesquisador',
    });
  });

  it('dá cores diferentes a Categorias novas criadas manualmente', async () => {
    const { project, units } = await importedProject();
    const unit = units[0]!;
    const end = Math.min(unit.startOffset + 6, unit.endOffset);
    for (const [index, categoryName] of ['Manual A', 'Manual B'].entries()) {
      project.createManualCoding({
        contextUnitId: unit.id,
        startOffset: unit.startOffset,
        endOffset: end,
        codeName: `Código manual ${index}`,
        categoryName,
        subcategoryName: '',
        originType: 'a_priori',
      });
    }
    const colors = rows<{ name: string; color_hex: string }>(
      project.filePath,
      `SELECT name, color_hex FROM categories
       WHERE level = 1 ORDER BY name ASC`,
    );
    expect(colors).toHaveLength(2);
    expect(colors[0]!.color_hex).not.toBe(colors[1]!.color_hex);
  });

  it('reaproveita um Código existente sem duplicar Categoria', async () => {
    const { project, units } = await importedProject();
    const firstUnit = units[0]!;
    project.createManualCoding({
      contextUnitId: firstUnit.id,
      startOffset: firstUnit.startOffset,
      endOffset: Math.min(firstUnit.startOffset + 8, firstUnit.endOffset),
      codeName: 'Código reaproveitado',
      categoryName: 'Categoria única',
      originType: 'indutivo',
    });
    const code = project
      .getCategoryTree()
      .categories.flatMap((category) => category.children)
      .find((node) => node.kind === 'code' && node.name === 'Código reaproveitado');
    if (!code) {
      throw new Error('Código manual não encontrado na árvore');
    }

    const secondUnit = units[1]!;
    project.createManualCoding({
      contextUnitId: secondUnit.id,
      startOffset: secondUnit.startOffset,
      endOffset: Math.min(secondUnit.startOffset + 8, secondUnit.endOffset),
      codeId: code.id,
    });

    const tree = project.getCategoryTree();
    const codeAfterMerge = tree.categories
      .flatMap((category) => category.children)
      .find((node) => node.id === code.id);
    expect(codeAfterMerge?.validatedCount).toBe(2);
    expect(
      rows(project.filePath, 'SELECT name FROM categories ORDER BY name ASC'),
    ).toEqual([{ name: 'Categoria única' }]);
    expect(
      rows<{ total: number }>(
        project.filePath,
        'SELECT COUNT(*) AS total FROM codes WHERE name = ?',
        'Código reaproveitado',
      )[0]?.total,
    ).toBe(1);
    expect(
      rows<{ total: number }>(
        project.filePath,
        'SELECT COUNT(*) AS total FROM unit_codes',
      )[0]?.total,
    ).toBe(2);
  });

  it('recusa recorte para fora da Unidade de Contexto e desfaz tudo', async () => {
    const { project, units } = await importedProject();
    const first = units[0]!;
    expect(() =>
      project.createManualCoding({
        contextUnitId: first.id,
        startOffset: first.startOffset,
        endOffset: first.endOffset + 1,
        codeName: 'Fora da unidade',
        categoryName: 'Categoria indevida',
        originType: 'indutivo',
      }),
    ).toThrow(/ultrapassa os limites da Unidade de Contexto/i);

    const second = units[1]!;
    expect(() =>
      project.createManualCoding({
        contextUnitId: second.id,
        startOffset: second.startOffset - 1,
        endOffset: second.startOffset + 3,
        codeName: 'Fora da unidade',
        categoryName: 'Categoria indevida',
        originType: 'indutivo',
      }),
    ).toThrow(/ultrapassa os limites da Unidade de Contexto/i);

    expect(
      rows(project.filePath, 'SELECT * FROM registration_units'),
    ).toEqual([]);
    expect(rows(project.filePath, 'SELECT * FROM unit_codes')).toEqual([]);
    expect(rows(project.filePath, 'SELECT * FROM codes')).toEqual([]);
    expect(rows(project.filePath, 'SELECT * FROM categories')).toEqual([]);
    expect(
      rows(project.filePath, 'SELECT * FROM researcher_decisions_log'),
    ).toEqual([]);
  });
});
