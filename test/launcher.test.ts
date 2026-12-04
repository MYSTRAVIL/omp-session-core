import { expect, test } from "bun:test";
import { join } from "node:path";

test("omp started directly, with no launcher's IPC channel, reports no launcher parent", async () => {
  // Run in a child without a channel: a process started from a supervised omp's bash tool inherits
  // NODE_CHANNEL_FD from omp 19.4.3 and would itself look connected.
  const env = { ...process.env };
  delete env.NODE_CHANNEL_FD;
  delete env.NODE_CHANNEL_SERIALIZATION_MODE;
  const child = Bun.spawn(
    [process.execPath, "-e", `import { launcherPpid } from ${JSON.stringify(join(import.meta.dir, "../src/launcher"))}; console.log(JSON.stringify(launcherPpid() ?? null));`],
    { env, stdio: ["ignore", "pipe", "inherit"] },
  );
  const out = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  expect(JSON.parse(out)).toBeNull();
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
