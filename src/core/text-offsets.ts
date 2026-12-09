/**
 * Utilidades de offsets em pontos de código Unicode.
 *
 * O SQLite conta caracteres (pontos de código) em `length()` e `substr()`,
 * enquanto o JavaScript usa índices UTF-16. Este módulo é seguro para o
 * renderer porque não importa módulos do Node.
 */

/** Quantidade de pontos de código Unicode, igual ao `length()` do SQLite. */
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
