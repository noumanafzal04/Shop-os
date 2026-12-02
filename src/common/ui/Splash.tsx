import React from "react";
import { AccessibilityInfo, Animated, Easing, StatusBar, StyleSheet, Text, View } from "react-native";
import { MARK_H, MARK_W, MarkPieceSvg, type MarkPiece } from "@cartze/core/ui/BrandMark";
import { BRAND } from "../brand";

/**
 * How long the opening plays before the app may take over — the T assembling,
 * the beat, the name. The navigator waits for this AND for the session, so a
 * returning shopper (whose session is ready in a few hundred milliseconds) no
 * longer has the splash snatched away mid-flash ("bht jldi home screen ajati
 * hai"). Reduce-motion users skip it.
 */
export const INTRO_MS = 1700;

const MARK = 64;

import { useTheme } from "../../theme";

/**
 * What the app shows while it works out who you are.
 *
 * ── Why this is not a spinner ─────────────────────────────────────────
 *
 * It was one: a bare `ActivityIndicator` on a white page, which is the same
 * thing every half-finished app shows and says nothing about which app you
 * opened. The window behind it was white too, so tapping the icon gave a white
 * flash, then a white page, then — abruptly — a coloured app.
 *
 * Now the launcher's own frame is the brand (`styles.xml`), this continues it,
 * and the first screen arrives in the same colour. Nothing flashes because
 * nothing changes colour.
 *
 * ── THE COLOUR IS THE MODE'S, and getting that wrong was the bug ──────
 *
 * This painted `brand[500]` — the RAW TOKEN — and the raw token is the ember
 * scale, which is what the WORKING side wears. The shopping side wears leaf
 * green (`ThemeProvider` decides, in one line). So a shopper tapped a green
 * icon, got an orange splash, and arrived in a green app: "splash py 2 colors
 * arhy".
 *
 * The first fix went the wrong way — it reached PAST the theme to the token,
 * on the reasoning that a screen shown before the mode is known cannot ask
 * about the mode. That reasoning is wrong twice over. The store has a mode at
 * every instant: it DEFAULTS to `customer`, which is the right answer for
 * almost everybody and the only answer a launcher icon can be painted for.
 * And once `hydrateMode` lands, a returning rider's last frame here is already
 * their own orange, which hands over to an orange app rather than tearing.
 *
 * So the ground is `c.primary`: green for a shopper, orange for a rider, and
 * the same value `styles.xml` gives the window for the default case.
 *
 * ── The animation ─────────────────────────────────────────────────────
 *
 * The name settles in — a small rise and a fade, once — and three dots breathe
 * underneath for as long as the wait lasts. The settle says "the app has
 * started"; the dots say "it is still working". Two different facts, so two
 * different motions, and only the second one repeats: a logo that keeps
 * re-animating reads as a stuck loop rather than as progress.
 */
