/**
 * Nomes dos canais IPC compartilhados entre o processo principal e o preload.
 * Manter uma fonte única evita que um erro de digitação quebre a ponte em silêncio.
 */
export const IPC_CHANNELS = {
  chooseProjectSave: 'dialogo:choose-project-save',
  chooseProjectFile: 'dialogo:choose-project-file',
  chooseMaterialFile: 'dialogo:choose-material-file',
  createProject: 'dialogo:create-project',
  openProject: 'dialogo:open-project',
  getWorkspace: 'dialogo:get-workspace',
  nextExternalCode: 'dialogo:next-external-code',
  importMaterial: 'dialogo:import-material',
  listContextUnits: 'dialogo:list-context-units',
  mergeContextUnit: 'dialogo:merge-context-unit',
  splitContextUnit: 'dialogo:split-context-unit',
  moveContextBoundary: 'dialogo:move-context-boundary',
  getAiSettings: 'dialogo:get-ai-settings',
  saveAiSettings: 'dialogo:save-ai-settings',
  clearAiKey: 'dialogo:clear-ai-key',
  getPendingGeneration: 'dialogo:get-pending-generation',
  generateSuggestions: 'dialogo:generate-suggestions',
  listQuarantine: 'dialogo:list-quarantine',
  generationProgress: 'dialogo:generation-progress',
  getValidationQueue: 'dialogo:get-validation-queue',
  acceptSuggestion: 'dialogo:accept-suggestion',
  editSuggestion: 'dialogo:edit-suggestion',
  rejectSuggestion: 'dialogo:reject-suggestion',
  getCategoryTree: 'dialogo:get-category-tree',
  getCategoryNodeEvidence: 'dialogo:get-category-node-evidence',
  moveCategoryNode: 'dialogo:move-category-node',
  renameCode: 'dialogo:rename-code',
  mergeCodes: 'dialogo:merge-codes',
} as const;
