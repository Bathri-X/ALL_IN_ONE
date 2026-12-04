import React from 'react';
import { Clock, User, BookOpen, FileText, Edit3, Trash2, Copy, Sparkles } from 'lucide-react';
import { Batch } from '../types';

interface BatchCardProps {
  batch: Batch;
  onEdit: (batch: Batch) => void;
  onDuplicate: (batch: Batch) => void;
  onRequestDelete: (batch: Batch) => void;
  onToggleType: (batch: Batch) => void;
}

export const BatchCard: React.FC<BatchCardProps> = ({
  batch,
  onEdit,
  onDuplicate,
  onRequestDelete,
  onToggleType,
}) => {
  const isDemo = batch.class_type === 'demo';

  return (
    <div
      id={`batch-card-${batch.id}`}
      className={`rounded-lg p-4 sm:p-5 border transition-colors duration-150 ${
        isDemo
          ? 'bg-primary-50/60 border-primary-200 border-l-4 border-l-primary-600 text-neutral-900'
          : 'bg-surface border-neutral-200 border-l-4 border-l-primary-600 text-neutral-900'
      }`}
    >
      {/* Top Header: Badge, Time Range + Quick Type Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-neutral-100">
        <div className="flex items-center gap-2">
          {isDemo ? (
            <span className="px-2 py-0.5 rounded text-xs font-semibold bg-primary-600 text-on-primary">
              Demo
            </span>
          ) : (
            <span className="px-2 py-0.5 rounded text-xs font-semibold bg-primary-100 text-primary-700 border border-primary-200">
              General
            </span>
          )}

          <div className="flex items-center gap-1.5 text-xs font-mono font-semibold text-neutral-600">
            <Clock className="w-3.5 h-3.5 text-neutral-400" />
            <span>
              {batch.start_time} – {batch.end_time}
            </span>
          </div>
        </div>

        {/* Small Toggle Button: [ GENERAL ] / [ DEMO ] */}
        <div className="flex items-center gap-1.5">
          <div
            id={`toggle-type-container-${batch.id}`}
            className="inline-flex rounded-md bg-neutral-100 p-0.5 border border-neutral-200 text-xs"
          >
            <button
              id={`toggle-general-${batch.id}`}
              onClick={() => {
                if (isDemo) onToggleType(batch);
              }}
              className={`px-2 py-0.5 rounded text-xs font-semibold transition-colors cursor-pointer ${
                !isDemo
                  ? 'bg-surface text-primary-600 '
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              General
            </button>
            <button
              id={`toggle-demo-${batch.id}`}
              onClick={() => {
                if (!isDemo) onToggleType(batch);
              }}
              className={`px-2 py-0.5 rounded text-xs font-semibold transition-colors cursor-pointer ${
                isDemo
                  ? 'bg-primary-600 text-on-primary '
                  : 'text-neutral-500 hover:text-primary-700'
              }`}
            >
              Demo
            </button>
          </div>
        </div>
      </div>

      {/* Main Details */}
      <div className="mt-3 space-y-2">
        {/* Student / Class */}
        <div>
          <div className="text-xs font-semibold text-neutral-400">
            Class / Student
          </div>
          <div className="text-base sm:text-lg font-semibold text-neutral-800">
            {batch.class_name}
          </div>
        </div>

        {/* Topic */}
        <div>
          <div className="text-xs font-semibold text-neutral-400">
            Topic
          </div>
          <div className="text-xs sm:text-sm text-neutral-700 font-medium">
            {batch.topic || 'No topic specified'}
          </div>
        </div>

        {/* Homework (Hidden for DEMO classes as required by prompt) */}
        {!isDemo && (
          <div className="mt-2.5 p-2.5 bg-neutral-50 border border-dashed border-neutral-200 rounded-md text-xs text-neutral-600">
            <span className="font-semibold text-neutral-700 mr-1.5">Homework:</span>
            <span>
              {batch.homework && batch.homework.trim().length > 0
                ? batch.homework
                : 'No homework assigned'}
            </span>
          </div>
        )}
      </div>

      {/* Action Footer: Edit, Duplicate, Delete */}
      <div className="mt-3.5 pt-2.5 border-t border-neutral-100 flex items-center justify-end gap-2 text-xs">
        <button
          id={`duplicate-batch-btn-${batch.id}`}
          onClick={() => onDuplicate(batch)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-neutral-500 hover:text-neutral-800 hover:bg-neutral-100 transition-colors cursor-pointer"
          title="Duplicate this batch"
        >
          <Copy className="w-3.5 h-3.5" />
          <span>Duplicate</span>
        </button>

        <button
          id={`edit-batch-btn-${batch.id}`}
          onClick={() => onEdit(batch)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-primary-600 hover:text-primary-700 hover:bg-primary-50 transition-colors cursor-pointer font-semibold"
          title="Edit batch details"
        >
          <Edit3 className="w-3.5 h-3.5" />
          <span>Edit</span>
        </button>

        <button
          id={`delete-batch-btn-${batch.id}`}
          onClick={() => onRequestDelete(batch)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-danger-500 hover:text-danger-700 hover:bg-danger-50 transition-colors cursor-pointer font-semibold"
          title="Delete class (requires the deletion PIN)"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Delete</span>
        </button>
      </div>
    </div>
  );
};
