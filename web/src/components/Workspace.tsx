/**
 * The original single-coach workspace (date navigation, batches, stats, WhatsApp report),
 * now scoped to the signed-in account. Layout and behaviour are unchanged from the
 * original app apart from the syllabus panel and the optional month deletion.
 */
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Plus, RefreshCw, Search, CalendarX } from 'lucide-react';
import { Batch, TrackingPeriod, UserProfile, CoachProfile, Syllabus, AppSettings, WeekdayThemeConfig, isStaffRole } from '../types';
import { getTodayString, getWeekdayName, sortBatchesByTime, parseISODate } from '../lib/dateUtils';
import { getThemeForWeekday } from '../lib/themes';
import {
  fetchAllBatches,
  upsertBatch,
  deleteBatchWithPin,
  calculateTrackingStats,
  getSavedTrackingPeriod,
  saveTrackingPeriod,
} from '../lib/storage';
import { StatsTracker } from './StatsTracker';
import { DateNavigation } from './DateNavigation';
import { BatchCard } from './BatchCard';
import { BatchModal, BatchFormData } from './BatchModal';
import { copyClassTopics } from '../lib/curriculum';
import { apiFetch } from '../lib/api';
import { DeletePinModal } from './DeletePinModal';
import { DailyReportSection } from './DailyReportSection';
import { HistorySearchModal } from './HistorySearchModal';
import { OfflineIndicator } from './OfflineIndicator';
import { SyllabusPanel } from './SyllabusPanel';
import { MonthDeleteModal } from './MonthDeleteModal';
import { MyCoachCard } from './MyCoachCard';

interface WorkspaceProps {
  profile: UserProfile;
  /** The signed-in user's coach profile (COACH role), if any. */
  coachProfile?: CoachProfile | null;
  onProfileChanged?: () => void;
  settings: AppSettings | null;
  renderNavbar?: (theme: WeekdayThemeConfig, goToToday: () => void) => React.ReactNode;
  onOpenStatus: () => void;
}

