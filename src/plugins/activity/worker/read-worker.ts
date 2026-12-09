/**
 * The activity read worker: a Bun Worker that runs the heavy read jobs on its
 * own thread and its own SQLite connection, so a 2 second scan never stalls the
 * Discord gateway or `Bun.serve` on the main thread.
 *
 * Started by `pool.ts` with `new Worker(new URL("./read-worker.ts", import.meta.url))`.
 * On load it imports the query modules, which open this thread's connection
 * through `src/db/index.ts` (same file, same pragmas; `initDb()` and the
 * migrations never run here), switches that connection to read-only, and posts
 * `ready`. Then it answers one `job` message at a time with one `result`.
 *
 * Each job runs inside one read transaction, so all its statements, and the
 * exclusion list it reports, see the same committed state of the database, as
 * an inline call on the single main thread would. See docs/activity/workers.md.
 *
 * @packageDocumentation
 */
import { sqlite } from "../../../db/index.ts";
import { isReadJobName, runReadJob } from "./jobs.ts";
import type { ReadOutcome } from "./jobs.ts";
import { serialiseError } from "./protocol.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";
import { enforceReadOnly } from "./read-only.ts";

declare var self: Worker;

/** Whether this thread's connection refuses writes; sent with `ready`. */
const queryOnly = enforceReadOnly(sqlite);

/** Post a message to the main thread. */
function send(message: FromWorker): void {
  self.postMessage(message);
}

/**
 * Run `work` inside one read transaction and end it, whatever happens.
 *
 * @param work - The job.
 * @returns What `work` returns.
 */
function inSnapshot<T>(work: () => T): T {
  sqlite.exec("BEGIN;");
  try {
    const value = work();
    sqlite.exec("COMMIT;");
    return value;
  } catch (error) {
    try {
      sqlite.exec("ROLLBACK;");
    } catch {
      // The transaction is already gone; the job's own error is what matters.
    }
    throw error;
  }
}

/** One job in, one `result` out; errors (a bad job name, a failing query) become an error result. */
self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message?.type !== "job") return;
  const started = performance.now();
  try {
    if (!isReadJobName(message.name)) throw new Error(`unknown read job: ${String(message.name)}`);
    const outcome: ReadOutcome<unknown> = inSnapshot(() => runReadJob(message.name, message.args as never));
    send({ type: "result", id: message.id, ok: true, value: outcome.value, exclusions: outcome.exclusions, ms: performance.now() - started });
  } catch (error) {
    send({ type: "result", id: message.id, ok: false, error: serialiseError(error), ms: performance.now() - started });
  }
};

send({ type: "ready", queryOnly });
