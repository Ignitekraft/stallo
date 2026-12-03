# Website Backend Implementation Guide
## Stallo Integration for sofiajofiel.com

This guide provides step-by-step instructions to implement Stallo integration endpoints on your website backend (Express.js + MongoDB).

---

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Environment Setup](#environment-setup)
3. [Authentication Middleware](#authentication-middleware)
4. [API Endpoints](#api-endpoints)
5. [Webhook Endpoint](#webhook-endpoint)
6. [Signature Verification](#signature-verification)
7. [Database Models](#database-models)
8. [Error Handling](#error-handling)
9. [Testing](#testing)

---

## Prerequisites

- Node.js 16+ with Express.js
- MongoDB or compatible database
- `crypto` module (built-in)
- Postman or similar for API testing

---

## Environment Setup

### 1. Add Environment Variables

Create or update your `.env` file:

```env
# Stallo Integration
TAPKOBO_API_KEY=your-secure-random-api-key-here
TAPKOBO_WEBHOOK_SECRET=your-secure-random-webhook-secret
TAPKOBO_WEBHOOK_URL=https://your-tapkobo-instance.supabase.co/functions/v1/website-integration

# Website Configuration
WEBSITE_NAME=Sofia Jofiel Store
WEBSITE_URL=https://sofiajofiel.com
API_BASE_URL=https://api.sofiajofiel.com
```

Generate secure random keys:

```bash
node -e "console.log('API Key:', require('crypto').randomBytes(32).toString('hex')); console.log('Webhook Secret:', require('crypto').randomBytes(32).toString('hex'));"
```

### 2. Retrieve Stallo Webhook URL

After creating the integration in Stallo:
1. Go to **Settings → Integrations → Website Sync**
2. Click on your integration
3. Copy the **Webhook URL** provided
4. Update `TAPKOBO_WEBHOOK_URL` in your `.env`

---

## Verified production contract (2026-09-15)

The live backend was successfully tested with a signed request using the exact product payload shape below:

- `POST /api/integrations/tapkobo/products` → `201 Created`
- `PATCH /api/integrations/tapkobo/products/:id` → `200 OK` when the product exists
- `DELETE /api/integrations/tapkobo/products/:id` → `404 Not Found` when the product is not present in the backend database

This confirms the root cause was the request-body handling and payload contract, not the signature secret itself.

### Working payload example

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

Do not send a wrapper structure like `{ "products": [...] }` on the create route. The backend expects the direct product object and validates against the raw JSON body using HMAC-SHA256.

## Authentication Middleware

### Create `middleware/tapkobo-auth.ts`:

```typescript
import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

export interface AuthenticatedRequest extends Request {
  isStallo?: boolean;
  tapkoboIntegration?: any;
}

/**
 * Middleware to verify Stallo API Key
 */
export function verifyStalloAPI(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  const token = authHeader?.split(' ')[1];

  if (!token) {
    return next(); // Continue with normal auth flow
  }

  if (token === process.env.TAPKOBO_API_KEY) {
    req.isStallo = true;
    return next();
  }

  next();
}

/**
 * Middleware to require Stallo authentication
 */
export function requireStalloAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.isStallo) {
    return res.status(401).json({ 
      error: 'Unauthorized',
      message: 'Invalid or missing Stallo API key'
    });
  }
  next();
}

/**
 * Verify webhook signature
 */
export function verifyWebhookSignature(payload: string, signature: string, secret: string): boolean {
  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');

  return crypto.timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(expectedSignature)
  );
}
```

### Register Middleware in `app.ts`:

```typescript
import express from 'express';
import { verifyStalloAPI } from './middleware/tapkobo-auth';

const app = express();

app.use(express.json());

// Apply Stallo auth middleware
app.use(verifyStalloAPI);

// ... rest of your routes
```

---

## API Endpoints

### 1. Products Endpoints

#### GET /api/products
Retrieve all products (optionally filtered)

**Request:**
```bash
GET /api/products
Authorization: Bearer {tapkobo_api_key}
```

**Response:**
```json
[
  {
    "id": "prod-123",
    "name": "Rick Owen's Boot",
    "sku": "ROB-001",
    "barcode": "123456789",
    "category": "shoes",
    "price": 800000,
    "cost": 400000,
    "image": "https://cdn.sofiajofiel.com/rickOwensB.jpg",
    "stock": 5,
    "status": "active",
    "created_at": "2024-06-19T10:30:00Z",
    "updated_at": "2024-06-19T10:30:00Z"
  }
]
```

**Implementation:**

```typescript
// routes/products.ts
import express from 'express';
import { Product } from '../models/Product';
import { requireStalloAuth, AuthenticatedRequest } from '../middleware/tapkobo-auth';

const router = express.Router();

// GET all products
router.get('/api/products', async (req: AuthenticatedRequest, res) => {
  try {
    const filters: any = {};
    
    // Optional filters
    if (req.query.category) filters.category = req.query.category;
    if (req.query.status) filters.status = req.query.status;
    if (req.query.sku) filters.sku = req.query.sku;

    const products = await Product.find(filters)
      .select('-__v')
      .lean();

    res.json(products);
  } catch (error) {
    console.error('Failed to fetch products:', error);
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});

export default router;
```

---

#### POST /api/products
Create new product (from Stallo)

**Request:**
```bash
POST /api/products
Authorization: Bearer {tapkobo_api_key}
Content-Type: application/json

{
  "id": "prod-123",
  "name": "Rick Owen's Boot",
  "sku": "ROB-001",
  "category": "shoes",
  "price": 800000,
  "cost": 400000,
  "image": "https://cdn.tapkobo.io/rickOwens.jpg",
  "stock": 5
}
```

**Response:**
```json
{
  "success": true,
  "message": "Product created successfully",
  "product": { /* product object */ }
}
```

**Implementation:**

```typescript
// POST create product
router.post('/api/products', requireStalloAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { id, name, sku, category, price, cost, image, stock } = req.body;

    // Validate required fields
    if (!id || !name || !sku || !price) {
      return res.status(400).json({ 
        error: 'Missing required fields: id, name, sku, price'
      });
    }

    // Check if product exists
    let product = await Product.findById(id);

    if (product) {
      // Update existing
      Object.assign(product, { 
        name, 
        sku, 
        category, 
        price, 
        cost, 
        image, 
        stock,
        synced_from_tapkobo: true,
        last_sync_at: new Date()
      });
      await product.save();
    } else {
      // Create new
      product = await Product.create({
        _id: id,
        name,
        sku,
        category,
        price,
        cost,
        image,
        stock,
        synced_from_tapkobo: true,
        last_sync_at: new Date()
      });
    }

    res.status(201).json({
      success: true,
      message: 'Product created/updated successfully',
      product
    });
  } catch (error) {
    console.error('Failed to create product:', error);
    res.status(500).json({ error: 'Failed to create product' });
  }
});
```

---

#### PATCH /api/products/:id
Update product (stock, price, etc.)

**Request:**
```bash
PATCH /api/products/prod-123
Authorization: Bearer {tapkobo_api_key}
Content-Type: application/json

{
  "stock": 3,
  "price": 750000
}
```

**Implementation:**

```typescript
// PATCH update product
router.patch('/api/products/:id', requireStalloAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { id } = req.params;
    const updates = req.body;

    // Allowed fields to update
    const allowedFields = ['name', 'sku', 'category', 'price', 'cost', 'stock', 'image', 'status'];
    const filteredUpdates = Object.keys(updates)
      .filter(key => allowedFields.includes(key))
      .reduce((obj, key) => {
        obj[key] = updates[key];
        return obj;
      }, {} as any);

    const product = await Product.findByIdAndUpdate(
      id,
      {
        ...filteredUpdates,
        last_sync_at: new Date()
      },
      { new: true }
    );

    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    res.json({
      success: true,
      message: 'Product updated successfully',
      product
    });
  } catch (error) {
    console.error('Failed to update product:', error);
    res.status(500).json({ error: 'Failed to update product' });
  }
});
```

---

#### DELETE /api/products/:id
Delete product

**Request:**
```bash
DELETE /api/products/prod-123
Authorization: Bearer {tapkobo_api_key}
```

**Implementation:**

```typescript
// DELETE product
router.delete('/api/products/:id', requireStalloAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { id } = req.params;

    const product = await Product.findByIdAndDelete(id);

    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    res.json({
      success: true,
      message: 'Product deleted successfully'
    });
  } catch (error) {
    console.error('Failed to delete product:', error);
    res.status(500).json({ error: 'Failed to delete product' });
  }
});

export default router;
```

---

### 2. Orders Endpoints

#### GET /api/orders
Retrieve orders (optionally filtered)

**Request:**
```bash
GET /api/orders?status=PAID&start_date=2024-06-01&end_date=2024-06-30
Authorization: Bearer {tapkobo_api_key}
```

**Implementation:**

```typescript
// routes/orders.ts
import express from 'express';
import { Order } from '../models/Order';
import { requireStalloAuth, AuthenticatedRequest } from '../middleware/tapkobo-auth';

const router = express.Router();

// GET orders
router.get('/api/orders', async (req: AuthenticatedRequest, res) => {
  try {
    const filters: any = {};

    if (req.query.status) filters.status = req.query.status;
    if (req.query.source) filters.source = req.query.source;
    
    if (req.query.start_date || req.query.end_date) {
      filters.created_at = {};
      if (req.query.start_date) {
        filters.created_at.$gte = new Date(req.query.start_date as string);
      }
      if (req.query.end_date) {
        filters.created_at.$lte = new Date(req.query.end_date as string);
      }
    }

    const orders = await Order.find(filters)
      .sort({ created_at: -1 })
      .populate('customer_id', 'name email phone')
      .lean();

    res.json(orders);
  } catch (error) {
    console.error('Failed to fetch orders:', error);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});
```

---

#### POST /api/orders
Create order (from Stallo or website)

**Request:**
```bash
POST /api/orders
Authorization: Bearer {tapkobo_api_key}
Content-Type: application/json

{
  "id": "order-123",
  "customer_id": "cust-456",
  "customer": {
    "name": "John Doe",
    "email": "john@example.com",
    "phone": "+1234567890"
  },
  "items": [
    {
      "product_id": "prod-123",
      "quantity": 2,
      "unit_price": 800000,
      "subtotal": 1600000
    }
  ],
  "subtotal": 1600000,
  "tax": 160000,
  "discount": 0,
  "total": 1760000,
  "payment_method": "credit_card",
  "status": "PAID",
  "source": "tapkobo",
  "created_at": "2024-06-19T10:30:00Z"
}
```

**Implementation:**

```typescript
// POST create order
router.post('/api/orders', async (req: AuthenticatedRequest, res) => {
  try {
    const {
      id,
      customer_id,
      customer,
      items,
      subtotal,
      tax,
      discount,
      total,
      payment_method,
      status,
      source,
      created_at
    } = req.body;

    // Validate required fields
    if (!id || !customer_id || !items?.length || !total) {
      return res.status(400).json({
        error: 'Missing required fields'
      });
    }

    // Upsert order
    let order = await Order.findById(id);

    if (order) {
      // Update existing order
      order = await Order.findByIdAndUpdate(
        id,
        {
          status,
          payment_method,
          updated_at: new Date()
        },
        { new: true }
      );
    } else {
      // Create new order
      order = await Order.create({
        _id: id,
        customer_id,
        items,
        subtotal,
        tax,
        discount,
        total,
        payment_method,
        status: status || 'PENDING',
        source: source || 'website',
        created_at: created_at || new Date()
      });

      // Create customer if provided
      if (customer) {
        const Customer = require('../models/Customer');
        await Customer.findByIdAndUpdate(
          customer_id,
          {
            name: customer.name,
            email: customer.email,
            phone: customer.phone
          },
          { upsert: true }
        );
      }
    }

    // Update product stock
    for (const item of items) {
      const Product = require('../models/Product');
      await Product.findByIdAndUpdate(
        item.product_id,
        {
          $inc: { stock: -item.quantity }
        }
      );
    }

    res.status(201).json({
      success: true,
      message: 'Order created successfully',
      order
    });
  } catch (error) {
    console.error('Failed to create order:', error);
    res.status(500).json({ error: 'Failed to create order' });
  }
});
```

---

#### GET /api/orders/:id
Get order details

**Request:**
```bash
GET /api/orders/order-123
Authorization: Bearer {tapkobo_api_key}
```

---

#### PATCH /api/orders/:id/status
Update order status

**Request:**
```bash
PATCH /api/orders/order-123/status
Authorization: Bearer {tapkobo_api_key}
Content-Type: application/json

{
  "status": "SHIPPED"
}
```

**Implementation:**

```typescript
// PATCH order status
router.patch('/api/orders/:id/status', requireStalloAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    const validStatuses = ['PENDING', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'];
    
    if (!validStatuses.includes(status)) {
      return res.status(400).json({
        error: `Invalid status. Allowed: ${validStatuses.join(', ')}`
      });
    }

    const order = await Order.findByIdAndUpdate(
      id,
      { status, updated_at: new Date() },
      { new: true }
    );

    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    res.json({
      success: true,
      message: 'Order status updated',
      order
    });
  } catch (error) {
    console.error('Failed to update order:', error);
    res.status(500).json({ error: 'Failed to update order' });
  }
});

export default router;
```

---

## Webhook Endpoint

### Create `routes/webhooks.ts`:

```typescript
import express, { Request, Response } from 'express';
import crypto from 'crypto';
import { verifyWebhookSignature } from '../middleware/tapkobo-auth';
import { Product } from '../models/Product';
import { Order } from '../models/Order';

const router = express.Router();

/**
 * POST /api/webhooks/tapkobo
 * Receive webhook events from Stallo
 */
router.post('/api/webhooks/tapkobo', async (req: Request, res: Response) => {
  try {
    const signature = req.headers['x-webhook-signature'] as string;
    const rawBody = JSON.stringify(req.body);

    // Verify signature
    if (!verifyWebhookSignature(rawBody, signature, process.env.TAPKOBO_WEBHOOK_SECRET!)) {
      console.warn('Invalid webhook signature');
      return res.status(401).json({ error: 'Invalid signature' });
    }

    const { type, data, timestamp } = req.body;

    console.log(`[${timestamp}] Received webhook: ${type}`);

    // Route to appropriate handler
    switch (type) {
      case 'product.created':
      case 'product.updated':
        await handleProductUpdate(data);
        break;

      case 'product.deleted':
        await handleProductDelete(data);
        break;

      case 'inventory.updated':
        await handleInventoryUpdate(data);
        break;

      case 'order.sync':
        await handleOrderSync(data);
        break;

      default:
        console.warn(`Unknown event type: ${type}`);
    }

    res.json({ success: true, message: 'Webhook processed' });
  } catch (error) {
    console.error('Webhook processing error:', error);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

/**
 * Handle product creation/update from Stallo
 */
async function handleProductUpdate(data: any) {
  try {
    const {
      id,
      name,
      sku,
      category,
      price,
      cost,
      image,
      stock
    } = data;

    let product = await Product.findById(id);

    if (product) {
      // Update existing
      product = await Product.findByIdAndUpdate(
        id,
        {
          name,
          sku,
          category,
          price,
          cost,
          image,
          stock,
          synced_from_tapkobo: true,
          last_sync_at: new Date()
        },
        { new: true }
      );
    } else {
      // Create new
      product = await Product.create({
        _id: id,
        name,
        sku,
        category,
        price,
        cost,
        image,
        stock,
        synced_from_tapkobo: true,
        last_sync_at: new Date()
      });
    }

    console.log(`Product ${id} synced successfully`);
  } catch (error) {
    console.error('Product update failed:', error);
    throw error;
  }
}

/**
 * Handle product deletion from Stallo
 */
async function handleProductDelete(data: any) {
  try {
    const { id } = data;
    await Product.findByIdAndDelete(id);
    console.log(`Product ${id} deleted`);
  } catch (error) {
    console.error('Product delete failed:', error);
    throw error;
  }
}

/**
 * Handle inventory update from Stallo
 */
async function handleInventoryUpdate(data: any) {
  try {
    const { product_id, stock } = data;
    await Product.findByIdAndUpdate(product_id, { stock });
    console.log(`Stock for product ${product_id} updated to ${stock}`);
  } catch (error) {
    console.error('Inventory update failed:', error);
    throw error;
  }
}

/**
 * Handle order sync from Stallo
 */
async function handleOrderSync(data: any) {
  try {
    const order = await Order.create(data);
    console.log(`Order ${order._id} synced from Stallo`);
  } catch (error) {
    console.error('Order sync failed:', error);
    throw error;
  }
}

export default router;
```

---

## Signature Verification

### Test Webhook Signature

```typescript
// utils/webhook-utils.ts
import crypto from 'crypto';

/**
 * Generate webhook signature for testing
 */
export function generateWebhookSignature(payload: any, secret: string): string {
  const payloadString = typeof payload === 'string' ? payload : JSON.stringify(payload);
  
  return crypto
    .createHmac('sha256', secret)
    .update(payloadString)
    .digest('hex');
}

/**
 * Test webhook signature verification
 */
export function testWebhookSignature() {
  const secret = process.env.TAPKOBO_WEBHOOK_SECRET!;
  const payload = {
    type: 'product.updated',
    data: { id: 'prod-123', name: 'Test Product' },
    timestamp: new Date().toISOString()
  };

  const signature = generateWebhookSignature(payload, secret);
  
  console.log('Generated Signature:', signature);
  console.log('Use this in x-webhook-signature header');
  
  return signature;
}
```

---

## Database Models

### Product Model

```typescript
// models/Product.ts
import mongoose from 'mongoose';

const productSchema = new mongoose.Schema({
  _id: String,
  name: {
    type: String,
    required: true
  },
  sku: {
    type: String,
    required: true,
    unique: true
  },
  category: String,
  price: {
    type: Number,
    required: true
  },
  cost: Number,
  image: String,
  stock: {
    type: Number,
    default: 0
  },
  status: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  },
  synced_from_tapkobo: {
    type: Boolean,
    default: false
  },
  last_sync_at: Date,
  created_at: {
    type: Date,
    default: Date.now
  },
  updated_at: {
    type: Date,
    default: Date.now
  }
});

export const Product = mongoose.model('Product', productSchema);
```

### Order Model

```typescript
// models/Order.ts
import mongoose from 'mongoose';

const orderSchema = new mongoose.Schema({
  _id: String,
  customer_id: {
    type: String,
    required: true
  },
  items: [{
    product_id: String,
    quantity: Number,
    unit_price: Number,
    subtotal: Number
  }],
  subtotal: Number,
  tax: Number,
  discount: Number,
  total: {
    type: Number,
    required: true
  },
  payment_method: String,
  status: {
    type: String,
    enum: ['PENDING', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'],
    default: 'PENDING'
  },
  source: {
    type: String,
    enum: ['website', 'tapkobo'],
    default: 'website'
  },
  created_at: {
    type: Date,
    default: Date.now
  },
  updated_at: {
    type: Date,
    default: Date.now
  }
});

export const Order = mongoose.model('Order', orderSchema);
```

---

## Error Handling

### Global Error Handler

```typescript
// middleware/error-handler.ts
import { Request, Response, NextFunction } from 'express';

export interface AppError extends Error {
  status?: number;
  code?: string;
}

export function errorHandler(err: AppError, req: Request, res: Response, next: NextFunction) {
  const status = err.status || 500;
  const message = err.message || 'Internal server error';

  console.error(`[Error] ${status}: ${message}`, err);

  res.status(status).json({
    error: message,
    code: err.code,
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack })
  });
}

// Register in app.ts
app.use(errorHandler);
```

---

## Testing

### Test Webhook Endpoint

```bash
# Install httpie or use curl
brew install httpie

# Test with valid signature
SECRET="your-webhook-secret"
PAYLOAD='{"type":"product.updated","data":{"id":"prod-123","name":"Test"},"timestamp":"2024-06-19T10:30:00Z"}'
SIGNATURE=$(node -e "console.log(require('crypto').createHmac('sha256', '$SECRET').update('$PAYLOAD').digest('hex'))")

http POST https://api.sofiajofiel.com/api/webhooks/tapkobo \
  x-webhook-signature:$SIGNATURE \
  < payload.json
```

### Test Product Endpoints

```bash
# Create product
http POST https://api.sofiajofiel.com/api/products \
  Authorization:"Bearer $TAPKOBO_API_KEY" \
  id=prod-123 \
  name="Rick Owen's Boot" \
  sku=ROB-001 \
  price=800000 \
  stock=5

# Update product
http PATCH https://api.sofiajofiel.com/api/products/prod-123 \
  Authorization:"Bearer $TAPKOBO_API_KEY" \
  stock=3

# Get all products
http https://api.sofiajofiel.com/api/products \
  Authorization:"Bearer $TAPKOBO_API_KEY"
```

---

## Deployment Checklist

- [ ] Environment variables set on production server
- [ ] API endpoints tested with Postman/Insomnia
- [ ] Webhook endpoint tested with sample payloads
- [ ] CORS configured if different domains
- [ ] Error logging configured
- [ ] Rate limiting implemented for API endpoints
- [ ] Database indexes created for product_id, customer_id, order_id
- [ ] SSL/TLS certificates configured
- [ ] Integration status monitored in Stallo dashboard

---

## Support

For issues or questions:
1. Check Stallo integration logs
2. Verify webhook signatures
3. Check API keys and secrets
4. Review database connections
5. Contact support@tapkobo.io
