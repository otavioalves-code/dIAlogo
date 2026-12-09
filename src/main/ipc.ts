import path from 'node:path';
import { app, dialog, ipcMain } from 'electron';
import { DialogoProject } from '../core/project';
import { DEFAULT_TURN_MARKERS } from '../core/segmentation';
import { UserFacingError } from '../core/errors';
import type {
  ContextUnitView,
  CreateProjectRequest,
  ImportMaterialRequest,
  MaterialSummary,
  Result,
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

export function registerIpcHandlers(): void {
  handle('dialogo:choose-project-save', async () => {
    const result = await dialog.showSaveDialog({
      title: 'Salvar projeto dIAlogo',
      defaultPath: path.join(app.getPath('documents'), 'meu-projeto.dialogo.sqlite'),
      filters: [{ name: 'Projeto dIAlogo', extensions: ['sqlite'] }],
    });
    return result.canceled || !result.filePath ? null : result.filePath;
  });

  handle('dialogo:choose-project-file', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Abrir projeto dIAlogo',
      properties: ['openFile'],
      filters: [{ name: 'Projeto dIAlogo', extensions: ['sqlite'] }],
    });
    return result.canceled || result.filePaths.length === 0
      ? null
      : result.filePaths[0] ?? null;
  });

  handle('dialogo:choose-material-file', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Escolher Material de Pesquisa',
      properties: ['openFile'],
      filters: [{ name: 'Material de Pesquisa', extensions: ['txt', 'docx'] }],
    });
    return result.canceled || result.filePaths.length === 0
      ? null
      : result.filePaths[0] ?? null;
  });

  handle('dialogo:create-project', (request: CreateProjectRequest) => {
    const project = DialogoProject.create(request);
    currentProject?.close();
    currentProject = project;
    return workspaceState();
  });

  handle('dialogo:open-project', (filePath: string) => {
    const project = DialogoProject.open(filePath);
    currentProject?.close();
    currentProject = project;
    return workspaceState();
  });

  handle('dialogo:get-workspace', () => (currentProject ? workspaceState() : null));

  handle('dialogo:storage-diagnostics', () =>
    requireProject().getStorageDiagnostics(),
  );

  handle('dialogo:next-external-code', () => requireProject().nextExternalCode());

  handle('dialogo:import-material', (request: ImportMaterialRequest) =>
    requireProject().importMaterial(request),
  );

  handle('dialogo:list-context-units', (materialId: string) =>
    requireProject().listContextUnits(materialId),
  );

  handle(
    'dialogo:update-context-units',
    (materialId: string, boundaries: number[]): ContextUnitView[] =>
      requireProject().updateContextUnits(materialId, boundaries),
  );

  handle('dialogo:merge-context-unit', (materialId: string, unitId: string) =>
    requireProject().mergeWithPrevious(materialId, unitId),
  );

  handle('dialogo:split-context-unit', (materialId: string, offset: number) =>
    requireProject().splitAt(materialId, offset),
  );

  handle(
    'dialogo:move-context-boundary',
    (materialId: string, unitId: string, offset: number) =>
      requireProject().moveBoundary(materialId, unitId, offset),
  );
}

export function closeCurrentProject(): void {
  currentProject?.close();
  currentProject = null;
}

export type { MaterialSummary };
