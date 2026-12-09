import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DialogoProject } from '../../src/core/project';
import type { ContextUnitView } from '../../src/core/types';
import {
  SYNTHETIC_DOCX_PARAGRAPHS,
  SYNTHETIC_TXT,
  newProjectFile,
  openRawDatabase,
  tempDir,
  writeDocx,
  writeTxt,
} from './helpers';

const opened: DialogoProject[] = [];
const directories: string[] = [];

function startProject(directory: string): DialogoProject {
  const project = DialogoProject.create({
    filePath: newProjectFile(directory),
    title: 'Pesquisa sintética',
    researchObjective: '',
    methodologyNotes: '',
  });
  opened.push(project);
  return project;
}

function contentFor(project: DialogoProject, code: string): string {
  const db = openRawDatabase(project.filePath);
  try {
    const row = db
      .prepare('SELECT content_text FROM research_materials WHERE external_code = ?')
      .get(code) as { content_text: string } | undefined;
    if (!row) {
      throw new Error(`Material ${code} não encontrado`);
    }
    return row.content_text;
  } finally {
    db.close();
  }
}

function expectContiguous(text: string, units: ContextUnitView[]): void {
  expect(units.length).toBeGreaterThan(0);
  expect(units[0]!.startOffset).toBe(0);
  expect(units[units.length - 1]!.endOffset).toBe(text.length);
  units.forEach((unit, index) => {
    expect(text.slice(unit.startOffset, unit.endOffset)).toBe(unit.excerptText);
    if (index + 1 < units.length) {
      expect(unit.endOffset).toBe(units[index + 1]!.startOffset);
    }
  });
  expect(units.map((unit) => unit.excerptText).join('')).toBe(text);
}

afterEach(() => {
  for (const project of opened.splice(0)) {
    try {
      project.close();
    } catch {
      // Já fechado.
    }
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('divisão inicial em Unidades de Contexto', () => {
  it('agrupa cada pergunta com a resposta inteira e preserva o texto introdutório no topo', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = startProject(directory);
    const materialPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = contentFor(project, 'E01');

    expect(units.length).toBe(3);
    expectContiguous(content, units);

    expect(units[0]!.speakerTurnNote).toBe('abertura');
    expect(units[0]!.excerptText).toContain('E01_SINTETICO');
    expect(units[0]!.excerptText).not.toContain('Entrevistador:');

    expect(units[1]!.speakerTurnNote).toBe('Entrevistador');
    expect(units[1]!.excerptText.startsWith('Entrevistador: Como você avalia')).toBe(
      true,
    );
    expect(units[1]!.excerptText).toContain('Foi acolhedor desde a chegada.');
    expect(units[1]!.excerptText).toContain('O acolhimento começou na recepção.');

    expect(units[2]!.excerptText.startsWith('Entrevistador: E o acompanhamento?')).toBe(
      true,
    );
    expect(units[2]!.excerptText).toContain('Notei continuidade no cuidado.');
  });

  it('usa a reserva por parágrafos quando não há marcadores de turno', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = startProject(directory);
    const text =
      'Primeiro parágrafo.\nContinuação do primeiro.\n\nSegundo parágrafo.\n\nTerceiro parágrafo.';
    const materialPath = writeTxt(directory, 'sem-marcadores.txt', text);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = contentFor(project, 'E01');

    expect(units.length).toBe(3);
    expectContiguous(content, units);
    expect(units[0]!.excerptText).toContain('Primeiro parágrafo.');
    expect(units[0]!.excerptText).toContain('Continuação do primeiro.');
    expect(units[1]!.excerptText).toContain('Segundo parágrafo.');
    expect(units[2]!.excerptText).toContain('Terceiro parágrafo.');
    expect(units[0]!.speakerTurnNote).toBe('');
  });

  it('aceita marcadores de turno personalizados informados na importação', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = startProject(directory);
    const text = [
      'Pesquisa fictícia.',
      '',
      'Mod: Como foi a consulta?',
      'Part: Foi tranquila e explicativa.',
      '',
      'Mod: Algo a melhorar?',
      'Part: Mais tempo de escuta.',
      '',
    ].join('\n');
    const materialPath = writeTxt(directory, 'customizados.txt', text);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
      questionMarkers: ['Mod'],
      answerMarkers: ['Part'],
    });
    const units = project.listContextUnits(material.id);
    const content = contentFor(project, 'E01');

    expect(units.length).toBe(3);
    expectContiguous(content, units);
    expect(units[0]!.speakerTurnNote).toBe('abertura');
    expect(units[1]!.speakerTurnNote).toBe('Mod');
    expect(units[1]!.excerptText).toContain('Foi tranquila e explicativa.');
    expect(units[2]!.excerptText).toContain('Mais tempo de escuta.');
  });

  it('trata perguntas em negrito no .docx como início de Unidade de Contexto', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = startProject(directory);
    const docxPath = await writeDocx(
      directory,
      'entrevista.docx',
      SYNTHETIC_DOCX_PARAGRAPHS,
    );

    const material = await project.importMaterial({
      filePath: docxPath,
      externalCode: 'E02',
    });
    const units = project.listContextUnits(material.id);
    const content = contentFor(project, 'E02');

    expect(units.length).toBe(3);
    expectContiguous(content, units);
    expect(units[1]!.excerptText.startsWith('Como você avalia o acolhimento?')).toBe(
      true,
    );
    expect(units[1]!.excerptText).toContain('Foi acolhedor.');
    expect(units[2]!.excerptText.startsWith('E o acompanhamento?')).toBe(true);
    expect(units[2]!.excerptText).toContain('Notei continuidade no cuidado.');
  });

  it('junta linhas em branco iniciais ao primeiro bloco sem criar abertura vazia', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = startProject(directory);
    const text = '\n\nEntrevistador: Pergunta?\nEntrevistado: Resposta.';
    const materialPath = writeTxt(directory, 'com-espacos.txt', text);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = contentFor(project, 'E01');

    expect(units.length).toBe(1);
    expectContiguous(content, units);
    expect(units[0]!.startOffset).toBe(0);
    expect(units[0]!.speakerTurnNote).toBe('Entrevistador');
  });

  it('não cria bloco introdutório quando a primeira pergunta já começa no início', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = startProject(directory);
    const text =
      'Entrevistador: Primeira pergunta?\nEntrevistado: Primeira resposta.';
    const materialPath = writeTxt(directory, 'inicio.txt', text);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = contentFor(project, 'E01');

    expect(units.length).toBe(1);
    expectContiguous(content, units);
    expect(units[0]!.excerptText.startsWith('Entrevistador:')).toBe(true);
  });
});
