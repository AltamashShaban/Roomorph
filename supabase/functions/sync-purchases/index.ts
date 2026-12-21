/**
 * POST /functions/v1/sync-purchases
 * Adds credits for credit packs the user has bought through Google Play.
 *
 * Nothing in the request is trusted about what was bought. The function asks
 * RevenueCat for the user's purchase history and grants each confirmed pack
 * once (grant_credits is idempotent on `rc:<RevenueCat purchase id>`). So any
 * caller can only make it re-check a user; it can never invent a purchase.
 *
 * Two callers:
 *  - The app, right after a purchase, with the user's Supabase session.
 *  - RevenueCat's webhook (Integrations → Webhooks, URL = this function), as a
 *    backup when the app closes before syncing. The webhook body names the user.
 *
 * Always replies 200 to the webhook for anything handled or ignored; RevenueCat
 * retries other statuses for about 80 minutes.
 */
import { createClient } from 'npm:@supabase/supabase-js@2';


const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

// RevenueCat's public Google Play SDK key. It is public by design (it ships in
// the app) and can only read purchase history, which is all this needs.
const RC_KEY = Deno.env.get('REVENUECAT_PUBLIC_KEY') ?? 'goog_QZecqHlfQqyepfOtvHtlZRjGLlo';

/**
 * Credits per store product. The ids must match the one-time (consumable)
 * products in Google Play Console and RevenueCat (and CREDIT_PACKS in the app).
 */
const PACK_CREDITS: Record<string, number> = {
  pack_10: 10,
  pack_30: 30,
  pack_75: 75,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: Record<string, unknown>, status = 200) => Response.json(body, { status, headers: cors });

type RcEvent = { type?: string; app_user_id?: string; original_app_user_id?: string; aliases?: string[] };
type RcPurchase = { id?: string; purchase_date?: string; is_sandbox?: boolean };

/** Grant every confirmed, not-yet-granted credit pack for this user. Returns the balance afterwards. */
async function syncUser(userId: string): Promise<number | null> {
  const res = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`, {
    headers: { Authorization: `Bearer ${RC_KEY}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`revenuecat ${res.status}`);
  const body = (await res.json()) as { subscriber?: { non_subscriptions?: Record<string, RcPurchase[]> } };
  const bought = body.subscriber?.non_subscriptions ?? {};

  let balance: number | null = null;
  for (const [productKey, purchases] of Object.entries(bought)) {
    // Google Play one-time products can be keyed "<product>" or "<product>:<option>".
    const credits = PACK_CREDITS[productKey.split(':')[0]];
    if (!credits) continue;
    for (const p of purchases ?? []) {
      if (!p.id) continue;
      const { data, error } = await admin.rpc('grant_credits', {
        p_user: userId,
        p_amount: credits,
        p_reason: 'purchase',
        p_ref: `rc:${p.id}`,
      });
      if (error) throw new Error(`grant_credits: ${error.message} (${error.code})`);
      balance = data as number;
    }
  }
  return balance;
}

/** The Supabase user a webhook event is about: the first id that looks like one. */
function userFromEvent(e: RcEvent) {
  return [e.app_user_id, e.original_app_user_id, ...(e.aliases ?? [])].find((id): id is string => !!id && UUID.test(id)) ?? null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  // 1) The app: a signed-in user asks to sync their own purchases.
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (token && token.split('.').length === 3) {
    const { data } = await admin.auth.getUser(token);
    const user = data?.user;
    if (!user) return json({ error: 'unauthorized' }, 401);
    try {
      await syncUser(user.id);
      const { data: profile } = await admin.from('profiles').select('credits').eq('id', user.id).single();
      return json({ ok: true, credits: profile?.credits ?? null });
    } catch (e) {
      console.error('sync failed', user.id, (e as Error).message);
      return json({ error: 'sync_failed' }, 502);
    }
  }

  // 2) RevenueCat's webhook.
  let event: RcEvent = {};
  try {
    event = ((await req.json()) as { event?: RcEvent }).event ?? {};
  } catch {
    return json({ ok: true, ignored: 'bad_json' });
  }
  if (event.type === 'CANCELLATION') {
    // A refunded pack. Credits may already be spent, so they are not taken back automatically.
    console.warn('refund', JSON.stringify(event));
    return json({ ok: true, ignored: 'cancellation' });
  }
  if (event.type !== 'NON_RENEWING_PURCHASE') return json({ ok: true, ignored: event.type ?? 'unknown' });

  const userId = userFromEvent(event);
  if (!userId) return json({ ok: true, ignored: 'no_user' });

  try {
    const balance = await syncUser(userId);
    console.log('webhook sync', userId, balance);
    return json({ ok: true });
  } catch (e) {
    const msg = (e as Error).message;
    // 23503: account deleted before the purchase arrived. Nothing to credit.
    if (msg.includes('23503')) return json({ ok: true, ignored: 'missing_user' });
    console.error('webhook sync failed', userId, msg);
    return json({ error: 'sync_failed' }, 500);
  }
});