export function Splash({ onIntroDone }: { onIntroDone?: () => void } = {}) {
  const { typography, spacing, colors: c } = useTheme();

  /**
   * The mode's own colour. See the note above: `c.primary` is leaf green on
   * the shopping side and ember orange on the working side, and the store
   * answers `customer` from the first frame rather than waiting.
   */
  const GROUND = c.primary;
  const ON_GROUND = c.onPrimary;
  const SOFT = c.brand[200];

  const enter = React.useRef(new Animated.Value(0)).current;
  const pulse = React.useRef(new Animated.Value(0)).current;
  // The T, in its three pieces, flying in — the partner app's opening, in
  // the shopping side's colour.
  const bar = React.useRef(new Animated.Value(0)).current;
  const stem = React.useRef(new Animated.Value(0)).current;
  const foot = React.useRef(new Animated.Value(0)).current;
  const beat = React.useRef(new Animated.Value(0)).current;
  const ring = React.useRef(new Animated.Value(0)).current;
  const doneRef = React.useRef(onIntroDone);
  doneRef.current = onIntroDone;
  const [still, setStill] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((on) => {
        if (alive) setStill(on);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  React.useEffect(() => {
    if (still) {
      enter.setValue(1);
      [bar, stem, foot, beat, ring].forEach((v) => v.setValue(1));
      doneRef.current?.();
      return;
    }

    const snap = { toValue: 1, useNativeDriver: true } as const;
    const assemble = Animated.sequence([
      Animated.stagger(140, [
        Animated.spring(bar, { ...snap, friction: 7, tension: 60 }),
        Animated.spring(stem, { ...snap, friction: 7, tension: 55 }),
        Animated.spring(foot, { ...snap, friction: 7, tension: 60 }),
      ]),
      Animated.parallel([
        Animated.timing(beat, { ...snap, duration: 260, easing: Easing.out(Easing.quad) }),
        Animated.timing(ring, { ...snap, duration: 700, easing: Easing.out(Easing.cubic) }),
      ]),
    ]);
    assemble.start();
    // The app may take over once the opening has played — not on the spring's
    // own callback, which a backgrounded app can delay indefinitely.
    const done = setTimeout(() => doneRef.current?.(), INTRO_MS);

    const settle = Animated.timing(enter, {
      toValue: 1,
      duration: 520,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });

    const breathe = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1100,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      }),
    );

    settle.start();
    breathe.start();

    return () => {
      settle.stop();
      breathe.stop();
      assemble.stop();
      clearTimeout(done);
    };
  }, [enter, pulse, still, bar, stem, foot, beat, ring]);

  const piece = (p: MarkPiece, v: Animated.Value) => {
    const from = { bar: { x: -150, y: 0, r: "0deg" }, stem: { x: 30, y: -170, r: "-14deg" }, foot: { x: 0, y: 160, r: "0deg" } }[p];
    return {
      opacity: v.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0, 1, 1] }),
      transform: [
        { translateX: v.interpolate({ inputRange: [0, 1], outputRange: [from.x, 0] }) },
        { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [from.y, 0] }) },
        { rotate: v.interpolate({ inputRange: [0, 1], outputRange: [from.r, "0deg"] }) },
      ],
    };
  };

  /**
   * Each dot peaks a third of a cycle after the one before it, so the row
   * reads as a wave rather than three lamps blinking together.
   *
   * Written as three fixed curves over one clock. The obvious version — phase
   * shifting by adding an offset and sorting — produces an `inputRange` that
   * is no longer strictly increasing on the wrap-around, which Animated
   * rejects at runtime rather than at build time.
   */
  const DIM = 0.25;
  const CURVES = [
    [1, DIM, DIM, 1],
    [DIM, 1, DIM, DIM],
    [DIM, DIM, 1, DIM],
  ];

  const dot = (index: number) =>
    still
      ? 0.6
      : pulse.interpolate({ inputRange: [0, 0.33, 0.66, 1], outputRange: CURVES[index] });

  /*
   * WHAT THE APP CARRIES, around the mark — "splash screen ko b improvement".
   * It was a mark, a word and three dots on a flat fill: true, and it could
   * have been any app. Four of the app's own 3D pictures (food, groceries,
   * medicine, shopping) drift gently round the mark, so the first second
   * says what is inside. Still under Reduce Motion, like everything here.
   */
  const drift = (i: number) =>
    still
      ? 0
      : pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: i % 2 ? [0, -6, 0] : [-6, 0, -6] });

  return (
    <View style={[styles.root, { backgroundColor: GROUND }]}>
      <View style={styles.glow} pointerEvents="none" />
      {SPLASH_ART.map((a, i) => (
        <Animated.Image
          key={a.key}
          source={a.source}
          accessible={false}
          style={[
            styles.art,
            a.place,
            { opacity: enter, transform: [{ translateY: drift(i) }, { rotate: a.turn }] },
          ]}
        />
      ))}
      {/*
        LIGHT GLYPHS, because this screen's ground is always a brand fill.

        A plain `StatusBar` rather than `FocusedStatusBar`: this is shown
        BEFORE the navigation container exists, and `useIsFocused` throws
        outside one. There is nothing to leak a style to either — the splash
        is the only thing on screen while it is on screen.

        It was absent, so the clock and the battery kept whatever polarity the
        OS had last been given. On a phone in light mode that is black on
        #1a759f at about 2.8:1: the one piece of chrome on the screen, and the
        only thing on it nobody could read.
      */}
      <StatusBar barStyle="light-content" backgroundColor={GROUND} />
      <Animated.View
        style={{
          alignItems: "center",
          opacity: enter,
          transform: [
            { translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) },
            { scale: enter.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) },
          ],
        }}
      >
        {/*
          THE SAME MARK THE LAUNCHER ICON CARRIES — and now it really is.

          This drew `<CartIcon>`, with a comment claiming it was "the same
          cart the launcher icon carries". That was true of a launcher icon
          this repo had drawn itself. The icon is supplied artwork now — the
          True Serve T — so the sentence quietly became false and tapping a T
          opened a screen with a shopping trolley on it. Exactly the seam the
          comment existed to prevent, left behind by the thing it described.

          The image is the ON-DARK cut, because this screen's ground is always
          a brand fill. The ring stays: it holds the mark at a fixed size so
          the layout does not move with the artwork.
        */}
        <View style={styles.markRing}>
          {/* The ring's pulse as the last piece lands. */}
          <Animated.View
            pointerEvents="none"
            style={[
              styles.burst,
              {
                opacity: ring.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 0.5, 0] }),
                transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1.7] }) }],
              },
            ]}
          />
          {/* THE SAME MARK AS THE LAUNCHER ICON — the True Serve T, drawn
              from its three pieces (shared with the partner app) so it can
              assemble; the bar in the ground's own light ink. */}
          <Animated.View
            accessible={false}
            style={[styles.mark, { transform: [{ scale: beat.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.1, 1] }) }] }]}
          >
            {(["bar", "stem", "foot"] as const).map((p) => (
              <Animated.View key={p} style={[StyleSheet.absoluteFill, piece(p, { bar, stem, foot }[p])]}>
                <MarkPieceSvg piece={p} size={MARK} barColor={ON_GROUND} />
              </Animated.View>
            ))}
          </Animated.View>
        </View>
        <Text style={[typography.display, styles.word, { color: ON_GROUND }]}>
          {BRAND.name}
        </Text>
        <Text style={[typography.small, styles.tag, { color: SOFT }]}>
          Shops near you, delivered
        </Text>
      </Animated.View>

      <View style={[styles.dots, { marginTop: spacing.xl }]}>
        {[0, 1, 2].map((index) => (
          <Animated.View
            key={index}
            style={[styles.dot, { backgroundColor: ON_GROUND, opacity: dot(index) }]}
          />
        ))}
      </View>
    </View>
  );
}

