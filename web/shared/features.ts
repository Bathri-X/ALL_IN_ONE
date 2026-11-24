/**
 * Features whose code is deployed but switched off until their phase is reported and the owner says OK.
 * The screen hides them and the server refuses them, so nobody turns one on by accident (DECISIONS 2026-11-23).
 */

/**
 * Group H, phase H3 — Engine v2 in SHADOW mode: Settings → Engine rules → Engine version v1 | shadow, "Compare v1 and
 * v2" and v2's proposal (who would get a different schedule, why, alternatives, the WhatsApp texts). Applies nothing.
 * On since the H3 report (2026-11-24).
 */
export const ENGINE_V2_SHADOW = true;

/**
 * Engine v2 WRITING a month: Engine version "v2", "Build <month> with v2" and "Apply this plan" (draft months only,
 * only the exact plan shown, audited). Owner Q85 (2026-11-24): on before the switch-over check (H8); v1 stays the default.
 */
export const ENGINE_V2_APPLY = true;

export const ENGINE_V2_OFF_MESSAGE = 'Engine v2 is not switched on yet (engine phase H3). Nothing was changed.';
export const ENGINE_V2_APPLY_OFF_MESSAGE =
  'Engine v2 does not write months yet: that comes with the switch-over check (engine phase H8). Nothing was changed — use Compare (shadow mode) until then.';

/** Which Engine version values the server accepts in Settings → Engine rules. */
export function engineVersionAllowed(v: string): boolean {
  if (v === 'v1') return true;
  if (v === 'shadow') return ENGINE_V2_SHADOW;
  if (v === 'v2') return ENGINE_V2_APPLY;
  return false;
}
