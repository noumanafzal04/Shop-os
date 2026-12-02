import React from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import {
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  type Theme,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { createBottomTabNavigator, type BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { useAuthStore } from "../stores/authStore";
import { useBootstrapSession } from "../modules/auth/hooks/useAuth";
import { SignInScreen } from "../modules/auth/screens/SignInScreen";
import { SignUpScreen } from "../modules/auth/screens/SignUpScreen";
import { ForgotPasswordScreen } from "../modules/auth/screens/ForgotPasswordScreen";
import { BusinessAccountScreen } from "../modules/auth/screens/BusinessAccountScreen";
import { MarketScreen } from "../modules/marketplace/screens/MarketScreen";
import { MarketShopScreen } from "../modules/marketplace/screens/MarketShopScreen";
import { FavoritesScreen } from "../modules/marketplace/screens/FavoritesScreen";
import { ReservationsScreen } from "../modules/marketplace/screens/ReservationsScreen";
import { OrdersScreen } from "../modules/orders/screens/OrdersScreen";
import { CheckoutScreen } from "../modules/orders/screens/CheckoutScreen";
import { CartScreen } from "../modules/orders/screens/CartScreen";
import { OrderTrackingScreen } from "../modules/orders/screens/OrderTrackingScreen";
import { flushPendingDeepLink, navigationRef } from "./deepLinks";
import { initPush } from "../services/push";
import { useAppLinks } from "../services/appLinks";
import { AppTabBar } from "./AppTabBar";
import { Splash } from "../common/ui/Splash";
import { CustomerHomeScreen } from "../modules/marketplace/screens/CustomerHomeScreen";
import { SearchScreen } from "../modules/marketplace/screens/SearchScreen";
import { LocationScreen } from "../modules/marketplace/screens/LocationScreen";
import { AccountScreen } from "../modules/account/screens/AccountScreen";
import { NotificationsScreen } from "../modules/account/screens/NotificationsScreen";
import { BrowseScreen } from "../modules/marketplace/screens/BrowseScreen";
import { CategoriesScreen } from "../modules/marketplace/screens/CategoriesScreen";
import { RiderApplyScreen } from "../modules/rider/screens/RiderApplyScreen";
import { RiderEarningsScreen } from "../modules/rider/screens/RiderEarningsScreen";
import { RiderHomeScreen } from "../modules/rider/screens/RiderHomeScreen";
import { RiderJobScreen } from "../modules/rider/screens/RiderJobScreen";
import { SettingsScreen } from "../modules/account/screens/SettingsScreen";
import { SecurityScreen } from "../modules/account/screens/SecurityScreen";
import { ReviewsScreen } from "../modules/reviews/screens/ReviewsScreen";
import { HelpScreen } from "../modules/account/screens/HelpScreen";
import { ProfileScreen } from "../modules/account/screens/ProfileScreen";
import { AddressesScreen } from "../modules/account/screens/AddressesScreen";
import { AddressPinScreen } from "../modules/account/screens/AddressPinScreen";
import { useColors, useTheme } from "../theme";
import { useModeStore } from "../stores/modeStore";
import { useRiderProfile } from "../modules/rider/hooks/useRider";
import { prefs } from "../common/utils/prefs";
import type {
  CustomerStackParamList,
  CustomerTabParamList,
  RiderStackParamList,
  RiderTabParamList,
  RootStackParamList,
} from "./types";

const RootStack = createNativeStackNavigator<RootStackParamList>();
const CustomerStack = createNativeStackNavigator<CustomerStackParamList>();
const CustomerTabs = createBottomTabNavigator<CustomerTabParamList>();

// Hoisted: an arrow in the prop is a NEW component type on every render, and
// React then throws away the bar and its state each time the tabs re-render.
const renderTabBar = (props: BottomTabBarProps) => <AppTabBar {...props} />;

function CustomerTabsArea() {
  const c = useColors();

  return (
    <CustomerTabs.Navigator
      tabBar={renderTabBar}
      screenOptions={{
        headerShown: false,
        // The bar floats over the content, so the content has to end above it.
        // Without this the last row of every list sits underneath the pill and
        // cannot be tapped — the standing cost of a floating navigation.
        //
        // `sceneStyle`, not `sceneContainerStyle`: the navigator-level prop was
        // removed in bottom-tabs v7 and passing it is silently ignored.
        // NO bottom padding.
        //
        // The bar used to float over the content (`position: absolute`), so
        // every scene had to end above it or its last row was untappable. It
        // is now a plain bar in the layout and the navigator sizes the scene
        // above it — the padding that was load-bearing then is a dead strip
        // now, and a strip of a slightly different white under the bar is
        // most of what made the old one look like it was resting on a plate.
        sceneStyle: { backgroundColor: c.bg },
      }}
    >
      <CustomerTabs.Screen
        name="FoodTab"
        component={CustomerHomeScreen}
      />
      <CustomerTabs.Screen
        name="GroceryTab"
        component={MarketScreen}
        initialParams={{ business_type: "grocery", title: "Grocery" }}
      />
      <CustomerTabs.Screen
        name="CartTab"
        component={CartScreen}
      />
      <CustomerTabs.Screen
        name="OrdersTab"
        component={OrdersScreen}
      />
      <CustomerTabs.Screen
        name="AccountTab"
        component={AccountScreen}
      />
    </CustomerTabs.Navigator>
  );
}

function CustomerArea() {
  return (
    <CustomerStack.Navigator screenOptions={{ headerShown: false }}>
      <CustomerStack.Screen name="Tabs" component={CustomerTabsArea} />
      <CustomerStack.Screen name="MarketShop" component={MarketShopScreen} />
      <CustomerStack.Screen name="Checkout" component={CheckoutScreen} options={{ presentation: "modal" }} />
      <CustomerStack.Screen name="Search" component={SearchScreen} />
      <CustomerStack.Screen name="ShopList" component={MarketScreen} />
      <CustomerStack.Screen name="Order" component={OrderTrackingScreen} />
      <CustomerStack.Screen name="Location" component={LocationScreen} options={{ presentation: "modal" }} />
      <CustomerStack.Screen name="Favorites" component={FavoritesScreen} />
      <CustomerStack.Screen name="Reservations" component={ReservationsScreen} />
      <CustomerStack.Screen name="Notifications" component={NotificationsScreen} />
      <CustomerStack.Screen name="Addresses" component={AddressesScreen} />
      <CustomerStack.Screen name="AddressPin" component={AddressPinScreen} />
      <CustomerStack.Screen name="Settings" component={SettingsScreen} />
      <CustomerStack.Screen name="Security" component={SecurityScreen} />
      <CustomerStack.Screen name="Reviews" component={ReviewsScreen} />
      <CustomerStack.Screen name="Help" component={HelpScreen} />
      <CustomerStack.Screen name="Profile" component={ProfileScreen} />
      <CustomerStack.Screen name="Browse" component={BrowseScreen} />
      <CustomerStack.Screen name="Categories" component={CategoriesScreen} />

      {/*
        The rider hat. Four screens in the SAME stack as the shopping ones,
        deliberately: one account wears both, and a separate navigator would
        mean signing out of one to reach the other. `RiderHomeScreen` gates
        itself on approval, so these routes are safe to reach from anywhere.
      */}
      <CustomerStack.Screen name="RiderApply" component={RiderApplyScreen} />
      <CustomerStack.Screen name="RiderHome" component={RiderHomeScreen} />
      <CustomerStack.Screen name="RiderJob" component={RiderJobScreen} />
      <CustomerStack.Screen name="RiderEarnings" component={RiderEarningsScreen} />

      {/*
        Signing in is a MODAL on the shopping stack, not a screen in front of
        it. The basket, the shop being read and the scroll position all stay
        mounted underneath, so someone who signs in at checkout comes back to
        their own checkout rather than to a home screen.
      */}
      <CustomerStack.Screen name="SignIn" component={SignInScreen} options={{ presentation: "modal" }} />
      <CustomerStack.Screen name="SignUp" component={SignUpScreen} options={{ presentation: "modal" }} />
      <CustomerStack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
    </CustomerStack.Navigator>
  );
}

const RiderStack = createNativeStackNavigator<RiderStackParamList>();
const RiderTabs = createBottomTabNavigator<RiderTabParamList>();

/**
 * A rider's app.
 *
 * Three tabs and no basket. The account screens are the SAME components the
 * shopping side uses — a person's name and their settings do not change with
 * the hat — which is also why they are not duplicated here.
 */
function RiderTabsArea() {
  const c = useColors();

  return (
    <RiderTabs.Navigator
      tabBar={renderTabBar}
      screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: c.bg } }}
    >
      <RiderTabs.Screen name="RiderBoardTab" component={RiderHomeScreen} />
      <RiderTabs.Screen name="RiderEarningsTab" component={RiderEarningsScreen} />
      <RiderTabs.Screen name="RiderAccountTab" component={AccountScreen} />
    </RiderTabs.Navigator>
  );
}

