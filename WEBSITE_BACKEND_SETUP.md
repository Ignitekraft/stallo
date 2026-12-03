# Stallo Integration Setup Guide for Website Backend

> **Compatibility:** Keep the existing `TAPKOBO_*` environment variables, `/tapkobo` routes, and webhook identifiers for connected websites. They remain valid under the Stallo brand.

This guide walks through integrating Stallo with your Express.js + MongoDB backend.

## Quick Start (5 minutes)

### 1. Set Environment Variables

Add to your `.env` file:

```env
# Stallo Integration
TAPKOBO_API_KEY=your-secure-random-key-here
TAPKOBO_WEBHOOK_SECRET=your-secure-random-webhook-secret
TAPKOBO_WEBHOOK_URL=https://your-tapkobo-instance.supabase.co/functions/v1/website-integration/webhook
```

Generate secure random strings:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 2. Add API Key Middleware

```typescript
// middleware/tapkobo.ts
import { Request, Response, NextFunction } from 'express';

export interface StalloRequest extends Request {
  isStallo?: boolean;
}

export function tapkoboAuth(req: StalloRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  const token = authHeader?.split(' ')[1];

  if (token === process.env.TAPKOBO_API_KEY) {
    req.isStallo = true;
    return next();
  }

  // Continue with normal auth flow
  next();
}

// Apply globally
app.use(tapkoboAuth);
```

### 3. Expose API Endpoints

Ensure these endpoints exist in your API:

```typescript
// GET /api/products
// Returns: Array of products with id, name, sku, category, price, cost, image, stock

// POST /api/products
// Creates product from Stallo
// Body: { id, name, sku, category, price, cost, image, stock }

// PATCH /api/products/:id
// Updates product (stock, price, etc.)
// Body: Partial product object

// DELETE /api/products/:id
// Deletes product

// POST /api/orders
// Creates order record for syncing
// Body: Order object from Stallo

// GET /api/orders
// Returns orders (support filtering)
```

### 4. Create Webhook Endpoint

```typescript
// routes/webhooks.ts
import crypto from 'crypto';
import express from 'express';

const router = express.Router();

function verifyWebhookSignature(
  payload: string,
  signature: string,
  secret: string
): boolean {
  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  
  return crypto.timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(expected)
  );
}

router.post('/tapkobo', async (req, res) => {
  try {
    const signature = req.headers['x-webhook-signature'] as string;
    const payload = JSON.stringify(req.body);

    // Verify webhook authenticity
    if (!verifyWebhookSignature(payload, signature, process.env.TAPKOBO_WEBHOOK_SECRET!)) {
      return res.status(401).json({ error: 'Invalid signature' });
    }

    const { type, website, data } = req.body;

    // Handle events
    switch (type) {
      case 'order.created':
        await handleStalloOrder(data);
        break;
      case 'product.updated':
        await handleStalloProduct(data);
        break;
      case 'stock.updated':
        await handleStalloStock(data);
        break;
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Webhook error:', error);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

async function handleStalloOrder(order: any) {
  // Store order from Stallo for reference
  // Create in "orders" collection if not exists
  console.log('Order from Stallo:', order);
}

async function handleStalloProduct(product: any) {
  // Update product inventory
  console.log('Product update from Stallo:', product);
}

async function handleStalloStock(data: any) {
  // Update stock count
  console.log('Stock update from Stallo:', data);
}

export default router;
```

### 5. Send Webhooks to Stallo

Create a webhook service:

```typescript
// services/tapkobo.ts
import crypto from 'crypto';

export async function sendWebhookToStallo(
  eventType: string,
  data: any
) {
  const payload = JSON.stringify({
    type: eventType,
    website: process.env.TAPKOBO_WEBSITE_NAME || 'My Store',
    data,
    timestamp: new Date().toISOString(),
  });

  const signature = crypto
    .createHmac('sha256', process.env.TAPKOBO_WEBHOOK_SECRET!)
    .update(payload)
    .digest('hex');

  try {
    const response = await fetch(process.env.TAPKOBO_WEBHOOK_URL!, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-signature': signature,
      },
      body: payload,
    });

    if (!response.ok) {
      console.error('Stallo webhook failed:', await response.text());
    }
  } catch (error) {
    console.error('Failed to send webhook to Stallo:', error);
  }
}
```

### 6. Trigger Webhooks on Key Events

