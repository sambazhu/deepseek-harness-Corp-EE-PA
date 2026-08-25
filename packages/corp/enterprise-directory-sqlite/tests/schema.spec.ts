import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  ENTERPRISE_DIRECTORY_APPLICATION_ID,
  ENTERPRISE_DIRECTORY_SCHEMA_VERSION,
} from '@deepseek-ai/dsh-enterprise-directory-sqlite'
import { openDirectoryDatabase } from '../src/schema.ts'

const temporaryDirectories: string[] = []

async function temporaryDatabase(name: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-enterprise-directory-'))
  temporaryDirectories.push(directory)
  return join(directory, name)
}

function seed(path: string, sql: string): void {
  const db = new DatabaseSync(path)
  db.exec(sql)
  db.close()
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(async path => rm(path, { recursive: true, force: true })))
})

describe('SQLite enterprise directory schema', () => {
  it('creates a private file and reopens its claimed schema', async () => {
    const path = await temporaryDatabase('nested/directory.sqlite')
    const first = await openDirectoryDatabase(path, 'wal')
    expect(first.prepare('PRAGMA application_id').get()).toEqual({ application_id: ENTERPRISE_DIRECTORY_APPLICATION_ID })
    expect(first.prepare('PRAGMA user_version').get()).toEqual({ user_version: ENTERPRISE_DIRECTORY_SCHEMA_VERSION })
    expect(first.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
    first.close()
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect((await readFile(path)).length).toBeGreaterThan(0)

    const second = await openDirectoryDatabase(path, 'delete')
    expect(second.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'delete' })
    second.close()
  })

  it('rejects non-empty databases without an owned version and application id', async () => {
    const path = await temporaryDatabase('unversioned.sqlite')
    seed(path, 'CREATE TABLE foreign_table (id INTEGER)')
    await expect(openDirectoryDatabase(path, 'wal')).rejects.toThrow(/unversioned schema or application identity/)
  })

  it('rejects incompatible schema versions', async () => {
    const path = await temporaryDatabase('future.sqlite')
    seed(path, `PRAGMA application_id = ${ENTERPRISE_DIRECTORY_APPLICATION_ID}; PRAGMA user_version = 99`)
    await expect(openDirectoryDatabase(path, 'truncate')).rejects.toThrow(/schema version 99, incompatible/)
  })

  it('rejects the pre-profile schema instead of migrating it silently', async () => {
    const path = await temporaryDatabase('version-3.sqlite')
    seed(path, `PRAGMA application_id = ${ENTERPRISE_DIRECTORY_APPLICATION_ID}; PRAGMA user_version = 3`)
    await expect(openDirectoryDatabase(path, 'wal')).rejects.toThrow(
      `schema version 3, incompatible with this build (${String(ENTERPRISE_DIRECTORY_SCHEMA_VERSION)})`,
    )
  })

  it('rejects an incompatible application identity', async () => {
    const path = await temporaryDatabase('foreign.sqlite')
    seed(path, `PRAGMA application_id = 42; PRAGMA user_version = ${ENTERPRISE_DIRECTORY_SCHEMA_VERSION}`)
    await expect(openDirectoryDatabase(path, 'persist')).rejects.toThrow(new RegExp(`application id 42, expected ${ENTERPRISE_DIRECTORY_APPLICATION_ID}`, 'u'))
  })
})
