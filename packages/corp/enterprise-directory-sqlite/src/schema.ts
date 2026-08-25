/** SQLite ownership and schema setup for the corporate directory. @module @deepseek-ai/dsh-enterprise-directory-sqlite/schema */

import { open, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Current corporate-directory physical schema version. */
export const ENTERPRISE_DIRECTORY_SCHEMA_VERSION = 5
/** Application id reserved for corporate-directory SQLite databases. */
export const ENTERPRISE_DIRECTORY_APPLICATION_ID = 0x44534845

/** Durable SQLite journal modes accepted by the provider. */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'

async function createDatabaseFile(path: string): Promise<void> {
  try {
    const handle = await open(path, 'wx', 0o600)
    await handle.close()
  } catch (error) {
    /* v8 ignore next 2 -- a non-EEXIST exclusive-create failure requires an external filesystem or permission fault. */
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
    /* v8 ignore else -- every failure in this try occurs before the successful COMMIT clears began. */
    if (began) {
      try {
        db.exec('ROLLBACK')
      /* v8 ignore start -- rollback failure requires a second SQLite or storage fault while preserving the first failure. */
      } catch {
        // Preserve the actionable schema-ownership failure.
      }
      /* v8 ignore stop */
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
    CREATE TABLE employee_profiles (
      employee_id          TEXT PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
      display_name         TEXT,
      email                TEXT,
      department_id        TEXT,
      department_name      TEXT,
      department_path_json TEXT NOT NULL CHECK (json_valid(department_path_json) AND json_type(department_path_json) = 'array'),
      source_provider_id   TEXT NOT NULL,
      synced_at            INTEGER NOT NULL,
      CHECK ((department_id IS NULL) = (department_name IS NULL))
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
      extension_revision_id TEXT REFERENCES employee_extension_revisions(id),
      status                TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
      created_at            INTEGER NOT NULL,
      updated_at            INTEGER NOT NULL,
      UNIQUE (employee_id, profile_id)
    ) STRICT;
    CREATE TABLE employee_extension_revisions (
      id                    TEXT PRIMARY KEY,
      employee_assistant_id TEXT NOT NULL REFERENCES employee_assistants(id),
      employee_id           TEXT NOT NULL REFERENCES employees(id),
      parent_revision_id    TEXT REFERENCES employee_extension_revisions(id),
      created_at            INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE employee_extension_installations (
      revision_id TEXT NOT NULL REFERENCES employee_extension_revisions(id),
      install_id  TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK (kind IN ('mcp', 'skill')),
      catalog_id  TEXT NOT NULL,
      name        TEXT NOT NULL,
      version     TEXT NOT NULL,
      config_json TEXT NOT NULL CHECK (json_valid(config_json) AND json_type(config_json) = 'object'),
      ordinal     INTEGER NOT NULL CHECK (ordinal >= 0),
      PRIMARY KEY (revision_id, install_id),
      UNIQUE (revision_id, kind, catalog_id),
      UNIQUE (revision_id, ordinal)
    ) STRICT;
    CREATE TABLE channel_account_owners (
      channel_id         TEXT NOT NULL,
      channel_account_id TEXT NOT NULL,
      employee_id        TEXT NOT NULL REFERENCES employees(id),
      created_at         INTEGER NOT NULL,
      PRIMARY KEY (channel_id, channel_account_id)
    ) STRICT;
    CREATE TABLE employee_channel_accounts (
      channel_id          TEXT NOT NULL,
      employee_id         TEXT NOT NULL REFERENCES employees(id),
      channel_account_id  TEXT NOT NULL,
      credential_ref      TEXT NOT NULL UNIQUE,
      state               TEXT NOT NULL CHECK (state IN ('pending', 'active')),
      identity_provider_id TEXT,
      identity_subject_id TEXT,
      created_at           INTEGER NOT NULL,
      updated_at           INTEGER NOT NULL,
      PRIMARY KEY (channel_id, employee_id),
      UNIQUE (channel_id, channel_account_id),
      CHECK (
        (state = 'pending' AND identity_provider_id IS NULL AND identity_subject_id IS NULL)
        OR (state = 'active' AND identity_provider_id IS NOT NULL AND identity_subject_id IS NOT NULL)
      )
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
    CREATE TABLE channel_conversation_bindings (
      channel_id              TEXT NOT NULL,
      channel_account_id      TEXT NOT NULL,
      channel_conversation_id TEXT NOT NULL,
      reservation_id          TEXT NOT NULL UNIQUE,
      state                   TEXT NOT NULL CHECK (state IN ('provisioning', 'active')),
      employee_assistant_id   TEXT NOT NULL REFERENCES employee_assistants(id),
      employee_id             TEXT NOT NULL REFERENCES employees(id),
      session_id              TEXT NOT NULL UNIQUE REFERENCES session_ownership(session_id) ON DELETE CASCADE,
      created_at              INTEGER NOT NULL,
      activated_at            INTEGER,
      PRIMARY KEY (channel_id, channel_account_id, channel_conversation_id)
    ) STRICT;
    CREATE TABLE inbound_receipts (
      channel_id         TEXT NOT NULL,
      channel_account_id TEXT NOT NULL,
      inbound_message_id TEXT NOT NULL,
      sender_subject_id  TEXT NOT NULL,
      prompt_text        TEXT NOT NULL,
      state              TEXT NOT NULL CHECK (state IN ('accepted', 'processing', 'completed', 'failed', 'replied')),
      employee_id        TEXT REFERENCES employees(id),
      session_id         TEXT REFERENCES session_ownership(session_id),
      user_message_id    TEXT,
      reply_text         TEXT,
      failure_code       TEXT,
      created_at         INTEGER NOT NULL,
      updated_at         INTEGER NOT NULL,
      PRIMARY KEY (channel_id, channel_account_id, inbound_message_id),
      CHECK (
        (state = 'accepted' AND employee_id IS NULL AND session_id IS NULL AND user_message_id IS NULL AND reply_text IS NULL AND failure_code IS NULL)
        OR (state = 'processing' AND employee_id IS NOT NULL AND session_id IS NOT NULL AND user_message_id IS NOT NULL AND reply_text IS NULL AND failure_code IS NULL)
        OR (state = 'completed' AND employee_id IS NOT NULL AND session_id IS NOT NULL AND user_message_id IS NOT NULL AND reply_text IS NOT NULL AND failure_code IS NULL)
        OR (state = 'failed' AND reply_text IS NOT NULL AND failure_code IS NOT NULL)
        OR (state = 'replied' AND reply_text IS NOT NULL)
      )
    ) STRICT;
    CREATE INDEX inbound_receipts_pending
      ON inbound_receipts (channel_id, channel_account_id, created_at)
      WHERE state != 'replied';
  `)
  db.exec(`PRAGMA application_id = ${ENTERPRISE_DIRECTORY_APPLICATION_ID}`)
  db.exec(`PRAGMA user_version = ${ENTERPRISE_DIRECTORY_SCHEMA_VERSION}`)
}
