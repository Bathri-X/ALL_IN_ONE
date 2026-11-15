import { apiFetch } from '../../lib/api';

export interface SessionStudent {
  id: string;
  full_name: string;
  level: number;
  student_code: string | null;
}
export interface ClassSession {
  id: string;
  session_key: string;
  class_date: string;
  start_time: string;
  end_time: string | null;
  coach_id: string | null;
  coach_name: string | null;
  batch_label: string | null;
  batch_type: string | null;
  level: number | null;
  level_name: string | null;
  kind: string;
  status: string;
  students: SessionStudent[];
}

export const sessionsApi = {
  mine: (q: { month?: string; from?: string; to?: string }) => apiFetch<{ sessions: ClassSession[] }>(`/api/my/sessions?${new URLSearchParams(q as any)}`),
  all: (q: { month?: string; from?: string; to?: string; date?: string; coach?: string }) =>
    apiFetch<{ sessions: ClassSession[] }>(`/api/sessions?${new URLSearchParams(Object.fromEntries(Object.entries(q).filter(([, v]) => v)) as any)}`),
  forStudent: (id: string, month: string) => apiFetch<{ sessions: ClassSession[] }>(`/api/students/${id}/sessions?month=${month}`),
};

/** "19:00:00" → "7:00 PM" */
export const clock = (t?: string | null) => {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const hh = h % 12 || 12;
  return `${hh}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
