import { expect, test } from "bun:test";
import { join } from "node:path";
import { launcherPpid } from "../src/launcher";

test("omp started directly, with no launcher's IPC channel, reports no launcher parent", () => {
  // This test process holds no channel: omp 19.4.5+ keeps its own out of the bash tool's programs.
  expect(launcherPpid()).toBeUndefined();
});

test("under a launcher holding an IPC channel, the launcher's parent is reported on Windows", async () => {
  // This test process is the launcher: its parent is what the child must report.
  const { promise, resolve } = Promise.withResolvers<unknown>();
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "launcher-child.ts")], {
    stdio: ["ignore", "ignore", "inherit"],
    ipc: (message) => resolve(message),
  });
  const reported = await promise;
  await child.exited;

  expect(reported).toEqual({ launcherPpid: process.platform === "win32" ? process.ppid : null });
});