```typescript
// On order creation
import { sendWebhookToStallo } from './services/tapkobo';

// In order controller
const order = await Order.create({...});

await sendWebhookToStallo('order.created', {
  id: order._id.toString(),
  customer_id: order.customer._id.toString(),
  customer: {
    name: order.customer.name,
    email: order.customer.email,
    phone: order.customer.phone,
  },
  items: order.items.map(item => ({
    product_id: item.product._id.toString(),
    quantity: item.quantity,
    unit_price: item.unitPrice,
    subtotal: item.subtotal,
  })),
  subtotal: order.subtotal,
  tax: order.tax || 0,
  discount: order.discount || 0,
  total: order.total,
  payment_method: order.paymentMethod,
  status: 'PAID',
  created_at: order.createdAt.toISOString(),
});
```

## Complete Example Routes

```typescript
// routes/products.ts
import express from 'express';
import { StalloRequest, tapkoboAuth } from '../middleware/tapkobo';
import Product from '../models/Product';

const router = express.Router();

// GET /api/products - List all products
router.get('/', tapkoboAuth, async (req, res) => {
  try {
    const products = await Product.find()
      .select('_id name sku category base_price cost image stock')
      .lean();

    res.json(products.map(p => ({
      id: p._id.toString(),
      name: p.name,
      sku: p.sku,
      category: p.category,
      price: p.base_price,
      cost: p.cost_price,
      image: p.image,
      stock: p.stock || 0,
    })));
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});

// POST /api/products - Create product (from Stallo)
router.post('/', tapkoboAuth, async (req: StalloRequest, res) => {
  if (!req.isStallo) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const { id, name, sku, category, price, cost, image, stock } = req.body;

    const product = await Product.findByIdAndUpdate(
      id,
      {
        _id: id,
        name,
        sku,
        category,
        base_price: price,
        cost_price: cost,
        image,
        stock,
      },
      { upsert: true, new: true }
    );

    res.status(201).json({
      id: product._id.toString(),
      name: product.name,
    });
  } catch (error) {
    console.error('Product creation error:', error);
    res.status(500).json({ error: 'Failed to create product' });
  }
});

// PATCH /api/products/:id - Update product
router.patch('/:id', tapkoboAuth, async (req: StalloRequest, res) => {
  if (!req.isStallo) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    const { stock, price, cost, ...otherUpdates } = req.body;

    const updateData: any = { ...otherUpdates };
    if (stock !== undefined) updateData.stock = stock;
    if (price !== undefined) updateData.base_price = price;
    if (cost !== undefined) updateData.cost_price = cost;

    const product = await Product.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true }
    );

    res.json({ success: true, product });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update product' });
  }
});

// DELETE /api/products/:id - Delete product
router.delete('/:id', tapkoboAuth, async (req: StalloRequest, res) => {
  if (!req.isStallo) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  try {
    await Product.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete product' });
  }
});

export default router;
```

## Testing

### Test API Connectivity

```bash
curl -X GET http://localhost:3000/api/products \
  -H "Authorization: Bearer YOUR_API_KEY"
```

### Test Webhook

```bash
# Generate signature
NODE_OPTIONS="" node -e "
const crypto = require('crypto');
const secret = process.env.TAPKOBO_WEBHOOK_SECRET || 'test-secret';
const payload = JSON.stringify({type: 'order.created', data: {}});
const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
console.log(sig);
"

# Send test webhook
curl -X POST http://localhost:3000/webhooks/tapkobo \
  -H "Content-Type: application/json" \
  -H "x-webhook-signature: SIGNATURE_FROM_ABOVE" \
  -d '{"type":"order.created","website":"Test Store","data":{"id":"123"}}'
```

## Troubleshooting

**"401 Unauthorized" on API calls**
- Verify API Key matches TAPKOBO_API_KEY
- Check Authorization header format: `Bearer YOUR_KEY`

**"Invalid signature" on webhooks**
- Verify TAPKOBO_WEBHOOK_SECRET matches Stallo configuration
- Ensure you're using the exact request body for signature verification

**Products not syncing**
- Check API endpoint returns correct field names
- Verify product IDs are consistent between systems
- Check logs for API errors

**Orders not appearing in Stallo**
- Verify webhook is being sent (check logs)
- Test webhook signature verification
- Ensure webhook URL is correct

## Security Checklist

- [ ] Use HTTPS for all API calls
- [ ] Rotate API keys every 90 days
- [ ] Verify webhook signatures
- [ ] Log all sync events
- [ ] Monitor rate limits
- [ ] Use environment variables for secrets
- [ ] Implement proper error handling
- [ ] Test in staging before production

## Support

For issues or questions:
- Contact: integration-support@tapkobo.app
- Check logs: `pm2 logs`
- Review webhook history: Stallo Admin → Integrations → Logs
