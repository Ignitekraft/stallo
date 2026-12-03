const app = document.querySelector('#app');
const state = { store: null, products: [], services: [], cart: new Map(), modal: '', idempotencyKey: '', search: '', category: 'all', sort: 'featured' };
let apiUrl;
let anonKey;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function serviceCard(service) {
  return `<article class="service-card">
    <div class="service-icon" aria-hidden="true">◷</div>
    ${service.category ? `<p class="product-category">${escapeHtml(service.category)}</p>` : ''}
    <h3>${escapeHtml(service.name)}</h3>
    <p>${escapeHtml(service.description || 'Contact the store to learn more about this service.')}</p>
    <div class="product-actions"><strong>${formatPrice(service.price)}</strong><span>${Number(service.duration_minutes) || 0} min</span></div>
    <button class="button button-small" data-action="request-service" data-id="${escapeHtml(service.id)}">${escapeHtml(state.store?.content.booking_cta || 'Request appointment')}</button>
  </article>`;
}

function safeColor(value, fallback) {
  return /^#[0-9a-f]{6}$/i.test(String(value ?? '')) ? value : fallback;
}

function safeImage(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function formatPrice(value) {
  const amount = Number(value);
  const currency = /^[A-Z]{3}$/.test(state.store.currency) ? state.store.currency : 'NGN';
  if (!Number.isFinite(amount)) return '';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount);
  } catch {
    return `${escapeHtml(state.store.currency_symbol || '₦')}${amount.toFixed(2)}`;
  }
}

function cartItems() {
  return [...state.cart.entries()]
    .map(([id, quantity]) => ({ product: state.products.find((item) => item.id === id), quantity }))
    .filter((item) => item.product);
}

function cartTotal() {
  return cartItems().reduce((total, item) => total + Number(item.product.base_price) * item.quantity, 0);
}

function productCard(product) {
  const image = safeImage(product.image_url);
  const category = product.category ? `<span class="product-category">${escapeHtml(product.category)}</span>` : '';
  const canOrder = state.store.checkout_modes.includes('ORDER_REQUEST');
  return `
    <article class="product-card">
      <div class="product-image">${image
        ? `<img src="${escapeHtml(image)}" alt="" loading="lazy">`
        : '<span aria-hidden="true">✦</span>'}</div>
      <div class="product-info">
        ${category}
        <h3><a href="#product/${encodeURIComponent(product.id)}">${escapeHtml(product.name)}</a></h3>
        <p>${escapeHtml(product.description || '')}</p>
        <div class="product-actions">
          <strong>${formatPrice(product.base_price)}</strong>
          ${canOrder ? `<button class="button button-small" data-action="add" data-id="${escapeHtml(product.id)}">Add to bag</button>` : ''}
        </div>
        <a class="text-button" href="#product/${encodeURIComponent(product.id)}">View details</a>
        ${state.store.checkout_modes.includes('CONTACT') ? `<button class="text-button" data-action="contact" data-id="${escapeHtml(product.id)}">Ask about this item</button>` : ''}
      </div>
    </article>`;
}

function currentPage() {
  const [, route = ''] = location.hash.split('#');
  const [page, ...rest] = route.split('/');
  return { page: page || 'home', id: rest.join('/') };
}

function shopProducts() {
  const query = state.search.trim().toLowerCase();
  const products = state.products.filter((product) => {
    const matchesCategory = state.category === 'all' || product.category === state.category;
    const matchesSearch = !query || [product.name, product.description, product.category]
      .some((value) => String(value || '').toLowerCase().includes(query));
    return matchesCategory && matchesSearch;
  });
  if (state.sort === 'price-low') products.sort((a, b) => Number(a.base_price) - Number(b.base_price));
  if (state.sort === 'price-high') products.sort((a, b) => Number(b.base_price) - Number(a.base_price));
  if (state.sort === 'name') products.sort((a, b) => a.name.localeCompare(b.name));
  return products;
}

