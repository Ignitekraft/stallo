export interface InventoryRow {
  id: string;
  product_id: string;
  branch_name: string;
  current_stock: number;
  reorder_point: number;
  updated_at: string;
}

export interface InventoryProduct {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  currency: string;
  cost_price: string | number;
}

export interface InventoryValuation {
  calculated_at: string;
  valuation_method: string;
  valuation_disclaimer: string;
  historical_trend_available: false;
  historical_trend_reason: string;
  total_units: number;
  low_stock_count: number;
  out_of_stock_count: number;
  missing_cost_count: number;
  missing_cost_units: number;
  excluded_unmatched_inventory_rows: number;
  totals: { currency: string; estimated_value: string | null; low_stock_value: string | null; out_of_stock_value: string; cost_backed_rows: number }[];
  by_branch: { branch_name: string; currency: string; estimated_value: string }[];
  by_category: { category: string; currency: string; estimated_value: string }[];
  items: {
    id: string;
    product_id: string;
    sku: string;
    name: string;
    category: string;
    branch_name: string;
    quantity: number;
    reorder_point: number;
    currency: string;
    unit_cost: string | null;
    estimated_value: string | null;
    cost_status: "AVAILABLE" | "MISSING";
    updated_at: string;
  }[];
}

export function buildInventoryValuation(
  inventory: readonly InventoryRow[],
  products: readonly InventoryProduct[],
  calculatedAt: string,
): InventoryValuation {
  const productsById = new Map(products.map((product) => [product.id, product]));
  const currencies = new Map<string, { total: bigint; lowStock: bigint; outOfStock: bigint; costBackedRows: number; missingCostUnits: number; missingLowStockRows: number }>();
  const branchTotals = new Map<string, bigint>();
  const categoryTotals = new Map<string, bigint>();
  const items: InventoryValuation["items"] = [];
  let totalUnits = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let missingCostCount = 0;
  let missingCostUnits = 0;
  let unmatchedRows = 0;

  for (const row of inventory) {
    const product = productsById.get(row.product_id);
    if (!product) {
      unmatchedRows++;
      continue;
    }
    const quantity = Number(row.current_stock);
    const reorderPoint = Number(row.reorder_point);
    const sellableUnits = Math.max(0, Number.isSafeInteger(quantity) ? quantity : 0);
    const currency = product.currency || "NGN";
    const costMinor = parseMinorUnits(product.cost_price);
    const hasCost = costMinor !== null && costMinor > 0n;
    const value = hasCost ? costMinor * BigInt(sellableUnits) : null;
    totalUnits += sellableUnits;
    if (sellableUnits === 0) outOfStockCount++;
    else if (sellableUnits <= reorderPoint) lowStockCount++;
    if (!hasCost) {
      missingCostCount++;
      missingCostUnits += sellableUnits;
    }
    const currencyTotals = currencies.get(currency) ?? { total: 0n, lowStock: 0n, outOfStock: 0n, costBackedRows: 0, missingCostUnits: 0, missingLowStockRows: 0 };
    if (hasCost) currencyTotals.costBackedRows++;
    else currencyTotals.missingCostUnits += sellableUnits;
    if (!hasCost && sellableUnits > 0 && sellableUnits <= reorderPoint) currencyTotals.missingLowStockRows++;
    if (value !== null) {
      currencyTotals.total += value;
      if (sellableUnits > 0 && sellableUnits <= reorderPoint) currencyTotals.lowStock += value;
      if (sellableUnits === 0) currencyTotals.outOfStock += value;
      const branchKey = `${currency}\u0000${row.branch_name}`;
      branchTotals.set(branchKey, (branchTotals.get(branchKey) ?? 0n) + value);
      const categoryKey = `${currency}\u0000${product.category || "Uncategorized"}`;
      categoryTotals.set(categoryKey, (categoryTotals.get(categoryKey) ?? 0n) + value);
    }
    currencies.set(currency, currencyTotals);
    items.push({
      id: row.id,
      product_id: row.product_id,
      sku: product.sku,
      name: product.name,
      category: product.category || "Uncategorized",
      branch_name: row.branch_name,
      quantity,
      reorder_point: reorderPoint,
      currency,
      unit_cost: hasCost ? formatMinorUnits(costMinor) : null,
      estimated_value: value === null ? null : formatMinorUnits(value),
      cost_status: hasCost ? "AVAILABLE" : "MISSING",
      updated_at: row.updated_at,
    });
  }

  return {
    calculated_at: calculatedAt,
    valuation_method: "Estimated at current product cost_price × current branch inventory quantity",
    valuation_disclaimer: "This is not an audited or weighted-average-cost valuation. Inventory quantities come from current inventory records; historical stock snapshots and complete purchase-cost history are unavailable. Damaged/returned stock is not separately classified in the current schema, so current quantities must be adjusted before they can represent sellable units. Stock movements are not added to current quantities. Selling prices are never used.",
    historical_trend_available: false,
    historical_trend_reason: "Reliable historical inventory snapshots are not available; no trend is inferred from incomplete stock movements.",
    total_units: totalUnits,
    low_stock_count: lowStockCount,
    out_of_stock_count: outOfStockCount,
    missing_cost_count: missingCostCount,
    missing_cost_units: missingCostUnits,
    excluded_unmatched_inventory_rows: unmatchedRows,
    totals: [...currencies.entries()].map(([currency, totals]) => ({
      currency,
      estimated_value: totals.costBackedRows === 0 && totals.missingCostUnits > 0
        ? null
        : formatMinorUnits(totals.total),
      low_stock_value: totals.missingLowStockRows > 0 ? null : formatMinorUnits(totals.lowStock),
      out_of_stock_value: formatMinorUnits(totals.outOfStock),
      cost_backed_rows: totals.costBackedRows,
    })),
    by_branch: [...branchTotals.entries()].map(([key, amount]) => {
      const [currency, branch_name] = key.split("\u0000");
      return { branch_name, currency, estimated_value: formatMinorUnits(amount) };
    }).sort((left, right) => left.currency.localeCompare(right.currency) || left.branch_name.localeCompare(right.branch_name)),
    by_category: [...categoryTotals.entries()].map(([key, amount]) => {
      const [currency, category] = key.split("\u0000");
      return { category, currency, estimated_value: formatMinorUnits(amount) };
    }).sort((left, right) => left.currency.localeCompare(right.currency) || left.category.localeCompare(right.category)),
    items: items.sort((left, right) =>
      left.branch_name.localeCompare(right.branch_name) || left.name.localeCompare(right.name)),
  };
}

export function parseMinorUnits(value: unknown): bigint | null {
  const text = String(value ?? "");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const amount = BigInt(match[2]) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  return match[1] === "-" ? -amount : amount;
}

export function formatMinorUnits(value: bigint | null): string {
  if (value === null) return "0.00";
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}
