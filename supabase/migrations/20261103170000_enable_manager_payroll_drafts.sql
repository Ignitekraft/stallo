-- Payroll records are prepared from configured gross base pay only.
-- Statutory deductions remain explicit inputs until a jurisdiction-specific
-- calculation engine is verified and enabled.
CREATE POLICY "managers manage payroll runs"
  ON public.hr_payroll_runs
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));

CREATE POLICY "managers manage payroll items"
  ON public.hr_payroll_items
  FOR ALL TO authenticated
  USING (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]))
  WITH CHECK (public.has_org_role(auth.uid(), organization_id, ARRAY['owner'::public.app_role, 'manager'::public.app_role]));