function pageContent() {
  const { page, id } = currentPage();
  const { store, products, services } = state;
  if (page === 'shop') {
    const categories = [...new Set(products.map((product) => product.category).filter(Boolean))].sort();
    const visibleProducts = shopProducts();
    return `<section class="collection page-section">
      <div class="section-heading"><div><p class="eyebrow">The collection</p><h1>Shop all</h1></div><span>${visibleProducts.length} of ${products.length} items</span></div>
      <div class="shop-controls">
        <label>Search products<input type="search" data-shop-search value="${escapeHtml(state.search)}" placeholder="Search by name or description"></label>
        <label>Category<select data-shop-category><option value="all">All categories</option>${categories.map((category) => `<option value="${escapeHtml(category)}" ${state.category === category ? 'selected' : ''}>${escapeHtml(category)}</option>`).join('')}</select></label>
        <label>Sort by<select data-shop-sort>
          <option value="featured" ${state.sort === 'featured' ? 'selected' : ''}>Featured</option>
          <option value="name" ${state.sort === 'name' ? 'selected' : ''}>Name</option>
          <option value="price-low" ${state.sort === 'price-low' ? 'selected' : ''}>Price: low to high</option>
          <option value="price-high" ${state.sort === 'price-high' ? 'selected' : ''}>Price: high to low</option>
        </select></label>
      </div>
      <div class="product-grid">${visibleProducts.map(productCard).join('') || '<p class="empty-products">No products match your search.</p>'}</div>
    </section>`;
  }
  if (page === 'services') {
    return `<section class="collection page-section">
      <div class="section-heading"><div><p class="eyebrow">Appointments</p><h1>Services</h1></div><span>${services.length} available</span></div>
      <p class="service-intro">${escapeHtml(store.content.services_intro || 'Choose a service and request a time that works for you. The store will confirm your appointment before payment is due.')}</p>
      <div class="service-grid">${services.map(serviceCard).join('') || '<p class="empty-products">No services are available right now.</p>'}</div>
      ${store.content.booking_policy ? `<p class="service-policy">${escapeHtml(store.content.booking_policy)}</p>` : ''}
      ${store.content.preparation_info ? `<p class="service-preparation"><strong>Before your appointment:</strong> ${escapeHtml(store.content.preparation_info)}</p>` : ''}
    </section>`;
  }
  if (page === 'product') {
    const product = products.find((item) => encodeURIComponent(item.id) === id);
    if (!product) return `<section class="page-section"><p>That product could not be found.</p><a class="button" href="#shop">Browse the shop</a></section>`;
    const image = safeImage(product.image_url);
    return `<section class="product-detail page-section">
      <a class="back-link" href="#shop">← Back to shop</a>
      <div class="product-detail-layout"><div class="product-detail-image">${image ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(product.name)}">` : '<span aria-hidden="true">✦</span>'}</div>
      <div class="product-detail-copy">${product.category ? `<p class="eyebrow">${escapeHtml(product.category)}</p>` : ''}
        <h1>${escapeHtml(product.name)}</h1><p class="detail-price">${formatPrice(product.base_price)}</p>
        <p>${escapeHtml(product.description || 'Contact the store for more details about this item.')}</p>
        ${store.checkout_modes.includes('ORDER_REQUEST') ? `<button class="button" data-action="add" data-id="${escapeHtml(product.id)}">Add to bag</button>` : ''}
        ${store.checkout_modes.includes('CONTACT') ? `<button class="button button-outline" data-action="contact" data-id="${escapeHtml(product.id)}">Ask about this item</button>` : ''}
      </div></div></section>`;
  }
  if (page === 'about') {
    const story = store.content.about || store.content.contact_intro || `Welcome to ${store.store_name}.`;
    const storyParagraphs = String(story).split(/\n{2,}/).map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('');
    const isServiceStore = store.store_type === 'services';
    const exploreHref = isServiceStore ? '#services' : '#shop';
    const exploreLabel = isServiceStore ? (store.content.booking_cta || 'Explore our services') : 'Explore the collection';
    return `<section class="story-page page-section">
      <header class="story-hero"><p class="eyebrow">${isServiceStore ? 'Our practice' : store.store_type === 'combined' ? 'Our world' : 'Our story'}</p>
        <h1>Meet ${escapeHtml(store.store_name)}</h1>
        ${store.content.description ? `<p class="story-lead">${escapeHtml(store.content.description)}</p>` : ''}
      </header>
      <div class="story-layout"><article class="story-copy">${storyParagraphs}</article>
        <aside class="story-aside"><span class="story-aside-mark" aria-hidden="true">✦</span>
          <p class="eyebrow">${isServiceStore ? 'What matters to us' : store.store_type === 'combined' ? 'Made with intention' : 'A thoughtful choice'}</p>
          <h2>${isServiceStore ? 'Personal attention, every step of the way.' : store.store_type === 'combined' ? 'A considered mix of goods and expertise.' : 'Good things, chosen with care.'}</h2>
          <a class="button" href="${exploreHref}">${escapeHtml(exploreLabel)}</a>
        </aside>
      </div>
      <div class="story-footer"><span>01</span><p>${isServiceStore ? 'Every appointment starts with listening.' : 'We believe the details make the difference.'}</p><a href="#contact">Get in touch →</a></div>
    </section>`;
  }
  if (page === 'contact') {
    const content = store.content;
    const isServiceStore = store.store_type === 'services';
    const hasContactDetails = content.contact_email || content.contact_phone || content.contact_address || store.contact_whatsapp;
    return `<section class="contact-page page-section">
      <header class="contact-hero"><p class="eyebrow">Let's talk</p><h1>${isServiceStore ? 'Your next step starts here.' : 'We’re here to help.'}</h1>
        <p>${escapeHtml(content.contact_intro || (isServiceStore ? 'Have a question before requesting an appointment? Reach out and we’ll be happy to help.' : 'Questions about an item or order? Get in touch and we’ll help you find the answer.'))}</p>
      </header>
      ${hasContactDetails ? `<div class="contact-methods">
        ${content.contact_email ? `<a class="contact-method" href="mailto:${escapeHtml(content.contact_email)}"><span class="contact-method-icon" aria-hidden="true">✉</span><span><small>Email us</small><strong>${escapeHtml(content.contact_email)}</strong></span><span class="contact-method-arrow">↗</span></a>` : ''}
        ${content.contact_phone ? `<a class="contact-method" href="tel:${escapeHtml(content.contact_phone)}"><span class="contact-method-icon" aria-hidden="true">⌕</span><span><small>Call us</small><strong>${escapeHtml(content.contact_phone)}</strong></span><span class="contact-method-arrow">↗</span></a>` : ''}
        ${content.contact_address ? `<div class="contact-method"><span class="contact-method-icon" aria-hidden="true">⌖</span><span><small>${isServiceStore ? 'Service area' : 'Find us'}</small><strong>${escapeHtml(content.contact_address)}</strong></span></div>` : ''}
        ${store.contact_whatsapp ? `<button class="contact-method contact-method-action" data-action="contact"><span class="contact-method-icon" aria-hidden="true">↗</span><span><small>WhatsApp</small><strong>Message our team</strong></span><span class="contact-method-arrow">↗</span></button>` : ''}
      </div>` : '<p class="contact-empty">Contact details are not available right now.</p>'}
      ${isServiceStore ? `<a class="contact-next-step" href="#services"><span><small>Ready when you are</small><strong>Explore services and request a time</strong></span><span aria-hidden="true">→</span></a>` : ''}
    </section>`;
  }
  if (page === 'policies') {
    const groups = [
      { title: 'Orders & delivery', items: store.store_type !== 'services' ? [['Shipping & delivery', store.content.shipping_policy], ['Returns & exchanges', store.content.returns_policy]] : [] },
      { title: 'Appointments', items: store.store_type !== 'products' ? [['Booking & confirmation', store.content.booking_policy], ['Preparing for your visit', store.content.preparation_info]] : [] },
      { title: 'Your information', items: [['Privacy', store.content.privacy_policy], ['Terms of service', store.content.terms]] },
    ].map((group) => ({ ...group, items: group.items.filter(([, copy]) => String(copy || '').trim()) })).filter((group) => group.items.length);
    return `<section class="policy-page page-section">
      <header class="policy-hero"><p class="eyebrow">The helpful details</p><h1>Policies & information</h1>
        <p>Clear answers about ${store.store_type === 'services' ? 'appointments and your visit' : store.store_type === 'combined' ? 'orders, appointments and your information' : 'orders and your information'}.</p>
      </header>
      ${groups.length ? `<div class="policy-groups">${groups.map((group, index) => `<section class="policy-group"><div class="policy-group-heading"><span>${String(index + 1).padStart(2, '0')}</span><h2>${group.title}</h2></div>
        <div>${group.items.map(([title, copy]) => `<details class="policy-item"><summary>${title}<span aria-hidden="true">+</span></summary><p>${escapeHtml(copy)}</p></details>`).join('')}</div>
      </section>`).join('')}</div>` : `<div class="policy-empty"><h2>Need more information?</h2><p>We’re happy to answer your questions directly.</p><a class="button" href="#contact">Contact ${escapeHtml(store.store_name)}</a></div>`}
      <a class="policy-contact-link" href="#contact">Still have a question? Get in touch →</a>
    </section>`;
  }
  const featured = products.slice(0, 4);
  const serviceSection = services.length ? `<section class="collection"><div class="section-heading"><div><p class="eyebrow">Appointments</p><h2>Our services</h2></div><a href="#services">View services →</a></div>
      <p class="service-intro">${escapeHtml(store.content.services_intro || 'Choose a service and request a time that works for you.')}</p>
      <div class="service-grid">${services.slice(0, 3).map(serviceCard).join('')}</div></section>` : '';
  const productSection = products.length ? `<section class="collection"><div class="section-heading"><div><p class="eyebrow">A considered selection</p><h2>Featured products</h2></div><a href="#shop">View all →</a></div>
      <div class="product-grid">${featured.map(productCard).join('')}</div></section>` : '';
  const serviceOnly = store.store_type === 'services';
  const primaryIsServices = serviceOnly || (!products.length && services.length > 0);
  const primaryHref = primaryIsServices ? '#services' : '#shop';
  const primaryLabel = primaryIsServices ? (store.content.booking_cta || 'Explore our services') : 'Explore the collection';
  return `<section class="hero">
      <div class="hero-copy"><p class="eyebrow">${escapeHtml(store.business_name || store.store_name)}</p>
        <h1>${escapeHtml(store.content.headline || `Welcome to ${store.store_name}`)}</h1><p>${escapeHtml(store.content.description || (serviceOnly ? 'Professional services, thoughtfully delivered.' : 'Thoughtfully selected products, ready for you.'))}</p>
        <div class="hero-actions"><a class="button" href="${primaryHref}">${escapeHtml(primaryLabel)}</a>${store.store_type === 'combined' && services.length && products.length ? '<a class="button button-outline" href="#services">Explore services</a>' : ''}${store.checkout_modes.includes('CONTACT') ? '<a class="button button-outline" href="#contact">Contact us</a>' : ''}</div>
      </div>
      <div class="hero-art" aria-hidden="true">${safeImage(store.content.hero_image_url)
        ? `<img class="hero-image" src="${escapeHtml(safeImage(store.content.hero_image_url))}" alt="">`
        : '<div class="hero-orbit"></div><span>Made for<br>everyday</span>'}</div>
    </section>
    ${productSection}
    ${serviceSection}
    ${store.content.about ? `<section class="about"><p class="eyebrow">A little about us</p><p>${escapeHtml(store.content.about)}</p><a class="text-button" href="#about">Read our story →</a></section>` : ''}`;
}

function cartDialog() {
  if (!state.modal) return '';
  const items = cartItems();
  if (state.modal === 'done') {
    return `<dialog open class="store-dialog"><section class="dialog-card">
      <button class="dialog-close" data-action="close" aria-label="Close">×</button>
      <div class="dialog-icon">✓</div><h2>Order received</h2>
      <p>Your reference is <strong>${escapeHtml(state.lastReference || '')}</strong>. The store will follow up with you.</p>
      <button class="button dialog-primary" data-action="close">Continue shopping</button>
    </section></dialog>`;
  }
  if (state.modal === 'booking-done') {
    return `<dialog open class="store-dialog"><section class="dialog-card">
      <button class="dialog-close" data-action="close" aria-label="Close">×</button>
      <div class="dialog-icon">✓</div><h2>Request received</h2>
      <p>Your reference is <strong>${escapeHtml(state.bookingReference || '')}</strong>.</p>
      <p>The store will confirm your requested appointment and follow up about payment. No payment has been taken.</p>
      <button class="button dialog-primary" data-action="close">Continue</button>
    </section></dialog>`;
  }
  if (state.modal === 'info') {
    return `<dialog open class="store-dialog"><section class="dialog-card">
      <button class="dialog-close" data-action="close" aria-label="Close">×</button>
      <h2>Contact this store</h2><p>${escapeHtml(state.infoMessage || '')}</p>
      <button class="button dialog-primary" data-action="close">Close</button>
    </section></dialog>`;
  }
  if (state.modal === 'checkout') {
    const fulfillment = [
      state.store.pickup_enabled ? '<option value="PICKUP">Pickup</option>' : '',
      state.store.local_delivery_enabled ? '<option value="LOCAL_DELIVERY">Local delivery</option>' : '',
    ].filter(Boolean).join('');
    return `<dialog open class="store-dialog"><section class="dialog-card">
      <button class="dialog-close" data-action="back-to-cart" aria-label="Back to cart">←</button>
      <h2>Contact and delivery</h2>
      <form id="order-form">
        <label>Full name<input name="customer_name" autocomplete="name" required maxlength="120"></label>
        <label>Email<input name="customer_email" type="email" autocomplete="email" required maxlength="254"></label>
        <label>Phone (optional)<input name="customer_phone" type="tel" autocomplete="tel" maxlength="40"></label>
        <input type="hidden" name="checkout_mode" value="ORDER_REQUEST">
        <label>Fulfilment<select name="fulfillment_method" required>${fulfillment}</select></label>
        ${state.store.local_delivery_enabled ? '<label class="address-field" hidden>Delivery address<textarea name="delivery_address" maxlength="500"></textarea></label>' : ''}
        <label>Note (optional)<textarea name="customer_note" maxlength="500"></textarea></label>
        <div class="order-total"><span>Total</span><strong>${formatPrice(cartTotal())}</strong></div>
        <p class="form-error" id="form-error" role="alert" hidden></p>
        <button class="button dialog-primary" type="submit">Continue</button>
        <p class="fine-print">Delivery charges, if any, are confirmed by the store.</p>
      </form>
    </section></dialog>`;
  }
  if (state.modal === 'booking') {
    const service = state.services.find((item) => item.id === state.bookingServiceId);
    return `<dialog open class="store-dialog"><section class="dialog-card">
      <button class="dialog-close" data-action="close" aria-label="Close">×</button>
      <h2>Request an appointment</h2>
      <p class="booking-service">${escapeHtml(service?.name || '')} · ${service ? formatPrice(service.price) : ''}</p>
      <form id="booking-form">
        <label>Full name<input name="customer_name" autocomplete="name" required maxlength="120"></label>
        <label>Email<input name="customer_email" type="email" autocomplete="email" required maxlength="254"></label>
        <label>Phone (optional)<input name="customer_phone" type="tel" autocomplete="tel" maxlength="40"></label>
        <label>Requested date and time<input name="scheduled_at" type="datetime-local" required></label>
        <label>Note (optional)<textarea name="customer_note" maxlength="500"></textarea></label>
        <p class="fine-print">This is a request, not a confirmed appointment. The store will confirm the time before any payment is due.</p>
        <p class="form-error" id="form-error" role="alert" hidden></p>
        <button class="button dialog-primary" type="submit">Send request</button>
      </form>
    </section></dialog>`;
  }

  return `<dialog open class="store-dialog"><section class="dialog-card">
    <button class="dialog-close" data-action="close" aria-label="Close">×</button>
    <h2>Your bag <span class="muted">(${items.length})</span></h2>
    ${items.length ? items.map(({ product, quantity }) => `
      <div class="cart-line">
        <div><strong>${escapeHtml(product.name)}</strong><small>${formatPrice(product.base_price)} each</small></div>
        <div class="quantity-control">
          <button data-action="decrease" data-id="${escapeHtml(product.id)}" aria-label="Decrease quantity">−</button>
          <span>${quantity}</span>
          <button data-action="increase" data-id="${escapeHtml(product.id)}" aria-label="Increase quantity">+</button>
        </div>
      </div>`).join('') : '<p>Your bag is empty. Browse the collection to get started.</p>'}
    ${items.length ? `<div class="order-total"><span>Subtotal</span><strong>${formatPrice(cartTotal())}</strong></div>
      <button class="button dialog-primary" data-action="checkout">Continue to checkout</button>` : ''}
  </section></dialog>`;
}

function render() {
  const store = state.store;
  const logo = safeImage(store.logo_url);
  const announcement = store.content.announcement
    ? `<div class="announcement">${escapeHtml(store.content.announcement)}</div>` : '';
  const canOrder = state.products.length > 0 && store.checkout_modes.includes('ORDER_REQUEST');
  document.documentElement.style.setProperty('--brand', safeColor(store.theme.primary, '#00FEE0'));
  document.documentElement.style.setProperty('--accent', safeColor(store.theme.accent, '#E6FFF9'));
  document.documentElement.style.setProperty('--paper', safeColor(store.theme.surface, '#ffffff'));
  document.documentElement.style.setProperty('--ink', safeColor(store.theme.text, '#1c2927'));
  document.documentElement.style.setProperty('--card-radius', store.theme.card_style === 'minimal' ? '0px' : store.theme.card_style === 'elevated' ? '22px' : '14px');
  document.documentElement.style.setProperty('--button-radius', store.theme.button_shape === 'pill' ? '999px' : store.theme.button_shape === 'square' ? '4px' : '12px');
  document.body.dataset.template = ['minimal', 'editorial', 'bold', 'market', 'heritage', 'service_studio', 'service_portfolio', 'service_appointments', 'service_wellness', 'service_practice', 'combined_collective', 'combined_workshop'].includes(store.template_key) ? store.template_key : 'minimal';
  document.body.dataset.storeType = store.store_type;
  document.body.dataset.serviceLayout = ['cards', 'list', 'editorial'].includes(store.theme.service_layout) ? store.theme.service_layout : 'cards';
  document.body.dataset.font = ['modern', 'editorial', 'rounded', 'humanist', 'book', 'display', 'mono'].includes(store.theme.font) ? store.theme.font : 'modern';
  document.body.dataset.layout = ['grid', 'editorial', 'list'].includes(store.theme.product_layout) ? store.theme.product_layout : 'grid';
  document.body.dataset.cardStyle = ['bordered', 'elevated', 'minimal'].includes(store.theme.card_style) ? store.theme.card_style : 'bordered';
  document.body.classList.toggle('has-hero-image', Boolean(safeImage(store.content.hero_image_url)));
  document.title = `${store.store_name} | Online store`;
  document.querySelector('meta[name="description"]').content = store.content.description
    || (store.store_type === 'services' ? `Explore services at ${store.store_name}.` : `Shop online at ${store.store_name}.`);
  const page = currentPage().page;
  const links = [['home', 'Home'], ['shop', 'Shop'], ['services', 'Services'], ['about', 'Our story'], ['contact', 'Contact'], ['policies', 'Policies']];
  const policyContentKeys = [
    ...(store.store_type !== 'services' ? ['shipping_policy', 'returns_policy'] : []),
    ...(store.store_type !== 'products' ? ['booking_policy', 'preparation_info'] : []),
    'privacy_policy', 'terms',
  ];
  const nav = links.filter(([key]) => key === 'home' || (key === 'shop' && store.store_type !== 'services')
    || (key === 'services' && store.store_type !== 'products')
    || (key === 'about' && (store.content.about || store.content.contact_intro))
    || (key === 'contact' && (store.contact_whatsapp || store.content.contact_email || store.content.contact_phone || store.content.contact_address || store.content.contact_intro))
    || (key === 'policies' && policyContentKeys.some((key) => store.content[key])))
    .map(([key, title]) => `<a href="${key === 'home' ? '#' : `#${key}`}" ${page === key ? 'aria-current="page"' : ''}>${title}</a>`).join('');
  app.innerHTML = `${announcement}
    <header class="site-header">
      <a class="brand" href="#" aria-label="${escapeHtml(store.store_name)} home">
        ${logo ? `<img src="${escapeHtml(logo)}" alt="">` : '<span class="brand-mark">✦</span>'}
        <span>${escapeHtml(store.store_name)}</span>
      </a>
      <nav>${nav}</nav>
      ${canOrder ? `<button class="bag-button" data-action="open-cart" aria-label="Open shopping bag">Bag <span>${state.cart.size}</span></button>` : ''}
    </header>
    ${pageContent()}
    <footer><span>${escapeHtml(store.store_name)}</span><div class="footer-links"><a href="#policies">Policies</a><a href="#contact">Contact</a><span>Powered by Stallo</span></div></footer>
    ${cartDialog()}`;
}

function openWhatsApp(product) {
  const number = String(state.store.contact_whatsapp || '').replace(/\D/g, '');
  if (!number) return showMessage('This store has not added a WhatsApp contact yet.');
  const itemText = product ? ` I have a question about ${product.name}.` : '';
  const text = `Hello, I found ${state.store.store_name} online.${itemText}`;
  window.open(`https://wa.me/${number}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
}

