/**
 * The read pool: runs read jobs (`jobs.ts`) in a Bun Worker so the main thread
 * stays free for the Discord gateway and `Bun.serve`, and falls back to running
 * them inline when it has to.
 *
 * - **Pool of {@link READ_POOL_SIZE}** worker(s), started on the first call.
 *   Jobs wait in a queue on the main thread and go to a worker one at a time;
 *   requests from people go before background work (the warm schedule and
 *   stale-while-revalidate refreshes), so a page load waits behind at most one
 *   background job.
 * - **Inline** (on the main thread, as before the worker existed) under
 *   `NODE_ENV=test` (tests use `:memory:`, which a second connection cannot
 *   see), when `ACTIVITY_READ_WORKER=off`, and for {@link READ_WORKER_RETRY_MS}
 *   after the worker failed to start. Every fallback is logged with
 *   `console.warn`.
 * - **Crash:** the job that was running is run inline, and the next call starts
 *   a new worker.
 * - **Timeout:** a call that has not finished {@link READ_CALL_TIMEOUT_MS} after
 *   it was made rejects with {@link ReadTimeoutError} (routes answer 504); if it
 *   was still queued it is dropped. A job that has itself been *running* that
 *   long means the worker is stuck: the worker is terminated (its job rejects
 *   with the same error) and the next job starts a new one. A job that only
 *   waited long in the queue does not cost the worker its life.
 *
 * See docs/activity/workers.md.
 *
 * @packageDocumentation
 */
import { runReadJob } from "./jobs.ts";
import type { ReadJobArgs, ReadJobName, ReadJobResult, ReadOutcome } from "./jobs.ts";
import { deserialiseError } from "./protocol.ts";
import type { FromWorker, ToWorker } from "./protocol.ts";

/** How many read workers run side by side. One: SQLite scans are I/O and cache bound, and production has two CPUs. */
export const READ_POOL_SIZE = 1;

/**
 * How long a call may take, queue wait included, before it rejects with
 * {@link ReadTimeoutError}, in milliseconds. Also how long one job may run in a
 * worker before the worker counts as stuck and is replaced.
 */
export const READ_CALL_TIMEOUT_MS = 60_000;

/** How long a new worker may take to load and report `ready`, in milliseconds. */
export const READ_WORKER_START_TIMEOUT_MS = 20_000;

/** After a failed start, reads run inline for this long before the next start is tried, in milliseconds. */
export const READ_WORKER_RETRY_MS = 60_000;

/** The worker entry. A file URL relative to this module, so it resolves the same from any working directory. */
export const READ_WORKER_URL = new URL("./read-worker.ts", import.meta.url).href;

/** Who is waiting: a person (`request`) or nobody in particular (`background`). Requests run first. */
export type ReadPriority = "request" | "background";

/** A call that did not finish in time. Routes answer it with 504. */
export class ReadTimeoutError extends Error {
  override name = "ReadTimeoutError";

  /**
   * @param job - The job that timed out.
   * @param ms - The limit it ran into, in milliseconds.
   */
  constructor(
    readonly job: string,
    readonly ms: number,
  ) {
    super(`read job ${job} did not finish within ${ms} ms`);
  }
}

/**
 * Whether the environment turns the worker off: `NODE_ENV=test`, or
 * `ACTIVITY_READ_WORKER` set to `off`, `0`, `false` or `no`.
 *
 * @param env - The environment to read. Defaults to `process.env`.
 */
export function readWorkerDisabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.NODE_ENV === "test") return true;
  return ["off", "0", "false", "no"].includes((env.ACTIVITY_READ_WORKER ?? "").trim().toLowerCase());
}

/** Options for a {@link ReadPool}. Everything has a production default; tests override. */
export interface ReadPoolOptions {
  /** `worker` or `inline` forces a mode; `auto` (default) asks {@link readWorkerDisabled} on every call. */
  mode?: "auto" | "worker" | "inline";
  /** Number of workers. Default {@link READ_POOL_SIZE}. */
  size?: number;
  /** Call timeout in milliseconds. Default {@link READ_CALL_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Start timeout in milliseconds. Default {@link READ_WORKER_START_TIMEOUT_MS}. */
  startTimeoutMs?: number;
  /** Inline period after a failed start, in milliseconds. Default {@link READ_WORKER_RETRY_MS}. */
  retryMs?: number;
  /** The worker entry. Default {@link READ_WORKER_URL}. */
  url?: string;
  /** The worker's environment. Default: a copy of `process.env` when the worker starts. */
  env?: Record<string, string>;
  /** Where warnings go. Default `console.warn`. */
  log?: (line: string) => void;
}

