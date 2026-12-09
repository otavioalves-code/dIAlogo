import type { DatabaseSync } from 'node:sqlite';
import { createId } from './ids';
import { UserFacingError, MATERIAL_NOT_FOUND_MESSAGE } from './errors';
import { inTransaction } from './database';
import { countCodePoints, sliceCodePoints } from './normalize';
import type { ContextUnitView } from './types';
import type { ProposedContextUnit } from './segmentation';

interface ContextUnitRow {
  id: string;
  research_material_id: string;
  sequence_num: number;
  start_offset: number;
  end_offset: number;
  excerpt_text: string;
  speaker_turn_note: string;
}

function readRows(db: DatabaseSync, materialId: string): ContextUnitRow[] {
  return db
    .prepare(
      `SELECT id, research_material_id, sequence_num, start_offset, end_offset,
              excerpt_text, speaker_turn_note
       FROM context_units
       WHERE research_material_id = ?
       ORDER BY sequence_num ASC`,
    )
    .all(materialId) as unknown as ContextUnitRow[];
}

export function displayContextUnitId(sequenceNum: number): string {
  return `CU-${String(sequenceNum).padStart(3, '0')}`;
}

function toView(row: ContextUnitRow): ContextUnitView {
  return {
    id: row.id,
    displayId: displayContextUnitId(row.sequence_num),
    sequenceNum: row.sequence_num,
    startOffset: row.start_offset,
    endOffset: row.end_offset,
    excerptText: row.excerpt_text,
    speakerTurnNote: row.speaker_turn_note,
  };
}

export function readMaterialText(db: DatabaseSync, materialId: string): string {
  const row = db
    .prepare('SELECT content_text FROM research_materials WHERE id = ?')
    .get(materialId) as { content_text?: string } | undefined;
  if (!row || typeof row.content_text !== 'string') {
    throw new UserFacingError(MATERIAL_NOT_FOUND_MESSAGE);
  }
  return row.content_text;
}

export function listContextUnits(
  db: DatabaseSync,
  materialId: string,
): ContextUnitView[] {
  return readRows(db, materialId).map(toView);
}

function validateBoundaries(boundaries: number[], textLength: number): number[] {
  if (!Array.isArray(boundaries) || boundaries.length === 0) {
    throw new UserFacingError(
      'É preciso manter pelo menos uma Unidade de Contexto no material.',
    );
  }
  const values = boundaries.map((value) => Number(value));
  if (values.some((value) => !Number.isInteger(value))) {
    throw new UserFacingError('As posições das divisórias precisam ser números inteiros.');
  }
  if (values[0] !== 0) {
    throw new UserFacingError(
      'A primeira Unidade de Contexto precisa começar no início do texto.',
    );
  }
  for (let index = 1; index < values.length; index += 1) {
    if (values[index]! <= values[index - 1]!) {
      throw new UserFacingError(
        'As divisórias precisam estar em ordem e não podem criar Unidades de Contexto vazias.',
      );
    }
  }
  if (values[values.length - 1]! >= textLength) {
    throw new UserFacingError(
      'A última divisória precisa ficar antes do fim do texto, para não criar uma Unidade de Contexto vazia.',
    );
  }
  return values;
}

