/**
 * Pluggable mailer (OPEN_QUESTIONS #9). MAIL_PROVIDER = console (default, development) | resend | brevo.
 *   MAIL_API_KEY, MAIL_FROM ("Clevermate <no-reply@your-domain>"), APP_URL (links in mails).
 * Used only for Super-Admin recovery / verification mails. Never logs links in production.
 */
export interface Mail {
  to: string;
  subject: string;
  text: string;
}

const env = (k: string) => (process.env[k] || '').trim();

export function appUrl(): string {
  return (env('APP_URL') || 'http://localhost:3000').replace(/\/+$/, '');
}

export async function sendMail(mail: Mail): Promise<void> {
  const provider = env('MAIL_PROVIDER') || 'console';
  const from = env('MAIL_FROM') || 'Clevermate <no-reply@clevermate.invalid>';
  if (provider === 'console') {
    if (process.env.NODE_ENV === 'production') {
      console.error('[mail] MAIL_PROVIDER is not configured in production; recovery mail NOT sent.');
      throw new Error('E-mail is not configured on this server.');
    }
    console.log(`\n──── [dev mail] to ${mail.to} ────\nSubject: ${mail.subject}\n\n${mail.text}\n──────────────────────────────\n`);
    return;
  }
  const key = env('MAIL_API_KEY');
  if (!key) throw new Error('MAIL_API_KEY is missing.');
  let res: Response;
  if (provider === 'resend') {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text }),
    });
  } else if (provider === 'brevo') {
    const m = /^(.*)<(.+)>$/.exec(from);
    res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: m ? { name: m[1].trim(), email: m[2].trim() } : { email: from },
        to: [{ email: mail.to }],
        subject: mail.subject,
        textContent: mail.text,
      }),
    });
  } else {
    throw new Error(`Unknown MAIL_PROVIDER "${provider}".`);
  }
  if (!res.ok) {
    console.error('[mail] provider refused:', res.status, (await res.text().catch(() => '')).slice(0, 200));
    throw new Error('The e-mail could not be sent.');
  }
}
