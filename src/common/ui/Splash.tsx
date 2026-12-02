import React from "react";
import { AccessibilityInfo, Animated, Easing, StatusBar, StyleSheet, View } from "react-native";
import { MARK_H, MARK_W, MarkPieceSvg, type MarkPiece } from "@cartze/core/ui/BrandMark";
import { BRAND } from "../brand";

import { useTheme } from "../../theme";

/**
 * What the app shows while it works out who you are.
 *
 * ── ONE COLOUR, ONE MARK, ONE NAME (USER 2026-12-02) ────────────────────
 *
 * "customer app splash bht messy hai — foodpanda ya cheetay ki dekho": the
 * delivery apps open on a single brand colour with the logo in the middle and
 * nothing else. This one had floating food photographs, a glow, a ring, a
 * tagline and three pulsing dots — six things moving where one should. Now it
 * is the brand ground, the True Serve T assembling in white, and the name.
 *
 * ── THE COLOUR IS THE MODE'S ────────────────────────────────────────────
 *
 * `c.primary`, never a raw token: leaf green on the shopping side, ember on
 * the working side, and the store answers `customer` from its first frame.
 * The launcher's own frame (`styles.xml`) is the same colour, so tapping the
 * icon flashes nothing.
 *
 * ── HOW LONG ────────────────────────────────────────────────────────────
 *
 * The navigator waits for the session AND for INTRO_MS, then fades this off
 * the app — a saved session used to snatch it away in a blink. Reduce-motion
 * skips the opening.
 */
export const INTRO_MS = 1500;

const MARK = 92;

export function Splash({ onIntroDone }: { onIntroDone?: () => void } = {}) {
  const { typography, colors: c } = useTheme();

  const GROUND = c.primary;
  const ON_GROUND = c.onPrimary;

  const bar = React.useRef(new Animated.Value(0)).current;
  const stem = React.useRef(new Animated.Value(0)).current;
  const foot = React.useRef(new Animated.Value(0)).current;
  const name = React.useRef(new Animated.Value(0)).current;
  const doneRef = React.useRef(onIntroDone);
  doneRef.current = onIntroDone;

  React.useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let run: Animated.CompositeAnimation | undefined;

    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((still) => {
        if (!alive) return;
        if (still) {
          [bar, stem, foot, name].forEach((v) => v.setValue(1));
          doneRef.current?.();
          return;
        }
        const snap = { toValue: 1, useNativeDriver: true } as const;
        run = Animated.sequence([
          Animated.stagger(120, [
            Animated.spring(bar, { ...snap, friction: 8, tension: 70 }),
            Animated.spring(stem, { ...snap, friction: 8, tension: 65 }),
            Animated.spring(foot, { ...snap, friction: 8, tension: 70 }),
          ]),
          Animated.timing(name, { ...snap, duration: 360, easing: Easing.out(Easing.cubic) }),
        ]);
        run.start();
        // The app may take over once the opening has played — on a timer,
        // not the spring's callback, which a backgrounded app can delay.
        timer = setTimeout(() => doneRef.current?.(), INTRO_MS);
      });

    return () => {
      alive = false;
      run?.stop();
      if (timer) clearTimeout(timer);
    };
  }, [bar, stem, foot, name]);

  const piece = (p: MarkPiece, v: Animated.Value) => {
    const from = { bar: { x: -120, y: 0 }, stem: { x: 24, y: -120 }, foot: { x: 0, y: 120 } }[p];
    return {
      opacity: v.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0, 1, 1] }),
      transform: [
        { translateX: v.interpolate({ inputRange: [0, 1], outputRange: [from.x, 0] }) },
        { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [from.y, 0] }) },
      ],
    };
  };

  return (
    <View style={[styles.root, { backgroundColor: GROUND }]} accessibilityLabel={BRAND.name}>
      {/* Light glyphs: this ground is always a brand fill. A plain StatusBar —
          this is drawn before the navigation container exists. */}
      <StatusBar barStyle="light-content" backgroundColor={GROUND} />
      {/* THE SAME MARK AS THE LAUNCHER ICON — the True Serve T in its three
          pieces (core's BrandMark), all in the ground's light ink. */}
      <View style={styles.mark} accessible={false}>
        {(["bar", "stem", "foot"] as const).map((p) => (
          <Animated.View key={p} style={[StyleSheet.absoluteFill, piece(p, { bar, stem, foot }[p])]}>
            <MarkPieceSvg piece={p} size={MARK} barColor={ON_GROUND} />
          </Animated.View>
        ))}
      </View>
      <Animated.Text
        style={[
          typography.display,
          styles.word,
          {
            color: ON_GROUND,
            opacity: name,
            transform: [{ translateY: name.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }],
          },
        ]}
      >
        {BRAND.name}
      </Animated.Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: "center", justifyContent: "center", gap: 18 },
  mark: { width: MARK, height: (MARK * MARK_H) / MARK_W },
  word: { fontSize: 34, letterSpacing: -0.6, textAlign: "center" },
});
