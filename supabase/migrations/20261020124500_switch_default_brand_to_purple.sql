ALTER TABLE public.organization_settings
  ALTER COLUMN primary_color SET DEFAULT '263 72% 48%',
  ALTER COLUMN sidebar_color SET DEFAULT '263 38% 13%',
  ALTER COLUMN accent_color SET DEFAULT '263 55% 95%';

UPDATE public.organization_settings
SET primary_color = CASE
      WHEN primary_color = '161 84% 17%' THEN '263 72% 48%'
      ELSE primary_color
    END,
    sidebar_color = CASE
      WHEN sidebar_color = '161 84% 11%' THEN '263 38% 13%'
      ELSE sidebar_color
    END,
    accent_color = CASE
      WHEN accent_color = '161 60% 92%' THEN '263 55% 95%'
      ELSE accent_color
    END
WHERE primary_color = '161 84% 17%'
   OR sidebar_color = '161 84% 11%'
   OR accent_color = '161 60% 92%';