function RiderArea() {
  return (
    <RiderStack.Navigator screenOptions={{ headerShown: false }}>
      <RiderStack.Screen name="RiderTabs" component={RiderTabsArea} />
      <RiderStack.Screen name="RiderJob" component={RiderJobScreen} />
      <RiderStack.Screen name="RiderApply" component={RiderApplyScreen} />
      <RiderStack.Screen name="Profile" component={ProfileScreen} />
      <RiderStack.Screen name="Settings" component={SettingsScreen} />
      {/* A rider signs in with the same account, so the same door to it. */}
      <RiderStack.Screen name="Security" component={SecurityScreen} />
      <RiderStack.Screen name="Help" component={HelpScreen} />
      <RiderStack.Screen name="Notifications" component={NotificationsScreen} />
    </RiderStack.Navigator>
  );
}

/**
 * Auth-driven navigation.
 *
 * A GUEST gets the whole shop: browse, search, a basket, the lot. An account is
 * asked for at the two places that genuinely need one — placing an order and
 * reading an order history — and asked for in place, by `SignInWall`, with the
 * basket still behind it.
 *
 * The guest and the customer share ONE navigator rather than having a stack
 * each. That is the load-bearing part: two stacks means signing in swaps the
 * whole tree, and the checkout somebody was standing on unmounts at the exact
 * moment they finish proving who they are.
 *
 * Anyone else — a shop owner, their staff, a platform admin — has a real
 * session and no place to spend it here, so they land on
 * `BusinessAccountScreen`, which says so and offers the web panel.
 *
 * Note the shape of that last branch: it is `role === "customer"` that opens
 * the shop, not `role !== "shop_owner"` that closes it. A role added to the
 * backend tomorrow then lands on the notice, which is wrong but harmless and
 * visible — where the other spelling would drop an unknown role straight into
 * the customer app holding somebody else's session.
 */
