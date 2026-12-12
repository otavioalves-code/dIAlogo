import type { AiCandidateUnit } from './types';

/**
 * Contrato JSON Schema Draft 2020-12 portátil da especificação (Issue #8).
 *
 * Regras deliberadas:
 * - todos os campos são obrigatórios e `additionalProperties` é `false`, o que
 *   atende ao modo `strict` da OpenAI;
 * - o mesmo contrato é aceito por Gemini (`responseJsonSchema`) e Anthropic
 *   (`output_config.format`);
 * - não existe `start_offset` nem `end_offset`: a IA nunca calcula posições;
 * - `candidate_units` pode ser `[]`.
 */
export const EXTRACTION_JSON_SCHEMA: Record<string, unknown> = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'DialogoBardinExtractionResponse',
  type: 'object',
  additionalProperties: false,
  required: ['analyzed_context_unit_ids', 'candidate_units'],
  properties: {
    analyzed_context_unit_ids: {
      type: 'array',
      items: { type: 'string' },
    },
    candidate_units: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'context_unit_id',
          'verbatim_quote',
          'prefix_anchor',
          'suffix_anchor',
          'justification_text',
          'coding_basis',
          'proposed_code_name',
          'proposed_category_name',
          'proposed_subcategory_name',
        ],
        properties: {
          context_unit_id: { type: 'string' },
          verbatim_quote: { type: 'string' },
          prefix_anchor: { type: ['string', 'null'] },
          suffix_anchor: { type: ['string', 'null'] },
          justification_text: { type: 'string' },
          coding_basis: { type: 'string', enum: ['indutivo', 'a_priori'] },
          proposed_code_name: { type: 'string' },
          proposed_category_name: { type: ['string', 'null'] },
          proposed_subcategory_name: { type: ['string', 'null'] },
        },
      },
    },
  },
};

/**
 * Cópia usada no corpo das chamadas dos provedores.
 *
 * `$schema` é metadado de documentação; alguns provedores recusam palavras-chave
 * que não fazem parte do subconjunto aceito. O contrato canônico acima continua
 * sendo Draft 2020-12 para auditoria e testes.
 */
export function providerJsonSchema(
  schema: Record<string, unknown> = EXTRACTION_JSON_SCHEMA,
): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
  delete copy.$schema;
  return copy;
}

export interface InvalidCandidate {
  raw: unknown;
  reason: string;
  contextUnitId: string | null;
}

export interface ParsedExtractionResponse {
  analyzedIds: string[];
  candidates: AiCandidateUnit[];
  invalidCandidates: InvalidCandidate[];
  topLevelError: string | null;
}

const TOP_LEVEL_KEYS = new Set(['analyzed_context_unit_ids', 'candidate_units']);
const CANDIDATE_KEYS = new Set([
  'context_unit_id',
  'verbatim_quote',
  'prefix_anchor',
  'suffix_anchor',
  'justification_text',
  'coding_basis',
  'proposed_code_name',
  'proposed_category_name',
  'proposed_subcategory_name',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function parseJsonText(raw: string): { value: unknown } | { error: string } {
  let text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) {
    return { error: 'A IA devolveu uma resposta vazia.' };
  }
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced?.[1]) {
    text = fenced[1].trim();
  }
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return { error: 'A resposta da IA não é um JSON válido.' };
  }
}

function extraKeys(
  value: Record<string, unknown>,
  allowed: Set<string>,
): string[] {
  return Object.keys(value).filter((key) => !allowed.has(key));
}

/**
 * Valida estruturalmente a resposta bruta. Erros de topo exigem reparo da
 * resposta inteira; erros por candidato permitem manter os candidatos válidos.
 */
