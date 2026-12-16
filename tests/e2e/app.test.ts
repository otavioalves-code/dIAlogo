import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  _electron as electron,
  type ElectronApplication,
  type Page,
} from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countCodePoints, sliceCodePoints } from '../../src/core/text-offsets';
import {
  SYNTHETIC_DOCX_PARAGRAPHS,
  SYNTHETIC_PARAGRAPH_TXT,
  SYNTHETIC_TXT,
  newProjectFile,
  openRawDatabase,
  tempDir,
  writeDocx,
  writeTxt,
} from '../core/helpers';

let directory = '';
let projectFile = '';
let generationProjectFile = '';
let generationUserData = '';
let validationProjectFile = '';
let validationUserData = '';
let transversalProjectFile = '';
let transversalUserData = '';
let exportProjectFile = '';
let exportUserData = '';
let exportTxtPath = '';
let exportOutputDir = '';
let txtPath = '';
let docxPath = '';
let fallbackPath = '';
let editedUnitCount = 0;

const apps: ElectronApplication[] = [];

/**
 * Remove a variável `ELECTRON_RUN_AS_NODE` herdada do terminal: se ela existir,
 * o Electron inicia como Node puro e não abre a janela do aplicativo.
 */
function electronEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key === 'ELECTRON_RUN_AS_NODE' || value === undefined) {
      continue;
    }
    environment[key] = value;
  }
  return environment;
}

async function launch(options: {
  env?: Record<string, string>;
  userDataDir?: string;
} = {}): Promise<{ app: ElectronApplication; page: Page }> {
  let lastError: unknown = null;
  let lastDiagnostics: string[] = [];
  const args = options.userDataDir
    ? ['.', `--user-data-dir=${options.userDataDir}`]
    : ['.'];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const app = await electron.launch({
      args,
      cwd: process.cwd(),
      env: { ...electronEnvironment(), ...options.env },
      timeout: 60000,
    });
    const diagnostics: string[] = [];
    try {
      const page = await app.firstWindow();
      page.on('console', (message) => diagnostics.push(`console: ${message.text()}`));
      page.on('pageerror', (error) => diagnostics.push(`pageerror: ${error.message}`));
      await page.waitForLoadState('domcontentloaded');
      await page.waitForSelector('[data-testid="welcome-screen"]');
      // Em máquinas lentas o preload pode terminar depois do primeiro DOM.
      await page.waitForFunction(
        () =>
          typeof (window as unknown as { dialogo?: unknown }).dialogo === 'object',
        undefined,
        { timeout: 30000 },
      );
      apps.push(app);
      return { app, page };
    } catch (error) {
      lastError = error;
      lastDiagnostics = diagnostics.slice();
      try {
        await app.close();
      } catch {
        // Segunda tentativa abaixo.
      }
    }
  }
  const detail = lastDiagnostics.length
    ? `\nDiagnóstico da janela:\n${lastDiagnostics.join('\n')}`
    : '';
  throw new Error(
    `Não foi possível abrir a janela do Electron. ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }${detail}`,
  );
}

async function waitForUnitCount(page: Page, count: number): Promise<void> {
  await page.waitForFunction(
    (expected) =>
      document.querySelectorAll('[data-testid="context-unit"]').length === expected,
    count,
  );
}

async function unitTexts(page: Page): Promise<string[]> {
  return page
    .locator('[data-testid="context-unit"] [data-unit-text]')
    .allTextContents();
}

beforeAll(async () => {
  directory = tempDir('dialogo-e2e-');
  generationUserData = tempDir('dialogo-e2e-userdata-');
  validationUserData = tempDir('dialogo-e2e-validacao-');
  transversalUserData = tempDir('dialogo-e2e-transversal-');
  exportUserData = tempDir('dialogo-e2e-export-');
  projectFile = newProjectFile(directory, 'pesquisa-sintetica');
  generationProjectFile = newProjectFile(directory, 'pipeline-bardin');
  validationProjectFile = newProjectFile(directory, 'validacao-guiada');
  transversalProjectFile = newProjectFile(directory, 'telas-transversais');
  exportProjectFile = newProjectFile(directory, 'exportacao-cientifica');
  exportOutputDir = path.join(directory, 'saida-exportacao-e2e');
  txtPath = writeTxt(directory, 'entrevista-1.txt', SYNTHETIC_TXT);
  exportTxtPath = writeTxt(directory, 'e01-sintetico.txt', SYNTHETIC_TXT);
  docxPath = await writeDocx(directory, 'entrevista-2.docx', SYNTHETIC_DOCX_PARAGRAPHS);
  fallbackPath = writeTxt(directory, 'relato-3.txt', SYNTHETIC_PARAGRAPH_TXT);
});

afterAll(async () => {
  for (const app of apps) {
    try {
      await app.close();
    } catch {
      // O aplicativo já pode ter sido fechado pelo teste.
    }
  }
  rmSync(directory, { recursive: true, force: true });
  rmSync(generationUserData, { recursive: true, force: true });
  rmSync(validationUserData, { recursive: true, force: true });
  rmSync(transversalUserData, { recursive: true, force: true });
  rmSync(exportUserData, { recursive: true, force: true });
});

