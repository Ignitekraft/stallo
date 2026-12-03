ALTER TABLE public.budget_envelopes
  ADD COLUMN parent_id uuid;

ALTER TABLE public.budget_envelopes
  ADD CONSTRAINT budget_envelopes_parent_fkey
  FOREIGN KEY (organization_id, parent_id)
  REFERENCES public.budget_envelopes(organization_id, id)
  ON DELETE CASCADE;

CREATE INDEX budget_envelopes_parent_idx
  ON public.budget_envelopes (organization_id, parent_id, sort_order);

CREATE OR REPLACE FUNCTION public.prevent_nested_budget_envelope_depth()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  parent_parent_id uuid;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_id = NEW.id THEN
    RAISE EXCEPTION 'A budget envelope cannot be its own parent.';
  END IF;

  SELECT parent_id
    INTO parent_parent_id
    FROM public.budget_envelopes
    WHERE organization_id = NEW.organization_id
      AND id = NEW.parent_id;

  IF parent_parent_id IS NOT NULL THEN
    RAISE EXCEPTION 'Sub-envelopes can only be placed under a top-level envelope.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.budget_envelopes
      WHERE organization_id = NEW.organization_id
        AND parent_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'An envelope with sub-envelopes cannot itself become a sub-envelope.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER budget_envelopes_prevent_nested_depth
BEFORE INSERT OR UPDATE OF parent_id, organization_id
ON public.budget_envelopes
FOR EACH ROW
EXECUTE FUNCTION public.prevent_nested_budget_envelope_depth();
