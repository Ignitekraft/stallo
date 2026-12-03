# Stallo Website Integration - Complete Setup Guide

## 📋 Documentation Index

This folder contains complete documentation for implementing and managing 2-way syncing between Stallo and sofiajofiel.com.

### 📖 Documentation Files

| File | Purpose | For Whom |
|------|---------|----------|
| **[INTEGRATION_GUIDE.md](./INTEGRATION_GUIDE.md)** | Complete integration setup and configuration | Stallo Admins, Website Setup Team |
| **[WEBSITE_BACKEND_IMPLEMENTATION.md](./WEBSITE_BACKEND_IMPLEMENTATION.md)** | Express.js backend code examples and implementation | Backend Developers |
| **[WEBSITE_INTEGRATION_TESTING.md](./WEBSITE_INTEGRATION_TESTING.md)** | Testing procedures, debugging, and troubleshooting | QA, Developers, Support |
| **[UX_IMPROVEMENTS.md](./UX_IMPROVEMENTS.md)** | User workflows and interface improvements | Product Managers, UI/UX |

---

## 🎯 What is 2-Way Sync?

**2-way sync** means Stallo and sofiajofiel.com stay automatically synchronized:

```
When Stallo updates...        When Website updates...
├─ Product created  ────→     Product appears on website
├─ Stock decremented ───→     Website stock updates
└─ Product deleted  ────→     Website product removed

                              Website order placed ───→ Order appears in Stallo
                              Stock decremented ─────→ Stallo inventory updates
```

### Key Benefits

- ✅ **Single Source of Truth** - Inventory consistent everywhere
- ✅ **Real-Time Updates** - Changes sync within seconds
- ✅ **Automated Stock Management** - Avoid overselling
- ✅ **Unified Orders** - Website and POS orders in one place
- ✅ **Reduced Manual Work** - No manual product/order entry
- ✅ **Better Customer Experience** - Accurate availability on website

---

## ✅ Verified live status (2026-09-15)

The current verified state is:

- Signed product create requests are accepted by the live backend and return `201 Created`.
- Signed product update requests succeed with `200 OK` when the target product exists.
- Product delete requests only succeed when the product exists in the backend; otherwise the API responds with `404 Not Found`.
- The prior request-hang issue was caused by the raw-body verification pattern on the website backend and is now fixed.

The working payload contract is:

```json
{
  "id": "probe-123",
  "name": "Probe Product",
  "sku": "PROBE-123",
  "category": "General",
  "price": 1200,
  "cost": 700,
  "image": "https://example.com/probe.jpg",
  "stock": 9
}
```

This should be treated as the canonical template until the sync flow is fully signed off for production.

## 🚀 Quick Start (Choose Your Role)

### 👨‍💼 Stallo Admin
**Goal:** Configure integration in Stallo
**Time:** 5 minutes  
**Steps:**
1. Collect API credentials from backend team
2. Go to Settings → Integrations → Website Sync
3. Click "+ Add New Integration"
4. Fill in website URL, API key, and webhook secret
5. Click "Test Connection" to verify
6. Click "Save"

