/**
 * In-app purchases (Google Play) through RevenueCat.
 *
 * The app never adds credits itself. After a purchase, RevenueCat calls the
 * `revenuecat-webhook` Edge Function, which adds the pack's credits to the
 * account. The RevenueCat app user id is the Supabase user id, so the server
 * knows whose purchase it is.
 */
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import Purchases, { PURCHASES_ERROR_CODE, type PurchasesPackage } from 'react-native-purchases';

const ANDROID_KEY = process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY;

/** Store purchases need a real build with a store key (not Expo Go, not web, Android only for now). */
export function purchasesAvailable() {
  return Platform.OS === 'android' && !!ANDROID_KEY && Constants.executionEnvironment !== 'storeClient';
}

let configuredFor: string | null = null;

/** Point RevenueCat at the signed-in user. Safe to call repeatedly. */
export async function identifyPurchaser(userId: string) {
  if (!purchasesAvailable() || configuredFor === userId) return;
  if (configuredFor === null) {
    Purchases.configure({ apiKey: ANDROID_KEY!, appUserID: userId });
  } else {
    await Purchases.logIn(userId);
  }
  configuredFor = userId;
}

/** Forget the user on sign out so the next person on this phone starts clean. */
export async function forgetPurchaser() {
  if (!purchasesAvailable() || configuredFor === null) return;
  try {
    await Purchases.logOut();
  } catch {
    // logOut throws if RevenueCat already treats the user as anonymous; nothing to undo.
  }
  configuredFor = null;
}

/** Credit packs on sale, keyed by store product id (pack_10, pack_30, pack_75). */
export async function loadPackages(): Promise<Record<string, PurchasesPackage>> {
  const offerings = await Purchases.getOfferings();
  const packages = offerings.current?.availablePackages ?? [];
  return Object.fromEntries(packages.map((p) => [p.product.identifier, p]));
}

export type BuyResult = 'purchased' | 'cancelled';

export async function buyPackage(pkg: PurchasesPackage): Promise<BuyResult> {
  try {
    await Purchases.purchasePackage(pkg);
    return 'purchased';
  } catch (e) {
    const err = e as { code?: string; userCancelled?: boolean | null };
    if (err.userCancelled || err.code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) return 'cancelled';
    throw e;
  }
}
