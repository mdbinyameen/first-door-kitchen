export type SendEmail = (to: string, subject: string, text: string) => Promise<void>

/** Sends through Resend. [from] looks like "Nearmade <hello@example.com>", on a domain checked there. */
export function resendEmail(key: string, from: string, request: typeof fetch = fetch): SendEmail {
  return async (to, subject, text) => {
    const response = await request('https://api.resend.com/emails', { method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ from, to: [to], subject, text }) })
    if (!response.ok) throw new Error(`Email service answered ${response.status}: ${(await response.text()).slice(0, 300)}`)
  }
}
