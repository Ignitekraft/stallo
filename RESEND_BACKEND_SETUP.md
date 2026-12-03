# Resend Backend Setup Guide

This document outlines how Stallo handles email delivery through Resend on the backend, without exposing API keys to users.

## Architecture Overview

- **Frontend**: Users provide business sender name and email address only (no API keys)
- **Backend**: Resend API is configured in environment variables
- **Delivery**: All emails are sent through Supabase Edge Functions calling Resend API directly
- **Accountability**: Email logs track all sent receipts

## Backend Requirements

### 1. Resend API Key

You need a Resend API key to enable email functionality.

**Get your API key:**
1. Go to [Resend Dashboard](https://resend.com)
2. Create an account if you don't have one
3. Navigate to Settings → API Keys
4. Create a new API token (keep it secret)

### 2. Environment Variables

Configure these in your deployment platform (Vercel, Supabase, etc.):

```bash
# Resend Email Service
RESEND_API_KEY=re_xxxxxxxxxxxxx

# Fallback sender email (if tenant email is not verified)
TENANT_FALLBACK_FROM_EMAIL=receipts@yourdomain.com

# Your company sender details
IGNITEKRAFT_FROM_EMAIL=noreply@ignitekraft.com
IGNITEKRAFT_FROM_NAME=Ignitekraft
```

### 3. Vercel Configuration

To set environment variables in Vercel:

1. Go to your Vercel project dashboard
2. Navigate to **Settings** → **Environment Variables**
3. Add each variable:
   - Name: `RESEND_API_KEY`
   - Value: Your Resend API key
   - Environments: Select appropriate (Production, Preview, Development)
4. Click "Save"

Repeat for other environment variables.

### 4. Supabase Edge Functions

The functions in `supabase/functions/` automatically use these environment variables:

- `send-receipt-email`: Sends order receipts to customers
- `send-debt-reminder`: Sends debt reminders
- `send-eod-report`: Sends end-of-day reports
- `send-team-invite`: Sends team invitations

All these functions use the shared `sendEmail` utility which calls Resend API directly.

## Email Sending Flow

```
1. User creates an order → system triggers send-receipt-email
2. Function retrieves organization settings (sender name, email, colors, etc.)
3. Function builds HTML email template with business branding
4. Function calls sendEmail() from _shared/email.ts
5. sendEmail() calls Resend API directly with RESEND_API_KEY
6. Resend delivers email to customer
7. Log entry created in email_log table for audit trail
```

## Email Verification (Domain)

For best deliverability, users can verify their email domain in Resend:

1. In Resend dashboard, go to "Domains"
2. Add their business domain
3. Follow verification steps (DNS records)
4. Once verified, they can use `sender@theirdomain.com` instead of fallback

The backend automatically detects verified domains via `sender_domain_verified` field.

## Testing

To test email sending locally:

```bash
# Ensure environment variables are set
echo $RESEND_API_KEY

# Deploy a function to Supabase
supabase functions deploy send-receipt-email --no-verify-jwt

# Test via curl or your app
curl -X POST http://localhost:54321/functions/v1/send-receipt-email \
  -H "Content-Type: application/json" \
  -d '{
    "organizationId": "your-org-id",
    "orderId": "order-123",
    "recipientEmail": "test@example.com",
    "customerName": "John Doe",
    "items": [{"name": "Product", "quantity": 1, "unitPrice": 100, "subtotal": 100}],
    "subtotal": 100,
    "tax": 10,
    "discount": 0,
    "total": 110
  }'
```

## Frontend Behavior

### Before (User-Provided API)
- User had to provide Resend API key in setup wizard
- Security risk: API key exposed in frontend storage
- Email step required verification

### After (Backend-Managed)
- User provides only: sender name, sender email
- Backend uses centralized Resend API key
- Email step simply requires valid sender details
- Automatic email delivery (no verification needed in UI)

## Environment Variable Safety

⚠️ **Important Security Notes:**

- Never commit `.env` files to version control
- `RESEND_API_KEY` must only exist in:
  - Vercel Environment Variables (production, preview, development)
  - Local `.env` file (never committed)
  - Supabase Secrets (if using Edge Functions directly)
- The API key is never sent to the frontend
- Edge Functions run server-side with secure access to environment variables

## Architecture Advantages

✅ **Direct Integration**: No intermediate gateways or proxies
✅ **Simplified**: Fewer dependencies and moving parts
✅ **Secure**: API key stored only in backend environment
✅ **Independent**: Supabase and Resend work independently
✅ **Maintainable**: Single source of truth for email delivery

## Troubleshooting

### Emails not sending
1. Verify `RESEND_API_KEY` is set correctly
2. Check email logs in Supabase: `SELECT * FROM email_log WHERE kind = 'receipt'`
3. Verify sender email is valid format
4. Check Resend dashboard for quota/limits

### Domain verification issues
1. Ensure DNS records are properly propagated (can take 24-48 hours)
2. Use Resend's domain verification tool to debug
3. Fall back to `TENANT_FALLBACK_FROM_EMAIL` while troubleshooting

### API errors
1. Verify `RESEND_API_KEY` format (should start with `re_`)
2. Check key hasn't been revoked in Resend dashboard
3. Review Edge Function logs for detailed errors

## Next Steps

1. ✅ Set up Resend account
2. ✅ Get API key from Resend
3. ✅ Configure environment variables in Vercel
4. ✅ Deploy Edge Functions
5. ✅ Test email sending
6. ✅ Monitor email logs in production

For more info: [Resend Documentation](https://resend.com/docs)