describe('janela Electron ponta a ponta', () => {
  it('cria projeto, exige anonimização, importa TXT/DOCX e permite ajustar os recortes', async () => {
    const { app, page } = await launch();

    const httpRequests: string[] = [];
    page.on('request', (request) => {
      if (/^https?:/i.test(request.url())) {
        httpRequests.push(request.url());
      }
    });

    const security = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) {
        return null;
      }
      const contents = window.webContents as unknown as {
        getLastWebPreferences?: () => {
          contextIsolation?: boolean;
          nodeIntegration?: boolean;
          sandbox?: boolean;
        };
      };
      const preferences = contents.getLastWebPreferences?.() ?? {};
      return {
        contextIsolation: preferences.contextIsolation,
        nodeIntegration: preferences.nodeIntegration,
        sandbox: preferences.sandbox,
      };
    });
    expect(security).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });

    const rendererGlobals = await page.evaluate(() => {
      const scope = window as unknown as {
        require?: unknown;
        process?: unknown;
        dialogo?: unknown;
      };
      return {
        requireType: typeof scope.require,
        processType: typeof scope.process,
        bridgeType: typeof scope.dialogo,
        protocol: location.protocol,
      };
    });
    expect(rendererGlobals.bridgeType).toBe('object');
    expect(rendererGlobals.requireType).toBe('undefined');
    expect(rendererGlobals.processType).toBe('undefined');
    expect(rendererGlobals.protocol).toBe('file:');

    await page.getByTestId('project-path').fill(projectFile);
    await page.getByTestId('project-title').fill('Pesquisa sintética E2E');
    await page.getByTestId('project-objective').fill('Objetivo fictício.');
    await page.getByTestId('create-project').click();
    await page.waitForSelector('[data-testid="workspace-screen"]', {
      state: 'visible',
    });

    await page.waitForSelector('[data-testid="anonymization-notice"]', {
      state: 'visible',
    });
    expect(await page.getByTestId('import-material').isDisabled()).toBe(true);
    await page.getByTestId('anonymization-ack').check();
    expect(await page.getByTestId('import-material').isEnabled()).toBe(true);

    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="material-code"]') as HTMLInputElement)
          ?.value === 'E01',
    );
    await page.getByTestId('material-path').fill(txtPath);
    await page.getByTestId('material-title').fill('Entrevista fictícia 1');
    await page.getByTestId('import-material').click();
    await page.waitForSelector('[data-testid="material-row"]');

    const firstSha = await page.getByTestId('material-sha-E01').textContent();
    expect(firstSha).toMatch(/^[0-9a-f]{64}$/);
    expect(await page.getByTestId('import-message').textContent()).toContain(
      'Material E01 importado',
    );

    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="material-code"]') as HTMLInputElement)
          ?.value === 'E02',
    );
    await page.getByTestId('material-path').fill(docxPath);
    await page.getByTestId('import-material').click();
    await page.waitForSelector('[data-testid="material-code-E02"]');

    const secondSha = await page.getByTestId('material-sha-E02').textContent();
    expect(secondSha).toMatch(/^[0-9a-f]{64}$/);
    expect(secondSha).not.toBe(firstSha);

    await page.getByTestId('edit-units-E02').click();
    await waitForUnitCount(page, 3);
    const docxNotes = await page.locator('.unit-note').allTextContents();
    expect(docxNotes).toEqual(['abertura', 'pergunta em negrito', 'pergunta em negrito']);
    const docxTexts = await unitTexts(page);
    expect(docxTexts[0]).toContain('E02_SINTETICO');
    expect(docxTexts[1]).toContain('Como você avalia o acolhimento?');
    expect(docxTexts[1]).toContain('Foi acolhedor. A recepção explicou o fluxo.');
    expect(docxTexts[2]).toContain('E o acompanhamento?');
    expect(docxTexts[2]).toContain('Notei continuidade no cuidado.');

    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="material-code"]') as HTMLInputElement)
          ?.value === 'E03',
    );
    await page.getByTestId('material-path').fill(fallbackPath);
    await page.getByTestId('import-material').click();
    await page.waitForSelector('[data-testid="material-code-E03"]');
    await page.getByTestId('edit-units-E03').click();
    await waitForUnitCount(page, 3);
    const fallbackTexts = await unitTexts(page);
    expect(fallbackTexts[0]).toContain('Primeiro parágrafo do relato fictício.');
    expect(fallbackTexts[1]).toContain('Segundo parágrafo.');
    expect(fallbackTexts[2]).toContain('Terceiro parágrafo.');

    await page.getByTestId('edit-units-E01').click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-unit-text]')
          ?.textContent?.includes('E01_SINTETICO') === true,
    );
    await waitForUnitCount(page, 3);

    let texts = await unitTexts(page);
    expect(texts[0]).toContain('E01_SINTETICO');
    expect(texts[1]).toContain('Como você avalia o acolhimento?');
    expect(texts[1]).toContain('O acolhimento começou na recepção.');
    expect(texts[2]).toContain('E o acompanhamento?');

    await page.getByTestId('merge-CU-002').click();
    await waitForUnitCount(page, 2);
    texts = await unitTexts(page);
    expect(texts[0]).toContain('E01_SINTETICO');
    expect(texts[0]).toContain('Como você avalia o acolhimento?');

    const splitOffset = await page.evaluate(() => {
      const span = document.querySelector('[data-unit-text]');
      const textNode = span?.firstChild;
      if (!span || !textNode) {
        return null;
      }
      const content = textNode.textContent ?? '';
      const index = content.indexOf('Entrevistador:');
      if (index < 0) {
        return null;
      }
      const target = index + 8;
      const prefix = content.slice(0, target);
      const range = document.createRange();
      range.setStart(textNode, target);
      range.setEnd(textNode, Math.min(target + 1, content.length));
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return { target, prefix };
    });
    expect(splitOffset).not.toBeNull();
    await page.waitForFunction(
      () =>
        !(document.querySelector('[data-testid="split-selection"]') as HTMLButtonElement)
          .disabled,
    );
    await page.getByTestId('split-selection').click();
    await waitForUnitCount(page, 3);
    expect(
      await page.getByTestId('context-message').textContent(),
    ).toContain('separada no ponto selecionado');
    texts = await unitTexts(page);
    expect(texts[0]).toBe(splitOffset!.prefix);
    expect(texts[1]).toContain('Como você avalia o acolhimento?');

    const divider = page.locator('[data-testid="divider"]').first();
    await divider.scrollIntoViewIfNeeded();
    const dividerBox = await divider.boundingBox();
    const firstText = page
      .locator('[data-testid="context-unit"]')
      .nth(0)
      .locator('[data-unit-text]');
    const firstBox = await firstText.boundingBox();
    expect(dividerBox).not.toBeNull();
    expect(firstBox).not.toBeNull();

    const beforeDrag = (await unitTexts(page))[0] ?? '';
    if (dividerBox && firstBox) {
      const targetX = firstBox.x + Math.min(80, firstBox.width / 2);
      const targetY = Math.max(
        firstBox.y + 2,
        Math.min(firstBox.y + firstBox.height / 2, dividerBox.y - 24),
      );
      await page.mouse.move(
        dividerBox.x + dividerBox.width / 2,
        dividerBox.y + dividerBox.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(targetX, targetY, { steps: 10 });
      await page.mouse.up();
    }
    await page.waitForFunction(
      (previousLength) => {
        const first = document.querySelector(
          '[data-testid="context-unit"] [data-unit-text]',
        );
        return (first?.textContent?.length ?? 0) < previousLength;
      },
      beforeDrag.length,
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="context-message"]')
          ?.textContent?.includes('Divisória ajustada') === true,
    );

    editedUnitCount = (await unitTexts(page)).length;
    expect(editedUnitCount).toBe(3);

    const immutability = await app.evaluate(async (_electron, filePath) => {
      const mainModule = process.mainModule as
        | (NodeModule & { require: (id: string) => unknown })
        | undefined;
      if (!mainModule) {
        throw new Error('Módulo principal do Electron indisponível');
      }
      const { DatabaseSync } = mainModule.require('node:sqlite') as typeof import('node:sqlite');
      const db = new DatabaseSync(filePath);
      const result = { text: '', sha: '', title: '' };
      try {
        const material = db
          .prepare('SELECT id FROM research_materials WHERE external_code = ?')
          .get('E01') as { id: string } | undefined;
        if (!material) {
          throw new Error('Material E01 não persistido');
        }
        try {
          db.prepare('UPDATE research_materials SET content_text = ? WHERE id = ?').run(
            'texto adulterado',
            material.id,
          );
          result.text = 'permitido';
        } catch (error) {
          result.text = error instanceof Error ? error.message : String(error);
        }
        try {
          db.prepare('UPDATE research_materials SET content_sha256 = ? WHERE id = ?').run(
            '0'.repeat(64),
            material.id,
          );
          result.sha = 'permitido';
        } catch (error) {
          result.sha = error instanceof Error ? error.message : String(error);
        }
        try {
          db.prepare('UPDATE research_materials SET title = ? WHERE id = ?').run(
            'Título revisado',
            material.id,
          );
          result.title = 'permitido';
        } catch (error) {
          result.title = error instanceof Error ? error.message : String(error);
        }
      } finally {
        db.close();
      }
      return result;
    }, projectFile);
    expect(immutability.text).toMatch(/imutavel/i);
    expect(immutability.sha).toMatch(/imutavel/i);
    expect(immutability.title).toBe('permitido');

    expect(httpRequests).toEqual([]);

    await app.close();
  });

  it('reabre o arquivo .dialogo.sqlite existente com materiais e recortes persistidos', async () => {
    const db = openRawDatabase(projectFile);
    try {
      const material = db
        .prepare(
          'SELECT id, content_text, content_sha256 FROM research_materials WHERE external_code = ?',
        )
        .get('E01') as
        | { id: string; content_text: string; content_sha256: string }
        | undefined;
      expect(material).toBeTruthy();
      if (!material) {
        throw new Error('Material E01 não persistido');
      }
      expect(material.content_sha256).toMatch(/^[0-9a-f]{64}$/);

      const rows = db
        .prepare(
          `SELECT sequence_num, start_offset, end_offset, excerpt_text
           FROM context_units WHERE research_material_id = ?
           ORDER BY sequence_num`,
        )
        .all(material.id) as Array<{
        sequence_num: number;
        start_offset: number;
        end_offset: number;
        excerpt_text: string;
      }>;

      expect(rows.length).toBe(editedUnitCount);
      expect(rows.length).toBeGreaterThan(1);
      expect(rows[0]!.sequence_num).toBe(1);
      expect(rows[0]!.start_offset).toBe(0);
      expect(rows[rows.length - 1]!.end_offset).toBe(
        countCodePoints(material.content_text),
      );
      rows.forEach((row, index) => {
        expect(row.excerpt_text).toBe(
          sliceCodePoints(material.content_text, row.start_offset, row.end_offset),
        );
        if (index + 1 < rows.length) {
          expect(row.end_offset).toBe(rows[index + 1]!.start_offset);
        }
      });
      expect(rows.map((row) => row.excerpt_text).join('')).toBe(
        material.content_text,
      );
    } finally {
      db.close();
    }

    const { page } = await launch();
    await page.getByTestId('project-path').fill(projectFile);
    await page.getByTestId('open-project').click();
    await page.waitForSelector('[data-testid="workspace-screen"]', {
      state: 'visible',
    });
    await page.waitForSelector('[data-testid="material-code-E02"]');
    await page.getByTestId('edit-units-E01').click();
    await waitForUnitCount(page, editedUnitCount);
    expect((await unitTexts(page)).length).toBe(editedUnitCount);
  });

  it('gera sugestões no simulador, mostra o resumo 5a e persiste a quarentena', async () => {
    const { app, page } = await launch({
      env: { DIALOGO_AI_SIMULATOR: '1' },
      userDataDir: generationUserData,
    });

    const userData = await app.evaluate(({ app: electronApp }) =>
      electronApp.getPath('userData'),
    );
    expect(userData.toLowerCase()).toBe(generationUserData.toLowerCase());

    const httpRequests: string[] = [];
    page.on('request', (request) => {
      if (/^https?:/i.test(request.url())) {
        httpRequests.push(request.url());
      }
    });

    await page.getByTestId('project-path').fill(generationProjectFile);
    await page.getByTestId('project-title').fill('Pipeline Bardin E2E');
    await page.getByTestId('project-objective').fill('Objetivo fictício.');
    await page.getByTestId('create-project').click();
    await page.waitForSelector('[data-testid="workspace-screen"]', {
      state: 'visible',
    });
    await page.getByTestId('anonymization-ack').check();
    await page.getByTestId('material-path').fill(txtPath);
    await page.getByTestId('material-code').fill('E01_SINTETICO');
    await page.getByTestId('material-title').fill('Entrevista fictícia');
    await page.getByTestId('import-material').click();
    await page.waitForSelector('[data-testid="material-code-E01_SINTETICO"]');

    await page.waitForFunction(
      () =>
        Array.from(
          document.querySelectorAll('[data-testid="generation-material"] option'),
        ).some((option) => option.textContent?.includes('E01_SINTETICO') === true),
    );
    await page.getByTestId('ai-provider').selectOption('local');
    await page.getByTestId('ai-model').fill('modelo-simulado-e2e');
    await page
      .getByTestId('ai-base-url')
      .fill('http://localhost:11434/v1');
    await page.getByTestId('ai-batch-size').selectOption('5');
    await page.evaluate(() => {
      const scope = window as typeof window & {
        generationProgressLog?: Array<{
          phase: string;
          batchesCompleted: number;
          batchIndex: number;
          batchCount: number;
        }>;
      };
      scope.generationProgressLog = [];
      window.dialogo?.onGenerationProgress((progress) => {
        scope.generationProgressLog?.push({
          phase: progress.phase,
          batchesCompleted: progress.batchesCompleted,
          batchIndex: progress.batchIndex,
          batchCount: progress.batchCount,
        });
      });
    });
    await page.getByTestId('generate-suggestions').click();

    await page.waitForSelector('[data-testid="generation-summary"]', {
      state: 'visible',
      timeout: 30000,
    });
    expect(await page.getByTestId('summary-material').textContent()).toContain(
      'E01_SINTETICO',
    );
    expect(await page.getByTestId('summary-contexts').textContent()).toBe('3');
    expect(await page.getByTestId('summary-suggestions').textContent()).toBe('2');
    expect(await page.getByTestId('summary-quarantine').textContent()).toBe('1');
    expect(await page.getByTestId('summary-details').textContent()).toContain(
      '1 lote(s)',
    );

    const progress = await page.evaluate(() => {
      const scope = window as typeof window & {
        generationProgressLog?: Array<{
          phase: string;
          batchesCompleted: number;
          batchIndex: number;
          batchCount: number;
        }>;
      };
      return scope.generationProgressLog ?? [];
    });
    expect(progress.every((item) => item.batchCount === 1)).toBe(true);
    expect(progress.find((item) => item.phase === 'preparing')).toMatchObject({
      batchesCompleted: 0,
      batchIndex: 0,
    });
    expect(
      progress.filter(
        (item) => item.phase === 'batch' && item.batchesCompleted === 0,
      ),
    ).toHaveLength(1); // lote inicial; repair/saving não contam
    expect(
      progress.filter(
        (item) => item.phase === 'batch' && item.batchesCompleted === 1,
      ),
    ).toHaveLength(1); // somente lote concluído; finished não entra aqui
    expect(
      progress.filter(
        (item) => item.phase === 'batch' && item.batchesCompleted === 1,
      )[0],
    ).toMatchObject({ batchIndex: 1 });
    expect(
      progress.filter((item) => item.phase === 'repair').every(
        (item) => item.batchesCompleted === 0,
      ),
    ).toBe(true);
    expect(
      progress.filter((item) => item.phase === 'saving').every(
        (item) => item.batchesCompleted === 0,
      ),
    ).toBe(true);
    expect(progress.at(-1)).toMatchObject({
      phase: 'finished',
      batchesCompleted: 1,
      batchIndex: 1,
      batchCount: 1,
    });
    expect(progress.filter((item) => item.phase === 'repair').length).toBe(1);
    const progressBar = page.locator('#ai-progress-bar');
    expect(
      await progressBar.evaluate(
        (element) => (element as HTMLProgressElement).value,
      ),
    ).toBe(1);
    expect(
      await progressBar.evaluate(
        (element) => (element as HTMLProgressElement).max,
      ),
    ).toBe(1);

    await page.getByTestId('start-validation').click();
    await page.waitForSelector('[data-testid="validation-panel"]', {
      state: 'visible',
    });
    expect(await page.getByTestId('validation-step').textContent()).toBe(
      'Unidade de Contexto 1 de 2',
    );
    expect(await page.getByTestId('validation-legend-item').count()).toBe(2);

    await page.getByTestId('review-attention').click();
    await page.waitForSelector('[data-testid="quarantine-item"]');
    expect(await page.getByTestId('quarantine-item').count()).toBe(1);
    const quarantineText = await page
      .getByTestId('quarantine-item')
      .first()
      .textContent();
    expect(quarantineText).toContain('CU-003');
    expect(quarantineText).toContain('Paráfrase');

    await page.getByTestId('view-contexts').click();
    await page.waitForSelector('#context-panel', { state: 'visible' });
    await waitForUnitCount(page, 3);

    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="ai-pending"]')
          ?.textContent?.includes('2 sugestão(ões)') === true &&
        document
          .querySelector('[data-testid="ai-pending"]')
          ?.textContent?.includes('1 trecho(s) em atenção') === true,
    );
    expect(httpRequests).toEqual([]);

    await app.close();

    const db = openRawDatabase(generationProjectFile);
    try {
      const material = db
        .prepare(
          'SELECT id, content_text FROM research_materials WHERE external_code = ?',
        )
        .get('E01_SINTETICO') as
        | { id: string; content_text: string }
        | undefined;
      expect(material).toBeTruthy();
      if (!material) {
        throw new Error('Material E01_SINTETICO não persistido');
      }

      const run = db
        .prepare(
          `SELECT status, contexts_analyzed, suggestions_count, quarantine_count
           FROM generation_runs WHERE material_id = ?`,
        )
        .get(material.id) as
        | {
            status: string;
            contexts_analyzed: number;
            suggestions_count: number;
            quarantine_count: number;
          }
        | undefined;
      expect(run).toEqual({
        status: 'concluida',
        contexts_analyzed: 3,
        suggestions_count: 2,
        quarantine_count: 1,
      });

      const suggestions = db
        .prepare(
          `SELECT s.decision_status, s.proposed_verbatim_text,
                  ru.created_by, ru.review_status
           FROM ai_suggestions s
           JOIN registration_units ru ON ru.id = s.registration_unit_id
           WHERE s.project_id = (SELECT project_id FROM research_materials WHERE id = ?)`,
        )
        .all(material.id) as Array<{
        decision_status: string;
        proposed_verbatim_text: string;
        created_by: string;
        review_status: string;
      }>;
      expect(suggestions).toHaveLength(2);
      for (const suggestion of suggestions) {
        expect(suggestion.decision_status).toBe('pendente');
        expect(suggestion.created_by).toBe('ia');
        expect(suggestion.review_status).toBe('pendente_ia');
        expect(material.content_text).toContain(
          suggestion.proposed_verbatim_text,
        );
      }

      const quarantine = db
        .prepare(
          `SELECT retention_reason, outcome
           FROM quarantined_suggestions
           WHERE context_unit_id IN (
             SELECT id FROM context_units WHERE research_material_id = ?
           )`,
        )
        .all(material.id) as Array<{
        retention_reason: string;
        outcome: string;
      }>;
      expect(quarantine).toEqual([
        { retention_reason: 'QUARANTINED_PARAPHRASE', outcome: 'pendente' },
      ]);
    } finally {
      db.close();
    }
  });

  it('registra a ocorrência desambiguada escolhida pelas âncoras', async () => {
    const repeatedContent = [
      'repete aqui.',
      'Outra frase sintética.',
      'repete aqui.',
      'E04_SINTETICO',
      '',
    ].join('\n');
    const repeatedPath = writeTxt(directory, 'relato-repetido.txt', repeatedContent);

    const { app, page } = await launch({
      env: { DIALOGO_AI_SIMULATOR: '1' },
      userDataDir: generationUserData,
    });

    await page.getByTestId('project-path').fill(generationProjectFile);
    await page.getByTestId('open-project').click();
    await page.waitForSelector('[data-testid="workspace-screen"]', {
      state: 'visible',
    });
    await page.getByTestId('anonymization-ack').check();
    await page.getByTestId('material-path').fill(repeatedPath);
    await page.getByTestId('material-code').fill('E04_SINTETICO');
    await page.getByTestId('material-title').fill('Relato com repetição');
    await page.getByTestId('import-material').click();
    await page.waitForSelector('[data-testid="material-code-E04_SINTETICO"]');

    const materialValue = await page.$$eval(
      '[data-testid="generation-material"] option',
      (options) =>
        (options.find(
          (option) =>
            option instanceof HTMLOptionElement &&
            option.textContent?.includes('E04_SINTETICO') === true,
        ) as HTMLOptionElement | undefined)?.value ?? '',
    );
    expect(materialValue).not.toBe('');
    await page.getByTestId('generation-material').selectOption(materialValue);
    await page.getByTestId('ai-provider').selectOption('local');
    await page.getByTestId('ai-model').fill('modelo-simulado-e2e');
    await page
      .getByTestId('ai-base-url')
      .fill('http://localhost:11434/v1');
    await page.getByTestId('ai-batch-size').selectOption('5');
    await page.getByTestId('generate-suggestions').click();

    await page.waitForSelector('[data-testid="generation-summary"]', {
      state: 'visible',
      timeout: 30000,
    });
    expect(await page.getByTestId('summary-material').textContent()).toContain(
      'E04_SINTETICO',
    );
    expect(await page.getByTestId('summary-contexts').textContent()).toBe('1');
    expect(await page.getByTestId('summary-suggestions').textContent()).toBe('1');
    expect(await page.getByTestId('summary-quarantine').textContent()).toBe('0');

    await app.close();

    const db = openRawDatabase(generationProjectFile);
    try {
      const material = db
        .prepare(
          'SELECT id, content_text FROM research_materials WHERE external_code = ?',
        )
        .get('E04_SINTETICO') as
        | { id: string; content_text: string }
        | undefined;
      expect(material).toBeTruthy();
      if (!material) {
        throw new Error('Material E04_SINTETICO não persistido');
      }

      const suggestion = db
        .prepare(
          `SELECT ru.start_offset, ru.end_offset, ru.verbatim_text
           FROM registration_units ru
           JOIN ai_suggestions s ON s.registration_unit_id = ru.id
           WHERE ru.research_material_id = ?`,
        )
        .get(material.id) as
        | { start_offset: number; end_offset: number; verbatim_text: string }
        | undefined;
      expect(suggestion).toBeTruthy();
      if (!suggestion) {
        throw new Error('Sugestão desambiguada não persistida');
      }

      const first = material.content_text.indexOf('repete aqui.');
      const second = material.content_text.indexOf('repete aqui.', first + 1);
      expect(second).toBeGreaterThan(first);
      expect(suggestion.verbatim_text).toBe('repete aqui.');
      expect(suggestion.start_offset).toBe(second);
      expect(suggestion.end_offset).toBe(second + 'repete aqui.'.length);
      expect(material.content_text.slice(second, second + 'repete aqui.'.length)).toBe(
        suggestion.verbatim_text,
      );
    } finally {
      db.close();
    }
  });

  it('trocar de provedor limpa a chave digitada para não usá-la no provedor errado', async () => {
    const providerChangeUserData = tempDir('dialogo-provider-key-');
    const { app, page } = await launch({ userDataDir: providerChangeUserData });
    try {
      await page.evaluate(() => {
        const welcome = document.getElementById('welcome-screen');
        const workspace = document.getElementById('workspace-screen');
        if (welcome) {
          welcome.hidden = true;
        }
        if (workspace) {
          workspace.hidden = false;
        }
      });
      await page.getByTestId('ai-provider').selectOption('openai');
      await page.getByTestId('ai-api-key').fill('chave-ficticia-openai');
      await page.getByTestId('ai-provider').selectOption('anthropic');

      expect(await page.getByTestId('ai-api-key').inputValue()).toBe('');
    } finally {
      try {
        await app.close();
      } catch {
        // O aplicativo já pode ter sido fechado pelo teste.
      }
      rmSync(providerChangeUserData, { recursive: true, force: true });
    }
  });

  it('usa chave só nesta geração quando armazenamento seguro indisponível', async () => {
    const keyOnlyProjectFile = newProjectFile(directory, 'key-only');
    const keyOnlyMaterialPath = writeTxt(
      directory,
      'key-only-sintetica.txt',
      'E01_KEYONLY\nRelato totalmente fictício.\n',
    );
    const keyOnlyUserData = tempDir('dialogo-key-only-');
    const { app, page } = await launch({ userDataDir: keyOnlyUserData });
    const typedKey = 'chave-ficticia-nao-salva';
    try {
      await page.getByTestId('project-path').fill(keyOnlyProjectFile);
      await page.getByTestId('project-title').fill('Chave só nesta geração');
      await page.getByTestId('create-project').click();
      await page.waitForSelector('[data-testid="workspace-screen"]', {
        state: 'visible',
      });
      await page.getByTestId('anonymization-ack').check();
      await page.getByTestId('material-path').fill(keyOnlyMaterialPath);
      await page.getByTestId('material-code').fill('E01_KEYONLY');
      await page.getByTestId('material-title').fill('Material fictício');
      await page.getByTestId('import-material').click();
      await page.waitForSelector('[data-testid="material-code-E01_KEYONLY"]');

      await page.getByTestId('ai-provider').selectOption('openai');
      await page.getByTestId('ai-model').fill('modelo-key-only');
      await page
        .getByTestId('ai-base-url')
        .fill('https://api.openai.com/v1');

      const materialId = await page.getByTestId('generation-material').inputValue();
      await app.evaluate(({ ipcMain }) => {
        const scope = globalThis as typeof globalThis & {
          keyOnlyCalls?: { save?: unknown; generate?: unknown };
        };
        scope.keyOnlyCalls = {};

        // `window.dialogo` é imutável; intercepta os canais no processo principal.
        ipcMain.removeHandler('dialogo:get-ai-settings');
        ipcMain.handle('dialogo:get-ai-settings', (_event, provider?: string) => ({
          ok: true,
          value: {
            provider: provider ?? 'openai',
            model: 'modelo-key-only',
            baseUrl: 'https://api.openai.com/v1',
            hasStoredKey: false,
            simulator: false,
            encryptionAvailable: false,
            warning:
              'Este sistema não oferece armazenamento seguro. A chave digitada será usada apenas nesta geração e não será guardada.',
          },
        }));
        ipcMain.removeHandler('dialogo:save-ai-settings');
        ipcMain.handle('dialogo:save-ai-settings', (_event, request: unknown) => {
          scope.keyOnlyCalls!.save = request;
          const saved = request as {
            provider: string;
            model: string;
            baseUrl: string;
          };
          return {
            ok: true,
            value: {
              provider: saved.provider,
              model: saved.model,
              baseUrl: saved.baseUrl,
              hasStoredKey: false,
              simulator: false,
              encryptionAvailable: false,
              warning: '',
            },
          };
        });
        ipcMain.removeHandler('dialogo:get-pending-generation');
        ipcMain.handle('dialogo:get-pending-generation', () => ({
          ok: true,
          value: { suggestions: 0, quarantine: 0 },
        }));
        ipcMain.removeHandler('dialogo:generate-suggestions');
        ipcMain.handle('dialogo:generate-suggestions', (_event, request: unknown) => {
          scope.keyOnlyCalls!.generate = request;
          const generated = request as {
            materialId: string;
            provider: string;
            model: string;
            batchSize: number;
          };
          const now = new Date().toISOString();
          return {
            ok: true,
            value: {
              runId: 'run-key-only',
              materialId: generated.materialId,
              materialExternalCode: 'E01_KEYONLY',
              materialTitle: 'Material fictício',
              provider: generated.provider,
              model: generated.model,
              batchSize: generated.batchSize,
              batches: 1,
              contextsAnalyzed: 1,
              suggestionsCount: 0,
              quarantineCount: 0,
              startedAt: now,
              finishedAt: now,
            },
          };
        });
      });

      await page.getByTestId('ai-api-key').fill(typedKey);
      await page.getByTestId('ai-remember-key').check();
      await page.getByTestId('generate-suggestions').click();
      await page.waitForSelector('[data-testid="generation-summary"]', {
        state: 'visible',
        timeout: 5000,
      });

      const calls = await app.evaluate(() => {
        const scope = globalThis as typeof globalThis & {
          keyOnlyCalls?: { save?: unknown; generate?: unknown };
        };
        return scope.keyOnlyCalls ?? {};
      });
      expect(materialId).not.toBe('');
      expect(calls.save).toMatchObject({
        provider: 'openai',
        rememberApiKey: false,
      });
      expect(Object.keys(calls.save as object)).not.toContain('apiKey');
      expect(calls.generate).toMatchObject({
        provider: 'openai',
        apiKey: typedKey,
      });
      expect(calls.generate).not.toMatchObject({ apiKey: '' });
      expect(await page.getByTestId('ai-api-key').inputValue()).toBe(typedKey);
    } finally {
      try {
        await app.close();
      } catch {
        // O aplicativo já pode ter sido fechado pelo teste.
      }
      rmSync(keyOnlyUserData, { recursive: true, force: true });
    }
  });

  it('consulta chave por provedor e limpar chave preserva edições não salvas', async () => {
    const keyUserData = tempDir('dialogo-keys-');
    let app: ElectronApplication | null = null;
    try {
      writeTxt(
        keyUserData,
        'ai-keys.json',
        JSON.stringify({ openai: 'YQ==', anthropic: 'Yg==' }),
      );
      writeTxt(
        keyUserData,
        'ai-settings.json',
        JSON.stringify({
          provider: 'openai',
          model: 'modelo-salvo',
          baseUrl: 'https://api.openai.com/v1',
        }),
      );

      const launched = await launch({
        env: { DIALOGO_AI_SIMULATOR: '1' },
        userDataDir: keyUserData,
      });
      app = launched.app;
      const page = launched.page;

      const keyStatus = await page.evaluate(async () => {
        const api = window.dialogo;
        if (!api) {
          throw new Error('Bridge indisponível');
        }
        const hasStoredKey = async (provider?: 'openai' | 'anthropic' | 'local') => {
          const result = await api.getAiSettings(provider);
          if (!result.ok) {
            throw new Error(result.message);
          }
          return result.value.hasStoredKey;
        };
        return {
          savedProvider: await hasStoredKey(),
          openai: await hasStoredKey('openai'),
          anthropic: await hasStoredKey('anthropic'),
          local: await hasStoredKey('local'),
        };
      });
      expect(keyStatus).toEqual({
        savedProvider: true,
        openai: true,
        anthropic: true,
        local: false,
      });

      await page.evaluate(() => {
        const welcome = document.getElementById('welcome-screen');
        const workspace = document.getElementById('workspace-screen');
        if (welcome) {
          welcome.hidden = true;
        }
        if (workspace) {
          workspace.hidden = false;
        }
      });
      await page.getByTestId('ai-provider').selectOption('anthropic');
      await page.waitForFunction(() => {
        const button = document.querySelector(
          '[data-testid="clear-ai-key"]',
        ) as HTMLButtonElement | null;
        return button?.disabled === false;
      });
      await page.getByTestId('ai-model').fill('modelo-nao-salvo');
      await page
        .getByTestId('ai-base-url')
        .fill('https://api.anthropic.com/v1-nao-salvo');
      await page.getByTestId('ai-api-key').fill('chave-ficticia-nao-salva');
      await page.getByTestId('ai-remember-key').uncheck();

      await page.getByTestId('clear-ai-key').click();
      await page.waitForFunction(() => {
        const button = document.querySelector(
          '[data-testid="clear-ai-key"]',
        ) as HTMLButtonElement | null;
        return button?.disabled === true;
      });

      expect(await page.getByTestId('ai-provider').inputValue()).toBe('anthropic');
      expect(await page.getByTestId('ai-model').inputValue()).toBe(
        'modelo-nao-salvo',
      );
      expect(await page.getByTestId('ai-base-url').inputValue()).toBe(
        'https://api.anthropic.com/v1-nao-salvo',
      );
      expect(await page.getByTestId('ai-api-key').inputValue()).toBe(
        'chave-ficticia-nao-salva',
      );
      expect(await page.getByTestId('ai-remember-key').isChecked()).toBe(false);
    } finally {
      if (app) {
        try {
          await app.close();
        } catch {
          // O aplicativo já pode ter sido fechado pelo teste.
        }
      }
      rmSync(keyUserData, { recursive: true, force: true });
    }
  });

  it('percorre a fila guiada: aceitar, editar recorte, rejeitar e reabrir pelo grifo', async () => {
    let app: ElectronApplication | null = null;
    try {
      const launched = await launch({
        env: { DIALOGO_AI_SIMULATOR: '1' },
        userDataDir: validationUserData,
      });
      app = launched.app;
      const page = launched.page;

      const httpRequests: string[] = [];
      page.on('request', (request) => {
        if (/^https?:/i.test(request.url())) {
          httpRequests.push(request.url());
        }
      });

      await page.getByTestId('project-path').fill(validationProjectFile);
      await page.getByTestId('project-title').fill('Validação guiada E2E');
      await page.getByTestId('project-objective').fill('Objetivo fictício.');
      await page.getByTestId('create-project').click();
      await page.waitForSelector('[data-testid="workspace-screen"]', {
        state: 'visible',
      });
      await page.getByTestId('anonymization-ack').check();
      await page.getByTestId('material-path').fill(txtPath);
      await page.getByTestId('material-code').fill('E01_SINTETICO');
      await page.getByTestId('material-title').fill('Entrevista fictícia');
      await page.getByTestId('import-material').click();
      await page.waitForSelector('[data-testid="material-code-E01_SINTETICO"]');

      await page.waitForFunction(
        () =>
          Array.from(
            document.querySelectorAll('[data-testid="generation-material"] option'),
          ).some(
            (option) => option.textContent?.includes('E01_SINTETICO') === true,
          ),
      );
      await page.getByTestId('ai-provider').selectOption('local');
      await page.getByTestId('ai-model').fill('modelo-simulado-validacao');
      await page
        .getByTestId('ai-base-url')
        .fill('http://localhost:11434/v1');
      // Uma Unidade por chamada: o simulador gera uma sugestão alinhada em cada
      // um dos três contextos, sem quarentena.
      await page.getByTestId('ai-batch-size').selectOption('1');
      await page.getByTestId('generate-suggestions').click();
      await page.waitForSelector('[data-testid="generation-summary"]', {
        state: 'visible',
        timeout: 30000,
      });
      expect(await page.getByTestId('summary-suggestions').textContent()).toBe('3');
      expect(await page.getByTestId('summary-quarantine').textContent()).toBe('0');

      await page.getByTestId('start-validation').click();
      await page.waitForSelector('[data-testid="validation-panel"]', {
        state: 'visible',
      });
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 3',
      );
      expect(await page.getByTestId('validation-context').count()).toBe(3);
      expect(await page.getByTestId('validation-legend-item').count()).toBe(1);
      expect(
        await page.getByTestId('validation-legend').evaluate(
          (element) => getComputedStyle(element).position,
        ),
      ).toBe('sticky');
      expect(await page.getByTestId('validation-score-accepted').textContent()).toBe(
        '0',
      );
      expect(await page.getByTestId('validation-score-edited').textContent()).toBe(
        '0',
      );
      expect(await page.getByTestId('validation-score-rejected').textContent()).toBe(
        '0',
      );

      await page.getByTestId('validation-accept').click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="validation-score-accepted"]')
            ?.textContent === '1',
      );
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 3',
      );
      expect(await page.getByTestId('validation-card-status').textContent()).toBe(
        'Validada',
      );
      expect(
        await page
          .locator(
            '[data-testid="validation-context"][data-focus="true"] .validation-highlight.is-validated',
          )
          .count(),
      ).toBeGreaterThan(0);

      await page
        .locator(
          '[data-testid="validation-context"][data-position="next"] [data-testid="validation-highlight"]',
        )
        .first()
        .click();
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 3',
      );
      expect(await page.getByTestId('validation-message').textContent()).toContain(
        'Concluir e ir para o próximo contexto',
      );
      expect(await page.getByTestId('validation-card-code').textContent()).toBe(
        'Acolhimento',
      );

      await page.getByTestId('validation-next').click();
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 2 de 3',
      );
      await page.getByTestId('validation-previous').click();
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 3',
      );
      await page.getByTestId('validation-next').click();
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 2 de 3',
      );

      await page.getByTestId('validation-edit').click();
      await page.getByTestId('validation-edit-code').fill('Escuta ativa');
      await page
        .getByTestId('validation-edit-category')
        .fill('Comunicação');
      await page.getByTestId('validation-edit-subcategory').fill('Escuta');

      const outOfBoundsSelection = await page.evaluate(() => {
        const focus = document.querySelector<HTMLElement>(
          '[data-testid="validation-context"][data-focus="true"]',
        );
        const next = document.querySelector<HTMLElement>(
          '[data-testid="validation-context"][data-position="next"]',
        );
        const focusText = focus?.querySelector<HTMLElement>('[data-unit-text]');
        const nextText = next?.querySelector<HTMLElement>('[data-unit-text]');
        if (!focus || !next || !focusText || !nextText) {
          throw new Error('Unidades vizinhas não encontradas');
        }
        const firstTextNode = (root: HTMLElement): Node | null => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node && !node.textContent?.trim()) {
            node = walker.nextNode();
          }
          return node;
        };
        const startNode = firstTextNode(focusText);
        const endNode = firstTextNode(nextText);
        if (!startNode || !endNode || !endNode.textContent) {
          throw new Error('Texto das Unidades vizinhas não encontrado');
        }
        const range = document.createRange();
        range.setStart(startNode, 0);
        range.setEnd(endNode, Math.min(4, endNode.textContent.length));
        const selected = window.getSelection();
        selected?.removeAllRanges();
        selected?.addRange(range);
        focusText.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return { focusEnd: Number(focus.dataset.endOffset) };
      });
      expect(Number.isInteger(outOfBoundsSelection.focusEnd)).toBe(true);

      await page.getByTestId('validation-save-edit').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="validation-message"]')
            ?.textContent?.includes(
              'ultrapassa os limites da Unidade de Contexto',
            ) === true,
      );
      expect(await page.getByTestId('validation-score-edited').textContent()).toBe(
        '0',
      );
      const unchanged = await page.evaluate(async () => {
        const api = window.dialogo;
        if (!api) {
          throw new Error('Bridge indisponível');
        }
        const workspace = await api.getWorkspace();
        if (!workspace.ok) {
          throw new Error(workspace.message);
        }
        const material = workspace.value?.materials.find(
          (item) => item.externalCode === 'E01_SINTETICO',
        );
        if (!material) {
          throw new Error('Material sintético não encontrado');
        }
        const queue = await api.getValidationQueue(material.id);
        if (!queue.ok) {
          throw new Error(queue.message);
        }
        const suggestion = queue.value.units[1]?.suggestions[0];
        return {
          decisionStatus: suggestion?.decisionStatus,
          reviewStatus: suggestion?.reviewStatus,
          codeName: suggestion?.codeName,
        };
      });
      expect(unchanged).toEqual({
        decisionStatus: 'pendente',
        reviewStatus: 'pendente_ia',
        codeName: 'Acolhimento',
      });

      await page.getByTestId('validation-cancel-edit').click();
      await page.getByTestId('validation-edit').click();
      await page.getByTestId('validation-edit-code').fill('Escuta ativa');
      await page
        .getByTestId('validation-edit-category')
        .fill('Comunicação');
      await page.getByTestId('validation-edit-subcategory').fill('Escuta');

      const selection = await page.evaluate(() => {
        const unit = document.querySelector<HTMLElement>(
          '[data-testid="validation-context"][data-focus="true"]',
        );
        const textSpan = unit?.querySelector<HTMLElement>('[data-unit-text]');
        if (!unit || !textSpan) {
          throw new Error('Texto da Unidade em foco não encontrado');
        }
        const walker = document.createTreeWalker(textSpan, NodeFilter.SHOW_TEXT);
        const node = walker.nextNode();
        if (!node || !node.textContent) {
          throw new Error('Nó de texto da Unidade não encontrado');
        }
        const length = Math.min(8, node.textContent.length);
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, length);
        const selected = window.getSelection();
        selected?.removeAllRanges();
        selected?.addRange(range);
        textSpan.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return {
          text: node.textContent.slice(0, length),
          unitStart: Number(textSpan.dataset.start),
        };
      });
      expect(selection.text.length).toBeGreaterThan(0);
      await page.waitForFunction(
        (expected) =>
          document
            .querySelector('[data-testid="validation-edit-preview"]')
            ?.textContent?.includes(expected) === true,
        selection.text,
      );

      await page.getByTestId('validation-save-edit').click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="validation-score-edited"]')
            ?.textContent === '1',
      );
      expect(await page.getByTestId('validation-card-code').textContent()).toBe(
        'Escuta ativa',
      );
      expect(
        await page.getByTestId('validation-card-category').textContent(),
      ).toBe('Comunicação > Escuta');
      expect(await page.getByTestId('validation-quote').textContent()).toContain(
        selection.text,
      );

      await page.getByTestId('validation-next').click();
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 3 de 3',
      );
      await page.getByTestId('validation-reject').click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="validation-score-rejected"]')
            ?.textContent === '1',
      );
      expect(await page.getByTestId('validation-card-status').textContent()).toBe(
        'Rejeitada',
      );
      expect(
        await page
          .locator(
            '[data-testid="validation-context"][data-focus="true"] [data-testid="validation-highlight"]',
          )
          .count(),
      ).toBe(0);

      await page.getByTestId('validation-next').click();
      expect(await page.getByTestId('validation-message').textContent()).toContain(
        'fim da fila',
      );
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 3 de 3',
      );

      await page
        .locator(
          '[data-testid="validation-context"][data-position="previous"] [data-testid="validation-highlight"]',
        )
        .last()
        .click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="validation-step"]')
            ?.textContent === 'Unidade de Contexto 2 de 3',
      );
      expect(
        await page.locator('[data-testid="validation-card"].is-selected').count(),
      ).toBe(1);
      expect(await page.getByTestId('validation-card-code').textContent()).toBe(
        'Escuta ativa',
      );

      await page.getByTestId('validation-previous').click();
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 3',
      );
      expect(await page.getByTestId('validation-card-status').textContent()).toBe(
        'Validada',
      );
      expect(await page.getByTestId('validation-legend-item').count()).toBe(2);
      expect(httpRequests).toEqual([]);

      await app.close();

      const db = openRawDatabase(validationProjectFile);
      try {
        const material = db
          .prepare(
            'SELECT id, content_text FROM research_materials WHERE external_code = ?',
          )
          .get('E01_SINTETICO') as
          | { id: string; content_text: string }
          | undefined;
        if (!material) {
          throw new Error('Material E01_SINTETICO não persistido');
        }

        const decisions = db
          .prepare(
            `SELECT s.decision_status, s.proposed_code_name,
                    s.proposed_category_name, s.proposed_subcategory_name,
                    s.proposed_start_offset, s.proposed_end_offset,
                    s.proposed_verbatim_text,
                    ru.review_status, ru.start_offset, ru.end_offset,
                    ru.verbatim_text
             FROM ai_suggestions s
             JOIN registration_units ru ON ru.id = s.registration_unit_id
             JOIN context_units cu ON cu.id = ru.context_unit_id
             WHERE cu.research_material_id = ?
             ORDER BY cu.sequence_num ASC`,
          )
          .all(material.id) as Array<{
          decision_status: string;
          proposed_code_name: string;
          proposed_category_name: string;
          proposed_subcategory_name: string;
          proposed_start_offset: number;
          proposed_end_offset: number;
          proposed_verbatim_text: string;
          review_status: string;
          start_offset: number;
          end_offset: number;
          verbatim_text: string;
        }>;
        expect(decisions).toHaveLength(3);

        expect(decisions[0]).toMatchObject({
          decision_status: 'aceita',
          review_status: 'validada',
          proposed_code_name: 'Acolhimento',
          proposed_category_name: 'Experiência de cuidado',
        });
        expect(decisions[2]).toMatchObject({
          decision_status: 'rejeitada',
          review_status: 'rejeitada',
        });

        const edited = decisions[1]!;
        expect(edited).toMatchObject({
          decision_status: 'editada',
          review_status: 'validada',
          proposed_code_name: 'Escuta ativa',
          proposed_category_name: 'Comunicação',
          proposed_subcategory_name: 'Escuta',
          proposed_verbatim_text: selection.text,
          verbatim_text: selection.text,
          start_offset: selection.unitStart,
          end_offset: selection.unitStart + countCodePoints(selection.text),
        });
        expect(edited.proposed_start_offset).toBe(edited.start_offset);
        expect(edited.proposed_end_offset).toBe(edited.end_offset);

        const links = db
          .prepare(
            `SELECT c.name AS code_name, uc.validation_source
             FROM unit_codes uc JOIN codes c ON c.id = uc.code_id
             ORDER BY c.name ASC`,
          )
          .all() as Array<{ code_name: string; validation_source: string }>;
        expect(links).toEqual([
          { code_name: 'Acolhimento', validation_source: 'ia_aceita' },
          { code_name: 'Escuta ativa', validation_source: 'ia_editada' },
        ]);

        const categories = db
          .prepare(
            `SELECT name, level FROM categories
             ORDER BY level ASC, name ASC`,
          )
          .all() as Array<{ name: string; level: number }>;
        expect(categories).toEqual(
          expect.arrayContaining([
            { name: 'Experiência de cuidado', level: 1 },
            { name: 'Comunicação', level: 1 },
            { name: 'Escuta', level: 2 },
          ]),
        );

        const audit = db
          .prepare(
            `SELECT action_type, before_state_json, after_state_json
             FROM researcher_decisions_log ORDER BY rowid ASC`,
          )
          .all() as Array<{
          action_type: string;
          before_state_json: string;
          after_state_json: string;
        }>;
        expect(audit.map((row) => row.action_type)).toEqual([
          'aceitar_sugestao',
          'editar_sugestao',
          'rejeitar_sugestao',
        ]);
        expect(JSON.parse(audit[1]!.after_state_json)).toMatchObject({
          status_decisao: 'editada',
          recorte: { texto: selection.text },
          validacao: 'ia_editada',
        });
      } finally {
        db.close();
      }
    } finally {
      if (app) {
        try {
          await app.close();
        } catch {
          // O aplicativo já pode ter sido fechado pelo teste.
        }
      }
    }
  });

  it('codifica manualmente dentro e fora dos limites e usa a Gaveta com busca, criação a priori e Esc', async () => {
    const manualDirectory = tempDir('dialogo-e2e-manual-');
    const manualUserData = tempDir('dialogo-e2e-manual-userdata-');
    const manualProjectFile = newProjectFile(
      manualDirectory,
      'codificacao-manual-gaveta',
    );
    const formCategory = 'Categoria do formulário E2E';
    const formSubcategory = 'Subcategoria do formulário E2E';
    const formCode = 'Código manual E2E';
    const outsideCode = 'Código fora dos limites E2E';
    const drawerCategory = 'Categoria E2E Gaveta';
    const drawerSubcategory = 'Subcategoria E2E Gaveta';
    const drawerCode = 'Código a priori E2E';
    const linkedCode = 'Código vinculado E2E';
    let app: ElectronApplication | null = null;
    try {
      const launched = await launch({
        env: { DIALOGO_AI_SIMULATOR: '1' },
        userDataDir: manualUserData,
      });
      app = launched.app;
      const page = launched.page;

      await page.getByTestId('project-path').fill(manualProjectFile);
      await page.getByTestId('project-title').fill('Codificação manual E2E');
      await page.getByTestId('project-objective').fill('Objetivo fictício.');
      await page.getByTestId('create-project').click();
      await page.waitForSelector('[data-testid="workspace-screen"]', {
        state: 'visible',
      });
      await page.getByTestId('anonymization-ack').check();
      await page.getByTestId('material-path').fill(txtPath);
      await page.getByTestId('material-code').fill('E01_SINTETICO');
      await page.getByTestId('material-title').fill('Entrevista fictícia');
      await page.getByTestId('import-material').click();
      await page.waitForSelector('[data-testid="material-code-E01_SINTETICO"]');

      await page.waitForFunction(
        () =>
          Array.from(
            document.querySelectorAll('[data-testid="generation-material"] option'),
          ).some(
            (option) => option.textContent?.includes('E01_SINTETICO') === true,
          ),
      );
      await page.getByTestId('ai-provider').selectOption('local');
      await page.getByTestId('ai-model').fill('modelo-simulado-manual');
      await page
        .getByTestId('ai-base-url')
        .fill('http://localhost:11434/v1');
      await page.getByTestId('ai-batch-size').selectOption('1');
      await page.getByTestId('generate-suggestions').click();
      await page.waitForSelector('[data-testid="generation-summary"]', {
        state: 'visible',
        timeout: 30000,
      });
      expect(await page.getByTestId('summary-quarantine').textContent()).toBe('0');

      await page.getByTestId('start-validation').click();
      await page.waitForSelector('[data-testid="validation-panel"]', {
        state: 'visible',
      });
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 3',
      );
      expect(await page.getByTestId('validation-context').count()).toBe(3);

      // Codificação manual dentro dos limites da Unidade de Contexto em foco.
      await page.getByTestId('validation-manual-open').click();
      await page.waitForSelector('[data-testid="validation-manual-form"]', {
        state: 'visible',
      });
      const selection = await page.evaluate(() => {
        const unit = document.querySelector<HTMLElement>(
          '[data-testid="validation-context"][data-focus="true"]',
        );
        const textSpan = unit?.querySelector<HTMLElement>('[data-unit-text]');
        if (!unit || !textSpan) {
          throw new Error('Texto da Unidade em foco não encontrado');
        }
        const walker = document.createTreeWalker(textSpan, NodeFilter.SHOW_TEXT);
        const node = walker.nextNode();
        if (!node || !node.textContent) {
          throw new Error('Nó de texto da Unidade não encontrado');
        }
        const length = Math.min(10, node.textContent.length);
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, length);
        const selected = window.getSelection();
        selected?.removeAllRanges();
        selected?.addRange(range);
        textSpan.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return {
          text: node.textContent.slice(0, length),
          unitStart: Number(textSpan.dataset.start),
        };
      });
      expect(selection.text.length).toBeGreaterThan(0);
      await page.waitForFunction(
        (expected) =>
          document
            .querySelector('[data-testid="validation-manual-preview"]')
            ?.textContent?.includes(expected) === true,
        selection.text,
      );

      await page.getByTestId('validation-manual-code-name').fill(formCode);
      await page.getByTestId('validation-manual-category').fill(formCategory);
      await page.getByTestId('validation-manual-subcategory').fill(formSubcategory);
      await page.getByTestId('validation-manual-origin').selectOption('indutivo');
      await page.getByTestId('validation-manual-save').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="validation-message"]')
            ?.textContent?.includes('Codificação manual salva') === true,
      );

      const manualCard = page
        .locator('[data-testid="validation-card"][data-source="manual"]')
        .filter({ hasText: formCode });
      expect(await manualCard.count()).toBe(1);
      expect(
        await manualCard.getByTestId('validation-card-status').textContent(),
      ).toBe('Validada');
      expect(
        await manualCard.getByTestId('validation-card-source').textContent(),
      ).toBe('Manual do pesquisador');
      expect(
        await manualCard.getByTestId('validation-card-category').textContent(),
      ).toBe(`${formCategory} > ${formSubcategory}`);
      expect(
        await manualCard.getByTestId('validation-accept').count(),
      ).toBe(0);
      expect(await manualCard.getByTestId('validation-edit').count()).toBe(0);
      expect(await manualCard.getByTestId('validation-reject').count()).toBe(0);
      expect(
        await page.locator('[data-testid="validation-highlight"].is-manual').count(),
      ).toBeGreaterThan(0);
      expect(
        await page
          .locator('[data-testid="validation-highlight"].is-manual')
          .first()
          .evaluate((element) => getComputedStyle(element).textDecorationStyle),
      ).toBe('solid');
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 3',
      );

      const savedQueue = await page.evaluate(async () => {
        const api = window.dialogo;
        if (!api) {
          throw new Error('Bridge indisponível');
        }
        const workspace = await api.getWorkspace();
        if (!workspace.ok) {
          throw new Error(workspace.message);
        }
        const material = workspace.value?.materials.find(
          (item) => item.externalCode === 'E01_SINTETICO',
        );
        if (!material) {
          throw new Error('Material sintético não encontrado');
        }
        const queue = await api.getValidationQueue(material.id);
        if (!queue.ok) {
          throw new Error(queue.message);
        }
        const suggestion = queue.value.units
          .flatMap((unit) => unit.suggestions)
          .find((item) => item.source === 'manual');
        return suggestion
          ? {
              source: suggestion.source,
              reviewStatus: suggestion.reviewStatus,
              decisionStatus: suggestion.decisionStatus,
              codeName: suggestion.codeName,
              categoryName: suggestion.categoryName,
              subcategoryName: suggestion.subcategoryName,
            }
          : null;
      });
      expect(savedQueue).toEqual({
        source: 'manual',
        reviewStatus: 'validada',
        decisionStatus: 'aceita',
        codeName: formCode,
        categoryName: formCategory,
        subcategoryName: formSubcategory,
      });

      // Recorte que atravessa a borda da Unidade em foco: o SQLite rejeita e a
      // transação inteira é revertida.
      await page.evaluate(() => {
        window.getSelection()?.removeAllRanges();
      });
      await page.getByTestId('validation-manual-open').click();
      const outOfBounds = await page.evaluate(() => {
        const focus = document.querySelector<HTMLElement>(
          '[data-testid="validation-context"][data-focus="true"]',
        );
        const next = document.querySelector<HTMLElement>(
          '[data-testid="validation-context"][data-position="next"]',
        );
        const focusText = focus?.querySelector<HTMLElement>('[data-unit-text]');
        const nextText = next?.querySelector<HTMLElement>('[data-unit-text]');
        if (!focus || !next || !focusText || !nextText) {
          throw new Error('Unidades vizinhas não encontradas');
        }
        const firstTextNode = (root: HTMLElement): Node | null => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node && !node.textContent?.trim()) {
            node = walker.nextNode();
          }
          return node;
        };
        const startNode = firstTextNode(focusText);
        const endNode = firstTextNode(nextText);
        if (!startNode || !endNode || !endNode.textContent) {
          throw new Error('Texto das Unidades vizinhas não encontrado');
        }
        const range = document.createRange();
        range.setStart(startNode, 0);
        range.setEnd(endNode, Math.min(4, endNode.textContent.length));
        const selected = window.getSelection();
        selected?.removeAllRanges();
        selected?.addRange(range);
        focusText.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return {
          focusEnd: Number(focus.dataset.endOffset),
          nextStart: Number(next.dataset.startOffset),
        };
      });
      expect(outOfBounds.nextStart).toBe(outOfBounds.focusEnd);

      await page.getByTestId('validation-manual-code-name').fill(outsideCode);
      await page.getByTestId('validation-manual-save').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="validation-message"]')
            ?.textContent?.includes(
              'ultrapassa os limites da Unidade de Contexto',
            ) === true,
      );
      expect(await page.getByTestId('validation-manual-form').isVisible()).toBe(
        true,
      );
      const manualCountAfterFailure = await page.evaluate(async () => {
        const api = window.dialogo;
        if (!api) {
          throw new Error('Bridge indisponível');
        }
        const workspace = await api.getWorkspace();
        if (!workspace.ok) {
          throw new Error(workspace.message);
        }
        const material = workspace.value?.materials.find(
          (item) => item.externalCode === 'E01_SINTETICO',
        );
        if (!material) {
          throw new Error('Material sintético não encontrado');
        }
        const queue = await api.getValidationQueue(material.id);
        if (!queue.ok) {
          throw new Error(queue.message);
        }
        return queue.value.units
          .flatMap((unit) => unit.suggestions)
          .filter((item) => item.source === 'manual').length;
      });
      expect(manualCountAfterFailure).toBe(1);
      await page.getByTestId('validation-manual-cancel').click();
      await page.evaluate(() => {
        window.getSelection()?.removeAllRanges();
      });

      // Gaveta sobre a coluna de cartões: busca, criação a priori e uso da
      // Categoria no formulário manual aberto.
      await page.getByTestId('validation-manual-open').click();
      const focusUnitId = await page
        .locator('[data-testid="validation-context"][data-focus="true"]')
        .getAttribute('data-unit-id');
      const unitExcerpt = await page
        .locator(
          '[data-testid="validation-context"][data-focus="true"] [data-unit-text]',
        )
        .textContent();
      const unitBounds = await page.evaluate(() => {
        const unit = document.querySelector<HTMLElement>(
          '[data-testid="validation-context"][data-focus="true"]',
        );
        if (!unit) {
          throw new Error('Unidade em foco não encontrada');
        }
        return {
          start: Number(unit.dataset.startOffset),
          end: Number(unit.dataset.endOffset),
        };
      });
      await page.getByTestId('validation-manual-drawer-open').click();
      await page.waitForSelector('[data-testid="validation-drawer"]', {
        state: 'visible',
      });
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 3',
      );

      await page.getByTestId('validation-drawer-new-category').click();
      await page.getByTestId('validation-drawer-create-name').fill(drawerCategory);
      await page.getByTestId('validation-drawer-create-confirm').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="validation-drawer-message"]')
            ?.textContent?.includes('Categoria principal criada') === true,
      );

      await page.getByTestId('validation-drawer-new-subcategory').click();
      await page
        .getByTestId('validation-drawer-create-parent')
        .selectOption({ label: drawerCategory });
      await page
        .getByTestId('validation-drawer-create-name')
        .fill(drawerSubcategory);
      await page.getByTestId('validation-drawer-create-confirm').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="validation-drawer-message"]')
            ?.textContent?.includes('Subcategoria criada como a priori') === true,
      );

      await page.getByTestId('validation-drawer-new-code').click();
      await page
        .getByTestId('validation-drawer-create-parent')
        .selectOption({ label: `${drawerCategory} > ${drawerSubcategory}` });
      await page.getByTestId('validation-drawer-create-name').fill(drawerCode);
      await page.getByTestId('validation-drawer-create-confirm').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="validation-drawer-message"]')
            ?.textContent?.includes('Código a priori criado') === true,
      );
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="drawer-tree-node"]').length ===
          6,
      );

      const drawerNames = async (): Promise<string[]> =>
        page
          .locator('[data-testid="drawer-tree-node-name"]')
          .allTextContents();
      expect(await drawerNames()).toEqual([
        formCategory,
        formSubcategory,
        formCode,
        drawerCategory,
        drawerSubcategory,
        drawerCode,
      ]);

      await page.getByTestId('validation-drawer-search').fill('subcategoria e2e');
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="drawer-tree-node"]').length ===
          2,
      );
      expect(await drawerNames()).toEqual([drawerCategory, drawerSubcategory]);

      await page
        .getByTestId('validation-drawer-search')
        .fill('codigo a priori');
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="drawer-tree-node"]').length ===
          3,
      );
      expect(await drawerNames()).toEqual([
        drawerCategory,
        drawerSubcategory,
        drawerCode,
      ]);

      await page
        .getByTestId('validation-drawer-search')
        .fill('resultado inexistente e2e');
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="validation-drawer-tree"]')
            ?.textContent?.includes(
              'Nenhuma Categoria, Subcategoria ou Código corresponde à busca.',
            ) === true,
      );
      expect(await page.locator('[data-testid="drawer-tree-node"]').count()).toBe(
        0,
      );

      await page.getByTestId('validation-drawer-search').fill('');
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="drawer-tree-node"]').length ===
          6,
      );
      await page
        .locator('[data-testid="drawer-tree-node"][data-node-kind="subcategory"]')
        .filter({ hasText: drawerSubcategory })
        .getByTestId('drawer-tree-select')
        .first()
        .click();
      expect(
        await page.getByTestId('validation-drawer-selection').textContent(),
      ).toContain(`${drawerCategory} > ${drawerSubcategory}`);
      await page.getByTestId('validation-drawer-use').click();
      await page.waitForSelector('[data-testid="validation-drawer"]', {
        state: 'hidden',
      });
      expect(
        await page.getByTestId('validation-manual-category').inputValue(),
      ).toBe(drawerCategory);
      expect(
        await page.getByTestId('validation-manual-subcategory').inputValue(),
      ).toBe(drawerSubcategory);

      await page.getByTestId('validation-manual-code-name').fill(linkedCode);
      await page.getByTestId('validation-manual-origin').selectOption('a_priori');
      await page.getByTestId('validation-manual-save').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="validation-message"]')
            ?.textContent?.includes('Codificação manual salva') === true,
      );
      const linkedCard = page
        .locator('[data-testid="validation-card"][data-source="manual"]')
        .filter({ hasText: linkedCode });
      expect(
        await linkedCard.getByTestId('validation-card-category').textContent(),
      ).toBe(`${drawerCategory} > ${drawerSubcategory}`);

      // Reabre a Gaveta para conferir as contagens validadas atualizadas e
      // fechá-la com Esc, mantendo a mesma Unidade de Contexto em foco.
      await page.getByTestId('validation-drawer-open').click();
      await page.waitForSelector('[data-testid="validation-drawer"]', {
        state: 'visible',
      });
      await page.getByTestId('validation-drawer-search').fill('subcategoria e2e');
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="drawer-tree-node"]').length ===
          2,
      );
      const counts = await page
        .locator('[data-testid="drawer-tree-node"]')
        .evaluateAll((nodes) =>
          nodes.map((node) => ({
            name: node.getAttribute('data-node-name'),
            count: node.getAttribute('data-validated-count'),
          })),
        );
      expect(counts).toEqual([
        { name: drawerCategory, count: '1' },
        { name: drawerSubcategory, count: '1' },
      ]);
      await page.getByTestId('validation-drawer-search').fill('codigo vinculado');
      await page.waitForFunction(
        () =>
          document.querySelectorAll('[data-testid="drawer-tree-node"]').length ===
          3,
      );
      expect(
        await page
          .locator('[data-testid="drawer-tree-node"][data-node-kind="code"]')
          .getAttribute('data-validated-count'),
      ).toBe('1');

      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="validation-drawer"]', {
        state: 'hidden',
      });
      expect(
        await page
          .locator('[data-testid="validation-context"][data-focus="true"]')
          .getAttribute('data-unit-id'),
      ).toBe(focusUnitId);
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 3',
      );

      await app.close();
      app = null;

      const db = openRawDatabase(manualProjectFile);
      try {
        const material = db
          .prepare(
            `SELECT id, project_id FROM research_materials
             WHERE external_code = ?`,
          )
          .get('E01_SINTETICO') as
          | { id: string; project_id: string }
          | undefined;
        if (!material) {
          throw new Error('Material E01_SINTETICO não persistido');
        }

        const manualRows = db
          .prepare(
            `SELECT ru.id, ru.start_offset, ru.end_offset, ru.verbatim_text,
                    ru.created_by, ru.review_status, cu.sequence_num,
                    c.name AS code_name, uc.validation_source,
                    cat.name AS category_name, cat.level AS category_level,
                    parent.name AS parent_name
             FROM registration_units ru
             JOIN context_units cu ON cu.id = ru.context_unit_id
             JOIN unit_codes uc ON uc.registration_unit_id = ru.id
             JOIN codes c ON c.id = uc.code_id
             LEFT JOIN categories cat ON cat.id = c.category_id
             LEFT JOIN categories parent ON parent.id = cat.parent_id
             WHERE ru.created_by = 'pesquisador'
               AND cu.research_material_id = ?
             ORDER BY ru.created_at ASC, ru.id ASC`,
          )
          .all(material.id) as Array<{
          id: string;
          start_offset: number;
          end_offset: number;
          verbatim_text: string;
          created_by: string;
          review_status: string;
          sequence_num: number;
          code_name: string;
          validation_source: string;
          category_name: string;
          category_level: number;
          parent_name: string;
        }>;
        expect(manualRows).toHaveLength(2);
        const manualByCode = new Map(
          manualRows.map((row) => [row.code_name, row]),
        );

        expect(manualByCode.get(formCode)).toMatchObject({
          start_offset: selection.unitStart,
          end_offset: selection.unitStart + countCodePoints(selection.text),
          verbatim_text: selection.text,
          created_by: 'pesquisador',
          review_status: 'validada',
          sequence_num: 1,
          validation_source: 'manual_pesquisador',
          category_name: formSubcategory,
          category_level: 2,
          parent_name: formCategory,
        });
        expect(manualByCode.get(linkedCode)).toMatchObject({
          start_offset: unitBounds.start,
          end_offset: unitBounds.end,
          verbatim_text: unitExcerpt,
          created_by: 'pesquisador',
          review_status: 'validada',
          sequence_num: 1,
          validation_source: 'manual_pesquisador',
          category_name: drawerSubcategory,
          category_level: 2,
          parent_name: drawerCategory,
        });
        expect(manualByCode.has(outsideCode)).toBe(false);

        const categories = db
          .prepare(
            `SELECT id, name, level, origin_type, parent_id
             FROM categories WHERE project_id = ?
             ORDER BY level ASC, name ASC`,
          )
          .all(material.project_id) as Array<{
          id: string;
          name: string;
          level: number;
          origin_type: string;
          parent_id: string | null;
        }>;
        const categoriesByName = new Map(
          categories.map((category) => [category.name, category]),
        );
        expect(categoriesByName.get(formCategory)).toMatchObject({
          level: 1,
          origin_type: 'indutiva',
          parent_id: null,
        });
        expect(categoriesByName.get(formSubcategory)).toMatchObject({
          level: 2,
          origin_type: 'indutiva',
          parent_id: categoriesByName.get(formCategory)?.id,
        });
        expect(categoriesByName.get(drawerCategory)).toMatchObject({
          level: 1,
          origin_type: 'a_priori',
          parent_id: null,
        });
        expect(categoriesByName.get(drawerSubcategory)).toMatchObject({
          level: 2,
          origin_type: 'a_priori',
          parent_id: categoriesByName.get(drawerCategory)?.id,
        });

        const codes = db
          .prepare(
            `SELECT name, origin_type, category_id
             FROM codes WHERE project_id = ? ORDER BY name ASC`,
          )
          .all(material.project_id) as Array<{
          name: string;
          origin_type: string;
          category_id: string | null;
        }>;
        const codesByName = new Map(codes.map((code) => [code.name, code]));
        expect(codesByName.get(formCode)).toMatchObject({
          origin_type: 'indutivo',
          category_id: categoriesByName.get(formSubcategory)?.id,
        });
        expect(codesByName.get(drawerCode)).toMatchObject({
          origin_type: 'a_priori',
          category_id: categoriesByName.get(drawerSubcategory)?.id,
        });
        expect(codesByName.get(linkedCode)).toMatchObject({
          origin_type: 'a_priori',
          category_id: categoriesByName.get(drawerSubcategory)?.id,
        });

        const audit = db
          .prepare(
            `SELECT action_type, target_entity_type, after_state_json
             FROM researcher_decisions_log ORDER BY rowid ASC`,
          )
          .all() as Array<{
          action_type: string;
          target_entity_type: string;
          after_state_json: string;
        }>;
        expect(audit.map((row) => row.action_type)).toEqual([
          'criar_manual',
          'criar_manual',
          'criar_manual',
          'criar_manual',
          'criar_manual',
        ]);
        const states = audit.map((row) => JSON.parse(row.after_state_json));
        expect(
          states.filter((state) => state.origem === 'tela_validacao'),
        ).toHaveLength(2);
        expect(
          states.filter((state) => state.origem === 'gaveta_arvore'),
        ).toHaveLength(3);
        expect(states[0]).toMatchObject({
          origem: 'tela_validacao',
          codigo: formCode,
          categoria: formCategory,
          subcategoria: formSubcategory,
          validacao: 'manual_pesquisador',
          criado_por: 'pesquisador',
          recorte: { texto: selection.text },
        });
      } finally {
        db.close();
      }
    } finally {
      if (app) {
        try {
          await app.close();
        } catch {
          // O aplicativo já pode ter sido fechado pelo teste.
        }
      }
      rmSync(manualDirectory, { recursive: true, force: true });
      rmSync(manualUserData, { recursive: true, force: true });
    }
  });

  it('Gaveta no formulário manual: escolher Código nos dois modos e Esc com diálogo aberto', async () => {
    const gavetaDirectory = tempDir('dialogo-e2e-gaveta-modos-');
    const gavetaUserData = tempDir('dialogo-e2e-gaveta-modos-userdata-');
    const gavetaProjectFile = newProjectFile(gavetaDirectory, 'gaveta-modos');
    const typedCode = 'Código digitado E2E';
    const categoryName = 'Categoria modos E2E';
    const codeA = 'Código modos A';
    const codeB = 'Código modos B';
    let app: ElectronApplication | null = null;
    try {
      const launched = await launch({
        env: { DIALOGO_AI_SIMULATOR: '1' },
        userDataDir: gavetaUserData,
      });
      app = launched.app;
      const page = launched.page;

      await page.getByTestId('project-path').fill(gavetaProjectFile);
      await page.getByTestId('project-title').fill('Gaveta modos E2E');
      await page.getByTestId('project-objective').fill('Objetivo fictício.');
      await page.getByTestId('create-project').click();
      await page.waitForSelector('[data-testid="workspace-screen"]', {
        state: 'visible',
      });
      await page.getByTestId('anonymization-ack').check();
      await page.getByTestId('material-path').fill(txtPath);
      await page.getByTestId('material-code').fill('E01_SINTETICO');
      await page.getByTestId('material-title').fill('Entrevista fictícia');
      await page.getByTestId('import-material').click();
      await page.waitForSelector('[data-testid="material-code-E01_SINTETICO"]');
      await page.waitForFunction(
        () =>
          Array.from(
            document.querySelectorAll('[data-testid="generation-material"] option'),
          ).some(
            (option) => option.textContent?.includes('E01_SINTETICO') === true,
          ),
      );
      await page.getByTestId('ai-provider').selectOption('local');
      await page.getByTestId('ai-model').fill('modelo-simulado-modos');
      await page.getByTestId('ai-base-url').fill('http://localhost:11434/v1');
      await page.getByTestId('ai-batch-size').selectOption('1');
      await page.getByTestId('generate-suggestions').click();
      await page.waitForSelector('[data-testid="generation-summary"]', {
        state: 'visible',
        timeout: 30000,
      });
      await page.getByTestId('start-validation').click();
      await page.waitForSelector('[data-testid="validation-panel"]', {
        state: 'visible',
      });

      const drawerVisible = async (): Promise<boolean> =>
        page.getByTestId('validation-drawer').isVisible();
      const openDrawerFromForm = async (): Promise<void> => {
        await page.getByTestId('validation-manual-drawer-open').click();
        await page.waitForSelector('[data-testid="validation-drawer"]', {
          state: 'visible',
        });
      };
      const selectCodeInDrawer = async (name: string): Promise<void> => {
        await page
          .locator('[data-testid="drawer-tree-node"][data-node-kind="code"]')
          .filter({ hasText: name })
          .getByTestId('drawer-tree-select')
          .first()
          .click();
        await page.getByTestId('validation-drawer-use').click();
        await page.waitForSelector('[data-testid="validation-drawer"]', {
          state: 'hidden',
        });
      };

      // Prepara uma Categoria e dois Códigos a priori pela própria Gaveta.
      await page.getByTestId('validation-manual-open').click();
      await page.waitForSelector('[data-testid="validation-manual-form"]', {
        state: 'visible',
      });
      await page.getByTestId('validation-manual-code-name').fill(typedCode);
      await openDrawerFromForm();
      await page.getByTestId('validation-drawer-new-category').click();
      await page.getByTestId('validation-drawer-create-name').fill(categoryName);
      await page.getByTestId('validation-drawer-create-confirm').click();
      for (const codeName of [codeA, codeB]) {
        await page.getByTestId('validation-drawer-new-code').click();
        await page
          .getByTestId('validation-drawer-create-parent')
          .selectOption({ label: categoryName });
        await page.getByTestId('validation-drawer-create-name').fill(codeName);
        await page.getByTestId('validation-drawer-create-confirm').click();
        await page.waitForFunction(
          (name) =>
            Array.from(
              document.querySelectorAll('[data-testid="drawer-tree-node-name"]'),
            ).some((node) => node.textContent === name),
          codeName,
        );
      }

      // Modo "Criar um novo Código": o nome digitado não pode sumir.
      await selectCodeInDrawer(codeB);
      expect(await page.getByTestId('validation-manual-mode').inputValue()).toBe(
        'new',
      );
      expect(
        await page.getByTestId('validation-manual-code-name').inputValue(),
      ).toBe(typedCode);

      // Modo "Usar um Código existente": o Código escolhido na Gaveta é o usado.
      await page.getByTestId('validation-manual-mode').selectOption('existing');
      await page.waitForSelector('[data-testid="validation-manual-code"]');
      await openDrawerFromForm();
      await selectCodeInDrawer(codeB);
      expect(await page.getByTestId('validation-manual-mode').inputValue()).toBe(
        'existing',
      );
      expect(
        await page
          .getByTestId('validation-manual-code')
          .evaluate(
            (select) =>
              (select as HTMLSelectElement).selectedOptions[0]?.textContent ?? '',
          ),
      ).toContain(codeB);

      // Esc com a Gaveta aberta e um diálogo modal aberto fecha só o diálogo.
      await openDrawerFromForm();
      await page.evaluate(() => {
        const dialog = document.querySelector<HTMLDialogElement>('#move-dialog');
        if (!dialog) {
          throw new Error('Diálogo de mover não encontrado');
        }
        dialog.showModal();
      });
      await page.keyboard.press('Escape');
      await page.waitForFunction(
        () => document.querySelector('dialog[open]') === null,
      );
      expect(await drawerVisible()).toBe(true);
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="validation-drawer"]', {
        state: 'hidden',
      });
    } finally {
      if (app) {
        try {
          await app.close();
        } catch {
          // O aplicativo já pode ter sido fechado pelo teste.
        }
      }
      rmSync(gavetaDirectory, { recursive: true, force: true });
      rmSync(gavetaUserData, { recursive: true, force: true });
    }
  });

  it('mostra a árvore, inspeciona trechos e reorganiza, renomeia e funde Códigos', async () => {
    const treeDirectory = tempDir('dialogo-e2e-arvore-');
    const treeUserData = tempDir('dialogo-e2e-arvore-userdata-');
    const treeProjectFile = newProjectFile(treeDirectory, 'arvore-categorias');
    let app: ElectronApplication | null = null;
    try {
      const launched = await launch({
        env: { DIALOGO_AI_SIMULATOR: '1' },
        userDataDir: treeUserData,
      });
      app = launched.app;
      const page = launched.page;

      await page.getByTestId('project-path').fill(treeProjectFile);
      await page.getByTestId('project-title').fill('Árvore de categorias E2E');
      await page.getByTestId('project-objective').fill('Objetivo fictício.');
      await page.getByTestId('create-project').click();
      await page.waitForSelector('[data-testid="workspace-screen"]', {
        state: 'visible',
      });
      await page.waitForSelector('[data-testid="category-tree-panel"]', {
        state: 'visible',
      });

      await page.getByTestId('anonymization-ack').check();
      await page.getByTestId('material-path').fill(txtPath);
      await page.getByTestId('material-code').fill('E01_SINTETICO');
      await page.getByTestId('material-title').fill('Entrevista fictícia');
      await page.getByTestId('import-material').click();
      await page.waitForSelector('[data-testid="material-code-E01_SINTETICO"]');

      await page.waitForFunction(
        () =>
          Array.from(
            document.querySelectorAll('[data-testid="generation-material"] option'),
          ).some(
            (option) => option.textContent?.includes('E01_SINTETICO') === true,
          ),
      );
      await page.getByTestId('ai-provider').selectOption('local');
      await page.getByTestId('ai-model').fill('modelo-simulado-arvore');
      await page
        .getByTestId('ai-base-url')
        .fill('http://localhost:11434/v1');
      await page.getByTestId('ai-batch-size').selectOption('1');
      await page.getByTestId('generate-suggestions').click();
      await page.waitForSelector('[data-testid="generation-summary"]', {
        state: 'visible',
        timeout: 30000,
      });

      await page.getByTestId('start-validation').click();
      await page.waitForSelector('[data-testid="validation-panel"]', {
        state: 'visible',
      });

      // Unidade 1: aceita Acolhimento em Experiência de cuidado.
      await page.getByTestId('validation-accept').click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="validation-score-accepted"]')
            ?.textContent === '1',
      );

      // Unidade 2: edita para criar um segundo Código dentro de Comunicação > Escuta.
      await page.getByTestId('validation-next').click();
      await page.getByTestId('validation-edit').click();
      await page.getByTestId('validation-edit-code').fill('Escuta ativa');
      await page
        .getByTestId('validation-edit-category')
        .fill('Comunicação');
      await page.getByTestId('validation-edit-subcategory').fill('Escuta');
      await page.getByTestId('validation-save-edit').click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="validation-score-edited"]')
            ?.textContent === '1',
      );

      // Unidade 3: aceita novamente Acolhimento, que deve ser reaproveitado.
      await page.getByTestId('validation-next').click();
      await page.getByTestId('validation-accept').click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="validation-score-accepted"]')
            ?.textContent === '2',
      );

      await page.waitForFunction(
        () =>
          document.querySelectorAll(
            '[data-testid="tree-node"][data-node-type="code"]',
          ).length === 2,
      );

      const acolhimento = page.locator(
        '[data-testid="tree-node"][data-node-type="code"][data-node-name="Acolhimento"] [data-testid="tree-node-label"]',
      );
      expect(await acolhimento.count()).toBe(1);
      expect(
        await page
          .locator(
            '[data-testid="tree-node"][data-node-type="code"][data-node-name="Acolhimento"] > .tree-node-row > [data-testid="tree-count"]',
          )
          .textContent(),
      ).toBe('2');
      expect(
        await page
          .locator(
            '[data-testid="tree-node"][data-node-type="category"][data-node-name="Experiência de cuidado"] > .tree-node-row > [data-testid="tree-count"]',
          )
          .textContent(),
      ).toBe('2');
      expect(
        await page
          .locator(
            '[data-testid="tree-node"][data-node-type="subcategory"][data-node-name="Escuta"] > .tree-node-row > [data-testid="tree-count"]',
          )
          .textContent(),
      ).toBe('1');

      // A barra de ações deve começar escondida até o pesquisador escolher um nó.
      expect(await page.getByTestId('tree-actions').isVisible()).toBe(false);

      // A mensagem de lista vazia fica fora do contêiner com role="tree".
      expect(await page.getByTestId('uncategorized-empty').isVisible()).toBe(true);
      expect(
        await page.locator('[data-testid="uncategorized-codes"] p').count(),
      ).toBe(0);

      // Soltar o Código na própria Subcategoria não pode subir o nó para a Categoria.
      await page.evaluate(() => {
        const source = document.querySelector<HTMLElement>(
          '[data-testid="tree-node"][data-node-type="code"][data-node-name="Escuta ativa"]',
        );
        const target = document.querySelector<HTMLElement>(
          '[data-testid="tree-node"][data-node-type="subcategory"][data-node-name="Escuta"] > .tree-node-row',
        );
        if (!source || !target) {
          throw new Error('Nós do teste de arraste não encontrados');
        }
        const data = new DataTransfer();
        const fire = (node: HTMLElement, type: string): void => {
          node.dispatchEvent(
            new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              dataTransfer: data,
            }),
          );
        };
        fire(source, 'dragstart');
        fire(target, 'dragover');
        fire(target, 'drop');
        fire(source, 'dragend');
      });
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="category-tree-message"]')
            ?.textContent?.includes('já está no destino escolhido') === true,
      );
      await page.waitForTimeout(300);
      expect(
        await page.evaluate(() => {
          const subcategory = Array.from(
            document.querySelectorAll<HTMLElement>(
              '[data-testid="tree-node"][data-node-type="subcategory"]',
            ),
          ).find((node) => node.dataset.nodeName === 'Escuta');
          const root = Array.from(
            document.querySelectorAll<HTMLElement>(
              '[data-testid="tree-node"][data-node-type="category"]',
            ),
          ).find((node) => node.dataset.nodeName === 'Comunicação');
          const insideSubcategory =
            subcategory?.querySelector(
              '[data-testid="tree-node"][data-node-type="code"][data-node-name="Escuta ativa"]',
            ) !== null;
          const directCode =
            root?.querySelector(
              ':scope > ul.tree-children > li[data-node-type="code"][data-node-name="Escuta ativa"]',
            ) !== null;
          return { insideSubcategory, directCode };
        }),
      ).toEqual({ insideSubcategory: true, directCode: false });

      // A árvore nunca passa de Categoria > Subcategoria > Código.
      expect(
        await page.evaluate(() =>
          Array.from(
            document.querySelectorAll(
              '[data-testid="tree-node"][data-node-type="code"]',
            ),
          ).every((code) => code.querySelector('ul.tree-children') === null),
        ),
      ).toBe(true);

      // Arrastar um Código que está dentro de uma Subcategoria usa o Código,
      // não a Subcategoria ancestral, como item movido.
      await page
        .locator(
          '[data-testid="tree-node"][data-node-type="code"][data-node-name="Escuta ativa"]',
        )
        .dragTo(
          page.locator(
            '[data-testid="tree-node"][data-node-type="category"][data-node-name="Experiência de cuidado"] > .tree-node-row',
          ),
        );
      await page.waitForFunction(() => {
        const root = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-testid="tree-node"][data-node-type="category"]',
          ),
        ).find((node) => node.dataset.nodeName === 'Experiência de cuidado');
        return (
          root?.querySelector(
            ':scope > ul.tree-children > li[data-node-type="code"][data-node-name="Escuta ativa"]',
          ) !== null
        );
      });
      expect(
        await page
          .locator(
            '[data-testid="tree-node"][data-node-type="category"][data-node-name="Experiência de cuidado"] > .tree-node-row > [data-testid="tree-count"]',
          )
          .textContent(),
      ).toBe('3');

      // Volta o Código para a Subcategoria pelo menu “Mover para…”.
      await page
        .locator(
          '[data-testid="tree-node"][data-node-type="code"][data-node-name="Escuta ativa"] [data-testid="tree-node-label"]',
        )
        .click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="tree-detail-title"]')
            ?.textContent === 'Escuta ativa',
      );
      await page.getByTestId('tree-move').click();
      await page
        .getByTestId('move-target')
        .selectOption({ label: 'Comunicação > Escuta' });
      await page.getByTestId('move-confirm').click();
      await page.waitForFunction(() => {
        const subcategory = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-testid="tree-node"][data-node-type="subcategory"]',
          ),
        ).find((node) => node.dataset.nodeName === 'Escuta');
        return (
          subcategory?.querySelector(
            '[data-testid="tree-node"][data-node-type="code"][data-node-name="Escuta ativa"]',
          ) !== null
        );
      });
      expect(
        await page
          .locator(
            '[data-testid="tree-node"][data-node-type="category"][data-node-name="Experiência de cuidado"] > .tree-node-row > [data-testid="tree-count"]',
          )
          .textContent(),
      ).toBe('2');

      await acolhimento.click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="tree-detail-title"]')
            ?.textContent === 'Acolhimento',
      );
      expect(await page.getByTestId('tree-actions').isVisible()).toBe(true);
      expect(await page.getByTestId('tree-evidence-item').count()).toBe(2);
      expect(
        await page.getByTestId('tree-evidence-context').first().textContent(),
      ).toContain('E01_SINTETICO');
      expect(
        await page.getByTestId('tree-evidence-context').first().textContent(),
      ).toContain('CU-');
      expect(
        (await page.getByTestId('tree-evidence-text').first().textContent()) ?? '',
      ).toContain('“');

      await page.getByTestId('tree-evidence-open').first().click();
      await page.waitForSelector('[data-testid="validation-panel"]', {
        state: 'visible',
      });
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="category-tree-message"]')
            ?.textContent?.includes('aberto em CU-') === true,
      );
      expect(
        await page
          .locator(
            '[data-testid="validation-context"][data-focus="true"] .validation-highlight',
          )
          .count(),
      ).toBeGreaterThan(0);

      // Renomeia o Código preservando os dois vínculos.
      await page.getByTestId('tree-rename').click();
      await page.getByTestId('rename-code-input').fill('Acolhimento acolhedor');
      await page.getByTestId('rename-code-confirm').click();
      await page.waitForFunction(
        () =>
          document.querySelector(
            '[data-testid="tree-node"][data-node-type="code"][data-node-name="Acolhimento acolhedor"]',
          ) !== null,
      );
      expect(
        await page
          .locator(
            '[data-testid="tree-node"][data-node-type="code"][data-node-name="Acolhimento acolhedor"] > .tree-node-row > [data-testid="tree-count"]',
          )
          .textContent(),
      ).toBe('2');

      // Arrasta o Código para a Categoria principal Comunicação.
      await page
        .locator(
          '[data-testid="tree-node"][data-node-type="code"][data-node-name="Acolhimento acolhedor"]',
        )
        .dragTo(
          page.locator(
            '[data-testid="tree-node"][data-node-type="category"][data-node-name="Comunicação"] > .tree-node-row',
          ),
        );
      await page.waitForFunction(() => {
        const category = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-testid="tree-node"][data-node-type="category"]',
          ),
        ).find((node) => node.dataset.nodeName === 'Comunicação');
        return (
          category?.querySelector(
            '[data-testid="tree-node"][data-node-type="code"][data-node-name="Acolhimento acolhedor"]',
          ) !== null
        );
      });

      // Funde Escuta ativa no Código de destino: os três trechos ficam juntos.
      await page
        .locator(
          '[data-testid="tree-node"][data-node-type="code"][data-node-name="Escuta ativa"] [data-testid="tree-node-label"]',
        )
        .click();
      await page.getByTestId('tree-merge').click();
      await page
        .getByTestId('merge-target')
        .selectOption({ label: 'Acolhimento acolhedor' });
      await page.getByTestId('merge-codes-confirm').click();
      await page.waitForFunction(
        () =>
          document.querySelector(
            '[data-testid="tree-node"][data-node-type="code"][data-node-name="Escuta ativa"]',
          ) === null,
      );
      expect(await page.getByTestId('tree-evidence-item').count()).toBe(3);
      expect(
        await page
          .locator(
            '[data-testid="tree-node"][data-node-type="code"][data-node-name="Acolhimento acolhedor"] > .tree-node-row > [data-testid="tree-count"]',
          )
          .textContent(),
      ).toBe('3');

      // Move o Código fundido para “Sem categoria” pelo diálogo “Mover para…”.
      await page.getByTestId('tree-move').click();
      await page.getByTestId('move-target').selectOption('');
      await page.getByTestId('move-confirm').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="uncategorized-codes"]')
            ?.querySelector(
              '[data-testid="tree-node"][data-node-type="code"][data-node-name="Acolhimento acolhedor"]',
            ) !== null,
      );
      await page
        .locator(
          '[data-testid="uncategorized-codes"] [data-testid="tree-node"][data-node-name="Acolhimento acolhedor"] [data-testid="tree-node-label"]',
        )
        .click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="tree-detail-title"]')
            ?.textContent === 'Acolhimento acolhedor',
      );
      expect(await page.getByTestId('tree-evidence-item').count()).toBe(3);

      // Reforça o limite de dois níveis também pelo canal IPC da janela.
      const thirdLevel = await page.evaluate(async () => {
        const api = window.dialogo;
        if (!api) {
          throw new Error('Bridge indisponível');
        }
        const tree = await api.getCategoryTree();
        if (!tree.ok) {
          throw new Error(tree.message);
        }
        const visit = (
          nodes: typeof tree.value.categories,
        ): typeof tree.value.categories => nodes.flatMap((node) => [node, ...visit(node.children)]);
        const all = [
          ...visit(tree.value.categories),
          ...tree.value.uncategorizedCodes,
        ];
        const code = all.find(
          (node) => node.kind === 'code' && node.name === 'Acolhimento acolhedor',
        );
        const subcategory = all.find((node) => node.kind === 'subcategory');
        if (!code || !subcategory) {
          throw new Error('Nós esperados não encontrados');
        }
        const result = await api.moveCategoryNode({
          nodeType: 'category',
          nodeId: subcategory.id,
          targetCategoryId: code.id,
        });
        return { ok: result.ok, message: result.ok ? '' : result.message };
      });
      expect(thirdLevel.ok).toBe(false);
      expect(thirdLevel.message).toMatch(/Categoria não encontrada/i);

      await app.close();
      app = null;

      const db = openRawDatabase(treeProjectFile);
      try {
        const audit = db
          .prepare(
            `SELECT action_type FROM researcher_decisions_log
             WHERE action_type IN ('renomear', 'reagrupar')
             ORDER BY rowid ASC`,
          )
          .all() as Array<{ action_type: string }>;
        expect(audit.map((row) => row.action_type)).toEqual([
          'reagrupar',
          'reagrupar',
          'renomear',
          'reagrupar',
          'reagrupar',
          'reagrupar',
        ]);

        const code = db
          .prepare(
            `SELECT id, category_id FROM codes WHERE name = 'Acolhimento acolhedor'`,
          )
          .get() as { id: string; category_id: string | null } | undefined;
        expect(code?.category_id).toBeNull();
        const links = db
          .prepare('SELECT COUNT(*) AS total FROM unit_codes WHERE code_id = ?')
          .get(code?.id ?? '') as { total: number };
        expect(links.total).toBe(3);
      } finally {
        db.close();
      }
    } finally {
      if (app) {
        try {
          await app.close();
        } catch {
          // O aplicativo já pode ter sido fechado pelo teste.
        }
      }
      rmSync(treeDirectory, { recursive: true, force: true });
      rmSync(treeUserData, { recursive: true, force: true });
    }
  });

  it('opera a Bandeja de Atenção e a Trilha de Auditoria sem perder o estado da fila guiada (Issue #13)', async () => {
    let app: ElectronApplication | null = null;
    try {
      const launched = await launch({
        env: { DIALOGO_AI_SIMULATOR: '1' },
        userDataDir: transversalUserData,
      });
      app = launched.app;
      const { page } = launched;

      // 1) Cria projeto e importa dois materiais sintéticos (E01 e E02)
      await page.getByTestId('project-path').fill(transversalProjectFile);
      await page.getByTestId('project-title').fill('Telas Transversais E2E');
      await page.getByTestId('project-objective').fill('Testar Bandeja e Auditoria.');
      await page.getByTestId('create-project').click();
      await page.waitForSelector('[data-testid="workspace-screen"]', {
        state: 'visible',
      });
      await page.getByTestId('anonymization-ack').check();

      await page.getByTestId('material-path').fill(txtPath);
      await page.getByTestId('material-code').fill('E01_SINTETICO');
      await page.getByTestId('material-title').fill('Entrevista sintética 1');
      await page.getByTestId('import-material').click();
      await page.waitForSelector('[data-testid="material-code-E01_SINTETICO"]');

      await page.getByTestId('material-path').fill(txtPath);
      await page.getByTestId('material-code').fill('E02_SINTETICO');
      await page.getByTestId('material-title').fill('Entrevista sintética 2');
      await page.getByTestId('import-material').click();
      await page.waitForSelector('[data-testid="material-code-E02_SINTETICO"]');

      // 2) Seleciona E01 e gera sugestões (2 sugestões + 1 quarentena em CU-003)
      const firstMaterialValue = await page.$$eval(
        '[data-testid="generation-material"] option',
        (options) =>
          (options.find(
            (option) =>
              option instanceof HTMLOptionElement &&
              option.textContent?.includes('E01_SINTETICO') === true,
          ) as HTMLOptionElement | undefined)?.value ?? '',
      );
      expect(firstMaterialValue).not.toBe('');
      await page.getByTestId('generation-material').selectOption(firstMaterialValue);
      await page.getByTestId('ai-provider').selectOption('local');
      await page.getByTestId('ai-model').fill('modelo-simulado-e2e');
      await page.getByTestId('ai-base-url').fill('http://localhost:11434/v1');
      await page.getByTestId('ai-batch-size').selectOption('5');
      await page.getByTestId('generate-suggestions').click();
      await page.waitForSelector('[data-testid="generation-summary"]', {
        state: 'visible',
        timeout: 30000,
      });
      expect(await page.getByTestId('quarantine-badge').textContent()).toBe('1');

      // 3) Abre a fila guiada (5b) e aceita a primeira sugestão para ter estado ativo
      await page.getByTestId('start-validation').click();
      await page.waitForSelector('[data-testid="validation-panel"]', {
        state: 'visible',
      });
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 2',
      );
      await page.getByTestId('validation-accept').first().click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="validation-score-accepted"]')
            ?.textContent === '1',
      );

      // 4) Abre a Bandeja de Atenção pela barra transversal do cabeçalho
      await page.getByTestId('open-quarantine-tray').click();
      await page.waitForSelector('[data-testid="quarantine-panel"]', {
        state: 'visible',
      });
      expect(await page.getByTestId('quarantine-item').count()).toBe(1);
      expect(await page.getByTestId('quarantine-proposed').first().textContent()).toBeTruthy();
      expect(await page.getByTestId('quarantine-original').first().textContent()).toContain(
        'Notei continuidade no cuidado.',
      );
      expect(await page.getByTestId('quarantine-reason').first().textContent()).toContain(
        'Paráfrase',
      );
      expect(
        await page.getByTestId('quarantine-generated-at').first().textContent(),
      ).toContain('gerado em');

      // A fila guiada permanece aberta e no mesmo estado
      expect(await page.getByTestId('validation-panel').isVisible()).toBe(true);
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 2',
      );

      // 5) "Ver no texto" abre e destaca a CU-003 no painel de leitura
      await page.getByTestId('quarantine-view-in-text').first().click();
      await page.waitForSelector('#context-panel', { state: 'visible' });
      await page.waitForSelector(
        '[data-testid="context-unit"][data-highlighted="true"]',
      );
      const highlightedText = await page
        .locator('[data-testid="context-unit"][data-highlighted="true"]')
        .textContent();
      expect(highlightedText).toContain('CU-003');
      expect(highlightedText).toContain('Notei continuidade no cuidado.');
      // Fila guiada continua preservada
      expect(await page.getByTestId('validation-step').textContent()).toBe(
        'Unidade de Contexto 1 de 2',
      );

      // 6) "Ajustar o recorte manualmente": primeiro testa recorte inválido (fora dos limites)
      await page.getByTestId('quarantine-adjust-open').first().click();
      await page.waitForSelector('[data-testid="quarantine-adjust-form"]', {
        state: 'visible',
      });
      await page.getByTestId('quarantine-adjust-start').fill('0');
      await page.getByTestId('quarantine-adjust-code').fill('Continuidade do cuidado');
      await page.getByTestId('quarantine-adjust-category').fill('Organização do cuidado');
      await page.getByTestId('quarantine-adjust-save').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="quarantine-message"]')
            ?.textContent?.includes('ultrapassa os limites da Unidade de Contexto') ===
          true,
      );
      // Continua pendente
      expect(await page.getByTestId('quarantine-item').count()).toBe(1);

      // 7) Agora seleciona um trecho literal válido dentro da CU-003 e salva
      await page.evaluate(() => {
        const box = document.querySelector('[data-testid="quarantine-adjust-text"]');
        const node = box?.firstChild;
        if (!box || !node) {
          return;
        }
        const content = node.textContent ?? '';
        const phrase = 'Notei continuidade no cuidado.';
        const index = content.indexOf(phrase);
        if (index < 0) {
          return;
        }
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + phrase.length);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        box.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="quarantine-adjust-preview"]')
            ?.textContent?.includes('Notei continuidade no cuidado.') === true,
      );
      await page.getByTestId('quarantine-adjust-save').click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="quarantine-badge"]')?.textContent ===
          '0',
      );
      expect(await page.getByTestId('quarantine-empty').isVisible()).toBe(true);

      // 8) Gera sugestões para E02 para testar "Descartar esta sugestão"
      const secondMaterialValue = await page.$$eval(
        '[data-testid="generation-material"] option',
        (options) =>
          (options.find(
            (option) =>
              option instanceof HTMLOptionElement &&
              option.textContent?.includes('E02_SINTETICO') === true,
          ) as HTMLOptionElement | undefined)?.value ?? '',
      );
      expect(secondMaterialValue).not.toBe('');
      await page.getByTestId('generation-material').selectOption(secondMaterialValue);
      await page.getByTestId('generate-suggestions').click();
      await page.waitForSelector('[data-testid="generation-summary"]', {
        state: 'visible',
        timeout: 30000,
      });
      await page.getByTestId('review-attention').click();
      await page.waitForSelector('[data-testid="quarantine-item"]');
      expect(await page.getByTestId('quarantine-badge').textContent()).toBe('1');

      await page.getByTestId('quarantine-discard').first().click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="quarantine-badge"]')?.textContent ===
          '0',
      );

      // Filtro "Todos (com histórico)" mostra os 2 itens resolvidos (ajustada + descartada)
      await page.getByTestId('quarantine-filter-all').click();
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="quarantine-item"]').length === 2,
      );
      const outcomes = await page
        .locator('[data-testid="quarantine-outcome"]')
        .allTextContents();
      expect(outcomes).toEqual(expect.arrayContaining(['Ajustada', 'Descartada']));

      // 9) Abre a Trilha de Auditoria e confere a ordem cronológica das 3 decisões
      await page.getByTestId('open-audit-trail').click();
      await page.waitForSelector('[data-testid="audit-panel"]', {
        state: 'visible',
      });
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="audit-entry"]').length === 3,
      );
      const actions = await page
        .locator('[data-testid="audit-action"]')
        .allTextContents();
      expect(actions).toEqual([
        'Sugestão aceita',
        'Ajuste manual na Bandeja de Atenção',
        'Descarte na Bandeja de Atenção',
      ]);

      await app.close();
      app = null;

      // 10) Confere persistência real no .dialogo.sqlite
      const db = openRawDatabase(transversalProjectFile);
      try {
        const quarantineRows = db
          .prepare(
            `SELECT outcome FROM quarantined_suggestions ORDER BY resolved_at ASC`,
          )
          .all() as Array<{ outcome: string }>;
        expect(quarantineRows.map((row) => row.outcome)).toEqual([
          'ajustada',
          'descartada',
        ]);

        const manualUnits = db
          .prepare(
            `SELECT verbatim_text, created_by, review_status
             FROM registration_units WHERE created_by = 'pesquisador'`,
          )
          .all() as Array<{
          verbatim_text: string;
          created_by: string;
          review_status: string;
        }>;
        expect(manualUnits).toEqual([
          {
            verbatim_text: 'Notei continuidade no cuidado.',
            created_by: 'pesquisador',
            review_status: 'validada',
          },
        ]);

        const auditRows = db
          .prepare(
            `SELECT action_type FROM researcher_decisions_log ORDER BY created_at ASC, rowid ASC`,
          )
          .all() as Array<{ action_type: string }>;
        expect(auditRows.map((row) => row.action_type)).toEqual([
          'aceitar_sugestao',
          'criar_manual',
          'rejeitar_sugestao',
        ]);
      } finally {
        db.close();
      }
    } finally {
      if (app) {
        try {
          await app.close();
        } catch {
          // O aplicativo já pode ter sido fechado pelo teste.
        }
      }
    }
  });

  it('bloqueia pela trava de privacidade, avisa pendências e exporta .docx, .csv (BOM e ;) e .json sobre E01_SINTETICO (Issue #15)', async () => {
    let app: ElectronApplication | null = null;
    try {
      const launched = await launch({
        env: { DIALOGO_AI_SIMULATOR: '1' },
        userDataDir: exportUserData,
      });
      app = launched.app;
      const { page } = launched;

      const httpRequests: string[] = [];
      page.on('request', (request) => {
        if (/^https?:/i.test(request.url())) {
          httpRequests.push(request.url());
        }
      });

      // 1) Cria projeto e importa E01_SINTETICO
      await page.getByTestId('project-path').fill(exportProjectFile);
      await page.getByTestId('project-title').fill('Exportação Científica E2E');
      await page
        .getByTestId('project-objective')
        .fill('Analisar acolhimento e continuidade com dados sintéticos.');
      await page
        .getByTestId('project-notes')
        .fill('Análise de Conteúdo segundo Bardin.');
      await page.getByTestId('create-project').click();
      await page.waitForSelector('[data-testid="workspace-screen"]', {
        state: 'visible',
      });
      await page.getByTestId('anonymization-ack').check();

      await page.getByTestId('material-path').fill(exportTxtPath);
      await page.getByTestId('material-code').fill('E01_SINTETICO');
      await page.getByTestId('material-title').fill('Entrevista E01_SINTETICO');
      await page.getByTestId('import-material').click();
      await page.waitForSelector('[data-testid="material-sha-E01_SINTETICO"]');
      const expectedSha = await page
        .getByTestId('material-sha-E01_SINTETICO')
        .textContent();
      expect(expectedSha).toMatch(/^[0-9a-f]{64}$/);

      // 2) Gera sugestões com o simulador (2 sugestões + 1 item em quarentena)
      await page.getByTestId('ai-provider').selectOption('local');
      await page.getByTestId('ai-model').fill('modelo-simulado-export');
      await page.getByTestId('ai-base-url').fill('http://localhost:11434/v1');
      await page.getByTestId('ai-batch-size').selectOption('5');
      await page.getByTestId('generate-suggestions').click();
      await page.waitForSelector('[data-testid="generation-summary"]', {
        state: 'visible',
        timeout: 30000,
      });

      // Confere os avisos e contagens de pendências antes de validar
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="export-pending-count"]')
            ?.textContent === '2' &&
          document.querySelector('[data-testid="export-quarantine-count"]')
            ?.textContent === '1',
      );
      expect(
        await page.getByTestId('export-readiness-warning').textContent(),
      ).toContain('2 trecho(s) pendente(s)');
      expect(
        await page.getByTestId('export-readiness-warning').textContent(),
      ).toContain('1 item(ns) na Bandeja de Atenção');

      // 3) Valida: aceita a 1ª sugestão e edita a 2ª
      await page.getByTestId('start-validation').click();
      await page.waitForSelector('[data-testid="validation-panel"]', {
        state: 'visible',
      });
      await page.getByTestId('validation-accept').first().click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="validation-score-accepted"]')
            ?.textContent === '1',
      );

      await page.getByTestId('validation-next').click();
      await page.getByTestId('validation-edit').first().click();
      await page
        .getByTestId('validation-edit-code')
        .fill('Escuta na recepção');
      await page
        .getByTestId('validation-edit-category')
        .fill('Organização do cuidado');
      await page
        .getByTestId('validation-edit-subcategory')
        .fill('Porta de entrada');
      await page.getByTestId('validation-save-edit').click();
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="validation-score-edited"]')
            ?.textContent === '1',
      );

      // Contagens do painel Exportar atualizam automaticamente após as decisões
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="export-pending-count"]')
            ?.textContent === '0' &&
          document.querySelector('[data-testid="export-quarantine-count"]')
            ?.textContent === '1' &&
          document.querySelector('[data-testid="export-validated-count"]')
            ?.textContent === '2',
      );

      // 4) Testa a trava de privacidade bloqueando a exportação antes de gerar arquivos
      await page.getByTestId('jump-to-export').click();
      await page
        .getByTestId('export-privacy-terms')
        .fill('Silva, Maria\nrecepção');
      await page.getByTestId('export-save-terms').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="export-privacy-message"]')
            ?.textContent?.includes('2 termo(s) proibido(s)') === true,
      );

      const blockedDir = path.join(exportOutputDir, 'bloqueada');
      await page.getByTestId('export-dir').fill(blockedDir);
      await page.getByTestId('export-run').click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="export-message"]')
            ?.textContent?.includes('trava local de privacidade') === true,
      );
      const blockMessage = await page.getByTestId('export-message').textContent();
      expect(blockMessage).toContain('recepção');
      expect(blockMessage).toContain('E01_SINTETICO · CU-002');
      expect(existsSync(blockedDir)).toBe(false);

      // 5) Atualiza a lista sem ocorrências reais e exporta os 5 arquivos
      await page.getByTestId('export-privacy-terms').fill('Termo Inexistente');
      await page.getByTestId('export-save-terms').click();
      await page.getByTestId('export-dir').fill(exportOutputDir);
      await page.getByTestId('export-run').click();
      await page.waitForSelector('[data-testid="export-files-list"]', {
        state: 'visible',
        timeout: 30000,
      });

      const exportedItems = await page
        .locator('[data-testid="export-files-list"] li')
        .allTextContents();
      expect(exportedItems).toHaveLength(5);
      expect(httpRequests).toHaveLength(0);

      // 6) Lê e verifica o conteúdo real dos 5 arquivos gerados
      const readDocx = async (name: string): Promise<string> => {
        const zip = await JSZip.loadAsync(
          readFileSync(path.join(exportOutputDir, name)),
        );
        const xml = await zip.file('word/document.xml')?.async('string');
        expect(xml).toBeTruthy();
        return xml!.replace(/<[^>]+>/g, ' ');
      };

      const reportText = await readDocx('dialogo-relatorio-pesquisa.docx');
      const s1 = reportText.indexOf('1. Identificação');
      const s2 = reportText.indexOf('2. Como a análise foi feita');
      const s3 = reportText.indexOf('3. Resultados');
      const s4 = reportText.indexOf('4. Citações agrupadas por categoria');
      expect(s1).toBeGreaterThanOrEqual(0);
      expect(s2).toBeGreaterThan(s1);
      expect(s3).toBeGreaterThan(s2);
      expect(s4).toBeGreaterThan(s3);
      expect(reportText).toContain(expectedSha!);
      expect(reportText).toContain('E01_SINTETICO · CU-001');
      expect(reportText).toContain('E01_SINTETICO · CU-002');
      expect(reportText).not.toContain('Trecho reformulado pela IA');

      const annexText = await readDocx('dialogo-anexo-auditoria.docx');
      expect(annexText).toContain('1. Tabela cronológica de decisões');
      expect(annexText).toContain('2. Bandeja de Atenção (Quarentena)');
      expect(annexText).toContain('Sugestão editada');
      expect(annexText).toContain('Escuta na recepção');
      expect(annexText).toContain('Trecho reformulado pela IA');

      const parseCsv = (bytes: Buffer): string[][] => {
        expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
        const text = bytes.subarray(3).toString('utf8');
        const rows: string[][] = [];
        let row: string[] = [];
        let field = '';
        let inQuotes = false;
        for (let i = 0; i < text.length; i += 1) {
          const ch = text[i]!;
          if (inQuotes) {
            if (ch === '"' && text[i + 1] === '"') {
              field += '"';
              i += 1;
            } else if (ch === '"') {
              inQuotes = false;
            } else {
              field += ch;
            }
          } else if (ch === '"') {
            inQuotes = true;
          } else if (ch === ';') {
            row.push(field);
            field = '';
          } else if (ch === '\r' && text[i + 1] === '\n') {
            row.push(field);
            rows.push(row);
            row = [];
            field = '';
            i += 1;
          } else {
            field += ch;
          }
        }
        if (field.length > 0 || row.length > 0) {
          row.push(field);
          rows.push(row);
        }
        return rows;
      };

      const matrixBytes = readFileSync(
        path.join(exportOutputDir, 'dialogo-matriz-codificacao.csv'),
      );
      const matrixRows = parseCsv(matrixBytes);
      expect(matrixRows).toHaveLength(3);
      expect(matrixRows[0]).toEqual([
        'material',
        'context_unit_id',
        'start_offset',
        'end_offset',
        'texto_trecho',
        'codigo',
        'categoria',
        'subcategoria',
        'data_decisao',
      ]);
      expect(matrixRows[1]![0]).toBe('E01_SINTETICO');
      expect(matrixRows[1]![1]).toBe('CU-001');
      expect(matrixRows[2]![0]).toBe('E01_SINTETICO');
      expect(matrixRows[2]![1]).toBe('CU-002');
      expect(matrixRows[2]![5]).toBe('Escuta na recepção');

      const freqBytes = readFileSync(
        path.join(exportOutputDir, 'dialogo-frequencias.csv'),
      );
      const freqRows = parseCsv(freqBytes);
      expect(freqRows).toHaveLength(3);
      expect(freqRows[0]).toEqual([
        'categoria',
        'subcategoria',
        'codigo',
        'contagem',
        'porcentagem',
      ]);
      expect(freqRows[1]!.slice(3)).toEqual(['1', '50.00']);
      expect(freqRows[2]!.slice(3)).toEqual(['1', '50.00']);

      const jsonBytes = readFileSync(
        path.join(exportOutputDir, 'dialogo-projeto.json'),
      );
      expect(
        jsonBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
      ).toBe(false);
      const jsonObj = JSON.parse(jsonBytes.toString('utf8')) as {
        unit_codes: unknown[];
        research_materials: Array<{ external_code: string }>;
        quarantined_suggestions: unknown[];
      };
      expect(jsonObj.research_materials[0]?.external_code).toBe('E01_SINTETICO');
      expect(jsonObj.unit_codes).toHaveLength(2);
      expect(jsonObj.quarantined_suggestions).toHaveLength(1);
    } finally {
      if (app) {
        try {
          await app.close();
        } catch {
          // O aplicativo já pode ter sido fechado pelo teste.
        }
      }
    }
  });
});
