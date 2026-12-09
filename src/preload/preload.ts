import { contextBridge, ipcRenderer } from 'electron';
import type { DialogoBridge } from '../core/types';

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args) as Promise<T>;
}

const bridge: DialogoBridge = {
  chooseProjectSavePath: () => invoke('dialogo:choose-project-save'),
  chooseProjectFile: () => invoke('dialogo:choose-project-file'),
  chooseMaterialFile: () => invoke('dialogo:choose-material-file'),
  createProject: (request) => invoke('dialogo:create-project', request),
  openProject: (filePath) => invoke('dialogo:open-project', filePath),
  getWorkspace: () => invoke('dialogo:get-workspace'),
  getStorageDiagnostics: () => invoke('dialogo:storage-diagnostics'),
  nextExternalCode: () => invoke('dialogo:next-external-code'),
  importMaterial: (request) => invoke('dialogo:import-material', request),
  listContextUnits: (materialId) =>
    invoke('dialogo:list-context-units', materialId),
  updateContextUnits: (materialId, boundaries) =>
    invoke('dialogo:update-context-units', materialId, boundaries),
  mergeWithPrevious: (materialId, unitId) =>
    invoke('dialogo:merge-context-unit', materialId, unitId),
  splitAt: (materialId, offset) =>
    invoke('dialogo:split-context-unit', materialId, offset),
  moveBoundary: (materialId, unitId, offset) =>
    invoke('dialogo:move-context-boundary', materialId, unitId, offset),
};

contextBridge.exposeInMainWorld('dialogo', bridge);
