import type { DatabaseSync } from 'node:sqlite';
import { inTransaction } from './database';
import { createId } from './ids';
import { UserFacingError } from './errors';
import { displayContextUnitId } from './context-units';
import {
  UNCATEGORIZED_COLOR,
  categoryColor,
  nextDisplayOrder,
} from './validation';
import type {
  CategoryEvidenceView,
  CategoryNodeDetailView,
  CategoryTreeNodeKind,
  CategoryTreeNodeView,
  CategoryTreeView,
  CodeOriginType,
  CreateCategoryRequest,
  CreateCodeRequest,
  MergeCodesRequest,
  MoveCategoryNodeRequest,
  RenameCodeRequest,
} from './types';

interface CategoryRow {
  id: string;
  parent_id: string | null;
  level: number;
  name: string;
  color_hex: string;
  display_order: number;
  created_at: string;
}

interface CodeRow {
  id: string;
  category_id: string | null;
  name: string;
  color_hex: string;
}

interface ValidatedLinkRow {
  code_id: string;
  registration_unit_id: string;
  category_id: string | null;
}

interface EvidenceRow {
  registration_unit_id: string;
  code_id: string;
  code_name: string;
  material_id: string;
  material_external_code: string;
  material_title: string;
  context_unit_id: string;
  sequence_num: number;
  context_unit_excerpt: string;
  speaker_turn_note: string;
  start_offset: number;
  end_offset: number;
  verbatim_text: string;
  validated_at: string;
}

interface CodeStateRow extends CodeRow {
  category_name: string | null;
  category_parent_id: string | null;
  category_parent_name: string | null;
}

function normalizeHex(value: string): string {
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : '#0D9488';
}

function readCategories(db: DatabaseSync, projectId: string): CategoryRow[] {
  return db
    .prepare(
      `SELECT id, parent_id, level, name, color_hex, display_order, created_at
       FROM categories
       WHERE project_id = ?
       ORDER BY level ASC, display_order ASC, created_at ASC, name ASC`,
    )
    .all(projectId) as unknown as CategoryRow[];
}

function readCodes(db: DatabaseSync, projectId: string): CodeRow[] {
  return db
    .prepare(
      `SELECT id, category_id, name, color_hex
       FROM codes
       WHERE project_id = ?
       ORDER BY name ASC, created_at ASC, id ASC`,
    )
    .all(projectId) as unknown as CodeRow[];
}

function readValidatedLinks(
  db: DatabaseSync,
  projectId: string,
): ValidatedLinkRow[] {
  return db
    .prepare(
      `SELECT uc.code_id, uc.registration_unit_id, c.category_id
       FROM unit_codes uc
       JOIN registration_units ru ON ru.id = uc.registration_unit_id
       JOIN codes c ON c.id = uc.code_id
       WHERE c.project_id = ? AND ru.review_status = 'validada'`,
    )
    .all(projectId) as unknown as ValidatedLinkRow[];
}

function addToSet(map: Map<string, Set<string>>, key: string, value: string): void {
  let set = map.get(key);
  if (!set) {
    set = new Set<string>();
    map.set(key, set);
  }
  set.add(value);
}

function countOf(map: Map<string, Set<string>>, key: string): number {
  return map.get(key)?.size ?? 0;
}

function codeNode(
  code: CodeRow,
  codeUnitSets: Map<string, Set<string>>,
): CategoryTreeNodeView {
  return {
    id: code.id,
    kind: 'code',
    name: code.name,
    parentId: code.category_id,
    categoryId: code.category_id,
    colorHex: normalizeHex(code.color_hex),
    validatedCount: countOf(codeUnitSets, code.id),
    children: [],
  };
}

/**
 * Monta a árvore de Categorias/Subcategorias/Códigos do projeto.
 *
 * A contagem usa somente vínculos `unit_codes` cuja Unidade de Registro está
 * `validada`, e conta Unidades de Registro distintas em cada nó. Códigos sem
 * Categoria aparecem em uma lista própria, sem inventar uma Categoria.
 */
