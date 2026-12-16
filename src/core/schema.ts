/**
 * Esquema SQL `STRICT` do projeto `.dialogo.sqlite`.
 * Fonte: Issue #8 (esquema base) e Issue #2 (invariantes de integridade).
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    research_objective TEXT NOT NULL DEFAULT '',
    methodology_notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE IF NOT EXISTS research_materials (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    external_code TEXT NOT NULL,
    title TEXT NOT NULL,
    content_text TEXT NOT NULL,
    char_length INTEGER NOT NULL CHECK (char_length = length(content_text)),
    content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
    metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
    imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (project_id, external_code)
) STRICT;

CREATE TABLE IF NOT EXISTS generation_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    material_id TEXT NOT NULL REFERENCES research_materials(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    batch_size INTEGER NOT NULL CHECK (batch_size BETWEEN 1 AND 5),
    batch_count INTEGER NOT NULL DEFAULT 0 CHECK (batch_count >= 0),
    status TEXT NOT NULL CHECK (status IN ('em_andamento', 'concluida', 'falhou')),
    contexts_analyzed INTEGER NOT NULL DEFAULT 0 CHECK (contexts_analyzed >= 0),
    suggestions_count INTEGER NOT NULL DEFAULT 0 CHECK (suggestions_count >= 0),
    quarantine_count INTEGER NOT NULL DEFAULT 0 CHECK (quarantine_count >= 0),
    error_message TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    finished_at TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS context_units (
    id TEXT PRIMARY KEY,
    research_material_id TEXT NOT NULL REFERENCES research_materials(id) ON DELETE CASCADE,
    sequence_num INTEGER NOT NULL CHECK (sequence_num >= 1),
    start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
    end_offset INTEGER NOT NULL CHECK (end_offset > start_offset),
    excerpt_text TEXT NOT NULL,
    speaker_turn_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (research_material_id, sequence_num)
) STRICT;

CREATE TABLE IF NOT EXISTS registration_units (
    id TEXT PRIMARY KEY,
    research_material_id TEXT NOT NULL REFERENCES research_materials(id) ON DELETE CASCADE,
    context_unit_id TEXT NOT NULL REFERENCES context_units(id) ON DELETE RESTRICT,
    start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
    end_offset INTEGER NOT NULL CHECK (end_offset > start_offset),
    verbatim_text TEXT NOT NULL,
    created_by TEXT NOT NULL CHECK (created_by IN ('ia', 'pesquisador')),
    review_status TEXT NOT NULL CHECK (review_status IN ('pendente_ia', 'validada', 'rejeitada')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES categories(id) ON DELETE RESTRICT,
    level INTEGER NOT NULL CHECK (level IN (1, 2)),
    name TEXT NOT NULL,
    definition TEXT NOT NULL DEFAULT '',
    origin_type TEXT NOT NULL CHECK (origin_type IN ('indutiva', 'a_priori')),
    color_hex TEXT NOT NULL DEFAULT '#2563EB',
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK ((level = 1 AND parent_id IS NULL) OR (level = 2 AND parent_id IS NOT NULL)),
    UNIQUE (project_id, parent_id, name)
) STRICT;

CREATE TABLE IF NOT EXISTS codes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    origin_type TEXT NOT NULL CHECK (origin_type IN ('indutivo', 'a_priori')),
    color_hex TEXT NOT NULL DEFAULT '#0D9488',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (project_id, name)
) STRICT;

CREATE TABLE IF NOT EXISTS ai_suggestions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    registration_unit_id TEXT NOT NULL REFERENCES registration_units(id) ON DELETE CASCADE,
    proposed_start_offset INTEGER NOT NULL CHECK (proposed_start_offset >= 0),
    proposed_end_offset INTEGER NOT NULL CHECK (proposed_end_offset > proposed_start_offset),
    proposed_verbatim_text TEXT NOT NULL,
    proposed_code_name TEXT NOT NULL,
    proposed_category_name TEXT NOT NULL DEFAULT '',
    proposed_subcategory_name TEXT NOT NULL DEFAULT '',
    justification_text TEXT NOT NULL,
    model_name TEXT NOT NULL DEFAULT '',
    decision_status TEXT NOT NULL DEFAULT 'pendente'
        CHECK (decision_status IN ('pendente', 'aceita', 'editada', 'rejeitada')),
    researcher_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    decided_at TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS unit_codes (
    registration_unit_id TEXT NOT NULL REFERENCES registration_units(id) ON DELETE CASCADE,
    code_id TEXT NOT NULL REFERENCES codes(id) ON DELETE RESTRICT,
    source_suggestion_id TEXT REFERENCES ai_suggestions(id) ON DELETE SET NULL,
    validation_source TEXT NOT NULL CHECK (validation_source IN ('ia_aceita', 'ia_editada', 'manual_pesquisador')),
    validated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (registration_unit_id, code_id)
) STRICT;

CREATE TABLE IF NOT EXISTS quarantined_suggestions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    context_unit_id TEXT NOT NULL REFERENCES context_units(id) ON DELETE CASCADE,
    proposed_payload_json TEXT NOT NULL CHECK (json_valid(proposed_payload_json)),
    retention_reason TEXT NOT NULL,
    generated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    outcome TEXT NOT NULL DEFAULT 'pendente'
        CHECK (outcome IN ('pendente', 'ajustada', 'descartada')),
    resolved_at TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS researcher_decisions_log (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    target_entity_type TEXT NOT NULL CHECK (
        target_entity_type IN ('registration_unit', 'code', 'category', 'ai_suggestion', 'unit_code')
    ),
    target_entity_id TEXT NOT NULL,
    action_type TEXT NOT NULL CHECK (
        action_type IN ('aceitar_sugestao', 'editar_sugestao', 'rejeitar_sugestao', 'criar_manual', 'renomear', 'reagrupar', 'excluir')
    ),
    before_state_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(before_state_json)),
    after_state_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(after_state_json)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TABLE IF NOT EXISTS privacy_blocked_terms (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    term TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (project_id, term)
) STRICT;

CREATE TRIGGER IF NOT EXISTS trg_research_materials_immutable
BEFORE UPDATE OF content_text, content_sha256 ON research_materials
WHEN EXISTS (SELECT 1 FROM context_units WHERE research_material_id = NEW.id)
  OR EXISTS (SELECT 1 FROM registration_units WHERE research_material_id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'material de pesquisa imutavel apos demarcacao de unidades');
END;

CREATE TRIGGER IF NOT EXISTS trg_registration_units_containment_insert
BEFORE INSERT ON registration_units
WHEN NOT EXISTS (
    SELECT 1
    FROM context_units cu
    WHERE cu.id = NEW.context_unit_id
      AND cu.research_material_id = NEW.research_material_id
      AND NEW.start_offset >= cu.start_offset
      AND NEW.end_offset <= cu.end_offset
)
BEGIN
    SELECT RAISE(ABORT, 'unidade de registro fora da unidade de contexto');
END;

CREATE TRIGGER IF NOT EXISTS trg_registration_units_containment_update
BEFORE UPDATE OF start_offset, end_offset, context_unit_id, research_material_id ON registration_units
WHEN NOT EXISTS (
    SELECT 1
    FROM context_units cu
    WHERE cu.id = NEW.context_unit_id
      AND cu.research_material_id = NEW.research_material_id
      AND NEW.start_offset >= cu.start_offset
      AND NEW.end_offset <= cu.end_offset
)
BEGIN
    SELECT RAISE(ABORT, 'unidade de registro fora da unidade de contexto');
END;

CREATE TRIGGER IF NOT EXISTS trg_unit_codes_require_validated
BEFORE INSERT ON unit_codes
WHEN (SELECT review_status FROM registration_units WHERE id = NEW.registration_unit_id) IS NOT 'validada'
BEGIN
    SELECT RAISE(ABORT, 'vinculo com codigo exige unidade de registro validada');
END;

CREATE TRIGGER IF NOT EXISTS trg_categories_parent_level_insert
BEFORE INSERT ON categories
WHEN NEW.level = 2 AND NOT EXISTS (
    SELECT 1 FROM categories parent
    WHERE parent.id = NEW.parent_id
      AND parent.level = 1
      AND parent.project_id = NEW.project_id
)
BEGIN
    SELECT RAISE(ABORT, 'subcategoria exige categoria raiz do mesmo projeto');
END;

CREATE TRIGGER IF NOT EXISTS trg_categories_parent_level_update
BEFORE UPDATE OF parent_id, level, project_id ON categories
WHEN NEW.level = 2 AND NOT EXISTS (
    SELECT 1 FROM categories parent
    WHERE parent.id = NEW.parent_id
      AND parent.level = 1
      AND parent.project_id = NEW.project_id
)
BEGIN
    SELECT RAISE(ABORT, 'subcategoria exige categoria raiz do mesmo projeto');
END;

CREATE TRIGGER IF NOT EXISTS trg_categories_root_unique_insert
BEFORE INSERT ON categories
WHEN NEW.level = 1 AND EXISTS (
    SELECT 1 FROM categories c
    WHERE c.project_id = NEW.project_id
      AND c.parent_id IS NULL
      AND c.name = NEW.name
)
BEGIN
    SELECT RAISE(ABORT, 'categoria raiz duplicada no projeto');
END;

CREATE TRIGGER IF NOT EXISTS trg_categories_root_unique_update
BEFORE UPDATE OF name, parent_id, level, project_id ON categories
WHEN NEW.level = 1 AND EXISTS (
    SELECT 1 FROM categories c
    WHERE c.project_id = NEW.project_id
      AND c.parent_id IS NULL
      AND c.name = NEW.name
      AND c.id <> NEW.id
)
BEGIN
    SELECT RAISE(ABORT, 'categoria raiz duplicada no projeto');
END;
`;
