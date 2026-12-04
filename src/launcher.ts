import type * as BunFfi from "bun:ffi";

/** `OpenProcess` access that `ProcessBasicInformation` needs. */
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
/** `NtQueryInformationProcess` class that fills a `PROCESS_BASIC_INFORMATION`. */
const PROCESS_BASIC_INFORMATION = 0;

let read: { ppid: number | undefined } | undefined;

/**
 * The parent of omp's restart launcher, when omp runs under one. On Windows,
 * omp 19.4.2+ runs an interactive omp started from a terminal as the child of
 * a launcher omp, which stays attached over an IPC channel to relay
 * `/restart`. Then `process.ppid` names the launcher, and the launcher's
 * parent is what started omp, for example the shell. `undefined` on other
 * platforms, without that channel, or when Windows does not answer. Read once
 * per process: neither process changes while omp runs.
 */
export function launcherPpid(): number | undefined {
  read ??= { ppid: readLauncherPpid() };
  return read.ppid;
}

function readLauncherPpid(): number | undefined {
  // omp's supervised child requires the channel (`attachRestartSupervisor`); omp started directly has none.
  if (process.platform !== "win32" || process.connected !== true) return undefined;
  try {
    return parentOf(process.ppid);
  } catch {
    return undefined;
  }
}

/**
 * A process's parent, from `NtQueryInformationProcess`: a 64-bit
 * `PROCESS_BASIC_INFORMATION` is six 8-byte fields, the last of which,
 * `InheritedFromUniqueProcessId`, is the parent's pid.
 */
function parentOf(pid: number): number | undefined {
  // Required here, not imported at the top: the core must also load under Node, where `bun:ffi`
  // does not exist. There the require throws and the launcher's parent is unknown.
  const { FFIType, dlopen }: typeof BunFfi = require("bun:ffi");
  const kernel32 = dlopen("kernel32.dll", {
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  const ntdll = dlopen("ntdll.dll", {
    NtQueryInformationProcess: {
      args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
  });
  try {
    const handle = kernel32.symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (!handle) return undefined;
    try {
      const info = new BigUint64Array(6);
      const status = ntdll.symbols.NtQueryInformationProcess(handle, PROCESS_BASIC_INFORMATION, info, info.byteLength, null);
      if (status !== 0) return undefined;
      const parent = Number(info[5]);
      return parent > 0 ? parent : undefined;
    } finally {
      kernel32.symbols.CloseHandle(handle);
    }
  } finally {
    kernel32.close();
    ntdll.close();
  }
}
