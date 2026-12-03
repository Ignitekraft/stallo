-- Allow users to update their own display_name
drop policy if exists "users can update own display_name" on public.organization_members;
create policy "users can update own display_name" on public.organization_members
for update to authenticated
using (user_id = auth.uid())
with check (user_id = auth.uid());

-- Modify existing policy to be more specific
drop policy if exists "owners/managers can update members" on public.organization_members;
create policy "owners/managers can update members" on public.organization_members
for update to authenticated
using (public.has_org_role(auth.uid(), organization_id, array['owner','manager']::public.app_role[]));
