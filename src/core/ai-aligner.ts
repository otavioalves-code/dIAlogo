import type { AiCandidateUnit } from './types';
import {
  codePointOffsetToUtf16,
  countCodePoints,
  sliceCodePoints,
  utf16OffsetToCodePoint,
} from './text-offsets';

export type AlignmentMode =
  | 'EXACT_MATCH'
  | 'EXACT_MATCH_DISAMBIGUATED'
  | 'NORMALIZED_RECONSTRUCTED';

export type AlignmentFailureReason =
  | 'QUARANTINED_PARAPHRASE'
  | 'QUARANTINED_AMBIGUOUS';

export interface AlignableContextUnit {
  id: string;
  displayId: string;
  startOffset: number;
  endOffset: number;
}

export interface AlignmentSuccess {
  ok: true;
  mode: AlignmentMode;
  /** Offsets em pontos de código Unicode sobre o texto imutável do material. */
  startOffset: number;
  endOffset: number;
  verbatimText: string;
  dice: number;
}

export interface AlignmentFailure {
  ok: false;
  reason: AlignmentFailureReason;
  detail: string;
  dice?: number;
}

export type AlignmentResult = AlignmentSuccess | AlignmentFailure;

interface LocalHit {
  start: number;
  end: number;
}

interface NormalizedText {
  text: string;
  /** Início (em pontos de código) de cada caractere normalizado no original. */
  starts: number[];
  /** Fim exclusivo (em pontos de código) de cada caractere normalizado. */
  ends: number[];
}

const TYPOGRAPHIC_MAP: Record<string, string> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201A': "'",
  '\u201B': "'",
  '\u201C': '"',
  '\u201D': '"',
  '\u201E': '"',
  '\u201F': '"',
  '\u00AB': '"',
  '\u00BB': '"',
  '\u2013': '-',
  '\u2014': '-',
  '\u2212': '-',
  '\u2010': '-',
  '\u2011': '-',
};

const ZERO_WIDTH = new Set(['\u200B', '\u200C', '\u200D', '\uFEFF']);

function isWhitespace(character: string): boolean {
  return /\s/u.test(character);
}

/**
 * Normaliza apenas diferenças tipográficas (espaços/quebras e aspas/travessões)
 * e mantém um mapa de cada caractere normalizado de volta ao original.
 */
export function normalizeTypographicWithMap(input: string): NormalizedText {
  const characters = Array.from(input);
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];

  let index = 0;
  while (index < characters.length) {
    const character = characters[index]!;
    if (isWhitespace(character)) {
      let runEnd = index + 1;
      while (
        runEnd < characters.length &&
        isWhitespace(characters[runEnd]!)
      ) {
        runEnd += 1;
      }
      text += ' ';
      starts.push(index);
      ends.push(runEnd);
      index = runEnd;
      continue;
    }
    if (ZERO_WIDTH.has(character)) {
      index += 1;
      continue;
    }
    const mapped = TYPOGRAPHIC_MAP[character] ?? character;
    text += mapped;
    starts.push(index);
    ends.push(index + 1);
    index += 1;
  }

  return { text, starts, ends };
}

export function normalizeTypographic(input: string): string {
  return normalizeTypographicWithMap(input).text;
}

function bigrams(input: string): string[] {
  const characters = Array.from(input);
  if (characters.length < 2) {
    return characters;
  }
  const result: string[] = [];
  for (let index = 0; index + 1 < characters.length; index += 1) {
    result.push(`${characters[index]}${characters[index + 1]}`);
  }
  return result;
}

/**
 * Similaridade Sørensen-Dice sobre bigramas. 1 significa textos idênticos;
 * 0 significa nenhum bigrama em comum.
 */
