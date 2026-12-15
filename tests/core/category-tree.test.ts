import { afterEach, describe, expect, it } from 'vitest';
import { parsePromptUnits } from '../../src/core/ai-simulator';
import { DialogoProject } from '../../src/core/project';
import { CATEGORY_PALETTE } from '../../src/core/validation';
import { sliceCodePoints } from '../../src/core/text-offsets';
import type {
  AiClient,
  AiCompletionRequest,
  CategoryTreeNodeView,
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

async function importedProject(): Promise<{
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
  const materialPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);
  const material = await project.importMaterial({
    filePath: materialPath,
    externalCode: 'E01_SINTETICO',
  });
  return {
    project,
    materialId: material.id,
    units: project.listContextUnits(material.id),
    materialText: readMaterialContent(project.filePath, 'E01_SINTETICO'),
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

function scriptedClient(
  spec: (unit: PromptUnit, callIndex: number) => CandidateSpec,
): AiClient {
  const calls: AiCompletionRequest[] = [];
  return {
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
            justification_text: `Justificativa sintética ${callIndex + position + 1}.`,
            coding_basis: 'indutivo',
            proposed_code_name: candidate.codeName,
            proposed_category_name: candidate.categoryName,
            proposed_subcategory_name: candidate.subcategoryName ?? null,
          };
        }),
      });
    },
  };
}

