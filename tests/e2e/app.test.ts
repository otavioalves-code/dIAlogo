import { rmSync } from 'node:fs';
import {
  _electron as electron,
  type ElectronApplication,
  type Page,
} from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SYNTHETIC_DOCX_PARAGRAPHS,
  SYNTHETIC_TXT,
  newProjectFile,
  openRawDatabase,
  tempDir,
  writeDocx,
  writeTxt,
} from '../core/helpers';

let directory = '';
let projectFile = '';
let txtPath = '';
let docxPath = '';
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

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: electronEnvironment(),
    timeout: 60000,
  });
  apps.push(app);
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('[data-testid="welcome-screen"]');
  return { app, page };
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
  projectFile = newProjectFile(directory, 'pesquisa-sintetica');
  txtPath = writeTxt(directory, 'entrevista-1.txt', SYNTHETIC_TXT);
  docxPath = await writeDocx(directory, 'entrevista-2.docx', SYNTHETIC_DOCX_PARAGRAPHS);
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
});

describe('janela Electron ponta a ponta', () => {
  it('cria projeto, exige anonimização, importa TXT/DOCX e permite ajustar os recortes', async () => {
    const { app, page } = await launch();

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

    await page.getByTestId('edit-units-E01').click();
    await page.waitForSelector('[data-testid="context-units"]');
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
      const range = document.createRange();
      range.setStart(textNode, target);
      range.setEnd(textNode, Math.min(target + 1, content.length));
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return target;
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
      expect(rows[rows.length - 1]!.end_offset).toBe(material.content_text.length);
      rows.forEach((row, index) => {
        expect(row.excerpt_text).toBe(
          material.content_text.slice(row.start_offset, row.end_offset),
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
});
