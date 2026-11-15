// Shared between the browser and the server.
// Coaches and Admins sign in with a Coach ID / username. Supabase Auth needs an email,
// so each username maps to a deterministic internal address on the reserved ".invalid"
// TLD (RFC 2606) — it can never receive mail and is never shown to users.
export const AUTH_EMAIL_DOMAIN = 'accounts.clevermate.invalid';

export const USERNAME_PATTERN = /^[A-Za-z0-9._-]{3,32}$/;
export const MIN_PASSWORD_LENGTH = 8;

export function normalizeUsername(username: string): string {
  return (username || '').trim().toLowerCase();
}

export function usernameToAuthEmail(username: string): string {
  return `${normalizeUsername(username)}@${AUTH_EMAIL_DOMAIN}`;
}

export function validatePassword(password: unknown): string | null {
  if (typeof password !== 'string') return 'Password is required.';
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > 72) return 'Password must be at most 72 characters.';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must contain at least one letter and one number.';
  }
  return null;
}
