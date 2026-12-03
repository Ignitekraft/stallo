-- Add the cashier role to the existing app_role enum for already-created databases.
-- This resolves the invalid enum error when inviting a staff member as a cashier.

ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'cashier';
