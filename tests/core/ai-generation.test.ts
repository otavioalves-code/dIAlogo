import { afterEach, describe, expect, it } from 'vitest';
import { SimulatorAiClient, parsePromptUnits } from '../../src/core/ai-simulator';
import { DialogoProject } from '../../src/core/project';
import type {
  AiClient,
  AiCompletionRequest,
  ContextUnitView,
  GenerateSuggestionsRequest,
  GenerationProgress,
} from '../../src/core/types';
import {
  SYNTHETIC_TXT,
  cleanupTestState,
  createSyntheticProject,
  openRawDatabase,
  tempDir,
  writeTxt,
} from './helpers';

type PromptUnit = ReturnType<typeof parsePromptUnits>[number];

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
    materialText: content,
  };
}

function request(
  materialId: string,
  overrides: Partial<GenerateSuggestionsRequest> = {},
): GenerateSuggestionsRequest {
  return {
    materialId,
    provider: 'local',
    model: 'modelo-simulado',
    baseUrl: 'http://localhost:11434/v1',
    apiKey: '',
    batchSize: 5,
    replacePending: false,
    ...overrides,
  };
}

function scripted(
  responder: (
    input: AiCompletionRequest,
    call: number,
    units: PromptUnit[],
  ) => string,
): { client: AiClient; calls: AiCompletionRequest[] } {
  const calls: AiCompletionRequest[] = [];
  const client: AiClient = {
    async complete(input) {
      calls.push(input);
      return responder(input, calls.length, parsePromptUnits(input.userPrompt));
    },
  };
  return { client, calls };
}

function extractionResponse(
  units: PromptUnit[],
  candidates: unknown[] = [],
): string {
  return JSON.stringify({
    analyzed_context_unit_ids: units.map((unit) => unit.id),
    candidate_units: candidates,
  });
}

function firstLine(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return line ?? text.trim();
}

