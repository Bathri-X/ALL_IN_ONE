import { useCallback, useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../../lib/api';
import type { AcademyConfig, ImpactItem } from '../../../shared/academyConfig';

export interface ConfigPreview {
  errors: Record<string, string>;
  impact: ImpactItem[];
  impact_hash: string;
  blocking: boolean;
  needs_confirm: boolean;
  version: number;
}

export interface ConfigVersion {
  version: number;
  reason: string | null;
  impact: ImpactItem[];
  changed_by: string | null;
  changed_by_name: string | null;
  changed_at: string;
}

let cached: AcademyConfig | null = null;
const listeners = new Set<(c: AcademyConfig) => void>();

export async function loadAcademyConfig(force = false): Promise<AcademyConfig> {
  if (cached && !force) return cached;
  const r = await apiFetch<{ config: AcademyConfig }>('/api/academy-config');
  cached = r.config;
  listeners.forEach((l) => l(r.config));
  return r.config;
}

/** The academy configuration for forms (hours → presets, batch type names, levels). Staff pages only. */
export function useAcademyConfig() {
  const [config, setConfig] = useState<AcademyConfig | null>(cached);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    listeners.add(setConfig);
    if (!cached) loadAcademyConfig().catch((e) => setError(e.message));
    return () => {
      listeners.delete(setConfig);
    };
  }, []);
  const reload = useCallback(() => loadAcademyConfig(true).then(setConfig), []);
  return { config, error, reload };
}

export const previewAcademyConfig = (config: AcademyConfig) =>
  apiFetch<ConfigPreview>('/api/academy-config/preview', { method: 'POST', body: { config } });

export async function saveAcademyConfig(config: AcademyConfig, version: number, confirmHash: string | null, reason: string) {
  try {
    const r = await apiFetch<{ config: AcademyConfig; version: number; changed: string[] }>('/api/academy-config', {
      method: 'PUT',
      body: { config, version, confirm_hash: confirmHash, reason },
    });
    cached = r.config;
    listeners.forEach((l) => l(r.config));
    return r;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw e;
  }
}

export const listConfigVersions = () => apiFetch<{ versions: ConfigVersion[] }>('/api/academy-config/versions').then((r) => r.versions);
