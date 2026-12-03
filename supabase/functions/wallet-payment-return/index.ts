const mobileReturnUrl = "stallo:///(tabs)/wallet";

Deno.serve((req) => {
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const incoming = new URL(req.url);
  const transactionReference = incoming.searchParams.get("tx_ref");
  const transactionId = incoming.searchParams.get("transaction_id");
  const target = new URL(mobileReturnUrl);
  if (transactionReference && /^[A-Za-z0-9_-]{16,120}$/.test(transactionReference)) {
    target.searchParams.set("topup", transactionReference);
  }
  if (transactionId && /^\d+$/.test(transactionId)) {
    target.searchParams.set("transaction_id", transactionId);
  }
  return Response.redirect(target, 302);
});