/** What a pool is doing, for logs and tests. */
export interface ReadPoolStatus {
  /** `inline` (forced or disabled), `fallback` (after a failed start) or `worker`. */
  mode: "inline" | "fallback" | "worker";
  /** Workers alive (starting or ready). */
  workers: number;
  /** Workers that reported `ready`. */
  ready: number;
  /** Jobs running in a worker. */
  running: number;
  /** Jobs waiting for a worker. */
  queued: number;
}

/** One call, from `run` until it settles. */
interface PendingJob {
  id: number;
  name: ReadJobName;
  args: unknown;
  priority: ReadPriority;
  resolve: (outcome: ReadOutcome<unknown>) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Settled: resolved, rejected or timed out. A late result for it is dropped. */
  done: boolean;
}

/** One worker and what it is doing. */
interface Slot {
  worker: Worker;
  /** It posted `ready` with a read-only connection. */
  ready: boolean;
  /** The job it is running, if any. It stays here until its result arrives, even after its caller timed out. */
  job: PendingJob | null;
  /** Fires when `ready` takes too long. */
  startTimer: ReturnType<typeof setTimeout> | undefined;
  /** Fires when the running job has run too long: the worker is stuck. */
  runTimer: ReturnType<typeof setTimeout> | undefined;
  /** Terminated or failed; its events are ignored from now on. */
  gone: boolean;
}

/** `error.message`, or the value as a string. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A pool of read workers with an inline fallback. Use the shared
 * {@link readPool}; tests build their own with options.
 */
export class ReadPool {
  readonly #mode: "auto" | "worker" | "inline";
  readonly #timeoutMs: number;
  readonly #startTimeoutMs: number;
  readonly #retryMs: number;
  readonly #url: string;
  readonly #env: Record<string, string> | undefined;
  readonly #log: (line: string) => void;
  readonly #slots: (Slot | null)[];
  readonly #requests: PendingJob[] = [];
  readonly #background: PendingJob[] = [];
  #nextId = 1;
  /** Until this time (ms since the epoch) calls run inline, after a failed start. */
  #inlineUntil = 0;

  /** @param options - Overrides of the production defaults. */
  constructor(options: ReadPoolOptions = {}) {
    this.#mode = options.mode ?? "auto";
    this.#timeoutMs = options.timeoutMs ?? READ_CALL_TIMEOUT_MS;
    this.#startTimeoutMs = options.startTimeoutMs ?? READ_WORKER_START_TIMEOUT_MS;
    this.#retryMs = options.retryMs ?? READ_WORKER_RETRY_MS;
    this.#url = options.url ?? READ_WORKER_URL;
    this.#env = options.env;
    this.#log = options.log ?? ((line) => console.warn(line));
    this.#slots = Array.from({ length: Math.max(1, options.size ?? READ_POOL_SIZE) }, () => null);
  }

