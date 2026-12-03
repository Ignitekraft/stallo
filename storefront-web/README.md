# Stallo hosted storefront

This is the public, static storefront frontend. Merchants configure their store in the Stallo mobile app under **More → Online store**. It offers five distinct designs: **Studio** (clean and product-first), **Gallery** (image-led and story-rich), **Spotlight** (high-impact product features), **Market** (dense, category-led browsing), and **Heritage** (warm, story-driven presentation).

Stores include separate Home, Shop, Product, About, Contact, and Policies views. The Shop supports text search, category filtering, and sorting. Merchants can customize colors, typography, product arrangement, card treatment and button shape; edit page copy, contact information and policies; add a banner; receive WhatsApp enquiries and order requests; and accept online card checkout through their existing Stallo payment setup.

## Deploy the frontend to Vercel

Create a separate Vercel project for this directory and set its **Root Directory** to `storefront-web`.

- Framework preset: **Other**
- Build command: `npm run build`
- Output directory: `dist`
- Install command: leave the default (there are no third-party packages)
- Environment variables:
  - `SUPABASE_URL`: the HTTPS URL of the Stallo Supabase project
  - `SUPABASE_ANON_KEY`: that project's public anon key (never use the service-role key here)

The build fails if either variable is missing. `config.json` is generated into the deployment output and contains only those public values.

In the Vercel project settings, add the wildcard domain used for merchant subdomains (for example `*.ignitekraft.com`). Keep the apex domain on its existing website unless you intentionally want to move it. Follow the DNS records Vercel shows for that project. The Supabase Edge Function's `STORE_ROOT_DOMAIN` secret must match the root domain; it defaults to `ignitekraft.com` only when the secret is unset.

## Custom domains

Merchants first add the TXT record shown in the mobile manager to prove domain control. Verification does **not** attach a hostname to Vercel. An administrator must also add each verified custom hostname to this Vercel project and configure the DNS records Vercel provides. Only then will the custom domain serve the storefront.

## Backend prerequisites

Apply the hosted-storefront migration and deploy the `storefront` Supabase Edge Function before publishing stores. Configure `STORE_ROOT_DOMAIN` as a Supabase function secret if using a root other than `ignitekraft.com`. Online card checkout also requires the merchant's existing payment provider setup to be enabled.

Local build check:

```sh
SUPABASE_URL=https://your-project.supabase.co SUPABASE_ANON_KEY=your-public-anon-key npm run build
```

The storefront reads live products and stock from the store's assigned branch. New stores use the workspace's default branch, while existing stores keep their current stock source. Order totals and stock availability are recalculated server-side. Local delivery fees are not calculated at checkout; merchants confirm those with customers.
