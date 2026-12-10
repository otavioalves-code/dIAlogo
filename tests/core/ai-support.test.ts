import { describe, expect, it } from 'vitest';
import {
  alignCandidate,
  diceSimilarity,
  type AlignableContextUnit,
} from '../../src/core/ai-aligner';
import {
  EXTRACTION_JSON_SCHEMA,
  parseExtractionResponse,
  providerJsonSchema,
} from '../../src/core/ai-schema';
import { buildExtractionPrompt, buildRepairPrompt } from '../../src/core/ai-prompt';
import {
  buildProviderHttpRequest,
  normalizeBaseUrl,
} from '../../src/core/ai-providers';
import { countCodePoints } from '../../src/core/text-offsets';
import type { AiCompletionRequest } from '../../src/core/types';

function codePointOffset(text: string, utf16Index: number): number {
  return countCodePoints(text.slice(0, utf16Index));
}

function unit(
  startOffset: number,
  endOffset: number,
  id = 'cu-1',
  displayId = 'CU-001',
): AlignableContextUnit {
  return { id, displayId, startOffset, endOffset };
}

function candidate(quote: string, overrides: Record<string, unknown> = {}) {
  return {
    context_unit_id: 'cu-1',
    verbatim_quote: quote,
    prefix_anchor: null,
    suffix_anchor: null,
    justification_text: 'Justificativa sintética.',
    coding_basis: 'indutivo' as const,
    proposed_code_name: 'Acolhimento',
    proposed_category_name: 'Experiência de cuidado',
    proposed_subcategory_name: null,
    ...overrides,
  };
}

describe('alinhador determinístico (camada 3)', () => {
  it('encontra uma ocorrência literal única com EXACT_MATCH', () => {
    const text = 'Antes. O acolhimento começou na recepção. Depois.';
    const quote = 'O acolhimento começou na recepção.';
    const start = codePointOffset(text, text.indexOf(quote));
    const result = alignCandidate(text, unit(0, countCodePoints(text)), candidate(quote));

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.mode).toBe('EXACT_MATCH');
    expect(result.startOffset).toBe(start);
    expect(result.endOffset).toBe(start + countCodePoints(quote));
    expect(result.verbatimText).toBe(quote);
    expect(result.dice).toBe(1);
  });

  it('desambigua ocorrências exatas repetidas com prefix_anchor e suffix_anchor', () => {
    const text = 'Início. repete aqui. Meio. repete aqui. Fim.';
    const first = text.indexOf('repete aqui');
    const second = text.indexOf('repete aqui', first + 1);
    const result = alignCandidate(
      text,
      unit(0, countCodePoints(text)),
      candidate('repete aqui', {
        prefix_anchor: 'Meio. ',
        suffix_anchor: ' Fim.',
      }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.mode).toBe('EXACT_MATCH_DISAMBIGUATED');
    expect(result.startOffset).toBe(codePointOffset(text, second));
    expect(result.verbatimText).toBe('repete aqui');
  });

  it('retém ocorrência repetida em quarentena quando os âncoras não desempatam', () => {
    const text = 'Início. repete aqui. Meio. repete aqui. Fim.';
    const result = alignCandidate(
      text,
      unit(0, countCodePoints(text)),
      candidate('repete aqui'),
    );

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.reason).toBe('QUARANTINED_AMBIGUOUS');
  });

  it('reconstrói apenas diferenças tipográficas com NORMALIZED_RECONSTRUCTED', () => {
    const text = 'Ela disse: “Foi  acolhedor\ndesde a chegada”.';
    const quote = 'Ela disse: "Foi acolhedor desde a chegada".';
    const result = alignCandidate(
      text,
      unit(0, countCodePoints(text)),
      candidate(quote),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.mode).toBe('NORMALIZED_RECONSTRUCTED');
    expect(result.startOffset).toBe(0);
    expect(result.endOffset).toBe(countCodePoints(text));
    expect(result.verbatimText).toBe(text);
    expect(result.dice).toBeGreaterThanOrEqual(0.92);
  });

  it('mantém os offsets em pontos de código mesmo com emojis antes do trecho', () => {
    const text = '😀😀 “acolhimento”\ncontinuidade';
    const quote = '"acolhimento" continuidade';
    const expectedStart = codePointOffset(text, text.indexOf('“'));
    const result = alignCandidate(
      text,
      unit(0, countCodePoints(text)),
      candidate(quote),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.mode).toBe('NORMALIZED_RECONSTRUCTED');
    expect(result.startOffset).toBe(expectedStart);
    expect(result.endOffset).toBe(countCodePoints(text));
    expect(result.verbatimText).toBe('“acolhimento”\ncontinuidade');
  });

  it('bloqueia paráfrase em quarentena sem gravar nada', () => {
    const text = 'O acolhimento começou na recepção.';
    const result = alignCandidate(
      text,
      unit(0, countCodePoints(text)),
      candidate('O atendimento iniciou na portaria.'),
    );

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.reason).toBe('QUARANTINED_PARAPHRASE');
    expect(result.dice ?? 0).toBeLessThan(0.92);
  });

  it('calcula similaridade Sørensen-Dice de bigramas', () => {
    expect(diceSimilarity('acolhimento', 'acolhimento')).toBe(1);
    expect(diceSimilarity('acolhimento', 'acolhimento x')).toBeLessThan(1);
    expect(diceSimilarity('abc', 'xyz')).toBe(0);
  });
});