async function generate(
  project: DialogoProject,
  materialId: string,
  spec: (unit: PromptUnit, callIndex: number) => CandidateSpec,
): Promise<void> {
  const summary = await project.generateSuggestions(
    request(materialId),
    scriptedClient(spec),
  );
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

function twoSubcategorySpec(
  _unit: PromptUnit,
  callIndex: number,
): CandidateSpec {
  return callIndex % 2 === 0
    ? {
        codeName: 'Acolhimento',
        categoryName: 'Experiência de cuidado',
        subcategoryName: 'Recepção',
      }
    : {
        codeName: 'Continuidade do cuidado',
        categoryName: 'Organização do cuidado',
        subcategoryName: 'Continuidade',
      };
}

function acceptAll(project: DialogoProject, materialId: string): void {
  const queue = project.getValidationQueue(materialId);
  for (const unit of queue.units) {
    for (const suggestion of unit.suggestions) {
      if (suggestion.reviewStatus === 'pendente_ia') {
        project.acceptSuggestion(suggestion.suggestionId);
      }
    }
  }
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

function legendColor(
  project: DialogoProject,
  materialId: string,
  categoryName: string,
): string {
  const entry = project
    .getValidationQueue(materialId)
    .legend.find((item) => item.categoryName === categoryName);
  expect(entry).toBeDefined();
  return entry!.colorHex.toUpperCase();
}

function walk(nodes: CategoryTreeNodeView[]): CategoryTreeNodeView[] {
  return nodes.flatMap((node) => [node, ...walk(node.children)]);
}

function findNode(
  project: DialogoProject,
  nodeId: string,
): CategoryTreeNodeView | null {
  const tree = project.getCategoryTree();
  return (
    walk([...tree.categories, ...tree.uncategorizedCodes]).find(
      (node) => node.id === nodeId,
    ) ?? null
  );
}

describe('árvore de categorias (etapa 6)', () => {
  it('monta Categoria > Subcategoria > Código e conta só unidades validadas', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, defaultSpec);

    const queue = project.getValidationQueue(materialId);
    project.acceptSuggestion(queue.units[0]!.suggestions[0]!.suggestionId);
    project.acceptSuggestion(queue.units[2]!.suggestions[0]!.suggestionId);

    const tree = project.getCategoryTree();
    expect(tree.totalValidated).toBe(2);
    expect(tree.categories).toHaveLength(1);
    expect(tree.uncategorizedCodes).toEqual([]);

    const experience = tree.categories.find(
      (category) => category.name === 'Experiência de cuidado',
    )!;
    expect(experience.kind).toBe('category');
    expect(experience.validatedCount).toBe(2);

    const reception = experience.children.find(
      (child) => child.kind === 'subcategory',
    )!;
    expect(reception.name).toBe('Recepção');
    expect(reception.parentId).toBe(experience.id);
    expect(reception.validatedCount).toBe(2);

    const code = reception.children.find((child) => child.kind === 'code')!;
    expect(code.name).toBe('Acolhimento');
    expect(code.categoryId).toBe(reception.id);
    expect(code.validatedCount).toBe(2);

    // Nenhum nó pode ter Código como pai: a árvore tem no máximo dois níveis.
    expect(walk(tree.categories).every((node) => node.kind !== 'code' || node.children.length === 0)).toBe(true);

    acceptAll(project, materialId);
    const after = project.getCategoryTree();
    expect(after.totalValidated).toBe(3);
    expect(after.categories).toHaveLength(2);
    expect(
      after.categories.find((category) => category.name === 'Experiência de cuidado')
        ?.validatedCount,
    ).toBe(2);
    expect(
      after.categories.find((category) => category.name === 'Organização do cuidado')
        ?.validatedCount,
    ).toBe(1);
  });

  it('lista trechos literais, a Unidade de Contexto de origem e o Material', async () => {
    const { project, materialId, materialText } = await importedProject();
    await generate(project, materialId, defaultSpec);
    acceptAll(project, materialId);

    const tree = project.getCategoryTree();
    const experience = tree.categories.find(
      (category) => category.name === 'Experiência de cuidado',
    )!;
    const detail = project.getCategoryNodeEvidence(experience.id);
    expect(detail.kind).toBe('category');
    expect(detail.validatedCount).toBe(2);
    expect(detail.evidence).toHaveLength(2);

    for (const evidence of detail.evidence) {
      expect(evidence.materialExternalCode).toBe('E01_SINTETICO');
      expect(evidence.contextUnitDisplayId).toMatch(/^CU-\d{3}$/);
      expect(evidence.contextUnitExcerpt.length).toBeGreaterThan(0);
      expect(evidence.verbatimText.length).toBeGreaterThan(0);
      expect(
        sliceCodePoints(
          materialText,
          evidence.startOffset,
          evidence.endOffset,
        ),
      ).toBe(evidence.verbatimText);
      expect(evidence.codeName).toBe('Acolhimento');
    }

    const code = walk(tree.categories).find(
      (node) => node.kind === 'code' && node.name === 'Acolhimento',
    )!;
    const codeDetail = project.getCategoryNodeEvidence(code.id);
    expect(codeDetail.kind).toBe('code');
    expect(codeDetail.evidence).toHaveLength(2);
    expect(codeDetail.evidence.map((item) => item.codeId)).toEqual([
      code.id,
      code.id,
    ]);

    const reception = experience.children.find(
      (child) => child.kind === 'subcategory',
    )!;
    const receptionDetail = project.getCategoryNodeEvidence(reception.id);
    expect(receptionDetail.kind).toBe('subcategory');
    expect(receptionDetail.validatedCount).toBe(2);
    expect(receptionDetail.evidence).toHaveLength(2);

    expect(() => project.getCategoryNodeEvidence('no-such-node')).toThrow(
      /não encontrado/i,
    );
  });

  it('move Códigos e Subcategorias sem criar ciclo nem terceiro nível', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, twoSubcategorySpec);
    acceptAll(project, materialId);

    let tree = project.getCategoryTree();
    const experience = tree.categories.find(
      (category) => category.name === 'Experiência de cuidado',
    )!;
    const organization = tree.categories.find(
      (category) => category.name === 'Organização do cuidado',
    )!;
    const reception = experience.children.find(
      (child) => child.kind === 'subcategory',
    )!;
    const code = reception.children.find((child) => child.kind === 'code')!;
    const continuity = organization.children.find(
      (child) => child.kind === 'subcategory',
    )!;
    expect(continuity.name).toBe('Continuidade');

    tree = project.moveCategoryNode({
      nodeType: 'code',
      nodeId: code.id,
      targetCategoryId: organization.id,
    });
    expect(
      findNode(project, code.id)?.categoryId,
    ).toBe(organization.id);
    expect(
      tree.categories.find((category) => category.id === organization.id)
        ?.validatedCount,
    ).toBe(3);
    expect(
      tree.categories.find((category) => category.id === experience.id)
        ?.validatedCount,
    ).toBe(0);
    expect(project.getCategoryNodeEvidence(code.id).evidence).toHaveLength(2);

    const moveAudit = rows<{
      before_state_json: string;
      after_state_json: string;
    }>(
      project.filePath,
      `SELECT before_state_json, after_state_json
       FROM researcher_decisions_log WHERE action_type = 'reagrupar'`,
    );
    expect(moveAudit).toHaveLength(1);
    expect(JSON.parse(moveAudit[0]!.before_state_json)).toMatchObject({
      codigo_id: code.id,
      categoria_caminho: 'Experiência de cuidado > Recepção',
    });
    expect(JSON.parse(moveAudit[0]!.after_state_json)).toMatchObject({
      codigo_id: code.id,
      categoria_caminho: 'Organização do cuidado',
    });

    tree = project.moveCategoryNode({
      nodeType: 'category',
      nodeId: reception.id,
      targetCategoryId: organization.id,
    });
    expect(
      tree.categories.find((category) => category.id === organization.id)
        ?.children.some(
          (child) => child.id === reception.id && child.kind === 'subcategory',
        ),
    ).toBe(true);
    expect(
      tree.categories.find((category) => category.id === experience.id)
        ?.children,
    ).toEqual([]);

    expect(() =>
      project.moveCategoryNode({
        nodeType: 'code',
        nodeId: code.id,
        targetCategoryId: 'no-such-category',
      }),
    ).toThrow(/não encontrada/i);

    expect(() =>
      project.moveCategoryNode({
        nodeType: 'category',
        nodeId: organization.id,
        targetCategoryId: experience.id,
      }),
    ).toThrow(/Categoria principal não pode ser movida/i);

    expect(() =>
      project.moveCategoryNode({
        nodeType: 'category',
        nodeId: reception.id,
        targetCategoryId: code.id,
      }),
    ).toThrow(/não encontrada/i);

    expect(() =>
      project.moveCategoryNode({
        nodeType: 'category',
        nodeId: reception.id,
        targetCategoryId: reception.id,
      }),
    ).toThrow(/Categoria principal/i);

    // Uma Subcategoria também não pode ser movida para outra Subcategoria.
    expect(() =>
      project.moveCategoryNode({
        nodeType: 'category',
        nodeId: reception.id,
        targetCategoryId: continuity.id,
      }),
    ).toThrow(/Categoria principal/i);

    // A Subcategoria continua no segundo nível e nenhum Código ganhou filhos.
    tree = project.getCategoryTree();
    const levels = rows<{ level: number; parent_id: string | null }>(
      project.filePath,
      'SELECT level, parent_id FROM categories ORDER BY level ASC',
    );
    expect(levels.every((row) => row.level === 1 || row.level === 2)).toBe(true);
    expect(
      levels
        .filter((row) => row.level === 2)
        .every((row) => row.parent_id !== null),
    ).toBe(true);
    expect(
      walk(tree.categories).every(
        (node) => node.kind !== 'code' || node.children.length === 0,
      ),
    ).toBe(true);

    tree = project.moveCategoryNode({
      nodeType: 'code',
      nodeId: code.id,
      targetCategoryId: null,
    });
    expect(tree.uncategorizedCodes.map((node) => node.id)).toEqual([code.id]);
    expect(findNode(project, code.id)?.validatedCount).toBe(2);
    expect(project.getCategoryNodeEvidence(code.id).evidence).toHaveLength(2);

    const moveAuditFinal = rows<{
      before_state_json: string;
      after_state_json: string;
    }>(
      project.filePath,
      `SELECT before_state_json, after_state_json
       FROM researcher_decisions_log WHERE action_type = 'reagrupar'
       ORDER BY created_at ASC, rowid ASC`,
    );
    expect(moveAuditFinal).toHaveLength(3);
    expect(JSON.parse(moveAuditFinal[2]!.before_state_json)).toMatchObject({
      codigo_id: code.id,
      categoria_caminho: 'Organização do cuidado',
    });
    expect(JSON.parse(moveAuditFinal[2]!.after_state_json)).toMatchObject({
      codigo_id: code.id,
      categoria_caminho: 'Sem categoria',
    });
  });

  it('renomeia um Código preservando vínculos e registrando auditoria', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, defaultSpec);
    acceptAll(project, materialId);

    const tree = project.getCategoryTree();
    const code = walk(tree.categories).find(
      (node) => node.kind === 'code' && node.name === 'Acolhimento',
    )!;
    const linksBefore = rows<{ registration_unit_id: string; code_id: string }>(
      project.filePath,
      'SELECT registration_unit_id, code_id FROM unit_codes WHERE code_id = ?',
      code.id,
    );
    expect(linksBefore).toHaveLength(2);

    const renamed = project.renameCode({
      codeId: code.id,
      name: 'Escuta ativa',
    });
    const renamedNode = walk(renamed.categories).find(
      (node) => node.id === code.id,
    )!;
    expect(renamedNode.name).toBe('Escuta ativa');
    expect(renamedNode.validatedCount).toBe(2);
    expect(project.getCategoryNodeEvidence(code.id).evidence).toHaveLength(2);

    const linksAfter = rows<{ registration_unit_id: string; code_id: string }>(
      project.filePath,
      'SELECT registration_unit_id, code_id FROM unit_codes WHERE code_id = ?',
      code.id,
    );
    expect(linksAfter).toEqual(linksBefore);

    const audit = rows<{
      action_type: string;
      target_entity_id: string;
      before_state_json: string;
      after_state_json: string;
    }>(
      project.filePath,
      `SELECT action_type, target_entity_id, before_state_json, after_state_json
       FROM researcher_decisions_log
       WHERE action_type = 'renomear'`,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.target_entity_id).toBe(code.id);
    expect(JSON.parse(audit[0]!.before_state_json)).toMatchObject({
      codigo_id: code.id,
      nome: 'Acolhimento',
    });
    expect(JSON.parse(audit[0]!.after_state_json)).toMatchObject({
      codigo_id: code.id,
      nome: 'Escuta ativa',
    });

    expect(() =>
      project.renameCode({ codeId: code.id, name: '   ' }),
    ).toThrow(/Informe o novo nome/i);

    const otherCode = walk(project.getCategoryTree().categories).find(
      (node) => node.kind === 'code' && node.name === 'Continuidade do cuidado',
    )!;
    expect(() =>
      project.renameCode({ codeId: code.id, name: otherCode.name }),
    ).toThrow(/Já existe um Código com este nome/i);
  });

  it('funde Códigos em transação única sem duplicar vínculos e audita a decisão', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, (_unit, callIndex) => {
      if (callIndex === 2) {
        return {
          codeName: 'Escuta',
          categoryName: 'Experiência de cuidado',
          subcategoryName: 'Recepção',
        };
      }
      return {
        codeName: 'Acolhimento',
        categoryName: 'Experiência de cuidado',
        subcategoryName: 'Recepção',
      };
    });
    acceptAll(project, materialId);

    let tree = project.getCategoryTree();
    const target = walk(tree.categories).find(
      (node) => node.kind === 'code' && node.name === 'Acolhimento',
    )!;
    const source = walk(tree.categories).find(
      (node) => node.kind === 'code' && node.name === 'Escuta',
    )!;
    expect(source.id).not.toBe(target.id);
    expect(project.getCategoryNodeEvidence(source.id).evidence).toHaveLength(1);
    expect(project.getCategoryNodeEvidence(target.id).evidence).toHaveLength(2);

    const sourceLinks = rows<{ registration_unit_id: string }>(
      project.filePath,
      'SELECT registration_unit_id FROM unit_codes WHERE code_id = ?',
      source.id,
    );
    expect(sourceLinks).toHaveLength(1);

    tree = project.mergeCodes({
      sourceCodeId: source.id,
      targetCodeId: target.id,
    });
    expect(walk(tree.categories).some((node) => node.id === source.id)).toBe(
      false,
    );
    expect(project.getCategoryNodeEvidence(target.id).evidence).toHaveLength(3);
    expect(
      rows<{ total: number }>(
        project.filePath,
        'SELECT COUNT(*) AS total FROM unit_codes WHERE code_id = ?',
        target.id,
      )[0]?.total,
    ).toBe(3);
    expect(
      rows<{ total: number }>(
        project.filePath,
        'SELECT COUNT(*) AS total FROM codes WHERE id = ?',
        source.id,
      )[0]?.total,
    ).toBe(0);
    expect(tree.totalValidated).toBe(3);

    const duplicatePairs = rows<{ total: number }>(
      project.filePath,
      `SELECT COUNT(*) AS total FROM (
         SELECT registration_unit_id, code_id, COUNT(*) AS repetitions
         FROM unit_codes GROUP BY registration_unit_id, code_id
         HAVING repetitions > 1
       )`,
    );
    expect(duplicatePairs[0]?.total).toBe(0);

    const audit = rows<{
      action_type: string;
      target_entity_id: string;
      after_state_json: string;
    }>(
      project.filePath,
      `SELECT action_type, target_entity_id, after_state_json
       FROM researcher_decisions_log
       WHERE action_type = 'reagrupar'
       ORDER BY created_at ASC`,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.target_entity_id).toBe(target.id);
    expect(JSON.parse(audit[0]!.after_state_json)).toMatchObject({
      vinculos_destino: 3,
      vinculos_movidos: 1,
    });

    expect(() =>
      project.mergeCodes({ sourceCodeId: source.id, targetCodeId: target.id }),
    ).toThrow(/não encontrado/i);
  });

  it('mantém vínculos intactos quando uma operação é recusada', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, defaultSpec);
    acceptAll(project, materialId);

    const tree = project.getCategoryTree();
    const code = walk(tree.categories).find((node) => node.kind === 'code')!;
    const category = tree.categories.find(
      (entry) => entry.name === 'Experiência de cuidado',
    )!;
    const linksBefore = rows<{ registration_unit_id: string; code_id: string }>(
      project.filePath,
      'SELECT registration_unit_id, code_id FROM unit_codes ORDER BY registration_unit_id',
    );

    expect(() =>
      project.moveCategoryNode({
        nodeType: 'category',
        nodeId: code.id,
        targetCategoryId: category.id,
      }),
    ).toThrow(/não encontrada/i);

    expect(() =>
      project.mergeCodes({ sourceCodeId: code.id, targetCodeId: code.id }),
    ).toThrow(/dois Códigos diferentes/i);

    const linksAfter = rows<{ registration_unit_id: string; code_id: string }>(
      project.filePath,
      'SELECT registration_unit_id, code_id FROM unit_codes ORDER BY registration_unit_id',
    );
    expect(linksAfter).toEqual(linksBefore);
  });
});

