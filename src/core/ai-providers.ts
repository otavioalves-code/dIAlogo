import { UserFacingError } from './errors';
import { SimulatorAiClient } from './ai-simulator';
import { providerJsonSchema } from './ai-schema';
import type {
  AiClient,
  AiCompletionRequest,
  AiPreferences,
  AiProviderKind,
} from './types';

/**
 * Adaptadores HTTP dos provedores compatíveis com Structured Outputs.
 * Nenhuma chamada acontece no renderer e nenhuma chave é registrada em log.
 */

export const AI_PROVIDER_LABELS: Record<AiProviderKind, string> = {
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  anthropic: 'Anthropic',
  local: 'Modelo local compatível com OpenAI',
};

const DEFAULT_BASE_URLS: Record<AiProviderKind, string> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  anthropic: 'https://api.anthropic.com/v1',
  local: 'http://localhost:11434/v1',
};

const DEFAULT_MODELS: Record<AiProviderKind, string> = {
  openai: 'gpt-4.1-mini',
  gemini: 'gemini-2.5-flash',
  anthropic: 'claude-sonnet-4-5',
  local: 'modelo-local',
};

export function defaultBaseUrl(provider: AiProviderKind): string {
  return DEFAULT_BASE_URLS[provider];
}

export function defaultModel(provider: AiProviderKind): string {
  return DEFAULT_MODELS[provider];
}

export function defaultAiPreferences(provider: AiProviderKind): AiPreferences {
  return {
    provider,
    model: defaultModel(provider),
    baseUrl: defaultBaseUrl(provider),
  };
}

export function normalizeBaseUrl(
  provider: AiProviderKind,
  raw: string | undefined,
): string {
  const candidate = raw?.trim() || defaultBaseUrl(provider);
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new UserFacingError(
      'O endereço do serviço de IA não é válido. Informe uma URL completa, como https://api.openai.com/v1.',
    );
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new UserFacingError(
      'O endereço do serviço de IA precisa começar com https:// (ou http:// apenas para um modelo local).',
    );
  }
  if (provider !== 'local' && url.protocol !== 'https:') {
    throw new UserFacingError(
      'Por segurança, provedores em nuvem precisam usar um endereço https://. Para um servidor local, escolha o provedor "Modelo local".',
    );
  }
  return candidate.replace(/\/+$/, '');
}

function schemaForProvider(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
  delete copy.$schema;
  return copy;
}

export interface ProviderHttpRequest {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/**
 * Monta a requisição HTTP exata de cada provedor. Exportado para que os testes
 * possam conferir o formato portável sem abrir conexão de rede.
 */
export function buildProviderHttpRequest(
  request: AiCompletionRequest,
): ProviderHttpRequest {
  const baseUrl = normalizeBaseUrl(request.provider, request.baseUrl);
  const schema = schemaForProvider(request.schema);
  const apiKey = request.apiKey.trim();

  if (request.provider === 'openai' || request.provider === 'local') {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    return {
      url: `${baseUrl}/chat/completions`,
      method: 'POST',
      headers,
      body: {
        model: request.model,
        temperature: 0,
        messages: [
          { role: 'system', content: request.systemPrompt },
          { role: 'user', content: request.userPrompt },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'dialogo_bardin_extraction',
            strict: true,
            schema,
          },
        },
      },
    };
  }

  if (request.provider === 'gemini') {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (apiKey) {
      headers['x-goog-api-key'] = apiKey;
    }
    return {
      url: `${baseUrl}/models/${encodeURIComponent(request.model)}:generateContent`,
      method: 'POST',
      headers,
      body: {
        systemInstruction: {
          parts: [{ text: request.systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: request.userPrompt }],
          },
        ],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseJsonSchema: schema,
        },
      },
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
  };
  if (apiKey) {
    headers['x-api-key'] = apiKey;
  }
  return {
    url: `${baseUrl}/messages`,
    method: 'POST',
    headers,
    body: {
      model: request.model,
      max_tokens: 8192,
      temperature: 0,
      system: request.systemPrompt,
      messages: [{ role: 'user', content: request.userPrompt }],
      output_config: {
        format: {
          type: 'json_schema',
          schema,
        },
      },
    },
  };
}

