import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { UserFacingError } from '../core/errors';
import { defaultAiPreferences, normalizeBaseUrl } from '../core/ai-providers';
import { isSimulatorMode } from '../core/ai-providers';
import type {
  AiPreferences,
  AiProviderKind,
  AiSettingsView,
  SaveAiSettingsRequest,
} from '../core/types';

const PROVIDERS: AiProviderKind[] = ['openai', 'gemini', 'anthropic', 'local'];

interface StoredPreferences {
  provider: AiProviderKind;
  model: string;
  baseUrl: string;
}

function settingsFile(): string {
  return path.join(app.getPath('userData'), 'ai-settings.json');
}

function keysFile(): string {
  return path.join(app.getPath('userData'), 'ai-keys.json');
}

function readJson(filePath: string): unknown {
  try {
    if (!existsSync(filePath)) {
      return null;
    }
    return JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: 'utf8',
  });
}

function isProvider(value: unknown): value is AiProviderKind {
  return typeof value === 'string' && PROVIDERS.includes(value as AiProviderKind);
}

function readPreferences(): StoredPreferences {
  const raw = readJson(settingsFile());
  const record =
    typeof raw === 'object' && raw !== null
      ? (raw as Record<string, unknown>)
      : {};
  const provider = isProvider(record.provider) ? record.provider : 'openai';
  const defaults = defaultAiPreferences(provider);
  return {
    provider,
    model:
      typeof record.model === 'string' && record.model.trim()
        ? record.model.trim()
        : defaults.model,
    baseUrl:
      typeof record.baseUrl === 'string' && record.baseUrl.trim()
        ? record.baseUrl.trim()
        : defaults.baseUrl,
  };
}

function readKeys(): Record<string, string> {
  const raw = readJson(keysFile());
  if (typeof raw !== 'object' || raw === null) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (isProvider(key) && typeof value === 'string' && value) {
      result[key] = value;
    }
  }
  return result;
}

function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function hasStoredKey(provider: AiProviderKind): boolean {
  return Boolean(readKeys()[provider]);
}

function settingsView(preferences: StoredPreferences): AiSettingsView {
  const available = encryptionAvailable();
  const simulator = isSimulatorMode();
  let warning = '';
  if (simulator) {
    warning =
      'Modo simulador ativo: a geração de testes não usa rede nem precisa de chave de API.';
  } else if (!available) {
    warning =
      'Este sistema não oferece armazenamento seguro. A chave digitada será usada apenas nesta geração e não será guardada.';
  }
  return {
    ...preferences,
    hasStoredKey: hasStoredKey(preferences.provider),
    simulator,
    encryptionAvailable: available,
    warning,
  };
}

export function getAiSettings(): AiSettingsView {
  return settingsView(readPreferences());
}

export function saveAiSettings(
  request: SaveAiSettingsRequest,
): AiSettingsView {
  if (!isProvider(request.provider)) {
    throw new UserFacingError('Escolha um provedor de IA válido.');
  }
  const model = request.model.trim();
  if (!model) {
    throw new UserFacingError('Informe o nome do modelo de IA.');
  }
  const baseUrl = normalizeBaseUrl(request.provider, request.baseUrl);
  const preferences: StoredPreferences = {
    provider: request.provider,
    model,
    baseUrl,
  };
  writeJson(settingsFile(), preferences);

  const apiKey = request.apiKey?.trim() ?? '';
  if (request.rememberApiKey && apiKey) {
    if (!encryptionAvailable()) {
      throw new UserFacingError(
        'Este sistema não oferece armazenamento seguro para a chave. Use a chave apenas nesta geração ou configure um modelo local.',
      );
    }
    const keys = readKeys();
    keys[request.provider] = safeStorage.encryptString(apiKey).toString('base64');
    writeJson(keysFile(), keys);
  }

  return settingsView(preferences);
}

export function clearAiKey(provider: AiProviderKind): AiSettingsView {
  if (!isProvider(provider)) {
    throw new UserFacingError('Escolha um provedor de IA válido.');
  }
  const keys = readKeys();
  if (keys[provider]) {
    delete keys[provider];
    writeJson(keysFile(), keys);
  }
  return getAiSettings();
}

/**
 * Usa a chave digitada na hora quando existir; caso contrário, recupera a chave
 * criptografada deste computador. A chave nunca volta ao renderer.
 */
export function resolveApiKey(
  provider: AiProviderKind,
  typedKey: string | undefined,
): string {
  const typed = typedKey?.trim() ?? '';
  if (typed) {
    return typed;
  }
  const encoded = readKeys()[provider];
  if (!encoded) {
    return '';
  }
  try {
    return safeStorage.decryptString(Buffer.from(encoded, 'base64'));
  } catch {
    throw new UserFacingError(
      'Não foi possível abrir a chave guardada neste computador. Digite a chave novamente ou limpe a chave salva.',
    );
  }
}

export function currentPreferences(): AiPreferences {
  const preferences = readPreferences();
  return {
    provider: preferences.provider,
    model: preferences.model,
    baseUrl: preferences.baseUrl,
  };
}
