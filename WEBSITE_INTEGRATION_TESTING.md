# Website Integration - Testing & Troubleshooting Guide

## Testing Checklist

### Pre-Integration Tests

- [ ] Website backend API endpoints are deployed
- [ ] All environment variables are set
- [ ] HTTPS is enabled on all endpoints
- [ ] Database connections work
- [ ] Error logging is configured

### Setup Verification Tests

#### 1. API Key Verification

```bash
# Test that your API key is accessible
curl -X GET https://api.sofiajofiel.com/api/products \
  -H "Authorization: Bearer YOUR_API_KEY"

# Should return 200 and product list (even if empty)
# Should NOT return 401 Unauthorized
```

#### 2. Webhook Secret Verification

Generate test signature:

```bash
node << 'EOF'
const crypto = require('crypto');
const secret = process.env.TAPKOBO_WEBHOOK_SECRET;
const payload = JSON.stringify({
  type: "product.updated",
  website: "Sofia Jofiel Store",
  data: { id: "test-123", name: "Test Product" }
});

const signature = crypto
  .createHmac('sha256', secret)
  .update(payload)
  .digest('hex');

console.log('Signature:', signature);
console.log('Payload:', payload);
EOF
```

#### 3. Endpoint Response Tests

```bash
# Test 1: GET /api/products (should work before auth setup)
curl -X GET https://api.sofiajofiel.com/api/products

# Test 2: POST /api/products (requires auth)
curl -X POST https://api.sofiajofiel.com/api/products \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "test-prod-001",
    "name": "Test Product",
    "sku": "TEST-001",
    "price": 100000,
    "stock": 10
  }'

# Should return 201 Created
```

---

## Testing Individual Workflows

### Test 1: Product Sync (Stallo → Website)

**Objective:** Verify products created in Stallo appear on website

**Steps:**

1. In Stallo, go to **Products**
2. Click **+ Add Product**
3. Fill details:
   - Name: "Test Boot"
   - SKU: "TEST-BOOT-001"
   - Category: "Shoes"
   - Price: ₦500,000
   - Add product image
   - Stock: 5
4. Click **Save**

**Verify:**

- [ ] Product appears in website catalog within 30 seconds
- [ ] Product image displays correctly
- [ ] Price shows as ₦500,000
- [ ] Stock shows as "5"
- [ ] Check Stallo sync logs for success

**Check logs:**

```bash
# Query Stallo sync logs
SELECT * FROM sync_logs 
WHERE event_type = 'product_created' 
AND created_at > NOW() - INTERVAL '5 minutes'
ORDER BY created_at DESC;
```

---

### Test 2: Stock Update (Stallo → Website)

**Objective:** Verify stock changes in Stallo update website in real-time

**Steps:**

1. In Stallo, go to **POS**
2. Scan or search for "Test Boot" product
3. Process a sale for 2 units
4. Confirm sale

**Verify:**

- [ ] Website product stock decrements from 5 → 3
- [ ] Update appears within 10 seconds
- [ ] Check sync logs for `stock_updated` event

---

### Test 3: Order Sync (Website → Stallo)

**Objective:** Verify orders placed on website appear in Stallo

**Steps:**

1. Go to sofiajofiel.com
2. Select "Rick Owen's Boot" or another product
3. Add to cart and checkout
4. Complete payment
5. Confirm order

**Verify in Stallo:**

- [ ] Order appears in **Customers → Purchase History**
- [ ] Order labeled as "Website Purchase"
- [ ] Order shows:
  - Order ID (web_order-xxx)
  - Customer name from website
  - Product details
  - Total amount
  - Date/time
- [ ] Product stock decremented
- [ ] Check sync logs for `order_created` event

**Query orders:**

```bash
SELECT * FROM orders 
WHERE source = 'website' 
AND created_at > NOW() - INTERVAL '1 hour'
ORDER BY created_at DESC;
```

---

### Test 4: 2-Way Sync (Complete Flow)

**Objective:** Verify end-to-end bidirectional syncing

**Scenario:**

```
1. Create product in Stallo
   ↓
2. Verify product on website
   ↓
3. Update stock in Stallo
   ↓
4. Verify stock on website updates
   ↓
5. Create order on website
   ↓
6. Verify order appears in Stallo
   ↓
7. Verify stock deducted in Stallo
```

**Full Test:**

```bash
# 1. Create product via API
curl -X POST https://api.sofiajofiel.com/api/products \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "flow-test-001",
    "name": "Flow Test Boot",
    "sku": "FLOW-001",
    "category": "shoes",
    "price": 600000,
    "cost": 300000,
    "image": "https://cdn.sofiajofiel.com/test.jpg",
    "stock": 10
  }'

# 2. Wait 5 seconds, verify on website
curl -X GET https://api.sofiajofiel.com/api/products

# 3. Simulate POS sale (decrement stock in Stallo)
# 4. Check website to see stock updated
# 5. Place order on website  
# 6. Check Stallo for order
```

