// Simula la API de D1 sobre el SQLite integrado de Node, solo para los tests locales.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

class Stmt {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params; }
  bind(...p) { return new Stmt(this.db, this.sql, p); }
  async first(col) { const r = this.db.prepare(this.sql).get(...this.params); if (!r) return null; return col ? r[col] : { ...r }; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.params).map((r) => ({ ...r })), success: true }; }
  async run() { const r = this.db.prepare(this.sql).run(...this.params); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } }; }
  _exec() { const s = this.db.prepare(this.sql); return /^\s*(select|with\s[\s\S]*?\bselect)/i.test(this.sql) && !/insert/i.test(this.sql.slice(0, 40)) ? { results: s.all(...this.params).map((r) => ({ ...r })) } : { results: [], meta: { last_row_id: Number(s.run(...this.params).lastInsertRowid) } }; }
}
export class FakeD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try { const out = stmts.map((s) => s._exec()); this.db.exec('COMMIT'); return out; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  exec(sql) { this.db.exec(sql); }
}
