import type {
  AiCandidateUnit,
  AiClient,
  AiCompletionRequest,
  AiExtractionResponse,
} from './types';

/**
 * Simulador determinístico da borda de IA, usado nos testes automatizados e
 * quando `DIALOGO_AI_SIMULATOR=1`. Ele lê as próprias Unidades de Contexto do
 * prompt (como um provedor real faria) e devolve respostas previsíveis:
 *
 * - primeira Unidade do lote: citação exata;
 * - segunda: citação com diferença apenas tipográfica, forçando
 *   `NORMALIZED_RECONSTRUCTED`;
 * - terceira: paráfrase inventada, que deve ir para quarentena.
 *
 * Nenhuma chamada de rede é feita.
 */

interface PromptUnit {
  id: string;
  text: string;
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function meaningfulLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function excerptLines(text: string, limit: number): string[] {
  const lines = meaningfulLines(text);
  return lines.slice(0, limit);
}

function exactQuote(text: string): string {
  const [first] = excerptLines(text, 1);
  return (first ?? text.trim()).slice(0, 180);
}

/**
 * Quando a primeira citação aparece repetida no mesmo contexto, fornece
 * âncoras literais antes/depois da segunda ocorrência (cenário determinístico
 * `EXACT_MATCH_DISAMBIGUATED`).
 */
function exactAnchors(
  text: string,
  quote: string,
): { prefix: string | null; suffix: string | null } {
  const first = text.indexOf(quote);
  if (first === -1) {
    return { prefix: null, suffix: null };
  }
  const second = text.indexOf(quote, first + quote.length);
  if (second === -1) {
    return { prefix: null, suffix: null };
  }
  const prefix = text.slice(Math.max(0, second - 16), second).trimEnd();
  const suffix = text
    .slice(second + quote.length, second + quote.length + 16)
    .trimStart();
  return { prefix: prefix || null, suffix: suffix || null };
}

function normalizedQuote(text: string): string {
  const lines = excerptLines(text, 2);
  const base = lines.length > 1 ? lines.join(' ') : lines[0] ?? text.trim();
  if (!base) {
    return '';
  }
  // Espaços duplicados e um caractere de largura zero são removidos pela
  // normalização tipográfica do alinhador, mas impedem a correspondência exata.
  return `${base.replace(/ /g, '  ')}\u200B`;
}

export function parsePromptUnits(userPrompt: string): PromptUnit[] {
  const root = /<dialogo_dados_([a-z0-9]+)>/.exec(userPrompt);
  const suffix = root?.[1];
  if (!suffix) {
    return [];
  }
  const unitPattern = new RegExp(
    `<unidade_contexto_${suffix}\\s+id="([^"]+)">([\\s\\S]*?)<\\/unidade_contexto_${suffix}>`,
    'g',
  );
  const textPattern = new RegExp(
    `<texto_original_${suffix}>([\\s\\S]*?)<\\/texto_original_${suffix}>`,
  );
  const units: PromptUnit[] = [];
  let match: RegExpExecArray | null = unitPattern.exec(userPrompt);
  while (match) {
    const id = match[1] ?? '';
    const body = match[2] ?? '';
    const textMatch = textPattern.exec(body);
    units.push({
      id,
      text: unescapeXml(textMatch?.[1] ?? ''),
    });
    match = unitPattern.exec(userPrompt);
  }
  return units;
}

function candidate(
  unit: PromptUnit,
  position: number,
): AiCandidateUnit | null {
  if (position % 3 === 2) {
    return {
      context_unit_id: unit.id,
      verbatim_quote:
        'Trecho reformulado pela IA que não aparece literalmente no material.',
      prefix_anchor: null,
      suffix_anchor: null,
      justification_text:
        'Sugestão simulada que deve ser retida pela verificação local.',
      coding_basis: 'indutivo',
      proposed_code_name: 'Sugestão não localizada',
      proposed_category_name: null,
      proposed_subcategory_name: 'Subcategoria indevida',
    };
  }

  const quote =
    position % 3 === 0 ? exactQuote(unit.text) : normalizedQuote(unit.text);
  if (!quote) {
    return null;
  }

  if (position % 3 === 0) {
    const anchors = exactAnchors(unit.text, quote);
    return {
      context_unit_id: unit.id,
      verbatim_quote: quote,
      prefix_anchor: anchors.prefix,
      suffix_anchor: anchors.suffix,
      justification_text:
        'A participante descreve uma experiência de acolhimento no serviço.',
      coding_basis: 'indutivo',
      proposed_code_name: 'Acolhimento',
      proposed_category_name: 'Experiência de cuidado',
      proposed_subcategory_name: null,
    };
  }

  return {
    context_unit_id: unit.id,
    verbatim_quote: quote,
    prefix_anchor: null,
    suffix_anchor: null,
    justification_text:
      'O relato indica continuidade do acompanhamento ao longo do cuidado.',
    coding_basis: 'indutivo',
    proposed_code_name: 'Continuidade do cuidado',
    proposed_category_name: 'Organização do cuidado',
    proposed_subcategory_name: 'Continuidade',
  };
}

export class SimulatorAiClient implements AiClient {
  async complete(request: AiCompletionRequest): Promise<string> {
    const units = parsePromptUnits(request.userPrompt);
    const response: AiExtractionResponse = {
      analyzed_context_unit_ids: units.map((unit) => unit.id),
      candidate_units: units
        .map((unit, position) => candidate(unit, position))
        .filter((item): item is AiCandidateUnit => item !== null),
    };
    return JSON.stringify(response);
  }
}
