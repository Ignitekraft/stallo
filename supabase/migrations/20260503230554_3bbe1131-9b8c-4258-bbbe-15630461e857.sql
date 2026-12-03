-- =============================================================
-- Proper organization invites flow
-- =============================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.organization_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  email text NOT NULL,
  role public.app_role NOT NULL DEFAULT 'staff',
  token text NOT NULL UNIQUE DEFAULT encode(extensions.gen_random_bytes(24), 'hex'),
  invited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '14 days'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS organization_invites_org_email_active_idx
  ON public.organization_invites (organization_id, lower(email))
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

ALTER TABLE public.organization_invites ENABLE ROW LEVEL SECURITY;

-- Owners/managers can manage invites for their org
DROP POLICY IF EXISTS "invites: org managers read" ON public.organization_invites;
CREATE POLICY "invites: org managers read" ON public.organization_invites
FOR SELECT TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]));

DROP POLICY IF EXISTS "invites: org managers insert" ON public.organization_invites;
CREATE POLICY "invites: org managers insert" ON public.organization_invites
FOR INSERT TO authenticated
WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]));

DROP POLICY IF EXISTS "invites: org managers update" ON public.organization_invites;
CREATE POLICY "invites: org managers update" ON public.organization_invites
FOR UPDATE TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]));

DROP POLICY IF EXISTS "invites: org managers delete" ON public.organization_invites;
CREATE POLICY "invites: org managers delete" ON public.organization_invites
FOR DELETE TO authenticated
USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner','manager']::public.app_role[]));

-- =============================================================
-- Accept invite (called by signed-in user with token)
-- =============================================================
CREATE OR REPLACE FUNCTION public.accept_organization_invite(_token text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv record;
  v_user_email text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_inv FROM public.organization_invites
   WHERE token = _token
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invite not found';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invite already used';
  END IF;
  IF v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invite revoked';
  END IF;
  IF v_inv.expires_at < now() THEN
    RAISE EXCEPTION 'Invite expired';
  END IF;

  SELECT email INTO v_user_email FROM auth.users WHERE id = auth.uid();
  IF lower(v_user_email) <> lower(v_inv.email) THEN
    RAISE EXCEPTION 'Invite was sent to a different email address';
  END IF;

  INSERT INTO public.organization_members (organization_id, user_id, role, invited_email)
  VALUES (v_inv.organization_id, auth.uid(), v_inv.role, v_inv.email)
  ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  UPDATE public.organization_invites
     SET accepted_at = now(), accepted_by = auth.uid()
   WHERE id = v_inv.id;

  RETURN v_inv.organization_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.accept_organization_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_organization_invite(text) TO authenticated;

-- Make organization_members (org_id, user_id) unique to support upsert
DO $$ BEGIN
  ALTER TABLE public.organization_members
    ADD CONSTRAINT organization_members_org_user_uniq UNIQUE (organization_id, user_id);
EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL;
END $$;

-- =============================================================
-- Auto-link pending invites on signup (instead of creating own org)
-- =============================================================
CREATE OR REPLACE FUNCTION public.handle_new_user_org()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_org_id uuid;
  v_name text;
  v_invite record;
BEGIN
  -- If a pending invite matches this user's email, accept it and skip creating
  -- a personal org. The user becomes a member of the inviter's org.
  SELECT * INTO v_invite
    FROM public.organization_invites
   WHERE lower(email) = lower(new.email)
     AND accepted_at IS NULL
     AND revoked_at IS NULL
     AND expires_at > now()
   ORDER BY created_at DESC
   LIMIT 1;

  IF FOUND THEN
    INSERT INTO public.organization_members (organization_id, user_id, role, invited_email)
    VALUES (v_invite.organization_id, new.id, v_invite.role, new.email)
    ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role;

    UPDATE public.organization_invites
       SET accepted_at = now(), accepted_by = new.id
     WHERE id = v_invite.id;

    RETURN new;
  END IF;

  -- Otherwise behave as before: provision personal org
  v_name := coalesce(new.raw_user_meta_data->>'business_name', split_part(new.email,'@',1), 'My Business');
  INSERT INTO public.organizations (name) VALUES (v_name) RETURNING id INTO v_org_id;
  INSERT INTO public.organization_members (organization_id, user_id, role, invited_email)
    VALUES (v_org_id, new.id, 'owner', new.email);
  INSERT INTO public.organization_settings (organization_id, business_name, email)
    VALUES (v_org_id, v_name, new.email);

  RETURN new;
END;
$$;
