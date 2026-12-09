import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Document, Packer, Paragraph, TextRun } from 'docx';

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
