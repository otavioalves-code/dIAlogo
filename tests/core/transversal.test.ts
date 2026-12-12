import { afterEach, describe, expect, it } from 'vitest';
import { SimulatorAiClient, parsePromptUnits } from '../../src/core/ai-simulator';
import { DialogoProject } from '../../src/core/project';
import { countCodePoints, sliceCodePoints } from '../../src/core/text-offsets';
import type {
  AiClient,
  ContextUnitView,
  GenerateSuggestionsRequest,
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

const opened: DialogoProject[] = [];
const directories: string[] = [];

afterEach(() => {
  cleanupTestState(opened, directories);
});

async function setupProjectWithQuarantine(): Promise<{
  project: DialogoProject;
  materialId: string;
  units: ContextUnitView[];
  materialText: string;
}> {
  const directory = tempDir();
  directories.push(directory);
  const project = createSyntheticProject(directory, opened, {
    researchObjective: 'Investigar o acolhimento em entrevista sintética.',
    methodologyNotes: 'Análise de Conteúdo segundo Bardin.',
  });
  const materialPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);
  const material = await project.importMaterial({
    filePath: materialPath,
    externalCode: 'E01_SINTETICO',
  });
  const request: GenerateSuggestionsRequest = {
    materialId: material.id,
    provider: 'local',
    model: 'modelo-simulado',
    baseUrl: 'http://localhost:11434/v1',
    apiKey: '',
    batchSize: 5,
    replacePending: false,
  };
  const summary = await project.generateSuggestions(
    request,
    new SimulatorAiClient(),
  );
  expect(summary.suggestionsCount).toBe(2);
  expect(summary.quarantineCount).toBe(1);

  return {
    project,
    materialId: material.id,
    units: project.listContextUnits(material.id),
    materialText: readMaterialContent(project.filePath, 'E01_SINTETICO'),
  };
}

function paraphraseClient(): AiClient {
  return {
    async complete(input) {
      const units = parsePromptUnits(input.userPrompt);
      const target = units[units.length - 1]!;
      return JSON.stringify({
        analyzed_context_unit_ids: units.map((unit) => unit.id),
        candidate_units: [
          {
            context_unit_id: target.id,
            verbatim_quote: 'Paráfrase sintética que não existe literalmente no texto.',
            prefix_anchor: null,
            suffix_anchor: null,
            justification_text: 'Justificativa sintética para teste de quarentena.',
            coding_basis: 'indutivo',
            proposed_code_name: 'Vínculo terapêutico',
            proposed_category_name: 'Organização do cuidado',
            proposed_subcategory_name: null,
          },
        ],
      });
    },
  };
}

