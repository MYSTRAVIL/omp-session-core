import fs from "node:fs";
import tty from "node:tty";

/** Takes over the terminal the core writes, so a test sees what reaches it. */
export interface CapturedStdout {
  /** What reached the terminal through `process.stdout`. */
  writes: string[];
  /** What reached the controlling terminal through `/dev/tty`. */
  ttyWrites: string[];
  restore(): void;
}

/** The descriptor a captured `/dev/tty` open returns; no real descriptor is negative. */
const TTY_FD = -1;

/**
 * `isTTY`: whether stdout, and so fd 1, is a terminal. `redirected` models omp
 * 19.4.3+ on Linux or macOS while its TUI runs: `process.stdout` was made on
 * the terminal, but fd 1 now goes to omp's log.
 */
export function captureStdout(isTTY = true, redirected = false): CapturedStdout {
  const writes: string[] = [];
  const ttyWrites: string[] = [];
  const restores: (() => void)[] = [];
  const patch = (target: object, key: string, value: unknown): void => {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
    restores.push(() => {
      if (previous) Object.defineProperty(target, key, previous);
      else Reflect.deleteProperty(target, key);
    });
  };

  patch(process.stdout, "write", (chunk: unknown) => {
    writes.push(String(chunk));
    return true;
  });
  patch(process.stdout, "isTTY", isTTY);
  const { isatty } = tty;
  patch(tty, "isatty", (fd: number) => (fd === 1 ? isTTY && !redirected : isatty(fd)));
  if (redirected) patch(process, "platform", "linux");
  const { openSync, writeSync, closeSync } = fs;
  patch(fs, "openSync", (path: unknown, ...rest: unknown[]) =>
    path === "/dev/tty" ? TTY_FD : Reflect.apply(openSync, fs, [path, ...rest]),
  );
  patch(fs, "writeSync", (fd: number, data: unknown, ...rest: unknown[]) => {
    if (fd !== TTY_FD) return Reflect.apply(writeSync, fs, [fd, data, ...rest]);
    ttyWrites.push(String(data));
    return String(data).length;
  });
  patch(fs, "closeSync", (fd: number) => (fd === TTY_FD ? undefined : closeSync(fd)));

  return {
    writes,
    ttyWrites,
    restore() {
      for (const undo of restores.splice(0).reverse()) undo();
    },
  };
}
