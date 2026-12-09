/**
 * Review reminders (both modes). The server only knows the due date the owner chose, never what is in
 * the vault. One email per due period; marking the vault reviewed resets it.
 */
import { appendAudit } from './audit.ts'
import { linkFor, sendMail, type AppContext } from './context.ts'
import { featuresFor, type Mode } from '@vault/shared'

export async function sweepReviewReminders(ctx: AppContext): Promise<number> {
  const tenants = await ctx.db.admin.query<{ id: string; domain: string; name: string; mode: Mode }>('select id, domain, name, mode from tenants')
  let sent = 0
  for (const t of tenants.rows) {
    sent += await ctx.db.withTenant(t.id, async (q) => {
      const now = ctx.clock.now()
      const due = await q.query<{ vault_id: string; email: string; display_name: string }>(
        `update vault_metadata m set review_reminder_sent_at = $1
           from users u
          where u.id = m.owner_user_id and m.next_review_at <= $1 and m.review_reminder_sent_at is null
          returning m.vault_id, u.email, u.display_name`,
        [now],
      )
      for (const v of due.rows) {
        await sendMail(
          q,
          t.id,
          v.email,
          'Time to review your digital asset vault',
          `Hi ${v.display_name},\n\nIt's time for your regular check of your vault at ${t.name}. New accounts, closed accounts, a new exchange or hardware wallet? Your executor can only find what's recorded.\n\nIt takes a few minutes: ${linkFor(ctx, t.domain, '/vault')}`,
        )
        if (featuresFor(t.mode).auditLog) await appendAudit(q, t.id, now, { actor: 'platform:reminders', action: 'review_reminder_sent', vaultId: v.vault_id })
      }
      return due.rows.length
    })
  }
  return sent
}
