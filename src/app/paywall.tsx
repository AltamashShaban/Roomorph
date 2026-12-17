/**
 * Credit packs. With the backend on, packs are bought through Google Play via
 * RevenueCat and the server adds the credits (see src/lib/purchases.ts); the app
 * only waits for the new balance. Without the backend (prototype) packs are free.
 */
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import type { PurchasesPackage } from 'react-native-purchases';
import { Pressable } from '@/components/pressable';

import { showAlert } from '@/components/dialog';

import { Image } from 'expo-image';

import { Button, Ornament, Screen, Txt } from '@/components/ui';
import { CREDIT_PACKS, QUALITY } from '@/config/options';
import { fetchCredits, syncPurchases } from '@/lib/backend';
import { buyPackage, loadPackages, purchasesAvailable } from '@/lib/purchases';
import { useAppStore } from '@/store/app-store';
import { colors, radii, spacing } from '@/theme';

export default function Paywall() {
  const { credits, backend, addCredits, refresh } = useAppStore();
  const [selected, setSelected] = useState(CREDIT_PACKS.find((p) => p.highlight)?.id ?? CREDIT_PACKS[0].id);
  const pack = CREDIT_PACKS.find((p) => p.id === selected)!;
  const [storePacks, setStorePacks] = useState<Record<string, PurchasesPackage> | null>(null);
  const [busy, setBusy] = useState(false);
  const live = backend && purchasesAvailable();

  useEffect(() => {
    if (!live) return;
    loadPackages()
      .then(setStorePacks)
      .catch(() => setStorePacks({}));
  }, [live]);

  /** Price shown on a pack: Google Play's local price when we have it. */
  const priceOf = (id: string, fallback: string) => storePacks?.[id]?.product.priceString ?? fallback;

  /**
   * After paying, ask the server to add the pack (it checks the purchase with RevenueCat).
   * RevenueCat can take a few seconds to record it, so retry for up to ~30 seconds.
   * RevenueCat's webhook does the same on the server if the app closes first.
   */
  const waitForCredits = async (before: number) => {
    for (let i = 0; i < 10; i++) {
      const now = (await syncPurchases()) ?? (await fetchCredits());
      if (now !== null && now > before) return true;
      await new Promise((r) => setTimeout(r, 3000));
    }
    return false;
  };

  const buy = async () => {
    if (backend) {
      const storePack = storePacks?.[pack.id];
      if (!live || !storePack) {
        showAlert('Not available right now', 'Credit packs couldn\u2019t be loaded from Google Play. Check your connection and try again.');
        return;
      }
      setBusy(true);
      try {
        const before = credits;
        const result = await buyPackage(storePack);
        if (result === 'cancelled') return;
        const arrived = await waitForCredits(before);
        await refresh();
        showAlert(
          arrived ? 'Credits added' : 'Payment received',
          arrived
            ? `${pack.credits} credits are now in your account.`
            : 'Your credits are on their way and will appear in a minute or two. If they don\u2019t, contact us from Settings.',
          [{ text: 'OK', onPress: () => router.back() }],
        );
      } catch {
        showAlert('Purchase didn\u2019t go through', 'You haven\u2019t been charged. Please try again.');
      } finally {
        setBusy(false);
      }
      return;
    }
    addCredits(pack.credits);
    showAlert('Mock purchase', `${pack.credits} credits added. (No real payment in the prototype.)`, [
      { text: 'OK', onPress: () => router.back() },
    ]);
  };

  return (
    <Screen>
      <View style={styles.close}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Close">
          <Feather name="x" size={22} color={colors.text} />
        </Pressable>
      </View>

      <View style={styles.body}>
        <View style={styles.art}>
          <Image source={require('../../assets/brand/dining.jpg')} style={{ width: '100%', height: '100%' }} contentFit="cover" />
        </View>
        <Txt variant="h1" style={{ textAlign: 'center', marginTop: spacing.xl }}>
          {credits === 0 ? 'You’re out of credits' : 'More rooms,\nmore ideas'}
        </Txt>
        <Ornament />
        <Txt variant="small" style={{ textAlign: 'center' }}>
          Standard = {QUALITY.standard.credits} credit · HD = {QUALITY.hd.credits} credits.{'\n'}Credits never expire.
        </Txt>

        <View style={styles.packs}>
          {CREDIT_PACKS.map((p) => {
            const active = p.id === selected;
            return (
              <Pressable key={p.id} onPress={() => setSelected(p.id)} style={[styles.pack, active && styles.packActive]}>
                {p.highlight && (
                  <View style={styles.badge}>
                    <Txt variant="label" style={{ fontSize: 8, color: colors.onInk }}>
                      Best value
                    </Txt>
                  </View>
                )}
                <Txt variant="h1" style={{ color: active ? colors.onInk : colors.text }}>
                  {p.credits}
                </Txt>
                <Txt variant="label" style={{ fontSize: 9, color: active ? colors.sand : colors.muted }}>
                  credits
                </Txt>
                <Txt variant="body" style={{ marginTop: spacing.sm, color: active ? colors.onInk : colors.text }}>
                  {priceOf(p.id, p.price)}
                </Txt>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.footer}>
        {busy ? (
          <View style={styles.busy}>
            <ActivityIndicator color={colors.text} />
            <Txt variant="small">Adding your credits…</Txt>
          </View>
        ) : (
          <Button
            title={`Get ${pack.credits} credits · ${priceOf(pack.id, pack.price)}`}
            onPress={buy}
            disabled={live && storePacks === null}
          />
        )}
        <View style={styles.legal}>
          <Txt variant="small" style={{ fontSize: 12 }}>
            One-time purchase. No subscription. Credits never expire.
          </Txt>
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  close: { height: 48, paddingHorizontal: spacing.xl, alignItems: 'flex-end', justifyContent: 'center' },
  body: { flex: 1, alignItems: 'center', paddingHorizontal: spacing.xl },
  art: { width: 140, aspectRatio: 0.8, borderTopLeftRadius: 999, borderTopRightRadius: 999, overflow: 'hidden' },
  packs: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.xxl, alignSelf: 'stretch' },
  pack: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: spacing.xl,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  packActive: { backgroundColor: colors.ink, borderColor: colors.ink },
  badge: { position: 'absolute', top: -10, backgroundColor: colors.accent, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  footer: { paddingHorizontal: spacing.xl, paddingBottom: spacing.sm },
  legal: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm, marginTop: spacing.md },
  busy: { height: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
});
