CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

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
  report_secret := current_setting('app.scheduled_report_secret', true);
  IF report_secret IS NULL OR report_secret = '' THEN
    RETURN;
  END IF;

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