---

## Testing with Postman

### 1. Import Collection

Create `tapkobo-integration.postman_collection.json`:

```json
{
  "info": {
    "name": "Stallo Website Integration",
    "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
  },
  "item": [
    {
      "name": "Products",
      "item": [
        {
          "name": "Get All Products",
          "request": {
            "method": "GET",
            "header": [
              {
                "key": "Authorization",
                "value": "Bearer {{api_key}}",
                "type": "text"
              }
            ],
            "url": {
              "raw": "{{base_url}}/api/products",
              "host": ["{{base_url}}"],
              "path": ["api", "products"]
            }
          }
        },
        {
          "name": "Create Product",
          "request": {
            "method": "POST",
            "header": [
              {
                "key": "Authorization",
                "value": "Bearer {{api_key}}",
                "type": "text"
              },
              {
                "key": "Content-Type",
                "value": "application/json",
                "type": "text"
              }
            ],
            "body": {
              "mode": "raw",
              "raw": "{\"id\":\"test-{{$timestamp}}\",\"name\":\"Test Product\",\"sku\":\"TEST-{{$randomInt}}\",\"price\":100000,\"stock\":5}"
            },
            "url": {
              "raw": "{{base_url}}/api/products",
              "host": ["{{base_url}}"],
              "path": ["api", "products"]
            }
          }
        }
      ]
    },
    {
      "name": "Webhooks",
      "item": [
        {
          "name": "Test Product Update Webhook",
          "request": {
            "method": "POST",
            "header": [
              {
                "key": "Content-Type",
                "value": "application/json",
                "type": "text"
              },
              {
                "key": "x-webhook-signature",
                "value": "{{webhook_signature}}",
                "type": "text"
              }
            ],
            "body": {
              "mode": "raw",
              "raw": "{\"type\":\"product.updated\",\"website\":\"Sofia Jofiel Store\",\"data\":{\"id\":\"prod-123\",\"name\":\"Test Boot\",\"price\":500000,\"stock\":3}}"
            },
            "url": {
              "raw": "{{tapkobo_webhook_url}}/webhook",
              "host": ["{{tapkobo_webhook_url}}"],
              "path": ["webhook"]
            }
          }
        }
      ]
    }
  ],
  "variable": [
    {
      "key": "base_url",
      "value": "https://api.sofiajofiel.com",
      "type": "string"
    },
    {
      "key": "api_key",
      "value": "your-api-key-here",
      "type": "string"
    },
    {
      "key": "tapkobo_webhook_url",
      "value": "https://your-instance.supabase.co/functions/v1/website-integration",
      "type": "string"
    }
  ]
}
```

### 2. Set Environment Variables

In Postman, create an environment with:

```
base_url: https://api.sofiajofiel.com
api_key: your-tapkobo-api-key
webhook_secret: your-webhook-secret
tapkobo_webhook_url: https://your-instance.supabase.co/functions/v1/website-integration
```

### 3. Run Tests

1. Click **Runner** button
2. Select collection "Stallo Website Integration"
3. Click **Start Run**

---

## Debugging Common Issues

### Issue: "API returns 401 Unauthorized"

**Diagnosis:**

```bash
# Check if API key is set correctly
echo $TAPKOBO_API_KEY

# Test without auth header (should work for GET)
curl -X GET https://api.sofiajofiel.com/api/products

# Test with auth header
curl -X GET https://api.sofiajofiel.com/api/products \
  -H "Authorization: Bearer $TAPKOBO_API_KEY" \
  -v  # verbose to see headers
```

**Solution:**

- [ ] Verify API key in `.env` file
- [ ] Ensure `verifyStalloAPI` middleware is applied
- [ ] Check if API key was regenerated in Stallo
- [ ] Verify Bearer token format: `Bearer {key}`, not `Bearer: {key}`

---

### Issue: "Webhook signature verification fails"

**Diagnosis:**

```bash
# Verify signature calculation
node << 'EOF'
const crypto = require('crypto');
const payload = '{"type":"product.updated"}';
const secret = process.env.TAPKOBO_WEBHOOK_SECRET;

const sig = crypto
  .createHmac('sha256', secret)
  .update(payload)
  .digest('hex');

console.log('Expected:', sig);
console.log('Check against x-webhook-signature header');
EOF
```

**Solution:**

- [ ] Ensure payload is JSON string, not object
- [ ] Use exact payload sent, including whitespace
- [ ] Verify webhook secret matches Stallo configuration
- [ ] Check for encoding issues (UTF-8)

---

### Issue: "Products not appearing on website"

**Diagnosis:**

