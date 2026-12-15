/** The process's terminal, as the core reads and writes it besides omp's extension API. */

// Module objects, not named imports: the tests stand in for the terminal by patching them.
import fs from "node:fs";
import tty from "node:tty";
import { isRecord } from "./guards.js";
import type { DecodedInput } from "./terminal-focus.js";

/**
 * True when fd 1 no longer reaches the terminal: on Linux and macOS, omp
 * 19.4.3+ points fd 1 at its log while its TUI owns the terminal (pi-utils
 * `guardTerminalOutput`) and paints through a descriptor of its own, so a
 * `process.stdout` write lands in the log. Windows keeps fd 1 on the console.
 */
function stdoutRedirected(): boolean {
  return process.platform !== "win32" && !tty.isatty(1);
}

/** Writes the process's controlling terminal, the one omp paints. */
function writeControllingTerminal(data: string): void {
  const fd = fs.openSync("/dev/tty", fs.constants.O_WRONLY);
  try {
    fs.writeSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
}

/** Writes a control sequence to the terminal; never throws. */
export function writeTerminal(data: string): void {
  try {
    if (stdoutRedirected()) writeControllingTerminal(data);
    else process.stdout.write(data);
  } catch {
    // A closed terminal reports nothing either way.
  }
}

/**
 * Calls `listener` with each chunk of raw terminal input. omp before 19.4.6,
 * and omp on Linux and macOS, reads the terminal through `process.stdin`'s
 * `data` events, which reach every listener; since 19.2 it hands an
 * extension's `ctx.ui.onTerminalInput` keys and pastes only, and its input
 * decoder turns focus reports into events of its own.
 *
 * Listens only on a terminal that something already reads (omp's TUI starts
 * reading before the first `session_start`): a `data` listener on a stream
 * nobody reads would start reading it. Returns the unsubscribe, or
 * `undefined` when it does not listen. Never throws.
 */
export function onTerminalData(listener: (data: string) => void): (() => void) | undefined {
  try {
    const stdin = process.stdin;
    if (stdin.isTTY !== true || stdin.readableFlowing === null) return undefined;
    // omp 19.2+ reads Buffers; older omp set the encoding to utf8 and reads strings.
    const onData = (chunk: Buffer | string): void => {
      try {
        listener(typeof chunk === "string" ? chunk : chunk.toString("latin1"));
      } catch {
        // A throw here would reach omp's input loop.
      }
    };
    stdin.on("data", onData);
    return () => {
      stdin.off("data", onData);
    };
  } catch {
    return undefined;
  }
}

/** omp's terminal driver (pi-tui's `ProcessTerminalDriver`), as far as the core uses it. */
export interface HostTerminalDriver {
  /** Each input event the driver decodes, focus reports included; returns the unsubscribe. */
  onInput(listener: (event: DecodedInput) => void): unknown;
}

const TUI_SESSION_MODULE = "@oh-my-pi/pi-tui/driver/session";
/** omp's entry when Bun runs it from its package or a checkout. */
const OMP_ENTRY = /[\\/](?:pi-)?coding-agent[\\/]src[\\/]cli\.ts$/;

/**
 * omp's own pi-tui `driver/session` module, whose `activeTerminalDriver()`
 * names the driver omp's TUI runs. Each specifier is built at run time, so an
 * app's bundler leaves the import to omp instead of bundling a copy of its own.
 */
async function importTuiSession(): Promise<unknown> {
  try {
    // A compiled omp serves its modules to extensions under this scheme.
    return await import(["omp-legacy-pi-bundled:@oh-my-pi", "pi-tui", "driver", "session"].join("/"));
  } catch {
    // Not a compiled omp.
  }
  // Bun runs omp from its package: resolved from omp's entry, the module is the copy omp loaded.
  // Anything else (an app's tests) would load a copy of its own, so it is left alone.
  const main = typeof Bun === "undefined" ? undefined : Bun.main;
  if (main === undefined || !OMP_ENTRY.test(main)) return undefined;
  return import(Bun.resolveSync(TUI_SESSION_MODULE, main));
}

/** Where the core finds omp's modules; the tests stand in for omp by patching it. */
export const host = { tuiSession: importTuiSession };

/**
 * The terminal driver omp's TUI runs, or `undefined` when the core cannot
 * reach it. omp 19.4.6+ on Windows reads the console on a native thread, not
 * through `process.stdin`, so its driver is the one place that still sees the
 * terminal's focus reports, decoded. Never rejects.
 */
export async function hostTerminalDriver(): Promise<HostTerminalDriver | undefined> {
  try {
    const session = await host.tuiSession();
    if (!isRecord(session) || typeof session.activeTerminalDriver !== "function") return undefined;
    const driver: unknown = session.activeTerminalDriver();
    if (!isRecord(driver) || typeof driver.onInput !== "function") return undefined;
    return driver as unknown as HostTerminalDriver;
  } catch {
    return undefined;
  }
}
