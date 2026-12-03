-- Add cascade delete function for organization
CREATE OR REPLACE FUNCTION delete_organization_cascade(org_id UUID)
RETURNS void AS $$
BEGIN
  -- Delete all related data in order of dependencies
  DELETE FROM sync_logs WHERE organization_id = org_id;
  DELETE FROM price_history WHERE organization_id = org_id;
  DELETE FROM stock_movements WHERE product_id IN (SELECT id FROM products WHERE organization_id = org_id);
  DELETE FROM inventory WHERE organization_id = org_id;
  DELETE FROM customer_debts WHERE organization_id = org_id;
  DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE organization_id = org_id);
  DELETE FROM orders WHERE organization_id = org_id;
  DELETE FROM customers WHERE organization_id = org_id;
  DELETE FROM products WHERE organization_id = org_id;
  DELETE FROM org_members WHERE organization_id = org_id;
  DELETE FROM org_settings WHERE organization_id = org_id;
  DELETE FROM organizations WHERE id = org_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Grant execute permission to authenticated users
GRANT EXECUTE ON FUNCTION delete_organization_cascade(UUID) TO authenticated;