function insertDrafts(
  db: DatabaseSync,
  materialId: string,
  text: string,
  drafts: Array<{ startOffset: number; endOffset: number; speakerTurnNote: string }>,
): void {
  const insert = db.prepare(
    `INSERT INTO context_units
       (id, research_material_id, sequence_num, start_offset, end_offset, excerpt_text, speaker_turn_note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  drafts.forEach((draft, index) => {
    insert.run(
      createId(),
      materialId,
      index + 1,
      draft.startOffset,
      draft.endOffset,
      sliceCodePoints(text, draft.startOffset, draft.endOffset),
      draft.speakerTurnNote,
    );
  });
}

export function insertProposedUnits(
  db: DatabaseSync,
  materialId: string,
  text: string,
  units: ProposedContextUnit[],
): void {
  if (units.length === 0) {
    throw new UserFacingError(
      'Não foi possível dividir o material em Unidades de Contexto.',
    );
  }
  let expectedStart = 0;
  const textLength = countCodePoints(text);
  for (const unit of units) {
    if (
      unit.startOffset !== expectedStart ||
      unit.endOffset <= unit.startOffset ||
      unit.endOffset > textLength
    ) {
      throw new UserFacingError(
        'A divisão proposta não cobre o texto de forma contínua. Tente importar novamente o material.',
      );
    }
    expectedStart = unit.endOffset;
  }
  if (expectedStart !== textLength) {
    throw new UserFacingError(
      'A divisão proposta não cobre o texto até o final. Tente importar novamente o material.',
    );
  }
  insertDrafts(db, materialId, text, units);
}

function replaceWithBoundaries(
  db: DatabaseSync,
  materialId: string,
  text: string,
  boundaries: number[],
): ContextUnitView[] {
  const textLength = countCodePoints(text);
  const values = validateBoundaries(boundaries, textLength);
  const notesByStart = new Map<number, string>();
  for (const row of readRows(db, materialId)) {
    notesByStart.set(row.start_offset, row.speaker_turn_note);
  }

  const drafts = values.map((startOffset, index) => ({
    startOffset,
    endOffset: index + 1 < values.length ? values[index + 1]! : textLength,
    speakerTurnNote: notesByStart.get(startOffset) ?? '',
  }));

  try {
    inTransaction(db, () => {
      db.prepare('DELETE FROM context_units WHERE research_material_id = ?').run(
        materialId,
      );
      insertDrafts(db, materialId, text, drafts);
    });
  } catch (error) {
    if (
      error instanceof Error &&
      /FOREIGN KEY constraint failed/i.test(error.message)
    ) {
      throw new UserFacingError(
        'Este material já tem Unidades de Registro vinculadas. Reorganize as Unidades de Contexto apenas antes da codificação.',
      );
    }
    throw error;
  }

  return listContextUnits(db, materialId);
}

export function updateBoundaries(
  db: DatabaseSync,
  materialId: string,
  boundaries: number[],
): ContextUnitView[] {
  const text = readMaterialText(db, materialId);
  return replaceWithBoundaries(db, materialId, text, boundaries);
}

export function mergeWithPrevious(
  db: DatabaseSync,
  materialId: string,
  unitId: string,
): ContextUnitView[] {
  const rows = readRows(db, materialId);
  const index = rows.findIndex((row) => row.id === unitId);
  if (index === -1) {
    throw new UserFacingError('Unidade de Contexto não encontrada.');
  }
  if (index === 0) {
    throw new UserFacingError(
      'A primeira Unidade de Contexto não tem uma anterior para juntar.',
    );
  }
  const text = readMaterialText(db, materialId);
  const boundaries = rows.map((row) => row.start_offset);
  boundaries.splice(index, 1);
  return replaceWithBoundaries(db, materialId, text, boundaries);
}

export function splitAtOffset(
  db: DatabaseSync,
  materialId: string,
  offset: number,
): ContextUnitView[] {
  if (!Number.isInteger(offset)) {
    throw new UserFacingError('Escolha um ponto válido do texto para separar.');
  }
  const rows = readRows(db, materialId);
  const index = rows.findIndex(
    (row) => offset > row.start_offset && offset < row.end_offset,
  );
  if (index === -1) {
    throw new UserFacingError(
      'Escolha um ponto dentro de uma Unidade de Contexto (o início da seleção precisa estar no meio dela).',
    );
  }
  const text = readMaterialText(db, materialId);
  const boundaries = rows.map((row) => row.start_offset);
  boundaries.splice(index + 1, 0, offset);
  return replaceWithBoundaries(db, materialId, text, boundaries);
}

export function moveBoundary(
  db: DatabaseSync,
  materialId: string,
  unitId: string,
  offset: number,
): ContextUnitView[] {
  if (!Number.isInteger(offset)) {
    throw new UserFacingError('A divisória precisa apontar para uma posição válida do texto.');
  }
  const rows = readRows(db, materialId);
  const index = rows.findIndex((row) => row.id === unitId);
  if (index === -1) {
    throw new UserFacingError('Unidade de Contexto não encontrada.');
  }
  if (index === 0) {
    throw new UserFacingError(
      'A primeira divisória é o início do material e não pode ser movida.',
    );
  }
  const text = readMaterialText(db, materialId);
  const lower = rows[index - 1]!.start_offset + 1;
  const upperExclusive =
    index + 1 < rows.length
      ? rows[index + 1]!.start_offset
      : countCodePoints(text);
  const target = Math.min(Math.max(offset, lower), upperExclusive - 1);

  if (target === rows[index]!.start_offset) {
    return listContextUnits(db, materialId);
  }

  const boundaries = rows.map((row) => row.start_offset);
  boundaries[index] = target;
  return replaceWithBoundaries(db, materialId, text, boundaries);
}
