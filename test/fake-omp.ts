import type {
  OmpContext,
  OmpExtensionApi,
  OmpInputResult,
  OmpSessionHeader,
  OmpSessionManager,
} from "../src/omp";
import type { DecodedInput } from "../src/terminal-focus";
import type { CapturedStdin } from "./stdin";

type Handler = (event: unknown, ctx: OmpContext) => unknown;
type InputListener = (data: string) => OmpInputResult;

/** omp's `EventBus`: `emit` calls each handler synchronously, and a handler's throw is caught. */
export class FakeEventBus {
  readonly #listeners = new Map<string, Set<(data: unknown) => void>>();
  /** Everything emitted, in order. */
  readonly sent: { channel: string; data: unknown }[] = [];

  on = (channel: string, handler: (data: unknown) => void): (() => void) => {
    let set = this.#listeners.get(channel);
    if (!set) this.#listeners.set(channel, (set = new Set()));
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  };

  emit = (channel: string, data: unknown): void => {
    this.sent.push({ channel, data });
    for (const handler of this.#listeners.get(channel) ?? []) {
      try {
        handler(data);
      } catch {
        // omp logs it.
      }
    }
  };

  /** The payloads emitted on `channel`, in order. */
  sentOn(channel: string): unknown[] {
    return this.sent.filter((s) => s.channel === channel).map((s) => s.data);
  }
}

/**
 * omp's terminal driver (pi-tui 19.2+), which the core reaches through omp's pi-tui module: it
 * decodes what omp reads into events, a focus report into a `focus` event.
 */
export class FakeDriver {
  readonly listeners = new Set<(event: DecodedInput) => void>();

  onInput = (listener: (event: DecodedInput) => void): (() => boolean) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** One raw chunk, decoded: each focus report in order, then the rest as one key. */
  decode(data: string): void {
    const events: DecodedInput[] = [];
    for (const report of data.matchAll(/\x1b\[([IO])/g)) events.push({ type: "focus", focused: report[1] === "I" });
    const rest = data.replaceAll("\x1b[I", "").replaceAll("\x1b[O", "");
    if (rest.length > 0) events.push({ type: "key", key: { raw: rest } });
    for (const event of events) for (const listener of [...this.listeners]) listener(event);
  }
}

export interface TerminalInit {
  /** The captured stdin each raw chunk reaches first, as omp before 19.4.6 reads the terminal through it. */
  stdin?: CapturedStdin;
  /** omp's terminal driver, which decodes each raw chunk. */
  driver?: FakeDriver;
  /**
   * omp 19.2+: its input decoder turns focus reports into events of its own, so extension input
   * listeners get keys and pastes only. Before 19.2 they get the raw input.
   */
  keysOnly?: boolean;
}

/** omp's TUI input: stdin's `data` listeners see each raw chunk, then extension listeners see it in order. */
export class FakeTerminal {
  readonly listeners = new Set<InputListener>();
  readonly #stdin: CapturedStdin | undefined;
  readonly #driver: FakeDriver | undefined;
  readonly #keysOnly: boolean;

  constructor({ stdin, driver, keysOnly = false }: TerminalInit = {}) {
    this.#stdin = stdin;
    this.#driver = driver;
    this.#keysOnly = keysOnly;
  }

  /** Raw input from the terminal; returns what reaches omp's editor, or `undefined` when nothing does. */
  type(data: string): string | undefined {
    this.#stdin?.send(data);
    this.#driver?.decode(data);
    let current = this.#keysOnly ? data.replaceAll("\x1b[I", "").replaceAll("\x1b[O", "") : data;
    if (current.length === 0) return undefined;
    for (const listener of this.listeners) {
      const result = listener(current);
      if (result?.consume) return undefined;
      if (result?.data !== undefined) current = result.data;
    }
    return current.length === 0 ? undefined : current;
  }
}

export interface SessionInit {
  id: string;
  file?: string;
  cwd?: string;
  hasUI?: boolean;
  /** `ctx.agent`; leave out to model omp before 18.3.2. */
  agent?: unknown;
  header?: OmpSessionHeader | null;
  /** The TUI's input; only a session with a UI has one. */
  terminal?: FakeTerminal;
}

export const MAIN_AGENT = { kind: "main", id: "Main", name: "main", depth: 0 } as const;

/** One omp session: its event bus, the extensions bound to it, and the `ctx` omp hands their handlers. */
export class FakeSession {
  readonly bus = new FakeEventBus();
  readonly #extensions: Map<string, Handler[]>[] = [];
  readonly #suspended = new Set<Map<string, Handler[]>>();
  #sessionStartEvent: Record<string, unknown> | undefined;
  /** What a handler threw into omp. */
  readonly thrown: unknown[] = [];
  id: string;
  file: string | undefined;
  cwd: string;
  hasUI: boolean;
  agent: unknown;
  header: OmpSessionHeader | null;
  terminal: FakeTerminal | undefined;
  idle = true;
  pendingPlanReview: { reviewId: string } | undefined;
  /** Makes every `sessionManager` call throw, as a broken or disposed session might. */
  broken = false;

