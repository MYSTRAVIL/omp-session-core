/** The process's terminal, as the core reads and writes it besides omp's extension API. */

// Module objects, not named imports: the tests stand in for the terminal by patching them.
import fs from "node:fs";
import tty from "node:tty";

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
 * Calls `listener` with each chunk of raw terminal input. omp reads the
 * terminal through `process.stdin`'s `data` events, which reach every
 * listener; since 19.2 it hands an extension's `ctx.ui.onTerminalInput` keys
 * and pastes only, and its input decoder turns focus reports into events no
 * extension gets.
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
