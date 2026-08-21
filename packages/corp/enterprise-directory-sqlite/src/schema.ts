/** SQLite ownership and schema setup for the corporate directory. @module @deepseek-ai/dsh-enterprise-directory-sqlite/schema */

import { open, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Current corporate-directory physical schema version. */
export const ENTERPRISE_DIRECTORY_SCHEMA_VERSION = 1
/** Application id reserved for corporate-directory SQLite databases. */
export const ENTERPRISE_DIRECTORY_APPLICATION_ID = 0x44534845

/** Durable SQLite journal modes accepted by the provider. */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'

async function createDatabaseFile(path: string): Promise<void> {
  try {
    const handle = await open(path, 'wx', 0o600)
    await handle.close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/**
 * Open, claim, and validate a corporate-directory database.
 * @param path - SQLite database path or `:memory:`.
 * @param journalMode - validated durable journal mode.
 * @returns the configured database connection.
 */
export async function openDirectoryDatabase(path: string, journalMode: JournalMode): Promise<DatabaseSync> {
  const actual = path === ':memory:' ? path : resolve(path)
  if (actual !== ':memory:') {
    await mkdir(dirname(actual), { recursive: true, mode: 0o700 })
    await createDatabaseFile(actual)
  }
  const db = new DatabaseSync(actual)
  try {
    configure(db, actual, journalMode)
    return db
  } catch (error: unknown) {
    db.close()
    throw error
  }
}

function configure(db: DatabaseSync, path: string, journalMode: JournalMode): void {
  db.exec('PRAGMA trusted_schema = OFF')
  db.exec('PRAGMA mmap_size = 0')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA synchronous = FULL')
  db.exec(`PRAGMA journal_mode = ${journalMode.toUpperCase()}`)
  db.exec('BEGIN IMMEDIATE')
  let began = true
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
    const { application_id: applicationId } = db.prepare('PRAGMA application_id').get() as { application_id: number }
    const { count } = db.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get() as { count: number }
    if (version === 0 && (applicationId !== 0 || count !== 0)) {
      throw new Error(`enterprise directory database at "${path}" has an unversioned schema or application identity`)
    }
    if (version !== 0 && version !== ENTERPRISE_DIRECTORY_SCHEMA_VERSION) {
      throw new Error(`enterprise directory database at "${path}" has schema version ${version}, incompatible with this build (${ENTERPRISE_DIRECTORY_SCHEMA_VERSION})`)
    }
    if (version !== 0 && applicationId !== ENTERPRISE_DIRECTORY_APPLICATION_ID) {
      throw new Error(`enterprise directory database at "${path}" has application id ${applicationId}, expected ${ENTERPRISE_DIRECTORY_APPLICATION_ID}`)
    }
    if (version === 0) initialize(db)
    db.exec('COMMIT')
    began = false
  } catch (error: unknown) {
    if (began) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // Preserve the actionable schema-ownership failure.
      }
    }
    throw error
  }
}

function initialize(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE employees (
      id           TEXT PRIMARY KEY,
      status       TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
      display_name TEXT,
      roles_json   TEXT NOT NULL CHECK (json_valid(roles_json)),
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE identity_bindings (
      provider_id TEXT NOT NULL,
      subject_id  TEXT NOT NULL,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      created_at  INTEGER NOT NULL,
      PRIMARY KEY (provider_id, subject_id)
    ) STRICT;
    CREATE TABLE assistant_profiles (
      id              TEXT PRIMARY KEY,
      display_name    TEXT NOT NULL,
      agent_preset    TEXT NOT NULL,
      model_policy_id TEXT NOT NULL,
      status          TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE employee_assistants (
      id                    TEXT PRIMARY KEY,
      employee_id           TEXT NOT NULL REFERENCES employees(id),
      profile_id            TEXT NOT NULL REFERENCES assistant_profiles(id),
      workspace             TEXT NOT NULL,
      extension_revision_id TEXT,
      status                TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
      created_at            INTEGER NOT NULL,
      updated_at            INTEGER NOT NULL,
      UNIQUE (employee_id, profile_id)
    ) STRICT;
    CREATE TABLE session_ownership (
      session_id             TEXT PRIMARY KEY,
      reservation_id         TEXT NOT NULL UNIQUE,
      state                  TEXT NOT NULL CHECK (state IN ('provisioning', 'active')),
      employee_assistant_id  TEXT NOT NULL REFERENCES employee_assistants(id),
      employee_id            TEXT NOT NULL REFERENCES employees(id),
      channel_id             TEXT NOT NULL,
      workspace              TEXT NOT NULL,
      agent_preset           TEXT NOT NULL,
      model_policy_id        TEXT NOT NULL,
      extension_revision_id  TEXT,
      created_at             INTEGER NOT NULL,
      activated_at           INTEGER
    ) STRICT;
    CREATE INDEX session_ownership_employee_created
      ON session_ownership (employee_id, created_at DESC)
      WHERE state = 'active';
  `)
  db.exec(`PRAGMA application_id = ${ENTERPRISE_DIRECTORY_APPLICATION_ID}`)
  db.exec(`PRAGMA user_version = ${ENTERPRISE_DIRECTORY_SCHEMA_VERSION}`)
}
