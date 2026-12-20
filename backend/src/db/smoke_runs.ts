// Persisted smoke test runs (issue #211): every runSmokeTest result is stored
// so the Model Copilot can re-read a past run's error output (the read-only
// smoke_test_results tool) instead of asking the user to run the runner and
// paste the error. Retention is bounded: the newest SMOKE_RUNS_KEEP_PER_MODEL
// rows per model survive; older ones are pruned on insert.
import { getDb } from "./database.ts";

export interface SmokeRunInput {
  model_id: string;
  status: string;
  exit_code: number | null;
  duration_ms: number;
  timeout_seconds: number;
  output_written: boolean;
  error_tail: string | null;
  note: string | null;
}

export interface SmokeRun extends SmokeRunInput {
  id: string;
  created_at: string;
}

/** Runs kept per model; older rows are pruned on insert. */
export const SMOKE_RUNS_KEEP_PER_MODEL = 10;

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

export function createSmokeRun(input: SmokeRunInput): SmokeRun {
  const db = getDb();
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO smoke_test_runs
       (id, model_id, status, exit_code, duration_ms, timeout_seconds,
        output_written, error_tail, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.model_id,
    input.status,
    input.exit_code,
    input.duration_ms,
    input.timeout_seconds,
    input.output_written ? 1 : 0,
    input.error_tail,
    input.note,
    createdAt,
  );
  // Bounded retention: keep only this model's newest rows. created_at sorts
  // correctly as ISO-8601; rowid breaks ties within the same millisecond.
  db.prepare(
    `DELETE FROM smoke_test_runs
      WHERE model_id = ?
        AND id NOT IN (
          SELECT id FROM smoke_test_runs
           WHERE model_id = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?
        )`,
  ).run(input.model_id, input.model_id, SMOKE_RUNS_KEEP_PER_MODEL);
  return { ...input, id, created_at: createdAt };
}

function rowToSmokeRun(row: Record<string, unknown>): SmokeRun {
  return {
    id: row.id as string,
    model_id: row.model_id as string,
    status: row.status as string,
    exit_code: row.exit_code === null ? null : Number(row.exit_code),
    duration_ms: Number(row.duration_ms),
    timeout_seconds: Number(row.timeout_seconds),
    output_written: row.output_written === 1,
    error_tail: asNullableString(row.error_tail),
    note: asNullableString(row.note),
    created_at: row.created_at as string,
  };
}

/** A model's most recent smoke test runs, newest first. */
export function listSmokeRuns(modelId: string, limit: number): SmokeRun[] {
  const db = getDb();
  const rows = db.prepare(
    `SELECT * FROM smoke_test_runs WHERE model_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT ?`,
  ).all(modelId, limit) as Record<string, unknown>[];
  return rows.map(rowToSmokeRun);
}
