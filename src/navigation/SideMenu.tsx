import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Animated,
  BackHandler,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { glyphsFor } from "../common/ui/FocusedStatusBar";
import { useNavigation } from "@react-navigation/native";
import {
  BagIcon,
  BellIcon,
  CalendarIcon,
  ChevronRightIcon,
  FileTextIcon,
  GearIcon,
  HeartIcon,
  LifeBuoyIcon,
  MapPinIcon,
  MotorcycleIcon,
  PersonIcon,
  ReceiptIcon,
  RefreshIcon,
  SignOutIcon,
  WalletIcon,
  type Icon,
} from "../common/ui/icons";
import { confirm } from "../common/ui/confirm";
import { BRAND } from "../common/brand";
import { Touchable } from "../common/ui/Touchable";
import { carmineThemes, meadowThemes, spacing, type ThemeColors, typography, useColors, useTheme } from "../theme";
import { useAuthStore } from "../stores/authStore";
import { useLogout } from "../modules/auth/hooks/useAuth";
import { useRiderProfile } from "../modules/rider/hooks/useRider";
import { useModeStore } from "../stores/modeStore";
import { changeTestServer, LAN_MODE, useTestServer } from "../common/testServer";
import type { RiderProfile } from "../modules/rider/services/riderService";

/**
 * The side menu.
 *
 * ── Why it is STILL not `@react-navigation/drawer` ───────────────────
 *
 * The old reason was that the package needs Reanimated and Gesture Handler
 * and this app had neither. It has both now, so that reason is spent, and an
 * argument whose premise has gone is worth re-making rather than keeping.
 *
 * It stays hand-built for a different reason: `@react-navigation/drawer` is a
 * NAVIGATOR. This panel is not navigation — it is a sheet over whichever
 * screen is showing, it carries a sign-out, a rider switch and a profile
 * card, and it swaps its whole contents with the mode. Wrapping the app in a
 * drawer navigator to render it would put a second navigator above the tabs
 * for a panel that routes nothing.
 *
 * So this is the same construction as `BottomSheet`, turned ninety degrees:
 * backdrop fades, panel translates, both on the native driver, drag to close.
 *
 * ── What Gesture Handler did buy ─────────────────────────────────────
 *
 * The way IN. Dragging it closed has always worked; opening needed the
 * hamburger, because an edge swipe has to beat a horizontal rail and a
 * vertical scroll to the same touch. `PanResponder` cannot express that — it
 * asks one question once, in `onMoveShouldSetPanResponder`, and then owns the
 * gesture. Gesture Handler states it as two conditions, "activate after
 * twelve points sideways" and "give up if the finger goes down instead", so
 * the home screen's shop rails and its page scroll are untouched by it.
 * See `EDGE_WIDTH`.
 *
 * ── The shape, and the one it replaced ───────────────────────────────
 *
 * It used to be a brand-coloured block at the top and then a flat run of rows
 * on the panel's own background. Two problems, and the second is the one that
 * made it read as unfinished: nothing grouped the rows except a caption, so
 * eleven links ran together as one column, and every icon sat in a tinted
 * tile, which put eleven coloured squares down the left edge competing with
 * each other.
 *
 * Now: a card for who you are, then CARDS of rows — white, rounded, hairline
 * between the rows inside each one — on a quiet ground. Grouping is done by
 * the card, so the caption above it can be small and calm; the icons are bare
 * and thin, so the eye lands on the words.
 *
 * ── What goes in here rather than on a tab ───────────────────────────
 *
 * The tabs are the five things somebody does over and over: browse, browse,
 * basket, orders, account. Everything ELSE that has a screen goes here —
 * addresses, favourites, help, settings — so the tab bar never grows a sixth
 * item and no screen is reachable only by remembering it exists.
 */

const DISMISS_PX = 60;
const DISMISS_VELOCITY = 0.6;

/**
 * THE STRIP A SWIPE MAY START IN.
 *
 * 22 points — about a thumb's width of glass, and close to what both
 * platforms give their own back gestures. Wider and it starts eating the
 * first card of a horizontal rail; narrower and it is a gesture people try
 * twice and then stop trying.
 *
 * It exists only while the panel is CLOSED. An invisible strip left over a
 * screen with the panel already up is a second handler on the same pixels,
 * competing with the one that drags it shut.
 */
const EDGE_WIDTH = 22;

