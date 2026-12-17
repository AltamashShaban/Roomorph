/**
 * POST /functions/v1/revenuecat-webhook
 * RevenueCat calls this after a Google Play purchase. For a credit pack it adds
 * the pack's credits to the buyer's account, once per store transaction.
 *
 * Setup (RevenueCat dashboard → Integrations → Webhooks):
 *   URL: https://<project>.supabase.co/functions/v1/revenuecat-webhook
 *   Authorization header: the same value as the REVENUECAT_WEBHOOK_AUTH secret
 *   (supabase secrets set REVENUECAT_WEBHOOK_AUTH=...).
 *
 * The app sets the RevenueCat app user id to the Supabase user id, so
 * `app_user_id` says whose account gets the credits.
 *
 * Reply 200 for anything handled or deliberately ignored; RevenueCat retries
 * any other status for about 80 minutes.
 */
import { createClient } from 'npm:@supabase/supabase-js@2';

import { PACK_CREDITS } from '../_shared/catalog.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});
const EXPECTED_AUTH = Deno.env.get('REVENUECAT_WEBHOOK_AUTH') ?? '';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RcEvent = {
  id?: string;
  type?: string;
  app_user_id?: string;
  original_app_user_id?: string;
  aliases?: string[];
  product_id?: string;
  transaction_id?: string;
  environment?: string;
  store?: string;
};

/** Constant-time string compare, so the secret can't be guessed from response timing. */
function safeEqual(a: string, b: string) {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** The Supabase user this purchase belongs to: the first id that looks like one. */
function buyerOf(e: RcEvent) {
  const ids = [e.app_user_id, e.original_app_user_id, ...(e.aliases ?? [])];
  return ids.find((id): id is string => !!id && UUID.test(id)) ?? null;
}

const ok = (body: Record<string, unknown>) => Response.json(body, { status: 200 });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });

  if (!EXPECTED_AUTH) {
    console.error('REVENUECAT_WEBHOOK_AUTH is not set');
    return Response.json({ error: 'not_configured' }, { status: 500 });
  }
  const auth = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!safeEqual(auth, EXPECTED_AUTH.replace(/^Bearer\s+/i, ''))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let event: RcEvent;
  try {
    event = ((await req.json()) as { event?: RcEvent }).event ?? {};
  } catch {
    return Response.json({ error: 'bad_json' }, { status: 400 });
  }

  if (event.type === 'TEST') return ok({ ok: true, test: true });

  if (event.type === 'CANCELLATION') {
    // A refunded pack. Credits may already be spent, so they are not taken back
    // automatically; this log line is the record for reviewing refunds.
    console.warn('refund', JSON.stringify({ user: buyerOf(event), product: event.product_id, tx: event.transaction_id }));
    return ok({ ok: true, ignored: 'cancellation' });
  }

  if (event.type !== 'NON_RENEWING_PURCHASE') return ok({ ok: true, ignored: event.type ?? 'unknown' });

  // Google Play one-time products can arrive as "<product>" or "<product>:<option>".
  const productId = (event.product_id ?? '').split(':')[0];
  const credits = PACK_CREDITS[productId];
  const user = buyerOf(event);
  const txId = event.transaction_id ?? event.id;

  if (!credits) {
    console.error('unknown product', productId);
    return ok({ ok: true, ignored: 'unknown_product' });
  }
  if (!user || !txId) {
    console.error('purchase without user or transaction', JSON.stringify({ user, txId, event: event.id }));
    return ok({ ok: true, ignored: 'no_user' });
  }

  const { data: balance, error } = await admin.rpc('grant_credits', {
    p_user: user,
    p_amount: credits,
    p_reason: 'purchase',
    p_ref: `rc:${txId}`,
  });

  if (error) {
    // 23503: the account was deleted before the purchase arrived. Nothing to credit.
    if (error.code === '23503') {
      console.error('purchase for missing user', user);
      return ok({ ok: true, ignored: 'missing_user' });
    }
    console.error('grant_credits failed', error.message);
    return Response.json({ error: 'grant_failed' }, { status: 500 });
  }

  console.log('purchase', JSON.stringify({ user, productId, credits, tx: txId, env: event.environment, balance }));
  return ok({ ok: true, credits, balance });
});
