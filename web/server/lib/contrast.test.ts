/**
 * Fix plan step 4: the design tokens stay readable for every academy accent in light and dark (WCAG AA, 4.5:1).
 * The check reads src/styles/tokens.css itself (scripts/check-contrast.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACCENT_IDS, contrastFailures, ratio } from '../../scripts/check-contrast';

test('the contrast check really reads the token file (a stricter limit finds pairings below it)', () => {
  assert.ok(contrastFailures(21).length > 0, 'nothing is 21:1 except black on white, so a 21:1 limit must fail');
  assert.ok(contrastFailures(7).length > 0, 'some secondary text sits between 4.5 and 7');
  assert.equal(ratio('#ffffff', '#000000').toFixed(1), '21.0');
});

test('every accent × light / dark: buttons, links, badges, menu and secondary text reach 4.5:1', () => {
  assert.equal(ACCENT_IDS.length, 6);
  assert.deepEqual(contrastFailures(4.5), []);
});