→ Read [INTEGRATION_GUIDE.md - Setup Instructions](./INTEGRATION_GUIDE.md#setup-instructions)

---

### 👨‍💻 Backend Developer
**Goal:** Implement API endpoints on website backend  
**Time:** 2-3 hours (depending on existing code)  
**Steps:**
1. Set up authentication middleware for API key verification
2. Create endpoints: GET/POST/PATCH/DELETE for products
3. Create endpoints: GET/POST/PATCH for orders  
4. Create webhook endpoint with signature verification
5. Test with Postman using provided collection

→ Read [WEBSITE_BACKEND_IMPLEMENTATION.md](./WEBSITE_BACKEND_IMPLEMENTATION.md)

---

### 🧪 QA / Tester
**Goal:** Verify integration works correctly  
**Time:** 1 hour  
**Steps:**
1. Follow testing checklist from WEBSITE_INTEGRATION_TESTING.md
2. Test each workflow:
   - Create product in Stallo → appears on website
   - Update stock in Stallo → website updates
   - Create order on website → appears in Stallo
3. Verify data accuracy
4. Test error scenarios

→ Read [WEBSITE_INTEGRATION_TESTING.md](./WEBSITE_INTEGRATION_TESTING.md)

---

### 📊 Product Manager
**Goal:** Understand the feature  
**Time:** 10 minutes  
**Read:** [UX_IMPROVEMENTS.md - Website Integration section](./UX_IMPROVEMENTS.md#website-integration-2-way-sync-implementation)

---

## 🔧 Setup Checklist

### Phase 1: Preparation
- [ ] Generate API credentials
- [ ] Collect Stallo webhook URL from admin
- [ ] Setup .env variables on website backend
- [ ] Create feature branch for integration code

### Phase 2: Implementation
- [ ] Create authentication middleware
- [ ] Implement GET /api/products
- [ ] Implement POST /api/products
- [ ] Implement PATCH /api/products/:id
- [ ] Implement DELETE /api/products/:id
- [ ] Implement POST /api/orders
- [ ] Implement GET /api/orders
- [ ] Implement PATCH /api/orders/:id/status
- [ ] Implement POST /api/webhooks/tapkobo (webhook receiver)
- [ ] Add webhook signature verification
- [ ] Setup error handling middleware

### Phase 3: Testing
- [ ] Test all API endpoints with Postman
- [ ] Test webhook signature verification
- [ ] Test product sync flow
- [ ] Test order sync flow
- [ ] Test stock updates
- [ ] Test error scenarios
- [ ] Load test with 1000+ products

### Phase 4: Deployment
- [ ] Deploy website backend changes
- [ ] Set environment variables in production
- [ ] Register webhook URL with Stallo
- [ ] Create integration in Stallo
- [ ] Monitor sync logs for first 24 hours
- [ ] Train staff on new workflows

### Phase 5: Monitoring
- [ ] Set up alerting for failed syncs
- [ ] Review sync logs weekly
- [ ] Monitor API performance
- [ ] Track webhook delivery success rate

---

## 🔐 Security Considerations

### API Authentication
- API Key is like a password - keep it secret
- Rotate API key every 90 days
- Use environment variables, never hardcode
- Use HTTPS only (not HTTP)

### Webhook Security
- Verify every webhook signature before processing
- Use HMAC-SHA256 signature verification
- Webhook secret should be randomly generated
- Use timing-safe comparison (not === which is vulnerable)

### Data Protection
- Sanitize all inputs from website
- Validate product/order data before storing
- Log all sync operations for audit
- Use rate limiting on API endpoints

Example secure webhook handler:

```typescript
import crypto from 'crypto';

function verifyWebhookSignature(payload, signature, secret) {
  const expected = crypto
    .createHmac('sha256', secret)
    .update(JSON.stringify(payload))
    .digest('hex');
  
  // Timing-safe comparison (prevents timing attacks)
  return crypto.timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(expected)
  );
}
```

---

## 📊 Data Flow Diagrams

### Product Creation Flow

```
Stallo Staff
    ↓
  Clicks "Create Product"
    ↓
  Fills: name, price, image, stock
    ↓
  Clicks "Save"
    ↓
  [Stallo Backend]
  ├─ Save to Stallo DB
  ├─ Fetch integration config
  ├─ Check sync enabled
    ↓
  [HTTPS Request]
  POST https://api.sofiajofiel.com/api/products
  Authorization: Bearer {api_key}
  {
    "id": "prod-123",
    "name": "Rick Owen's Boot",
    "price": 800000,
    "stock": 5,
    "image": "url"
  }
    ↓
  [Website Backend]
  ├─ Verify API key
  ├─ Validate data
  ├─ Save to MongoDB
  ├─ Return 201 Created
    ↓
  Stallo logs success
    ↓
  Staff sees "Product synced to website"
    ↓
  [Website Frontend]
  Product appears in catalog
  Customers can see & purchase
```

### Order Sync Flow

```
Customer on sofiajofiel.com
    ↓
  Adds product to cart
  Enters delivery address
  Selects payment method
    ↓
  Clicks "Place Order"
    ↓
  [Website Backend]
  ├─ Process payment
  ├─ Create order in DB
  ├─ Decrement product stock
  ├─ Generate webhook signature
  ├─ Create webhook payload
    ↓
  [HTTPS POST Webhook]
  POST https://tapkobo.supabase.co/functions/v1/website-integration/webhook
  x-webhook-signature: {hmac_signature}
  {
    "type": "order.created",
    "website": "Sofia Jofiel Store",
    "order": {
      "id": "order-web-123",
      "customer": { "name": "...", "email": "...", "phone": "..." },
      "items": [...],
      "total": 800000,
      "delivery_address": "..."
    }
  }
    ↓
  [Stallo Webhook Handler]
  ├─ Verify signature
  ├─ Parse webhook
  ├─ Create customer if needed
  ├─ Create order (source: "website")
  ├─ Decrement inventory
  ├─ Return 200 OK
    ↓
  Stallo Staff
    ↓
  Goes to Customers → Purchase History
    ↓
  Sees "Website Purchase" order
  with customer details and items
    ↓
  Can process/track in Stallo
```

---

## 🆘 Troubleshooting Quick Links

**Common Issues & Solutions:**

| Issue | Solution |
|-------|----------|
| "API returns 401 Unauthorized" | Check API key in .env, verify middleware is applied |
| "Products not appearing on website" | Check sync enabled, verify POST endpoint, check website logs |
| "Orders not appearing in Stallo" | Check webhook URL, verify signature, check webhook handler |
| "Stock not syncing" | Verify bidirectional sync enabled, check stock update webhook |
| "Webhook signature fails" | Ensure payload is JSON string, verify secret matches |

→ Full troubleshooting: [WEBSITE_INTEGRATION_TESTING.md - Debugging](./WEBSITE_INTEGRATION_TESTING.md#debugging-common-issues)

---

## 📚 Full Documentation

### For Integration Setup
See [INTEGRATION_GUIDE.md](./INTEGRATION_GUIDE.md) for:
- Complete setup instructions
- Step-by-step configuration in Stallo
- Webhook event examples
- API response codes
- Security best practices

### For Implementation
See [WEBSITE_BACKEND_IMPLEMENTATION.md](./WEBSITE_BACKEND_IMPLEMENTATION.md) for:
- Express.js code examples
- Database models
- Middleware implementation
- All API endpoints with full code
- Webhook signature verification
- Error handling patterns

### For Testing
See [WEBSITE_INTEGRATION_TESTING.md](./WEBSITE_INTEGRATION_TESTING.md) for:
- Testing checklist
- Postman collection
- Individual workflow tests
- Debugging guide
- Load testing
- Performance monitoring
- Alerting setup

### For User Experience
See [UX_IMPROVEMENTS.md](./UX_IMPROVEMENTS.md) for:
- User workflows
- System architecture
- Order display in Stallo
- Staff interface guide
- Configuration options

---

## 🎓 Learning Path

**New to this integration?** Follow this order:

1. **Start:** [INTEGRATION_GUIDE.md Overview](./INTEGRATION_GUIDE.md#overview) - Understand what 2-way sync does (5 min)
2. **Understand:** [UX_IMPROVEMENTS.md Workflows](./UX_IMPROVEMENTS.md#user-workflows) - See how it works (10 min)
3. **Plan:** Setup checklist above - Plan your implementation (15 min)
4. **Implement:** [WEBSITE_BACKEND_IMPLEMENTATION.md](./WEBSITE_BACKEND_IMPLEMENTATION.md) - Build it (2-3 hours)
5. **Test:** [WEBSITE_INTEGRATION_TESTING.md](./WEBSITE_INTEGRATION_TESTING.md) - Verify it works (1 hour)
6. **Deploy:** Follow deployment checklist in implementation guide (30 min)
7. **Monitor:** [WEBSITE_INTEGRATION_TESTING.md Monitoring](./WEBSITE_INTEGRATION_TESTING.md#monitoring) - Keep it running

---

## 📞 Support

### Getting Help

1. **Check the docs** - Most issues covered in [WEBSITE_INTEGRATION_TESTING.md](./WEBSITE_INTEGRATION_TESTING.md#troubleshooting-common-issues)
2. **Review logs** - Check Stallo sync logs and website backend logs
3. **Test manually** - Use Postman to test each endpoint
4. **Ask questions** - Contact: support@tapkobo.app

### Reporting Issues

When reporting an issue, include:
- Error message (exact text)
- Timestamp of when it happened
- What were you trying to do
- Recent sync logs
- Website backend logs (last 50 lines)
- All environment variables (redacted)

---

## 🔄 Current Status

### ✅ Completed
- Stallo webhook function (Edge Function)
- Frontend UI for integration management
- Product sync (Stallo → Website)
- Order sync (Website → Stallo)
- Stock management (bidirectional)
- Customer syncing
- Error handling and logging
- Integration monitoring

### 🚧 Ready for Implementation
- Website backend endpoints (code examples provided)
- Webhook receiver on website
- Database models
- Middleware

---

## 📋 Next Steps

1. **Backend Team:**
   - Read [WEBSITE_BACKEND_IMPLEMENTATION.md](./WEBSITE_BACKEND_IMPLEMENTATION.md)
   - Create feature branch
   - Implement endpoints
   - Create .env variables

2. **Stallo Admin:**
   - Collect API credentials from backend team
   - Go to Settings → Integrations
   - Create new integration
   - Test connection

3. **QA/Testing:**
   - Follow [WEBSITE_INTEGRATION_TESTING.md](./WEBSITE_INTEGRATION_TESTING.md)
   - Test each workflow
   - Document any issues

4. **Deployment:**
   - Deploy website changes
   - Set production environment variables
   - Configure integration in production Stallo
   - Monitor for 24 hours

---

## ✨ Key Features

- **Real-time sync** - Changes appear within seconds
- **Bidirectional** - Data flows both ways
- **Automatic stock** - No manual inventory updates
- **Webhook verified** - Secure with HMAC signatures
- **Error resilient** - Retry logic for failed syncs
- **Fully logged** - Complete audit trail
- **Tested** - Production ready

---

## 📝 Changelog

### v1.0.0 (June 2024)
- Initial release
- Product sync (bidirectional)
- Order sync (website → Stallo)
- Stock management
- Webhook support with signature verification
- Integration monitoring and logging
- Complete documentation

---

**Last Updated:** June 2024  
**Status:** Ready for Production  
**Maintained By:** Stallo Team
