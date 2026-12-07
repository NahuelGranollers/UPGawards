// Usa better-sqlite3 si está compilado; si no, el SQLite integrado de Node (>=22.13), sin compilar nada.
function loadDriver() {
  if (!process.env.FORCE_NODE_SQLITE) {
    try {
      const Database = require('better-sqlite3');
      return (file) => new Database(file);
    } catch (e) { /* cae al driver integrado */ }
  }
  const { DatabaseSync } = require('node:sqlite');
  return (file) => {
    const d = new DatabaseSync(file);
    d.pragma = (p) => d.exec(`PRAGMA ${p}`);
    d.transaction = (fn) => (...args) => {
      d.exec('BEGIN');
      try { const r = fn(...args); d.exec('COMMIT'); return r; } catch (err) { d.exec('ROLLBACK'); throw err; }
    };
    return d;
  };
}
const path = require('path');
const fs = require('fs');

// Migraciones versionadas: para cambiar el esquema en el futuro, AÑADE una entrada
// nueva al final del array (nunca edites las anteriores).
const MIGRATIONS = [
  `
  CREATE TABLE editions (
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed')),
    is_current INTEGER NOT NULL DEFAULT 0,
    require_code INTEGER NOT NULL DEFAULT 1,
    results_public INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE categories (
    id INTEGER PRIMARY KEY,
    edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '🏆',
    position INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    winner_name TEXT
  );
  CREATE TABLE nominees (
    id INTEGER PRIMARY KEY,
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    photo_url TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE voters (
    id INTEGER PRIMARY KEY,
    edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    voter_key TEXT NOT NULL,
    label TEXT,
    kind TEXT NOT NULL DEFAULT 'code' CHECK (kind IN ('code','token')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (edition_id, voter_key)
  );
  CREATE TABLE ballots (
    id INTEGER PRIMARY KEY,
    edition_id INTEGER NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    voter_id INTEGER NOT NULL REFERENCES voters(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (voter_id)
  );
  CREATE TABLE votes (
    ballot_id INTEGER NOT NULL REFERENCES ballots(id) ON DELETE CASCADE,
    category_id INTEGER NOT NULL REFERENCES categories(id),
    nominee_id INTEGER NOT NULL REFERENCES nominees(id),
    PRIMARY KEY (ballot_id, category_id)
  );
  CREATE INDEX idx_votes_nominee ON votes(nominee_id);
  CREATE INDEX idx_categories_edition ON categories(edition_id, position);
  CREATE INDEX idx_nominees_category ON nominees(category_id, position);
  `,
];

function openDb(file = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'upg.sqlite')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = loadDriver()(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get();
  let v = row ? row.version : 0;
  if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
  for (; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.prepare('UPDATE schema_version SET version = ?').run(v + 1);
    })();
  }
  return db;
}

module.exports = { openDb };