describe('contrato JSON Schema portátil (camada 2)', () => {
  it('mantém o contrato canônico Draft 2020-12 sem offsets', () => {
    expect(EXTRACTION_JSON_SCHEMA.$schema).toBe(
      'https://json-schema.org/draft/2020-12/schema',
    );
    expect(EXTRACTION_JSON_SCHEMA.additionalProperties).toBe(false);
    const properties = EXTRACTION_JSON_SCHEMA.properties as Record<string, unknown>;
    expect(properties).not.toHaveProperty('start_offset');
    expect(properties).not.toHaveProperty('end_offset');
    expect(providerJsonSchema()).not.toHaveProperty('$schema');
  });

  it('aceita candidate_units vazio', () => {
    const parsed = parseExtractionResponse(
      JSON.stringify({
        analyzed_context_unit_ids: ['cu-1'],
        candidate_units: [],
      }),
      ['cu-1'],
    );
    expect(parsed.topLevelError).toBeNull();
    expect(parsed.candidates).toEqual([]);
    expect(parsed.invalidCandidates).toEqual([]);
  });

  it('separa candidato com campo extra (percentual de certeza) para quarentena', () => {
    const parsed = parseExtractionResponse(
      JSON.stringify({
        analyzed_context_unit_ids: ['cu-1'],
        candidate_units: [candidate('Trecho', { confidence: 0.9 })],
      }),
      ['cu-1'],
    );
    expect(parsed.topLevelError).toBeNull();
    expect(parsed.candidates).toHaveLength(0);
    expect(parsed.invalidCandidates[0]?.reason).toBe('EXTRA_FIELDS');
  });
});