export const Workspace: React.FC<WorkspaceProps> = ({ profile, coachProfile = null, onProfileChanged, settings, renderNavbar, onOpenStatus }) => {
  const userId = profile.id;

  // 1. Timezone-aware date state (defaults to device today)
  const [currentDateStr, setCurrentDateStr] = useState<string>(getTodayString());

  // 2. Batches list
  const [batches, setBatches] = useState<Batch[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [syllabuses, setSyllabuses] = useState<Syllabus[]>([]);

  // 4. Tracking Period (persistent via localStorage)
  const [trackingPeriod, setTrackingPeriod] = useState<TrackingPeriod>(() => getSavedTrackingPeriod());

  // 5. Modals state
  const [isBatchModalOpen, setIsBatchModalOpen] = useState<boolean>(false);
  const [editingBatch, setEditingBatch] = useState<Batch | null>(null);
  const [isDeletePinModalOpen, setIsDeletePinModalOpen] = useState<boolean>(false);
  const [deletingBatch, setDeletingBatch] = useState<Batch | null>(null);
  const [isSearchModalOpen, setIsSearchModalOpen] = useState<boolean>(false);
  const [isMonthDeleteOpen, setIsMonthDeleteOpen] = useState<boolean>(false);

  // 6. 7-Day Theme calculated dynamically from the currently viewed weekday
  const currentWeekday = useMemo(() => getWeekdayName(currentDateStr), [currentDateStr]);
  const theme = useMemo(() => getThemeForWeekday(currentWeekday), [currentWeekday]);

  const statusTimer = useRef<number | undefined>(undefined);
  const flash = (msg: string, ms = 3000) => {
    setStatusMessage(msg);
    window.clearTimeout(statusTimer.current); // an older message's timer must not hide a newer one
    statusTimer.current = window.setTimeout(() => setStatusMessage(''), ms);
  };
  useEffect(() => () => window.clearTimeout(statusTimer.current), []);

  const handlePeriodChange = (newPeriod: TrackingPeriod) => {
    setTrackingPeriod(newPeriod);
    saveTrackingPeriod(newPeriod);
  };

  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      setBatches(sortBatchesByTime(await fetchAllBatches(userId)));
    } finally {
      setIsLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Filter batches for the currently selected date, sorted from morning (AM) to night (PM)
  const todayBatches = useMemo(() => {
    return sortBatchesByTime(batches.filter((b) => b.work_date === currentDateStr));
  }, [batches, currentDateStr]);

  // Live tracking stats (Grand, G, D) for the active tracking view
  const trackingStats = useMemo(
    () => calculateTrackingStats(batches, trackingPeriod, currentDateStr),
    [batches, trackingPeriod, currentDateStr]
  );

  const replaceOrAdd = (saved: Batch) =>
    setBatches((prev) => {
      const idx = prev.findIndex((b) => b.id === saved.id);
      const next = idx >= 0 ? prev.map((b) => (b.id === saved.id ? saved : b)) : [...prev, saved];
      return sortBatchesByTime(next);
    });

  // Add or Edit batch save handler (errors are shown inside the modal)
  const handleSaveBatch = async (data: BatchFormData) => {
    const batchToSave: Batch = {
      ...(editingBatch || {}),
      id: data.id || crypto.randomUUID(),
      user_id: userId,
      work_date: data.work_date,
      start_time: data.start_time,
      end_time: data.end_time,
      class_name: data.class_name,
      topic: data.topic,
      homework: data.homework,
      class_type: data.class_type,
      class_status: data.class_status,
      syllabus_id: data.syllabus_id,
      student_ids: data.student_ids,
      created_at: editingBatch ? editingBatch.created_at : new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const saved = await upsertBatch(batchToSave, userId, userId, data.topics);
    replaceOrAdd(saved);
    flash('Batch saved successfully.');
  };

  // Quick toggle between General and Demo directly from the batch card
  const handleToggleBatchType = async (batch: Batch) => {
    const newType = batch.class_type === 'demo' ? 'general' : 'demo';
    try {
      const saved = await upsertBatch(
        { ...batch, class_type: newType, homework: newType === 'demo' ? '' : batch.homework, updated_at: new Date().toISOString() },
        userId,
        userId
      );
      replaceOrAdd(saved);
    } catch (err: any) {
      flash(err.message, 5000);
    }
  };

  const handleDuplicateBatch = async (batch: Batch) => {
    try {
      const saved = await upsertBatch(
        { ...batch, id: crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
        userId,
        userId
      );
      replaceOrAdd(saved);
      // Copy its "Syllabus Covered" topics too (keeps their original names), and its students (IDs).
      await copyClassTopics(batch.id, saved.id).catch(() => undefined);
      await apiFetch(`/api/class-logs/${saved.id}/students`, { method: 'PUT', body: { from_class_log: batch.id } }).catch(() => undefined);
      flash(`Duplicated batch for ${batch.class_name}.`);
    } catch (err: any) {
      flash(err.message, 5000);
    }
  };

  // Secure delete: permission + PIN verified by the database
  const handleConfirmDelete = async (pin: string) => {
    if (!deletingBatch) return;
    await deleteBatchWithPin(deletingBatch.id, pin, userId);
    setBatches((prev) => prev.filter((b) => b.id !== deletingBatch.id));
    setDeletingBatch(null);
    flash('Batch deleted successfully.');
  };

  const canDeleteMonth = isStaffRole(profile.role) || Boolean(settings?.coach_can_delete_month);
  const refDate = parseISODate(currentDateStr);

  return (
    <div className="flex flex-col">
      {renderNavbar?.(theme, () => setCurrentDateStr(getTodayString()))}

      <StatsTracker
        period={trackingPeriod}
        onPeriodChange={handlePeriodChange}
        stats={trackingStats}
        theme={theme}
        currentDateStr={currentDateStr}
      />

      <DateNavigation
        currentDateStr={currentDateStr}
        onDateChange={(newDate) => setCurrentDateStr(newDate)}
        onGoToToday={() => setCurrentDateStr(getTodayString())}
        onOpenSearch={() => setIsSearchModalOpen(true)}
        batchCount={todayBatches.length}
        theme={theme}
      />

      {statusMessage && (
        <div className="max-w-7xl mx-auto w-full px-4 sm:px-6 pt-3">
          <div
            id="app-status-notification"
            className="rounded-lg bg-white border border-slate-200 px-4 py-2.5 text-xs text-blue-700 shadow-2xs flex items-center justify-between animate-in fade-in"
          >
            <span>{statusMessage}</span>
            <button onClick={() => setStatusMessage('')} className="text-slate-400 hover:text-slate-700 text-xs font-semibold cursor-pointer">
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:grid lg:grid-cols-12 lg:gap-6 space-y-6 lg:space-y-0">
        {/* Left Column: Batches Scheduled */}
        <div className="lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Batches Scheduled ({todayBatches.length})
              </h2>
              <span className="text-[11px] font-semibold text-slate-400">
                {todayBatches.filter((b) => b.class_type === 'general').length} General •{' '}
                {todayBatches.filter((b) => b.class_type === 'demo').length} Demo
              </span>
            </div>
            <button
              id="add-batch-top-btn"
              onClick={() => {
                setEditingBatch(null);
                setIsBatchModalOpen(true);
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-600 hover:bg-blue-700 active:scale-98 text-white shadow-2xs transition-colors cursor-pointer flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>+ ADD BATCH</span>
            </button>
          </div>

          {isLoading ? (
            <div className="p-10 text-center rounded-lg bg-white border border-slate-200 shadow-2xs flex flex-col items-center justify-center gap-2">
              <RefreshCw className="w-5 h-5 text-blue-600 animate-spin" />
              <p className="text-xs text-slate-500 font-medium">Loading daily batches...</p>
            </div>
          ) : todayBatches.length === 0 ? (
            <div id="empty-day-state" className="p-10 text-center rounded-lg bg-white border border-dashed border-slate-200 shadow-2xs space-y-3">
              <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mx-auto text-2xl">♟️</div>
              <h4 className="text-sm font-bold text-slate-800">No batches scheduled for this day</h4>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Keep your chess teaching organized. Click below to schedule your first General or Demo batch.
              </p>
              <div className="pt-2">
                <button
                  onClick={() => {
                    setEditingBatch(null);
                    setIsBatchModalOpen(true);
                  }}
                  className="px-4 py-2 rounded-lg text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-2xs transition-colors cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create First Batch</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {todayBatches.map((batch) => (
                <BatchCard
                  key={batch.id}
                  batch={batch}
                  onEdit={(b) => {
                    setEditingBatch(b);
                    setIsBatchModalOpen(true);
                  }}
                  onDuplicate={handleDuplicateBatch}
                  onRequestDelete={(b) => {
                    setDeletingBatch(b);
                    setIsDeletePinModalOpen(true);
                  }}
                  onToggleType={handleToggleBatchType}
                />
              ))}
            </div>
          )}

          {todayBatches.length > 0 && (
            <div className="pt-2">
              <button
                id="add-batch-main-btn"
                onClick={() => {
                  setEditingBatch(null);
                  setIsBatchModalOpen(true);
                }}
                className="w-full py-3 px-4 rounded-lg font-bold text-xs bg-white border border-slate-200 hover:bg-slate-50 hover:border-slate-300 text-slate-700 shadow-2xs flex items-center justify-center gap-2 transition-all cursor-pointer active:scale-98"
              >
                <Plus className="w-4 h-4 text-blue-600" />
                <span>+ ADD ANOTHER BATCH</span>
              </button>
            </div>
          )}
        </div>

        {/* Right Column: Daily Report, Syllabus & Quick Info */}
        <div className="lg:col-span-5 space-y-5">
          <DailyReportSection currentDateStr={currentDateStr} batches={batches} theme={theme} />

          <MyCoachCard
            profile={profile}
            coachProfile={coachProfile}
            batches={batches}
            onSaved={() => onProfileChanged?.()}
            onSelectDate={(date) => setCurrentDateStr(date)}
          />

          <SyllabusPanel coachId={userId} onChanged={setSyllabuses} />

          <div className="bg-white border border-slate-200 p-5 rounded-lg shadow-2xs space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-400">Workspace Information</div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Every class change is saved instantly and reflected in your WhatsApp report. Demo classes (30 mins) count as
              0.5 toward Grand Classes and are automatically omitted from daily reports.
            </p>
            <div className="pt-2 flex flex-wrap items-center gap-2">
              <button
                onClick={() => setIsSearchModalOpen(true)}
                className="px-3 py-1.5 rounded text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-colors cursor-pointer inline-flex items-center gap-1.5"
              >
                <Search className="w-3.5 h-3.5 text-blue-600" />
                <span>Search All History</span>
              </button>
              <button
                onClick={onOpenStatus}
                className="px-3 py-1.5 rounded text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-colors cursor-pointer inline-flex items-center gap-1.5"
              >
                <span>Database Status</span>
              </button>
              {canDeleteMonth && (
                <button
                  id="workspace-delete-month-btn"
                  onClick={() => setIsMonthDeleteOpen(true)}
                  className="px-3 py-1.5 rounded text-xs font-semibold bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 transition-colors cursor-pointer inline-flex items-center gap-1.5"
                >
                  <CalendarX className="w-3.5 h-3.5" />
                  <span>Delete Entire Month</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <footer className="bg-slate-900 text-slate-400 py-3 px-6 border-t border-slate-800 text-[10px] font-medium tracking-wide mt-auto">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row justify-between items-center gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
            <span className="font-bold text-slate-300 uppercase">SYNC STATUS: ONLINE (SUPABASE POSTGRESQL)</span>
            <span className="text-slate-600">•</span>
            <span>PRIVATE WORKSPACE · PROTECTED BY RLS</span>
          </div>
          <div>VERSION 2.0.0 • PIN PROTECTED ACTIONS</div>
        </div>
      </footer>

      <OfflineIndicator />

      <BatchModal
        isOpen={isBatchModalOpen}
        onClose={() => {
          setIsBatchModalOpen(false);
          setEditingBatch(null);
        }}
        onSave={handleSaveBatch}
        editingBatch={editingBatch}
        workDate={currentDateStr}
        theme={theme}
        syllabuses={syllabuses}
      />

      <DeletePinModal
        isOpen={isDeletePinModalOpen}
        batch={deletingBatch}
        coachName={profile.full_name}
        onClose={() => {
          setIsDeletePinModalOpen(false);
          setDeletingBatch(null);
        }}
        onConfirmDelete={handleConfirmDelete}
      />

      <HistorySearchModal
        isOpen={isSearchModalOpen}
        onClose={() => setIsSearchModalOpen(false)}
        batches={batches}
        onSelectDate={(date) => setCurrentDateStr(date)}
      />

      <MonthDeleteModal
        isOpen={isMonthDeleteOpen}
        onClose={() => setIsMonthDeleteOpen(false)}
        ownCoach={{ id: userId, label: `${profile.full_name} (${profile.username})` }}
        initialYear={refDate.getFullYear()}
        initialMonth={refDate.getMonth() + 1}
        onDeleted={(n) => {
          flash(`Deleted ${n} class${n === 1 ? '' : 'es'}.`);
          loadData();
        }}
      />
    </div>
  );
};
