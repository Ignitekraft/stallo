# Website Integration - Developer Quick Reference

## 📋 Copy-Paste Ready Code Snippets

### 1. Authentication Middleware

```typescript
// middleware/tapkobo-auth.ts
import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

export interface AuthenticatedRequest extends Request {
  isStallo?: boolean;
}

export function verifyStalloAPI(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  const token = authHeader?.split(' ')[1];
  req.isStallo = token === process.env.TAPKOBO_API_KEY;
  next();
}

export function requireStalloAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.isStallo) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

export function verifyWebhookSignature(payload: string, signature: string, secret: string): boolean {
  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}
```

### 2. Environment Variables

```bash
# .env
TAPKOBO_API_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
TAPKOBO_WEBHOOK_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
TAPKOBO_WEBHOOK_URL=https://your-instance.supabase.co/functions/v1/website-integration
```

### 3. Product Endpoints

```typescript
// routes/products.ts
import express from 'express';
import { Product } from '../models/Product';
import { requireStalloAuth } from '../middleware/tapkobo-auth';

const router = express.Router();

// GET all products
router.get('/api/products', async (req, res) => {
  try {
    const products = await Product.find().lean();
    res.json(products);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});

// POST create product
router.post('/api/products', requireStalloAuth, async (req, res) => {
  try {
    const { id, name, sku, category, price, cost, image, stock } = req.body;
    
    if (!id || !name || !sku || !price) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    let product = await Product.findById(id);
    if (product) {
      Object.assign(product, { name, sku, category, price, cost, image, stock });
      await product.save();
    } else {
      product = await Product.create({
        _id: id, name, sku, category, price, cost, image, stock
      });
    }

    res.status(201).json({ success: true, product });
  } catch (error) {
    res.status(500).json({ error: 'Failed to create product' });
  }
});

// PATCH update product
router.patch('/api/products/:id', requireStalloAuth, async (req, res) => {
  try {
    const product = await Product.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!product) return res.status(404).json({ error: 'Not found' });
    res.json({ success: true, product });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update product' });
  }
});

// DELETE product
router.delete('/api/products/:id', requireStalloAuth, async (req, res) => {
  try {
    const product = await Product.findByIdAndDelete(req.params.id);
    if (!product) return res.status(404).json({ error: 'Not found' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete product' });
  }
});

export default router;
```

### 4. Orders Endpoints

```typescript
// routes/orders.ts
router.post('/api/orders', async (req, res) => {
  try {
    const { id, customer_id, customer, items, total, status, source } = req.body;
    
    if (!id || !customer_id || !items?.length || !total) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    let order = await Order.findById(id);
    if (!order) {
      order = await Order.create({
        _id: id, customer_id, items, total, status: status || 'PENDING',
        source: source || 'website', created_at: new Date()
      });

      // Create/update customer
      if (customer) {
        await Customer.findByIdAndUpdate(customer_id, customer, { upsert: true });
      }

      // Update stock
      for (const item of items) {
        await Product.findByIdAndUpdate(item.product_id, {
          $inc: { stock: -item.quantity }
        });
      }
    }

    res.status(201).json({ success: true, order });
  } catch (error) {
    res.status(500).json({ error: 'Failed to create order' });
  }
});
```

### 5. Webhook Receiver

```typescript
// routes/webhooks.ts
import { verifyWebhookSignature } from '../middleware/tapkobo-auth';

router.post('/api/webhooks/tapkobo', async (req, res) => {
  try {
    const signature = req.headers['x-webhook-signature'] as string;
    
    if (!verifyWebhookSignature(JSON.stringify(req.body), signature, process.env.TAPKOBO_WEBHOOK_SECRET!)) {
      return res.status(401).json({ error: 'Invalid signature' });
    }

    const { type, data } = req.body;

    switch (type) {
      case 'product.updated':
        await Product.findByIdAndUpdate(data.id, {
          name: data.name,
          price: data.price,
          stock: data.stock,
          last_sync_at: new Date()
        }, { upsert: true });
        break;
      case 'inventory.updated':
        await Product.findByIdAndUpdate(data.product_id, { stock: data.stock });
        break;
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Webhook error:', error);
    res.status(500).json({ error: 'Failed to process webhook' });
  }
});
```

### 6. App Configuration

```typescript
// app.ts
import express from 'express';
import { verifyStalloAPI } from './middleware/tapkobo-auth';
import productRoutes from './routes/products';
import orderRoutes from './routes/orders';
import webhookRoutes from './routes/webhooks';

const app = express();

app.use(express.json());
app.use(verifyStalloAPI); // Apply to all routes

app.use(productRoutes);
app.use(orderRoutes);
app.use(webhookRoutes);

// Error handler
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

export default app;
```