  /**
   * Run a job: in a worker, or inline when the pool is in inline mode.
   *
   * @param name - The job.
   * @param args - Its arguments; plain data (they are structured-cloned).
   * @param options - `priority`: `request` (default) or `background`.
   * @returns The job's result and the exclusion signature it ran under.
   * @throws {@link ReadTimeoutError} after {@link READ_CALL_TIMEOUT_MS}; the job's own error when it fails.
   */
  run<N extends ReadJobName>(
    name: N,
    args: ReadJobArgs<N>,
    options: { priority?: ReadPriority } = {},
  ): Promise<ReadOutcome<ReadJobResult<N>>> {
    if (this.#runsInline()) return this.#inline(name, args);
    return new Promise((resolve, reject) => {
      const job: PendingJob = {
        id: this.#nextId++,
        name,
        args,
        priority: options.priority ?? "request",
        resolve: resolve as (outcome: ReadOutcome<unknown>) => void,
        reject,
        timer: undefined,
        done: false,
      };
      job.timer = setTimeout(() => this.#expire(job), this.#timeoutMs);
      (job.priority === "request" ? this.#requests : this.#background).push(job);
      this.#pump();
    });
  }

  /** True when a call made now would run inline (forced, disabled, or after a failed start). */
  get inline(): boolean {
    return this.#runsInline();
  }

  /** What the pool is doing right now. */
  status(): ReadPoolStatus {
    const live = this.#slots.filter((s): s is Slot => s !== null);
    const forced = this.#mode === "inline" || (this.#mode === "auto" && readWorkerDisabled());
    return {
      mode: forced ? "inline" : Date.now() < this.#inlineUntil ? "fallback" : "worker",
      workers: live.length,
      ready: live.filter((s) => s.ready).length,
      running: live.filter((s) => s.job !== null).length,
      queued: this.#requests.length + this.#background.length,
    };
  }

  /**
   * Terminate every worker and reject every unfinished call. The pool stays
   * usable: the next call starts a new worker.
   */
  close(): void {
    for (const slot of this.#slots) {
      if (!slot) continue;
      const job = slot.job;
      this.#drop(slot);
      if (job) this.#fail(job, new Error("read pool closed"));
    }
    for (const job of this.#takeAll()) this.#fail(job, new Error("read pool closed"));
  }

  /** Whether calls run inline right now. */
  #runsInline(): boolean {
    if (this.#mode === "inline") return true;
    if (this.#mode === "auto" && readWorkerDisabled()) return true;
    return Date.now() < this.#inlineUntil;
  }

  /** Run a job on this thread and wrap the outcome in a promise. */
  #inline<N extends ReadJobName>(name: N, args: ReadJobArgs<N>): Promise<ReadOutcome<ReadJobResult<N>>> {
    try {
      return Promise.resolve(runReadJob(name, args));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /** Run a queued or crashed job on this thread and settle it. */
  #runInline(job: PendingJob): void {
    if (job.done) return;
    try {
      this.#succeed(job, runReadJob(job.name, job.args as never));
    } catch (error) {
      this.#fail(job, error);
    }
  }

  /** Hand queued jobs to idle ready workers, starting workers as needed. */
  #pump(): void {
    for (let i = 0; i < this.#slots.length && this.#hasQueued(); i++) {
      let slot = this.#slots[i] ?? null;
      if (!slot) {
        slot = this.#start(i);
        if (!slot) break;
      }
      if (!slot.ready || slot.job) continue;
      const job = this.#takeNext()!;
      const message: ToWorker = { type: "job", id: job.id, name: job.name, args: job.args };
      try {
        slot.worker.postMessage(message);
      } catch (error) {
        // Arguments that cannot be cloned: a bug in the caller, not in the worker.
        this.#fail(job, error);
        i -= 1;
        continue;
      }
      slot.job = job;
      const running = slot;
      running.runTimer = setTimeout(() => this.#stuck(running, job), this.#timeoutMs);
    }
    this.#updateRefs();
  }

  /** Start a worker in slot `i`; null when it could not be created (queued jobs then run inline). */
  #start(i: number): Slot | null {
    let worker: Worker;
    try {
      const env = this.#env ?? Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
      worker = new Worker(this.#url, { name: "activity-read", env });
    } catch (error) {
      this.#startFailed(`could not create it: ${describe(error)}`);
      return null;
    }
    const slot: Slot = { worker, ready: false, job: null, startTimer: undefined, runTimer: undefined, gone: false };
    slot.startTimer = setTimeout(() => {
      if (slot.ready || slot.gone) return;
      this.#drop(slot);
      this.#startFailed(`not ready after ${this.#startTimeoutMs} ms`);
    }, this.#startTimeoutMs);
    worker.addEventListener("message", (event) => this.#onMessage(slot, (event as MessageEvent<FromWorker>).data));
    worker.addEventListener("error", (event) => this.#onFailure(slot, `error: ${(event as ErrorEvent).message || "unknown"}`));
    worker.addEventListener("close", (event) => this.#onFailure(slot, `exited with code ${(event as CloseEvent).code}`));
    this.#slots[i] = slot;
    return slot;
  }

  /** A message from a worker: `ready` or a job's `result`. */
  #onMessage(slot: Slot, message: FromWorker): void {
    if (slot.gone) return;
    if (message.type === "ready") {
      clearTimeout(slot.startTimer);
      if (!message.queryOnly) {
        this.#drop(slot);
        this.#startFailed("its connection is not read-only");
        return;
      }
      slot.ready = true;
      this.#pump();
      return;
    }
    const job = slot.job;
    if (!job || job.id !== message.id) return;
    slot.job = null;
    clearTimeout(slot.runTimer);
    // A caller that already timed out gets nothing more; the worker is free again either way.
    if (message.ok) this.#succeed(job, { value: message.value, exclusions: message.exclusions });
    else this.#fail(job, deserialiseError(message.error));
    this.#pump();
  }

  /** A worker reported an uncaught error or exited without being asked to. */
  #onFailure(slot: Slot, reason: string): void {
    if (slot.gone) return;
    const job = slot.job;
    this.#drop(slot);
    if (!slot.ready) {
      this.#startFailed(reason);
      return;
    }
    this.#log(`[activity] read worker crashed (${reason}); a new one starts on the next call`);
    if (job && !job.done) {
      this.#log(`[activity] running read job ${job.name} inline after the crash`);
      this.#runInline(job);
    }
    this.#pump();
  }

  /** The worker could not start: log, run what is queued inline, and stay inline for a while. */
  #startFailed(reason: string): void {
    this.#inlineUntil = Date.now() + this.#retryMs;
    this.#log(`[activity] read worker failed to start (${reason}); reads run inline for ${Math.round(this.#retryMs / 1000)} s`);
    if (this.#slots.some((s) => s !== null)) return;
    for (const job of this.#takeAll()) this.#runInline(job);
  }

  /**
   * A call ran out of time: reject it, and drop it if it is still queued. A job
   * already running stays with its worker until it finishes or runs into the limit itself.
   */
  #expire(job: PendingJob): void {
    if (job.done) return;
    for (const queue of [this.#requests, this.#background]) {
      const at = queue.indexOf(job);
      if (at >= 0) queue.splice(at, 1);
    }
    this.#fail(job, new ReadTimeoutError(job.name, this.#timeoutMs));
  }

  /** A job has run in a worker for the whole limit: the worker is stuck, so it is replaced. */
  #stuck(slot: Slot, job: PendingJob): void {
    if (slot.gone || slot.job !== job) return;
    this.#log(`[activity] read job ${job.name} ran for ${this.#timeoutMs} ms; restarting the read worker`);
    slot.job = null;
    this.#drop(slot);
    this.#fail(job, new ReadTimeoutError(job.name, this.#timeoutMs));
    this.#pump();
  }

  /** Forget a worker and terminate it. */
  #drop(slot: Slot): void {
    slot.gone = true;
    clearTimeout(slot.startTimer);
    clearTimeout(slot.runTimer);
    const at = this.#slots.indexOf(slot);
    if (at >= 0) this.#slots[at] = null;
    try {
      slot.worker.terminate();
    } catch {
      // Already gone.
    }
  }

  /** Keep the process alive only while a worker has work; an idle pool never holds a script open. */
  #updateRefs(): void {
    for (const slot of this.#slots) {
      if (!slot) continue;
      const busy = slot.job !== null || (!slot.ready && this.#hasQueued());
      if (busy) slot.worker.ref();
      else slot.worker.unref();
    }
  }

  /** Whether any job waits in either lane. */
  #hasQueued(): boolean {
    return this.#requests.length > 0 || this.#background.length > 0;
  }

  /** The next job: requests first, oldest first. */
  #takeNext(): PendingJob | undefined {
    return this.#requests.shift() ?? this.#background.shift();
  }

  /** Empty both queues. */
  #takeAll(): PendingJob[] {
    return [...this.#requests.splice(0), ...this.#background.splice(0)];
  }

  /** Resolve a job once; later outcomes for it are ignored. */
  #succeed(job: PendingJob, outcome: ReadOutcome<unknown>): void {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.timer);
    job.resolve(outcome);
  }

  /** Reject a job once; later outcomes for it are ignored. */
  #fail(job: PendingJob, error: unknown): void {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.timer);
    job.reject(error);
  }
}

/** The shared pool every activity route uses. Starts its worker on the first call. */
export const readPool = new ReadPool();
