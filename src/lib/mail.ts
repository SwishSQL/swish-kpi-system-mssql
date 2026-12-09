import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

// Sending mail - the same mailbox and settings as SWiSH PMO. Settings come from
// the server's .env only, never from code or the database:
//   SMTP_HOST (smtp.office365.com), SMTP_PORT (587), SMTP_USER, SMTP_PASS,
//   MAIL_FROM (defaults to SMTP_USER), APP_URL (the link put in emails).
// Microsoft 365 on port 587 takes STARTTLS: TLS is required unless
// SMTP_INSECURE=1, which exists for local development only.

/** A setting as typed: spaces, line breaks and one pair of quotes around it are dropped. */
function setting(name: string): string {
  return (process.env[name] ?? '').trim().replace(/^(["'])(.*)\1$/s, '$2').trim();
}

export function mailEnabled(): boolean {
  return Boolean(setting('SMTP_HOST') && setting('SMTP_USER') && setting('SMTP_PASS'));
}

/** The public address of the app, for links in an email. */
export function appBase(): string {
  return (setting('APP_URL') || 'https://kpi.swishhh.net').replace(/\/$/, '');
}

let transport: Transporter | null = null;
function getTransport(): Transporter {
  const insecure = process.env.SMTP_INSECURE === '1';
  const port = Number(setting('SMTP_PORT') || 587);
  transport ??= nodemailer.createTransport({
    host: setting('SMTP_HOST'),
    port,
    secure: port === 465,
    requireTLS: !insecure,
    ignoreTLS: insecure,
    auth: { user: setting('SMTP_USER'), pass: setting('SMTP_PASS') },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return transport;
}

export async function sendMail(m: { to: string; subject: string; text: string; html: string }): Promise<void> {
  if (!mailEnabled()) throw new Error('Email is not set up on this server (SMTP_HOST, SMTP_USER and SMTP_PASS in .env).');
  await getTransport().sendMail({
    from: setting('MAIL_FROM') || setting('SMTP_USER'),
    to: m.to,
    subject: m.subject,
    text: m.text,
    html: m.html,
  });
}
