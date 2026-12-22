-- 0036: let the schema own the two delete paths the explicit cleanups
-- hand-maintain (issue #231, deferred from #230).
--
-- The driver has always opened connections with foreign_keys=1 (measured),
-- yet the two child tables below did not delegate their delete integrity
-- to the schema:
--
--   llm_messages.conversation_id — FK without ON DELETE CASCADE (0025):
--     deleteConversation() had to delete the message rows first, or the
--     conversation delete failed with FOREIGN KEY constraint failed.
--   task_type_defaults.model_id — no FK at all (0032):
--     deleteModel()'s explicit DELETE was the only thing keeping the rows
--     from dangling when a model was removed.
--
-- Both now declare ON DELETE CASCADE — the shape 0020 already uses for
-- model_benchmarks.model_id, whose cascade fires under the same enforced
-- FKs. The explicit child deletes are removed with this change; the schema
-- carries them.
--
-- SQLite cannot add an FK constraint in place, so both tables are rebuilt
-- the 0031 way: CREATE new -> INSERT -> DROP old -> RENAME. The migration
-- runner wraps every file in PRAGMA foreign_keys=OFF (see migrate.ts);
-- note that neither table here has child tables, so there is no 0031-style
-- cascade hazard in the DROPs.
--
-- Order matters: the rebuild copies FIRST and the orphan sweep runs AFTER
-- the rename. Copying rows the new constraints would reject is safe inside
-- the runner's FK-off window (no FK check runs while foreign_keys=OFF),
-- and copying first keeps the AUTOINCREMENT high-water mark: the rebuilt
-- table seeds its sqlite_sequence from the copied rows' max id (measured —
-- SQLite 3.46.0 carries the sequence across DROP/RENAME), so sweeping
-- before the rebuild would burn the swept rows' ids back into circulation.
--
-- Why the sweep rather than failing on the offending rows: llm_messages
-- orphans cannot exist in a real database — the FK has been enforced since
-- 0025 — so that sweep is purely defensive. task_type_defaults orphans
-- could only exist if a model row was removed outside deleteModel(); they
-- are dead weight regardless, since model resolution validates candidates
-- and skips the ones whose model is gone. Failing the migration instead of
-- sweeping would take the whole server down at startup over rows no code
-- path can read.
CREATE TABLE llm_messages_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL
    REFERENCES llm_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'event')),
  content TEXT NOT NULL DEFAULT '',
  synthetic INTEGER NOT NULL DEFAULT 0,
  steps_json TEXT,
  proposals_json TEXT,
  proposal_id TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO llm_messages_new SELECT * FROM llm_messages;
DROP TABLE llm_messages;
ALTER TABLE llm_messages_new RENAME TO llm_messages;

CREATE INDEX idx_llm_messages_conversation
  ON llm_messages(conversation_id, id);

CREATE TABLE task_type_defaults_new (
  task_type TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL,
  updated_by_user_id INTEGER
);

INSERT INTO task_type_defaults_new SELECT * FROM task_type_defaults;
DROP TABLE task_type_defaults;
ALTER TABLE task_type_defaults_new RENAME TO task_type_defaults;

-- The sweep: rows the rebuilt constraints would have rejected.
DELETE FROM llm_messages
  WHERE conversation_id NOT IN (SELECT id FROM llm_conversations);
DELETE FROM task_type_defaults
  WHERE model_id NOT IN (SELECT id FROM models);