export function parseExtractionResponse(
  raw: string,
  expectedUnitIds: string[],
): ParsedExtractionResponse {
  const parsed = parseJsonText(raw);
  if ('error' in parsed) {
    return {
      analyzedIds: [],
      candidates: [],
      invalidCandidates: [],
      topLevelError: parsed.error,
    };
  }
  if (!isRecord(parsed.value)) {
    return {
      analyzedIds: [],
      candidates: [],
      invalidCandidates: [],
      topLevelError: 'A resposta da IA precisa ser um objeto JSON.',
    };
  }
  const value = parsed.value;
  const extras = extraKeys(value, TOP_LEVEL_KEYS);
  if (extras.length > 0) {
    return {
      analyzedIds: [],
      candidates: [],
      invalidCandidates: [],
      topLevelError: `A resposta da IA trouxe campos não previstos: ${extras.join(', ')}.`,
    };
  }
  if (
    !Array.isArray(value.analyzed_context_unit_ids) ||
    !value.analyzed_context_unit_ids.every((id) => typeof id === 'string')
  ) {
    return {
      analyzedIds: [],
      candidates: [],
      invalidCandidates: [],
      topLevelError:
        'A resposta da IA não trouxe a lista analyzed_context_unit_ids no formato esperado.',
    };
  }
  if (!Array.isArray(value.candidate_units)) {
    return {
      analyzedIds: [],
      candidates: [],
      invalidCandidates: [],
      topLevelError:
        'A resposta da IA não trouxe a lista candidate_units no formato esperado.',
    };
  }

  const expected = new Set(expectedUnitIds);
  const candidates: AiCandidateUnit[] = [];
  const invalidCandidates: InvalidCandidate[] = [];

  for (const rawCandidate of value.candidate_units) {
    if (!isRecord(rawCandidate)) {
      invalidCandidates.push({
        raw: rawCandidate,
        reason: 'INVALID_CANDIDATE',
        contextUnitId: null,
      });
      continue;
    }
    const candidateExtras = extraKeys(rawCandidate, CANDIDATE_KEYS);
    if (candidateExtras.length > 0) {
      invalidCandidates.push({
        raw: rawCandidate,
        reason: 'EXTRA_FIELDS',
        contextUnitId:
          typeof rawCandidate.context_unit_id === 'string'
            ? rawCandidate.context_unit_id
            : null,
      });
      continue;
    }

    const contextUnitId =
      typeof rawCandidate.context_unit_id === 'string'
        ? rawCandidate.context_unit_id
        : null;
    const requiredStrings = [
      'verbatim_quote',
      'justification_text',
      'proposed_code_name',
    ] as const;
    const missingOrWrong = requiredStrings.some(
      (key) => typeof rawCandidate[key] !== 'string',
    );
    if (
      contextUnitId === null ||
      missingOrWrong ||
      !isNullableString(rawCandidate.prefix_anchor) ||
      !isNullableString(rawCandidate.suffix_anchor) ||
      !isNullableString(rawCandidate.proposed_category_name) ||
      !isNullableString(rawCandidate.proposed_subcategory_name) ||
      (rawCandidate.coding_basis !== 'indutivo' &&
        rawCandidate.coding_basis !== 'a_priori')
    ) {
      invalidCandidates.push({
        raw: rawCandidate,
        reason: 'INVALID_CANDIDATE',
        contextUnitId,
      });
      continue;
    }

    if (!expected.has(contextUnitId)) {
      invalidCandidates.push({
        raw: rawCandidate,
        reason: 'CONTEXT_UNIT_NOT_IN_BATCH',
        contextUnitId,
      });
      continue;
    }
    if (String(rawCandidate.verbatim_quote).trim() === '') {
      invalidCandidates.push({
        raw: rawCandidate,
        reason: 'EMPTY_QUOTE',
        contextUnitId,
      });
      continue;
    }
    if (String(rawCandidate.proposed_code_name).trim() === '') {
      invalidCandidates.push({
        raw: rawCandidate,
        reason: 'EMPTY_CODE',
        contextUnitId,
      });
      continue;
    }

    candidates.push({
      context_unit_id: contextUnitId,
      verbatim_quote: String(rawCandidate.verbatim_quote),
      prefix_anchor: rawCandidate.prefix_anchor,
      suffix_anchor: rawCandidate.suffix_anchor,
      justification_text: String(rawCandidate.justification_text),
      coding_basis: rawCandidate.coding_basis,
      proposed_code_name: String(rawCandidate.proposed_code_name),
      proposed_category_name: rawCandidate.proposed_category_name,
      proposed_subcategory_name: rawCandidate.proposed_subcategory_name,
    });
  }

  return {
    analyzedIds: [...new Set(value.analyzed_context_unit_ids)],
    candidates,
    invalidCandidates,
    topLevelError: null,
  };
}

/**
 * Regra de coerência hierárquica exigida pela especificação: uma Subcategoria
 * não pode existir quando a Categoria proposta é nula ou vazia.
 */
export function coherentCategoryNames(candidate: AiCandidateUnit): {
  category: string;
  subcategory: string;
} {
  const category = candidate.proposed_category_name?.trim() ?? '';
  const subcategory = category
    ? candidate.proposed_subcategory_name?.trim() ?? ''
    : '';
  return { category, subcategory };
}

export const QUARANTINE_REASON_LABELS: Record<string, string> = {
  QUARANTINED_PARAPHRASE:
    'Paráfrase ou trecho não localizado literalmente no texto original.',
  QUARANTINED_AMBIGUOUS:
    'Trecho ambíguo: aparece mais de uma vez e não foi possível decidir qual ocorrência usar.',
  OUT_OF_BOUNDS:
    'Trecho fora dos limites da Unidade de Contexto.',
  CROSSES_CONTEXT_UNITS:
    'Trecho atravessa duas Unidades de Contexto diferentes.',
  INVALID_RESPONSE: 'Resposta inválida da IA mesmo após uma tentativa de reparo.',
  CONTEXT_UNIT_NOT_IN_BATCH:
    'A IA indicou uma Unidade de Contexto que não estava no lote enviado.',
  EMPTY_QUOTE: 'A IA devolveu uma citação vazia.',
  EMPTY_CODE: 'A IA devolveu um Código vazio.',
  INVALID_CANDIDATE: 'O formato de uma sugestão da IA ficou inválido.',
  EXTRA_FIELDS:
    'A IA devolveu campos não previstos no contrato (por exemplo, percentual de certeza).',
  DUPLICATE_CANDIDATE:
    'A IA repetiu a mesma sugestão para o mesmo trecho e o mesmo Código.',
  DB_ERROR: 'A sugestão foi localizada, mas não pôde ser gravada no banco.',
};

export function quarantineReasonLabel(reason: string): string {
  return (
    QUARANTINE_REASON_LABELS[reason] ??
    'Trecho retido para revisão por segurança metodológica.'
  );
}
