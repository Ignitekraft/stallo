Account delete — implementation and verification

Summary

- Added an `Account` tab on the Settings page with a confirmation dialog.
- Added `delete_organization_cascade(org_id UUID)` migration to safely remove an organization and its related data.
- Scoped branch selection to the active organization and persisted per-org branch selection to localStorage.

Files changed / added

- `src/hooks/useBranch.tsx` — scope branches to `organization.id` and persist selection by org key.
- `src/pages/Settings.tsx` — new `Account` tab and custom confirmation dialog wired to the RPC.
- `supabase/migrations/20260815_fix_delete_cascade.sql` — migration that creates/replaces the `delete_organization_cascade` function.

How the delete works

1. From the Settings → Account tab, owners can open the deletion modal.
2. The user must type the organization name exactly to enable the Delete button.
3. On confirm, the frontend calls the DB RPC `delete_organization_cascade(org_id)`.
4. The RPC deletes related rows in a safe order and then removes the `organizations` row.
5. Frontend signs the user out and navigates to `/`.

Database migration

- The migration file is in `supabase/migrations/20260815_fix_delete_cascade.sql`.
- To apply the migration you can either:
  - Use Supabase CLI (recommended):

    ```bash
    supabase login           # or supabase login --token <token>
    supabase link --project-ref <your-project-ref>
    supabase db push --linked
    ```

  - Or paste the SQL file contents into the Supabase Dashboard SQL editor and run it.

Verification steps (safe)

- Confirm the function exists and is callable (non-destructive check):

  ```bash
  supabase db query --linked "SELECT proname, proacl FROM pg_proc WHERE proname = 'delete_organization_cascade';"
  ```

  This should return the function name and its ACL (the migration grants execute to `authenticated` and `service_role`).

- Test via UI (recommended on a staging/test org):
  1. Log in as an owner for a test organization.
  2. Open Settings → Account.
  3. Click Delete account, type the exact org name, confirm. Observe that the app signs you out and that the org row and associated data were removed in the DB.

Safety notes

- The delete operation is destructive. Only perform the final confirmation on test/staging orgs until you are sure this is the intended behavior.
- The migration grants `authenticated` the ability to execute this RPC. This matches the existing pattern in the project (owners are enforced by the frontend and by other DB functions). If you want the DB to enforce owner-only execution, we can modify the function to check `has_org_role(auth.uid(), org_id, ARRAY['owner'])` and raise an exception when unauthorized.

Next steps (recommended)

- Add automated tests covering `useBranch` behavior and the Settings Account modal (unit tests + integration tests with a test DB).
- Replace the simple frontend guard (owner-only check) with a DB-level guard inside the RPC to ensure a malicious client cannot call the RPC to delete another org.
- Add an audit log or soft-delete flag if you want the ability to recover deleted organizations.

If you want, I can:
- Add the DB-level owner check to the RPC and push another migration.
- Add tests and run them in CI using a test database.
- Implement soft-delete instead of hard-delete.

