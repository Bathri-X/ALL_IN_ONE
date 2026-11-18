/** Group G: the five role combinations shared by the account form and the server (shared/roles.ts). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMBO_LABELS, comboOf, creatableCombos, isRoleCombo, ROLE_COMBOS, splitCombo } from '../../shared/roles';

test('exactly five combinations, each with a label, and they round-trip', () => {
  assert.equal(ROLE_COMBOS.length, 5);
  assert.deepEqual(ROLE_COMBOS.map((c) => COMBO_LABELS[c]), ['Coach', 'Admin', 'Admin + Coach', 'Super Admin', 'Super Admin + Coach']);
  for (const c of ROLE_COMBOS) {
    const { role, isCoach } = splitCombo(c);
    assert.equal(comboOf(role, isCoach), c);
  }
});

test('a Coach account is always "Coach", even while its coaching is paused', () => {
  assert.equal(comboOf('coach', false), 'coach');
  assert.deepEqual(splitCombo('coach'), { role: 'coach', isCoach: true });
});

test('Super Admins create all five; Admins only Coach, Admin and Admin + Coach; coaches none', () => {
  assert.deepEqual(creatableCombos('super_admin'), ROLE_COMBOS);
  assert.deepEqual(creatableCombos('admin'), ['coach', 'admin', 'admin_coach']);
  assert.deepEqual(creatableCombos('coach'), []);
  assert.deepEqual(creatableCombos(null), []);
});

test('anything else is not an account type', () => {
  for (const bad of ['owner', 'coach_admin', '', null, 3, 'SUPER_ADMIN']) assert.equal(isRoleCombo(bad), false);
});
