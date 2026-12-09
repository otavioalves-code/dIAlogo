import { afterEach, describe, expect, it } from 'vitest';
import type { DialogoProject } from '../../src/core/project';
import { countCodePoints } from '../../src/core/normalize';
import {
  SYNTHETIC_DOCX_PARAGRAPHS,
  SYNTHETIC_PARAGRAPH_TXT,
  SYNTHETIC_TXT,
  cleanupTestState,
  createSyntheticProject,
  expectContiguous,
  openRawDatabase,
  readMaterialContent,
  tempDir,
  writeDocx,
  writeTxt,
} from './helpers';

const opened: DialogoProject[] = [];
const directories: string[] = [];

afterEach(() => {
  cleanupTestState(opened, directories);
});

describe('divisão inicial em Unidades de Contexto', () => {
  it('agrupa cada pergunta com a resposta inteira e preserva o texto introdutório no topo', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = createSyntheticProject(directory, opened);
    const materialPath = writeTxt(directory, 'entrevista.txt', SYNTHETIC_TXT);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = readMaterialContent(project.filePath, 'E01');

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
    const project = createSyntheticProject(directory, opened);
    const text = SYNTHETIC_PARAGRAPH_TXT;
    const materialPath = writeTxt(directory, 'sem-marcadores.txt', text);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = readMaterialContent(project.filePath, 'E01');

    expect(units.length).toBe(3);
    expectContiguous(content, units);
    expect(units[0]!.excerptText).toContain('Primeiro parágrafo do relato fictício.');
    expect(units[0]!.excerptText).toContain('Continuação do primeiro parágrafo.');
    expect(units[1]!.excerptText).toContain('Segundo parágrafo.');
    expect(units[2]!.excerptText).toContain('Terceiro parágrafo.');
    expect(units[0]!.speakerTurnNote).toBe('');
  });

  it('aceita marcadores de turno personalizados informados na importação', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = createSyntheticProject(directory, opened);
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
    const content = readMaterialContent(project.filePath, 'E01');

    expect(units.length).toBe(3);
    expectContiguous(content, units);
    expect(units[0]!.speakerTurnNote).toBe('abertura');
    expect(units[1]!.speakerTurnNote).toBe('Mod');
    expect(units[1]!.excerptText).toContain('Foi tranquila e explicativa.');
    expect(units[2]!.excerptText).toContain('Mais tempo de escuta.');
  });

  it('reconhece os marcadores curtos padrão E: e P:', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = createSyntheticProject(directory, opened);
    const text = [
      'E01_SINTETICO',
      '',
      'E: Como foi a consulta?',
      'P: Foi tranquila.',
      '',
      'E: Algo a melhorar?',
      'P: Mais tempo de escuta.',
      '',
    ].join('\n');
    const materialPath = writeTxt(directory, 'marcadores-curtos.txt', text);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = readMaterialContent(project.filePath, 'E01');

    expect(units.length).toBe(3);
    expectContiguous(content, units);
    expect(units[0]!.speakerTurnNote).toBe('abertura');
    expect(units[1]!.speakerTurnNote).toBe('E');
    expect(units[1]!.excerptText.startsWith('E: Como foi a consulta?')).toBe(true);
    expect(units[1]!.excerptText).toContain('Foi tranquila.');
    expect(units[2]!.excerptText).toContain('Mais tempo de escuta.');
  });

  it('grava offsets em pontos de código Unicode, iguais ao length() e ao substr do SQLite', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = createSyntheticProject(directory, opened);
    const text = [
      'E01_SINTETICO 😀',
      '',
      'Entrevistador: Pergunta fictícia?',
      'Entrevistado: Resposta fictícia 😀.',
      '',
    ].join('\n');
    const materialPath = writeTxt(directory, 'emoji.txt', text);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = readMaterialContent(project.filePath, 'E01');

    expect(material.charLength).toBe(countCodePoints(text));
    expectContiguous(content, units);
    expect(units[1]!.startOffset).toBe(
      countCodePoints(text.slice(0, text.indexOf('Entrevistador:'))),
    );

    const db = openRawDatabase(project.filePath);
    try {
      const lengths = db
        .prepare(
          'SELECT char_length, length(content_text) AS sqlite_length FROM research_materials WHERE id = ?',
        )
        .get(material.id) as {
        char_length: number;
        sqlite_length: number;
      };
      expect(lengths.char_length).toBe(lengths.sqlite_length);

      const rows = db
        .prepare(
          `SELECT cu.start_offset, cu.end_offset, cu.excerpt_text,
                  substr(m.content_text, cu.start_offset + 1,
                         cu.end_offset - cu.start_offset) AS sqlite_slice
           FROM context_units cu
           JOIN research_materials m ON m.id = cu.research_material_id
           WHERE cu.research_material_id = ?
           ORDER BY cu.sequence_num`,
        )
        .all(material.id) as Array<{
        start_offset: number;
        end_offset: number;
        excerpt_text: string;
        sqlite_slice: string;
      }>;
      expect(rows.length).toBe(units.length);
      for (const row of rows) {
        expect(row.sqlite_slice).toBe(row.excerpt_text);
      }
    } finally {
      db.close();
    }
  });

  it('trata perguntas em negrito no .docx como início de Unidade de Contexto', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = createSyntheticProject(directory, opened);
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
    const content = readMaterialContent(project.filePath, 'E02');

    expect(units.length).toBe(3);
    expectContiguous(content, units);
    expect(units[0]!.speakerTurnNote).toBe('abertura');
    expect(units[1]!.speakerTurnNote).toBe('pergunta em negrito');
    expect(units[1]!.excerptText.startsWith('Como você avalia o acolhimento?')).toBe(
      true,
    );
    expect(units[1]!.excerptText).toContain('Foi acolhedor.');
    expect(units[2]!.speakerTurnNote).toBe('pergunta em negrito');
    expect(units[2]!.excerptText.startsWith('E o acompanhamento?')).toBe(true);
    expect(units[2]!.excerptText).toContain('Notei continuidade no cuidado.');
  });

  it('reconhece as formas femininas padrão de entrevistadora e participante', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = createSyntheticProject(directory, opened);
    const text = [
      'Relato fictício.',
      '',
      'Entrevistadora: Como foi o atendimento?',
      'Participante: Foi cuidadoso.',
      '',
      'Pesquisadora: Algo a melhorar?',
      'Participante: Menos espera.',
      '',
    ].join('\n');
    const materialPath = writeTxt(directory, 'feminino.txt', text);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = readMaterialContent(project.filePath, 'E01');

    expect(units.length).toBe(3);
    expectContiguous(content, units);
    expect(units[1]!.speakerTurnNote).toBe('Entrevistadora');
    expect(units[2]!.speakerTurnNote).toBe('Pesquisadora');
  });

  it('junta linhas em branco iniciais ao primeiro bloco sem criar abertura vazia', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = createSyntheticProject(directory, opened);
    const text = '\n\nEntrevistador: Pergunta?\nEntrevistado: Resposta.';
    const materialPath = writeTxt(directory, 'com-espacos.txt', text);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = readMaterialContent(project.filePath, 'E01');

    expect(units.length).toBe(1);
    expectContiguous(content, units);
    expect(units[0]!.startOffset).toBe(0);
    expect(units[0]!.speakerTurnNote).toBe('Entrevistador');
  });

  it('não cria bloco introdutório quando a primeira pergunta já começa no início', async () => {
    const directory = tempDir();
    directories.push(directory);
    const project = createSyntheticProject(directory, opened);
    const text =
      'Entrevistador: Primeira pergunta?\nEntrevistado: Primeira resposta.';
    const materialPath = writeTxt(directory, 'inicio.txt', text);

    const material = await project.importMaterial({
      filePath: materialPath,
      externalCode: 'E01',
    });
    const units = project.listContextUnits(material.id);
    const content = readMaterialContent(project.filePath, 'E01');

    expect(units.length).toBe(1);
    expectContiguous(content, units);
    expect(units[0]!.excerptText.startsWith('Entrevistador:')).toBe(true);
  });
});
