-- 0033: Persisted smoke test runs (issue #211)
--
-- The Model Copilot's run_smoke_test tool returns each run's error tail
-- inline, but that result is ephemeral: it is lost once it falls out of the
-- agent's 32-message history window, and gone entirely when a conversation is
-- resumed from its log. The copilot had no way to re-read a past smoke run's
-- error output, so it fell back to asking the user to run the runner by hand
-- and paste the error text.
--
-- Every runSmokeTest result is now recorded here (best-effort — a failed
-- record write never fails the smoke test itself), and the read-only
-- smoke_test_results copilot tool reads them back. Bounded: on each insert the
-- newest 10 rows per model are kept, so the table cannot grow without limit.
CREATE TABLE IF NOT EXISTS smoke_test_runs (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL,
  status TEXT NOT NULL,
  exit_code INTEGER,
  duration_ms INTEGER NOT NULL,
  timeout_seconds INTEGER NOT NULL,
  output_written INTEGER NOT NULL,
  error_tail TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_smoke_runs_model
  ON smoke_test_runs(model_id, created_at);