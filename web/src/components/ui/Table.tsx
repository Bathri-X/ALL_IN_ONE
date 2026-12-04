import React from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { cx } from './cx';

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  render: (row: T) => React.ReactNode;
  /** Return a sortable value to make the column sortable. */
  sortValue?: (row: T) => string | number | null | undefined;
  className?: string;
  /** Hide on phone cards (still shown in the desktop table). */
  hideOnMobile?: boolean;
  align?: 'left' | 'right' | 'center';
}

/**
 * Data table that turns into stacked cards on phones (NAVIGATION.md → page anatomy).
 */
export function Table<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  empty,
  initialSort,
  rowClassName,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  empty?: React.ReactNode;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
  rowClassName?: (row: T) => string | undefined;
}) {
  const [sort, setSort] = React.useState(initialSort || null);
  const sorted = React.useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return rows;
    const get = col.sortValue;
    return [...rows].sort((a, b) => {
      const va = get(a);
      const vb = get(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      const r = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return sort.dir === 'asc' ? r : -r;
    });
  }, [rows, sort, columns]);

  if (rows.length === 0 && empty) return <>{empty}</>;

  const toggle = (c: Column<T>) => {
    if (!c.sortValue) return;
    setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: c.key, dir: 'asc' }));
  };
  const alignClass = (a?: string) => (a === 'right' ? 'text-right' : a === 'center' ? 'text-center' : 'text-left');

  return (
    <>
      {/* Desktop / tablet */}
      <div className="hidden md:block overflow-x-auto bg-surface border border-border rounded-lg">
        <table className="w-full text-sm tabular-nums">
          <thead className="bg-surface-muted text-fg-muted">
            <tr>
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className={cx('px-3 py-2 font-medium text-xs whitespace-nowrap', alignClass(c.align), c.sortValue && 'cursor-pointer select-none hover:text-fg', c.className)}
                  onClick={() => toggle(c)}
                  aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  <span className="inline-flex items-center gap-1">
                    {c.header}
                    {sort?.key === c.key && (sort.dir === 'asc' ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />)}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr
                key={rowKey(row)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={cx('border-t border-border', onRowClick && 'cursor-pointer hover:bg-surface-muted', rowClassName?.(row))}
              >
                {columns.map((c) => (
                  <td key={c.key} className={cx('px-3 py-[var(--cm-row-y)] align-middle text-fg', alignClass(c.align), c.className)}>
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Phone: cards */}
      <ul className="md:hidden space-y-2">
        {sorted.map((row) => (
          <li
            key={rowKey(row)}
            onClick={onRowClick ? () => onRowClick(row) : undefined}
            className={cx('bg-surface border border-border rounded-lg p-3 space-y-1.5', onRowClick && 'cursor-pointer active:bg-surface-muted', rowClassName?.(row))}
          >
            {columns
              .filter((c) => !c.hideOnMobile)
              .map((c, i) => (
                <div key={c.key} className={cx('flex justify-between gap-3 text-sm', i === 0 && 'font-semibold')}>
                  {i > 0 && <span className="text-fg-muted text-xs shrink-0">{c.header}</span>}
                  <span className={cx('min-w-0', i > 0 && 'text-right')}>{c.render(row)}</span>
                </div>
              ))}
          </li>
        ))}
      </ul>
    </>
  );
}
