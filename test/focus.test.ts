import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { type SessionCore, type TerminalFocusV1, startSessionCore } from "../src/index";
import { FakeSession, FakeTerminal, MAIN_AGENT } from "./fake-omp";
import { type CapturedStdin, captureStdin } from "./stdin";
import { type CapturedStdout, captureStdout } from "./stdout";

const FOCUS_ON = "\x1b[?1004h";
const FOCUS_OFF = "\x1b[?1004l";
const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";

let stdout: CapturedStdout;
let stdin: CapturedStdin;
beforeEach(() => {
  stdout = captureStdout();
  stdin = captureStdin();
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  stdin.restore();
  stdout.restore();
});

interface Started {
  session: FakeSession;
  terminal: FakeTerminal;
  core: SessionCore;
  focus: TerminalFocusV1[];
}

/** A session on omp before 19.2 unless `keysOnly`: then omp hands extension input listeners keys only. */
async function started(hasUI = true, keysOnly = false): Promise<Started> {
  const terminal = new FakeTerminal({ stdin, keysOnly });
  const session = new FakeSession({ id: "s1", hasUI, agent: MAIN_AGENT, terminal });
  const core = session.load(startSessionCore);
  const focus: TerminalFocusV1[] = [];
  core.onFocus((f) => focus.push(f));
  await session.start();
  return { session, terminal, core, focus };
}

/** The user switches the focus, and the report holds long enough to settle. */
function settle(terminal: FakeTerminal, report: string): void {
  terminal.type(report);
  jest.advanceTimersByTime(100);
}

test("the provider asks a terminal session's terminal for focus reports", async () => {
  await started();

  expect(stdout.writes).toEqual([FOCUS_ON]);
});

test("focus reports never reach omp, and other input passes through", async () => {
  const { terminal } = await started();

  expect(terminal.type(FOCUS_IN)).toBeUndefined();
  expect(terminal.type(`a${FOCUS_OUT}b`)).toBe("ab");
  expect(terminal.type("x")).toBe("x");
});

test("a settled focus change goes out with the session id", async () => {
  const { terminal, core, focus } = await started();
  settle(terminal, FOCUS_OUT);

  expect(focus).toMatchObject([{ v: 1, sessionId: "s1", focused: false }]);
  expect(core.focus()).toMatchObject({ sessionId: "s1", focused: false });
});

test("on omp 19.2+, which hands extensions keys only, the focus comes from stdin", async () => {
  const { terminal, focus } = await started(true, true);
  settle(terminal, FOCUS_OUT);
  expect(focus).toMatchObject([{ focused: false }]);
  settle(terminal, `x${FOCUS_IN}`);

  expect(focus).toMatchObject([{ focused: false }, { focused: true }]);
  expect(stdin.listeners.size).toBe(1);
});

test("on omp 19.2+ a typed key says the terminal has the focus until the first report", async () => {
  const { terminal, focus } = await started(true, true);
  expect(terminal.type("x")).toBe("x");
  jest.advanceTimersByTime(100);

  expect(focus).toMatchObject([{ focused: true }]);
});

test("with nothing reading stdin the provider neither starts reading it nor asks for focus reports", async () => {
  stdin.restore();
  stdin = captureStdin({ flowing: null });
  const { terminal } = await started();

  expect(stdin.listeners.size).toBe(0);
  expect(stdout.writes).toEqual([]);
  // The key rule still holds through omp's input listener.
  expect(terminal.listeners.size).toBe(1);
});

test("after a switch the provider listens again and states the known focus under the new id", async () => {
  const { session, terminal, focus } = await started();
  settle(terminal, FOCUS_OUT);
  await session.switchTo("s2");

  expect(terminal.listeners.size).toBe(1);
  expect(stdin.listeners.size).toBe(1);
  expect(terminal.type(FOCUS_IN)).toBeUndefined();
  expect(focus.at(-1)).toMatchObject({ sessionId: "s2", focused: false });
});

test("a silent move states the known focus under the new id", async () => {
  const { session, terminal, focus } = await started();
  settle(terminal, FOCUS_IN);
  session.id = "s1-moved";
  session.header = { continuationOf: "s1" };
  await session.emit("message_start", { message: {} });

  expect(focus.at(-1)).toMatchObject({ sessionId: "s1-moved", focused: true });
});

test("session_shutdown turns focus reporting off and stops taking input", async () => {
  const { session, terminal } = await started();
  await session.emit("session_shutdown");

  expect(stdout.writes.at(-1)).toBe(FOCUS_OFF);
  expect(terminal.listeners.size).toBe(0);
  expect(stdin.listeners.size).toBe(0);
  expect(terminal.type(FOCUS_IN)).toBe(FOCUS_IN);
});

test("while omp keeps fd 1 off the terminal, focus reporting goes to the controlling terminal", async () => {
  stdout.restore();
  stdout = captureStdout(true, true);
  const { session } = await started(true, true);
  await session.emit("session_shutdown");

  expect(stdout.ttyWrites).toEqual([FOCUS_ON, FOCUS_OFF]);
  expect(stdout.writes).toEqual([]);
});

test("a session without a UI never touches the terminal", async () => {
  const { terminal } = await started(false);

  expect(stdout.writes).toEqual([]);
  expect(terminal.listeners.size).toBe(0);
  expect(stdin.listeners.size).toBe(0);
});

test("a UI whose output is not a terminal never touches it", async () => {
  stdout.restore();
  stdout = captureStdout(false);
  const { terminal } = await started();

  expect(stdout.writes).toEqual([]);
  expect(terminal.listeners.size).toBe(0);
});

test("a subagent never touches the terminal, even with a UI", async () => {
  const terminal = new FakeTerminal({ stdin });
  const session = new FakeSession({
    id: "tan1",
    hasUI: true,
    agent: { kind: "sub", id: "tan", name: "sub", depth: 0, parentId: "Main" },
    terminal,
  });
  const core = session.load(startSessionCore);
  await session.start();
  await session.emit("session_shutdown");

  expect(stdout.writes).toEqual([]);
  expect(terminal.listeners.size).toBe(0);
  expect(stdin.listeners.size).toBe(0);
  expect(core.state()?.terminal).toBeUndefined();
});