function valueAt(
  value: unknown,
  path: Array<string | number>,
): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function textFromParts(parts: unknown): string {
  if (!Array.isArray(parts)) {
    return '';
  }
  return parts
    .map((part) => {
      if (typeof part === 'string') {
        return part;
      }
      if (typeof part === 'object' && part !== null) {
        const text = (part as Record<string, unknown>).text;
        return typeof text === 'string' ? text : '';
      }
      return '';
    })
    .filter(Boolean)
    .join('');
}

function extractText(provider: AiProviderKind, payload: unknown): string {
  if (provider === 'gemini') {
    const candidates = valueAt(payload, ['candidates']);
    if (Array.isArray(candidates) && candidates[0]) {
      return textFromParts(valueAt(candidates[0], ['content', 'parts']));
    }
    return '';
  }

  if (provider === 'anthropic') {
    return textFromParts(valueAt(payload, ['content']));
  }

  const content = valueAt(payload, ['choices', 0, 'message', 'content']);
  if (typeof content === 'string') {
    return content;
  }
  return textFromParts(content);
}

function providerErrorMessage(status: number): string {
  if (status === 401 || status === 403) {
    return 'A chave de API foi recusada pelo provedor. Confira a chave e as permissões da conta.';
  }
  if (status === 404) {
    return 'O modelo ou o endereço informado não foi encontrado pelo provedor. Confira o nome do modelo e a URL.';
  }
  if (status === 429) {
    return 'O provedor informou limite de uso ou cota. Aguarde um pouco e tente novamente.';
  }
  if (status >= 500) {
    return 'O provedor de IA está com problema temporário. Tente novamente mais tarde.';
  }
  return `O provedor de IA respondeu com erro (HTTP ${status}).`;
}

export class HttpAiClient implements AiClient {
  async complete(request: AiCompletionRequest): Promise<string> {
    const http = buildProviderHttpRequest(request);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180_000);

    let response: Response;
    try {
      response = await fetch(http.url, {
        method: http.method,
        headers: http.headers,
        body: JSON.stringify(http.body),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new UserFacingError(
          'A IA demorou demais para responder. Tente novamente ou reduza o lote.',
        );
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw new UserFacingError(
        `Não foi possível conectar ao serviço de IA. Confira a internet ou o endereço local e tente novamente. Detalhe: ${detail}`,
      );
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      throw new UserFacingError(providerErrorMessage(response.status));
    }

    let payload: unknown;
    try {
      payload = (await response.json()) as unknown;
    } catch {
      throw new UserFacingError(
        'O provedor de IA devolveu uma resposta que não pôde ser lida.',
      );
    }

    if (request.provider === 'gemini') {
      const blockReason = valueAt(payload, ['promptFeedback', 'blockReason']);
      if (typeof blockReason === 'string' && blockReason) {
        throw new UserFacingError(
          'O provedor de IA bloqueou esta resposta por política de conteúdo. Revise o material ou tente outro provedor.',
        );
      }
    }

    const text = extractText(request.provider, payload).trim();
    if (!text) {
      throw new UserFacingError(
        'O provedor de IA não devolveu texto. Tente novamente ou confira se o modelo escolhido aceita saída estruturada.',
      );
    }
    return text;
  }
}

export function isSimulatorMode(): boolean {
  return process.env.DIALOGO_AI_SIMULATOR === '1';
}

export function createAiClient(): AiClient {
  if (isSimulatorMode()) {
    return new SimulatorAiClient();
  }
  return new HttpAiClient();
}

export { providerJsonSchema };