function showMessage(message) {
  state.modal = 'info';
  state.infoMessage = message;
  render();
}

function updateCart(id, delta) {
  const product = state.products.find((item) => item.id === id);
  if (!product) return;
  const quantity = (state.cart.get(id) || 0) + delta;
  if (quantity <= 0) state.cart.delete(id);
  else if (quantity <= 20) state.cart.set(id, quantity);
  render();
}

app.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === 'add' || action === 'increase') updateCart(id, 1);
  if (action === 'decrease') updateCart(id, -1);
  if (action === 'open-cart') { state.modal = 'cart'; render(); }
  if (action === 'close') { state.modal = ''; render(); }
  if (action === 'checkout') {
    state.modal = 'checkout';
    state.idempotencyKey = crypto.randomUUID();
    render();
    const fulfillment = document.querySelector('[name="fulfillment_method"]');
    fulfillment?.addEventListener('change', updateAddressField);
    updateAddressField();
  }
  if (action === 'back-to-cart') { state.modal = 'cart'; render(); }
  if (action === 'request-service') {
    state.bookingServiceId = id;
    state.idempotencyKey = crypto.randomUUID();
    state.modal = 'booking';
    render();
  }
  if (action === 'contact') openWhatsApp(id ? state.products.find((item) => item.id === id) : null);
});

