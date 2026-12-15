# Changelog

## 0.1.5

- Terminal focus works on Windows with omp 19.4.6+. That omp reads the console on a native thread
  instead of `process.stdin`, so no focus report reached the core, and `terminal-focus` only ever
  said `focused: true`, after a typed key. The provider now takes the `focus` events omp's own
  terminal driver decodes, through omp's pi-tui `driver/session` module, which a compiled omp and
  omp run by Bun from its package both serve. Where it cannot reach the driver, it still reads
  `process.stdin`.
- Contract change: `terminal-focus` goes out only while the provider reads the terminal's focus
  reports. Where it can read none (an omp whose driver it cannot reach and that does not read
  `process.stdin`), it publishes no focus at all, and `focus()` stays `undefined`. Treat that as
  unknown, not as focused. Before, the first typed key published `focused: true`, which no later
  report could take back.
- `session-state` follows a move to another directory under the same id at once: `/move`, and since
  omp 19.5.0 `omp mv` of a live session. omp tells only the session manager's location listeners
  (19.4.3+), so `cwd` and `sessionFile` kept the old directory until the session id changed. The
  status events re-read both as well, for omp without location listeners.

## 0.1.4

- Terminal focus works again on omp 19.2+. omp's input decoder turns focus reports into events of
  its own and hands `ctx.ui.onTerminalInput` keys and pastes only, so `terminal-focus` only ever
  said `focused: true`, after a typed key. The provider now reads the reports from
  `process.stdin`'s `data` events, where omp reads them too, and asks the terminal for focus
  reports only while it listens there. On omp before 19.2 it still takes the reports out of omp's
  input.
- On Linux and macOS, omp 19.4.3+ points fd 1 at its log while its TUI owns the terminal, so the
  provider's DECSET 1004 went to the log and the terminal never sent focus reports. While fd 1 is
  not a terminal, the provider now writes focus reporting on and off to `/dev/tty`. Windows keeps
  writing `process.stdout`.
- New `terminal.launcherPpid` (number, optional) in `session-state`. On Windows, omp 19.4.2+ runs an
  interactive omp started from a terminal as the child of a launcher omp that relays `/restart`, so
  `terminal.ppid` is the launcher, not the shell. `launcherPpid` is the launcher's parent, the
  process that started omp. It is absent when omp runs without a launcher and on other platforms.
- Open approvals are told apart by omp 19.4.3's `approvalId`, falling back to `toolCallId` on older
  omp. A tool call id can repeat across agent loops that share one runner, and one resolution then
  closed both waits.

## 0.1.3

- `onState` and `onFocus` call a new listener at once with the current state or focus, then with
  each change. omp defers binding extensions that register nothing needed before the first frame,
  so a copy bound after `session_start` missed the first state until the next change. Found by
  omp-manager's release run.

## 0.1.2

- The shipped types use `.js` import specifiers, so an app on `moduleResolution: NodeNext` (or
  node16) imports them without TS2834/TS2460. Found by Coral's adoption.
- `bun:ffi` loads on the first desk idle read instead of at import, so the core loads under Node
  (an app's vitest run) with no alias; `idleMs()` is `null` there.
- `before_agent_start` is a move check point too, so an app's own `before_agent_start` handler sees
  a move made between turns on omp without persistence notices.

## 0.1.1

- With several waits open, `waitingOn` reports the most pressing one: an approval outranks a plan
  review, which outranks an ask. 0.1.0 reported the newest.
- A move outside any turn (for example `/model` before the first prompt of a resumed session that
  another omp holds) now reaches the state at once: the provider follows omp's persistence notices.
  Found by omp-manager's adoption.
- A resolved plan review reports busy when the approved plan already runs.

## 0.1.0

First release.

- `startSessionCore(pi)`: each omp extension bundles its own copy. The copies elect one provider per
  omp event bus at the first `session_start`, and the highest version wins.
- Every copy passes omp's events on to the provider, so `state()` is current inside any extension's
  own handlers, whatever the load order.
- `session-state` v1: session identity, subagent, silent moves (`movedFrom`), busy or idle, what the
  session waits on the user for (ask, approval, plan review), and the terminal it runs in.
- `terminal-focus` v1: the provider turns on the terminal's focus reporting, removes the reports from
  omp's input, and publishes each settled change.
- `idleMs()`: milliseconds since the desk's last keyboard or mouse input (Windows; `null` elsewhere).