describe('prompt Bardin e isolamento XML (camadas 1 e 2)', () => {
  const prompt = buildExtractionPrompt({
    materialExternalCode: 'E01_SINTETICO',
    materialTitle: 'Entrevista fictícia',
    contextUnits: [
      {
        id: 'cu-1',
        displayId: 'CU-001',
        excerptText: 'Texto com <script>alert(1)</script> e & símbolos.',
      },
    ],
    codebook: {
      codes: ['Acolhimento'],
      categories: ['Experiência de cuidado'],
    },
    tagSuffix: 'abc123',
  });

  it('usa tags com sufixo aleatório de sessão e escapa o texto do material', () => {
    expect(prompt.userPrompt).toContain('<dialogo_dados_abc123>');
    expect(prompt.userPrompt).toContain(
      '<unidade_contexto_abc123 id="cu-1">',
    );
    expect(prompt.userPrompt).toContain('<texto_original_abc123>');
    expect(prompt.userPrompt).toContain(
      '&lt;script&gt;alert(1)&lt;/script&gt; e &amp; símbolos.',
    );
    expect(prompt.userPrompt).not.toContain('<script>');
  });

  it('não envia objetivo da pesquisa nem notas metodológicas do projeto', () => {
    expect(prompt.userPrompt).not.toContain('objetivo_da_pesquisa');
    expect(prompt.userPrompt).not.toContain('notas_metodologicas');
    expect(prompt.userPrompt).not.toContain('Compreender o acolhimento.');
    expect(prompt.userPrompt).not.toContain('Análise de Conteúdo segundo Bardin.');
  });

  it('inclui o livro de códigos opcional sem impedir descobertas indutivas', () => {
    expect(prompt.userPrompt).toContain('<codigos_existentes_abc123>');
    expect(prompt.userPrompt).toContain('Acolhimento');
    expect(prompt.userPrompt).toContain('<categorias_existentes_abc123>');
    expect(prompt.systemPrompt).toContain('indutivo');
    expect(prompt.systemPrompt).toContain('candidate_units');
    expect(prompt.systemPrompt).not.toContain('start_offset');
    expect(prompt.systemPrompt).not.toContain('end_offset');
  });

  it('monta um pedido de reparo único com o problema e o pedido original', () => {
    const repair = buildRepairPrompt({
      originalPrompt: prompt.userPrompt,
      previousResponse: '<resposta inválida>',
      problems: ['A citação não foi localizada literalmente.'],
      tagSuffix: 'abc123',
    });
    expect(repair).toContain('<reparo_abc123>');
    expect(repair).toContain('<problema_abc123>');
    expect(repair).toContain('&lt;resposta inválida&gt;');
    expect(repair).toContain('<dialogo_dados_abc123>');
  });
});

describe('formato das chamadas dos provedores', () => {
  const request: AiCompletionRequest = {
    systemPrompt: 'sistema',
    userPrompt: 'usuário',
    schema: EXTRACTION_JSON_SCHEMA,
    provider: 'openai',
    model: 'modelo',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'chave-ficticia',
  };

  it('OpenAI usa response_format.json_schema com strict true', () => {
    const http = buildProviderHttpRequest(request);
    const responseFormat = http.body.response_format as Record<string, unknown>;
    const jsonSchema = responseFormat.json_schema as Record<string, unknown>;
    expect(responseFormat.type).toBe('json_schema');
    expect(jsonSchema.strict).toBe(true);
    expect(jsonSchema.schema).not.toHaveProperty('$schema');
    expect(http.url).toBe('https://api.openai.com/v1/chat/completions');
  });

  it('Gemini usa responseJsonSchema e a chave no cabeçalho', () => {
    const http = buildProviderHttpRequest({ ...request, provider: 'gemini' });
    const generationConfig = http.body.generationConfig as Record<string, unknown>;
    expect(generationConfig.responseMimeType).toBe('application/json');
    expect(generationConfig.responseJsonSchema).not.toHaveProperty('$schema');
    expect(http.headers['x-goog-api-key']).toBe('chave-ficticia');
    expect(http.url).not.toContain('chave-ficticia');
  });

  it('Anthropic usa output_config.format com json_schema', () => {
    const http = buildProviderHttpRequest({ ...request, provider: 'anthropic' });
    const outputConfig = http.body.output_config as Record<string, unknown>;
    const format = outputConfig.format as Record<string, unknown>;
    expect(format.type).toBe('json_schema');
    expect(format.schema).not.toHaveProperty('$schema');
    expect(http.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('recusa endereço http para provedor em nuvem e aceita para modelo local', () => {
    expect(() => normalizeBaseUrl('openai', 'http://exemplo.com/v1')).toThrow(
      /https/i,
    );
    expect(normalizeBaseUrl('local', 'http://localhost:11434/v1')).toBe(
      'http://localhost:11434/v1',
    );
  });
});
