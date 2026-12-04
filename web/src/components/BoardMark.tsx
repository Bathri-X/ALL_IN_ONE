import React from 'react';
import { academyInitials } from '../lib/branding';
import { cx } from './ui';

/**
 * The academy's mark: four board squares, the academy's two initials on the dark ones (fix plan step 4).
 * The dark squares take the academy's accent, so the mark follows Settings → Academy → Colour.
 */
export const BoardMark: React.FC<{ name: string; size?: 'sm' | 'lg'; className?: string }> = ({ name, size = 'sm', className }) => {
  const [a, b = ''] = academyInitials(name).split('');
  const cell = size === 'lg' ? 'w-6 h-6 text-sm' : 'w-4 h-4 text-xs';
  const dark = 'bg-primary text-on-primary flex items-center justify-center font-semibold leading-none';
  const light = 'bg-primary-100';
  return (
    <span className={cx('inline-grid grid-cols-2 rounded-md overflow-hidden shrink-0 select-none', className)} aria-hidden>
      <span className={cx(cell, dark)}>{a}</span>
      <span className={cx(cell, light)} />
      <span className={cx(cell, light)} />
      <span className={cx(cell, dark)}>{b}</span>
    </span>
  );
};
