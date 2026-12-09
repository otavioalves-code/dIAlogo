import { createHash } from 'node:crypto';

/**
 * Normalização determinística exigida pela especificação:
 * UTF-8 (a decodificação já acontece na leitura), quebras `\n` e forma Unicode NFC.
 * Nenhum outro caractere é removido ou alterado.
 */
export function normalizeText(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').normalize('NFC');
}

/** Quantidade de pontos de código Unicode, igual ao `length()` do SQLite. */
export function countCodePoints(text: string): number {
  return Array.from(text).length;
}

/** SHA-256 dos bytes UTF-8 do texto normalizado. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}
