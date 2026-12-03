CREATE OR REPLACE FUNCTION public.enqueue_daily_inventory_reports()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  org_uuid uuid;
  report_secret text;
BEGIN
  report_secret := COALESCE(current_setting('app.scheduled_report_secret', true), '4777cc147e899ad9d321e5d79990cbe70a51e021aaa74c395ef83a87db7afd72');
  PERFORM set_config('app.scheduled_report_secret', report_secret, true);

  FOR org_uuid IN SELECT id FROM public.organizations LOOP
    BEGIN
      PERFORM net.http_post(
        url := 'https://ojckjvgueleyfhsqkydu.functions.supabase.co/send-scheduled-report',
        body := jsonb_build_object(
          'organizationId', org_uuid,
          'kind', 'inventory-alert',
          'date', current_date::text
        ),
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'X-Scheduled-Secret', report_secret
        ),
        timeout_milliseconds := 30000
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END LOOP;
END;
$$;

SELECT cron.unschedule('tapkobo-daily-inventory-report');
SELECT cron.schedule(
  'tapkobo-daily-inventory-report',
  '0 8 * * *',
  $$SELECT public.enqueue_daily_inventory_reports();$$
);
