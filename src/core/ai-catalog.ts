import type { AiPreferences, AiProviderKind } from './types';

/**
 * Catálogo único dos provedores de IA.
 *
 * A interface, os canais IPC e os adaptadores HTTP derivam destes mesmos dados
 * para evitar listas divergentes. O módulo é puro (sem Node nem Electron), então
 * também pode ser usado pelo renderer.
 */
export const AI_PROVIDER_KINDS: readonly AiProviderKind[] = [
  'openai',
  'gemini',
  'anthropic',
  'local',
];

export const AI_PROVIDER_LABELS: Record<AiProviderKind, string> = {
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  anthropic: 'Anthropic',
  local: 'Modelo local compatível com OpenAI',
};

export const AI_PROVIDER_DEFAULTS: Record<
  AiProviderKind,
  { model: string; baseUrl: string }
> = {
  openai: { model: 'gpt-4.1-mini', baseUrl: 'https://api.openai.com/v1' },
  gemini: {
    model: 'gemini-2.5-flash',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  },
  anthropic: {
    model: 'claude-sonnet-4-5',
    baseUrl: 'https://api.anthropic.com/v1',
  },
  local: { model: 'modelo-local', baseUrl: 'http://localhost:11434/v1' },
};

export function isAiProvider(value: unknown): value is AiProviderKind {
  return (
    typeof value === 'string' &&
    (AI_PROVIDER_KINDS as readonly string[]).includes(value)
  );
}

export function defaultBaseUrl(provider: AiProviderKind): string {
  return AI_PROVIDER_DEFAULTS[provider].baseUrl;
}

export function defaultModel(provider: AiProviderKind): string {
  return AI_PROVIDER_DEFAULTS[provider].model;
}

export function defaultAiPreferences(provider: AiProviderKind): AiPreferences {
  return {
    provider,
    model: defaultModel(provider),
    baseUrl: defaultBaseUrl(provider),
  };
}
