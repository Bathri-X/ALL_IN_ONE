import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { X } from 'lucide-react';
import { PersonPicker } from './people/PersonPicker';
import { Batch, BatchType, ClassStatus, Syllabus, WeekdayThemeConfig } from '../types';
import { to12Hour, to24Hour, calculateEndTime } from '../lib/dateUtils';
import { ClassTopic, Curriculum, fetchClassTopics, fetchCurriculum, topicSummary } from '../lib/curriculum';
import { listStudentNames } from '../lib/students';
import { StudentIndex, buildStudentIndex, splitStudentNames, tidyClassName } from '../lib/studentNames';
import { ClassStudentsField } from './classForm/ClassStudentsField';
import { apiFetch } from '../lib/api';
import type { PersonOption } from '../features/people/api';
import { TopicPicker } from './classForm/TopicPicker';

/** What the form hands back on save: the class fields plus its "Syllabus Covered" topics. */
export type BatchFormData = Omit<Batch, 'id' | 'user_id' | 'created_at' | 'updated_at'> & {
  id?: string;
  topics: ClassTopic[];
};

interface BatchModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (batchData: BatchFormData) => Promise<void>;
  editingBatch?: Batch | null;
  workDate: string;
  theme: WeekdayThemeConfig;
  /** The class owner's syllabuses, offered as an optional link. */
  syllabuses?: Syllabus[];
  /** Shown in the header when an admin edits another coach's class. */
  coachName?: string;
  /** Admin scheduling: choose the instructor (active coaches only). */
  instructor?: { options: { id: string; label: string }[]; value: string; onChange: (id: string) => void };
  /** Admin scheduling: allow picking the class date. */
  allowDateChange?: boolean;
}

