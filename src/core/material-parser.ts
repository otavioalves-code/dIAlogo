import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import { normalizeText, countCodePoints } from './normalize';
import { UserFacingError } from './errors';

export interface ParsedMaterial {
  /** Texto normalizado (UTF-8, quebras `\n`, Unicode NFC). */
  text: string;
  /** Inícios de blocos separados por linha em branco (usado na reserva por parágrafos). */
  paragraphStarts: number[];
  /** Inícios de parágrafos inteiramente em negrito no `.docx`. */
  boldParagraphStarts: number[];
}

/** Calcula o início de cada bloco separado por linha em branco. */
export function paragraphStartsFromLines(text: string): number[] {
  const starts: number[] = [];
  let offset = 0;
  let codePointOffset = 0;
  let previousBlank = true;

  while (offset <= text.length) {
    const newline = text.indexOf('\n', offset);
    const end = newline === -1 ? text.length : newline;
    const line = text.slice(offset, end);
    const blank = line.trim() === '';
    if (!blank && previousBlank) {
      starts.push(codePointOffset);
    }
    previousBlank = blank;
    if (newline === -1) {
      break;
    }
    codePointOffset += countCodePoints(line) + 1;
    offset = newline + 1;
  }

  return starts;
}

export async function parseTxt(filePath: string): Promise<ParsedMaterial> {
  const raw = await readFile(filePath, 'utf8');
  const text = normalizeText(raw);
  return {
    text,
    paragraphStarts: paragraphStartsFromLines(text),
    boldParagraphStarts: [],
  };
}

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
});

type XmlNode = Record<string, unknown>;

function isObject(value: unknown): value is XmlNode {
  return typeof value === 'object' && value !== null;
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  return value === undefined || value === null ? [] : [value];
}

function collectRunNodes(nodes: unknown[], out: XmlNode[]): void {
  for (const node of nodes) {
    if (!isObject(node)) {
      continue;
    }
    if ('w:r' in node) {
      out.push(node);
    } else if ('w:hyperlink' in node) {
      collectRunNodes(asArray(node['w:hyperlink']), out);
    } else if ('w:smartTag' in node) {
      collectRunNodes(asArray(node['w:smartTag']), out);
    } else if ('w:sdt' in node) {
      collectRunNodes(asArray(node['w:sdt']), out);
    }
  }
}

function runText(runChildren: unknown[]): string {
  let text = '';
  for (const child of runChildren) {
    if (!isObject(child)) {
      continue;
    }
    if ('w:t' in child) {
      for (const textNode of asArray(child['w:t'])) {
        if (isObject(textNode)) {
          const value = textNode['#text'];
          if (value !== undefined && value !== null) {
            text += String(value);
          }
        } else if (typeof textNode === 'string') {
          text += textNode;
        }
      }
    } else if ('w:br' in child || 'w:cr' in child) {
      text += '\n';
    } else if ('w:tab' in child) {
      text += '\t';
    } else if ('w:noBreakHyphen' in child) {
      text += '-';
    }
  }
  return text;
}

function runIsBold(runChildren: unknown[]): boolean {
  for (const child of runChildren) {
    if (!isObject(child) || !('w:rPr' in child)) {
      continue;
    }
    for (const property of asArray(child['w:rPr'])) {
      if (!isObject(property) || !('w:b' in property)) {
        continue;
      }
      const attributes = property[':@'];
      if (!isObject(attributes)) {
        return true;
      }
      const value = attributes['@_w:val'];
      if (value === undefined) {
        return true;
      }
      return !['0', 'false', 'off'].includes(String(value).toLowerCase());
    }
  }
  return false;
}

interface ParagraphInfo {
  text: string;
  bold: boolean;
}

function paragraphInfo(paragraph: XmlNode): ParagraphInfo {
  const children = asArray(paragraph['w:p']);
  const runs: XmlNode[] = [];
  collectRunNodes(children, runs);

  let text = '';
  let hasVisibleText = false;
  let allVisibleRunsBold = true;

  for (const run of runs) {
    const runChildren = asArray(run['w:r']);
    const value = runText(runChildren);
    text += value;
    if (value.trim() !== '') {
      hasVisibleText = true;
      if (!runIsBold(runChildren)) {
        allVisibleRunsBold = false;
      }
    }
  }

  return { text, bold: hasVisibleText && allVisibleRunsBold };
}

export async function parseDocx(filePath: string): Promise<ParsedMaterial> {
  const data = await readFile(filePath);
  let xml: string;
  try {
    const zip = await JSZip.loadAsync(data);
    const documentFile = zip.file('word/document.xml');
    if (!documentFile) {
      throw new UserFacingError(
        'O arquivo .docx não contém o documento esperado. Verifique se ele foi salvo no Word ou no LibreOffice.',
      );
    }
    xml = await documentFile.async('string');
  } catch (error) {
    if (error instanceof UserFacingError) {
      throw error;
    }
    throw new UserFacingError(
      'Não foi possível ler o arquivo .docx. Verifique se o arquivo não está corrompido.',
    );
  }

  const parsed = parser.parse(xml) as unknown;
  const root = asArray(parsed);
  const documentNode = root.find(
    (node): node is XmlNode => isObject(node) && 'w:document' in node,
  );
  const bodyNode = documentNode
    ? asArray(documentNode['w:document']).find(
        (node): node is XmlNode => isObject(node) && 'w:body' in node,
      )
    : undefined;
  const bodyChildren = bodyNode ? asArray(bodyNode['w:body']) : [];
  const paragraphs = bodyChildren.filter(
    (node): node is XmlNode => isObject(node) && 'w:p' in node,
  );

  const parts: string[] = [];
  const paragraphStarts: number[] = [];
  const boldParagraphStarts: number[] = [];
  let offset = 0;

  for (const paragraph of paragraphs) {
    const info = paragraphInfo(paragraph);
    const text = normalizeText(info.text);
    if (parts.length > 0) {
      offset += 1;
    }
    parts.push(text);
    if (text.trim() !== '') {
      paragraphStarts.push(offset);
      if (info.bold) {
        boldParagraphStarts.push(offset);
      }
    }
    offset += countCodePoints(text);
  }

  return {
    text: parts.join('\n'),
    paragraphStarts,
    boldParagraphStarts,
  };
}

export async function parseMaterialFile(filePath: string): Promise<ParsedMaterial> {
  const extension = extname(filePath).toLowerCase();
  if (extension === '.txt') {
    return parseTxt(filePath);
  }
  if (extension === '.docx') {
    return parseDocx(filePath);
  }
  throw new UserFacingError(
    'Formato não aceito. Importe um Material de Pesquisa em .txt ou .docx.',
  );
}