app.addEventListener('input', (event) => {
  if (!event.target.matches('[data-shop-search]')) return;
  state.search = event.target.value;
  const cursor = event.target.selectionStart;
  render();
  const search = app.querySelector('[data-shop-search]');
  search?.focus();
  search?.setSelectionRange(cursor, cursor);
});

app.addEventListener('change', (event) => {
  if (event.target.matches('[data-shop-category]')) state.category = event.target.value;
  if (event.target.matches('[data-shop-sort]')) state.sort = event.target.value;
  if (event.target.matches('[data-shop-category], [data-shop-sort]')) render();
});

window.addEventListener('hashchange', () => {
  render();
  window.scrollTo(0, 0);
});

function updateAddressField() {
  const field = document.querySelector('.address-field');
  const address = document.querySelector('[name="delivery_address"]');
  const isDelivery = document.querySelector('[name="fulfillment_method"]')?.value === 'LOCAL_DELIVERY';
  if (field) field.hidden = !isDelivery;
  if (address) address.required = isDelivery;
}

app.addEventListener('submit', async (event) => {
  if (event.target.id === 'booking-form') {
    event.preventDefault();
    const form = event.target;
    const data = new FormData(form);
    const errorElement = document.querySelector('#form-error');
    const submitButton = form.querySelector('[type="submit"]');
    const requestedAt = new Date(String(data.get('scheduled_at') || ''));
    if (!Number.isFinite(requestedAt.getTime()) || requestedAt.getTime() <= Date.now()) {
      errorElement.textContent = 'Choose a future date and time.';
      errorElement.hidden = false;
      return;
    }
    submitButton.disabled = true;
    submitButton.textContent = 'Sending…';
    errorElement.hidden = true;
    try {
      const response = await fetch(`${apiUrl}/functions/v1/storefront`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: anonKey },
        body: JSON.stringify({
          action: 'request-booking',
          slug: state.store.slug,
          service_id: state.bookingServiceId,
          customer_name: data.get('customer_name'),
          customer_email: data.get('customer_email'),
          customer_phone: data.get('customer_phone'),
          scheduled_at: requestedAt.toISOString(),
          customer_note: data.get('customer_note'),
          idempotency_key: state.idempotencyKey,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'We could not send your request. Please try again.');
      if (result.status !== 'BOOKING_REQUEST_RECEIVED') throw new Error('The store returned an unexpected booking status.');
      state.bookingReference = result.reference_id;
      state.modal = 'booking-done';
      render();
    } catch (error) {
      errorElement.textContent = error instanceof Error ? error.message : 'We could not send your request.';
      errorElement.hidden = false;
      submitButton.disabled = false;
      submitButton.textContent = 'Send request';
    }
    return;
  }
  if (event.target.id !== 'order-form') return;
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  const errorElement = document.querySelector('#form-error');
  const submitButton = form.querySelector('[type="submit"]');
  submitButton.disabled = true;
  submitButton.textContent = 'Submitting…';
  errorElement.hidden = true;
  try {
    const response = await fetch(`${apiUrl}/functions/v1/storefront`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anonKey },
      body: JSON.stringify({
        action: 'submit-order',
        slug: state.store.slug,
        checkout_mode: data.get('checkout_mode'),
        fulfillment_method: data.get('fulfillment_method'),
        customer_name: data.get('customer_name'),
        customer_email: data.get('customer_email'),
        customer_phone: data.get('customer_phone'),
        delivery_address: data.get('delivery_address'),
        customer_note: data.get('customer_note'),
        idempotency_key: state.idempotencyKey,
        items: cartItems().map(({ product, quantity }) => ({ product_id: product.id, quantity })),
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'We could not submit your order. Please try again.');
    if (result.status !== 'ORDER_RECEIVED') throw new Error('The store returned an unexpected order status.');
    state.cart.clear();
    state.modal = 'done';
    state.lastReference = result.reference_id;
    render();
  } catch (error) {
    errorElement.textContent = error instanceof Error ? error.message : 'We could not submit your order.';
    errorElement.hidden = false;
    submitButton.disabled = false;
    submitButton.textContent = 'Continue';
  }
});

async function loadStore() {
  const configResponse = await fetch('/config.json', { cache: 'no-store' });
  if (!configResponse.ok) throw new Error('Storefront configuration is unavailable.');
  const config = await configResponse.json();
  apiUrl = String(config.supabaseUrl || '').replace(/\/+$/, '');
  anonKey = String(config.anonKey || '');
  if (!/^https:\/\//.test(apiUrl) || !anonKey) throw new Error('Storefront configuration is invalid.');

  const response = await fetch(`${apiUrl}/functions/v1/storefront?host=${encodeURIComponent(location.hostname)}`, {
    headers: { apikey: anonKey },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(response.status === 404 ? 'This store could not be found or is not published.' : result.error || 'We could not load this store.');
  if (!result.store || !Array.isArray(result.products) || !Array.isArray(result.services)) throw new Error('The store returned invalid data.');
  const storeType = ['products', 'services', 'combined'].includes(result.store.store_type)
    ? result.store.store_type
    : 'products';
  state.store = { ...result.store, store_type: storeType };
  state.products = storeType === 'services' ? [] : result.products.filter((product) => product.stock_available);
  state.services = storeType === 'products' ? [] : result.services;
  render();
}

loadStore().catch((error) => {
  console.error('Unable to load Stallo storefront:', error);
  app.innerHTML = `<section class="error-page"><div class="brand-mark">✦</div><h1>Store unavailable</h1><p>${escapeHtml(error instanceof Error ? error.message : 'Please try again later.')}</p><a class="button" href="/">Try again</a></section>`;
});