/** How much of the panel must be dragged out before letting go opens it. */
const OPEN_RATIO = 0.4;
const OPEN_VELOCITY = 0.5;

interface Props {
  visible: boolean;
  onClose: () => void;
  /**
   * Open it — the other half of `visible`, and what the edge swipe needs.
   *
   * Optional, because a screen may want the panel without wanting the
   * gesture: where the content itself is a horizontal pager, an edge swipe
   * belongs to the pager. Omitted, no strip is rendered at all — which is
   * different from a strip that catches a drag and does nothing with it.
   */
  onOpen?: () => void;
}

interface Link {
  icon: Icon;
  label: string;
  route: string;
  params?: object;
  /** A link that only means something once there is an account behind it. */
  needsAccount?: boolean;
  /** Right-hand text instead of a chevron — a status, not a destination. */
  value?: string;
  tone?: "danger";
}

const ACCOUNT: Link[] = [
  { icon: PersonIcon, label: "Account information", route: "Profile", needsAccount: true },
  { icon: ReceiptIcon, label: "My orders", route: "OrdersTab", needsAccount: true },
  { icon: MapPinIcon, label: "Address management", route: "Addresses", needsAccount: true },
  { icon: HeartIcon, label: "Favourites", route: "Favorites", needsAccount: true },
  { icon: CalendarIcon, label: "Reservations", route: "Reservations", needsAccount: true },
];

const APP: Link[] = [
  { icon: BellIcon, label: "Notifications", route: "Notifications", needsAccount: true },
  { icon: GearIcon, label: "Settings", route: "Settings" },
  { icon: LifeBuoyIcon, label: "Help centre", route: "Help" },
];

/**
 * ON SHIFT, the menu is a different menu.
 *
 * Not the shopping one with two rows greyed out — a rider has no addresses to
 * manage, no favourites and no reservations, and offering them is offering
 * work the app cannot do in this mode. What is left is the job, the money, the
 * paperwork, and the way back.
 */
const RIDER_WORK: Link[] = [
  // Through the tab navigator by name, the same way the basket is reached from
  // a shop screen. A bare tab name would bubble up to the stack, find nothing,
  // and warn — navigating to a nested route means naming both halves.
  { icon: MotorcycleIcon, label: "My deliveries", route: "RiderTabs", params: { screen: "RiderBoardTab" }, needsAccount: true },
  { icon: WalletIcon, label: "Earnings", route: "RiderTabs", params: { screen: "RiderEarningsTab" }, needsAccount: true },
  { icon: FileTextIcon, label: "My rider account", route: "RiderApply", needsAccount: true },
];

/**
 * The rider entry, in the rider's own words for where they are.
 *
 * One row that says four different things, because four different people open
 * this menu: somebody who has never heard of it, somebody mid-application,
 * somebody waiting, and somebody about to start a shift. A single "Rider"
 * link would be the same word for all four and useful to none.
 */
function riderLink(profile: RiderProfile | null | undefined): { label: string; value?: string; route: string } {
  if (profile == null) {
    return { label: "Become a rider", value: "Earn daily", route: "RiderApply" };
  }
  switch (profile.status) {
    case "draft":
      return { label: "Rider application", value: "Not sent", route: "RiderApply" };
    case "pending":
      return { label: "Rider application", value: "Under review", route: "RiderApply" };
    case "rejected":
      return { label: "Rider application", value: "Fix and resend", route: "RiderApply" };
    case "suspended":
      return { label: "Rider account", value: "Suspended", route: "RiderApply" };
    default:
      return {
        label: "Rider mode",
        value: profile.is_online ? "Online" : "Offline",
        route: "RiderHome",
      };
  }
}