export const BatchModal: React.FC<BatchModalProps> = ({
  isOpen,
  onClose,
  onSave,
  editingBatch,
  workDate,
  theme,
  syllabuses = [],
  coachName,
  instructor,
  allowDateChange,
}) => {
  const [classDate, setClassDate] = useState<string>(workDate);
  const [classType, setClassType] = useState<BatchType>('general');
  const [startTime24, setStartTime24] = useState<string>('06:00');
  const [endTime24, setEndTime24] = useState<string>('07:00');
  const [className, setClassName] = useState<string>('');
  const [topics, setTopics] = useState<ClassTopic[]>([]);
  const [topicsReady, setTopicsReady] = useState<boolean>(true);
  const [curriculum, setCurriculum] = useState<Curriculum | null>(null);
  const [curriculumError, setCurriculumError] = useState<string>('');
  const [studentIndex, setStudentIndex] = useState<StudentIndex | null>(null);
  const [homework, setHomework] = useState<string>('');
  const [syllabusId, setSyllabusId] = useState<string>('');
  const [classStatus, setClassStatus] = useState<ClassStatus>('scheduled');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string>('');
  // Requirement 3: students by ID; names kept as typed (old logs, demo trial students); the text is rebuilt only when changed
  const [studentIds, setStudentIds] = useState<string[]>([]);
  const [picked, setPicked] = useState<Map<string, { name: string; level: number | null }>>(new Map());
  const [others, setOthers] = useState<string[]>([]);
  const [namesDirty, setNamesDirty] = useState(false);
  const [linksReady, setLinksReady] = useState(true);
  // Manual test 2026-11-23 ("batch not adding"): a refusal was shown only at the TOP of this long form, out of sight
  // of the Add button — it looked as if nothing happened. It is now shown next to the button too, and scrolled to.
  const bottomErrorRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (validationError) bottomErrorRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [validationError]);

  useEffect(() => {
    if (editingBatch) {
      setClassType(editingBatch.class_type);
      setStartTime24(to24Hour(editingBatch.start_time));
      setEndTime24(to24Hour(editingBatch.end_time));
      setClassName(editingBatch.class_name);
      setNamesDirty(false);
      setHomework(editingBatch.homework || '');
      setSyllabusId(editingBatch.syllabus_id || '');
      setClassStatus(editingBatch.class_status || 'scheduled');
      setClassDate(editingBatch.work_date);
    } else {
      setClassDate(workDate);
      // Default for new batch
      setClassType('general');
      const defaultStart = '06:00';
      setStartTime24(defaultStart);
      setEndTime24(calculateEndTime(defaultStart, 60));
      setClassName('');
      setStudentIds([]);
      setPicked(new Map());
      setOthers([]);
      setNamesDirty(false);
      setHomework('');
      setSyllabusId('');
      setClassStatus('scheduled');
    }
    setValidationError('');
  }, [editingBatch, isOpen, workDate]);

  // An existing class: its linked students (IDs) and, for an older log, the typed names matched to the Students list;
  // whatever does not match is kept exactly as typed.
  useEffect(() => {
    if (!isOpen || !editingBatch) return;
    let cancelled = false;
    setLinksReady(false);
    const ids = editingBatch.id && /^[0-9a-f-]{36}$/i.test(editingBatch.id)
      ? apiFetch<{ students: { student_id: string; typed_name: string | null }[] }>(`/api/class-logs/${editingBatch.id}/students`).then((r) => r.students).catch(() => [])
      : Promise.resolve([] as { student_id: string; typed_name: string | null }[]);
    ids.then((links) => {
      if (cancelled) return;
      const parsed = splitStudentNames(editingBatch.class_name, studentIndex);
      const map = new Map<string, { name: string; level: number | null }>();
      links.forEach((l) => map.set(l.student_id, { name: l.typed_name || '', level: null }));
      parsed.forEach((p) => p.student && !map.has(p.student.id) && map.set(p.student.id, { name: p.student.full_name, level: p.student.level }));
      const linkedNames = new Set([...map.values()].map((v) => v.name.toLowerCase()));
      setStudentIds([...map.keys()]);
      setPicked(map);
      setOthers(parsed.filter((p) => !p.student && !linkedNames.has(p.name.toLowerCase())).map((p) => p.typed || p.name));
      setLinksReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [editingBatch, isOpen, studentIndex]);

  // The latest official curriculum and the Students list (always fetched fresh when the form opens).
  const loadCurriculum = useCallback(() => {
    setCurriculumError('');
    setCurriculum(null);
    fetchCurriculum()
      .then(setCurriculum)
      .catch((err) => setCurriculumError(err?.message || 'Could not load the curriculum.'));
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    loadCurriculum();
    let cancelled = false;
    listStudentNames()
      .then((list) => !cancelled && setStudentIndex(buildStudentIndex(list)))
      .catch(() => !cancelled && setStudentIndex(null));
    return () => {
      cancelled = true;
    };
  }, [isOpen, loadCurriculum]);

  // Topics already saved on the class being edited. Older classes (before topics existed) keep
  // their typed topic as a manual entry so nothing is lost when they are saved again.
  useEffect(() => {
    if (!isOpen) return;
    if (!editingBatch) {
      setTopics([]);
      setTopicsReady(true);
      return;
    }
    let cancelled = false;
    setTopicsReady(false);
    fetchClassTopics(editingBatch.id)
      .then((saved) => {
        if (cancelled) return;
        setTopics(saved.length ? saved : editingBatch.topic?.trim() ? [{ kind: 'manual', name: editingBatch.topic.trim().slice(0, 200) }] : []);
      })
      .catch(() => {
        if (cancelled) return;
        setTopics(editingBatch.topic?.trim() ? [{ kind: 'manual', name: editingBatch.topic.trim().slice(0, 200) }] : []);
      })
      .finally(() => !cancelled && setTopicsReady(true));
    return () => {
      cancelled = true;
    };
  }, [editingBatch, isOpen]);

  // If every recognised student in this class is on the same level, open that level first.
  const suggestedLevel = useMemo(() => {
    const levels = new Set(
      [...picked.values()].map((p) => p.level).filter((l): l is number => l !== null)
        .concat(splitStudentNames(className, studentIndex).filter((p) => p.student).map((p) => p.student!.level))
    );
    return levels.size === 1 ? [...levels][0] : null;
  }, [picked, className, studentIndex]);

  // The syllabus list belongs to the selected instructor; drop a link that no longer applies.
  useEffect(() => {
    if (instructor && syllabusId && !syllabuses.some((s) => s.id === syllabusId)) setSyllabusId('');
  }, [instructor, syllabuses, syllabusId]);

  // When class type changes, adjust duration default if adding new batch
  const handleTypeChange = (newType: BatchType) => {
    setClassType(newType);
    if (!editingBatch) {
      const duration = newType === 'demo' ? 30 : 60;
      setEndTime24(calculateEndTime(startTime24, duration));
    }
  };

  const handleStartTimeChange = (val: string) => {
    setStartTime24(val);
    const duration = classType === 'demo' ? 30 : 60;
    setEndTime24(calculateEndTime(val, duration));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!linksReady) {
      setValidationError('Please wait, the class\'s students are still loading.');
      return;
    }
    // The readable name: the picked students (+ names kept as typed). An unchanged older class keeps its text exactly.
    const built = [...studentIds.map((id) => picked.get(id)?.name).filter(Boolean), ...others].join(', ');
    const cleanName = tidyClassName(editingBatch && !namesDirty ? className : built);
    if (classType === 'general' && studentIds.length === 0 && (!editingBatch || namesDirty)) {
      setValidationError('Pick at least one student from the Students list.');
      return;
    }
    if (!cleanName) {
      setValidationError(classType === 'demo' ? 'Pick a student, or name the trial student.' : 'Pick at least one student from the Students list.');
      return;
    }
    if (cleanName.length > 200) {
      setValidationError('The Class / Student name is too long (200 characters max).');
      return;
    }
    if (!topicsReady) {
      setValidationError('Please wait, the saved topics are still loading.');
      return;
    }
    if (topics.length === 0) {
      setValidationError('Please add at least one topic in Syllabus Covered (search the curriculum or use Others).');
      return;
    }
    if (instructor && !instructor.value) {
      setValidationError('Please choose the coach (instructor) for this class.');
      return;
    }
    if (allowDateChange && !/^\d{4}-\d{2}-\d{2}$/.test(classDate)) {
      setValidationError('Please choose a valid date.');
      return;
    }

    setValidationError('');
    setIsSubmitting(true);

    try {
      await onSave({
        id: editingBatch?.id,
        work_date: allowDateChange ? classDate : editingBatch ? editingBatch.work_date : workDate,
        start_time: to12Hour(startTime24),
        end_time: to12Hour(endTime24),
        class_name: cleanName,
        topic: topicSummary(topics),
        topics,
        homework: classType === 'demo' ? '' : homework.trim(),
        class_type: classType,
        class_status: classStatus,
        syllabus_id: syllabusId || null,
        student_ids: studentIds,
      });
      onClose();
    } catch (err: any) {
      setValidationError(err?.message || 'Failed to save batch.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const isDemo = classType === 'demo';

  return (
    <div
      id="batch-modal-backdrop"
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-overlay p-4 overflow-y-auto"
    >
      <div
        id="batch-modal-container"
        className="w-full max-w-lg rounded-lg bg-surface border border-neutral-200 p-5 sm:p-6 shadow-lg transition-colors text-neutral-900 my-4"
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
          <div className="flex items-center gap-2.5">
            <div>
              <h3 className="text-base sm:text-lg font-semibold text-neutral-900">
                {editingBatch ? 'Edit Batch' : 'Add New Batch'}
              </h3>
              <p className="text-xs text-neutral-500">
                Date: {allowDateChange ? classDate : editingBatch ? editingBatch.work_date : workDate}
                {coachName ? ` · Coach: ${coachName}` : ''}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {validationError && (
          <div className="mt-3 p-3 rounded-md bg-danger-50 border border-danger-200 text-xs text-danger-600">
            {validationError}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {(instructor || allowDateChange) && (
            <div className="grid grid-cols-2 gap-3">
              {instructor && (
                <div className={allowDateChange ? '' : 'col-span-2'}>
                  <label className="block text-xs font-semibold text-neutral-600 mb-1">
                    Coach / Instructor <span className="text-danger-500">*</span>
                  </label>
                  <PersonPicker id="batch-instructor" kind="coach" value={instructor.value || null} placeholder="Choose a coach"
                    exclude={[]} onChange={(id) => instructor.onChange(id || '')} />
                </div>
              )}
              {allowDateChange && (
                <div>
                  <label className="block text-xs font-semibold text-neutral-600 mb-1">Date <span className="text-danger-500">*</span></label>
                  <input
                    id="batch-date"
                    type="date"
                    required
                    value={classDate}
                    onChange={(e) => setClassDate(e.target.value)}
                    className="w-full rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm text-neutral-800 focus:outline-none focus:border-primary-600 font-mono"
                  />
                </div>
              )}
            </div>
          )}

          {/* Batch Type Switcher [ GENERAL ] / [ DEMO ] */}
          <div>
            <label className="block text-xs font-semibold text-neutral-600 mb-1.5">
              Batch Type
            </label>
            <div className="grid grid-cols-2 gap-2 p-1 rounded-md bg-neutral-100 border border-neutral-200">
              <button
                type="button"
                id="modal-type-general"
                onClick={() => handleTypeChange('general')}
                className={`py-2 px-3 rounded text-xs font-semibold transition-colors cursor-pointer ${
                  !isDemo
                    ? 'bg-surface text-primary-600 '
                    : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                General (1 hour)
              </button>
              <button
                type="button"
                id="modal-type-demo"
                onClick={() => handleTypeChange('demo')}
                className={`py-2 px-3 rounded text-xs font-semibold transition-colors cursor-pointer ${
                  isDemo
                    ? 'bg-primary-600 text-on-primary '
                    : 'text-neutral-600 hover:text-primary-700'
                }`}
              >
                Demo (30 min)
              </button>
            </div>
            {isDemo && (
              <p className="mt-1 text-xs text-primary-600">
                Demo batches are left out of the WhatsApp daily report and count as half a class in the grand total.
              </p>
            )}
          </div>

          {/* Time From – To */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-neutral-600 mb-1">
                Start Time
              </label>
              <div className="relative">
                <input
                  id="batch-start-time"
                  type="time"
                  required
                  value={startTime24}
                  onChange={(e) => handleStartTimeChange(e.target.value)}
                  className="w-full rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm text-neutral-800 focus:outline-none focus:border-primary-600 focus:bg-surface font-mono"
                />
              </div>
              <span className="text-xs text-neutral-500 mt-0.5 block">
                {to12Hour(startTime24)}
              </span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-neutral-600 mb-1">
                End Time
              </label>
              <div className="relative">
                <input
                  id="batch-end-time"
                  type="time"
                  required
                  value={endTime24}
                  onChange={(e) => setEndTime24(e.target.value)}
                  className="w-full rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm text-neutral-800 focus:outline-none focus:border-primary-600 focus:bg-surface font-mono"
                />
              </div>
              <span className="text-xs text-neutral-500 mt-0.5 block">
                {to12Hour(endTime24)}
              </span>
            </div>
          </div>

          {/* Students by ID (the shared picker, requirement 3); names typed earlier stay as typed */}
          <ClassStudentsField
            ids={studentIds}
            onIds={(ids: string[], people: PersonOption[]) => {
              setStudentIds(ids);
              setPicked((old) => {
                const next = new Map<string, { name: string; level: number | null }>();
                ids.forEach((id) => {
                  const p = people.find((x) => x.id === id);
                  next.set(id, p ? { name: p.full_name, level: p.level } : old.get(id) || { name: '', level: null });
                });
                return next;
              });
              setNamesDirty(true);
            }}
            others={others}
            onOthers={(names) => (setOthers(names), setNamesDirty(true))}
            allowTyped={isDemo}
            invalid={Boolean(validationError) && studentIds.length === 0}
          />

          {/* Syllabus Covered: official curriculum topics and/or manual topics */}
          <TopicPicker
            curriculum={curriculum}
            curriculumError={curriculumError}
            onRetry={loadCurriculum}
            value={topics}
            onChange={setTopics}
            suggestedLevel={suggestedLevel}
            disabled={!topicsReady}
          />

          {/* Homework (Not required/hidden for Demo as requested in prompt) */}
          {!isDemo && (
            <div>
              <label className="block text-xs font-semibold text-neutral-600 mb-1">
                Homework
              </label>
              <textarea
                id="batch-homework"
                rows={3}
                placeholder="e.g. Zugzwang (5) – All Sections"
                value={homework}
                onChange={(e) => setHomework(e.target.value)}
                className="w-full rounded-md bg-neutral-50 border border-neutral-200 px-3.5 py-2 text-sm text-neutral-900 focus:outline-none focus:border-primary-600 focus:bg-surface placeholder:text-neutral-400 resize-none"
              />
            </div>
          )}

          {/* Optional syllabus link + class status (multi-coach additions) */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-neutral-600 mb-1">Syllabus document (optional)</label>
              <select
                id="batch-syllabus"
                value={syllabusId}
                onChange={(e) => setSyllabusId(e.target.value)}
                className="w-full rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm text-neutral-800 focus:outline-none focus:border-primary-600"
              >
                <option value="">— None —</option>
                {syllabuses.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-neutral-600 mb-1">Status</label>
              <select
                id="batch-status"
                value={classStatus}
                onChange={(e) => setClassStatus(e.target.value as ClassStatus)}
                className="w-full rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm text-neutral-800 focus:outline-none focus:border-primary-600"
              >
                <option value="scheduled">Scheduled</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
          </div>

          {validationError && (
            <div ref={bottomErrorRef} role="alert" className="p-3 rounded-md bg-danger-50 border border-danger-200 text-xs text-danger-600">
              {validationError}
            </div>
          )}

          {/* Action Buttons */}
          <div className="pt-2 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-md text-xs font-semibold text-neutral-600 hover:text-neutral-900 bg-neutral-100 hover:bg-neutral-200 transition-colors"
            >
              Cancel
            </button>
            <button
              id="save-batch-submit-btn"
              type="submit"
              disabled={isSubmitting}
              className={`px-5 py-2 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                isDemo
                  ? 'bg-primary-600 hover:bg-primary-700 text-on-primary '
                  : 'bg-primary-600 hover:bg-primary-700 text-on-primary '
              }`}
            >
              {isSubmitting ? 'Saving...' : editingBatch ? 'Update Batch' : 'Add Batch'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
