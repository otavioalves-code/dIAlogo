import type {
  ContextUnitView,
  DialogoBridge,
  MaterialSummary,
  Result,
  WorkspaceState,
} from '../core/types';

declare global {
  interface Window {
    dialogo?: DialogoBridge;
  }
}

let api: DialogoBridge;
let currentMaterialId: string | null = null;
let currentMaterial: MaterialSummary | null = null;
let pendingSplitOffset: number | null = null;

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Elemento da interface não encontrado: ${id}`);
  }
  return node as T;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function showError(target: HTMLElement, error: unknown): void {
  setMessage(target, messageOf(error), 'error');
}

/** Quantidade de pontos de código Unicode, a mesma unidade dos offsets do SQLite. */
function countCodePoints(text: string): number {
  let total = 0;
  for (const _character of text) {
    total += 1;
  }
  return total;
}

async function unwrap<T>(promise: Promise<Result<T>>): Promise<T> {
  const result = await promise;
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.value;
}

function setMessage(
  target: HTMLElement,
  text: string,
  kind: 'info' | 'error' | 'success' | null,
): void {
  target.textContent = text;
  if (!text) {
    target.removeAttribute('data-kind');
    return;
  }
  target.setAttribute('data-kind', kind ?? 'info');
}

function splitList(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function showWelcome(): void {
  element('welcome-screen').hidden = false;
  element('workspace-screen').hidden = true;
  element('project-chip').hidden = true;
}

function applyWorkspace(state: WorkspaceState): void {
  element('welcome-screen').hidden = true;
  element('workspace-screen').hidden = false;
  element('project-chip').hidden = false;

  element('project-title-chip').textContent = state.project.title;
  element('project-path-chip').textContent = state.project.filePath;
  element('summary-title').textContent = state.project.title;
  element('summary-path').textContent = state.project.filePath;
  element('summary-objective').textContent = state.project.researchObjective
    ? `Objetivo: ${state.project.researchObjective}`
    : 'Objetivo não informado.';
  element('summary-notes').textContent = state.project.methodologyNotes
    ? `Notas metodológicas: ${state.project.methodologyNotes}`
    : 'Sem notas metodológicas.';

  const ack = element<HTMLInputElement>('anonymization-ack');
  ack.checked = false;
  element<HTMLButtonElement>('import-material').disabled = true;

  element<HTMLInputElement>('question-markers').value =
    state.defaultMarkers.question.join(', ');
  element<HTMLInputElement>('answer-markers').value =
    state.defaultMarkers.answer.join(', ');

  renderMaterials(state.materials);
  element('context-panel').hidden = true;
  element('context-units').replaceChildren();
  currentMaterialId = null;
  currentMaterial = null;
  pendingSplitOffset = null;
  updateSelectionState();
  setMessage(element('import-message'), '', null);
  setMessage(element('materials-message'), '', null);
  void refreshNextCode();
}

function renderMaterials(materials: MaterialSummary[]): void {
  const body = element<HTMLTableSectionElement>('materials-body');
  body.replaceChildren();
  element('materials-empty').hidden = materials.length > 0;

  for (const material of materials) {
    const row = document.createElement('tr');
    row.setAttribute('data-testid', 'material-row');
    row.dataset.externalCode = material.externalCode;

    const codeCell = document.createElement('td');
    const code = document.createElement('strong');
    code.textContent = material.externalCode;
    code.setAttribute('data-testid', `material-code-${material.externalCode}`);
    codeCell.append(code);

    const titleCell = document.createElement('td');
    titleCell.textContent = material.title;

    const lengthCell = document.createElement('td');
    lengthCell.textContent = String(material.charLength);

    const shaCell = document.createElement('td');
    const sha = document.createElement('code');
    sha.className = 'sha';
    sha.textContent = material.contentSha256;
    sha.setAttribute('data-testid', `material-sha-${material.externalCode}`);
    shaCell.append(sha);

    const unitCell = document.createElement('td');
    unitCell.textContent = String(material.contextUnitCount);

    const actionCell = document.createElement('td');
    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.className = 'secondary';
    editButton.textContent = 'Editar recortes';
    editButton.setAttribute('data-testid', `edit-units-${material.externalCode}`);
    editButton.addEventListener('click', () => {
      void loadContext(material);
    });
    actionCell.append(editButton);

    row.append(codeCell, titleCell, lengthCell, shaCell, unitCell, actionCell);
    body.append(row);
  }
}

async function refreshNextCode(): Promise<void> {
  try {
    const code = await unwrap(api.nextExternalCode());
    element<HTMLInputElement>('material-code').value = code;
  } catch {
    // Sem projeto aberto ou limite de códigos: a importação ainda valida o código digitado.
  }
}

async function refreshMaterials(): Promise<void> {
  const state = await unwrap(api.getWorkspace());
  if (state) {
    renderMaterials(state.materials);
  }
}

async function loadContext(material: MaterialSummary): Promise<void> {
  const panel = element('context-panel');
  panel.hidden = false;
  currentMaterial = material;
  currentMaterialId = material.id;
  try {
    const units = await unwrap(api.listContextUnits(material.id));
    element('context-material-label').textContent = `${material.externalCode} — ${material.title}`;
    renderUnits(units);
    setMessage(
      element('context-message'),
      `Este material tem ${units.length} Unidades de Contexto. Arraste uma divisória ou selecione um trecho para ajustar.`,
      'info',
    );
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    showError(element('context-message'), error);
  }
}

function renderUnits(units: ContextUnitView[]): void {
  const container = element('context-units');
  container.replaceChildren();

  if (units.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'Nenhuma Unidade de Contexto neste material.';
    container.append(empty);
    updateSelectionState();
    return;
  }

  units.forEach((unit, index) => {
    if (index > 0) {
      container.append(createDivider(unit));
    }
    container.append(createUnitCard(unit, index));
  });
  updateSelectionState();
}

function createDivider(unit: ContextUnitView): HTMLElement {
  const divider = document.createElement('div');
  divider.className = 'divider';
  divider.setAttribute('data-testid', 'divider');
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-label', `Divisória antes de ${unit.displayId}`);
  divider.tabIndex = 0;
  divider.dataset.unitId = unit.id;
  divider.textContent = '↕ arraste para ajustar o corte';

  divider.addEventListener('pointerdown', (event: PointerEvent) => {
    startDividerDrag(event, divider, unit);
  });

  divider.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
      return;
    }
    event.preventDefault();
    const delta = event.key === 'ArrowDown' ? 10 : -10;
    const materialId = currentMaterialId;
    if (!materialId) {
      return;
    }
    void applyBoundaryMove(materialId, unit.id, unit.startOffset + delta);
  });

  return divider;
}

function startDividerDrag(
  event: PointerEvent,
  divider: HTMLElement,
  unit: ContextUnitView,
): void {
  if (event.button !== 0 || !currentMaterialId) {
    return;
  }
  const materialId = currentMaterialId;
  event.preventDefault();
  divider.classList.add('dragging');
  document.body.classList.add('dragging-divider');

  let lastX = event.clientX;
  let lastY = event.clientY;

  const onMove = (moveEvent: PointerEvent): void => {
    lastX = moveEvent.clientX;
    lastY = moveEvent.clientY;
  };
  const onUp = (): void => {
    window.removeEventListener('pointermove', onMove);
    divider.classList.remove('dragging');
    document.body.classList.remove('dragging-divider');
    const offset = caretOffsetAt(lastX, lastY);
    if (offset === null) {
      return;
    }
    void applyBoundaryMove(materialId, unit.id, offset);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp, { once: true });
}

async function applyBoundaryMove(
  materialId: string,
  unitId: string,
  offset: number,
): Promise<void> {
  try {
    const units = await unwrap(api.moveBoundary(materialId, unitId, offset));
    renderUnits(units);
    setMessage(
      element('context-message'),
      'Divisória ajustada. Nenhum caractere foi removido do texto.',
      'success',
    );
  } catch (error) {
    showError(element('context-message'), error);
  }
}

function createUnitCard(unit: ContextUnitView, index: number): HTMLElement {
  const article = document.createElement('article');
  article.className = 'unit';
  article.setAttribute('data-testid', 'context-unit');
  article.dataset.unitId = unit.id;

  const head = document.createElement('div');
  head.className = 'unit-head';

  const id = document.createElement('span');
  id.className = 'unit-id';
  id.textContent = unit.displayId;

  const note = document.createElement('span');
  note.className = 'unit-note';
  note.textContent = unit.speakerTurnNote || 'sem marcador de turno';

  const spacer = document.createElement('span');
  spacer.className = 'spacer';

  head.append(id, note, spacer);

  if (index > 0) {
    const merge = document.createElement('button');
    merge.type = 'button';
    merge.className = 'secondary';
    merge.textContent = 'Juntar com o anterior';
    merge.setAttribute('data-testid', `merge-${unit.displayId}`);
    merge.addEventListener('click', () => {
      const materialId = currentMaterialId;
      if (!materialId) {
        return;
      }
      void mergePrevious(materialId, unit.id);
    });
    head.append(merge);
  }

  const text = document.createElement('div');
  text.className = 'unit-text';
  const span = document.createElement('span');
  span.setAttribute('data-unit-text', '');
  span.dataset.start = String(unit.startOffset);
  span.dataset.unitId = unit.id;
  span.textContent = unit.excerptText;
  text.append(span);

  article.append(head, text);
  return article;
}

async function mergePrevious(materialId: string, unitId: string): Promise<void> {
  try {
    const units = await unwrap(api.mergeWithPrevious(materialId, unitId));
    renderUnits(units);
    setMessage(
      element('context-message'),
      'Unidades de Contexto juntadas.',
      'success',
    );
  } catch (error) {
    showError(element('context-message'), error);
  }
}

function caretOffsetAt(x: number, y: number): number | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (clientX: number, clientY: number) => Range | null;
    caretPositionFromPoint?: (
      clientX: number,
      clientY: number,
    ) => { offsetNode: Node; offset: number } | null;
  };

  let node: Node | null = null;
  let offset = 0;

  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  } else if (typeof doc.caretPositionFromPoint === 'function') {
    const position = doc.caretPositionFromPoint(x, y);
    if (position) {
      node = position.offsetNode;
      offset = position.offset;
    }
  }

  if (!node) {
    return null;
  }
  return offsetFromDomPoint(node, offset);
}

function offsetFromDomPoint(node: Node, offset: number): number | null {
  const domElement =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const span = domElement?.closest<HTMLElement>('[data-unit-text]');
  if (!span) {
    return null;
  }
  const start = Number(span.dataset.start);
  if (!Number.isInteger(start)) {
    return null;
  }
  try {
    const prefix = document.createRange();
    prefix.selectNodeContents(span);
    prefix.setEnd(node, offset);
    return start + countCodePoints(prefix.toString());
  } catch {
    return null;
  }
}

function computeSelectionOffset(): number | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return null;
  }
  const range = selection.getRangeAt(0);
  return offsetFromDomPoint(range.startContainer, range.startOffset);
}

function updateSelectionState(): void {
  pendingSplitOffset = computeSelectionOffset();
  const button = element<HTMLButtonElement>('split-selection');
  button.disabled = !currentMaterialId || pendingSplitOffset === null;
}

async function splitAtSelection(): Promise<void> {
  const materialId = currentMaterialId;
  const offset = pendingSplitOffset ?? computeSelectionOffset();
  if (!materialId || offset === null) {
    setMessage(
      element('context-message'),
      'Clique no ponto do texto onde deseja separar e use “Separar aqui”.',
      'error',
    );
    return;
  }
  try {
    const units = await unwrap(api.splitAt(materialId, offset));
    window.getSelection()?.removeAllRanges();
    renderUnits(units);
    setMessage(
      element('context-message'),
      'Unidade de Contexto separada no ponto selecionado.',
      'success',
    );
  } catch (error) {
    showError(element('context-message'), error);
  }
}

async function handleCreateProject(): Promise<void> {
  setMessage(element('welcome-message'), '', null);
  try {
    const state = await unwrap(
      api.createProject({
        filePath: element<HTMLInputElement>('project-path').value,
        title: element<HTMLInputElement>('project-title').value,
        researchObjective: element<HTMLTextAreaElement>('project-objective').value,
        methodologyNotes: element<HTMLTextAreaElement>('project-notes').value,
      }),
    );
    applyWorkspace(state);
  } catch (error) {
    showError(element('welcome-message'), error);
  }
}

async function handleOpenProject(): Promise<void> {
  setMessage(element('welcome-message'), '', null);
  try {
    const state = await unwrap(
      api.openProject(element<HTMLInputElement>('project-path').value),
    );
    applyWorkspace(state);
  } catch (error) {
    showError(element('welcome-message'), error);
  }
}

async function handleImport(): Promise<void> {
  const ack = element<HTMLInputElement>('anonymization-ack');
  if (!ack.checked) {
    setMessage(
      element('import-message'),
      'Confirme o aviso de anonimização prévia antes de importar o material.',
      'error',
    );
    return;
  }

  const button = element<HTMLButtonElement>('import-material');
  button.disabled = true;
  setMessage(element('import-message'), 'Importando e dividindo o material…', 'info');

  try {
    const material = await unwrap(
      api.importMaterial({
        filePath: element<HTMLInputElement>('material-path').value,
        externalCode: element<HTMLInputElement>('material-code').value,
        title: element<HTMLInputElement>('material-title').value,
        questionMarkers: splitList(
          element<HTMLInputElement>('question-markers').value,
        ),
        answerMarkers: splitList(element<HTMLInputElement>('answer-markers').value),
      }),
    );

    setMessage(
      element('import-message'),
      `Material ${material.externalCode} importado com ${material.contextUnitCount} Unidades de Contexto. SHA-256: ${material.contentSha256}`,
      'success',
    );
    element<HTMLInputElement>('material-path').value = '';
    element<HTMLInputElement>('material-title').value = '';
    await refreshMaterials();
    await refreshNextCode();
  } catch (error) {
    showError(element('import-message'), error);
  } finally {
    button.disabled = !ack.checked;
  }
}

function wireEvents(): void {
  element('create-project').addEventListener('click', () => {
    void handleCreateProject();
  });
  element('open-project').addEventListener('click', () => {
    void handleOpenProject();
  });
  element('choose-project-save').addEventListener('click', () => {
    void choosePath('chooseProjectSavePath', 'project-path', 'welcome-message');
  });
  element('choose-project-file').addEventListener('click', () => {
    void choosePath('chooseProjectFile', 'project-path', 'welcome-message');
  });
  element('choose-material-file').addEventListener('click', () => {
    void choosePath('chooseMaterialFile', 'material-path', 'import-message');
  });

  element<HTMLInputElement>('anonymization-ack').addEventListener('change', () => {
    const ack = element<HTMLInputElement>('anonymization-ack');
    element<HTMLButtonElement>('import-material').disabled = !ack.checked;
  });

  element('import-material').addEventListener('click', () => {
    void handleImport();
  });

  const splitButton = element<HTMLButtonElement>('split-selection');
  splitButton.addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
  splitButton.addEventListener('click', () => {
    void splitAtSelection();
  });

  element('reload-units').addEventListener('click', () => {
    if (currentMaterial) {
      void loadContext(currentMaterial);
    }
  });

  document.addEventListener('selectionchange', updateSelectionState);
}

async function choosePath(
  method: 'chooseProjectSavePath' | 'chooseProjectFile' | 'chooseMaterialFile',
  inputId: string,
  messageId: string,
): Promise<void> {
  try {
    const chosen = await unwrap(api[method]());
    if (chosen) {
      element<HTMLInputElement>(inputId).value = chosen;
    }
  } catch (error) {
    showError(element(messageId), error);
  }
}

async function main(): Promise<void> {
  if (!window.dialogo) {
    const welcome = document.getElementById('welcome-screen');
    if (welcome) {
      welcome.textContent =
        'Falha de segurança: o canal seguro do aplicativo não foi carregado. Feche e abra o dIAlogo novamente.';
    }
    return;
  }

  api = window.dialogo;
  wireEvents();
  updateSelectionState();

  try {
    const state = await unwrap(api.getWorkspace());
    if (state) {
      applyWorkspace(state);
    } else {
      showWelcome();
    }
  } catch (error) {
    showError(element('welcome-message'), error);
  }
}

void main();
