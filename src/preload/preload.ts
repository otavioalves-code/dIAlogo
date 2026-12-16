import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../core/channels';
import type { DialogoBridge } from '../core/types';

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args) as Promise<T>;
}

const bridge: DialogoBridge = {
  chooseProjectSavePath: () => invoke(IPC_CHANNELS.chooseProjectSave),
  chooseProjectFile: () => invoke(IPC_CHANNELS.chooseProjectFile),
  chooseMaterialFile: () => invoke(IPC_CHANNELS.chooseMaterialFile),
  createProject: (request) => invoke(IPC_CHANNELS.createProject, request),
  openProject: (filePath) => invoke(IPC_CHANNELS.openProject, filePath),
  getWorkspace: () => invoke(IPC_CHANNELS.getWorkspace),
  nextExternalCode: () => invoke(IPC_CHANNELS.nextExternalCode),
  importMaterial: (request) => invoke(IPC_CHANNELS.importMaterial, request),
  listContextUnits: (materialId) =>
    invoke(IPC_CHANNELS.listContextUnits, materialId),
  mergeWithPrevious: (materialId, unitId) =>
    invoke(IPC_CHANNELS.mergeContextUnit, materialId, unitId),
  splitAt: (materialId, offset) =>
    invoke(IPC_CHANNELS.splitContextUnit, materialId, offset),
  moveBoundary: (materialId, unitId, offset) =>
    invoke(IPC_CHANNELS.moveContextBoundary, materialId, unitId, offset),
  getAiSettings: (provider) => invoke(IPC_CHANNELS.getAiSettings, provider),
  saveAiSettings: (request) =>
    invoke(IPC_CHANNELS.saveAiSettings, request),
  clearAiKey: (provider) => invoke(IPC_CHANNELS.clearAiKey, provider),
  getPendingGeneration: (materialId) =>
    invoke(IPC_CHANNELS.getPendingGeneration, materialId),
  getExportStatus: () => invoke(IPC_CHANNELS.getExportStatus),
  listProhibitedTerms: () => invoke(IPC_CHANNELS.listProhibitedTerms),
  saveProhibitedTerms: (terms) => invoke(IPC_CHANNELS.saveProhibitedTerms, terms),
  chooseExportDirectory: () => invoke(IPC_CHANNELS.chooseExportDirectory),
  exportProject: (request) => invoke(IPC_CHANNELS.exportProject, request),
  generateSuggestions: (request) =>
    invoke(IPC_CHANNELS.generateSuggestions, request),
  listQuarantine: (materialId, includeResolved) =>
    invoke(IPC_CHANNELS.listQuarantine, materialId, includeResolved),
  adjustQuarantine: (request) =>
    invoke(IPC_CHANNELS.adjustQuarantine, request),
  discardQuarantine: (quarantineId) =>
    invoke(IPC_CHANNELS.discardQuarantine, quarantineId),
  listAuditTrail: () => invoke(IPC_CHANNELS.listAuditTrail),
  getValidationQueue: (materialId) =>
    invoke(IPC_CHANNELS.getValidationQueue, materialId),
  acceptSuggestion: (suggestionId) =>
    invoke(IPC_CHANNELS.acceptSuggestion, suggestionId),
  editSuggestion: (request) =>
    invoke(IPC_CHANNELS.editSuggestion, request),
  rejectSuggestion: (suggestionId) =>
    invoke(IPC_CHANNELS.rejectSuggestion, suggestionId),
  createManualCoding: (request) =>
    invoke(IPC_CHANNELS.createManualCoding, request),
  getCategoryTree: () => invoke(IPC_CHANNELS.getCategoryTree),
  createCategory: (request) => invoke(IPC_CHANNELS.createCategory, request),
  createCode: (request) => invoke(IPC_CHANNELS.createCode, request),
  getCategoryNodeEvidence: (nodeId) =>
    invoke(IPC_CHANNELS.getCategoryNodeEvidence, nodeId),
  moveCategoryNode: (request) =>
    invoke(IPC_CHANNELS.moveCategoryNode, request),
  renameCode: (request) => invoke(IPC_CHANNELS.renameCode, request),
  mergeCodes: (request) => invoke(IPC_CHANNELS.mergeCodes, request),
  onGenerationProgress: (callback) => {
    const listener = (
      _event: unknown,
      progress: Parameters<typeof callback>[0],
    ): void => {
      callback(progress);
    };
    ipcRenderer.on(IPC_CHANNELS.generationProgress, listener);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.generationProgress, listener);
    };
  },
};

contextBridge.exposeInMainWorld('dialogo', bridge);