export function RootNavigator() {
  const c = useColors();
  const { isDark } = useTheme();

  /**
   * The navigator's OWN colours, which are not the app's until told.
   *
   * `NavigationContainer` had no theme, so every surface React Navigation
   * paints itself — the ground under a scene, the card behind a transition —
   * came from `DefaultTheme`: a light grey, in BOTH themes. It shows wherever
   * a screen does not cover it, and the clearest case is the tab bar's rounded
   * top corners, which on a dark page were two bright notches cut out of the
   * bar. Nothing in our palette was wrong; the palette simply was not being
   * asked.
   */
  const navTheme: Theme = React.useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: c.bg,
        card: c.surface,
        text: c.text,
        border: c.border,
        primary: c.primary,
        notification: c.primary,
      },
    };
  }, [c, isDark]);

  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  useBootstrapSession();
  // A shared link, tapped outside the app. Signed in or not: a guest may open
  // a shop and see the menu, which is the point of sharing one.
  useAppLinks();

  // Push: register this device once signed in (no-op until Firebase is set up).
  React.useEffect(() => {
    if (status === "authenticated") initPush();
  }, [status]);

  /**
   * WHICH HAT, and who says so.
   *
   * The stored mode is a memory of what somebody was doing; the SERVER decides
   * whether they may still do it. So the remembered value is only honoured
   * once the profile has answered, and `syncFromProfile` demotes anybody whose
   * approval was withdrawn while the app was closed — a preference must never
   * become a permission.
   */
  const mode = useModeStore((s) => s.mode);
  const hydrateMode = useModeStore((s) => s.hydrate);
  const syncMode = useModeStore((s) => s.syncFromProfile);
  const rider = useRiderProfile();
  const canRide = rider.data?.status === "approved";
  const hydrated = React.useRef(false);
  /**
   * WHETHER THE APP KNOWS WHICH HAT IT IS WEARING.
   *
   * The restore itself was already correct — the stored mode, honoured only
   * while the server still approves it. What was wrong was WHEN it landed:
   * the splash lifted as soon as auth was known, so a rider who closed the app
   * on their board reopened into the shopping tabs and was moved across a beat
   * later, once `prefs.all()` resolved.
   *
   * A mode is not a preference the app can apply late. It decides which
   * navigator exists, so arriving a frame after the first paint is a visible
   * flip of the entire app — and on a slow read, long enough to tap something
   * in the wrong half.
   *
   * So the splash waits for it. It is one keychain read behind a request that
   * has to happen anyway.
   */
  const [modeKnown, setModeKnown] = React.useState(false);

  React.useEffect(() => {
    /**
     * SETTLED, not succeeded.
     *
     * This waited on `rider.isSuccess` — and a query that ERRORS is never
     * successful. `/rider/me` failing, or a session whose user is not a
     * customer at all, left `modeKnown` false for ever and the app on its
     * splash screen: a spinner with no way out, from one request that did not
     * come back.
     *
     * Caught by the business-account test, which renders exactly that: a
     * signed-in user the rider endpoint has nothing to say about.
     *
     * `isFetched` is true either way, and an errored query leaves `canRide`
     * false — which is the safe answer to "should this person open on a job
     * board" regardless of why we could not ask.
     */
    if (status !== "authenticated" || !rider.isFetched) return;

    if (!hydrated.current) {
      hydrated.current = true;
      prefs
        .all()
        .then((p) => hydrateMode(p.mode, canRide))
        // A prefs read that fails is a device that cannot tell us, not a
        // reason to hold the app on a splash for ever. Customer is the answer
        // it already defaults to.
        .catch(() => {})
        .finally(() => setModeKnown(true));
      return;
    }
    syncMode(canRide);
  }, [status, rider.isFetched, canRide, hydrateMode, syncMode]);

  /**
   * EVERY WAY THE GATE HAS TO OPEN ANYWAY.
   *
   * Waiting for the mode is an OPTIMISATION — it buys a rider a first paint on
   * the right half of the app. It must never be the reason the app does not
   * open, and twice now it was:
   *
   *   · `isSuccess` — a query that ERRORS is never successful, so a failed
   *     `/rider/me` left the splash up for ever.
   *   · `isFetched` — better, and still nothing for an account the endpoint is
   *     never asked about. A business login sat on the splash instead of
   *     reaching the screen that tells them they are in the wrong app.
   *
   * So: a guest has no mode, a non-customer never sees the tabs, and after a
   * short wait NOBODY does. The fallback is what makes this safe — whatever
   * else is wrong, the app opens.
   */
  React.useEffect(() => {
    if (status === "guest") setModeKnown(true);
    if (status === "authenticated" && user != null && user.role !== "customer") setModeKnown(true);
  }, [status, user]);

  React.useEffect(() => {
    if (modeKnown) return;
    // Long enough for a keychain read and a request that is already in flight;
    // short enough that a hung network is a flicker rather than a dead app.
    const id = setTimeout(() => setModeKnown(true), 2500);
    return () => clearTimeout(id);
  }, [modeKnown]);

  // Signing out takes the hat off with it. A shared phone must not open on
  // somebody else's job board.
  React.useEffect(() => {
    if (status === "guest") syncMode(false);
  }, [status, syncMode]);

  // Not a spinner on a white page: the launcher's own frame is brand red now
  // (`android/app/src/main/res/values/styles.xml`), so this continues that
  // colour and nothing flashes between tapping the icon and the first screen.
  /*
   * THE SPLASH PLAYS ITS OPENING, THEN FADES OFF THE APP.
   *
   * It was `if (booting) return <Splash />` and nothing else: with a saved
   * session the boot takes a few hundred milliseconds, so the splash was a
   * flash and home arrived abruptly ("bht jldi home screen ajati hai"). Now
   * the app is drawn underneath once it is ready, and the splash stays over it
   * until its opening has played (Splash's INTRO_MS) — then fades. The
   * navigator is still never drawn before the session AND the mode are known:
   * a rider must not see the shop flash.
   */
  const ready = status !== "booting" && modeKnown;
  const [introDone, setIntroDone] = React.useState(false);
  const [splashGone, setSplashGone] = React.useState(false);
  const splashFade = React.useRef(new Animated.Value(1)).current;
  const markIntroDone = React.useCallback(() => setIntroDone(true), []);
  React.useEffect(() => {
    if (!ready || !introDone || splashGone) return;
    Animated.timing(splashFade, { toValue: 0, duration: 320, easing: Easing.out(Easing.quad), useNativeDriver: true })
      .start(() => setSplashGone(true));
  }, [ready, introDone, splashGone, splashFade]);

  const app = !ready ? null : (
    <NavigationContainer theme={navTheme} ref={navigationRef} onReady={flushPendingDeepLink}>
      <RootStack.Navigator screenOptions={{ headerShown: false }}>
        {/*
        `user != null` matters as much as the role test.

        The session now opens the app the moment tokens are found and fetches
        the profile behind it, so there is a window where the status is
        authenticated and the user is still null. `user?.role !== "customer"`
        is TRUE for null — which would have shown "you are in the wrong app" to
        every returning customer for as long as their profile took to load.
      */}
      {status === "authenticated" && user != null && user.role !== "customer" ? (
          <RootStack.Screen name="BusinessAccount" component={BusinessAccountScreen} />
        ) : mode === "rider" && canRide ? (
          /*
            RIDER MODE REPLACES THE APP, it does not sit inside it.

            `canRide` is tested here as well as in the store because this is
            the render that matters: the moment the server says somebody is no
            longer approved, the job board must go, and relying on an effect to
            have run first is relying on an order nothing enforces.
          */
          <RootStack.Screen name="Rider" component={RiderArea} />
        ) : (
          <RootStack.Screen name="Customer" component={CustomerArea} />
        )}
      </RootStack.Navigator>
    </NavigationContainer>
  );

  return (
    <View style={splashStyles.fill}>
      {app}
      {!splashGone && (
        <Animated.View
          pointerEvents={ready && introDone ? "none" : "auto"}
          style={[StyleSheet.absoluteFill, { opacity: splashFade }]}
        >
          <Splash onIntroDone={markIntroDone} />
        </Animated.View>
      )}
    </View>
  );
}

const splashStyles = StyleSheet.create({ fill: { flex: 1 } });