---

## 🧪 Testing Commands

```bash
# Test API is accessible
curl https://api.sofiajofiel.com/api/products

# Create test product
curl -X POST https://api.sofiajofiel.com/api/products \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "test-1",
    "name": "Test Product",
    "sku": "TEST-001",
    "price": 100000,
    "stock": 10
  }'

# Get all products
curl https://api.sofiajofiel.com/api/products \
  -H "Authorization: Bearer YOUR_API_KEY"

# Update product stock
curl -X PATCH https://api.sofiajofiel.com/api/products/test-1 \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"stock": 5}'

# Create test order
curl -X POST https://api.sofiajofiel.com/api/orders \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "order-test-1",
    "customer_id": "cust-1",
    "items": [{"product_id": "test-1", "quantity": 1, "unit_price": 100000}],
    "total": 100000,
    "status": "PAID"
  }'
```

---

## 📊 Database Models

```typescript
// models/Product.ts
import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  _id: String,
  name: String,
  sku: { type: String, unique: true },
  category: String,
  price: Number,
  cost: Number,
  image: String,
  stock: { type: Number, default: 0 },
  synced_from_tapkobo: Boolean,
  last_sync_at: Date,
  created_at: { type: Date, default: Date.now }
});

export const Product = mongoose.model('Product', schema);
```

```typescript
// models/Order.ts
const schema = new mongoose.Schema({
  _id: String,
  customer_id: String,
  items: [{
    product_id: String,
    quantity: Number,
    unit_price: Number
  }],
  total: Number,
  status: String,
  source: { type: String, enum: ['website', 'tapkobo'], default: 'website' },
  created_at: { type: Date, default: Date.now }
});

export const Order = mongoose.model('Order', schema);
```

---

## ✅ Pre-Deployment Checklist

```
API Endpoints
  ☐ GET /api/products - returns 200
  ☐ POST /api/products - requires auth, returns 201
  ☐ PATCH /api/products/:id - updates stock
  ☐ DELETE /api/products/:id - deletes product
  ☐ POST /api/orders - creates order
  ☐ GET /api/orders - returns orders
  ☐ POST /api/webhooks/tapkobo - verifies signature

Authentication
  ☐ API key required for POST/PATCH/DELETE
  ☐ Bearer token verification works
  ☐ 401 returned for invalid key

Webhooks
  ☐ Signature verification works
  ☐ Invalid signatures rejected
  ☐ Products updated from Stallo
  ☐ Stock updates from Stallo processed
  ☐ Orders created successfully

Error Handling
  ☐ 400 Bad Request for missing fields
  ☐ 401 Unauthorized for invalid auth
  ☐ 404 Not Found for missing resources
  ☐ 500 Server Error with meaningful message

Testing
  ☐ All endpoints tested with Postman
  ☐ Load tested with 100+ operations
  ☐ Error scenarios tested
```

---

## 🚀 Deployment Steps

```bash
# 1. Set environment variables
export TAPKOBO_API_KEY=your-key-here
export TAPKOBO_WEBHOOK_SECRET=your-secret-here
export TAPKOBO_WEBHOOK_URL=https://instance.supabase.co/functions/v1/website-integration

# 2. Deploy code
git push origin feature/tapkobo-integration
# ... follow your deployment process

# 3. Verify deployment
curl https://api.sofiajofiel.com/health

# 4. Check API
curl https://api.sofiajofiel.com/api/products

# 5. In Stallo Admin:
# Settings → Integrations → + Add Integration
# Fill in all fields
# Click "Test Connection"
# If 200 OK, click "Save"
```

---

## 📞 Support Links

| Need | Resource |
|------|----------|
| Full implementation guide | [WEBSITE_BACKEND_IMPLEMENTATION.md](./WEBSITE_BACKEND_IMPLEMENTATION.md) |
| Setup instructions | [INTEGRATION_GUIDE.md](./INTEGRATION_GUIDE.md) |
| Testing & debugging | [WEBSITE_INTEGRATION_TESTING.md](./WEBSITE_INTEGRATION_TESTING.md) |
| How it works | [UX_IMPROVEMENTS.md](./UX_IMPROVEMENTS.md) |
| Overview | [WEBSITE_INTEGRATION_SETUP.md](./WEBSITE_INTEGRATION_SETUP.md) |

---

**Ready to implement?** Copy the code above and follow [WEBSITE_BACKEND_IMPLEMENTATION.md](./WEBSITE_BACKEND_IMPLEMENTATION.md) for complete context.
