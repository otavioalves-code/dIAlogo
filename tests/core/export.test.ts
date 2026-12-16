import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { DialogoProject } from '../../src/core/project';
import { SimulatorAiClient } from '../../src/core/ai-simulator';
import { createSyntheticProject, cleanupTestState, tempDir, writeTxt, SYNTHETIC_TXT } from './helpers';

describe('exportação científica e trava de privacidade', () => {
  it('gera docx, csv com BOM/separador e json portátil usando apenas vínculos validados', async () => {
    const directory = tempDir();
    const opened: DialogoProject[] = [];
    try {
      const project = createSyntheticProject(directory, opened);
      const materialText = 'Contexto sintético inicial.\n\nTrecho validado; participante disse "Foi acolhedor."';
      const material = await project.importMaterial({ filePath: writeTxt(directory, 'e01.txt', materialText), externalCode: 'E01', title: 'E01_SINTETICO' });
      const units = project.listContextUnits(material.id);
      const quote = '"Foi acolhedor."';
      const quoteStart = materialText.indexOf(quote);
      project.createManualCoding({ contextUnitId: units[1]!.id, startOffset: quoteStart, endOffset: quoteStart + quote.length, codeName: 'Acolhimento', categoryName: 'Experiência', subcategoryName: 'Recepção', originType: 'indutivo' });
      const result = await project.exportProject({ directory });
      for (const file of Object.values(result).filter((value): value is string => typeof value === 'string')) expect(existsSync(file)).toBe(true);
      expect(readFileSync(result.codingMatrixPath)[0] ?? -1).toBe(0xef);
      expect(readFileSync(result.codingMatrixPath, 'utf8')).toContain(';');
      expect(readFileSync(result.portableJsonPath, 'utf8').charCodeAt(0)).not.toBe(0xfeff);
      expect(JSON.parse(readFileSync(result.portableJsonPath, 'utf8')).entities.research_materials).toHaveLength(1);
      const reportZip = await JSZip.loadAsync(readFileSync(result.researchReportPath));
      const reportXml = await reportZip.file('word/document.xml')!.async('string');
      const report = reportXml.replace(/<[^>]+>/g, ' ').replaceAll('&amp;', '&');
      expect(report.indexOf('1. Identificação')).toBeLessThan(report.indexOf('2. Como a análise foi feita'));
      expect(report.indexOf('2. Como a análise foi feita')).toBeLessThan(report.indexOf('3. Resultados'));
      expect(report.indexOf('3. Resultados')).toBeLessThan(report.indexOf('4. Citações'));
      expect(report).toContain('E01');
      expect(report).toContain('CU-002');
      expect(report).toContain('Foi acolhedor.');
      expect(readFileSync(result.codingMatrixPath, 'utf8')).toContain(`${quoteStart};${quoteStart + quote.length}`);
      const auditZip = await JSZip.loadAsync(readFileSync(result.auditReportPath));
      const auditXml = await auditZip.file('word/document.xml')!.async('string');
      expect(auditXml).toContain('Trilha cronológica de decisões');
      const matrix = readFileSync(result.codingMatrixPath, 'utf8');
      expect(matrix.charCodeAt(0)).toBe(0xfeff);
      expect(matrix).toContain('material;context_unit_id;start_offset;end_offset');
      expect(matrix).toContain('"""Foi acolhedor."""');
      const frequencies = readFileSync(result.frequenciesPath, 'utf8');
      expect(frequencies.charCodeAt(0)).toBe(0xfeff);
      expect(frequencies).toContain('categoria;subcategoria;codigo;contagem;porcentagem');
    } finally {
      cleanupTestState(opened, [directory]);
    }
  });

  it('bloqueia a geração antes de criar qualquer saída quando encontra termo proibido', async () => {
    const directory = tempDir();
    const opened: DialogoProject[] = [];
    try {
      const project = createSyntheticProject(directory, opened);
      const material = await project.importMaterial({ filePath: writeTxt(directory, 'e01.txt', '🙂 Cidade Fictícia aparece aqui.'), externalCode: 'E01' });
      await project.saveProhibitedTerms(['Cidade Fictícia']);
      await expect(project.exportProject({ directory: path.join(directory, 'out') })).rejects.toThrow(/trava de privacidade.*research_materials E01\.content_text.*CU-001.*Conteúdo completo.*🙂 Cidade Fictícia aparece aqui/i);
      expect(existsSync(path.join(directory, 'out', 'dialogo-relatorio-pesquisa.docx'))).toBe(false);
      expect(project.getExportStatus().pendingRegistrationUnits).toBe(0);
      expect(material.externalCode).toBe('E01');
    } finally {
      cleanupTestState(opened, [directory]);
    }
  });

  it('bloqueia termos proibidos também nos campos de texto do projeto exportados no JSON', async () => {
    const directory = tempDir();
    const opened: DialogoProject[] = [];
    try {
      const project = createSyntheticProject(directory, opened, { researchObjective: 'Objetivo com Identificador Fictício.' });
      await project.saveProhibitedTerms(['Identificador Fictício']);
      await expect(project.exportProject({ directory: path.join(directory, 'out') })).rejects.toThrow(/projects\.research_objective.*sem Unidade de Contexto.*Objetivo com Identificador Fictício/i);
      expect(existsSync(path.join(directory, 'out', 'dialogo-projeto.json'))).toBe(false);
    } finally {
      cleanupTestState(opened, [directory]);
    }
  });

  it('inclui decisões editadas e o desfecho completo da Bandeja de Atenção no anexo', async () => {
    const directory = tempDir();
    const opened: DialogoProject[] = [];
    try {
      const project = createSyntheticProject(directory, opened);
      const material = await project.importMaterial({ filePath: writeTxt(directory, 'e01.txt', SYNTHETIC_TXT), externalCode: 'E01', title: 'E01_SINTETICO' });
      const generation = await project.generateSuggestions({ materialId: material.id, provider: 'local', model: 'simulador', batchSize: 5, replacePending: false }, new SimulatorAiClient());
      expect(generation.suggestionsCount).toBe(2);
      expect(generation.quarantineCount).toBe(1);
      const suggestions = project.getValidationQueue(material.id).units.flatMap((unit) => unit.suggestions).filter((suggestion) => suggestion.source === 'ia');
      project.acceptSuggestion(suggestions[0]!.suggestionId);
      project.editSuggestion({ suggestionId: suggestions[1]!.suggestionId, codeName: 'Código sintético revisado', categoryName: 'Experiência revisada', subcategoryName: '', startOffset: suggestions[1]!.startOffset, endOffset: suggestions[1]!.endOffset });
      const result = await project.exportProject({ directory });
      const auditZip = await JSZip.loadAsync(readFileSync(result.auditReportPath));
      const auditXml = await auditZip.file('word/document.xml')!.async('string');
      expect(auditXml).toContain('aceitar_sugestao');
      expect(auditXml).toContain('editar_sugestao');
      expect(auditXml).toContain('A participante descreve uma experiência de acolhimento no serviço.');
      expect(auditXml).toContain('Código sintético revisado');
      expect(auditXml).toContain('Trecho reformulado pela IA que não aparece literalmente no material.');
      expect(auditXml).toContain('Sugestão simulada que deve ser retida pela verificação local.');
      expect(auditXml).toContain('pendente');
    } finally {
      cleanupTestState(opened, [directory]);
    }
  });
});