export function diceSimilarity(left: string, right: string): number {
  if (left === right) {
    return 1;
  }
  const leftBigrams = bigrams(left);
  const rightBigrams = bigrams(right);
  if (leftBigrams.length === 0 || rightBigrams.length === 0) {
    return 0;
  }
  const counts = new Map<string, number>();
  for (const bigram of leftBigrams) {
    counts.set(bigram, (counts.get(bigram) ?? 0) + 1);
  }
  let intersection = 0;
  for (const bigram of rightBigrams) {
    const remaining = counts.get(bigram) ?? 0;
    if (remaining > 0) {
      counts.set(bigram, remaining - 1);
      intersection += 1;
    }
  }
  return (2 * intersection) / (leftBigrams.length + rightBigrams.length);
}

function exactOccurrences(excerpt: string, quote: string): LocalHit[] {
  if (quote.length === 0) {
    return [];
  }
  const hits: LocalHit[] = [];
  let from = 0;
  while (from <= excerpt.length) {
    const found = excerpt.indexOf(quote, from);
    if (found === -1) {
      break;
    }
    hits.push({
      start: utf16OffsetToCodePoint(excerpt, found),
      end: utf16OffsetToCodePoint(excerpt, found + quote.length),
    });
    from = found + 1;
  }
  return hits;
}

function normalizedOccurrences(
  normalized: NormalizedText,
  normalizedQuote: string,
): LocalHit[] {
  if (normalizedQuote.length === 0) {
    return [];
  }
  const hits: LocalHit[] = [];
  const quoteLength = countCodePoints(normalizedQuote);
  let from = 0;
  while (from <= normalized.text.length) {
    const found = normalized.text.indexOf(normalizedQuote, from);
    if (found === -1) {
      break;
    }
    // `indexOf` devolve índice UTF-16; o mapa usa pontos de código Unicode.
    const firstIndex = utf16OffsetToCodePoint(normalized.text, found);
    const lastIndex = firstIndex + quoteLength - 1;
    const first = normalized.starts[firstIndex];
    const last = normalized.ends[lastIndex];
    if (first !== undefined && last !== undefined) {
      hits.push({ start: first, end: last });
    }
    from = found + 1;
  }
  return hits;
}

function anchorScore(
  excerpt: string,
  hit: LocalHit,
  prefixAnchor: string | null,
  suffixAnchor: string | null,
): number {
  let score = 0;
  const normalizedPrefix = prefixAnchor
    ? normalizeTypographic(prefixAnchor).trim()
    : '';
  const normalizedSuffix = suffixAnchor
    ? normalizeTypographic(suffixAnchor).trim()
    : '';

  if (normalizedPrefix) {
    const before = normalizeTypographic(
      sliceCodePoints(excerpt, 0, hit.start),
    ).trimEnd();
    if (before.endsWith(normalizedPrefix)) {
      score += 2;
    }
  }
  if (normalizedSuffix) {
    const after = normalizeTypographic(
      sliceCodePoints(excerpt, hit.end, countCodePoints(excerpt)),
    ).trimStart();
    if (after.startsWith(normalizedSuffix)) {
      score += 2;
    }
  }
  return score;
}

function chooseBestHit(
  excerpt: string,
  hits: LocalHit[],
  candidate: AiCandidateUnit,
): { hit: LocalHit; disambiguated: boolean } | { ambiguous: true } {
  if (hits.length === 1) {
    return { hit: hits[0]!, disambiguated: false };
  }
  const scores = hits.map((hit) =>
    anchorScore(
      excerpt,
      hit,
      candidate.prefix_anchor,
      candidate.suffix_anchor,
    ),
  );
  const best = Math.max(...scores);
  const bestHits = hits.filter((_hit, index) => scores[index] === best);
  if (bestHits.length !== 1) {
    return { ambiguous: true };
  }
  return { hit: bestHits[0]!, disambiguated: true };
}

/**
 * Camada 3: localiza a citação literal dentro da Unidade de Contexto e devolve
 * offsets absolutos sobre o texto imutável do material.
 *
 * Nunca aceita um trecho que não exista no texto: quando a citação não é
 * encontrada (ou é ambígua), o item vai para quarentena.
 */
