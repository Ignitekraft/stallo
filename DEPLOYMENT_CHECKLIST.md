# Stallo Deployment Checklist

Follow this checklist when deploying Stallo to production.

## Pre-Deployment Setup

### 1. Resend Account Setup ✓
- [ ] Create account at https://resend.com
- [ ] Verify email in Resend (check verification email)
- [ ] Get API key from Settings → API Keys
- [ ] Keep the API key safe (never share publicly)

### 2. Optional: Domain Verification
- [ ] Add your domain to Resend (for custom sender email)
- [ ] Complete DNS verification in Resend dashboard
- [ ] Wait for DNS propagation (can take 24-48 hours)

### 3. Vercel Deployment Setup
- [ ] Push code to GitHub repository
- [ ] Connect GitHub to Vercel
- [ ] Create new Vercel project
- [ ] Link to GitHub repository

## Environment Variables

### Add to Vercel Project

1. Go to Vercel Dashboard → Your Project → Settings → Environment Variables

2. Add these variables:

#### Production Environment

| Name | Value | Source |
|------|-------|--------|
| `RESEND_API_KEY` | `re_xxxxx...` | From Resend dashboard |
| `TENANT_FALLBACK_FROM_EMAIL` | `receipts@ignitekraft.com` | System default |
| `IGNITEKRAFT_FROM_EMAIL` | `noreply@ignitekraft.com` | System default |
| `IGNITEKRAFT_FROM_NAME` | `Ignitekraft` | System default |
| `SUPABASE_URL` | Your Supabase URL | From Supabase project |
| `SUPABASE_SERVICE_ROLE_KEY` | Your service role key | From Supabase settings |
| `APP_PUBLIC_URL` | `https://your-domain.com` | Your app domain |

3. For each variable:
   - [ ] Set value
   - [ ] Select "Production"
   - [ ] Click "Save"

#### Preview Environment (Optional)
- [ ] Repeat above for Preview environment to test in staging

#### Development Environment (Optional)
- [ ] Repeat above for Development environment

## Deployment Steps

### 1. First Deployment
- [ ] Push initial code to main branch
- [ ] Vercel automatically builds and deploys
- [ ] Check build status in Vercel dashboard
- [ ] Verify deployment is successful

### 2. Testing
- [ ] Access app at your Vercel URL
- [ ] Complete setup wizard with test business info
- [ ] Go through email setup flow
- [ ] Verify sender email is recognized
- [ ] Perform a test order
- [ ] Check if receipt email was sent
- [ ] Verify email appears in Resend dashboard

### 3. Production Verification
- [ ] Check email logs: `SELECT * FROM email_log WHERE kind = 'receipt'`
- [ ] Verify sent emails have correct business branding
- [ ] Check that receipts are being delivered to customers
- [ ] Monitor for any email sending errors

## Troubleshooting

### Emails not sending
1. [ ] Verify `RESEND_API_KEY` is set in Vercel
2. [ ] Check Vercel function logs for errors
3. [ ] Verify sender email format is valid
4. [ ] Check Resend dashboard for quota/rate limits

### Build failures
1. [ ] Check Vercel build logs
2. [ ] Verify all environment variables are set
3. [ ] Check for TypeScript errors
4. [ ] Clear Vercel cache and redeploy

### Email verification errors
1. [ ] Verify `LOVABLE_API_KEY` is set correctly
2. [ ] Check network connectivity to Resend API
3. [ ] Review email_log table for specific errors

## Rollback Plan

If something goes wrong:
1. [ ] Go to Vercel project → Deployments
2. [ ] Find the last working deployment
3. [ ] Click "Redeploy"
4. [ ] Verify functionality is restored

## Post-Deployment

### 1. Monitor
- [ ] Watch Vercel dashboard for errors
- [ ] Monitor Resend dashboard for email statistics
- [ ] Check database email_log table for failed sends

### 2. Document
- [ ] Record your Resend API key location (secure storage)
- [ ] Document custom domain setup (if done)
- [ ] Save environment variable configuration

### 3. Security
- [ ] Never expose `RESEND_API_KEY` in frontend code
- [ ] Never commit environment variables to Git
- [ ] Rotate API keys periodically
- [ ] Use Vercel's "Environment Variables" for all secrets

### 4. Maintenance
- [ ] Set up monitoring alerts
- [ ] Regular backup of Supabase data
- [ ] Review email logs periodically
- [ ] Keep dependencies updated

## Useful Links

- Resend Dashboard: https://resend.com/dashboard
- Resend Documentation: https://resend.com/docs
- Vercel Dashboard: https://vercel.com/dashboard
- Supabase Dashboard: https://supabase.com/dashboard

## Contact & Support

For issues or questions:
1. Check RESEND_BACKEND_SETUP.md for detailed info
2. Review Resend documentation
3. Check Vercel logs
4. Contact Ignitekraft support team
