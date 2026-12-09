import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DialogoProject } from '../../src/core/project';
import { DEFAULT_TURN_MARKERS } from '../../src/core/segmentation';
import { UserFacingError } from '../../src/core/errors';
import {
  SYNTHETIC_TXT,
  newProjectFile,
  openRawDatabase,
  tempDir,
  writeTxt,
} from './helpers';

const opened: DialogoProject[] = [];
const directories: string[] = [];

function projectAt(directory: string, name = 'projeto'): string {
  const filePath = newProjectFile(directory, name);
  opened.push(
    DialogoProject.create({
      filePath,
      title: 'Pesquisa sintética',
      researchObjective: 'Compreender o acolhimento (dados fictícios).',
      methodologyNotes: 'Análise de Conteúdo segundo Bardin.',
    }),
  );
  return filePath;
}

afterEach(() => {
  for (const project of opened.splice(0)) {
    try {
      project.close();
    } catch {
      // Já fechado pelo próprio teste.
    }
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('projeto local (.dialogo.sqlite)', () => {
  it('cria o arquivo, grava os dados do projeto e reabre o mesmo conteúdo', () => {
    const directory = tempDir();
    directories.push(directory);
    const filePath = projectAt(directory);

    const created = opened[0]!;
    const details = created.getDetails();
    expect(details.title).toBe('Pesquisa sintética');
    expect(details.researchObjective).toContain('acolhimento');
    expect(details.methodologyNotes).toContain('Bardin');
    expect(details.filePath).toBe(filePath);
    expect(created.listMaterials()).toEqual([]);
    expect(created.nextExternalCode()).toBe('E01');

    created.close();
    opened.splice(0, 1);

    const reopened = DialogoProject.open(filePath);
    opened.push(reopened);
    expect(reopened.getDetails()).toMatchObject({
      id: details.id,
      title: 'Pesquisa sintética',
      filePath,
    });
  });

  it('recusa criar por cima de um arquivo existente', () => {
    const directory = tempDir();
    directories.push(directory);
    const filePath = projectAt(directory);
    opened[0]!.close();
    opened.splice(0, 1);

    expect(() =>
      DialogoProject.create({
        filePath,
        title: 'Outro projeto',
        researchObjective: '',
        methodologyNotes: '',
      }),
    ).toThrow(UserFacingError);
  });

  it('recusa abrir um arquivo que não é um projeto dIAlogo', () => {
    const directory = tempDir();
    directories.push(directory);
    const filePath = writeTxt(directory, 'falso.dialogo.sqlite', 'isto não é sqlite');

    expect(() => DialogoProject.open(filePath)).toThrow(/não é um banco de dados/i);
  });

  it('aplica as diretivas obrigatórias e cria apenas tabelas STRICT do esquema base', () => {
    const directory = tempDir();
    directories.push(directory);
    projectAt(directory);

    const diagnostics = opened[0]!.getStorageDiagnostics();
    expect(diagnostics.foreignKeys).toBe(1);
    expect(diagnostics.journalMode.toLowerCase()).toBe('wal');
    expect(diagnostics.synchronous).toBe(1);
    expect(diagnostics.strictTables).toEqual(
      expect.arrayContaining([
        'projects',
        'research_materials',
        'context_units',
        'registration_units',
        'categories',
        'codes',
        'ai_suggestions',
        'unit_codes',
        'quarantined_suggestions',
        'researcher_decisions_log',
      ]),
    );
    expect(diagnostics.strictTables).not.toContain('sqlite_sequence');
  });

  it('bloqueia alteração do texto ou do SHA-256 depois de demarcar Unidades de Contexto', async () => {
    const directory = tempDir();
    directories.push(directory);
    const filePath = projectAt(directory);
    const materialPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);

    await opened[0]!.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    opened[0]!.close();
    opened.splice(0, 1);

    const raw = openRawDatabase(filePath);
    try {
      expect(() =>
        raw
          .prepare('UPDATE research_materials SET content_text = ? WHERE external_code = ?')
          .run('texto adulterado', 'E01'),
      ).toThrow(/imutavel/i);
      expect(() =>
        raw
          .prepare('UPDATE research_materials SET content_sha256 = ? WHERE external_code = ?')
          .run('0'.repeat(64), 'E01'),
      ).toThrow(/imutavel/i);
      expect(() =>
        raw
          .prepare('UPDATE research_materials SET title = ? WHERE external_code = ?')
          .run('Título revisado', 'E01'),
      ).not.toThrow();
    } finally {
      raw.close();
    }
  });

  it('expõe marcadores de turno iniciais configuráveis', () => {
    expect(DEFAULT_TURN_MARKERS.question).toEqual(
      expect.arrayContaining(['Entrevistador', 'Pesquisador', 'E']),
    );
    expect(DEFAULT_TURN_MARKERS.answer).toEqual(
      expect.arrayContaining(['Entrevistado', 'Participante', 'P']),
    );
  });

  it('gera SHA-256 independente do texto normalizado gravado', async () => {
    const directory = tempDir();
    directories.push(directory);
    const filePath = projectAt(directory);
    const materialPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);
    const material = await opened[0]!.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });

    opened[0]!.close();
    opened.splice(0, 1);

    const raw = openRawDatabase(filePath);
    try {
      const row = raw
        .prepare(
          'SELECT content_text, char_length, content_sha256 FROM research_materials WHERE id = ?',
        )
        .get(material.id) as {
        content_text: string;
        char_length: number;
        content_sha256: string;
      };
      expect(material.contentSha256).toBe(row.content_sha256);
      expect(row.content_sha256).toBe(
        createHash('sha256').update(Buffer.from(row.content_text, 'utf8')).digest('hex'),
      );
      expect(row.char_length).toBe([...row.content_text].length);
    } finally {
      raw.close();
    }
  });
});
