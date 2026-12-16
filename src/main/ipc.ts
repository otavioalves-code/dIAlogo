import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { DialogoProject } from '../core/project';
import { DEFAULT_TURN_MARKERS } from '../core/segmentation';
import { UserFacingError } from '../core/errors';
import { IPC_CHANNELS } from '../core/channels';
import {
  createAiClient,
  defaultBaseUrl,
  isSimulatorMode,
} from '../core/ai-providers';
import {
  clearAiKey,
  currentPreferences,
  getAiSettings as readAiSettings,
  resolveApiKey,
  saveAiSettings as persistAiSettings,
} from './ai-settings';
import type {
  AdjustQuarantineRequest,
  AiProviderKind,
  AiSettingsView,
  CreateCategoryRequest,
  CreateCodeRequest,
  CreateManualCodingRequest,
  CreateProjectRequest,
  EditSuggestionRequest,
  ExportProjectRequest,
  GenerateSuggestionsRequest,
  GenerationProgress,
  ImportMaterialRequest,
  MergeCodesRequest,
  MoveCategoryNodeRequest,
  RenameCodeRequest,
  Result,
  SaveAiSettingsRequest,
  WorkspaceState,
} from '../core/types';

let currentProject: DialogoProject | null = null;

function requireProject(): DialogoProject {
  if (!currentProject) {
    throw new UserFacingError(
      'Abra ou crie um projeto antes de continuar.',
    );
  }
  return currentProject;
}

function workspaceState(): WorkspaceState {
  const project = requireProject();
  return {
    project: project.getDetails(),
    materials: project.listMaterials(),
    defaultMarkers: DEFAULT_TURN_MARKERS,
  };
}

function handle<Args extends unknown[], Value>(
  channel: string,
  handler: (...args: Args) => Value | Promise<Value>,
): void {
  ipcMain.handle(channel, async (_event, ...args: unknown[]): Promise<Result<Value>> => {
    try {
      const value = await handler(...(args as Args));
      return { ok: true, value };
    } catch (error) {
      if (error instanceof UserFacingError) {
        return { ok: false, message: error.message };
      }
      console.error(`Falha no canal ${channel}:`, error);
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: `Não foi possível concluir a ação. Detalhe técnico: ${detail}`,
      };
    }
  });
}

function broadcastGenerationProgress(progress: GenerationProgress): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(IPC_CHANNELS.generationProgress, progress);
    }
  }
}