describe('criação a priori na Gaveta da Árvore (etapa 5b)', () => {
  it('não repete cor quando a IA propõe Categorias depois de o pesquisador criar uma', async () => {
    const { project, materialId, materialText } = await importedProject();
    await generate(project, materialId, defaultSpec);
    project.createCategory({ name: 'Categoria X', originType: 'a_priori' });

    const directory = tempDir();
    directories.push(directory);
    const secondPath = writeTxt(directory, 'entrevista2.txt', materialText);
    const second = await project.importMaterial({
      filePath: secondPath,
      externalCode: 'E02_SINTETICO',
    });
    await generate(project, second.id, (_unit, callIndex) => ({
      codeName: `Código extra ${callIndex}`,
      categoryName: 'Categoria C',
    }));

    const [saved] = rows<{ color_hex: string }>(
      project.filePath,
      `SELECT color_hex FROM categories WHERE name = 'Categoria X'`,
    );
    const legend = project.getValidationQueue(second.id).legend;
    const colorOfC = legend.find((entry) => entry.categoryName === 'Categoria C');
    expect(colorOfC).toBeDefined();
    expect(colorOfC!.colorHex.toUpperCase()).not.toBe(
      saved!.color_hex.toUpperCase(),
    );
  });

  it('recomeça a paleta em ordem quando as oito cores já estão em uso', async () => {
    const { project } = await importedProject();
    for (let index = 1; index <= 11; index += 1) {
      project.createCategory({ name: `Categoria ${index}`, originType: 'a_priori' });
    }
    const colorByName = new Map(
      rows<{ name: string; color_hex: string }>(
        project.filePath,
        `SELECT name, color_hex FROM categories`,
      ).map((row) => [row.name, row.color_hex.toUpperCase()]),
    );
    const palette = CATEGORY_PALETTE.map((entry) => entry.hex.toUpperCase());
    for (let index = 1; index <= 11; index += 1) {
      expect(colorByName.get(`Categoria ${index}`)).toBe(
        palette[(index - 1) % palette.length],
      );
    }
  });

  it('libera a cor de uma Categoria proposta cujas sugestões foram todas rejeitadas', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, defaultSpec);
    const queue = project.getValidationQueue(materialId);
    const rejectedCategory = 'Organização do cuidado';
    const toReject = queue.units
      .flatMap((unit) => unit.suggestions)
      .filter((suggestion) => suggestion.categoryName === rejectedCategory);
    expect(toReject.length).toBeGreaterThan(0);
    const pendingColorBefore = legendColor(
      project,
      materialId,
      'Experiência de cuidado',
    );
    for (const suggestion of toReject) {
      project.rejectSuggestion(suggestion.suggestionId);
    }
    // A proposta que continua pendente não muda de cor por causa da rejeição.
    expect(legendColor(project, materialId, 'Experiência de cuidado')).toBe(
      pendingColorBefore,
    );

    project.createCategory({ name: 'Categoria X', originType: 'a_priori' });
    const [created] = rows<{ color_hex: string }>(
      project.filePath,
      `SELECT color_hex FROM categories WHERE name = 'Categoria X'`,
    );
    // A primeira proposta segue pendente (cor 1); a rejeitada devolveu a cor 2.
    expect(created!.color_hex.toUpperCase()).toBe(
      CATEGORY_PALETTE[1]!.hex.toUpperCase(),
    );
  });

  it('rejeitar só parte das sugestões de uma Categoria não troca cores de Categorias pendentes', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, defaultSpec);
    const suggestions = project
      .getValidationQueue(materialId)
      .units.flatMap((unit) => unit.suggestions);
    const first = suggestions.filter(
      (item) => item.categoryName === 'Experiência de cuidado',
    );
    const second = suggestions.filter(
      (item) => item.categoryName === 'Organização do cuidado',
    );
    expect(first.length).toBeGreaterThan(1);
    expect(second.length).toBeGreaterThan(0);

    // Datas fixas: a primeira sugestão da 1ª Categoria é a mais antiga e as
    // outras da 1ª Categoria ficam depois das da 2ª.
    const db = openRawDatabase(project.filePath);
    try {
      const update = db.prepare('UPDATE ai_suggestions SET created_at = ? WHERE id = ?');
      update.run('2026-01-01T00:00:01.000Z', first[0]!.suggestionId);
      for (const item of second) {
        update.run('2026-01-01T00:00:02.000Z', item.suggestionId);
      }
      for (const item of first.slice(1)) {
        update.run('2026-01-01T00:00:03.000Z', item.suggestionId);
      }
    } finally {
      db.close();
    }

    const colorsBefore = [
      legendColor(project, materialId, 'Experiência de cuidado'),
      legendColor(project, materialId, 'Organização do cuidado'),
    ];
    expect(colorsBefore[0]).not.toBe(colorsBefore[1]);

    project.rejectSuggestion(first[0]!.suggestionId);

    expect([
      legendColor(project, materialId, 'Experiência de cuidado'),
      legendColor(project, materialId, 'Organização do cuidado'),
    ]).toEqual(colorsBefore);
  });

  it('usa mensagem própria ao criar um Código com nome repetido', async () => {
    const { project } = await importedProject();
    project.createCode({ name: 'Medo', originType: 'a_priori' });
    expect(() =>
      project.createCode({ name: 'Medo', originType: 'a_priori' }),
    ).toThrow(/Selecione-o na árvore/i);
  });

  it('não repete a cor reservada a uma Categoria proposta pela IA e ainda pendente', async () => {
    const { project, materialId } = await importedProject();
    await generate(project, materialId, defaultSpec);

    project.createCategory({ name: 'Categoria a priori', originType: 'a_priori' });
    const [created] = rows<{ color_hex: string }>(
      project.filePath,
      `SELECT color_hex FROM categories WHERE name = 'Categoria a priori'`,
    );
    // As duas Categorias propostas (ainda pendentes) ocupam as duas primeiras cores.
    expect(created!.color_hex.toUpperCase()).toBe(
      CATEGORY_PALETTE[2]!.hex.toUpperCase(),
    );
  });

  it('cria Categoria, Subcategoria e Código a priori com trilha de auditoria', async () => {
    const { project } = await importedProject();

    let tree = project.createCategory({
      name: 'Categoria a priori',
      originType: 'a_priori',
    });
    const root = tree.categories.find(
      (node) => node.name === 'Categoria a priori',
    );
    expect(root).toMatchObject({
      kind: 'category',
      parentId: null,
      validatedCount: 0,
    });

    tree = project.createCategory({
      name: 'Subcategoria a priori',
      parentId: root!.id,
      originType: 'a_priori',
    });
    const subcategory = tree.categories
      .find((node) => node.id === root!.id)
      ?.children.find((node) => node.name === 'Subcategoria a priori');
    expect(subcategory).toMatchObject({
      kind: 'subcategory',
      parentId: root!.id,
      validatedCount: 0,
    });

    tree = project.createCode({
      name: 'Código a priori',
      categoryId: subcategory!.id,
      originType: 'a_priori',
    });
    const code = tree.categories
      .find((node) => node.id === root!.id)
      ?.children.find((node) => node.id === subcategory!.id)
      ?.children.find((node) => node.name === 'Código a priori');
    expect(code).toMatchObject({
      kind: 'code',
      categoryId: subcategory!.id,
      validatedCount: 0,
    });

    const categories = rows<{
      name: string;
      level: number;
      parent_id: string | null;
      origin_type: string;
    }>(
      project.filePath,
      `SELECT name, level, parent_id, origin_type
       FROM categories ORDER BY level ASC, name ASC`,
    );
    expect(categories).toEqual([
      {
        name: 'Categoria a priori',
        level: 1,
        parent_id: null,
        origin_type: 'a_priori',
      },
      {
        name: 'Subcategoria a priori',
        level: 2,
        parent_id: root!.id,
        origin_type: 'a_priori',
      },
    ]);

    expect(
      rows<{ name: string; origin_type: string; category_id: string }>(
        project.filePath,
        'SELECT name, origin_type, category_id FROM codes',
      ),
    ).toEqual([
      {
        name: 'Código a priori',
        origin_type: 'a_priori',
        category_id: subcategory!.id,
      },
    ]);

    const audit = rows<{
      target_entity_type: string;
      action_type: string;
      after_state_json: string;
    }>(
      project.filePath,
      `SELECT target_entity_type, action_type, after_state_json
       FROM researcher_decisions_log ORDER BY rowid ASC`,
    );
    expect(audit).toHaveLength(3);
    expect(audit.map((entry) => entry.target_entity_type)).toEqual([
      'category',
      'category',
      'code',
    ]);
    expect(audit.every((entry) => entry.action_type === 'criar_manual')).toBe(
      true,
    );
    expect(JSON.parse(audit[0]!.after_state_json)).toMatchObject({
      origem: 'gaveta_arvore',
      nome: 'Categoria a priori',
      nivel: 1,
      origem_metodologica: 'a_priori',
    });
    expect(JSON.parse(audit[1]!.after_state_json)).toMatchObject({
      origem: 'gaveta_arvore',
      nome: 'Subcategoria a priori',
      nivel: 2,
      categoria_pai_id: root!.id,
    });
    expect(JSON.parse(audit[2]!.after_state_json)).toMatchObject({
      origem: 'gaveta_arvore',
      nome: 'Código a priori',
      categoria_id: subcategory!.id,
    });

    const trail = project.listAuditTrail();
    expect(trail.map((entry) => entry.actionLabel)).toEqual([
      'Categoria criada na Gaveta da Árvore',
      'Subcategoria criada na Gaveta da Árvore',
      'Código criado na Gaveta da Árvore',
    ]);
    expect(trail[0]!.beforeSummary).toBe('Ainda não existia.');
    expect(trail[0]!.afterSummary).toBe(
      'Categoria principal "Categoria a priori" · origem: a priori',
    );
    expect(trail[1]!.afterSummary).toBe(
      'Subcategoria "Subcategoria a priori" (em Categoria a priori) · origem: a priori',
    );
    expect(trail[2]!.afterSummary).toContain('Código "Código a priori"');
    expect(trail.some((entry) => entry.afterSummary.includes('{'))).toBe(false);
  });

  it('respeita unicidade e o limite de dois níveis do SQLite', async () => {
    const { project } = await importedProject();
    const tree = project.createCategory({
      name: 'Categoria principal',
      originType: 'a_priori',
    });
    const root = tree.categories.find(
      (node) => node.name === 'Categoria principal',
    )!;

    expect(() =>
      project.createCategory({
        name: 'Categoria principal',
        originType: 'a_priori',
      }),
    ).toThrow(/Já existe uma Categoria principal com este nome/i);

    const withSub = project.createCategory({
      name: 'Subcategoria única',
      parentId: root.id,
      originType: 'a_priori',
    });
    const subcategory = withSub.categories
      .find((node) => node.id === root.id)!
      .children.find((node) => node.name === 'Subcategoria única')!;

    expect(() =>
      project.createCategory({
        name: 'Subcategoria única',
        parentId: root.id,
        originType: 'a_priori',
      }),
    ).toThrow(/Já existe uma Subcategoria com este nome/i);

    expect(() =>
      project.createCategory({
        name: 'Terceiro nível',
        parentId: subcategory.id,
        originType: 'a_priori',
      }),
    ).toThrow(/Subcategoria só pode ficar dentro de uma Categoria principal/i);

    project.createCode({
      name: 'Código único',
      categoryId: root.id,
      originType: 'a_priori',
    });
    expect(() =>
      project.createCode({
        name: 'Código único',
        categoryId: root.id,
        originType: 'a_priori',
      }),
    ).toThrow(/Já existe um Código com este nome/i);

    expect(() =>
      project.createCode({
        name: 'Código sem destino',
        categoryId: 'categoria-inexistente',
        originType: 'a_priori',
      }),
    ).toThrow(/Categoria não encontrada/i);

    expect(
      rows<{ name: string; level: number }>(
        project.filePath,
        `SELECT name, level FROM categories
         ORDER BY level ASC, name ASC`,
      ),
    ).toEqual([
      { name: 'Categoria principal', level: 1 },
      { name: 'Subcategoria única', level: 2 },
    ]);
  });
});
