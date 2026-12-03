# Stallo

Sell. Stock. Pay.

Stallo is a native mobile app built with Expo and React Native in [`mobile/`](./mobile). Supabase migrations and Edge Functions live in [`supabase/`](./supabase).

## Mobile development

```sh
cd mobile
npm install
npm start
```

Build and run on a simulator or device with `npm run ios` or `npm run android`. Run the TypeScript check with `npm run lint`.

Copy `mobile/.env.example` to `mobile/.env` and set the Supabase project URL and publishable/anon key. Never put service-role keys or other server secrets in the mobile app.
