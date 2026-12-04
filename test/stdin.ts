/**
 * Takes over `process.stdin` as omp's TUI holds it: a terminal that omp
 * already reads, whose raw chunks reach every `data` listener.
 */
export interface CapturedStdin {
  /** The `data` listeners on stdin besides omp's own. */
  readonly listeners: Set<(chunk: Buffer | string) => void>;
  /** One raw chunk from the terminal, as a Buffer, the way omp 19.2+ reads it. */
  send(data: string): void;
  restore(): void;
}

export interface StdinInit {
  isTTY?: boolean;
  /** `readableFlowing`: `null` when nothing has read the stream yet. */
  flowing?: boolean | null;
}

export function captureStdin({ isTTY = true, flowing = true }: StdinInit = {}): CapturedStdin {
  const stdin = process.stdin;
  const listeners = new Set<(chunk: Buffer | string) => void>();
  const keys = ["isTTY", "readableFlowing", "on", "off"] as const;
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(stdin, key)] as const);
  const define = (key: (typeof keys)[number], value: unknown) =>
    Object.defineProperty(stdin, key, { value, configurable: true, writable: true });
  define("isTTY", isTTY);
  define("readableFlowing", flowing);
  define("on", (event: string, listener: (chunk: Buffer | string) => void) => {
    if (event === "data") listeners.add(listener);
    return stdin;
  });
  define("off", (event: string, listener: (chunk: Buffer | string) => void) => {
    if (event === "data") listeners.delete(listener);
    return stdin;
  });
  return {
    listeners,
    send(data) {
      for (const listener of [...listeners]) listener(Buffer.from(data, "latin1"));
    },
    restore() {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(stdin, key, descriptor);
        else Reflect.deleteProperty(stdin, key);
      }
    },
  };
}
