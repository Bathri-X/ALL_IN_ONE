/**
 * Features whose code is deployed but switched off until their phase is reported and the owner says OK.
 * The screen hides them and the server refuses them, so nobody turns one on by accident (DECISIONS 2026-11-23).
 */

/** Group H, phase H3 (Engine v2: Engine version shadow / v2, Compare v1 and v2, Build with v2). Off until H3 is reported. */
export const ENGINE_V2_SWITCHABLE = false;

export const ENGINE_V2_OFF_MESSAGE = 'Engine v2 is not switched on yet (engine phase H3). Nothing was changed.';
