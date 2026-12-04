import React from 'react';
import { TrackingPeriod, TrackingStats, WeekdayThemeConfig } from '../types';
import { AcademyName } from './AcademyName';

interface StatsTrackerProps {
  period: TrackingPeriod;
  onPeriodChange: (p: TrackingPeriod) => void;
  stats: TrackingStats;
  theme: WeekdayThemeConfig;
  currentDateStr: string;
}

export const StatsTracker: React.FC<StatsTrackerProps> = ({
  period,
  onPeriodChange,
  stats,
}) => {
  const periods: { id: TrackingPeriod; label: string }[] = [
    { id: 'MONTHLY', label: 'This month' },
    { id: 'YEARLY', label: 'This year' },
    { id: 'SO_FAR', label: 'So far' },
  ];

  // Format Grand total nicely (e.g. integer or with .5)
  const displayGrand = Number.isInteger(stats.grand)
    ? stats.grand.toString()
    : stats.grand.toFixed(1);

  const tiles: { id: string; label: string; value: React.ReactNode; hint: string }[] = [
    { id: 'stat-grand-count', label: 'Grand total', value: displayGrand, hint: 'G + (D ÷ 2)' },
    { id: 'stat-general-count', label: 'General classes (G)', value: stats.general, hint: '1 hour classes' },
    { id: 'stat-demo-count', label: 'Demo classes (D)', value: stats.demo, hint: 'Half a credit each' },
  ];

  return (
    <header id="class-stats-tracker" className="w-full bg-surface border border-border rounded-lg">
      <div className="p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-fg">
              <AcademyName />
            </h1>
            <p className="text-xs text-fg-muted mt-0.5">Your classes · only you see this count</p>
          </div>

          <div
            id="tracking-period-selector"
            role="tablist"
            className="flex bg-surface-muted rounded-md p-1 border border-border text-xs self-start sm:self-auto"
          >
            {periods.map((p) => {
              const isActive = period === p.id;
              return (
                <button
                  key={p.id}
                  role="tab"
                  aria-selected={isActive}
                  id={`period-btn-${p.id.toLowerCase()}`}
                  onClick={() => onPeriodChange(p.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    isActive ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-3 mt-5 gap-3 sm:gap-4">
          {tiles.map((t, i) => (
            <div key={t.id} className="bg-bg border border-border p-3 sm:p-4 rounded-md">
              <span className="block text-xs font-medium text-fg-muted">{t.label}</span>
              <span id={t.id} className={`block mt-1 text-2xl sm:text-3xl font-semibold tabular-nums ${i === 0 ? 'text-primary-700' : 'text-fg'}`}>
                {t.value}
              </span>
              <span className="block text-xs text-fg-subtle mt-0.5">{t.hint}</span>
            </div>
          ))}
        </div>
      </div>
    </header>
  );
};
