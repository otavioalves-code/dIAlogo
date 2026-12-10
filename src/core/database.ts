import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL } from './schema';
import { UserFacingError } from './errors';
import type { StorageDiagnostics } from './types';

export interface OpenDatabaseOptions {
  /** `true` cria/atualiza o esquema; `false` exige que já seja um projeto dIAlogo. */
  createSchema: boolean;
}

function isNotADatabaseError(error: unknown): boolean {
  return (
    error instanceof Error && /not a database|file is encrypted/i.test(error.message)
  );
}

function ensureGenerationRunBatchCount(db: DatabaseSync): void {
  const hasTable = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'generation_runs'",
    )
    .get();
  if (!hasTable) {
    return;
  }
  const columns = db
    .prepare('PRAGMA table_info(generation_runs)')
    .all() as Array<{ name: string }>;
  if (columns.some((column) => column.name === 'batch_count')) {
    return;
  }
  db.exec(
    `ALTER TABLE generation_runs
     ADD COLUMN batch_count INTEGER NOT NULL DEFAULT 0 CHECK (batch_count >= 0);`,
  );
  db.exec(
    `UPDATE generation_runs
     SET batch_count = CASE
       WHEN contexts_analyzed > 0 THEN
         (contexts_analyzed + batch_size - 1) / batch_size
       ELSE 0
     END;`,
  );
}

/**
 * Abre (ou cria) o arquivo `.dialogo.sqlite` aplicando as diretivas obrigatórias
 * e o esquema `STRICT` completo.
 */
export function openDatabase(
  filePath: string,
  options: OpenDatabaseOptions,
): DatabaseSync {
  const db = new DatabaseSync(filePath);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    if (!options.createSchema) {
      const hasProjectTable = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'projects'",
        )
        .get();
      if (!hasProjectTable) {
        throw new UserFacingError(
          'Este arquivo não é um projeto dIAlogo. Escolha um arquivo .dialogo.sqlite criado pelo aplicativo.',
        );
      }
    }
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    ensureGenerationRunBatchCount(db);
    db.exec(SCHEMA_SQL);
    return db;
  } catch (error) {
    db.close();
    if (isNotADatabaseError(error)) {
      throw new UserFacingError(
        'Este arquivo não é um banco de dados dIAlogo válido. Escolha um arquivo .dialogo.sqlite criado pelo aplicativo.',
      );
    }
    throw error;
  }
}

export function readStorageDiagnostics(db: DatabaseSync): StorageDiagnostics {
  const foreignKeys = db.prepare('PRAGMA foreign_keys').get() as
    | { foreign_keys?: number }
    | undefined;
  const journalMode = db.prepare('PRAGMA journal_mode').get() as
    | { journal_mode?: string }
    | undefined;
  const synchronous = db.prepare('PRAGMA synchronous').get() as
    | { synchronous?: number }
    | undefined;
  const strictRows = db
    .prepare(
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND strict = 1 ORDER BY name",
    )
    .all() as Array<{ name: string }>;

  return {
    foreignKeys: Number(foreignKeys?.foreign_keys ?? 0),
    journalMode: String(journalMode?.journal_mode ?? ''),
    synchronous: Number(synchronous?.synchronous ?? -1),
    strictTables: strictRows.map((row) => row.name),
  };
}

export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // A transação já pode ter sido encerrada pelo SQLite.
    }
    throw error;
  }
}
