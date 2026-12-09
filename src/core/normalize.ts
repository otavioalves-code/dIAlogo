import { createHash } from 'node:crypto';

export {
  codePointOffsetToUtf16,
  countCodePoints,
  sliceCodePoints,
  utf16OffsetToCodePoint,
} from './text-offsets';

/**
 * Normalização determinística exigida pela especificação:
 * UTF-8 (a decodificação já acontece na leitura), quebras `\n` e forma Unicode NFC.
 * Nenhum outro caractere é removido ou alterado.
 */
export function normalizeText(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').normalize('NFC');
}

/** SHA-256 dos bytes UTF-8 do texto normalizado. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}
