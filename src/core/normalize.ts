import { createHash } from 'node:crypto';

/**
 * Normalização determinística exigida pela especificação:
 * UTF-8 (a decodificação já acontece na leitura), quebras `\n` e forma Unicode NFC.
 * Nenhum outro caractere é removido ou alterado.
 */
export function normalizeText(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').normalize('NFC');
}

/**
 * Quantidade de pontos de código Unicode, igual ao `length()` do SQLite.
 * Offsets de `context_units` também usam pontos de código, para que
 * `substr(content_text, start_offset + 1, end_offset - start_offset)` no
 * SQLite devolva exatamente o trecho gravado.
 */
export function countCodePoints(text: string): number {
  let total = 0;
  for (const _character of text) {
    total += 1;
  }
  return total;
}

/** Converte um índice UTF-16 (usado pelo JavaScript) em posição de ponto de código. */
export function utf16OffsetToCodePoint(text: string, utf16Offset: number): number {
  const limit = Math.max(0, Math.min(utf16Offset, text.length));
  let index = 0;
  let codePoints = 0;
  while (index < limit) {
    const code = text.codePointAt(index);
    if (code === undefined) {
      break;
    }
    index += code > 0xffff ? 2 : 1;
    codePoints += 1;
  }
  return codePoints;
}

/** Converte uma posição de ponto de código em índice UTF-16. */
export function codePointOffsetToUtf16(text: string, codePointOffset: number): number {
  let index = 0;
  let codePoints = 0;
  while (index < text.length && codePoints < codePointOffset) {
    const code = text.codePointAt(index);
    if (code === undefined) {
      break;
    }
    index += code > 0xffff ? 2 : 1;
    codePoints += 1;
  }
  return index;
}

/** Recorta `[start, end)` em pontos de código Unicode, como o `substr` do SQLite. */
export function sliceCodePoints(text: string, start: number, end: number): string {
  const startUtf16 = codePointOffsetToUtf16(text, Math.max(0, start));
  const endUtf16 = codePointOffsetToUtf16(text, Math.max(start, end));
  return text.slice(startUtf16, endUtf16);
}

/** SHA-256 dos bytes UTF-8 do texto normalizado. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}