```bash
# Check if products were created
curl -X GET https://api.sofiajofiel.com/api/products \
  -H "Authorization: Bearer $TAPKOBO_API_KEY" | jq '.[] | {id, name, stock}'

# Check sync logs in Stallo
# Settings → Integrations → View Logs → Filter: event_type = product_created
```

**Solution:**

- [ ] Verify "Sync Products" is enabled in integration settings
- [ ] Check product sync direction (should be "bidirectional" or "tapkobo_to_website")
- [ ] Verify API endpoint exists and accepts POST
- [ ] Check for CORS issues (if frontend is different domain)
- [ ] Look for errors in website backend logs

---

### Issue: "Orders not appearing in Stallo"

**Diagnosis:**

```bash
# Check if orders were received
curl -X GET https://api.sofiajofiel.com/api/orders \
  -H "Authorization: Bearer $TAPKOBO_API_KEY" | jq '.[] | {id, source, created_at}'

# Check webhook was sent
# Check website backend logs for webhook POST requests
# Check Stallo for webhook processing errors
```

**Solution:**

- [ ] Verify webhook URL is registered on website
- [ ] Check if webhook is actually being sent (website logs)
- [ ] Verify webhook URL in website `.env`
- [ ] Ensure "Sync Orders" is enabled in integration settings
- [ ] Verify webhook secret on both sides matches

---

### Issue: "Stock not syncing bidirectionally"

**Diagnosis:**

```bash
# Test manual stock update
curl -X PATCH https://api.sofiajofiel.com/api/products/prod-123 \
  -H "Authorization: Bearer $TAPKOBO_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"stock": 7}'

# Verify in Stallo that stock updated
# Check if website shows new stock
```

**Solution:**

- [ ] Enable bidirectional sync in integration settings
- [ ] Verify both product sync and stock sync are enabled
- [ ] Check that inventory endpoint exists on website
- [ ] Verify products have branch assignment in Stallo

---

## Advanced Debugging

### Enable Verbose Logging

**Website Backend:**

```typescript
// middleware/logger.ts
import morgan from 'morgan';

app.use(morgan('combined'));
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  console.log('Headers:', req.headers);
  console.log('Body:', req.body);
  next();
});
```

**Stallo Edge Function:**

Check logs in Supabase:

```bash
# View real-time logs
supabase functions logs website-integration --follow

# Or in dashboard:
# Supabase → Functions → website-integration → Logs
```

### Database Inspection

```sql
-- Check sync logs
SELECT * FROM sync_logs 
ORDER BY created_at DESC 
LIMIT 10;

-- Check integration status
SELECT id, website_name, status, last_sync, error_message 
FROM website_integrations;

-- Check products synced from website
SELECT id, name, synced_from_tapkobo, last_sync_at
FROM products 
WHERE synced_from_tapkobo = true;

-- Check orders from website
SELECT id, source, status, created_at 
FROM orders 
WHERE source = 'website' 
ORDER BY created_at DESC;
```

---

## Performance Testing

### Load Test: 1000 Products Sync

```bash
# Generate 1000 products and sync
for i in {1..1000}; do
  curl -X POST https://api.sofiajofiel.com/api/products \
    -H "Authorization: Bearer $TAPKOBO_API_KEY" \
    -H "Content-Type: application/json" \
    -d "{
      \"id\": \"prod-load-$i\",
      \"name\": \"Product $i\",
      \"sku\": \"SKU-$i\",
      \"price\": $((100000 + RANDOM % 900000)),
      \"stock\": $((RANDOM % 100))
    }" &
  
  # Limit concurrent requests
  if (( i % 10 == 0 )); then
    wait
  fi
done
wait

echo "Load test complete"
```

---

## Monitoring

### Set Up Alerts

Monitor these metrics in production:

1. **Failed Sync Rate**
   - Alert if >5% of syncs fail

2. **Sync Latency**
   - Alert if average sync time >30 seconds

3. **Webhook Failures**
   - Alert if webhook fails >3 times

4. **Database Errors**
   - Alert on any database connection errors

### Health Check Endpoint

Add health check:

```typescript
app.get('/health', async (req, res) => {
  try {
    // Check database connection
    await Product.findOne().lean();
    
    // Check Stallo connectivity
    const tapkoboResponse = await fetch(
      `${process.env.TAPKOBO_WEBHOOK_URL}/status/test`,
      { headers: { Authorization: `Bearer ${process.env.TAPKOBO_API_KEY}` } }
    );

    res.json({
      status: 'healthy',
      database: 'connected',
      tapkobo: tapkoboResponse.ok ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(503).json({
      status: 'unhealthy',
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});
```

---

## Support & Next Steps

If tests fail, check in this order:

1. [ ] Review this troubleshooting guide
2. [ ] Check website backend logs
3. [ ] Check Stallo integration logs
4. [ ] Enable verbose logging above
5. [ ] Contact support with:
   - Error message
   - Timestamp of issue
   - API endpoint being tested
   - Full error logs