function queryAll<T>(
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

describe('telas transversais: Bandeja de Atenção e Trilha de Auditoria (Issue #13)', () => {
  it('lista itens em quarentena com comparação lado a lado, motivo e data/hora', async () => {
    const { project, materialId, units } = await setupProjectWithQuarantine();

    const byMaterial = project.listQuarantine(materialId);
    const acrossProject = project.listQuarantine();
    expect(byMaterial).toHaveLength(1);
    expect(acrossProject).toEqual(byMaterial);

    const entry = byMaterial[0]!;
    const cu3 = units[2]!;
    expect(entry.materialId).toBe(materialId);
    expect(entry.materialExternalCode).toBe('E01_SINTETICO');
    expect(entry.contextUnitId).toBe(cu3.id);
    expect(entry.displayId).toBe('CU-003');
    expect(entry.contextUnitStartOffset).toBe(cu3.startOffset);
    expect(entry.contextUnitEndOffset).toBe(cu3.endOffset);
    expect(entry.proposedText.length).toBeGreaterThan(0);
    expect(entry.originalText).toBe(cu3.excerptText);
    expect(entry.reason).toBe('QUARANTINED_PARAPHRASE');
    expect(entry.reasonLabel).toContain('Paráfrase');
    expect(entry.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(entry.outcome).toBe('pendente');
    expect(entry.resolvedAt).toBeNull();

    // Item pendente em quarentena nunca aparece na fila de validação nem em unit_codes.
    const queue = project.getValidationQueue(materialId);
    expect(queue.units.some((unit) => unit.id === cu3.id)).toBe(false);
    expect(queryAll(project.filePath, 'SELECT * FROM unit_codes')).toHaveLength(0);
  });

  it('bloqueia ajuste manual fora dos limites da Unidade de Contexto sem gravar nada', async () => {
    const { project, materialId, units } = await setupProjectWithQuarantine();
    const entry = project.listQuarantine(materialId)[0]!;
    const cu1 = units[0]!;
    const cu3 = units[2]!;

    // Recorte dentro da CU-001 (fora da CU-003)
    expect(() =>
      project.adjustQuarantine({
        quarantineId: entry.id,
        codeName: 'Continuidade do cuidado',
        categoryName: 'Organização do cuidado',
        subcategoryName: '',
        startOffset: cu1.startOffset,
        endOffset: cu1.startOffset + 10,
      }),
    ).toThrow(/ultrapassa os limites da Unidade de Contexto/i);

    // Recorte atravessando da CU-002 para a CU-003
    expect(() =>
      project.adjustQuarantine({
        quarantineId: entry.id,
        codeName: 'Continuidade do cuidado',
        categoryName: 'Organização do cuidado',
        subcategoryName: '',
        startOffset: cu3.startOffset - 5,
        endOffset: cu3.startOffset + 10,
      }),
    ).toThrow(/ultrapassa os limites da Unidade de Contexto/i);

    // Recorte após o fim do material
    expect(() =>
      project.adjustQuarantine({
        quarantineId: entry.id,
        codeName: 'Continuidade do cuidado',
        categoryName: 'Organização do cuidado',
        subcategoryName: '',
        startOffset: cu3.startOffset,
        endOffset: cu3.endOffset + 50,
      }),
    ).toThrow(/ultrapassa os limites da Unidade de Contexto/i);

    // Continua pendente, sem registration_unit manual nem vínculo em unit_codes nem auditoria.
    expect(project.listQuarantine(materialId)).toHaveLength(1);
    expect(
      queryAll(
        project.filePath,
        `SELECT id FROM registration_units WHERE created_by = 'pesquisador'`,
      ),
    ).toHaveLength(0);
    expect(queryAll(project.filePath, 'SELECT * FROM unit_codes')).toHaveLength(0);
    expect(project.listAuditTrail()).toHaveLength(0);
  });

  it('consolida ajuste manual válido como Unidade de Registro validada com Código e auditoria', async () => {
    const { project, materialId, units, materialText } =
      await setupProjectWithQuarantine();
    const entry = project.listQuarantine(materialId)[0]!;
    const cu3 = units[2]!;

    const phrase = 'Notei continuidade no cuidado.';
    const relIndex = cu3.excerptText.indexOf(phrase);
    expect(relIndex).toBeGreaterThanOrEqual(0);
    const startOffset =
      cu3.startOffset + countCodePoints(cu3.excerptText.slice(0, relIndex));
    const endOffset = startOffset + countCodePoints(phrase);

    const adjusted = project.adjustQuarantine({
      quarantineId: entry.id,
      codeName: 'Continuidade do cuidado',
      categoryName: 'Organização do cuidado',
      subcategoryName: 'Acompanhamento',
      startOffset,
      endOffset,
    });

    expect(adjusted.outcome).toBe('ajustada');
    expect(adjusted.verbatimText).toBe(phrase);
    expect(sliceCodePoints(materialText, startOffset, endOffset)).toBe(phrase);

    // Sai dos pendentes, mas permanece no histórico completo.
    expect(project.listQuarantine(materialId, false)).toHaveLength(0);
    const history = project.listQuarantine(materialId, true);
    expect(history).toHaveLength(1);
    expect(history[0]!.outcome).toBe('ajustada');
    expect(history[0]!.resolvedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // Confere persistência real no SQLite.
    const regUnits = queryAll<{
      id: string;
      context_unit_id: string;
      start_offset: number;
      end_offset: number;
      verbatim_text: string;
      created_by: string;
      review_status: string;
    }>(
      project.filePath,
      `SELECT id, context_unit_id, start_offset, end_offset, verbatim_text,
              created_by, review_status
       FROM registration_units WHERE id = ?`,
      adjusted.registrationUnitId,
    );
    expect(regUnits).toEqual([
      {
        id: adjusted.registrationUnitId,
        context_unit_id: cu3.id,
        start_offset: startOffset,
        end_offset: endOffset,
        verbatim_text: phrase,
        created_by: 'pesquisador',
        review_status: 'validada',
      },
    ]);

    const links = queryAll<{
      registration_unit_id: string;
      code_id: string;
      validation_source: string;
      source_suggestion_id: string | null;
    }>(
      project.filePath,
      `SELECT registration_unit_id, code_id, validation_source, source_suggestion_id
       FROM unit_codes WHERE registration_unit_id = ?`,
      adjusted.registrationUnitId,
    );
    expect(links).toEqual([
      {
        registration_unit_id: adjusted.registrationUnitId,
        code_id: adjusted.codeId,
        validation_source: 'manual_pesquisador',
        source_suggestion_id: null,
      },
    ]);

    // Não permite ajustar novamente um item já resolvido.
    expect(() =>
      project.adjustQuarantine({
        quarantineId: entry.id,
        codeName: 'Outro código',
        categoryName: '',
        subcategoryName: '',
        startOffset,
        endOffset,
      }),
    ).toThrow(/já foi resolvido/i);

    // Registrado na Trilha de Auditoria.
    const audit = project.listAuditTrail();
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actionType).toBe('criar_manual');
    expect(audit[0]!.actionLabel).toContain('Bandeja de Atenção');
    expect(audit[0]!.afterSummary).toContain('Continuidade do cuidado');
    expect(audit[0]!.afterSummary).toContain('Organização do cuidado > Acompanhamento');
  });

  it('descarta sugestão da quarentena mantendo histórico intacto e sem entrar em unit_codes ou categorias', async () => {
    const { project, materialId } = await setupProjectWithQuarantine();
    const entry = project.listQuarantine(materialId)[0]!;

    const discarded = project.discardQuarantine(entry.id);
    expect(discarded.outcome).toBe('descartada');
    expect(discarded.resolvedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // Sai da lista pendente, mas segue preservada no banco e no histórico.
    expect(project.listQuarantine(materialId, false)).toHaveLength(0);
    const history = project.listQuarantine(materialId, true);
    expect(history).toHaveLength(1);
    expect(history[0]!.outcome).toBe('descartada');

    // Nunca cria Unidade de Registro, vínculo, Código ou Categoria.
    expect(
      queryAll(
        project.filePath,
        `SELECT id FROM registration_units WHERE created_by = 'pesquisador'`,
      ),
    ).toHaveLength(0);
    expect(queryAll(project.filePath, 'SELECT * FROM unit_codes')).toHaveLength(0);
    expect(queryAll(project.filePath, 'SELECT * FROM codes')).toHaveLength(0);
    expect(queryAll(project.filePath, 'SELECT * FROM categories')).toHaveLength(0);

    // Registrado na Trilha de Auditoria.
    const audit = project.listAuditTrail();
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actionType).toBe('rejeitar_sugestao');
    expect(audit[0]!.actionLabel).toContain('Descarte na Bandeja de Atenção');
    expect(audit[0]!.beforeSummary).toContain('desfecho: pendente');
    expect(audit[0]!.afterSummary).toContain('desfecho: descartada');
  });

  it('apresenta a Trilha de Auditoria em ordem cronológica reunindo fila guiada, ajuste e descarte da quarentena', async () => {
    const { project, materialId, units } = await setupProjectWithQuarantine();

    // 1) Aceita primeira sugestão da fila guiada
    const queue = project.getValidationQueue(materialId);
    const firstSuggestion = queue.units[0]!.suggestions[0]!;
    const secondSuggestion = queue.units[1]!.suggestions[0]!;
    project.acceptSuggestion(firstSuggestion.suggestionId);

    // 2) Rejeita segunda sugestão da fila guiada
    project.rejectSuggestion(secondSuggestion.suggestionId);

    // 3) Ajusta manualmente o item em quarentena do material E01
    const q1 = project.listQuarantine(materialId)[0]!;
    const cu3 = units[2]!;
    const phrase = 'Notei continuidade no cuidado.';
    const startOffset =
      cu3.startOffset +
      countCodePoints(cu3.excerptText.slice(0, cu3.excerptText.indexOf(phrase)));
    const endOffset = startOffset + countCodePoints(phrase);
    project.adjustQuarantine({
      quarantineId: q1.id,
      codeName: 'Continuidade do cuidado',
      categoryName: 'Organização do cuidado',
      subcategoryName: '',
      startOffset,
      endOffset,
    });

    // 4) Importa segundo material sintético com uma paráfrase e descarta na Bandeja
    const directory = tempDir();
    directories.push(directory);
    const secondPath = writeTxt(directory, 'entrevista-2.txt', SYNTHETIC_TXT);
    const secondMaterial = await project.importMaterial({
      filePath: secondPath,
      externalCode: 'E02_SINTETICO',
    });
    await project.generateSuggestions(
      {
        materialId: secondMaterial.id,
        provider: 'local',
        model: 'modelo-teste',
        baseUrl: 'http://localhost:11434/v1',
        apiKey: '',
        batchSize: 5,
        replacePending: false,
      },
      paraphraseClient(),
    );
    const q2 = project.listQuarantine(secondMaterial.id)[0]!;
    project.discardQuarantine(q2.id);

    // Consulta a Trilha de Auditoria completa em ordem cronológica.
    const trail = project.listAuditTrail();
    expect(trail).toHaveLength(4);
    expect(trail.map((entry) => entry.actionType)).toEqual([
      'aceitar_sugestao',
      'rejeitar_sugestao',
      'criar_manual',
      'rejeitar_sugestao',
    ]);
    expect(trail[0]!.actionLabel).toBe('Sugestão aceita');
    expect(trail[1]!.actionLabel).toBe('Sugestão rejeitada');
    expect(trail[2]!.actionLabel).toBe('Ajuste manual na Bandeja de Atenção');
    expect(trail[3]!.actionLabel).toBe('Descarte na Bandeja de Atenção');

    for (let index = 1; index < trail.length; index += 1) {
      expect(trail[index]!.createdAt >= trail[index - 1]!.createdAt).toBe(true);
    }
  });
});
