import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emailSuggestion, phoneProblem } from '../../shared/contactRules';

test('phone numbers: 10 digits, 0 + 10, 91 + 10, or + country code; 9 digits refused (manual test 2026-11-23)', () => {
  for (const ok of ['9876543210', '98765 43210', '09876543210', '919876543210', '+91 98765 43210', '+91-98765-43210', '(044) 2456 7890', '+44 20 7946 0958', '+1 415 555 0100'])
    assert.equal(phoneProblem(ok), null, ok);
  for (const bad of ['987654321', '98765432101', '+91 9876543', '+91 98765432100', '12345', '+12 3456', '98765-4321x', 'phone'])
    assert.ok(phoneProblem(bad), bad);
  assert.equal(phoneProblem(''), null, 'empty is a "required" question, not a format one');
});

test('e-mail typos in common providers get a suggestion; real domains are left alone', () => {
  assert.equal(emailSuggestion('student@gmal.com'), 'student@gmail.com');
  assert.equal(emailSuggestion('student@gmial.com'), 'student@gmail.com');
  assert.equal(emailSuggestion('student@gmail.con'), 'student@gmail.com');
  assert.equal(emailSuggestion('student@yahooo.com'), 'student@yahoo.com');
  assert.equal(emailSuggestion('student@hotmial.com'), 'student@hotmail.com');
  for (const fine of ['student@gmail.com', 'student@yahoo.co.in', 'student@acme.com', 'student@school.edu.in', 'student@mail.com', 'not-an-email'])
    assert.equal(emailSuggestion(fine), null, fine);
});
