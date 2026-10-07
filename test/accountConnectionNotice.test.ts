import assert from "node:assert/strict";
import test from "node:test";
import { AccountConnectionNotice, type ConnectionProblem } from "../src/ui/accountConnectionNotice.js";
import type { EditorLmAccountState } from "../src/gateway/accountSnapshot.js";

const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function fixture(initial: EditorLmAccountState = "active") {
  let state = initial, opened = 0, signIns = 0;
  const rendered: (ConnectionProblem | undefined)[] = [], announced: ConnectionProblem[] = [];
  let answer: ((value: boolean) => void) | undefined;
  const notice = new AccountConnectionNotice({
    readState: async () => state,
    render: problem => { rendered.push(problem); },
    openPanel: async () => { opened++; },
    announce: async problem => { announced.push(problem); return new Promise(resolve => { answer = resolve; }); },
    signIn: async () => { signIns++; },
  });
  return { notice, rendered, announced, setState(value: EditorLmAccountState) { state = value; },
    answer(value: boolean) { answer?.(value); }, get opened() { return opened; }, get signIns() { return signIns; } };
}

test("a signed-out cloud account opens the closed panel and announces only once per connection episode", async () => {
  const f = fixture(); await f.notice.check(); assert.equal(f.opened, 0);
  f.setState("signed-out"); await f.notice.check(); await settle();
  assert.equal(f.opened, 1); assert.deepEqual(f.announced, ["signed-out"]);
  await f.notice.check(); f.notice.refreshLabel(); await settle(); assert.equal(f.opened, 1);
  assert.equal(f.rendered.at(-1), "signed-out");
  f.setState("active"); await f.notice.check(); assert.equal(f.rendered.at(-1), undefined);
  f.setState("signed-out"); await f.notice.check(); await settle(); assert.equal(f.opened, 2);
});

test("already signed-out startup is visible even when the account panel was never opened", async () => {
  const f = fixture("signed-out"); await f.notice.check(); await settle();
  assert.equal(f.opened, 1); assert.equal(f.rendered.at(-1), "signed-out");
});

test("transient service failure is not called sign-out and retry never starts sign-in", async () => {
  const f = fixture("unavailable"); await f.notice.check(); await settle();
  assert.deepEqual(f.announced, ["unavailable"]); assert.equal(f.rendered.at(-1), "unavailable");
  f.answer(true); await settle(); assert.equal(f.signIns, 0);
  f.setState("active"); await f.notice.check(); assert.equal(f.rendered.at(-1), undefined);
});

test("Reconnect rechecks current state and invokes the existing sign-in flow only while signed out", async () => {
  const f = fixture("signed-out"); await f.notice.check(); await settle();
  f.answer(true); await settle(); assert.equal(f.signIns, 1);
  f.setState("active"); await f.notice.reconnect(); assert.equal(f.signIns, 1);
});

test("a stale notification cannot start sign-in after the connection recovered", async () => {
  const f = fixture("signed-out"); await f.notice.check(); await settle();
  f.setState("active"); await f.notice.check(); f.answer(true); await settle(); assert.equal(f.signIns, 0);
});

test("account events during a check discard stale results and coalesce the reread", async () => {
  let finish!: (value: EditorLmAccountState) => void, reads = 0;
  const rendered: unknown[] = [], opened: boolean[] = [];
  const notice = new AccountConnectionNotice({
    readState: () => ++reads === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve("active"),
    render: value => { rendered.push(value); }, openPanel: async () => { opened.push(true); },
    announce: async () => false, signIn: async () => assert.fail("No sign-in"),
  });
  const first = notice.check(); const second = notice.check(); const third = notice.check();
  finish("signed-out"); await Promise.all([first, second, third]); await settle();
  assert.equal(reads, 2); assert.deepEqual(rendered, [undefined]); assert.deepEqual(opened, []);
});

test("disposal ignores an in-flight account reply and a late reconnect choice", async () => {
  const f = fixture("signed-out"); await f.notice.check(); await settle();
  f.notice.dispose(); f.answer(true); await settle(); assert.equal(f.signIns, 0);
  const renders = f.rendered.length; await f.notice.check(); f.notice.refreshLabel(); assert.equal(f.rendered.length, renders);
  let finish!: (value: EditorLmAccountState) => void;
  const notice = new AccountConnectionNotice({ readState: () => new Promise(resolve => { finish = resolve; }),
    render: () => assert.fail("Disposed UI"), openPanel: async () => assert.fail("Disposed UI"),
    announce: async () => false, signIn: async () => assert.fail("Disposed UI") });
  const pending = notice.check(); notice.dispose(); finish("signed-out"); await pending;
});
