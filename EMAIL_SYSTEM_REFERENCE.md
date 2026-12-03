# Email System Quick Reference

Quick reference for Stallo email system architecture and configuration.

## System Architecture

```
User (Frontend) 
  ↓
Setup Wizard: Enters sender name & email
  ↓
Supabase Edge Function (send-receipt-email, etc.)
  ↓
sendEmail() from _shared/email.ts
  ↓
Resend API (Direct)
  ↓
Customer Email ✓
```

## Key Files

| File | Purpose |
|------|---------|
| `src/pages/SetupWizard.tsx` | Frontend setup UI (no API key input) |
| `supabase/functions/send-receipt-email/` | Sends order receipts |
| `supabase/functions/send-service-invoice-email/` | Sends service invoices |
| `supabase/functions/_shared/email.ts` | Core email sending utility |
| `supabase/functions/verify-resend/` | Verifies backend email config |
| `RESEND_BACKEND_SETUP.md` | Detailed setup guide |
| `DEPLOYMENT_CHECKLIST.md` | Production deployment steps |

## Environment Variables

Required for email to work:

```bash
RESEND_API_KEY=re_xxxxx...          # From Resend dashboard
SUPABASE_URL=...                    # Supabase project URL
SUPABASE_SERVICE_ROLE_KEY=...       # Supabase service role
```

## Email Functions

| Function | Purpose | Triggered By |
|----------|---------|--------------|
| `send-receipt-email` | Order receipts | Order creation, manual trigger |
| `send-service-invoice-email` | Service invoices | Service booking creation |
| `send-debt-reminder` | Debt reminders | Scheduled, manual |
| `send-eod-report` | End of day reports | Scheduled, manual |
| `send-scheduled-report` | Low-stock and dead-stock alerts | Scheduled report job |
| `send-team-invite` | Team invitations | User adds team member |
| `platform-update-org-plan` | Plan change notices | Platform admin updates a plan |
| `request-delete-organization` | Deletion confirmation | Organization owner requests deletion |

All transactional templates use the shared purple email shell and layout helpers in `supabase/functions/_shared/email.ts`.

## Database Tables

| Table | Purpose |
|-------|---------|
| `email_log` | Log of all sent emails (for audit/retry) |
| `organization_settings` | Stores sender email/name per business |

## Email Log Queries

```sql
-- Check receipt emails sent for an organization
SELECT * FROM email_log 
WHERE kind = 'receipt' 
AND organization_id = 'org-id'
ORDER BY created_at DESC;

-- Check for failed emails
SELECT * FROM email_log 
WHERE status = 'failed'
ORDER BY created_at DESC;

-- Check latest email for an order
SELECT * FROM email_log 
WHERE provider_id = 'order-id' 
LIMIT 1;
```

## Frontend Setup Flow

1. User opens setup wizard
2. Enters business information
3. Email setup step:
   - Enters sender name (e.g., "Sofia Jofiel Receipts")
   - Enters sender email (e.g., "receipts@sofajofiel.com")
   - No API key input (removed from frontend)
4. Auto-send toggle for email receipts
5. Review and complete

## Security Notes

✓ API key managed server-side only
✓ No API key exposure in browser
✓ Environment variables in Vercel/Supabase
✓ Email logs auditable and traceable
✓ Domain verification optional but recommended

## Common Tasks

### Send a test email

```bash
curl -X POST https://your-project.supabase.co/functions/v1/send-receipt-email \
  -H "Authorization: Bearer YOUR_ANON_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "organizationId": "org-123",
    "orderId": "order-456",
    "recipientEmail": "customer@example.com",
    "customerName": "John Doe",
    "items": [{"name": "Product", "quantity": 1, "unitPrice": 1000, "subtotal": 1000}],
    "subtotal": 1000,
    "tax": 100,
    "discount": 0,
    "total": 1100
  }'
```

### Check if emails are sending

```sql
-- Check logs
SELECT COUNT(*), status FROM email_log 
WHERE kind = 'receipt' 
AND created_at > NOW() - INTERVAL '1 hour'
GROUP BY status;
```

### Debug email issues

1. Check Vercel function logs
2. Review email_log table in Supabase
3. Check Resend dashboard for API errors
4. Verify environment variables are set
5. Confirm sender email format is valid

## Deployment Environments

### Development
- Use local `.env.local` file
- Can be test Resend account
- Function logs in terminal

### Staging/Preview
- Vercel Preview deployment
- Separate environment variables (optional)
- Test before production

### Production
- Vercel Production deployment
- Production Resend account
- Monitor email metrics in Resend dashboard

## Troubleshooting

| Issue | Check |
|-------|-------|
| "Email service not configured" | RESEND_API_KEY env var |
| "Email gateway not configured" | LOVABLE_API_KEY env var |
| "Sender email not configured" | User needs to enter email in setup |
| Emails not received | Check spam folder, verify email address |
| High bounce rate | Check sender domain reputation in Resend |

## Resources

- Resend Docs: https://resend.com/docs
- Supabase Edge Functions: https://supabase.com/docs/guides/functions
- Email HTML Best Practices: https://resend.com/blog/email-design-best-practices

## Code Examples

### Get organization sender settings

```typescript
const { data: settings } = await supabase
  .from("organization_settings")
  .select("sender_email, sender_name, business_name")
  .eq("organization_id", orgId)
  .single();
```

### Build and send an email

```typescript
import { sendEmail } from "../_shared/email.ts";

const result = await sendEmail({
  from: `"${settings.sender_name}" <${settings.sender_email}>`,
  to: customerEmail,
  subject: `Receipt - ${settings.business_name}`,
  html: emailHtml,
  replyTo: settings.email,
});
```

### Log email send

```typescript
await supabase.from("email_log").insert({
  kind: "receipt",
  organization_id: orgId,
  provider_id: orderId,
  recipient: customerEmail,
  status: "sent",
  email_id: result.id,
});
```
