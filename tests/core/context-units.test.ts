import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DialogoProject } from '../../src/core/project';
import type { ContextUnitView } from '../../src/core/types';
import {
  SYNTHETIC_TXT,
  newProjectFile,
  openRawDatabase,
  tempDir,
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

async function importedProject(): Promise<{
  project: DialogoProject;
  materialId: string;
  content: string;
  units: ContextUnitView[];
}> {
  const directory = tempDir();
  directories.push(directory);
  const project = startProject(directory);
  const materialPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);
  const material = await project.importMaterial({
    filePath: materialPath,
    externalCode: 'E01',
  });
  const units = project.listContextUnits(material.id);
  const content = readMaterialContent(project.filePath, material.id);
  return { project, materialId: material.id, content, units };
}

function readMaterialContent(projectFile: string, materialId: string): string {
  const db = openRawDatabase(projectFile);
  try {
    const row = db
      .prepare('SELECT content_text FROM research_materials WHERE id = ?')
      .get(materialId) as { content_text: string };
    return row.content_text;
  } finally {
    db.close();
  }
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

describe('ajuste manual das Unidades de Contexto', () => {
  it('junta uma Unidade de Contexto com a anterior sem perder caracteres', async () => {
    const { project, materialId, content, units } = await importedProject();
    expect(units.length).toBe(3);

    const merged = project.mergeWithPrevious(materialId, units[1]!.id);

    expect(merged.length).toBe(2);
    expectContiguous(content, merged);
    expect(merged[0]!.excerptText).toContain('E01_SINTETICO');
    expect(merged[0]!.excerptText).toContain(
      'Entrevistador: Como você avalia o acolhimento?',
    );
    expect(merged[1]!.excerptText.startsWith('Entrevistador: E o acompanhamento?')).toBe(
      true,
    );
  });

  it('separa uma Unidade de Contexto no ponto escolhido e mantém offsets contínuos', async () => {
    const { project, materialId, content, units } = await importedProject();
    const offset = units[1]!.startOffset + 10;

    const split = project.splitAt(materialId, offset);

    expect(split.length).toBe(4);
    expectContiguous(content, split);
    expect(split[1]!.startOffset).toBe(units[1]!.startOffset);
    expect(split[1]!.endOffset).toBe(offset);
    expect(split[2]!.startOffset).toBe(offset);
    expect(split[2]!.excerptText).toBe(content.slice(offset, units[1]!.endOffset));
  });

  it('move uma divisória por arraste e mantém o texto contínuo', async () => {
    const { project, materialId, content, units } = await importedProject();

    const moved = project.moveBoundary(materialId, units[1]!.id, 5);

    expect(moved.length).toBe(3);
    expectContiguous(content, moved);
    expect(moved[0]!.endOffset).toBe(5);
    expect(moved[1]!.startOffset).toBe(5);
    expect(moved[0]!.excerptText).toBe(content.slice(0, 5));
  });

  it('grava no SQLite divisórias e trechos exatos, com sequência contínua', async () => {
    const { project, materialId, content, units } = await importedProject();
    project.mergeWithPrevious(materialId, units[2]!.id);

    const db = openRawDatabase(project.filePath);
    try {
      const rows = db
        .prepare(
          `SELECT sequence_num, start_offset, end_offset, excerpt_text
           FROM context_units WHERE research_material_id = ? ORDER BY sequence_num`,
        )
        .all(materialId) as Array<{
        sequence_num: number;
        start_offset: number;
        end_offset: number;
        excerpt_text: string;
      }>;

      expect(rows.map((row) => row.sequence_num)).toEqual([1, 2]);
      expect(rows[0]!.start_offset).toBe(0);
      expect(rows[1]!.end_offset).toBe(content.length);
      for (const row of rows) {
        expect(row.excerpt_text).toBe(
          content.slice(row.start_offset, row.end_offset),
        );
      }
    } finally {
      db.close();
    }
  });

  it('recusa operações que criariam Unidades de Contexto vazias ou inválidas', async () => {
    const { project, materialId, content, units } = await importedProject();

    expect(() => project.mergeWithPrevious(materialId, units[0]!.id)).toThrow(
      /primeira unidade de contexto/i,
    );
    expect(() => project.splitAt(materialId, units[1]!.startOffset)).toThrow(
      /dentro de uma unidade de contexto/i,
    );
    expect(() => project.splitAt(materialId, content.length + 99)).toThrow(
      /dentro de uma unidade de contexto/i,
    );
    expect(() => project.moveBoundary(materialId, units[0]!.id, 3)).toThrow(
      /não pode ser movida/i,
    );
    expect(() => project.updateContextUnits(materialId, [5, 20])).toThrow(
      /precisa começar no início/i,
    );
    expect(() => project.updateContextUnits(materialId, [0, content.length])).toThrow(
      /antes do fim do texto/i,
    );
    expect(() => project.updateContextUnits(materialId, [0, 0])).toThrow(
      /ordem/i,
    );
  });

  it('persiste os ajustes manuais ao fechar e reabrir o projeto', async () => {
    const { project, materialId, content, units } = await importedProject();
    const expected = project.mergeWithPrevious(materialId, units[1]!.id);
    project.close();
    opened.splice(0, 1);

    const reopened = DialogoProject.open(project.filePath);
    opened.push(reopened);
    const persisted = reopened.listContextUnits(materialId);

    expect(persisted.map((unit) => unit.displayId)).toEqual(['CU-001', 'CU-002']);
    expectContiguous(content, persisted);
    expect(persisted.map((unit) => unit.excerptText)).toEqual(
      expected.map((unit) => unit.excerptText),
    );
  });
});
