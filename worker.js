// Prime Ticks backend — Cloudflare Worker
// Serves the static storefront (ASSETS binding) and the product API
// backed by Workers KV (PRODUCTS binding).
//
// Required bindings / secrets (set in Cloudflare, never in this file):
//   PRODUCTS       KV namespace binding
//   ASSETS         Static assets binding (wrangler.toml [assets])
//   ADMIN_PASSWORD Secret — the owner's admin password
//
// API (same origin, JSON):
//   GET    /api/products            public catalogue
//   GET    /api/admin/products      list (Bearer password)
//   POST   /api/admin/products      create
//   PUT    /api/admin/products/:id  replace
//   DELETE /api/admin/products/:id  delete
//   POST   /api/admin/seed          one-time seed with a product array
//                                   (only works while the catalogue is empty)

const KEY = "products";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function error(message, status) {
  return json({ error: message }, status);
}

function isAuthed(request, env) {
  const expected = env.ADMIN_PASSWORD || "";
  if (!expected) return false;
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (token.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) {
    diff |= token.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

async function loadProducts(env) {
  const raw = await env.PRODUCTS.get(KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveProducts(env, products) {
  await env.PRODUCTS.put(KEY, JSON.stringify(products));
}

function cleanProduct(body, existingId) {
  if (!body || typeof body !== "object") return null;
  const name = String(body.name || "").trim().slice(0, 120);
  const price = Math.round(Number(body.price));
  const image = String(body.image || "").trim();
  if (!name || !Number.isFinite(price) || price <= 0 || !image) return null;
  // Keep image payloads sane (admin resizes to ~1000px JPEG first).
  if (image.length > 2_500_000) return null;
  return {
    id: existingId ?? crypto.randomUUID(),
    name,
    price,
    brand: String(body.brand || "Prime Ticks").trim().slice(0, 60) || "Prime Ticks",
    category: String(body.category || "Classic").trim().slice(0, 60) || "Classic",
    description: String(body.description || "").trim().slice(0, 1000),
    image,
    inStock: body.inStock !== false,
    featured: body.featured === true,
    compareAtPrice:
      Number(body.compareAtPrice) > price ? Math.round(Number(body.compareAtPrice)) : null,
    badge: ["New", "Best seller"].includes(body.badge) ? body.badge : "",
    quantityLeft:
      body.quantityLeft === null || body.quantityLeft === undefined || body.quantityLeft === ""
        ? null
        : Math.max(0, Math.round(Number(body.quantityLeft)) || 0),
    images: Array.isArray(body.images)
      ? body.images.filter((i) => typeof i === "string" && i && i.length <= 2500000).slice(0, 4)
      : [],
    variants: Array.isArray(body.variants)
      ? body.variants
          .filter((v) => v && String(v.name || "").trim())
          .slice(0, 8)
          .map((v) => ({
            name: String(v.name).trim().slice(0, 40),
            image: typeof v.image === "string" && v.image.length <= 2500000 ? v.image : "",
          }))
      : [],
    reviews: Array.isArray(body.reviews)
      ? body.reviews
          .filter((r) => r && String(r.text || "").trim())
          .slice(0, 50)
          .map((r) => ({
            name: String(r.name || "Customer").trim().slice(0, 60),
            rating: Math.min(5, Math.max(1, Math.round(Number(r.rating)) || 5)),
            text: String(r.text).trim().slice(0, 500),
          }))
      : [],
    alt: String(body.alt || name).trim().slice(0, 200),
    specs: Array.isArray(body.specs) ? body.specs.slice(0, 12) : [],
  };
}

const SETTINGS_KEY = "settings";
const DEFAULT_SETTINGS = {
  announcementText: "Nationwide delivery · No pay on delivery · Order on WhatsApp",
  announcementEnabled: true,
  giftWrapFee: 1000,
  promoCodes: [],
  priceRangeMin: 0,
  priceRangeMax: 0,
};

async function loadSettings(env) {
  const raw = await env.PRODUCTS.get(SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function cleanSettings(body) {
  if (!body || typeof body !== "object") return null;
  return {
    announcementText: String(body.announcementText || "").trim().slice(0, 160),
    announcementEnabled: body.announcementEnabled !== false,
    giftWrapFee: Math.max(0, Math.round(Number(body.giftWrapFee)) || 0),
    priceRangeMin: Math.max(0, Math.round(Number(body.priceRangeMin)) || 0),
    priceRangeMax: Math.max(0, Math.round(Number(body.priceRangeMax)) || 0),
    promoCodes: Array.isArray(body.promoCodes)
      ? body.promoCodes
          .filter((c) => c && String(c.code || "").trim())
          .slice(0, 50)
          .map((c) => ({
            code: String(c.code).trim().toUpperCase().slice(0, 30),
            percentOff: Math.min(90, Math.max(1, Math.round(Number(c.percentOff)) || 0)),
          }))
          .filter((c) => c.percentOff > 0)
      : [],
  };
}

const ORDERS_KEY = "orders";

async function loadOrders(env) {
  const raw = await env.PRODUCTS.get(ORDERS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function cleanOrder(body) {
  if (!body || typeof body !== "object") return null;
  const customer = body.customer || {};
  const name = String(customer.name || "").trim().slice(0, 120);
  const email = String(customer.email || "").trim().slice(0, 160);
  const phone = String(customer.phone || "").trim().slice(0, 40);
  const items = Array.isArray(body.items)
    ? body.items.slice(0, 50).map((i) => ({
        name: String((i && i.name) || "").trim().slice(0, 120),
        variant: String((i && i.variant) || "").trim().slice(0, 60),
        quantity: Math.max(1, Math.round(Number(i && i.quantity)) || 1),
        price: Math.max(0, Math.round(Number(i && i.price)) || 0),
      })).filter((i) => i.name)
    : [];
  const total = Math.round(Number(body.total));
  if (!name || !email || !phone || items.length === 0 || !Number.isFinite(total) || total <= 0) return null;
  return {
    id: "PT-" + Date.now().toString(36).toUpperCase() + "-" + crypto.randomUUID().slice(0, 6).toUpperCase(),
    status: "pending_payment",
    createdAt: new Date().toISOString(),
    customer: {
      name, email, phone,
      address: String(customer.address || "").trim().slice(0, 300),
      city: String(customer.city || "").trim().slice(0, 80),
      state: String(customer.state || "").trim().slice(0, 60),
      notes: String(customer.notes || "").trim().slice(0, 500),
    },
    items,
    subtotal: Math.max(0, Math.round(Number(body.subtotal)) || 0),
    deliveryFee: Math.max(0, Math.round(Number(body.deliveryFee)) || 0),
    giftWrapFee: Math.max(0, Math.round(Number(body.giftWrapFee)) || 0),
    promoCode: String(body.promoCode || "").trim().slice(0, 30),
    total,
    paystackReference: "",
    paidAt: "",
  };
}

function naira(n) {
  return "NGN " + Number(n || 0).toLocaleString("en-NG");
}

async function sendOrderEmail(env, order) {
  const apiKey = env.RESEND_API_KEY || "";
  const to = env.ORDER_ALERT_EMAIL || "primetick.ng@gmail.com";
  if (!apiKey) return { sent: false, reason: "RESEND_API_KEY not set" };
  const lines = order.items.map((i) =>
    `- ${i.name}${i.variant ? " (" + i.variant + ")" : ""} x${i.quantity} — ${naira(i.price * i.quantity)}`
  );
  const text = [
    "New paid order on Prime Ticks",
    "",
    "Order: " + order.id,
    "Paystack reference: " + order.paystackReference,
    "Total paid: " + naira(order.total),
    "",
    "Customer: " + order.customer.name,
    "Phone: " + order.customer.phone,
    "Email: " + order.customer.email,
    "Address: " + [order.customer.address, order.customer.city, order.customer.state].filter(Boolean).join(", "),
    order.customer.notes ? "Notes: " + order.customer.notes : "",
    "",
    "Items:",
    ...lines,
    "",
    "Subtotal: " + naira(order.subtotal),
    "Delivery: " + naira(order.deliveryFee),
    order.giftWrapFee ? "Gift wrap: " + naira(order.giftWrapFee) : "",
    order.promoCode ? "Promo: " + order.promoCode : "",
    "",
    "Message the customer on WhatsApp to confirm exact delivery fee and dispatch.",
  ].filter(Boolean).join("\n");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: env.ORDER_FROM_EMAIL || "Prime Ticks <onboarding@resend.dev>",
      to: [to],
      reply_to: order.customer.email,
      subject: "New paid order " + order.id + " — " + naira(order.total),
      text,
    }),
  });
  return { sent: res.ok, status: res.status };
}

async function hmacSha512Hex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-512" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function handleApi(request, env, url) {
  const path = url.pathname;

  if (path === "/api/products" && request.method === "GET") {
    return json(await loadProducts(env));
  }

  if (path === "/api/settings" && request.method === "GET") {
    const settings = await loadSettings(env);
    // Promo codes are never exposed publicly; /api/promo validates them.
    const { promoCodes, ...publicSettings } = settings;
    return json(publicSettings);
  }

  if (path === "/api/promo" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const code = String((body && body.code) || "").trim().toUpperCase();
    if (!code) return json({ valid: false });
    const settings = await loadSettings(env);
    const match = settings.promoCodes.find((c) => c.code === code);
    return json(
      match ? { valid: true, code: match.code, percentOff: match.percentOff } : { valid: false }
    );
  }

  if (path === "/api/orders" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const order = cleanOrder(body);
    if (!order) return error("Invalid order details.", 400);
    const orders = await loadOrders(env);
    orders.unshift(order);
    await env.PRODUCTS.put(ORDERS_KEY, JSON.stringify(orders.slice(0, 500)));
    return json({ id: order.id, total: order.total }, 201);
  }

  if (path === "/api/paystack/webhook" && request.method === "POST") {
    const secret = env.PAYSTACK_SECRET_KEY || "";
    if (!secret) return error("Paystack webhook not configured.", 503);
    const raw = await request.text();
    const signature = request.headers.get("x-paystack-signature") || "";
    const expected = await hmacSha512Hex(secret, raw);
    if (signature !== expected) return error("Invalid signature.", 401);
    let event;
    try { event = JSON.parse(raw); } catch { return error("Invalid payload.", 400); }
    if (event.event === "charge.success" && event.data) {
      const reference = String(event.data.reference || "");
      const amountKobo = Number(event.data.amount) || 0;
      const orderId = String((event.data.metadata && event.data.metadata.order_id) || "");
      const orders = await loadOrders(env);
      const order = orders.find((o) => o.id === orderId || o.paystackReference === reference);
      if (order && order.status !== "paid" && amountKobo >= order.total * 100) {
        order.status = "paid";
        order.paystackReference = reference;
        order.paidAt = new Date().toISOString();
        await env.PRODUCTS.put(ORDERS_KEY, JSON.stringify(orders));
        await sendOrderEmail(env, order).catch(() => null);
      }
    }
    return json({ received: true });
  }

  if (path.startsWith("/api/admin/")) {
    if (!env.ADMIN_PASSWORD) {
      return error("Admin password is not set up yet.", 503);
    }
    if (!isAuthed(request, env)) {
      return error("Wrong password.", 401);
    }

    if (path === "/api/admin/products" && request.method === "GET") {
      return json(await loadProducts(env));
    }

    if (path === "/api/admin/orders" && request.method === "GET") {
      return json(await loadOrders(env));
    }

    if (path === "/api/admin/settings" && request.method === "GET") {
      return json(await loadSettings(env));
    }

    if (path === "/api/admin/settings" && request.method === "PUT") {
      const body = await request.json().catch(() => null);
      const settings = cleanSettings(body);
      if (!settings) return error("Invalid settings.", 400);
      await env.PRODUCTS.put(SETTINGS_KEY, JSON.stringify(settings));
      return json(settings);
    }

    if (path === "/api/admin/seed" && request.method === "POST") {
      const current = await loadProducts(env);
      if (current.length > 0) {
        return error("Catalogue already has products; seed skipped.", 409);
      }
      const body = await request.json().catch(() => null);
      if (!Array.isArray(body) || body.length === 0) {
        return error("Seed must be a non-empty product array.", 400);
      }
      const cleaned = body.map((p) => cleanProduct(p, p && p.id ? String(p.id) : undefined));
      if (cleaned.some((p) => !p)) {
        return error("One or more seed products are invalid.", 400);
      }
      await saveProducts(env, cleaned);
      return json({ seeded: cleaned.length }, 201);
    }

    if (path === "/api/admin/products" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      const product = cleanProduct(body);
      if (!product) return error("Name, a valid price, and a photo are required.", 400);
      const products = await loadProducts(env);
      products.push(product);
      await saveProducts(env, products);
      return json(product, 201);
    }

    const match = path.match(/^\/api\/admin\/products\/(.+)$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      const products = await loadProducts(env);
      const index = products.findIndex((p) => String(p.id) === id);
      if (index === -1) return error("Watch not found.", 404);

      if (request.method === "PUT") {
        const body = await request.json().catch(() => null);
        const product = cleanProduct(body, products[index].id);
        if (!product) return error("Name, a valid price, and a photo are required.", 400);
        products[index] = product;
        await saveProducts(env, products);
        return json(product);
      }

      if (request.method === "DELETE") {
        products.splice(index, 1);
        await saveProducts(env, products);
        return new Response(null, { status: 204 });
      }
    }

    return error("Not found.", 404);
  }

  return error("Not found.", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (!env.PRODUCTS) {
        return error("Product database is not connected yet.", 503);
      }
      return handleApi(request, env, url);
    }
    // Everything else: the static storefront.
    return env.ASSETS.fetch(request);
  },
};
