#!/usr/bin/env bash
set -euo pipefail

SQL="SELECT prosrc FROM pg_proc WHERE proname = 'delete_organization_cascade';"
OUT=$(supabase db query --linked "$SQL")

if echo "$OUT" | grep -q "has_org_role"; then
  echo "OK: delete_organization_cascade contains owner-check"
  exit 0
else
  echo "FAIL: owner-check not found in RPC source"
  echo "--- RPC source begin ---"
  echo "$OUT"
  echo "--- RPC source end ---"
  exit 2
fi
