// Run by launcher.test.ts with an IPC channel, as omp's restart launcher runs omp on Windows:
// reports what the core reads as the launcher's parent, then lets the process end.
import { launcherPpid } from "../src/launcher";

process.send?.({ launcherPpid: launcherPpid() ?? null }, () => process.disconnect?.());