export function getCategoryTree(
  db: DatabaseSync,
  projectId: string,
): CategoryTreeView {
  const categories = readCategories(db, projectId);
  const codes = readCodes(db, projectId);
  const links = readValidatedLinks(db, projectId);

  const categoriesById = new Map(
    categories.map((category) => [category.id, category]),
  );
  const codeUnitSets = new Map<string, Set<string>>();
  const subcategoryUnitSets = new Map<string, Set<string>>();
  const rootUnitSets = new Map<string, Set<string>>();
  const allValidatedUnits = new Set<string>();

  for (const link of links) {
    allValidatedUnits.add(link.registration_unit_id);
    addToSet(codeUnitSets, link.code_id, link.registration_unit_id);

    const category = link.category_id
      ? categoriesById.get(link.category_id)
      : undefined;
    if (!category) {
      continue;
    }
    if (category.level === 1) {
      addToSet(rootUnitSets, category.id, link.registration_unit_id);
    } else if (category.level === 2) {
      addToSet(subcategoryUnitSets, category.id, link.registration_unit_id);
      if (category.parent_id) {
        addToSet(rootUnitSets, category.parent_id, link.registration_unit_id);
      }
    }
  }

  const roots = categories.filter((category) => category.level === 1);
  const rootNodes: CategoryTreeNodeView[] = roots.map((root) => {
    const subcategories = categories
      .filter(
        (category) =>
          category.level === 2 && category.parent_id === root.id,
      )
      .map<CategoryTreeNodeView>((subcategory) => ({
        id: subcategory.id,
        kind: 'subcategory',
        name: subcategory.name,
        parentId: root.id,
        categoryId: root.id,
        colorHex: normalizeHex(subcategory.color_hex),
        validatedCount: countOf(subcategoryUnitSets, subcategory.id),
        children: codes
          .filter((code) => code.category_id === subcategory.id)
          .map((code) => codeNode(code, codeUnitSets)),
      }));

    const directCodes = codes
      .filter((code) => code.category_id === root.id)
      .map((code) => codeNode(code, codeUnitSets));

    return {
      id: root.id,
      kind: 'category',
      name: root.name,
      parentId: null,
      categoryId: null,
      colorHex: normalizeHex(root.color_hex),
      validatedCount: countOf(rootUnitSets, root.id),
      children: [...subcategories, ...directCodes],
    };
  });

  const uncategorizedCodes = codes
    .filter((code) => code.category_id === null)
    .map((code) => codeNode(code, codeUnitSets));

  return {
    categories: rootNodes,
    uncategorizedCodes,
    totalValidated: allValidatedUnits.size,
  };
}

function readCodeState(
  db: DatabaseSync,
  projectId: string,
  codeId: string,
): CodeStateRow | null {
  return (
    (db
      .prepare(
        `SELECT c.id, c.category_id, c.name, c.color_hex,
                cat.name AS category_name,
                cat.parent_id AS category_parent_id,
                parent.name AS category_parent_name
         FROM codes c
         LEFT JOIN categories cat ON cat.id = c.category_id
         LEFT JOIN categories parent ON parent.id = cat.parent_id
         WHERE c.id = ? AND c.project_id = ?`,
      )
      .get(codeId, projectId) as CodeStateRow | undefined) ?? null
  );
}

function codePath(state: CodeStateRow): string {
  if (!state.category_name) {
    return 'Sem categoria';
  }
  return state.category_parent_name
    ? `${state.category_parent_name} > ${state.category_name}`
    : state.category_name;
}

function codeStateJson(state: CodeStateRow): Record<string, unknown> {
  return {
    codigo_id: state.id,
    nome: state.name,
    categoria_id: state.category_id,
    categoria_caminho: codePath(state),
  };
}

function readCategory(
  db: DatabaseSync,
  projectId: string,
  categoryId: string,
): CategoryRow {
  const row = db
    .prepare(
      `SELECT id, parent_id, level, name, color_hex, display_order, created_at
       FROM categories
       WHERE id = ? AND project_id = ?`,
    )
    .get(categoryId, projectId) as CategoryRow | undefined;
  if (!row) {
    throw new UserFacingError(
      'Categoria não encontrada neste projeto. Atualize a árvore e tente novamente.',
    );
  }
  return row;
}

function categoryPath(
  db: DatabaseSync,
  projectId: string,
  category: CategoryRow,
): string {
  if (category.level === 1) {
    return category.name;
  }
  if (!category.parent_id) {
    return category.name;
  }
  const parent = db
    .prepare('SELECT name FROM categories WHERE id = ? AND project_id = ?')
    .get(category.parent_id, projectId) as { name?: string } | undefined;
  return parent?.name ? `${parent.name} > ${category.name}` : category.name;
}

