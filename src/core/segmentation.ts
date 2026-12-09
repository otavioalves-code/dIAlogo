import {
  codePointOffsetToUtf16,
  countCodePoints,
  sliceCodePoints,
  utf16OffsetToCodePoint,
} from './normalize';
import type { TurnMarkers } from './types';

/**
 * Marcadores de turno iniciais. O pesquisador pode ajustar as duas listas na importação.
 * `E` e `P` são tratados por padrão como pergunta e resposta, respectivamente.
 */
export const DEFAULT_TURN_MARKERS: TurnMarkers = {
  question: ['Entrevistador', 'Entrevistadora', 'Pesquisador', 'Pesquisadora', 'E'],
  answer: ['Entrevistado', 'Entrevistada', 'Participante', 'P'],
};

export interface ProposedContextUnit {
  startOffset: number;
  endOffset: number;
  speakerTurnNote: string;
}

export interface SegmentationInput {
  text: string;
  paragraphStarts: number[];
  boldParagraphStarts: number[];
  markers: TurnMarkers;
}

function cleanLabel(raw: string): string {
  return raw.trim().replace(/[:：]\s*$/, '').trim();
}

function cleanLabels(labels: string[] | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of labels ?? []) {
    if (typeof raw !== 'string') {
      continue;
    }
    const label = cleanLabel(raw);
    if (!label) {
      continue;
    }
    const key = label.toLocaleLowerCase('pt-BR');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(label);
  }
  return result;
}

/** Remove colchetes, vírgulas e duplicatas dos marcadores informados pela interface. */
export function normalizeMarkers(markers?: Partial<TurnMarkers>): TurnMarkers {
  return {
    question: cleanLabels(markers?.question ?? DEFAULT_TURN_MARKERS.question),
    answer: cleanLabels(markers?.answer ?? DEFAULT_TURN_MARKERS.answer),
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildLineRegex(labels: string[], flags: string): RegExp | null {
  const ordered = [...labels].sort((a, b) => b.length - a.length);
  if (ordered.length === 0) {
    return null;
  }
  return new RegExp(
    `^[ \\t]*(${ordered.map(escapeRegExp).join('|')})[ \\t]*:`,
    flags,
  );
}

function dedupeSorted(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function isValidOffset(offset: number, textLength: number): boolean {
  return Number.isInteger(offset) && offset >= 0 && offset < textLength;
}

function speakerNoteAt(
  text: string,
  start: number,
  question: string[],
  answer: string[],
): string {
  const regex = buildLineRegex([...question, ...answer], 'u');
  let lineStart = codePointOffsetToUtf16(text, start);
  while (lineStart <= text.length) {
    const lineEnd = text.indexOf('\n', lineStart);
    const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
    if (line.trim() !== '') {
      const match = regex?.exec(line);
      return match?.[1] ?? '';
    }
    if (lineEnd === -1) {
      return '';
    }
    lineStart = lineEnd + 1;
  }
  return '';
}

/**
 * Heurística determinística em duas camadas, sem IA:
 * 1. turnos de fala (marcadores configuráveis ou negrito no `.docx`);
 * 2. reserva por parágrafos quando não há marcadores identificáveis.
 *
 * As unidades cobrem `[0, text.length)` de forma contínua e exata, sem remover
 * nenhum caractere — inclusive o trecho introdutório anterior à primeira pergunta.
 */
export function proposeContextUnits(input: SegmentationInput): ProposedContextUnit[] {
  const { text, paragraphStarts, boldParagraphStarts } = input;
  const markers = normalizeMarkers(input.markers);
  const textLength = countCodePoints(text);
  if (textLength === 0) {
    return [];
  }

  const questionLabels = new Set(
    markers.question.map((label) => label.toLocaleLowerCase('pt-BR')),
  );
  const allLabels = [...markers.question, ...markers.answer];

  const questionStarts: number[] = [];
  const turnRegex = buildLineRegex(allLabels, 'gmu');
  if (turnRegex) {
    let match: RegExpExecArray | null;
    while ((match = turnRegex.exec(text)) !== null) {
      const label = (match[1] ?? '').toLocaleLowerCase('pt-BR');
      if (questionLabels.has(label)) {
        questionStarts.push(utf16OffsetToCodePoint(text, match.index));
      }
      if (match.index === turnRegex.lastIndex) {
        turnRegex.lastIndex += 1;
      }
    }
  }

  const boldStarts = boldParagraphStarts.filter((offset) =>
    isValidOffset(offset, textLength),
  );
  const boldStartSet = new Set(boldStarts);

  let boundaries = dedupeSorted(
    [...questionStarts, ...boldStarts].filter((offset) =>
      isValidOffset(offset, textLength),
    ),
  );

  if (boundaries.length === 0) {
    boundaries = dedupeSorted(
      paragraphStarts.filter((offset) => isValidOffset(offset, textLength)),
    );
  }

  if (boundaries.length === 0) {
    return [{ startOffset: 0, endOffset: textLength, speakerTurnNote: '' }];
  }

  let hasIntroduction = false;
  const firstBoundary = boundaries[0]!;
  if (firstBoundary !== 0) {
    if (sliceCodePoints(text, 0, firstBoundary).trim() !== '') {
      boundaries.unshift(0);
      hasIntroduction = true;
    } else {
      boundaries[0] = 0;
    }
  }

  const units: ProposedContextUnit[] = [];
  for (let index = 0; index < boundaries.length; index += 1) {
    const startOffset = boundaries[index]!;
    const endOffset =
      index + 1 < boundaries.length ? boundaries[index + 1]! : textLength;
    if (endOffset <= startOffset) {
      continue;
    }
    const noteAtStart = speakerNoteAt(
      text,
      startOffset,
      markers.question,
      markers.answer,
    );
    const speakerTurnNote =
      noteAtStart ||
      (boldStartSet.has(startOffset) ? 'pergunta em negrito' : '') ||
      (startOffset === 0 && hasIntroduction ? 'abertura' : '');
    units.push({ startOffset, endOffset, speakerTurnNote });
  }

  return units;
}
