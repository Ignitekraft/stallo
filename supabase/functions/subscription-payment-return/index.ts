const mobileReturnUrl = "stallo:///subscription";

Deno.serve((req) => {
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const incoming = new URL(req.url);
  const target = new URL(mobileReturnUrl);
  const txRef = incoming.searchParams.get("tx_ref");
  const transactionId = incoming.searchParams.get("transaction_id");
  if (txRef && /^(?:tapkobo|stallo)_tier_[1-3]_[A-Za-z0-9_-]{16,120}$/.test(txRef)) {
    target.searchParams.set("tx_ref", txRef);
  }
  if (transactionId && /^\d+$/.test(transactionId)) {
    target.searchParams.set("transaction_id", transactionId);
  }
  return Response.redirect(target, 302);
});