function logTreeDecision(
  db: DatabaseSync,
  projectId: string,
  targetEntityType: 'code' | 'category',
  targetEntityId: string,
  action: 'renomear' | 'reagrupar' | 'criar_manual',
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): void {
  db.prepare(
    `INSERT INTO researcher_decisions_log
       (id, project_id, target_entity_type, target_entity_id, action_type,
        before_state_json, after_state_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    createId(),
    projectId,
    targetEntityType,
    targetEntityId,
    action,
    JSON.stringify(before),
    JSON.stringify(after),
  );
}

const DUPLICATE_CODE_ON_CREATE_MESSAGE =
  'Já existe um Código com este nome neste projeto. Selecione-o na árvore em vez de criar outro.';

function translateTreeError(error: unknown, duplicateCodeMessage?: string): never {
  if (error instanceof UserFacingError) {
    throw error;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/categoria raiz duplicada/i.test(message)) {
    throw new UserFacingError(
      'Já existe uma Categoria principal com este nome neste projeto. Escolha outro nome ou reaproveite a Categoria existente.',
    );
  }
  if (/UNIQUE constraint failed: categories/i.test(message)) {
    throw new UserFacingError(
      'Já existe uma Subcategoria com este nome na Categoria de destino. Escolha outro nome ou outra Categoria.',
    );
  }
  if (/UNIQUE constraint failed: codes/i.test(message)) {
    throw new UserFacingError(
      duplicateCodeMessage ??
        'Já existe um Código com este nome neste projeto. Use "Fundir Código…" para unir os dois.',
    );
  }
  if (/subcategoria exige categoria raiz/i.test(message)) {
    throw new UserFacingError(
      'Uma Subcategoria só pode ficar dentro de uma Categoria principal (máximo de 2 níveis de Categoria).',
    );
  }
  if (/FOREIGN KEY constraint failed/i.test(message)) {
    throw new UserFacingError(
      'Não foi possível reorganizar a árvore porque o destino não pertence a este projeto.',
    );
  }
  throw error;
}

function categoryOrigin(originType: CodeOriginType): 'indutiva' | 'a_priori' {
  return originType === 'a_priori' ? 'a_priori' : 'indutiva';
}

/**
 * Cria uma Categoria principal ou uma Subcategoria a priori diretamente na
 * Gaveta da Árvore, sem depender de uma sugestão da IA.
 */
export function createCategory(
  db: DatabaseSync,
  projectId: string,
  request: CreateCategoryRequest,
): CategoryTreeView {
  const name = String(request.name ?? '').trim();
  if (!name) {
    throw new UserFacingError('Informe o nome da Categoria antes de criar.');
  }
  const parentId = request.parentId
    ? String(request.parentId).trim() || null
    : null;
  let parent: CategoryRow | null = null;
  if (parentId) {
    parent = readCategory(db, projectId, parentId);
    if (parent.level !== 1) {
      throw new UserFacingError(
        'Uma Subcategoria só pode ficar dentro de uma Categoria principal (máximo de 2 níveis de Categoria).',
      );
    }
  }
  const origin = categoryOrigin(request.originType);
  const level = parent ? 2 : 1;

  try {
    inTransaction(db, () => {
      const categoryId = createId();
      const color = parent
        ? normalizeHex(parent.color_hex)
        : categoryColor(db, projectId, name).hex;
      db.prepare(
        `INSERT INTO categories
           (id, project_id, parent_id, level, name, definition, origin_type,
            color_hex, display_order)
         VALUES (?, ?, ?, ?, ?, '', ?, ?, ?)`,
      ).run(
        categoryId,
        projectId,
        parent?.id ?? null,
        level,
        name,
        origin,
        color,
        nextDisplayOrder(db, projectId, parent?.id ?? null),
      );
      logTreeDecision(
        db,
        projectId,
        'category',
        categoryId,
        'criar_manual',
        {},
        {
          origem: 'gaveta_arvore',
          categoria_id: categoryId,
          nome: name,
          nivel: level,
          categoria_pai_id: parent?.id ?? null,
          categoria_pai_nome: parent?.name ?? null,
          origem_metodologica: origin,
        },
      );
    });
  } catch (error) {
    translateTreeError(error);
  }

  return getCategoryTree(db, projectId);
}

/**
 * Cria um Código a priori diretamente na Gaveta da Árvore. A cor acompanha a
 * Categoria escolhida; sem Categoria, o Código recebe o cinza padrão.
 */
export function createCode(
  db: DatabaseSync,
  projectId: string,
  request: CreateCodeRequest,
): CategoryTreeView {
  const name = String(request.name ?? '').trim();
  if (!name) {
    throw new UserFacingError('Informe o nome do Código antes de criar.');
  }
  const categoryId = request.categoryId
    ? String(request.categoryId).trim() || null
    : null;
  let category: CategoryRow | null = null;
  if (categoryId) {
    category = readCategory(db, projectId, categoryId);
  }
  const origin = request.originType === 'a_priori' ? 'a_priori' : 'indutivo';
  const color = category
    ? normalizeHex(category.color_hex)
    : UNCATEGORIZED_COLOR.hex;

  try {
    inTransaction(db, () => {
      const codeId = createId();
      db.prepare(
        `INSERT INTO codes
           (id, project_id, category_id, name, description, origin_type,
            color_hex)
         VALUES (?, ?, ?, ?, '', ?, ?)`,
      ).run(codeId, projectId, category?.id ?? null, name, origin, color);
      logTreeDecision(
        db,
        projectId,
        'code',
        codeId,
        'criar_manual',
        {},
        {
          origem: 'gaveta_arvore',
          codigo_id: codeId,
          nome: name,
          categoria_id: category?.id ?? null,
          categoria_caminho: category
            ? categoryPath(db, projectId, category)
            : 'Sem categoria',
          origem_metodologica: origin,
        },
      );
    });
  } catch (error) {
    translateTreeError(error, DUPLICATE_CODE_ON_CREATE_MESSAGE);
  }

  return getCategoryTree(db, projectId);
}

/**
 * Move um Código para uma Categoria/Subcategoria (ou deixa sem categoria) e uma
 * Subcategoria para outra Categoria principal. Categorias raiz não podem ser
 * movidas: isso impede o terceiro nível e qualquer ciclo.
 */
export function moveCategoryNode(
  db: DatabaseSync,
  projectId: string,
  request: MoveCategoryNodeRequest,
): CategoryTreeView {
  const nodeId = String(request.nodeId ?? '').trim();
  if (!nodeId) {
    throw new UserFacingError('Escolha um nó da árvore para mover.');
  }
  const targetCategoryId = request.targetCategoryId
    ? String(request.targetCategoryId).trim() || null
    : null;

  try {
    inTransaction(db, () => {
      if (request.nodeType === 'code') {
        const code = readCodeState(db, projectId, nodeId);
        if (!code) {
          throw new UserFacingError(
            'Código não encontrado neste projeto. Atualize a árvore e tente novamente.',
          );
        }

        let targetPath = 'Sem categoria';
        if (targetCategoryId) {
          const target = readCategory(db, projectId, targetCategoryId);
          if (target.level !== 1 && target.level !== 2) {
            throw new UserFacingError(
              'Um Código só pode ficar em uma Categoria ou Subcategoria (máximo de 2 níveis).',
            );
          }
          targetPath = categoryPath(db, projectId, target);
        }

        if (code.category_id === targetCategoryId) {
          return;
        }

        db.prepare(
          `UPDATE codes
           SET category_id = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ? AND project_id = ?`,
        ).run(targetCategoryId, code.id, projectId);

        logTreeDecision(
          db,
          projectId,
          'code',
          code.id,
          'reagrupar',
          codeStateJson(code),
          {
            ...codeStateJson(code),
            categoria_id: targetCategoryId,
            categoria_caminho: targetPath,
          },
        );
        return;
      }

      if (request.nodeType === 'category') {
        const category = readCategory(db, projectId, nodeId);
        if (category.level === 1) {
          if (targetCategoryId === null) {
            return;
          }
          throw new UserFacingError(
            'Uma Categoria principal não pode ser movida para dentro de outra Categoria. A árvore aceita no máximo Categoria > Subcategoria > Código.',
          );
        }
        if (!targetCategoryId) {
          throw new UserFacingError(
            'Escolha uma Categoria principal para receber a Subcategoria.',
          );
        }
        const target = readCategory(db, projectId, targetCategoryId);
        if (target.level !== 1) {
          throw new UserFacingError(
            'Uma Subcategoria só pode ser movida para uma Categoria principal, para não criar um terceiro nível nem ciclo.',
          );
        }
        if (target.id === category.parent_id) {
          return;
        }

        db.prepare(
          `UPDATE categories
           SET parent_id = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ? AND project_id = ?`,
        ).run(target.id, category.id, projectId);

        logTreeDecision(
          db,
          projectId,
          'category',
          category.id,
          'reagrupar',
          {
            categoria_id: category.id,
            nome: category.name,
            caminho: categoryPath(db, projectId, category),
            nivel: category.level,
          },
          {
            categoria_id: category.id,
            nome: category.name,
            caminho: `${target.name} > ${category.name}`,
            nivel: category.level,
          },
        );
        return;
      }

      throw new UserFacingError('Tipo de nó desconhecido para movimentação.');
    });
  } catch (error) {
    translateTreeError(error);
  }

  return getCategoryTree(db, projectId);
}

/** Renomeia um Código preservando todos os vínculos já validados. */
export function renameCode(
  db: DatabaseSync,
  projectId: string,
  request: RenameCodeRequest,
): CategoryTreeView {
  const code = readCodeState(db, projectId, String(request.codeId ?? '').trim());
  if (!code) {
    throw new UserFacingError(
      'Código não encontrado neste projeto. Atualize a árvore e tente novamente.',
    );
  }
  const name = String(request.name ?? '').trim();
  if (!name) {
    throw new UserFacingError('Informe o novo nome do Código.');
  }
  if (name === code.name) {
    return getCategoryTree(db, projectId);
  }
  const duplicate = db
    .prepare('SELECT id FROM codes WHERE project_id = ? AND name = ? AND id <> ?')
    .get(projectId, name, code.id);
  if (duplicate) {
    throw new UserFacingError(
      'Já existe um Código com este nome neste projeto. Use "Fundir Código…" para unir os dois.',
    );
  }

  try {
    inTransaction(db, () => {
      db.prepare(
        `UPDATE codes
         SET name = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND project_id = ?`,
      ).run(name, code.id, projectId);
      logTreeDecision(
        db,
        projectId,
        'code',
        code.id,
        'renomear',
        codeStateJson(code),
        { ...codeStateJson(code), nome: name },
      );
    });
  } catch (error) {
    translateTreeError(error);
  }

  return getCategoryTree(db, projectId);
}

/**
 * Funde um Código de origem em outro Código de destino dentro de uma única
 * transação: move os vínculos sem duplicar pares `(unidade, código)`, apaga o
 * Código de origem e registra a decisão na trilha de auditoria.
 */
export function mergeCodes(
  db: DatabaseSync,
  projectId: string,
  request: MergeCodesRequest,
): CategoryTreeView {
  const sourceId = String(request.sourceCodeId ?? '').trim();
  const targetId = String(request.targetCodeId ?? '').trim();
  const source = readCodeState(db, projectId, sourceId);
  const target = readCodeState(db, projectId, targetId);
  if (!source || !target) {
    throw new UserFacingError(
      'Código não encontrado neste projeto. Atualize a árvore e tente novamente.',
    );
  }
  if (source.id === target.id) {
    throw new UserFacingError('Escolha dois Códigos diferentes para fundir.');
  }

  const countLinks = (codeId: string): number => {
    const row = db
      .prepare('SELECT COUNT(*) AS total FROM unit_codes WHERE code_id = ?')
      .get(codeId) as { total?: number } | undefined;
    return Number(row?.total ?? 0);
  };

  try {
    inTransaction(db, () => {
      const sourceLinks = countLinks(source.id);
      const targetLinksBefore = countLinks(target.id);

      const inserted = db
        .prepare(
          `INSERT OR IGNORE INTO unit_codes
             (registration_unit_id, code_id, source_suggestion_id,
              validation_source, validated_at)
           SELECT registration_unit_id, ?, source_suggestion_id,
                  validation_source, validated_at
           FROM unit_codes
           WHERE code_id = ?`,
        )
        .run(target.id, source.id);

      db.prepare('DELETE FROM unit_codes WHERE code_id = ?').run(source.id);
      db.prepare('DELETE FROM codes WHERE id = ? AND project_id = ?').run(
        source.id,
        projectId,
      );
      db.prepare(
        `UPDATE codes
         SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND project_id = ?`,
      ).run(target.id, projectId);

      const targetLinksAfter = countLinks(target.id);
      const movedLinks = Number(inserted.changes ?? 0);
      logTreeDecision(
        db,
        projectId,
        'code',
        target.id,
        'reagrupar',
        {
          codigo_origem: codeStateJson(source),
          codigo_destino: codeStateJson(target),
          vinculos_origem: sourceLinks,
          vinculos_destino: targetLinksBefore,
        },
        {
          codigo_destino: codeStateJson(target),
          vinculos_destino: targetLinksAfter,
          vinculos_movidos: movedLinks,
          vinculos_ignorados: Math.max(0, sourceLinks - movedLinks),
        },
      );
    });
  } catch (error) {
    translateTreeError(error);
  }

  return getCategoryTree(db, projectId);
}

function resolveNode(
  db: DatabaseSync,
  projectId: string,
  nodeId: string,
): { id: string; name: string; kind: CategoryTreeNodeKind } {
  const code = db
    .prepare('SELECT id, name FROM codes WHERE id = ? AND project_id = ?')
    .get(nodeId, projectId) as { id?: string; name?: string } | undefined;
  if (code?.id) {
    return { id: String(code.id), name: String(code.name), kind: 'code' };
  }
  const category = db
    .prepare(
      'SELECT id, name, level FROM categories WHERE id = ? AND project_id = ?',
    )
    .get(nodeId, projectId) as
    | { id?: string; name?: string; level?: number }
    | undefined;
  if (category?.id) {
    return {
      id: String(category.id),
      name: String(category.name),
      kind: Number(category.level) === 1 ? 'category' : 'subcategory',
    };
  }
  throw new UserFacingError(
    'Nó da árvore não encontrado neste projeto. Atualize a árvore e tente novamente.',
  );
}

function evidenceQuery(
  db: DatabaseSync,
  projectId: string,
  kind: CategoryTreeNodeKind,
  nodeId: string,
): EvidenceRow[] {
  const base = `
    SELECT ru.id AS registration_unit_id, c.id AS code_id,
           c.name AS code_name, m.id AS material_id,
           m.external_code AS material_external_code,
           m.title AS material_title, cu.id AS context_unit_id,
           cu.sequence_num, cu.excerpt_text AS context_unit_excerpt,
           cu.speaker_turn_note, ru.start_offset, ru.end_offset,
           ru.verbatim_text, uc.validated_at
    FROM unit_codes uc
    JOIN registration_units ru ON ru.id = uc.registration_unit_id
    JOIN codes c ON c.id = uc.code_id
    JOIN context_units cu ON cu.id = ru.context_unit_id
    JOIN research_materials m ON m.id = ru.research_material_id
    WHERE c.project_id = ? AND ru.review_status = 'validada'`;

  const order = `
    ORDER BY m.external_code ASC, cu.sequence_num ASC,
             ru.start_offset ASC, c.name ASC`;

  if (kind === 'code') {
    return db
      .prepare(`${base} AND uc.code_id = ?${order}`)
      .all(projectId, nodeId) as unknown as EvidenceRow[];
  }
  if (kind === 'subcategory') {
    return db
      .prepare(`${base} AND c.category_id = ?${order}`)
      .all(projectId, nodeId) as unknown as EvidenceRow[];
  }
  return db
    .prepare(
      `${base} AND (c.category_id = ? OR c.category_id IN (
         SELECT sub.id FROM categories sub
         WHERE sub.parent_id = ? AND sub.level = 2
       ))${order}`,
    )
    .all(projectId, nodeId, nodeId) as unknown as EvidenceRow[];
}

/**
 * Lista os trechos validados que sustentam qualquer nó, com o texto literal, a
 * Unidade de Contexto de origem, o Material de Pesquisa e as posições para
 * abrir o grifo correspondente.
 */
export function getCategoryNodeEvidence(
  db: DatabaseSync,
  projectId: string,
  nodeId: string,
): CategoryNodeDetailView {
  const node = resolveNode(db, projectId, nodeId);
  const rows = evidenceQuery(db, projectId, node.kind, node.id);
  const evidence: CategoryEvidenceView[] = rows.map((row) => ({
    registrationUnitId: String(row.registration_unit_id),
    codeId: String(row.code_id),
    codeName: String(row.code_name),
    materialId: String(row.material_id),
    materialExternalCode: String(row.material_external_code),
    materialTitle: String(row.material_title),
    contextUnitId: String(row.context_unit_id),
    contextUnitDisplayId: displayContextUnitId(Number(row.sequence_num)),
    contextUnitExcerpt: String(row.context_unit_excerpt),
    speakerTurnNote: String(row.speaker_turn_note),
    startOffset: Number(row.start_offset),
    endOffset: Number(row.end_offset),
    verbatimText: String(row.verbatim_text),
    validatedAt: String(row.validated_at),
  }));

  return {
    nodeId: node.id,
    kind: node.kind,
    name: node.name,
    validatedCount: new Set(
      evidence.map((entry) => entry.registrationUnitId),
    ).size,
    evidence,
  };
}
