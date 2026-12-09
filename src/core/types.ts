export interface TurnMarkers {
  question: string[];
  answer: string[];
}

export interface CreateProjectRequest {
  filePath: string;
  title: string;
  researchObjective: string;
  methodologyNotes: string;
}

export interface ProjectDetails {
  id: string;
  title: string;
  researchObjective: string;
  methodologyNotes: string;
  createdAt: string;
  updatedAt: string;
  filePath: string;
}

export interface MaterialSummary {
  id: string;
  externalCode: string;
  title: string;
  charLength: number;
  contentSha256: string;
  importedAt: string;
  contextUnitCount: number;
}

export interface ImportMaterialRequest {
  filePath: string;
  externalCode: string;
  title?: string;
  questionMarkers?: string[];
  answerMarkers?: string[];
}

export interface ContextUnitView {
  id: string;
  displayId: string;
  sequenceNum: number;
  startOffset: number;
  endOffset: number;
  excerptText: string;
  speakerTurnNote: string;
}

export interface WorkspaceState {
  project: ProjectDetails;
  materials: MaterialSummary[];
  defaultMarkers: TurnMarkers;
}

export interface StorageDiagnostics {
  foreignKeys: number;
  journalMode: string;
  synchronous: number;
  strictTables: string[];
}

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

export interface DialogoBridge {
  chooseProjectSavePath(): Promise<Result<string | null>>;
  chooseProjectFile(): Promise<Result<string | null>>;
  chooseMaterialFile(): Promise<Result<string | null>>;
  createProject(request: CreateProjectRequest): Promise<Result<WorkspaceState>>;
  openProject(filePath: string): Promise<Result<WorkspaceState>>;
  getWorkspace(): Promise<Result<WorkspaceState | null>>;
  getStorageDiagnostics(): Promise<Result<StorageDiagnostics>>;
  nextExternalCode(): Promise<Result<string>>;
  importMaterial(request: ImportMaterialRequest): Promise<Result<MaterialSummary>>;
  listContextUnits(materialId: string): Promise<Result<ContextUnitView[]>>;
  updateContextUnits(
    materialId: string,
    boundaries: number[],
  ): Promise<Result<ContextUnitView[]>>;
  mergeWithPrevious(
    materialId: string,
    unitId: string,
  ): Promise<Result<ContextUnitView[]>>;
  splitAt(materialId: string, offset: number): Promise<Result<ContextUnitView[]>>;
  moveBoundary(
    materialId: string,
    unitId: string,
    offset: number,
  ): Promise<Result<ContextUnitView[]>>;
}
