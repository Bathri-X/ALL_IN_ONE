import { WeekdayName, WeekdayThemeConfig } from '../types';

/**
 * Clevermate uses ONE neutral accent for every day. The old per-weekday colour themes were part of
 * the previous product's look and were removed (CLAUDE.md rule 1). All classes below resolve to
 * design tokens (src/styles/tokens.css), so re-branding never touches this file.
 *
 * The function keeps its old signature so the ported workspace screens did not need rewriting.
 */
export const NEUTRAL_THEME: Omit<WeekdayThemeConfig, 'name'> = {
  colorName: 'Neutral',
  accentColor: 'var(--cm-primary)',
  borderClass: 'border-border',
  badgeClass: 'bg-primary-50 text-primary-700 border-primary-200 font-semibold',
  buttonClass: 'bg-primary hover:bg-primary-hover text-on-primary border-primary-600 shadow-sm',
  headerGlowClass: 'from-primary-600 via-primary-700 to-primary-800',
  cardAccentClass: 'border-l-4 border-primary-600',
  textAccentClass: 'text-primary-700',
  subtleBgClass: 'bg-surface-muted',
  headerBgClass: 'bg-primary-700',
  cardLeftBorderClass: 'border-primary-600',
};

export function getThemeForWeekday(weekday: WeekdayName): WeekdayThemeConfig {
  return { name: weekday, ...NEUTRAL_THEME };
}
