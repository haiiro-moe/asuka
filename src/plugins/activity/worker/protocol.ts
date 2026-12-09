/**
 * The messages between the main thread and the activity read worker.
 *
 * Every message is structured-cloned, so it holds plain data only. A job goes
 * in with an id; exactly one `result` with that id comes back. See
 * docs/activity/workers.md.
 *
 * @packageDocumentation
 */
import type { ReadJobName } from "./jobs.ts";

/** Main thread to worker: run one job. */
export interface JobMessage {
  type: "job";
  /** Unique per pool; the result carries it back. */
  id: number;
  /** Which job. */
  name: ReadJobName;
  /** The job's arguments (`ReadJobArgs<name>`). */
  args: unknown;
}

/** Worker to main thread: the worker has loaded and opened its connection. */
export interface ReadyMessage {
  type: "ready";
  /**
   * Whether the worker's connection refuses writes (`PRAGMA query_only` reads
   * back as 1). The pool never uses a worker that reports false.
   */
  queryOnly: boolean;
}

/** An error, flattened so it survives the structured clone. */
export interface SerialisedError {
  /** `error.name`, e.g. `SQLiteError`. */
  name: string;
  /** `error.message`. */
  message: string;
  /** `error.stack` from the worker, when there was one. */
  stack?: string;
}

/** Worker to main thread: the job finished. */
export type ResultMessage =
  | {
      type: "result";
      /** The job's id. */
      id: number;
      ok: true;
      /** The job's result. */
      value: unknown;
      /** The exclusion signature the job ran under. */
      exclusions: string;
      /** How long the job took in the worker, in milliseconds. */
      ms: number;
    }
  | {
      type: "result";
      /** The job's id. */
      id: number;
      ok: false;
      /** Why it failed. */
      error: SerialisedError;
      /** How long the job ran before it failed, in milliseconds. */
      ms: number;
    };

/** Anything the main thread sends. */
export type ToWorker = JobMessage;

/** Anything the worker sends. */
export type FromWorker = ReadyMessage | ResultMessage;

/**
 * Flatten an error for a message.
 *
 * @param error - Anything thrown.
 * @returns Its name, message and stack; a non-Error becomes `Error` with its string form.
 */
export function serialiseError(error: unknown): SerialisedError {
  if (error instanceof Error) return { name: error.name, message: error.message, stack: error.stack };
  return { name: "Error", message: String(error) };
}

/**
 * Rebuild an error that came from the worker, so a route sees the same kind of
 * failure as an inline call (the dispatcher answers 500).
 *
 * @param error - The flattened error.
 * @returns An `Error` with the worker's name, message and stack.
 */
export function deserialiseError(error: SerialisedError): Error {
  const rebuilt = new Error(error.message);
  rebuilt.name = error.name;
  if (error.stack) rebuilt.stack = error.stack;
  return rebuilt;
}
