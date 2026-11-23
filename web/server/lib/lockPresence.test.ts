/**
 * Group I, I1: the browser side of the page-lock timer (shared/lockPresence.ts) with a fake clock — which signals a shown
 * locked page sends, and when it hides its content. The rule itself is in the database (scripts/db/lockTimer.test.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPresence } from '../../shared/lockPresence';

function rig(leaveSeconds = 30, answer: () => Promise<unknown> = () => Promise.resolve()) {
  let t = 0;
  let visible = true;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void; every?: number }>();
  const log: string[] = [];
  const checking: boolean[] = [];
  let locked = 0;
  const p = createPresence({
    leaveSeconds,
    beat: () => {
      log.push(`beat@${t / 1000}`);
      return answer();
    },
    // closing (hidden / closed) → keepalive through the web server; otherwise (another Clevermate page) → "away"
    left: (closing) => log.push(`${closing ? 'left' : 'away'}@${t / 1000}`),
    onLocked: () => locked++,
    setChecking: (v) => checking.push(v),
    now: () => t,
    isVisible: () => visible,
    setInterval: (fn, ms) => (timers.set(nextId, { at: t + ms, fn, every: ms }), nextId++),
    clearInterval: (id) => timers.delete(id as number),
    setTimeout: (fn, ms) => (timers.set(nextId, { at: t + ms, fn }), nextId++),
    clearTimeout: (id) => timers.delete(id as number),
  });
  /** Moves the fake clock forward, firing timers in order. */
  const advance = async (seconds: number) => {
    const end = t + seconds * 1000;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, v] = due;
      t = v.at;
      if (v.every) v.at += v.every;
      else timers.delete(id);
      v.fn();
      await Promise.resolve();
    }
    t = end;
    await new Promise((r) => setImmediate(r));
  };
  return {
    p, log, checking, advance,
    get locked() { return locked; },
    setVisible: (v: boolean) => { visible = v; },
  };
}

test('a shown page beats at once and then every third of the timer, only while visible', async () => {
  const r = rig(30);
  r.p.start();
  await r.advance(35);
  assert.deepEqual(r.log, ['beat@0', 'beat@10', 'beat@20', 'beat@30']);
  const r15 = rig(15);
  r15.p.start();
  await r15.advance(16);
  assert.deepEqual(r15.log, ['beat@0', 'beat@5', 'beat@10', 'beat@15']);
});

test('leaving sends one "left" signal and stops the heartbeat; the content hides once the timer has run out', async () => {
  const r = rig(30);
  r.p.start();
  await r.advance(12);
  r.setVisible(false);
  r.p.visibility(false); // tab hidden
  r.p.pageHide(); // …then closed: still one signal
  await r.advance(29);
  assert.deepEqual(r.log, ['beat@0', 'beat@10', 'left@12']);
  assert.deepEqual(r.checking.filter(Boolean), [], 'not hidden inside the timer');
  await r.advance(2);
  assert.deepEqual(r.checking.filter(Boolean), [true], 'hidden once 30 s have passed');
});

test('coming back in time: a heartbeat at once, nothing hidden, the beat resumes', async () => {
  const r = rig(30);
  r.p.start();
  r.setVisible(false);
  r.p.visibility(false);
  await r.advance(20);
  r.setVisible(true);
  r.p.visibility(true);
  await r.advance(11);
  assert.deepEqual(r.log, ['beat@0', 'left@0', 'beat@20', 'beat@30']);
  assert.ok(!r.checking.includes(true), 'never hidden');
  assert.equal(r.locked, 0);
});

test('coming back late: hidden until the server answers — locked (423) shows the PIN screen, open (another tab) shows the page', async () => {
  const late = rig(30, () => Promise.reject(Object.assign(new Error('locked'), { status: 423 })));
  late.p.start();
  await late.advance(0);
  assert.equal(late.locked, 1, 'even the first heartbeat can find it locked');
  const r = rig(30);
  r.p.start();
  r.setVisible(false);
  r.p.visibility(false);
  await r.advance(45);
  r.setVisible(true);
  r.p.visibility(true);
  await r.advance(0);
  assert.deepEqual(r.checking.slice(-2), [true, false], 'hidden, then shown again when the server said "still open"');
  assert.equal(r.locked, 0, 'the browser never locks on its own');
});

test('going to another Clevermate page sends "left" once; a stopped gate sends nothing more', async () => {
  const r = rig(60);
  r.p.start();
  await r.advance(5);
  r.p.stop();
  r.p.stop();
  r.p.visibility(false);
  await r.advance(120);
  assert.deepEqual(r.log, ['beat@0', 'away@5'], 'an ordinary call, the page is still alive');
  const hidden = rig(30);
  hidden.p.start();
  hidden.p.visibility(false);
  hidden.p.stop();
  assert.deepEqual(hidden.log, ['beat@0', 'left@0'], 'already left: no second signal');
});

test('a gate that opens in a hidden tab counts as left at once; the back-forward cache counts as coming back', async () => {
  const r = rig(30);
  r.setVisible(false);
  r.p.start();
  await r.advance(5);
  r.setVisible(true);
  r.p.pageShow(false);
  r.p.pageShow(true);
  await r.advance(0);
  assert.deepEqual(r.log, ['left@0', 'beat@5']);
});

test('a heartbeat that fails for another reason (offline) does not lock or hide', async () => {
  const r = rig(30, () => Promise.reject(Object.assign(new Error('network'), { status: 0 })));
  r.p.start();
  await r.advance(25);
  assert.equal(r.locked, 0);
  assert.ok(!r.checking.includes(true));
});