export function registerIpcHandlers(): void {
  handle(IPC_CHANNELS.chooseProjectSave, async () => {
    const result = await dialog.showSaveDialog({
      title: 'Salvar projeto dIAlogo',
      defaultPath: path.join(app.getPath('documents'), 'meu-projeto.dialogo.sqlite'),
      filters: [{ name: 'Projeto dIAlogo', extensions: ['sqlite'] }],
    });
    return result.canceled || !result.filePath ? null : result.filePath;
  });

  handle(IPC_CHANNELS.chooseProjectFile, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Abrir projeto dIAlogo',
      properties: ['openFile'],
      filters: [{ name: 'Projeto dIAlogo', extensions: ['sqlite'] }],
    });
    return result.canceled || result.filePaths.length === 0
      ? null
      : result.filePaths[0] ?? null;
  });

  handle(IPC_CHANNELS.chooseMaterialFile, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Escolher Material de Pesquisa',
      properties: ['openFile'],
      filters: [{ name: 'Material de Pesquisa', extensions: ['txt', 'docx'] }],
    });
    return result.canceled || result.filePaths.length === 0
      ? null
      : result.filePaths[0] ?? null;
  });

  handle(IPC_CHANNELS.createProject, (request: CreateProjectRequest) => {
    const project = DialogoProject.create(request);
    currentProject?.close();
    currentProject = project;
    return workspaceState();
  });

  handle(IPC_CHANNELS.openProject, (filePath: string) => {
    const project = DialogoProject.open(filePath);
    currentProject?.close();
    currentProject = project;
    return workspaceState();
  });

  handle(IPC_CHANNELS.getWorkspace, () =>
    currentProject ? workspaceState() : null,
  );

  handle(IPC_CHANNELS.nextExternalCode, () =>
    requireProject().nextExternalCode(),
  );

  handle(IPC_CHANNELS.importMaterial, (request: ImportMaterialRequest) =>
    requireProject().importMaterial(request),
  );

  handle(IPC_CHANNELS.listContextUnits, (materialId: string) =>
    requireProject().listContextUnits(materialId),
  );

  handle(IPC_CHANNELS.mergeContextUnit, (materialId: string, unitId: string) =>
    requireProject().mergeWithPrevious(materialId, unitId),
  );

  handle(IPC_CHANNELS.splitContextUnit, (materialId: string, offset: number) =>
    requireProject().splitAt(materialId, offset),
  );

  handle(
    IPC_CHANNELS.moveContextBoundary,
    (materialId: string, unitId: string, offset: number) =>
      requireProject().moveBoundary(materialId, unitId, offset),
  );

  handle(
    IPC_CHANNELS.getAiSettings,
    (provider?: AiProviderKind): AiSettingsView => readAiSettings(provider),
  );

  handle(
    IPC_CHANNELS.saveAiSettings,
    (request: SaveAiSettingsRequest): AiSettingsView =>
      persistAiSettings(request),
  );

  handle(
    IPC_CHANNELS.clearAiKey,
    (provider: AiProviderKind): AiSettingsView => clearAiKey(provider),
  );

  handle(IPC_CHANNELS.getPendingGeneration, (materialId: string) =>
    requireProject().getPendingGeneration(materialId),
  );

  handle(
    IPC_CHANNELS.generateSuggestions,
    async (request: GenerateSuggestionsRequest) => {
      const project = requireProject();
      const preferences = currentPreferences();
      const apiKey = resolveApiKey(request.provider, request.apiKey);
      if (!isSimulatorMode() && request.provider !== 'local' && !apiKey) {
        throw new UserFacingError(
          'Informe a chave de API do provedor escolhido antes de gerar as sugestões.',
        );
      }
      const baseUrl =
        request.baseUrl?.trim() ||
        preferences.baseUrl ||
        defaultBaseUrl(request.provider);
      return project.generateSuggestions(
        { ...request, baseUrl, apiKey },
        createAiClient(),
        broadcastGenerationProgress,
      );
    },
  );

  handle(
    IPC_CHANNELS.listQuarantine,
    (materialId?: string, includeResolved?: boolean) =>
      requireProject().listQuarantine(materialId, Boolean(includeResolved)),
  );

  handle(
    IPC_CHANNELS.adjustQuarantine,
    (request: AdjustQuarantineRequest) =>
      requireProject().adjustQuarantine(request),
  );

  handle(IPC_CHANNELS.discardQuarantine, (quarantineId: string) =>
    requireProject().discardQuarantine(quarantineId),
  );

  handle(IPC_CHANNELS.listAuditTrail, () =>
    requireProject().listAuditTrail(),
  );

  handle(IPC_CHANNELS.getValidationQueue, (materialId: string) =>
    requireProject().getValidationQueue(materialId),
  );

  handle(IPC_CHANNELS.acceptSuggestion, (suggestionId: string) =>
    requireProject().acceptSuggestion(suggestionId),
  );

  handle(
    IPC_CHANNELS.editSuggestion,
    (request: EditSuggestionRequest) =>
      requireProject().editSuggestion(request),
  );

  handle(IPC_CHANNELS.rejectSuggestion, (suggestionId: string) =>
    requireProject().rejectSuggestion(suggestionId),
  );

  handle(
    IPC_CHANNELS.createManualCoding,
    (request: CreateManualCodingRequest) =>
      requireProject().createManualCoding(request),
  );

  handle(IPC_CHANNELS.getCategoryTree, () =>
    requireProject().getCategoryTree(),
  );

  handle(IPC_CHANNELS.createCategory, (request: CreateCategoryRequest) =>
    requireProject().createCategory(request),
  );

  handle(IPC_CHANNELS.createCode, (request: CreateCodeRequest) =>
    requireProject().createCode(request),
  );

  handle(IPC_CHANNELS.getCategoryNodeEvidence, (nodeId: string) =>
    requireProject().getCategoryNodeEvidence(nodeId),
  );

  handle(
    IPC_CHANNELS.moveCategoryNode,
    (request: MoveCategoryNodeRequest) =>
      requireProject().moveCategoryNode(request),
  );

  handle(IPC_CHANNELS.renameCode, (request: RenameCodeRequest) =>
    requireProject().renameCode(request),
  );

  handle(IPC_CHANNELS.mergeCodes, (request: MergeCodesRequest) =>
    requireProject().mergeCodes(request),
  );

  handle(IPC_CHANNELS.chooseExportDirectory, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Escolher pasta para exportar os arquivos',
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled || result.filePaths.length === 0
      ? null
      : result.filePaths[0] ?? null;
  });

  handle(IPC_CHANNELS.getExportReadiness, () =>
    requireProject().getExportReadiness(),
  );

  handle(IPC_CHANNELS.savePrivacyTerms, (terms: string[]) =>
    requireProject().savePrivacyTerms(terms),
  );

  handle(IPC_CHANNELS.checkPrivacy, (terms?: string[]) =>
    requireProject().checkPrivacy(terms),
  );

  handle(IPC_CHANNELS.exportProject, (request: ExportProjectRequest) =>
    requireProject().exportProject(request),
  );
}

export function closeCurrentProject(): void {
  currentProject?.close();
  currentProject = null;
}