  constructor(init: SessionInit) {
    this.id = init.id;
    this.file = init.file ?? `/sessions/${init.id}.jsonl`;
    this.cwd = init.cwd ?? "/work";
    this.hasUI = init.hasUI ?? false;
    this.agent = init.agent;
    this.header = init.header ?? null;
    this.terminal = init.terminal;
  }

  /** Bind one extension, as omp does: its factory runs with a fresh `pi` on this session's bus. */
  load<T>(factory: (pi: OmpExtensionApi) => T): T {
    const handlers = new Map<string, Handler[]>();
    this.#extensions.push(handlers);
    const pi = {
      on: (event: string, handler: Handler) => {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      },
      events: this.bus,
    };
    return factory(pi as unknown as OmpExtensionApi);
  }

  /** Bind one extension on an omp without `pi.events`. */
  loadWithoutBus<T>(factory: (pi: OmpExtensionApi) => T): T {
    const handlers = new Map<string, Handler[]>();
    this.#extensions.push(handlers);
    const pi = {
      on: (event: string, handler: Handler) => {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      },
    };
    return factory(pi as unknown as OmpExtensionApi);
  }

  /** omp hands every handler the same session manager, which moves sessions and notices it. */
  readonly #sessionManager: OmpSessionManager = {
    getSessionId: () => (this.#guard(), this.id),
    getSessionFile: () => (this.#guard(), this.file),
    getCwd: () => (this.#guard(), this.cwd),
    getHeader: () => (this.#guard(), this.header),
    onPersistenceNotice: (cb) => {
      for (const notice of this.#notices) cb(notice);
      this.#noticeListeners.add(cb);
      return () => {
        this.#noticeListeners.delete(cb);
      };
    },
    onLocationChanged: (cb) => {
      this.#locationListeners.add(cb);
      return () => {
        this.#locationListeners.delete(cb);
      };
    },
  };
  readonly #notices: unknown[] = [];
  readonly #noticeListeners = new Set<(notice: unknown) => void>();
  readonly #locationListeners = new Set<() => void>();

  #guard(): void {
    if (this.broken) throw new Error("session disposed");
  }

  /** omp moves the session to a new id at a write outside any turn, and raises only a persistence notice. */
  moveWithNotice(id: string, header: OmpSessionHeader): void {
    this.id = id;
    this.header = header;
    const notice = { reason: "held-elsewhere", sessionId: id };
    this.#notices.push(notice);
    for (const cb of this.#noticeListeners) cb(notice);
  }

  /** `/move`, or `omp mv` of the live session (omp 19.5.0+): same id, new directory and file; omp tells only its location listeners. */
  moveDirectory(cwd: string): void {
    this.cwd = cwd;
    this.file = `${cwd}/.sessions/${this.id}.jsonl`;
    for (const cb of this.#locationListeners) cb();
  }

  ctx(): OmpContext {
    const terminal = this.hasUI ? this.terminal : undefined;
    const ctx: OmpContext = {
      hasUI: this.hasUI,
      cwd: this.cwd,
      sessionManager: this.#sessionManager,
      isIdle: () => this.idle,
      getPendingPlanReview: () => this.pendingPlanReview,
      ui: {
        onTerminalInput: (handler) => {
          if (!terminal) return () => {};
          terminal.listeners.add(handler);
          return () => {
            terminal.listeners.delete(handler);
          };
        },
      },
    };
    if (this.agent !== undefined) ctx.agent = this.agent;
    return ctx;
  }

  /** Emit an omp event to every active extension's handlers, in load order, as omp's runner does. */
  async emit(type: string, fields: Record<string, unknown> = {}): Promise<unknown[]> {
    const event = { type, ...fields };
    if (type === "session_start") this.#sessionStartEvent = event;
    return this.#emitTo(this.#extensions, event);
  }

  /** omp replays the same `session_start` event object to an extension bound after it went out. */
  async replayStartToLast(): Promise<void> {
    if (this.#sessionStartEvent) await this.#emitTo(this.#extensions.slice(-1), this.#sessionStartEvent);
  }

  /** omp suspends an extension: it keeps its module state but gets no more events. `index` is its load order. */
  suspend(index: number): void {
    const extension = this.#extensions[index];
    if (extension) this.#suspended.add(extension);
  }

  async #emitTo(extensions: Map<string, Handler[]>[], event: Record<string, unknown>): Promise<unknown[]> {
    const type = String(event.type);
    // One ctx and one event object for every extension, as omp's runner passes them.
    const ctx = this.ctx();
    const results: unknown[] = [];
    for (const handlers of extensions) {
      if (this.#suspended.has(handlers)) continue;
      for (const handler of handlers.get(type) ?? []) {
        try {
          results.push(await handler(event, ctx));
        } catch (error) {
          this.thrown.push(error);
        }
      }
    }
    return results;
  }

  start(): Promise<unknown[]> {
    return this.emit("session_start");
  }

  /** `/new` or `/resume`: omp drops extension input listeners, then emits `session_switch`. */
  async switchTo(id: string, reason: "new" | "resume" | "fork" = "new", header: OmpSessionHeader | null = null): Promise<void> {
    const previousSessionFile = this.file;
    this.terminal?.listeners.clear();
    this.id = id;
    this.file = `/sessions/${id}.jsonl`;
    this.header = header;
    await this.emit("session_switch", { reason, previousSessionFile });
  }
}