function candidateFor(
  unit: PromptUnit,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    context_unit_id: unit.id,
    verbatim_quote: firstLine(unit.text),
    prefix_anchor: null,
    suffix_anchor: null,
    justification_text: 'Justificativa sintética para o teste.',
    coding_basis: 'indutivo',
    proposed_code_name: 'Acolhimento',
    proposed_category_name: 'Experiência de cuidado',
    proposed_subcategory_name: null,
    ...overrides,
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

interface GeneratedRow {
  registration_id: string;
  verbatim_text: string;
  start_offset: number;
  end_offset: number;
  created_by: string;
  review_status: string;
  decision_status: string;
  proposed_code_name: string;
  proposed_category_name: string;
  proposed_subcategory_name: string;
  model_name: string;
}

function generatedRows(projectFile: string): GeneratedRow[] {
  return rows<GeneratedRow>(
    projectFile,
    `SELECT ru.id AS registration_id, ru.verbatim_text,
            ru.start_offset, ru.end_offset, ru.created_by,
            ru.review_status, s.decision_status, s.proposed_code_name,
            s.proposed_category_name, s.proposed_subcategory_name, s.model_name
     FROM registration_units ru
     JOIN ai_suggestions s ON s.registration_unit_id = ru.id
     ORDER BY ru.start_offset ASC`,
  );
}

describe('geração de sugestões (pipeline Bardin completo)', () => {
  it('gera 2 sugestões alinhadas e 1 trecho em atenção para E01_SINTETICO', async () => {
    const { project, materialId, units } = await importedProject();
    expect(units).toHaveLength(3);
    const progress: GenerationProgress[] = [];

    const summary = await project.generateSuggestions(
      request(materialId),
      new SimulatorAiClient(),
      (item) => progress.push(item),
    );

    expect(summary).toMatchObject({
      materialExternalCode: 'E01_SINTETICO',
      provider: 'local',
      model: 'modelo-simulado',
      batchSize: 5,
      batches: 1,
      contextsAnalyzed: 3,
      suggestionsCount: 2,
      quarantineCount: 1,
    });
    expect(summary.runId).toBeTruthy();

    expect(progress[0]?.phase).toBe('preparing');
    expect(progress.some((item) => item.phase === 'repair')).toBe(true);
    expect(progress.at(-1)).toMatchObject({
      phase: 'finished',
      contextsAnalyzed: 3,
      suggestionsCount: 2,
      quarantineCount: 1,
    });

    expect(project.getPendingGeneration(materialId)).toEqual({
      suggestions: 2,
      quarantine: 1,
    });
    expect(project.getLastGenerationSummary(materialId)?.runId).toBe(summary.runId);

    const generated = generatedRows(project.filePath);
    expect(generated).toHaveLength(2);
    for (const row of generated) {
      expect(row.created_by).toBe('ia');
      expect(row.review_status).toBe('pendente_ia');
      expect(row.decision_status).toBe('pendente');
      expect(row.model_name).toBe('modelo-simulado');
      expect(row.verbatim_text.length).toBeGreaterThan(0);
    }
    expect(
      generated.map((row) => row.proposed_code_name).sort(),
    ).toEqual(['Acolhimento', 'Continuidade do cuidado']);

    const quarantine = project.listQuarantine(materialId);
    expect(quarantine).toHaveLength(1);
    expect(quarantine[0]).toMatchObject({
      displayId: 'CU-003',
      reason: 'QUARANTINED_PARAPHRASE',
    });
    expect(quarantine[0]?.reasonLabel).toContain('Paráfrase');
    expect(quarantine[0]?.proposedText).toContain('Trecho reformulado');
  });

  it('marca lote concluído no evento correto e avança +1 sem inventar progresso', async () => {
    const { project, materialId } = await importedProject();
    const progress: GenerationProgress[] = [];

    await project.generateSuggestions(
      request(materialId),
      new SimulatorAiClient(),
      (item) => progress.push(item),
    );

    expect(progress[0]).toMatchObject({
      phase: 'preparing',
      batchesCompleted: 0,
      batchCount: 1,
    });
    expect(
      progress
        .filter((item) => item.phase === 'preparing')
        .map((item) => item.batchesCompleted),
    ).toEqual([0]);
    expect(
      progress
        .filter(
          (item) =>
            item.phase === 'batch' && !item.message.includes('concluído'),
        )
        .map((item) => item.batchesCompleted),
    ).toEqual([0]);
    expect(
      progress
        .filter((item) => item.phase === 'repair')
        .map((item) => item.batchesCompleted),
    ).toEqual([0]);
    expect(
      progress
        .filter((item) => item.phase === 'saving')
        .map((item) => item.batchesCompleted),
    ).toEqual([0]);
    expect(
      progress
        .filter(
          (item) => item.phase === 'batch' && item.message.includes('concluído'),
        )
        .map((item) => item.batchesCompleted),
    ).toEqual([1]);
    expect(progress.at(-1)).toMatchObject({
      phase: 'finished',
      batchesCompleted: 1,
      suggestionsCount: 2,
      quarantineCount: 1,
    });
  });

  it('candidate_units vazio conta lote processado sem inventar sugestão', async () => {
    const { project, materialId } = await importedProject();
    const progress: GenerationProgress[] = [];
    const { client } = scripted((_input, _call, units) =>
      extractionResponse(units, []),
    );

    const summary = await project.generateSuggestions(
      request(materialId, { batchSize: 1 }),
      client,
      (item) => progress.push(item),
    );

    expect(summary).toMatchObject({
      batches: 3,
      contextsAnalyzed: 3,
      suggestionsCount: 0,
      quarantineCount: 0,
    });
    expect(summary.batches).toBe(3);
    expect(
      progress
        .filter(
          (item) => item.phase === 'batch' && item.message.includes('concluído'),
        )
        .map((item) => item.batchesCompleted),
    ).toEqual([1, 2, 3]);
    expect(progress.at(-1)).toMatchObject({
      phase: 'finished',
      batchesCompleted: 3,
      contextsAnalyzed: 3,
      suggestionsCount: 0,
      quarantineCount: 0,
    });
  });

  it('resposta inválida vai para quarentena sem inflar sugestões', async () => {
    const { project, materialId } = await importedProject();
    const progress: GenerationProgress[] = [];
    const { client } = scripted(() => 'resposta inventada fora do contrato');

    const summary = await project.generateSuggestions(
      request(materialId, { batchSize: 1 }),
      client,
      (item) => progress.push(item),
    );

    expect(summary).toMatchObject({
      batches: 3,
      contextsAnalyzed: 0,
      suggestionsCount: 0,
      quarantineCount: 3,
    });
    expect(summary.suggestionsCount).toBe(0);
    expect(summary.quarantineCount).toBe(3);
    expect(
      progress
        .filter(
          (item) => item.phase === 'batch' && item.message.includes('concluído'),
        )
        .map((item) => item.batchesCompleted),
    ).toEqual([1, 2, 3]);
    expect(progress.at(-1)).toMatchObject({
      phase: 'finished',
      batchesCompleted: 3,
      suggestionsCount: 0,
      quarantineCount: 3,
    });
  });

  it('grava a ocorrência correta quando a citação repetida tem âncoras', async () => {
    const repeatedContent =
      'repete aqui.\nOutra frase sintética.\nrepete aqui.\nE05_SINTETICO\n';
    const { project, materialId, units, materialText } = await importedProject(
      repeatedContent,
      'E05_SINTETICO',
    );
    expect(units).toHaveLength(1);
    const first = materialText.indexOf('repete aqui.');
    const second = materialText.indexOf('repete aqui.', first + 1);
    expect(second).toBeGreaterThan(first);
    const { client } = scripted((_input, _call, promptUnits) =>
      extractionResponse(promptUnits, [
        candidateFor(promptUnits[0]!, {
          verbatim_quote: 'repete aqui.',
          prefix_anchor: 'Outra frase sintética.\n',
          suffix_anchor: '\nE05_SINTETICO',
        }),
      ]),
    );

    const summary = await project.generateSuggestions(
      request(materialId),
      client,
    );

    expect(summary).toMatchObject({ suggestionsCount: 1, quarantineCount: 0 });
    const generated = generatedRows(project.filePath);
    expect(generated).toHaveLength(1);
    expect(generated[0]?.verbatim_text).toBe('repete aqui.');
    expect(generated[0]?.start_offset).toBe(second);
    expect(generated[0]?.end_offset).toBe(second + 'repete aqui.'.length);
  });

  it('mantém citação repetida sem âncoras suficientes em quarentena', async () => {
    const repeatedContent =
      'repete aqui.\nOutra frase sintética.\nrepete aqui.\nE05_SINTETICO\n';
    const { project, materialId } = await importedProject(
      repeatedContent,
      'E05_SINTETICO',
    );
    const { client } = scripted((_input, _call, promptUnits) =>
      extractionResponse(promptUnits, [
        candidateFor(promptUnits[0]!, { verbatim_quote: 'repete aqui.' }),
      ]),
    );

    const summary = await project.generateSuggestions(
      request(materialId),
      client,
    );

    expect(summary).toMatchObject({ suggestionsCount: 0, quarantineCount: 1 });
    const quarantine = project.listQuarantine(materialId);
    expect(quarantine[0]?.reason).toBe('QUARANTINED_AMBIGUOUS');
  });

  it('aceita candidate_units vazio como resposta válida, sem quarentena', async () => {
    const { project, materialId } = await importedProject();
    const { client, calls } = scripted((_input, _call, units) =>
      extractionResponse(units, []),
    );

    const summary = await project.generateSuggestions(
      request(materialId),
      client,
    );

    expect(calls).toHaveLength(1);
    expect(summary).toMatchObject({
      contextsAnalyzed: 3,
      suggestionsCount: 0,
      quarantineCount: 0,
      batches: 1,
    });
    expect(project.getPendingGeneration(materialId)).toEqual({
      suggestions: 0,
      quarantine: 0,
    });
    expect(project.listQuarantine(materialId)).toHaveLength(0);
    expect(generatedRows(project.filePath)).toHaveLength(0);
  });

  it('faz apenas um reparo quando a primeira resposta não segue o contrato', async () => {
    const { project, materialId } = await importedProject();
    const { client, calls } = scripted((_input, call, units) =>
      call === 1 ? 'esta resposta não é JSON' : extractionResponse(units, []),
    );

    const summary = await project.generateSuggestions(
      request(materialId),
      client,
    );

    expect(calls).toHaveLength(2);
    expect(calls[1]?.userPrompt).toContain('<reparo_');
    expect(summary).toMatchObject({
      contextsAnalyzed: 3,
      suggestionsCount: 0,
      quarantineCount: 0,
    });
    expect(project.listQuarantine(materialId)).toHaveLength(0);
  });

  it('recupera uma paráfrase por meio do reparo e grava a citação literal', async () => {
    const { project, materialId, units } = await importedProject();
    const { client, calls } = scripted((_input, call, units) => {
      if (call === 2) {
        return extractionResponse(units, [candidateFor(units[0]!)]);
      }
      return extractionResponse(units, [
        candidateFor(units[0]!, {
          verbatim_quote:
            'Trecho reformulado pela IA que não aparece literalmente no material.',
        }),
      ]);
    });

    const summary = await project.generateSuggestions(
      request(materialId),
      client,
    );

    expect(calls).toHaveLength(2);
    expect(summary).toMatchObject({ suggestionsCount: 1, quarantineCount: 0 });
    const generated = generatedRows(project.filePath);
    expect(generated).toHaveLength(1);
    expect(generated[0]?.verbatim_text).toBe(firstLine(units[0]!.excerptText));
  });

  it('mantém a Unidade em quarentena quando o reparo também falha', async () => {
    const { project, materialId } = await importedProject();
    const { client, calls } = scripted(() => 'resposta ainda fora do contrato');

    const summary = await project.generateSuggestions(
      request(materialId),
      client,
    );

    expect(calls).toHaveLength(2);
    expect(summary).toMatchObject({
      contextsAnalyzed: 0,
      suggestionsCount: 0,
      quarantineCount: 3,
    });
    const quarantine = project.listQuarantine(materialId);
    expect(quarantine).toHaveLength(3);
    expect(
      quarantine.every((entry) => entry.reason === 'INVALID_RESPONSE'),
    ).toBe(true);
    expect(quarantine[0]?.reasonLabel).toContain('Resposta inválida');
  });

  it('conta apenas contextos confirmados quando faltam ids no lote', async () => {
    const { project, materialId } = await importedProject();
    const { client } = scripted((_input, _call, units) =>
      extractionResponse(units.slice(0, -1), []),
    );

    const summary = await project.generateSuggestions(
      request(materialId),
      client,
    );

    expect(summary).toMatchObject({
      contextsAnalyzed: 2,
      suggestionsCount: 0,
      quarantineCount: 3,
    });
  });

  it('mantém resposta inventada longa em quarentena como JSON válido', async () => {
    const { project, materialId } = await importedProject();
    const longInvalidResponse = `"${'resposta inventada com aspas\n'.repeat(300)}`;
    expect(longInvalidResponse.length).toBeGreaterThan(6000);
    const { client, calls } = scripted(() => longInvalidResponse);

    const summary = await project.generateSuggestions(
      request(materialId),
      client,
    );

    expect(calls).toHaveLength(2);
    expect(summary).toMatchObject({
      batches: 1,
      contextsAnalyzed: 0,
      suggestionsCount: 0,
      quarantineCount: 3,
    });
    const quarantine = project.listQuarantine(materialId);
    expect(quarantine).toHaveLength(3);
    expect(quarantine.every((entry) => entry.reason === 'INVALID_RESPONSE')).toBe(
      true,
    );
    expect(quarantine.every((entry) => entry.proposedText.length > 0)).toBe(true);
    const runs = rows<{ status: string }>(
      project.filePath,
      'SELECT status FROM generation_runs',
    );
    expect(runs).toEqual([{ status: 'concluida' }]);
  });

  it('separa um candidato com campo extra em quarentena e mantém os válidos', async () => {
    const { project, materialId } = await importedProject();
    const { client, calls } = scripted((_input, _call, units) =>
      extractionResponse(
        units,
        units.map((unit, index) =>
          index === 0
            ? candidateFor(unit, { confidence: 0.93 })
            : candidateFor(unit),
        ),
      ),
    );

    const summary = await project.generateSuggestions(
      request(materialId),
      client,
    );

    expect(calls).toHaveLength(2);
    expect(summary).toMatchObject({ suggestionsCount: 2, quarantineCount: 1 });
    expect(generatedRows(project.filePath)).toHaveLength(2);
    const quarantine = project.listQuarantine(materialId);
    expect(quarantine).toHaveLength(1);
    expect(quarantine[0]).toMatchObject({
      displayId: 'CU-001',
      reason: 'EXTRA_FIELDS',
    });
    expect(quarantine[0]?.reasonLabel).toContain('percentual de certeza');
  });

  it('não grava Subcategoria quando a Categoria proposta é nula', async () => {
    const { project, materialId } = await importedProject();
    const { client } = scripted((_input, _call, units) =>
      extractionResponse(units, [
        candidateFor(units[0]!, {
          proposed_category_name: null,
          proposed_subcategory_name: 'Subcategoria indevida',
        }),
      ]),
    );

    const summary = await project.generateSuggestions(
      request(materialId),
      client,
    );

    expect(summary).toMatchObject({ suggestionsCount: 1, quarantineCount: 0 });
    const generated = generatedRows(project.filePath);
    expect(generated).toHaveLength(1);
    expect(generated[0]?.proposed_category_name).toBe('');
    expect(generated[0]?.proposed_subcategory_name).toBe('');
  });

  it('substitui apenas pendentes ao gerar novamente e preserva itens validados', async () => {
    const { project, materialId } = await importedProject();
    const first = await project.generateSuggestions(
      request(materialId),
      new SimulatorAiClient(),
    );
    expect(first).toMatchObject({ suggestionsCount: 2, quarantineCount: 1 });

    const accepted = generatedRows(project.filePath)[0]!;
    runSql(
      project.filePath,
      `UPDATE ai_suggestions
       SET decision_status = 'aceita',
           decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE registration_unit_id = ?`,
      accepted.registration_id,
    );
    runSql(
      project.filePath,
      `UPDATE registration_units SET review_status = 'validada' WHERE id = ?`,
      accepted.registration_id,
    );
    expect(project.getPendingGeneration(materialId)).toEqual({
      suggestions: 1,
      quarantine: 1,
    });

    await expect(
      project.generateSuggestions(request(materialId), new SimulatorAiClient()),
    ).rejects.toThrow(/substituir/i);

    const second = await project.generateSuggestions(
      request(materialId, { replacePending: true }),
      new SimulatorAiClient(),
    );

    expect(second).toMatchObject({ suggestionsCount: 2, quarantineCount: 1 });
    const allSuggestions = rows<{ decision_status: string }>(
      project.filePath,
      'SELECT decision_status FROM ai_suggestions',
    );
    expect(allSuggestions).toHaveLength(3);
    expect(
      allSuggestions.filter((row) => row.decision_status === 'aceita'),
    ).toHaveLength(1);

    const acceptedStillThere = rows<{ review_status: string }>(
      project.filePath,
      'SELECT review_status FROM registration_units WHERE id = ?',
      accepted.registration_id,
    );
    expect(acceptedStillThere).toEqual([{ review_status: 'validada' }]);
    expect(project.getPendingGeneration(materialId)).toEqual({
      suggestions: 2,
      quarantine: 1,
    });
    expect(
      rows<{ n: number }>(project.filePath, 'SELECT COUNT(*) AS n FROM generation_runs')[0]
        ?.n,
    ).toBe(2);
  });

  it('rejeita lote fora de 1 a 5 e aceita lotes unitários', async () => {
    const { project, materialId } = await importedProject();

    await expect(
      project.generateSuggestions(
        request(materialId, { batchSize: 0 }),
        new SimulatorAiClient(),
      ),
    ).rejects.toThrow(/1 a 5/i);
    await expect(
      project.generateSuggestions(
        request(materialId, { batchSize: 6 }),
        new SimulatorAiClient(),
      ),
    ).rejects.toThrow(/1 a 5/i);
    expect(
      rows<{ n: number }>(project.filePath, 'SELECT COUNT(*) AS n FROM generation_runs')[0]
        ?.n,
    ).toBe(0);

    const summary = await project.generateSuggestions(
      request(materialId, { batchSize: 1 }),
      new SimulatorAiClient(),
    );
    expect(summary).toMatchObject({
      batchSize: 1,
      batches: 3,
      contextsAnalyzed: 3,
      suggestionsCount: 3,
      quarantineCount: 0,
    });
    expect(generatedRows(project.filePath)).toHaveLength(3);
  });
});
