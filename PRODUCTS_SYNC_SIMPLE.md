# Products Sync Setup - Solo Dev Edition

**Goal:** Stallo products automatically appear on sofiajofiel.com
**Time:** 2-3 hours solo  
**Complexity:** Low  

---

## 🎯 What Actually Happens

```
You create product in Stallo
    ↓ (Stallo sends data)
Website receives it
    ↓
Website saves to database
    ↓
Product appears on sofiajofiel.com
```

That's it. That's the whole flow.

---

## 📋 Prerequisites

You need:
- Website backend with Node.js/Express (we'll set this up from scratch)
- MongoDB database (or any database)
- Can run commands in terminal

---

## 🚀 Step 1: Create Website Backend (30 mins)

If you have zero backend, create one:

```bash
cd /path/to/sofiajofiel-website  # or create this folder
mkdir backend
cd backend

npm init -y
npm install express cors dotenv mongoose
```

Create `server.js`:

```javascript
const express = require('express');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

// Simple product storage (we'll add MongoDB after)
const products = {};

// Receive products from Stallo
app.post('/api/products', (req, res) => {
  const { id, name, sku, category, price, image, stock } = req.body;
  
  if (!id || !name) {
    return res.status(400).json({ error: 'Missing id or name' });
  }

  // Save product
  products[id] = { id, name, sku, category, price, image, stock };
  console.log('Product saved:', name);

  res.json({ success: true, product: products[id] });
});

// Get all products (for your website to display)
app.get('/api/products', (req, res) => {
  res.json(Object.values(products));
});

// Update product (for stock updates later)
app.patch('/api/products/:id', (req, res) => {
  if (!products[req.params.id]) {
    return res.status(404).json({ error: 'Product not found' });
  }
  
  Object.assign(products[req.params.id], req.body);
  res.json({ success: true, product: products[req.params.id] });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
```

Create `.env`:

```env
PORT=5000
```

Test it locally:

```bash
node server.js
# Should see: Server running on port 5000

# In another terminal:
curl http://localhost:5000/api/products
# Should return: []
```

✅ Done! Your backend is ready.

---

## 🔐 Step 2: Add API Key Security (15 mins)

Stallo will send an API key. Check for it:

Update `server.js`:

```javascript
const express = require('express');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const products = {};

// Check API key on every request
const checkApiKey = (req, res, next) => {
  const authHeader = req.headers.authorization;
  const token = authHeader?.split(' ')[1];

  if (token !== process.env.TAPKOBO_API_KEY) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
};

// Use checkApiKey on protected routes
app.post('/api/products', checkApiKey, (req, res) => {
  const { id, name, sku, category, price, image, stock } = req.body;
  
  if (!id || !name) {
    return res.status(400).json({ error: 'Missing id or name' });
  }

  products[id] = { id, name, sku, category, price, image, stock };
  console.log('Product saved:', name);

  res.json({ success: true, product: products[id] });
});

app.get('/api/products', (req, res) => {
  res.json(Object.values(products));
});

app.patch('/api/products/:id', checkApiKey, (req, res) => {
  if (!products[req.params.id]) {
    return res.status(404).json({ error: 'Product not found' });
  }
  
  Object.assign(products[req.params.id], req.body);
  res.json({ success: true, product: products[req.params.id] });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
```

Update `.env`:

```env
PORT=5000
TAPKOBO_API_KEY=your-secret-key-here
```

Generate a secure key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Copy that output to `.env` as your `TAPKOBO_API_KEY`.

---

## 🌐 Step 3: Deploy Website Backend (30 mins)

Your backend needs to be on the internet so Stallo can reach it.

**Option A: Vercel (Easiest)**

```bash
npm install -g vercel
vercel
# Follow prompts, it'll give you a URL like:
# https://your-backend.vercel.app
```

Save that URL—you'll need it in Stallo.

**Option B: Railway.app**

1. Go to https://railway.app
2. Connect GitHub (or upload folder)
3. Deploy
4. Copy the public URL

**Option C: Heroku/Render/Any host**

Deploy like you normally would. Just need a public URL.

---

## ⚙️ Step 4: Configure in Stallo (10 mins)

In Stallo, go to **Settings → Integrations → Website Sync**:

Click **+ Add New Integration**

Fill in:

| Field | Value |
|-------|-------|
| Website Name | Sofia Jofiel Store |
| Website URL | https://sofiajofiel.com |
| API Base URL | `https://your-backend.vercel.app` |
| API Key | From your `.env` TAPKOBO_API_KEY |
| Webhook Secret | (leave blank for now) |
| Sync Products | ✅ ON |
| Sync Orders | OFF (we'll add later) |

Click **Test Connection**

You should see: ✅ **Connection successful**

If it fails, check:
- Is backend running?
- Is URL correct?
- Is API key correct?

---

## 🧪 Step 5: Test It (15 mins)

In Stallo:

1. Go to **Products**
2. Click **+ Add Product**
3. Fill in:
   - Name: "Test Boot"
   - SKU: "TEST-001"
   - Price: 500000
   - Stock: 5
   - Add an image if you want
4. Click **Save**

**Check if it worked:**

```bash
curl https://your-backend.vercel.app/api/products
```

You should see your product in the response!

Or from Stallo:
- Go to **Settings → Integrations**
- Click your integration
- You should see "Last Sync: just now" ✅

---

## 📱 Step 6: Display on Website (30 mins)

Now your products are in the backend. Display them on your website frontend:

**HTML Example:**

```html
<div id="products"></div>

<script>
fetch('https://your-backend.vercel.app/api/products')
  .then(r => r.json())
  .then(products => {
    const html = products.map(p => `
      <div class="product">
        <img src="${p.image}" alt="${p.name}">
        <h3>${p.name}</h3>
        <p>₦${p.price.toLocaleString()}</p>
        <p>${p.stock} in stock</p>
      </div>
    `).join('');
    document.getElementById('products').innerHTML = html;
  });
</script>
```

**React Example:**

```jsx
import { useEffect, useState } from 'react';

export default function Products() {
  const [products, setProducts] = useState([]);

  useEffect(() => {
    fetch('https://your-backend.vercel.app/api/products')
      .then(r => r.json())
      .then(setProducts);
  }, []);

  return (
    <div>
      {products.map(p => (
        <div key={p.id}>
          <img src={p.image} alt={p.name} />
          <h3>{p.name}</h3>
          <p>₦{p.price.toLocaleString()}</p>
          <p>{p.stock} in stock</p>
        </div>
      ))}
    </div>
  );
}
```

---

## ✅ Done!

Your setup is complete. You now have:

✅ Backend accepting products from Stallo
✅ API secured with API key  
✅ Products stored and retrievable  
✅ Deployed to the internet  
✅ Connected to Stallo
✅ Products displaying on website  

---

## 🔄 Now What?

### Add More Products
1. In Stallo, create/edit products
2. They automatically sync to your website
3. Refresh your website to see them

### Update Stock
Products update immediately when you change stock in Stallo.

### Add MongoDB (Optional)
Right now products are stored in memory (cleared when server restarts).

If you want persistence, replace the `products = {}` object with MongoDB:

```javascript
const mongoose = require('mongoose');

mongoose.connect(process.env.MONGO_URL);

const productSchema = new mongoose.Schema({
  id: String,
  name: String,
  sku: String,
  category: String,
  price: Number,
  image: String,
  stock: Number
});

const Product = mongoose.model('Product', productSchema);

// Then use:
app.post('/api/products', checkApiKey, async (req, res) => {
  const product = await Product.findByIdAndUpdate(
    req.body.id,
    req.body,
    { upsert: true, new: true }
  );
  res.json({ success: true, product });
});

app.get('/api/products', async (req, res) => {
  const products = await Product.find();
  res.json(products);
});
```

Add to `.env`:
```env
MONGO_URL=your-mongodb-connection-string
```

---

## 🆘 Troubleshooting

| Problem | Solution |
|---------|----------|
| "Connection failed" in Stallo | Check backend URL is accessible: `curl https://your-url/api/products` |
| 401 Unauthorized | Verify API key in Stallo matches `.env` |
| Products not appearing | Check backend logs: `vercel logs` |
| Images broken | Verify image URL is accessible |

---

## 📝 Next Steps (When You're Ready)

1. **Orders syncing** (customers buy on website → appears in Stallo)
2. **Stock updates** (when you sell → website updates)
3. **Add to cart / checkout** (so customers can actually buy)

For now, you have products syncing. That's huge!

---

**You're done.** Ship this. Verify it works. Then come back for the next feature.

No overthinking. No enterprise patterns. Just working software.