export function alignCandidate(
  materialText: string,
  contextUnit: AlignableContextUnit,
  candidate: AiCandidateUnit,
): AlignmentResult {
  const excerpt = sliceCodePoints(
    materialText,
    contextUnit.startOffset,
    contextUnit.endOffset,
  );
  const quote = candidate.verbatim_quote;

  if (quote.trim() === '') {
    return {
      ok: false,
      reason: 'QUARANTINED_PARAPHRASE',
      detail: 'A citação devolvida pela IA está vazia.',
    };
  }

  const exactHits = exactOccurrences(excerpt, quote);
  if (exactHits.length > 0) {
    const chosen = chooseBestHit(excerpt, exactHits, candidate);
    if ('ambiguous' in chosen) {
      return {
        ok: false,
        reason: 'QUARANTINED_AMBIGUOUS',
        detail:
          'A citação aparece mais de uma vez na Unidade de Contexto e os âncoras não permitiram escolher uma ocorrência.',
      };
    }
    const startOffset = contextUnit.startOffset + chosen.hit.start;
    const endOffset = contextUnit.startOffset + chosen.hit.end;
    return {
      ok: true,
      mode: chosen.disambiguated
        ? 'EXACT_MATCH_DISAMBIGUATED'
        : 'EXACT_MATCH',
      startOffset,
      endOffset,
      verbatimText: sliceCodePoints(materialText, startOffset, endOffset),
      dice: 1,
    };
  }

  const normalizedExcerpt = normalizeTypographicWithMap(excerpt);
  const normalizedQuote = normalizeTypographic(quote).trim();
  const normalizedHits = normalizedOccurrences(
    normalizedExcerpt,
    normalizedQuote,
  );

  if (normalizedHits.length === 0) {
    return {
      ok: false,
      reason: 'QUARANTINED_PARAPHRASE',
      detail:
        'A citação não foi localizada literalmente na Unidade de Contexto, mesmo após normalização tipográfica.',
      dice: 0,
    };
  }

  const chosen = chooseBestHit(excerpt, normalizedHits, candidate);
  if ('ambiguous' in chosen) {
    return {
      ok: false,
      reason: 'QUARANTINED_AMBIGUOUS',
      detail:
        'A citação normalizada aparece mais de uma vez na Unidade de Contexto e os âncoras não permitiram escolher uma ocorrência.',
    };
  }

  const localStart = chosen.hit.start;
  const localEnd = chosen.hit.end;
  const startOffset = contextUnit.startOffset + localStart;
  const endOffset = contextUnit.startOffset + localEnd;
  const verbatimText = sliceCodePoints(materialText, startOffset, endOffset);
  const dice = diceSimilarity(
    normalizedQuote,
    normalizeTypographic(verbatimText).trim(),
  );

  if (dice < 0.92) {
    return {
      ok: false,
      reason: 'QUARANTINED_PARAPHRASE',
      detail: `A semelhança com o texto original ficou abaixo do limite seguro (${dice.toFixed(3)} < 0,92).`,
      dice,
    };
  }

  return {
    ok: true,
    mode: 'NORMALIZED_RECONSTRUCTED',
    startOffset,
    endOffset,
    verbatimText,
    dice,
  };
}

/** Utilitário usado apenas em diagnóstico e testes. */
export function offsetOfQuote(
  materialText: string,
  quote: string,
  fromCodePoint = 0,
): { startOffset: number; endOffset: number } | null {
  const utf16Start = codePointOffsetToUtf16(materialText, fromCodePoint);
  const found = materialText.indexOf(quote, utf16Start);
  if (found === -1) {
    return null;
  }
  return {
    startOffset: utf16OffsetToCodePoint(materialText, found),
    endOffset: utf16OffsetToCodePoint(materialText, found + quote.length),
  };
}