/** The app's own pictures, one per thing it delivers, placed round the mark. */
const SPLASH_ART = [
  // Photographs in white rings (CC0, assets/photos) — not emoji.
  { key: "food", source: require("../../assets/photos/cat-pizza.jpg"), place: { top: "18%", left: "10%" }, turn: "-8deg" },
  { key: "grocery", source: require("../../assets/photos/cat-vegetables.jpg"), place: { top: "21%", right: "11%" }, turn: "6deg" },
  { key: "medicine", source: require("../../assets/photos/cat-pharmacy.jpg"), place: { bottom: "22%", left: "13%" }, turn: "8deg" },
  { key: "shopping", source: require("../../assets/photos/cat-clothing.jpg"), place: { bottom: "19%", right: "10%" }, turn: "-6deg" },
] as const;

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: "center", justifyContent: "center" },
  // A soft light behind the mark, so the centre of the screen is where the eye lands.
  glow: {
    position: "absolute",
    width: 300,
    height: 300,
    borderRadius: 149,
    backgroundColor: "rgba(255,255,255,0.07)",
  },
  // A photo in a white ring; the radius stays under half (Fabric).
  art: { position: "absolute", width: 68, height: 68, borderRadius: 32, borderWidth: 3, borderColor: "#ffffff" },
  /**
   * A ring, not a filled plate.
   *
   * A white circle on brand orange is a bright hole at the centre of the
   * screen and the eye goes to it rather than to the name. An outline holds
   * the mark at the same size while leaving the ground continuous — and
   * `borderRadius` is a real number, because `radius.full` (9999) renders
   * SQUARE on small views under Fabric.
   */
  markRing: {
    width: 86,
    height: 86,
    // 42, not 43: exactly half the size renders SQUARE under Fabric on a
    // real phone — so did the three dots below.
    borderRadius: 42,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.42)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 22,
  },
  // 54 x 39 keeps the artwork's own 778:557 ratio. Stated rather than left
  // to `undefined`, which would let a re-exported asset at a different size
  // change the splash's layout.
  mark: { width: MARK, height: (MARK * MARK_H) / MARK_W },
  burst: {
    position: "absolute",
    width: 86,
    height: 86,
    borderRadius: 42,
    borderWidth: 3,
    borderColor: "rgba(255,255,255,0.7)",
  },
  word: { fontSize: 38, letterSpacing: -0.8, textAlign: "center" },
  tag: { textAlign: "center", marginTop: 6, letterSpacing: 0.2 },
  dots: { flexDirection: "row", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 3.5 },
});
