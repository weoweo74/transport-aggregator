import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'

const folder = new URL('../migrations/', import.meta.url)

// Real SQLite behind the small part of the D1 interface the Worker uses.
export function database(seed) {
  const db = new DatabaseSync(':memory:')
  for (const m of readdirSync(folder).sort()) db.exec(readFileSync(new URL(m, folder), 'utf8'))
  for (const s of [seed].flat()) db.exec(s)
  const prepare = (sql, args = []) => ({ bind: (...a) => prepare(sql, a), all: () => ({ results: db.prepare(sql).all(...args) }) })
  return { exec: (sql) => db.exec(sql), prepare, batch: async (list) => list.map((s) => s.all()) }
}
