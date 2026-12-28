# Prime Ticks — E-commerce Store

A fully functional e-commerce website built for a client: a premium
liquid-glass wristwatch store for the Nigerian market.

**Live:** https://shop.primeticksng.workers.dev

## Features

- Premium liquid-glass storefront, dark/light mode, full-screen on PC, mobile-first
- Product catalogue with search, brand/category filters, price range and sorting
- Buy Now + Add to Cart, wishlist, compare, quick view, colour variants, photo galleries
- Paystack card/transfer checkout + WhatsApp ordering
- Delivery by state, gift wrap, promo codes, sale badges, stock alerts
- Automatic email alert for every paid order (Paystack webhook + Resend)
- Private admin dashboard — the owner adds/edits stock, prices, photos and
  settings himself, no developer needed
- SEO, social share previews, per-product share links

## Stack

- Single-file HTML/CSS/JS storefront (no build step)
- Cloudflare Workers + Workers KV backend (`worker.js`): product API,
  admin auth, settings, promo validation, orders, Paystack webhook
- Paystack Inline checkout, Resend email alerts
- Zero monthly platform fees

## Notes

- Secrets (admin password, Paystack secret key, Resend API key) live only in
  Cloudflare Worker secrets — never in this repo.
- The Paystack public key in the storefront is public by design.

Built by [Halo](https://x.com/0xHalo_)
