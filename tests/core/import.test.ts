import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DialogoProject } from '../../src/core/project';
import { UserFacingError } from '../../src/core/errors';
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

function sha256(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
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

describe('importação de Material de Pesquisa', () => {
  it('normaliza .txt para UTF-8 sem BOM, quebras \\n e Unicode NFC e grava metadados exatos', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = startProject(directory);
    const raw =
      '\uFEFFEntrevistador: Ac\u0327a\u0303o?\r\nEntrevistado: Sim, corac\u0327a\u0303o.\r\n';
    const expected = 'Entrevistador: Ação?\nEntrevistado: Sim, coração.\n';
    const materialPath = writeTxt(directory, 'entrevista-sintetica.txt', raw);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });

    expect(material.externalCode).toBe('E01');
    expect(material.title).toBe('entrevista-sintetica');
    expect(material.charLength).toBe([...expected].length);
    expect(material.contentSha256).toBe(sha256(expected));
    expect(material.contextUnitCount).toBe(1);

    const rawDb = openRawDatabase(project.filePath);
    try {
      const row = rawDb
        .prepare(
          'SELECT content_text, char_length, content_sha256, metadata_json FROM research_materials WHERE id = ?',
        )
        .get(material.id) as {
        content_text: string;
        char_length: number;
        content_sha256: string;
        metadata_json: string;
      };
      expect(row.content_text).toBe(expected);
      expect(row.content_text).not.toContain('\r');
      expect(row.content_text.startsWith('\uFEFF')).toBe(false);
      expect(row.char_length).toBe([...expected].length);
      expect(row.content_sha256).toBe(sha256(expected));

      const metadata = JSON.parse(row.metadata_json) as {
        source_file_name?: string;
        turn_markers?: { question?: string[] };
      };
      expect(metadata.source_file_name).toBe(path.basename(materialPath));
      expect(metadata.turn_markers?.question).toEqual(
        expect.arrayContaining(['Entrevistador', 'E']),
      );
    } finally {
      rawDb.close();
    }
  });

  it('aceita múltiplos materiais sintéticos no mesmo projeto e sugere o próximo código', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = startProject(directory);
    const txtPath = writeTxt(directory, 'entrevista-1.txt', SYNTHETIC_TXT);
    const docxPath = await writeDocx(
      directory,
      'entrevista-2.docx',
      SYNTHETIC_DOCX_PARAGRAPHS,
    );

    expect(project.nextExternalCode()).toBe('E01');
    const first = await project.importMaterial({
      filePath: txtPath,
      externalCode: project.nextExternalCode(),
    });
    expect(first.externalCode).toBe('E01');

    expect(project.nextExternalCode()).toBe('E02');
    const second = await project.importMaterial({
      filePath: docxPath,
      externalCode: project.nextExternalCode(),
      title: 'Entrevista com negrito',
    });
    expect(second.externalCode).toBe('E02');
    expect(second.title).toBe('Entrevista com negrito');
    expect(second.contextUnitCount).toBeGreaterThan(1);

    expect(project.listMaterials().map((item) => item.externalCode)).toEqual([
      'E01',
      'E02',
    ]);
    expect(project.nextExternalCode()).toBe('E03');
  });

  it('recusa código sintético repetido com mensagem em linguagem simples', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = startProject(directory);
    const txtPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);

    await project.importMaterial({ filePath: txtPath, externalCode: 'E01' });

    await expect(
      project.importMaterial({ filePath: txtPath, externalCode: 'E01' }),
    ).rejects.toThrow(/já existe um material de pesquisa com o código E01/i);
  });

  it('recusa formatos não suportados e arquivos inexistentes', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = startProject(directory);
    const markdown = writeTxt(directory, 'entrevista.md', '# Não aceito');

    await expect(
      project.importMaterial({ filePath: markdown, externalCode: 'E01' }),
    ).rejects.toBeInstanceOf(UserFacingError);

    await expect(
      project.importMaterial({
        filePath: path.join(directory, 'nao-existe.txt'),
        externalCode: 'E01',
      }),
    ).rejects.toThrow(/não encontrado/i);
  });

  it('importa .docx com parágrafos e perguntas em negrito', async () => {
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

    expect(material.externalCode).toBe('E02');
    expect(material.contextUnitCount).toBe(units.length);
    expect(units.length).toBe(3);
    expect(units.map((unit) => unit.excerptText).join('')).toContain(
      'Notei continuidade no cuidado.',
    );
    expect(units.map((unit) => unit.excerptText).join('')).toContain(
      'Foi acolhedor. A recepção explicou o fluxo.',
    );
  });
});
