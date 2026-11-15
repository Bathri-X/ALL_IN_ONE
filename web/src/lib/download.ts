import { getSupabase } from './supabase';

/** Downloads a file from the server API with the user's token (and unlock cookies) and saves it. */
export async function downloadApiFile(url: string, fallbackName: string): Promise<void> {
  const { data } = (await getSupabase()?.auth.getSession()) ?? { data: { session: null } };
  const res = await fetch(url, {
    headers: data.session ? { Authorization: `Bearer ${data.session.access_token}` } : {},
    credentials: 'same-origin',
  });
  if (!res.ok) {
    let msg = `Download failed (${res.status}).`;
    try {
      msg = (await res.json()).error || msg;
    } catch {
      /* not JSON */
    }
    throw new Error(msg);
  }
  const disp = res.headers.get('content-disposition') || '';
  const name = /filename="?([^";]+)"?/i.exec(disp)?.[1] || fallbackName;
  const blobUrl = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}
