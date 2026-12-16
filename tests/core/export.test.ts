import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it } from 'vitest';
import { SimulatorAiClient } from '../../src/core/ai-simulator';
import { EXPORT_FILE_NAMES } from '../../src/core/export';
import { UserFacingError } from '../../src/core/errors';
import { DialogoProject } from '../../src/core/project';
import { countCodePoints, sliceCodePoints } from '../../src/core/text-offsets';
import type { GenerateSuggestionsRequest } from '../../src/core/types';
import {
  SYNTHETIC_TXT,
  cleanupTestState,
  createSyntheticProject,
  readMaterialContent,
  tempDir,
  writeTxt,
} from './helpers';

const opened: DialogoProject[] = [];
const directories: string[] = [];

afterEach(() => {
  cleanupTestState(opened, directories);
});

async function readDocxText(filePath: string): Promise<string> {
  const zip = await JSZip.loadAsync(readFileSync(filePath));
  const documentXml = await zip.file('word/document.xml')?.async('string');
  if (!documentXml) {
    throw new Error(`word/document.xml ausente em ${filePath}`);
  }
  return documentXml
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tc>/g, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseCsvRows(buffer: Buffer): string[][] {
  expect(buffer[0]).toBe(0xef);
  expect(buffer[1]).toBe(0xbb);
  expect(buffer[2]).toBe(0xbf);
  const text = buffer.subarray(3).toString('utf8');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ';') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && text[index + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      index += 1;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

async function setupExportScenario(options: {
  includeCommaInCode?: boolean;
} = {}): Promise<{
  directory: string;
  project: DialogoProject;
  materialId: string;
  materialSha256: string;
  materialText: string;
}> {
  const directory = tempDir('dialogo-export-core-');
  directories.push(directory);
  const project = createSyntheticProject(directory, opened, {
    title: 'Pesquisa sintética sobre acolhimento',
    researchObjective:
      'Compreender o acolhimento e a continuidade em entrevistas sintéticas.',
    methodologyNotes: 'Análise de Conteúdo segundo Bardin (100% sintético).',
  });
  const materialPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);
  const material = await project.importMaterial({
    filePath: materialPath,
    externalCode: 'E01_SINTETICO',
    title: 'Entrevista sintética E01',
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
  await project.generateSuggestions(request, new SimulatorAiClient());

  const queue = project.getValidationQueue(material.id);
  const first = queue.units[0]!.suggestions[0]!;
  const second = queue.units[1]!.suggestions[0]!;

  // 1) Aceita a primeira sugestão (CU-001)
  project.acceptSuggestion(first.suggestionId);

  // 2) Edita a segunda sugestão (CU-002) alterando código, categoria e recorte
  const cu2 = queue.units[1]!;
  const editedPhrase = 'O acolhimento começou na recepção.';
  const relStart = cu2.excerptText.indexOf(editedPhrase);
  const startOffset =
    cu2.startOffset + countCodePoints(cu2.excerptText.slice(0, relStart));
  const endOffset = startOffset + countCodePoints(editedPhrase);
  project.editSuggestion({
    suggestionId: second.suggestionId,
    codeName: options.includeCommaInCode
      ? 'Acesso; "Recepção"'
      : 'Escuta na recepção',
    categoryName: 'Organização do cuidado',
    subcategoryName: 'Porta de entrada',
    startOffset,
    endOffset,
  });

  // 3) Mantém o item da quarentena em CU-003 pendente (ou em cenário separado resolve)
  return {
    directory,
    project,
    materialId: material.id,
    materialSha256: material.contentSha256,
    materialText: readMaterialContent(project.filePath, 'E01_SINTETICO'),
  };
}

describe('exportação científica e trava de privacidade (Issue #15)', () => {
  it('informa contagens de pendências antes de exportar e permite exportar a qualquer momento', async () => {
    const directory = tempDir('dialogo-export-pending-');
    directories.push(directory);
    const project = createSyntheticProject(directory, opened, {
      researchObjective: 'Objetivo sintético.',
    });
    const materialPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);
    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01_SINTETICO',
    });

    await project.generateSuggestions(
      {
        materialId: material.id,
        provider: 'local',
        model: 'modelo-simulado',
        baseUrl: 'http://localhost:11434/v1',
        apiKey: '',
        batchSize: 3,
        replacePending: false,
      },
      new SimulatorAiClient(),
    );

    const beforeValidation = project.getExportReadiness();
    expect(beforeValidation.materialsCount).toBe(1);
    expect(beforeValidation.pendingSuggestionsCount).toBe(2);
    expect(beforeValidation.pendingQuarantineCount).toBe(1);
    expect(beforeValidation.validatedLinksCount).toBe(0);

    // Exporta mesmo com pendências, como fotografia do estado atual.
    const outDir = path.join(directory, 'saida-inicial');
    const result = await project.exportProject({ outputDir: outDir });
    expect(result.pendingSuggestionsCount).toBe(2);
    expect(result.pendingQuarantineCount).toBe(1);
    expect(result.validatedLinksCount).toBe(0);
    expect(result.files).toHaveLength(5);

    const reportText = await readDocxText(
      path.join(outDir, EXPORT_FILE_NAMES.report_docx),
    );
    expect(reportText).toContain('2 trecho(s) pendente(s)');
    expect(reportText).toContain('1 item(ns) na Bandeja de Atenção');
    // Sugestões pendentes e quarentena não aparecem no corpo de citações.
    expect(reportText).not.toContain('Trecho reformulado pela IA');
    expect(reportText).not.toContain('Continuidade do cuidado');
  });

  it('detecta termo proibido mesmo quando uma divisória o reparte entre duas Unidades de Contexto', async () => {
    const directory = tempDir('dialogo-export-privacidade-corte-');
    directories.push(directory);
    const project = createSyntheticProject(directory, opened, {
      researchObjective: 'Objetivo sintético.',
    });
    const materialPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);
    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01_SINTETICO',
    });
    const units = project.listContextUnits(material.id);
    const word = 'recepção';
    const unit = units.find((candidate) => candidate.excerptText.includes(word));
    expect(unit).toBeDefined();
    const relativeStart = unit!.excerptText.indexOf(word);
    const splitOffset =
      unit!.startOffset +
      countCodePoints(unit!.excerptText.slice(0, relativeStart)) +
      countCodePoints('recep');
    project.splitAt(material.id, splitOffset);

    const check = project.checkPrivacy([word]);
    expect(check.ok).toBe(false);
    const crossing = check.violations.find(
      (violation) =>
        violation.locationLabel === 'no texto do material E01_SINTETICO',
    );
    expect(crossing).toBeDefined();
    expect(crossing!.snippet).toContain(word);
    expect(crossing!.contextUnitLabel).toMatch(
      /^E01_SINTETICO · CU-\d{3} e E01_SINTETICO · CU-\d{3}$/,
    );
  });

  it('salva termos por linha preservando vírgulas e bloqueia exportação em todo o projeto antes de gerar arquivos', async () => {
    const { directory, project } = await setupExportScenario();
    const outDir = path.join(directory, 'saida-bloqueada');

    const saved = project.savePrivacyTerms([
      '  Silva, Maria  ',
      'recepção',
      'SILVA, MARIA',
    ]);
    expect(saved).toEqual(['Silva, Maria', 'recepção']);

    await expect(
      project.exportProject({ outputDir: outDir }),
    ).rejects.toThrow(UserFacingError);

    // Nenhum arquivo foi gerado quando a trava bloqueou.
    expect(existsSync(outDir)).toBe(false);

    // Lista vazia (ou só com espaços) na exportação não desliga a trava salva;
    // limpar exige salvar termos.
    await expect(
      project.exportProject({ outputDir: outDir, blockedTerms: [] }),
    ).rejects.toThrow(UserFacingError);
    await expect(
      project.exportProject({ outputDir: outDir, blockedTerms: ['   '] }),
    ).rejects.toThrow(UserFacingError);
    expect(existsSync(outDir)).toBe(false);
    // Exportação bloqueada com outra lista temporária também preserva a lista salva.
    await expect(
      project.exportProject({ outputDir: outDir, blockedTerms: ['continuidade'] }),
    ).rejects.toThrow(UserFacingError);
    expect(project.getExportReadiness().blockedTerms).toEqual([
      'Silva, Maria',
      'recepção',
    ]);

    const checkMaterial = project.checkPrivacy();
    expect(checkMaterial.ok).toBe(false);
    expect(checkMaterial.violations[0]!.term).toBe('recepção');
    expect(checkMaterial.violations[0]!.contextUnitLabel).toBe(
      'E01_SINTETICO · CU-002',
    );
    expect(checkMaterial.violations[0]!.snippet).toContain('recepção');

    // Também detecta termo no objetivo do projeto e na Bandeja de Atenção.
    const objectiveCheck = project.checkPrivacy(['continuidade']);
    expect(objectiveCheck.ok).toBe(false);
    expect(
      objectiveCheck.violations.some((v) =>
        v.locationLabel.includes('objetivo do projeto'),
      ),
    ).toBe(true);

    const quarantineCheck = project.checkPrivacy(['reformulado pela IA']);
    expect(quarantineCheck.ok).toBe(false);
    expect(
      quarantineCheck.violations.some(
        (v) =>
          v.locationLabel.includes('Bandeja de Atenção') &&
          v.contextUnitLabel === 'E01_SINTETICO · CU-003',
      ),
    ).toBe(true);
  });

  it('gera relatório .docx com 4 seções, anexo de auditoria, CSVs com BOM/; e JSON sem BOM sobre E01_SINTETICO', async () => {
    const { directory, project, materialId, materialSha256, materialText } =
      await setupExportScenario({ includeCommaInCode: true });

    // Adiciona uma rejeição e resolve a quarentena para cobrir todos os estados no anexo e omissões no relatório.
    const units = project.listContextUnits(materialId);
    const cu1 = units[0]!;
    const manualPhrase = 'Entrevista fictícia';
    const manualStart =
      cu1.startOffset +
      countCodePoints(cu1.excerptText.slice(0, cu1.excerptText.indexOf(manualPhrase)));
    project.createManualCoding({
      contextUnitId: cu1.id,
      startOffset: manualStart,
      endOffset: manualStart + countCodePoints(manualPhrase),
      codeName: 'Contexto inicial',
      categoryName: '',
      subcategoryName: '',
      originType: 'indutivo',
    });

    const quarantine = project.listQuarantine(materialId)[0]!;
    const cu3 = units[2]!;
    const qPhrase = 'Notei continuidade no cuidado.';
    const qStart =
      cu3.startOffset +
      countCodePoints(cu3.excerptText.slice(0, cu3.excerptText.indexOf(qPhrase)));
    project.adjustQuarantine({
      quarantineId: quarantine.id,
      codeName: 'Continuidade do cuidado',
      categoryName: 'Organização do cuidado',
      subcategoryName: 'Acompanhamento',
      startOffset: qStart,
      endOffset: qStart + countCodePoints(qPhrase),
    });

    // Gera uma sugestão rejeitada adicionando um segundo material pequeno sintético.
    const secondTxt = writeTxt(
      directory,
      'e02.txt',
      [
        'Entrevistador: Como foi o retorno?',
        'Entrevistado: O retorno ocorreu sem demora.',
      ].join('\n'),
    );
    const m2 = await project.importMaterial({
      filePath: secondTxt,
      externalCode: 'E02_SINTETICO',
      title: 'Entrevista sintética E02',
    });
    await project.generateSuggestions(
      {
        materialId: m2.id,
        provider: 'local',
        model: 'modelo-simulado',
        baseUrl: 'http://localhost:11434/v1',
        apiKey: '',
        batchSize: 2,
        replacePending: false,
      },
      new SimulatorAiClient(),
    );
    const m2Queue = project.getValidationQueue(m2.id);
    const rejectedSuggestion = m2Queue.units[0]!.suggestions[0]!;
    project.rejectSuggestion(rejectedSuggestion.suggestionId);

    const outDir = path.join(directory, 'exportacao-completa');
    const result = await project.exportProject({
      outputDir: outDir,
      blockedTerms: ['NomeFicticioInexistente'],
    });
    expect(result.files).toHaveLength(5);
    expect(result.validatedLinksCount).toBe(4);
    expect(result.pendingSuggestionsCount).toBe(0);
    expect(result.pendingQuarantineCount).toBe(0);

    // 1) Relatório de pesquisa .docx: 4 seções em ordem, SHA-256, protagonismo, frequências e citações.
    const reportText = await readDocxText(
      path.join(outDir, EXPORT_FILE_NAMES.report_docx),
    );
    const idx1 = reportText.indexOf('1. Identificação');
    const idx2 = reportText.indexOf('2. Como a análise foi feita');
    const idx3 = reportText.indexOf('3. Resultados');
    const idx4 = reportText.indexOf('4. Citações agrupadas por categoria');
    expect(idx1).toBeGreaterThanOrEqual(0);
    expect(idx2).toBeGreaterThan(idx1);
    expect(idx3).toBeGreaterThan(idx2);
    expect(idx4).toBeGreaterThan(idx3);

    expect(reportText).toContain(materialSha256);
    expect(reportText).toContain('dIAlogo v0.1.0');
    expect(reportText).toContain('Protagonismo do Pesquisador');
    expect(reportText).toContain('5');
    expect(reportText).toContain('Organização do cuidado > Porta de entrada > Acesso; "Recepção"');
    expect(reportText).toContain('25.00%');
    expect(reportText).toContain('100.00%');
    expect(reportText).toContain('E01_SINTETICO · CU-001');
    expect(reportText).toContain('E01_SINTETICO · CU-002');
    expect(reportText).toContain('E01_SINTETICO · CU-003');
    expect(reportText).toContain('O acolhimento começou na recepção.');
    expect(reportText).toContain('Como você avalia o acolhimento?');
    // Códigos em subcategorias diferentes da mesma Categoria ficam no mesmo grupo de citações.
    const quotesSection = reportText.slice(idx4);
    expect(
      quotesSection.split('Organização do cuidado').length - 1,
    ).toBe(1);
    // Trecho rejeitado de E02 e paráfrase de quarentena omitidos do corpo do relatório.
    expect(reportText).not.toContain('O retorno ocorreu sem demora.');
    expect(reportText).not.toContain(
      'Trecho reformulado pela IA que não aparece literalmente no material.',
    );

    // 2) Anexo metodológico de auditoria .docx: decisões cronológicas, edições e quarentena.
    const annexText = await readDocxText(
      path.join(outDir, EXPORT_FILE_NAMES.audit_docx),
    );
    expect(annexText).toContain('1. Tabela cronológica de decisões');
    expect(annexText).toContain('2. Bandeja de Atenção (Quarentena)');
    expect(annexText).toContain(
      'A participante descreve uma experiência de acolhimento no serviço.',
    );
    expect(annexText).toContain('Sugestão aceita');
    expect(annexText).toContain('Sugestão editada');
    expect(annexText).toContain('Código: "Continuidade do cuidado" -> "Acesso; "Recepção""');
    expect(annexText).toContain('Sugestão rejeitada');
    expect(annexText).toContain(
      'Trecho reformulado pela IA que não aparece literalmente no material.',
    );
    expect(annexText).toContain('Ajustada manualmente pelo pesquisador');

    // 3) Matriz de codificação .csv: UTF-8 BOM, separador ';', RFC 4180, offsets exatos.
    const matrixBuffer = readFileSync(
      path.join(outDir, EXPORT_FILE_NAMES.matrix_csv),
    );
    const matrixRows = parseCsvRows(matrixBuffer);
    expect(matrixRows[0]).toEqual([
      'material',
      'context_unit_id',
      'start_offset',
      'end_offset',
      'texto_trecho',
      'codigo',
      'categoria',
      'subcategoria',
      'data_decisao',
    ]);
    expect(matrixRows).toHaveLength(5);
    const editedCsvRow = matrixRows.find(
      (row) => row[5] === 'Acesso; "Recepção"',
    );
    expect(editedCsvRow).toBeDefined();
    expect(editedCsvRow![0]).toBe('E01_SINTETICO');
    expect(editedCsvRow![1]).toBe('CU-002');
    expect(
      sliceCodePoints(
        materialText,
        Number(editedCsvRow![2]),
        Number(editedCsvRow![3]),
      ),
    ).toBe(editedCsvRow![4]);
    expect(editedCsvRow![6]).toBe('Organização do cuidado');
    expect(editedCsvRow![7]).toBe('Porta de entrada');
    // Valida que o escaping RFC 4180 colocou aspas ao redor do código com ';' e '"'.
    const matrixRaw = matrixBuffer.subarray(3).toString('utf8');
    expect(matrixRaw).toContain('"Acesso; ""Recepção"""');

    // 4) Frequências .csv: UTF-8 BOM, ';' e contagens/porcentagens exatas.
    const freqBuffer = readFileSync(
      path.join(outDir, EXPORT_FILE_NAMES.frequencies_csv),
    );
    const freqRows = parseCsvRows(freqBuffer);
    expect(freqRows[0]).toEqual([
      'categoria',
      'subcategoria',
      'codigo',
      'contagem',
      'porcentagem',
    ]);
    expect(freqRows).toHaveLength(5);
    for (const row of freqRows.slice(1)) {
      expect(row[3]).toBe('1');
      expect(row[4]).toBe('25.00');
    }

    // 5) Cópia portátil .json: RFC 8259, UTF-8 sem BOM, arranjos com IDs estáveis.
    const jsonBuffer = readFileSync(
      path.join(outDir, EXPORT_FILE_NAMES.project_json),
    );
    expect(jsonBuffer.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(
      false,
    );
    const jsonText = jsonBuffer.toString('utf8');
    const exportedJson = JSON.parse(jsonText) as Record<string, unknown>;
    expect(exportedJson.app_version).toBe('0.1.0');
    expect(Array.isArray(exportedJson.research_materials)).toBe(true);
    expect(Array.isArray(exportedJson.context_units)).toBe(true);
    expect(Array.isArray(exportedJson.categories)).toBe(true);
    expect(Array.isArray(exportedJson.codes)).toBe(true);
    expect(Array.isArray(exportedJson.registration_units)).toBe(true);
    expect(Array.isArray(exportedJson.unit_codes)).toBe(true);
    expect((exportedJson.unit_codes as unknown[]).length).toBe(4);
    expect(Array.isArray(exportedJson.quarantined_suggestions)).toBe(true);
    expect(Array.isArray(exportedJson.researcher_decisions_log)).toBe(true);
    expect(jsonText).not.toContain('NomeFicticioInexistente');
  });

  it('calcula offsets em pontos de código Unicode mesmo com emoji antes do trecho', async () => {
    const directory = tempDir('dialogo-export-emoji-');
    directories.push(directory);
    const project = createSyntheticProject(directory, opened, {
      researchObjective: 'Objetivo sintético.',
    });
    const materialPath = writeTxt(
      directory,
      'entrevista-emoji.txt',
      [
        '😀 Entrevista sintética com emoji.',
        'Entrevistado: O acolhimento foi bom.',
      ].join('\n'),
    );
    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01_SINTETICO',
      title: 'Entrevista sintética com emoji',
    });
    const units = project.listContextUnits(material.id);
    const phrase = 'acolhimento';
    const unit = units.find((candidate) =>
      candidate.excerptText.includes(phrase),
    );
    expect(unit).toBeDefined();
    const startOffset =
      unit!.startOffset +
      countCodePoints(
        unit!.excerptText.slice(0, unit!.excerptText.indexOf(phrase)),
      );
    const endOffset = startOffset + countCodePoints(phrase);
    project.createManualCoding({
      contextUnitId: unit!.id,
      startOffset,
      endOffset,
      codeName: 'Acolhimento',
      categoryName: 'Cuidado',
      subcategoryName: 'Chegada',
      originType: 'indutivo',
    });

    const outDir = path.join(directory, 'saida-emoji');
    const result = await project.exportProject({
      outputDir: outDir,
      blockedTerms: [],
    });
    expect(result.validatedLinksCount).toBe(1);

    const matrixBuffer = readFileSync(
      path.join(outDir, EXPORT_FILE_NAMES.matrix_csv),
    );
    const rows = parseCsvRows(matrixBuffer);
    expect(rows).toHaveLength(2);
    expect(rows[1]![1]).toMatch(/^CU-\d{3}$/);
    expect(rows[1]![4]).toBe(phrase);
    const exportedStart = Number(rows[1]![2]);
    const exportedEnd = Number(rows[1]![3]);
    const materialText = readMaterialContent(
      project.filePath,
      'E01_SINTETICO',
    );
    expect(sliceCodePoints(materialText, exportedStart, exportedEnd)).toBe(
      phrase,
    );
    expect(exportedStart).toBeLessThan(materialText.indexOf(phrase));
  });
});