export function SideMenu({ visible, onClose, onOpen }: Props) {
  const c = useColors();
  const { isDark } = useTheme();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const navigation = useNavigation<any>();

  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);
  // The SAME sign-out the account screen uses. This file used to call
  // `authStore.clear()` on its own, which skipped revoking the server token
  // and skipped unregistering this device from push — two buttons, two
  // different amounts of signing out.
  const logout = useLogout();
  const signedIn = status === "authenticated";
  const testHost = useTestServer((s) => s.host);
  const rider = useRiderProfile();
  const mode = useModeStore((s) => s.mode);
  const switchTo = useModeStore((s) => s.switchTo);
  const onShift = mode === "rider";
  const canRide = rider.data?.status === "approved";

  const panelWidth = Math.min(330, width * 0.86);
  const [mounted, setMounted] = useState(visible);
  const x = useRef(new Animated.Value(-panelWidth)).current;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  /**
   * "THE PANEL IS ALREADY WHERE THE FINGER PUT IT."
   *
   * The open effect below springs from fully-closed to fully-open. That is
   * right for a tap on the hamburger and wrong for a drag, which has already
   * placed the panel somewhere in between — springing from -330 would snap it
   * back under the finger and then chase it.
   *
   * So the gesture raises this before it calls `onOpen`, and the effect reads
   * it as "mount, but do not animate". Cleared on release, by whichever of
   * the two settle paths runs.
   */
  const draggingOpen = useRef(false);

  const animateOut = useCallback(
    (then: () => void) => {
      Animated.timing(x, {
        toValue: -panelWidth,
        duration: 190,
        useNativeDriver: true,
      }).start(({ finished }) => finished && then());
    },
    [panelWidth, x],
  );

  useEffect(() => {
    if (visible) {
      setMounted(true);
      // See `draggingOpen`: a drag has already positioned the panel, and the
      // spring below would take it away from the finger to put it back.
      if (draggingOpen.current) return;
      x.setValue(-panelWidth);
      Animated.spring(x, {
        toValue: 0,
        damping: 30,
        stiffness: 250,
        mass: 0.9,
        overshootClamping: true,
        useNativeDriver: true,
      }).start();
    } else if (mounted) {
      animateOut(() => setMounted(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => {
    if (!mounted || Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [mounted, onClose]);

  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => g.dx < -6 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderMove: (_e, g) => {
        // Leftward only. There is nothing to the right of a panel already open.
        if (g.dx < 0) x.setValue(g.dx);
      },
      onPanResponderRelease: (_e, g) => {
        if (g.dx < -DISMISS_PX || g.vx < -DISMISS_VELOCITY) {
          onCloseRef.current();
        } else {
          Animated.spring(x, {
            toValue: 0,
            damping: 30,
            stiffness: 300,
            overshootClamping: true,
            useNativeDriver: true,
          }).start();
        }
      },
    }),
  ).current;

  /**
   * THE SWIPE IN, from the left edge.
   *
   * `runOnJS(true)` rather than a worklet, deliberately. The panel is an
   * `Animated.Value` on the native driver — the same machinery `BottomSheet`
   * uses — and a Reanimated worklet cannot drive one. Mixing the two
   * animation systems inside a single gesture to save a few JS-thread frames
   * on a 200ms slide is a trade in the wrong direction; the second system is
   * here for things that need it, not as a rule.
   *
   * The two conditions are the whole reason this is not `PanResponder`:
   *
   *   activeOffsetX   twelve points sideways before it owns anything, so a
   *                   tap near the edge still reaches whatever is under it.
   *   failOffsetY     fourteen points DOWN and it gives up for good, so the
   *                   page scrolls instead of the panel appearing.
   *
   * `hitSlop` is not used to widen it: the strip is already the width it
   * should be, and widening the touch area without widening the view is how
   * a gesture starts stealing presses from a card it does not cover.
   */
  const settle = (shouldOpen: boolean) => {
    draggingOpen.current = false;
    if (shouldOpen) {
      Animated.spring(x, {
        toValue: 0,
        damping: 30,
        stiffness: 300,
        overshootClamping: true,
        useNativeDriver: true,
      }).start();
    } else {
      // Through `onClose`, not straight to `animateOut`: the parent holds
      // `visible`, and animating out behind its back leaves the panel
      // unmounted with the parent still believing it is open — the next tap
      // on the hamburger would then do nothing at all.
      onCloseRef.current();
    }
  };

  const edge = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX(12)
    .failOffsetY([-14, 14])
    .onStart(() => {
      draggingOpen.current = true;
      x.setValue(-panelWidth);
      onOpen?.();
    })
    .onUpdate((e) => {
      // Rightward only, and never past the open position. A drag that
      // continues across the whole screen should not keep pushing the panel
      // out of the other side.
      x.setValue(Math.min(0, -panelWidth + Math.max(0, e.translationX)));
    })
    .onEnd((e) => {
      settle(e.translationX > panelWidth * OPEN_RATIO || e.velocityX > OPEN_VELOCITY * 1000);
    })
    // A gesture the system interrupts — a call arriving, the app backgrounded
    // — must not leave the panel half-way out with nothing coming to finish
    // it. Without this the app returns to a sliver of menu over the screen.
    .onFinalize((_e, success) => {
      if (!success && draggingOpen.current) settle(false);
    });

  if (!mounted) {
    // Nothing to render once the gesture is not wanted — see `onOpen`.
    if (!onOpen) return null;

    return (
      <GestureDetector gesture={edge}>
        <View style={styles.edge} accessible={false} importantForAccessibility="no-hide-descendants" />
      </GestureDetector>
    );
  }

  const dim = x.interpolate({
    inputRange: [-panelWidth, 0],
    outputRange: [0, 1],
    extrapolate: "clamp",
  });

  /**
   * Close first, then go.
   *
   * Navigating with the panel still up leaves it animating over a screen it no
   * longer belongs to, and on Android the panel's own back handler is still
   * installed while the new screen is drawing.
   */
  const go = (link: Pick<Link, "route" | "params" | "needsAccount">) => {
    onClose();
    if (link.needsAccount && !signedIn) {
      navigation.navigate("SignIn");
      return;
    }
    navigation.navigate(link.route, link.params);
  };

  const signOut = () => {
    onClose();
    confirm
      .ask({
        title: "Sign out?",
        message: "Your basket stays on this phone.",
        confirmLabel: "Sign out",
        cancelLabel: "Stay",
        tone: "danger",
      })
      .then((yes) => {
        if (yes) logout.mutate();
      })
      .catch(() => {});
  };

  const r = riderLink(rider.data);
  // Where the switch goes, in that half's own colour.
  const switchGround = (onShift ? meadowThemes : carmineThemes)[isDark ? "dark" : "light"].primary;

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      {/*
        The clock and battery over the PANEL, not over the screen beneath it.
        The status bar is see-through here and the screen underneath (Home)
        had asked for light glyphs for its dark header — so with the menu open
        they were white on the menu's light sheet, and gone. Pushed for as long
        as the menu is up; unmounting pops it back to the screen's own.
      */}
      <StatusBar barStyle={glyphsFor(c.primary)} />
      {/*
        A MODAL IS ITS OWN WINDOW. On Android a <Modal> is drawn in a separate
        native root that the app's GestureHandlerRootView does not reach, so
        every gesture inside it was silently dead — the sheet/menu could not be
        swiped shut ("swipe sae work ni kr aha"). The library needs a root of
        its own inside each Modal.
      */}
      <GestureHandlerRootView style={styles.root}>
        <Animated.View style={[styles.backdrop, { opacity: dim }]}>
          <Pressable
            style={styles.fill}
            accessibilityRole="button"
            accessibilityLabel="Close menu"
            onPress={onClose}
          />
        </Animated.View>

        <Animated.View
          {...pan.panHandlers}
          style={[
            styles.panel,
            {
              width: panelWidth,
              paddingBottom: insets.bottom,
              transform: [{ translateX: x }],
            },
          ]}
        >
            {/* ── Who you are ──────────────────────────────────────── */}
            {/*
              ── THE HEAD OF THE PANEL, in the brand's colour ────────────

              "Sidebar better kro." It opened with a pale tinted card the same
              shape as every list under it. The delivery apps open theirs with
              a coloured block that runs under the clock: who you are, big, and
              — for a guest — the one button that matters.
            */}
            <Touchable
              style={[styles.who, { paddingTop: insets.top + spacing.md }]}
              accessibilityRole="button"
              accessibilityLabel={signedIn ? "Edit your profile" : "Sign in"}
              onPress={() => go({ route: signedIn ? "Profile" : "SignIn" })}
            >
              <View style={styles.avatar}>
                {signedIn && user?.name ? (
                  <Text style={styles.avatarText}>{user.name.trim().charAt(0).toUpperCase()}</Text>
                ) : (
                  <PersonIcon size={26} color={c.primary} />
                )}
              </View>
              <View style={styles.whoCopy}>
                <Text style={styles.whoName} numberOfLines={1}>
                  {signedIn ? (user?.name ?? "Your account") : "Welcome"}
                </Text>
                <Text style={styles.whoSub} numberOfLines={1}>
                  {signedIn ? (user?.email ?? user?.phone ?? "View profile") : "Log in or sign up to order"}
                </Text>
              </View>
              {/*
                A CHEVRON, not a pencil.

                The pencil said "edit these details", and pressing it opens
                the whole account page — a profile, an avatar, a verified
                badge, a way out. Naming one of the things a screen does is
                worse than naming none: somebody looking for their orders
                does not press "edit".

                A chevron says the only thing that is reliably true — there is
                more this way.
              */}
              {signedIn ? (
                <ChevronRightIcon size={18} color={c.onPrimary} />
              ) : (
                <View style={styles.editPill}>
                  <Text style={styles.editText}>Log in</Text>
                </View>
              )}
            </Touchable>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.list}
            showsVerticalScrollIndicator={false}
          >
            {/* ── The lists ────────────────────────────────────────── */}
            {onShift ? (
              <>
                <Text style={styles.caption}>Your shift</Text>
                <View style={styles.card}>
                  {RIDER_WORK.map((l, i) => (
                    <Row key={l.label} link={l} onPress={() => go(l)} last={i === RIDER_WORK.length - 1} />
                  ))}
                </View>
              </>
            ) : (
              <>
                <Text style={styles.caption}>Account</Text>
                <View style={styles.card}>
                  {ACCOUNT.map((l, i) => (
                    <Row key={l.label} link={l} onPress={() => go(l)} last={i === ACCOUNT.length - 1} />
                  ))}
                </View>
              </>
            )}

            <Text style={styles.caption}>Support</Text>
            <View style={styles.card}>
              {APP.map((l, i) => (
                <Row key={l.label} link={l} onPress={() => go(l)} last={i === APP.length - 1 && !LAN_MODE} />
              ))}
              {/*
                A phone TEST build only: the Wi-Fi changed, so the computer
                has a new address — find it again without a rebuild.
              */}
              {LAN_MODE && (
                <Row
                  link={{ icon: RefreshIcon, label: "Test server", route: "", value: testHost ?? "Not found" }}
                  onPress={() => {
                    onClose();
                    changeTestServer();
                  }}
                  last
                />
              )}
            </View>

          </ScrollView>

          {/*
            ── PINNED, because these two are not destinations ──────────

            Everything above is a place to go and belongs in the scroll. These
            two CHANGE WHAT THE APP IS, and a control that changes the app
            should not be something you have to go looking for at the bottom of
            a list — which is exactly what happened: the switch existed for
            weeks and was asked for by somebody who had it.

            The switch is also shown to people who cannot use it yet, greyed,
            with the reason on it. A control that appears only once you qualify
            is a control nobody knows to qualify FOR.
          */}
          <View style={styles.footer}>
            {/* What is installed, said once — the line a support call starts with. */}
            <Text style={styles.version}>
              {BRAND.name} · v{BRAND.version}
            </Text>
            {signedIn && (
              <Touchable
                /*
                  THE COLOUR OF WHERE IT GOES.

                  This button always leads to the OTHER half of the app, so it
                  wears that half's colour: green while you are working and
                  about to go shopping, the brand's orange while you are
                  shopping and about to go and work. Pressing an orange button
                  and arriving in an orange app is the switch explaining itself
                  before it is pressed — and it is the same rule as the
                  "Deliver with CartZe" row on the account page.

                  Which is also why the not-yet-approved state is the SAME
                  colour rather than grey. It was grey once, on the reasoning
                  that a control you cannot use should not shout; that is the
                  wrong reading of what it is. This is not a disabled switch,
                  it is an invitation, and it leads somewhere useful.
                */
                // THE COLOUR OF WHERE IT GOES (asked for again, 2026-12-02:
                // "switch to rider button rider side wala color, or switch
                // customer primary"): the rider's colour while shopping, the
                // shopping side's colour while riding — the theme of the half
                // the button opens, in the phone's own light or dark.
                style={[styles.switcher, { backgroundColor: switchGround }]}
                accessibilityRole="button"
                accessibilityState={{ disabled: !canRide }}
                accessibilityLabel={
                  !canRide
                    ? "Become a rider"
                    : onShift
                      ? "Switch to shopping"
                      : "Switch to rider mode"
                }
                onPress={() => {
                  onClose();
                  if (!canRide) {
                    navigation.navigate("RiderApply");
                    return;
                  }
                  switchTo(onShift ? "customer" : "rider");
                }}
              >
                <View style={styles.switcherIcon}>
                  {onShift ? (
                    <BagIcon size={19} color={c.white} />
                  ) : (
                    <MotorcycleIcon size={19} color={c.white} />
                  )}
                </View>
                <View style={styles.switcherCopy}>
                  <Text style={styles.switcherTitle}>
                    {!canRide ? r.label : onShift ? "Switch to shopping" : "Switch to rider mode"}
                  </Text>
                  <Text style={styles.switcherHint} numberOfLines={1}>
                    {!canRide
                      ? (r.value ?? "Deliver orders and earn")
                      : onShift
                        ? "Browse shops and order"
                        : rider.data?.is_online
                          ? "You are online"
                          : "Go online and take deliveries"}
                  </Text>
                </View>
                {canRide ? (
                  <RefreshIcon size={17} color={c.onPrimary} />
                ) : (
                  <ChevronRightIcon size={17} color={c.onPrimary} />
                )}
              </Touchable>
            )}

            {signedIn && (
              <Touchable
                style={styles.logout}
                accessibilityRole="button"
                accessibilityLabel="Log out"
                onPress={signOut}
              >
                <SignOutIcon size={18} color={c.error} />
                <Text style={styles.logoutText}>Log out</Text>
              </Touchable>
            )}
          </View>
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

function Row({
  link,
  onPress,
  last,
  accent,
}: {
  link: Link;
  onPress: () => void;
  last?: boolean;
  /** A live state worth a colour — "Online" is the only one so far. */
  accent?: boolean;
}) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const Icon = link.icon;
  const danger = link.tone === "danger";

  return (
    <Pressable
      style={({ pressed }) => [styles.row, !last && styles.rowDivided, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={link.label}
      onPress={onPress}
    >
      {/*
        Brand-coloured, and bare. Every icon used to be `c.text`, which made
        the left edge of the panel a column of grey glyphs — and the version
        before that gave each one a tinted TILE, eleven coloured squares
        competing down the same edge. Colour on the mark itself is the middle
        one: the list has life and still reads as a list.
      */}
      <View style={[styles.rowIcon, danger && styles.rowIconDanger]}>
        <Icon size={19} color={danger ? c.error : c.primary} />
      </View>
      <Text style={[styles.rowLabel, danger && styles.rowLabelDanger]} numberOfLines={1}>
        {link.label}
      </Text>
      {!!link.value && (
        <View style={styles.valueWrap}>
          {accent && <View style={styles.dot} />}
          <Text style={[styles.value, accent && styles.valueOn]} numberOfLines={1}>
            {link.value}
          </Text>
        </View>
      )}
      {!danger && <ChevronRightIcon size={17} color={c.gray[300]} />}
    </Pressable>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    /**
     * THE EDGE STRIP — invisible, and that is the point.
     *
     * No colour, no size on screen: it exists so a gesture has something to
     * be attached TO. It sits above the page because `SideMenu` is the last
     * child of the screen, which is where an overlay belongs anyway.
     *
     * `top: 0, bottom: 0` rather than a height, so it covers whatever the
     * screen turns out to be — including a phone whose keyboard is up.
     */
    edge: {
      position: "absolute",
      left: 0,
      top: 0,
      bottom: 0,
      width: EDGE_WIDTH,
      // No background. A debug tint here is the fastest way to see the strip
      // and the easiest thing to leave behind, so it is named rather than
      // written: set `backgroundColor: "rgba(255,0,0,0.2)"` to find it.
    },
    root: { flex: 1, flexDirection: "row" },
    fill: { flex: 1 },
    backdrop: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: "rgba(20, 12, 9, 0.55)",
    },
    panel: {
      // The panel's own ground is the QUIET one and the cards on it are white,
      // which is the inverse of the rest of the app. That is what makes a
      // group of rows read as a group without a border around it.
      backgroundColor: c.bg,
      borderTopRightRadius: 24,
      borderBottomRightRadius: 24,
      overflow: "hidden",
    },

    /**
     * PINNED. The scroll ends above it, never behind it.
     *
     * A hairline and the page colour rather than a shadow: this app draws no
     * shadows anywhere, and a floating bar with a halo under it would be the
     * only one.
     */
    footer: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
      backgroundColor: c.surface,
      padding: spacing.sm,
      gap: spacing.xs,
    },

    scroll: { flex: 1 },
    // A little more air around the lists — "siderbar thori or neat krdo".
    list: { paddingHorizontal: spacing.md, paddingTop: spacing.sm, paddingBottom: spacing.lg },

    /**
     * TINTED, not white.
     *
     * Every card in this panel was the same white on the same grey, so the one
     * that says who you are — the thing the panel opens with — had no more
     * weight than "Reservations". A brand tint costs nothing and gives the top
     * of the panel somewhere for the eye to land first.
     */
    who: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      backgroundColor: c.primary,
      paddingHorizontal: spacing.md,
      paddingBottom: spacing.lg,
    },
    avatar: {
      width: 56,
      height: 56,
      // 27, not 28: exactly half the size renders SQUARE under Fabric.
      borderRadius: 27,
      // White on the brand block: the one round, bright thing at the top.
      backgroundColor: c.surface,
      alignItems: "center",
      justifyContent: "center",
    },
    avatarText: { ...typography.title, color: c.primary, fontSize: 22, lineHeight: 28 },
    whoCopy: { flex: 1, gap: 2 },
    whoName: { ...typography.title, color: c.onPrimary, fontSize: 18, lineHeight: 24 },
    whoSub: { ...typography.tiny, color: "rgba(255,255,255,0.85)", fontSize: 12, lineHeight: 16 },
    editPill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      backgroundColor: c.surface,
      borderRadius: 14,
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    editText: { ...typography.tiny, color: c.primary, fontWeight: "800", fontSize: 13, lineHeight: 17 },
    version: { ...typography.tiny, color: c.textMuted, textAlign: "center", fontSize: 11, lineHeight: 15 },

    /**
     * FILLED, because it is the loudest thing this menu does.
     *
     * It was a tinted card among tinted cards and somebody who HAD it asked
     * where it was. A control that replaces the entire app should not have to
     * be found.
     *
     * Green on shift, brand off it — the colour says which way the switch will
     * take you rather than which mode you are in, because the label already
     * says that.
     */
    switcher: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      borderRadius: 18,
      paddingVertical: 12,
      paddingHorizontal: 14,
      // Lifted off the footer, so it reads as the one control that changes the app.
      shadowColor: "#000",
      shadowOpacity: 0.16,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 3 },
      elevation: 3,
    },

    switcherIcon: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: "rgba(255,255,255,0.22)",
      alignItems: "center",
      justifyContent: "center",
    },
    switcherCopy: { flex: 1, gap: 1 },
    switcherTitle: { ...typography.label, color: c.onPrimary, fontSize: 14, lineHeight: 18 },
    switcherHint: { ...typography.tiny, color: "rgba(255,255,255,0.85)", fontSize: 12, lineHeight: 16 },

    logout: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: c.errorBg,
      backgroundColor: c.errorBg,
      paddingVertical: 11,
    },
    logoutText: { ...typography.label, color: c.error, fontSize: 14, lineHeight: 18 },

    caption: {
      ...typography.tiny,
      color: c.textMuted,
      fontWeight: "800",
      // Uppercase and spaced: a caption should read as a label on a drawer,
      // not as another row that happens to be smaller.
      textTransform: "uppercase",
      letterSpacing: 1.1,
      paddingHorizontal: 8,
      marginTop: spacing.md,
      marginBottom: 7,
    },

    card: {
      backgroundColor: c.surface,
      borderRadius: 18,
      overflow: "hidden",
      // A hairline edge, so the white cards sit ON the grey rather than in it.
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },

    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingHorizontal: 14,
      height: 54,
    },
    // Inset to start under the LABEL, not under the icon — a full-width rule
    // reads as a separator between sections, which is what the card already is.
    rowDivided: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    pressed: { opacity: 0.6 },
    rowIcon: {
      width: 34,
      height: 34,
      borderRadius: 11,
      backgroundColor: c.primarySoft,
      alignItems: "center",
      justifyContent: "center",
    },
    rowIconDanger: { backgroundColor: c.errorBg },
    rowLabel: { ...typography.body, color: c.text, fontSize: 15, lineHeight: 22, fontWeight: "500", flex: 1 },
    rowLabelDanger: { color: c.error, fontWeight: "600" },

    valueWrap: { flexDirection: "row", alignItems: "center", gap: 5 },
    dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: c.success },
    value: { ...typography.tiny, color: c.textMuted, fontSize: 12, lineHeight: 16, fontWeight: "600" },
    valueOn: { color: c.success },

  });
