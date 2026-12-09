import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { expect } from 'vitest';
import { DialogoProject } from '../../src/core/project';
import { countCodePoints, sliceCodePoints } from '../../src/core/text-offsets';
import type { ContextUnitView } from '../../src/core/types';

export function tempDir(prefix = 'dialogo-teste-'): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

export function newProjectFile(directory: string, name = 'projeto'): string {
  return path.join(directory, `${name}.dialogo.sqlite`);
}

export function writeTxt(
  directory: string,
  name: string,
  content: string,
): string {
  const filePath = path.join(directory, name);
  writeFileSync(filePath, content, 'utf8');
  return filePath;
}

export interface DocxParagraphFixture {
  text: string;
  bold?: boolean;
}

export async function writeDocx(
  directory: string,
  name: string,
  paragraphs: DocxParagraphFixture[],
): Promise<string> {
  const children = paragraphs.map(
    (paragraph) =>
      new Paragraph({
        children:
          paragraph.text === ''
            ? []
            : [new TextRun({ text: paragraph.text, bold: paragraph.bold ?? false })],
      }),
  );
  const document = new Document({ sections: [{ children }] });
  const buffer = await Packer.toBuffer(document);
  const filePath = path.join(directory, name);
  writeFileSync(filePath, buffer);
  return filePath;
}

export function openRawDatabase(filePath: string): DatabaseSync {
  return new DatabaseSync(filePath);
}

/** Cria o mesmo projeto sintético usado pelos testes do núcleo. */
export function createSyntheticProject(
  directory: string,
  opened: DialogoProject[],
  overrides: {
    title?: string;
    researchObjective?: string;
    methodologyNotes?: string;
  } = {},
): DialogoProject {
  const project = DialogoProject.create({
    filePath: newProjectFile(directory),
    title: overrides.title ?? 'Pesquisa sintética',
    researchObjective: overrides.researchObjective ?? '',
    methodologyNotes: overrides.methodologyNotes ?? '',
  });
  opened.push(project);
  return project;
}

/** Fecha projetos e remove diretórios temporários ao final de cada teste. */
export function cleanupTestState(
  opened: DialogoProject[],
  directories: string[],
): void {
  for (const project of opened.splice(0)) {
    try {
      project.close();
    } catch {
      // O teste pode ter fechado o projeto de propósito.
    }
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Lê o texto gravado no SQLite real pelo código sintético do material. */
export function readMaterialContent(
  projectFile: string,
  externalCode: string,
): string {
  const db = openRawDatabase(projectFile);
  try {
    const row = db
      .prepare('SELECT content_text FROM research_materials WHERE external_code = ?')
      .get(externalCode) as { content_text: string } | undefined;
    if (!row) {
      throw new Error(`Material ${externalCode} não encontrado`);
    }
    return row.content_text;
  } finally {
    db.close();
  }
}

/**
 * Confere cobertura contínua usando pontos de código Unicode, a mesma unidade
 * dos offsets gravados e do `substr` do SQLite.
 */
export function expectContiguous(text: string, units: ContextUnitView[]): void {
  expect(units.length).toBeGreaterThan(0);
  expect(units[0]!.startOffset).toBe(0);
  expect(units[units.length - 1]!.endOffset).toBe(countCodePoints(text));
  units.forEach((unit, index) => {
    expect(sliceCodePoints(text, unit.startOffset, unit.endOffset)).toBe(
      unit.excerptText,
    );
    if (index + 1 < units.length) {
      expect(unit.endOffset).toBe(units[index + 1]!.startOffset);
    }
  });
  expect(units.map((unit) => unit.excerptText).join('')).toBe(text);
}

export const SYNTHETIC_TXT = [
  'E01_SINTETICO',
  'Entrevista fictícia — participante P01 (dados inventados)',
  'Data: 01/01/2026',
  '',
  'Entrevistador: Como você avalia o acolhimento?',
  'Entrevistado: Foi acolhedor desde a chegada.',
  'O acolhimento começou na recepção.',
  '',
  'Entrevistador: E o acompanhamento?',
  'Entrevistado: Notei continuidade no cuidado.',
  '',
].join('\n');

export const SYNTHETIC_PARAGRAPH_TXT = [
  'Primeiro parágrafo do relato fictício.',
  'Continuação do primeiro parágrafo.',
  '',
  'Segundo parágrafo.',
  '',
  'Terceiro parágrafo.',
].join('\n');

export const SYNTHETIC_DOCX_PARAGRAPHS: DocxParagraphFixture[] = [
  { text: 'E02_SINTETICO' },
  { text: 'Entrevista fictícia com perguntas em negrito.' },
  { text: '' },
  { text: 'Como você avalia o acolhimento?', bold: true },
  { text: 'Foi acolhedor. A recepção explicou o fluxo.' },
  { text: '' },
  { text: 'E o acompanhamento?', bold: true },
  { text: 'Notei continuidade no cuidado.' },
];
