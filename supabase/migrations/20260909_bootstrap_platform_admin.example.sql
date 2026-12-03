-- Example: add a platform admin user.
-- Use Supabase Auth user ids; there is no public.users table in this project.

-- INSERT INTO public.platform_admins (user_id, created_by)
-- VALUES ('<AUTH_USER_UUID>', '<AUTH_USER_UUID>');

-- Example using psql or the Supabase SQL editor:
-- INSERT INTO public.platform_admins (user_id, created_by)
-- SELECT id, id
-- FROM auth.users
-- WHERE email = 'you@yourdomain.com'
-- LIMIT 1;

-- Note: Run this on your Supabase project as an authenticated admin/owner. Do not commit real UUIDs into the repo.
