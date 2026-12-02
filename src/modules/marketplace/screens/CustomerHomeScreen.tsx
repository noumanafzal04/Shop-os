import React, { useEffect, useState } from "react";
import {
  Animated,
  FlatList,
  Image,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  BellIcon,
  ChevronDownIcon,
  GridIcon,
  MapPinIcon,
  MenuIcon,
  SearchIcon,
  SlidersIcon,
} from "../../../common/ui/icons";
import { SafeScreen } from "../../../common/ui/SafeScreen";
import { Touchable } from "../../../common/ui/Touchable";
import { SmartImage } from "../../../common/ui/SmartImage";
import { SideMenu } from "../../../navigation/SideMenu";
import { FocusedStatusBar } from "../../../common/ui/FocusedStatusBar";
import { Skeleton, SkeletonShopCard } from "../../../common/ui/Skeleton";
import { LoadFailed } from "../../../common/ui/LoadFailed";
import { radius, spacing, type ThemeColors, typography, useColors } from "../../../theme";
import { useLocationStore } from "../../../stores/locationStore";
import { usePinSettled, useServingPin } from "../servingPin";
import { useTabBarSpace } from "../../../navigation/tabBarSpace";
import { useCategories, useHomeFeed, useMarketShops, useServiceArea } from "../hooks/useMarketplace";
import { AppButton } from "../../../common/ui/AppButton";
import { BRAND } from "../../../common/brand";
import { formatDistance } from "../shopFacts";
import { PromoCarousel } from "../components/PromoCarousel";
import { HomeHero } from "../components/HomeHero";
import { ShopTile } from "../components/ShopTile";
import { categoryPhoto, categoryPicture, picture, shortcutPicture } from "../tradePicture";
import { homeCategoryTiles, TILE_GAP, tileSize, type TileSize } from "../homeCategories";
import { ShopWithItems, ShopWithItemsSkeleton } from "../components/ShopWithItems";
import { FeaturedTag } from "../components/FeaturedTag";
import { Appear } from "../../../common/ui/Appear";
import { ShopFactsRow } from "../components/ShopFactsRow";
import { RatingChip } from "../components/RatingChip";
import { marketplaceService, type HeroBanner, type HomeBanner, type PublicShop } from "../services/marketplaceService";

import { usePullToRefresh } from "../../../common/hooks/usePullToRefresh";
import { SHORTCUTS } from "../tradeIcon";
import { shortcutArt, tradeArt, useTileGround, useTileTint } from "../tileArt";
import { OfferBadge, Price } from "../../../common/ui/Price";
import { shopAvatar, shopBanner, shopInitial, useShopCover } from "../shopCover";
import { shutLabel } from "../shutLabel";

/** Stable empties, so a feed still loading does not re-render the hero. */
const NO_HERO: HeroBanner[] = [];
const NO_STRIP: HomeBanner[] = [];

/**
 * HOW MANY TRADES THE GRID SHOWS — and why it is a FIXED number.
 *
 * The grid is one wrapping container at a quarter-width per tile, so it reads
 * as rows of FOUR and the total is what matters:
 *
 *     HOME_TRADES  +  1 "View all"  =  8
 *
 * Seven, therefore: two full rows, "View all" last in the corner.
 *
 * ── Why it stopped being "however many there are" ────────────────────
 *
 * It used to be four shortcuts plus three trades, and the three came from
 * whatever the server had — which was the trades that HAVE shops in this city.
 * So the grid was eight tiles in Lahore, five in a town with two shops, and a
 * ragged half-row in between. The size of a grid is a layout decision and it
 * was being made by the data.
 *
 * The server sends every browsable trade now, shops-first, with an honest
 * `shops_count` — so seven tiles is seven tiles everywhere, and the empty ones
 * are drawn differently rather than missing.
 *
 * The four shortcuts moved OUT of the grid rather than being dropped. They
 * narrow the aisle; these open a trade. Two different destinations that were
 * being drawn as one row of identical squares, which is most of why the grid
 * never looked like anything.
 */
const HOME_TRADES = 10;


/**
 * HOW MANY SHOPS EACH PAGE OF "ALL SHOPS" BRINGS.
 *
 * Ten, not the endpoint's twenty: each card carries five items with their
 * pictures, so a page is fifty thumbnails. Ten cards is three and a half
 * screens — the next page is asked for a screen and a bit before the end
 * (`onEndReachedThreshold`), so a steady thumb never reaches a gap.
 */
const SHOPS_PAGE = 10;

/**
 * A trade code, roughly title-cased.
 *
 * The LAST remaining caller is a shop card's little type chip, where the shop
 * payload carries a raw `business_type` and no label. The tiles used to use
 * this too and now take the server's `label`, which is the real name —
 * "Mart & Grocery" rather than "Mart".
 *
 * Not worth an extra field on every shop in the feed for a chip that says
 * "Food"; worth stating that this is a fallback and not the naming rule.
 */
const typeLabel = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function CustomerHomeScreen() {
  const c = useColors();
  const { width } = useWindowDimensions();
  const across = React.useMemo(() => tileSize(width), [width]);
  const styles = React.useMemo(() => makeStyles(c, across), [c, across]);
  const navigation = useNavigation<any>();
  const [menuOpen, setMenuOpen] = useState(false);
  const coverFor = useShopCover();
  const { status, label, detect, hydrate } = useLocationStore();
  const pin = useServingPin();

  /**
   * FIRST LAUNCH ONLY.
   *
   * This was `if (status === "idle") detect()`, and `status` began every launch
   * at `idle` because nothing was stored — so GPS ran on every cold start and
   * wrote the phone's current position over whatever the shopper had chosen.
   * Somebody ordering to their mother's house from the office was quietly moved
   * back to the office, on the screen that decides which shops they can even
   * see.
   *
   * The remembered pin is restored first. GPS runs only when there was none.
   */
  useEffect(() => {
    if (status !== "idle") return;
    let alive = true;
    hydrate()
      .then((had) => {
        if (alive && !had) detect();
      })
      .catch(() => {
        // Storage unreadable — a first launch as far as anyone can tell.
        if (alive) detect();
      });

    return () => {
      alive = false;
    };
  }, [status, detect, hydrate]);

  /**
   * WHERE A SECTION'S "SEE ALL" GOES.
   *
   * Two of the four headings had one and two did not, so "Deals for you" and
   * "Top rated" were rails you could scroll to the end of and then nothing —
   * the half-a-rule shape, where a convention is applied to some of the places
   * it belongs and the missed ones read as broken rather than as different.
   *
   * Taken from `SHORTCUTS` rather than written here. Those entries already
   * carry the filter that narrows the aisle to exactly this content, and a
   * second copy would be a "See all" that drifts from the chip promising the
   * same thing four inches above it.
   */
  const seeAll = React.useCallback(
    (key: string, title: string) => () => {
      const shortcut = SHORTCUTS.find((x) => x.key === key);
      if (shortcut === undefined) return;
      navigation.navigate("Browse", { title, filters: shortcut.filters });
    },
    [navigation],
  );

  /*
   * ONE CALL PER LIST, AND NOT BEFORE THE PIN.
   *
   * Both lists wait out the moment between launch and the remembered place
   * being read back (`usePinSettled`) — asked for in that gap they went out
   * with no pin, then again with it, and drew the city before swapping to
   * the street.
   */
  const settled = usePinSettled();
  const feed = useHomeFeed(pin, { enabled: settled });

  /*
   * ── "ALL SHOPS" SCROLLS ON, PAGE BY PAGE ──────────────────────────
   *
   * It drew the twelve shops the home call carries and stopped — a city of
   * ninety shops showed twelve, with nothing to say the rest existed, and the
   * same twelve again in the "Near you" rail above it. Now it is the shop
   * list itself, nearest first, ten at a time as the thumb gets near the end,
   * each card with its items (`previews`), and the duplicate rail is gone.
   */
  const shopQuery = React.useMemo(
    () => ({ lat: pin.lat, lng: pin.lng, city_id: pin.city_id, previews: true, per_page: SHOPS_PAGE }),
    [pin.lat, pin.lng, pin.city_id],
  );
  const shops = useMarketShops(shopQuery, { enabled: settled });
  // Once each, by slug: a shop that opened between two page reads moves every
  // later shop down one, and the last of page one comes back first on page two.
  const allShops = React.useMemo(() => {
    const seen = new Set<string>();
    const out: PublicShop[] = [];
    for (const page of shops.data?.pages ?? []) {
      for (const shop of page.data ?? []) {
        if (seen.has(shop.slug)) continue;
        seen.add(shop.slug);
        out.push(shop);
      }
    }
    return out;
  }, [shops.data]);
  const featured = feed.data?.featured ?? [];
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const tabSpace = useTabBarSpace();
  const scrollY = React.useRef(new Animated.Value(0)).current;
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = shops;
  /*
   * `cancelRefetch: false` — the guard alone did not hold. FlatList can call
   * `onEndReached` twice before React re-renders, so the second call still
   * read `isFetchingNextPage` as false; and TanStack's default answer to a
   * second `fetchNextPage` is to CANCEL the first and send it again. Two
   * requests for page two, one thrown away. Told not to cancel, the second
   * call joins the first.
   */
  const loadMore = React.useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) fetchNextPage({ cancelRefetch: false });
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  // Outside every zone the platform drew → say so first, not at checkout.
  const area = useServiceArea(pin.lat, pin.lng, pin.city_id);
  const ground = useTileGround();
  const tint = useTileTint();

  /**
   * HOW MANY TRADES THE HOME SCREEN SHOWS.
   *
   * Four, beside the four shortcuts, so the grid is two rows of four plus the
   * "View all" tile — one shape, whatever the marketplace grows into. It used
   * to render every trade the server returned and wrap, which at fourteen was
   * the whole top half of the screen.
   *
   * The server orders by shops_count, so these four are the four with the most
   * shops in them.
   */
  /*
   * KINDS OF SHOP, not trades — see `homeCategories.ts`. Until the categories
   * answer (cached on the phone after the first launch), the home feed's
   * trades stand in, so the row is never empty while it loads.
   */
  const cats = useCategories({ city_id: pin.city_id }, { enabled: settled });
  const tradeTiles = React.useMemo(
    () =>
      homeCategoryTiles(
        cats.data?.business_types ?? (feed.data?.business_types ?? []).map((t) => ({ ...t, categories: [] })),
        HOME_TRADES,
      ),
    [cats.data, feed.data],
  );
  // Pull asks both again — the sections above AND the list — or a pull
  // refreshes the banners and leaves yesterday's shops under them.
  const { refetch: refetchFeed } = feed;
  const { refetch: refetchShops } = shops;
  const refreshAll = React.useCallback(
    () => Promise.all([refetchFeed(), refetchShops()]),
    [refetchFeed, refetchShops],
  );
  const pull = usePullToRefresh(refreshAll);

  const onBanner = async (b: HomeBanner) => {
    marketplaceService.bannerClick(b.id).catch(() => {});
    if (b.target.type === "shop" && b.target.shop_slug) {
      navigation.navigate("MarketShop", { slug: b.target.shop_slug });
    }
  };

  const openShop = (shop: PublicShop) => navigation.navigate("MarketShop", { slug: shop.slug });

  /*
   * THE APP'S OWN SLIDES, while nobody has bought a banner. They advertise
   * the app and nothing else — never a shop or a price nobody set.
   */
  const ownSlides = React.useMemo(
    () => [
      {
        id: "own-near",
        title: "The shops on your street, at your door",
        body: "Food, groceries and medicine from shops near you",
        cta: "Browse shops",
        emoji: "🛵",
        art: picture("motor_scooter"),
        onPress: () => navigation.navigate("ShopList", { title: "All shops" }),
      },
      { id: "own-cod", title: "Pay when it arrives", body: "Cash on delivery, every order", cta: "", emoji: "💵", art: picture("dollar_banknote") },
      {
        id: "own-offers",
        title: "Today's offers near you",
        body: "Prices the shops have cut themselves",
        cta: "See offers",
        emoji: "🏷️",
        art: picture("label"),
        onPress: seeAll("offers", "Today's offers"),
      },
    ],
    [navigation, seeAll],
  );

  return (
    /*
      ── A WHITE PAGE WITH A BRANDED HEADER, NOT A BRANDED PAGE ──────

      The header was a solid brand-red block with rounded bottom corners, and
      `SafeScreen` painted the notch area red to match it. Reported as "primary
      color should be white as was first", "top notch issue" and "just show
      branding color": a full-bleed colour field behind the status bar is the
      loudest thing on a screen whose job is to show shops, and on a notched
      phone the red ran up behind the clock and the camera cut-out.

      So the page is its own ground in both themes, the status bar carries the
      page's colour and the phone's own icon polarity, and the brand appears
      where it says something — the pin, the filter, the tiles, the prices.
    */
    <SafeScreen backgroundColor={c.bg} edges={[]}>
      {/*
        ALWAYS LIGHT ICONS, in both themes — and this reverses an earlier
        decision rather than forgetting it.

        The note below the old wrapper recorded three complaints about a
        coloured status bar: "color should be white as was first", "top notch
        issue", "just show branding color". Every one of them was made against
        #E94E00 — a full-bleed hot red-orange running up behind the clock and
        the camera cut-out, which is the loudest a phone screen gets.

        The header is a deep-ocean GRADIENT now, asked for directly with
        reference screens, and the deepest stop is #184e77 at 8.8:1 against
        white. "Dark and quiet behind the clock" is not the thing that was
        objected to; "hot orange behind the clock" was.

        The polarity is no longer stated here at all — it is DERIVED from the
        ground, which on this screen is dark in both themes. This line used to
        read `isDark ? "light-content" : "dark-content"`, which is the theme's
        question rather than the ground's: correct while the header was the
        page colour and wrong the moment it stopped being. Four other screens
        were answering the same question four other ways, three of them
        wrongly. See `FocusedStatusBar`.
      */}
      <FocusedStatusBar background={c.primary} />
      {/*
        ── ONE LIST, THE WHOLE PAGE ──────────────────────────────────

        A ScrollView holding every section, which cannot page: everything in
        it is drawn at once, so "All shops" could only ever be the twelve the
        home call carried. The sections are this list's HEADER now and the
        shops are its rows — drawn as they come near the screen, recycled as
        they leave it, and the next page asked for before the thumb arrives.
      */}
      <Animated.FlatList
        style={styles.scroll}
        contentContainerStyle={[styles.scrollGround, { paddingBottom: tabSpace }]}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true })}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        data={allShops}
        keyExtractor={(s) => s.slug}
        initialNumToRender={3}
        maxToRenderPerBatch={4}
        windowSize={9}
        // A screen and a bit ahead — a page is three and a half screens, so a
        // steady scroll never lands on the skeleton.
        onEndReachedThreshold={1.2}
        onEndReached={loadMore}
        refreshControl={
          <RefreshControl
            refreshing={pull.refreshing}
            onRefresh={pull.onRefresh}
            tintColor={c.primary}
            // The header is part of the scroll now and no longer paints over
            // the spinner, so the old 140pt push-down left it hanging in the
            // middle of the tiles.
            progressViewOffset={0}
          />
        }
        renderItem={({ item: s, index: i }) => (
          <>
            {/*
              INSET, like everything else on the page.

              These were the one block on the home screen with no horizontal
              padding — the rails, the grid and the tiles are all 16 in from
              the edge and the long tail ran to the glass. Asked about
              directly: "cards edge ks sath q lga diye?"
            */}
            {/*
              THE SHOP'S PICTURE, AND NOTHING ELSE — foodpanda's list ("jaise
              kfc ki"). Each card carried the shop's banner AND a strip of its
              menu photos, so a page of shops was a wall of food pictures
              ("aik card main shop image or baki menu images bht arhi"). The
              menu is the shop page's job, one tap away.
            */}
            <Appear index={i} style={styles.tailCard}>
              <ShopWithItems shop={s} pictureOnly onOpen={() => openShop(s)} onItem={(productId) => navigation.navigate("MarketShop", { slug: s.slug, productId })} />
            </Appear>

            {/*
              A SECOND banner slot a few shops down. One at the top is an
              advert somebody scrolls past on the way in; one placed after
              they have started browsing is one they are in the mood to read.
            */}
            {/*
              Always there: the admin's strip banners, or the app's own photo
              cards while none are sold — the top header never shows these.
            */}
            {i === 2 && (
              <View style={styles.midBanners}>
                <PromoCarousel banners={feed.data?.banners ?? NO_STRIP} onPress={onBanner} autoPlay={focused} />
              </View>
            )}
          </>
        )}
        ListEmptyComponent={
          !settled || shops.isPending ? (
            <View style={styles.tailCard}>
              {[0, 1, 2].map((k) => (
                <ShopWithItemsSkeleton key={k} />
              ))}
            </View>
          ) : shops.isError ? (
            // The sections above already said it when the home call failed
            // too; one notice per failure, not two stacked.
            feed.isError ? null : (
              <LoadFailed
                what="shops near you"
                error={shops.error}
                onRetry={() => shops.refetch()}
                retrying={shops.isFetching}
              />
            )
          ) : area.data?.served === false ? null : (
            /*
              NOT `EmptyState`. This sits under a page of sections — a
              full-screen centred panel with an icon plate would be a 300pt
              hole at the bottom of the home screen.
            */
            <Text style={[styles.empty, styles.tailCard]}>
              No shops around here yet — try widening your location.
            </Text>
          )
        }
        ListFooterComponent={
          <View style={styles.listFoot}>
            {isFetchingNextPage && (
              <View style={styles.tailCard}>
                <ShopWithItemsSkeleton />
              </View>
            )}
            {shops.isFetchNextPageError && (
              <LoadFailed
                what="more shops"
                error={shops.error}
                onRetry={loadMore}
                retrying={isFetchingNextPage}
              />
            )}
            {!hasNextPage && allShops.length > SHOPS_PAGE && (
              <Text style={styles.endNote}>You've seen every shop near you</Text>
            )}
          </View>
        }
        ListHeaderComponent={
          <>
        {/*
          ── THE HEADER IS THE PALETTE'S ARGUMENT ──────────────────

          One block, the deep half of the ramp, running straight DOWN.

          It was diagonal and it was the whole strip, which failed on a phone
          for two reasons worth keeping written down. The lime corner landed
          under the notification bell at about 1.2:1 — a white glyph on a
          near-white ground. And the flat band `SafeScreen` paints behind the
          status bar can match one end of a diagonal or the other but never
          both, so the top of the screen had a seam running across it.

          Vertical fixes both at once: the first stop is the status bar's
          colour AND the colour under the first line of type, so the band
          above and the block below are the same hex and there is no edge.

          Everything in here is therefore drawn for a DARK ground: white
          type, translucent-white controls, and the filter button in the
          fresh accent — which sits inside the white search field rather than
          on the gradient, because #76c893 on the ramp's own teal is 1.6:1.
        */}
        <HomeHero
          autoPlay={focused}
          hero={feed.data?.hero ?? NO_HERO}
          onBanner={onBanner}
          ownSlides={ownSlides}
          header={
        <View style={styles.header}>
          <View style={styles.headerTop}>
            {/*
              A hamburger, not an avatar.

              The avatar carried an initial and opened the menu, which made one
              control mean two things — and the Account TAB is now a full
              account page with the same initial on it, so the header was
              showing you who you were twice.
            */}
            <Touchable
              style={styles.iconBtn}
              onPress={() => setMenuOpen(true)}
              accessibilityRole="button"
              accessibilityLabel="Menu"
            >
              <MenuIcon size={21} color={c.textInverse} />
            </Touchable>

            {/*
              ── THE ADDRESS LEADS, AND IT IS LEFT-ALIGNED ─────────────

              It was centred between two round buttons at 19pt, which is the
              biggest type on the screen spent on a line that is often forty
              characters of street address — reported as "location name too
              much big". A pin, one line, ellipsis, and the label above it in
              small caps: the control still says what it changes, and a long
              address no longer sets the height of the header.
            */}
            <Touchable
              style={styles.place}
              onPress={() => navigation.navigate("Location")}
              accessibilityRole="button"
              accessibilityLabel="Change delivery location"
            >
              <Text style={styles.placeLabel}>DELIVER TO</Text>
              <View style={styles.placeRow}>
                <MapPinIcon size={14} color={c.accent} />
                <Text style={styles.placeName} numberOfLines={1}>
                  {status === "locating" ? "Finding you…" : label ?? "Set your location"}
                </Text>
                <ChevronDownIcon size={13} color={c.inkMuted} />
              </View>
            </Touchable>

            <Touchable
              style={styles.iconBtn}
              onPress={() => navigation.navigate("Notifications")}
              accessibilityRole="button"
              accessibilityLabel="Notifications"
            >
              <BellIcon size={20} color={c.textInverse} />
            </Touchable>
          </View>

          {/*
            Search and filter in ONE control.

            They answer different questions — search finds a thing you can
            name, the aisle finds everything under Rs 500 — but they are the
            same gesture from the same place, and two separate round buttons
            beside a bar is three objects doing the work of one.

            The greeting line that used to sit above it is gone. "Hi Nouman" in
            23pt display type was a whole row of the header telling somebody
            their own name.
          */}
          <Touchable
            style={styles.searchBar}
            accessibilityRole="button"
            onPress={() => navigation.navigate("Search")}
          >
            <SearchIcon size={18} color={c.textMuted} />
            <Text style={styles.searchHint} numberOfLines={1}>
              Search food, groceries, medicine…
            </Text>
            <Touchable
              style={styles.searchFilter}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Browse and filter all products"
              onPress={() => navigation.navigate("Browse")}
            >
              <SlidersIcon size={17} color={c.onAccent} />
            </Touchable>
          </Touchable>
        </View>
          }
        />

        {/* ── Light content area ────────────────────────────────── */}
        <View style={styles.body}>
          {/*
            RAIN, A STRIKE: the platform paused online orders in this city.
            Said before a basket is filled, not at the checkout that refuses it.
          */}
          {!!feed.data?.pause && (
            <View style={styles.pause} accessibilityRole="alert" testID="platform-pause">
              <Text style={styles.pauseTitle}>
                {feed.data.pause.delivery_only ? "Deliveries are paused" : "Online orders are paused"}
                {feed.data.pause.until
                  ? ` until ${new Date(feed.data.pause.until).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit" })}`
                  : ""}
              </Text>
              <Text style={styles.pauseBody}>
                {feed.data.pause.reason}
                {feed.data.pause.delivery_only ? " You can still order for pickup." : ""}
              </Text>
            </View>
          )}
          {/*
            One request builds this whole screen — banners, nearby, top rated,
            deals. So one failure does not empty a section, it empties the page,
            and the page then says "No shops around here yet" about a city full
            of them.
          */}
          {area.data?.served === false && (
            <View style={styles.outsideCard} accessibilityRole="summary">
              <View style={styles.outsideIcon}>
                <MapPinIcon size={20} color={c.warm} />
              </View>
              <View style={styles.outsideText}>
                <Text style={styles.outsideTitle}>We're not delivering here yet</Text>
                <Text style={styles.outsideBody}>
                  {BRAND.name} serves selected areas{label ? ` — ${label} is outside them` : ""}. Choose an address inside our area to see the shops that deliver.
                </Text>
                <AppButton title="Change location" variant="outline" onPress={() => navigation.navigate("Location")} />
              </View>
            </View>
          )}
          {feed.isError && (
            <LoadFailed
              what="shops near you"
              error={feed.error}
              onRetry={() => feed.refetch()}
              retrying={feed.isFetching}
            />
          )}
          {/*
            ONE grid, two kinds of shortcut.

            They were built as two components — a fixed row of 70px tiles with
            a 58px rounded square, and a horizontal scroller of 64px tiles with
            a 56px circle. Four squares over four circles, at two sizes, on two
            pitches: nothing lined up vertically and the eye read eight
            unrelated buttons rather than two rows of the same thing.

            The KINDS still differ — the first four narrow the aisle, the rest
            open a trade — and that is a difference of destination, not of
            drawing. So one tile, one size, one column pitch, and a single
            `flexWrap` row that keeps them aligned however many trades the
            server sends.
          */}
          {/*
            THE FOUR THAT NARROW THE AISLE, on their own line.

            They were four tiles at the head of the category grid, identical in
            size and shape to the trades below them — so "Offers" and "Pharmacy
            & Medical" read as the same kind of thing when one is a filter and
            the other is a place. A scrolling row of chips says what they are
            without a word of explanation, and it hands the grid back its eight.
          */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipRow}
          >
            {SHORTCUTS.map(({ key, label: shortcut, icon: Icon, tone, filters }) => {
              const art = shortcutArt(key);

              return (
                <Touchable
                  key={key}
                  style={styles.chip}
                  accessibilityRole="button"
                  accessibilityLabel={shortcut}
                  onPress={() => navigation.navigate("Browse", { title: shortcut, filters })}
                >
                  <View
                    style={[
                      styles.chipIcon,
                      {
                        backgroundColor: art
                          ? ground(art)
                          // Solid amber, not a pale amber glyph on a paler
                          // amber tile — that pairing was 1.3:1 and the icon
                          // vanished.
                          : tone === "offer"
                            ? c.warm
                            : c.brand[100],
                      },
                    ]}
                  >
                    {shortcutPicture(key) ? (
                      <Image source={shortcutPicture(key)!} style={styles.chipPic} />
                    ) : art ? (
                      <art.Icon size={15} color={tint(art)} />
                    ) : (
                      <Icon size={15} color={tone === "offer" ? c.onWarm : c.primary} />
                    )}
                  </View>
                  <Text style={styles.chipLabel} numberOfLines={1}>
                    {shortcut}
                  </Text>
                </Touchable>
              );
            })}
          </ScrollView>

          {/*
            ── THE TRADES, AS FOODPANDA'S HOME DRAWS ITS VERTICALS ────────

            Two big tiles for the two trades with the most shops here, a row
            of small ones under them, and "View all" last in that row.

            Only trades that HAVE shops here. The grid used to draw all seven
            and fade the empty ones with "None nearby" under them — on a fresh
            city that was five dead tiles out of seven, which reads as an app
            that does not work (the report on the tappable version of them was
            "koi shop ni arhi"). A trade nobody sells here is one tap away on
            the categories page, where its emptiness is an answer.
          */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tiles}>
            {tradeTiles.map((t) => {
              const art = tradeArt(t.trade);
              return (
                <Touchable
                  key={t.key}
                  style={styles.tile}
                  accessibilityRole="button"
                  accessibilityLabel={`${t.label}, ${t.shops} ${t.shops === 1 ? "shop" : "shops"}`}
                  onPress={() =>
                    navigation.navigate("ShopList", {
                      business_type: t.trade,
                      business_category: t.value ?? undefined,
                      title: t.label,
                    })
                  }
                >
                  <View style={[styles.tileIcon, { backgroundColor: ground(art) }]}>
                    {/* A photograph of the kind of shop where one fits; the icon otherwise. */}
                    {categoryPhoto(t.value, t.label, t.trade) ? (
                      <Image source={categoryPhoto(t.value, t.label, t.trade)!} style={styles.tilePhoto} />
                    ) : (
                      <Image source={categoryPicture(t.value, t.label, t.trade)} style={styles.tilePic} />
                    )}
                  </View>
                  {/* The label is the SERVER's — "Mart & Grocery", the name every surface uses. */}
                  <Text style={styles.tileLabel} numberOfLines={2}>
                    {t.label}
                  </Text>
                </Touchable>
              );
            })}

            {/*
              ── THE WAY TO THE REST — always drawn ───────────────────────

              It once rendered only when there were more trades than tiles; the
              server sent exactly four, `4 > 4` was false, and the categories
              page existed with no way in. There is always more to see there.
            */}
            <Touchable
              style={styles.tile}
              accessibilityRole="button"
              accessibilityLabel="View all categories"
              onPress={() => navigation.navigate("Categories")}
            >
              <View style={[styles.tileIcon, styles.tileMore]}>
                <GridIcon size={Math.round(across.pic * 0.55)} color={c.textSecondary} />
              </View>
              <Text style={styles.tileLabel} numberOfLines={2}>
                View all
              </Text>
            </Touchable>

            {feed.isPending &&
              [0, 1, 2, 3].map((i) => (
                <View key={i} style={styles.tile}>
                  <Skeleton width={84} height={84} borderRadius={24} />
                  <Skeleton width={56} height={10} borderRadius={4} />
                </View>
              ))}
          </ScrollView>

          {/* Out-of-service notice */}
          {status === "unserved" && (
            <View style={styles.notice}>
              <Text style={styles.noticeText}>
                We're not in your area yet — showing everything instead.
              </Text>
            </View>
          )}


          {/*
            ── FEATURED: THE PAID ROW, FIRST SHOPS ON THE PAGE ──────────

            Sold by the platform and ranked by whoever sold it. Only shops
            this customer could order from anyway — featuring buys position,
            never visibility — and each card says "Featured", here and again
            wherever the same shop turns up further down.

            No row at all when nobody has paid: an empty heading is a promise
            with nothing under it. The skeleton holds its place only while the
            answer is not in yet.
          */}
          {feed.isPending ? (
            <View style={[styles.hRow, styles.featuredWait]}>
              {[0, 1].map((i) => (
                <SkeletonShopCard key={i} />
              ))}
            </View>
          ) : featured.length > 0 ? (
            <>
              <SectionHeader
                title="Featured"
                onSeeAll={() => navigation.navigate("ShopList", { title: "Featured", featured: true })}
              />
              <FlatList
                horizontal
                showsHorizontalScrollIndicator={false}
                data={featured}
                keyExtractor={(s) => s.slug}
                contentContainerStyle={styles.tileRow}
                renderItem={({ item }) => <ShopTile shop={item} onPress={() => openShop(item)} />}
              />
            </>
          ) : null}

          {/* Deals — % off product carousel (like "Dishes up to 35% off") */}
          {(feed.data?.deals.length ?? 0) > 0 && (
            <>
              <SectionHeader title="Deals for you" onSeeAll={seeAll("offers", "Deals for you")} />
              <FlatList
                horizontal
                showsHorizontalScrollIndicator={false}
                data={feed.data!.deals}
                keyExtractor={(d) => d.id}
                contentContainerStyle={styles.hRow}
                renderItem={({ item }) => (
                  <Touchable
                    style={styles.dealCard}
                    onPress={() => item.shop && navigation.navigate("MarketShop", { slug: item.shop.slug })}
                  >
                    {/*
                      The cover is keyed on the DEAL, not on its shop: a shop's
                      three offers sitting side by side in one colour looks like
                      one card repeated. Keyed per item they read as three
                      things, which is what they are.
                    */}
                    <View style={styles.dealImgWrap}>
                      <SmartImage
                        uri={item.image}
                        fallback={shopInitial(item.name)}
                        fallbackBackground={coverFor(item.id).bg}
                        fallbackColor={coverFor(item.id).fg}
                        style={styles.dealImg}
                      />
                      {/*
                        The server scored and sorted this rail by `percent_off`,
                        so its own number is passed through rather than
                        recomputed — two rounded rupee figures can disagree with
                        the ordering of the list they are sitting in.
                      */}
                      <OfferBadge
                        value={item.price}
                        was={item.original_price}
                        percent={item.percent_off}
                        style={styles.offBadge}
                      />
                    </View>
                    <View style={styles.dealBody}>
                      <Text style={styles.dealName} numberOfLines={1}>{item.name}</Text>
                      {/*
                        `money()`, by way of `Price`. This row built its own
                        string with `"Rs " + n.toLocaleString()`, which is the
                        eighth copy of a formatter that lives in one file
                        precisely so a decimal from the server cannot come out
                        as "Rs NaN" on one screen and correct on the next.
                      */}
                      <Price value={item.price} was={item.original_price} size="md" tone="brand" />
                      <Text style={styles.dealShop} numberOfLines={1}>
                        {item.shop?.business_name}
                        {item.distance_km != null ? ` · ${formatDistance(item.distance_km)}` : ""}
                      </Text>
                    </View>
                  </Touchable>
                )}
              />
            </>
          )}

          {/* Top rated */}
          {(feed.data?.top_rated.length ?? 0) > 0 && (
            <>
              <SectionHeader title="Top rated" onSeeAll={seeAll("top", "Top rated")} />
              <View style={styles.grid}>
                {feed.data!.top_rated.map((s) => (
                  <ShopCard key={s.slug} shop={s} wide onPress={() => openShop(s)} />
                ))}
              </View>
            </>
          )}

          {/*
            ── The long tail, and it is the reason to keep scrolling ────

            This used to be a grid of shop NAMES. A directory asks somebody to
            open four shops to find out which has what they want; five
            thumbnails of the actual items answers it on the card. The cards
            are the list's own rows, below this heading.
          */}
          {(allShops.length > 0 || !settled || shops.isPending) && (
            <SectionHeader
              title="All shops"
              onSeeAll={() => navigation.navigate("ShopList", { title: "All shops" })}
            />
          )}
        </View>
          </>
        }
      />

      {/*
        `onOpen` is what turns the left edge of this screen into a way in —
        see `EDGE_WIDTH` in `SideMenu`. The hamburger stays: a gesture nobody
        is told about is not a control, it is a secret.
      */}
      {/*
        ── THE SEARCH STAYS, once the hero has scrolled away ──────────────

        The hero carries the search field; scrolled past it, the field was
        gone with it and the clock's white glyphs sat on the light page. A
        bar slides down in its place — the status band and a search field —
        so searching is never more than a tap away (as the app used to be,
        and as the reference keeps it). Off-screen until the hero leaves.
      */}
      <Animated.View
        style={[
          styles.sticky,
          {
            paddingTop: insets.top,
            backgroundColor: c.primary,
            opacity: scrollY.interpolate({ inputRange: [180, 260], outputRange: [0, 1], extrapolate: "clamp" }),
            transform: [
              { translateY: scrollY.interpolate({ inputRange: [180, 260], outputRange: [-160, 0], extrapolate: "clamp" }) },
            ],
          },
        ]}
      >
        <Touchable
          style={styles.stickySearch}
          accessibilityRole="button"
          accessibilityLabel="Search"
          onPress={() => navigation.navigate("Search")}
        >
          <SearchIcon size={17} color={c.textMuted} />
          <Text style={styles.searchHint} numberOfLines={1}>
            Search food, groceries, medicine…
          </Text>
        </Touchable>
      </Animated.View>

      <SideMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        onOpen={() => setMenuOpen(true)}
      />
    </SafeScreen>
  );
}

function SectionHeader({ title, onSeeAll }: { title: string; onSeeAll?: () => void }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  return (
    <View style={styles.sectionHeader}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {onSeeAll && (
        <Touchable onPress={onSeeAll} hitSlop={8}>
          <Text style={styles.seeAll}>See all</Text>
        </Touchable>
      )}
    </View>
  );
}

function ShopCard({ shop, wide = false, onPress }: { shop: PublicShop; wide?: boolean; onPress: () => void }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const coverFor = useShopCover();
  const closed = shop.is_open_now === false;
  const cover = coverFor(shop.slug);
  const banner = shopBanner(shop);

  /**
   * TWO SHAPES, AND THE DIFFERENCE IS THE RAIL.
   *
   * "bary shops cards" — the rail card was 240 points wide and spent 58 of
   * them on a logo and the rest on two lines of type, which is a list row that
   * happens to be sideways. A card in a rail has no neighbours above or below
   * to be read against, so it has to carry its own weight: a cover band, then
   * the name under it. That is the shape every marketplace uses for exactly
   * this slot, and it is the reason those rails read as a shelf.
   *
   * The WIDE one stays a row on purpose. Full width with a 120pt cover band
   * would be three shops per screen, and "Top rated" is a shortlist somebody
   * is comparing — comparing wants rows.
   */
  if (wide) {
    return (
      <Touchable style={[styles.wideCard, closed && styles.shopClosed]} onPress={onPress}>
        <View style={styles.wideLogo}>
          <SmartImage
            uri={shopAvatar(shop)}
            fallback={shopInitial(shop.business_name)}
            fallbackBackground={cover.bg}
            fallbackColor={cover.fg}
            style={styles.wideLogoImg}
          />
          {closed && (
            <View style={styles.shutTag}>
              <Text style={styles.shutText}>Shut</Text>
            </View>
          )}
        </View>
        <View style={styles.shopInfo}>
          {/*
            The name and the rating on ONE line, the chip pinned right — the
            same shape as every other card, so a rating is always in the same
            place whichever list somebody is reading.
          */}
          <View style={styles.wideNameRow}>
            <Text style={styles.wideName} numberOfLines={1}>{shop.business_name}</Text>
            {shop.is_featured === true && <FeaturedTag />}
            <RatingChip rating={shop.rating} />
          </View>
          <Text style={styles.shopMeta} numberOfLines={1}>
            {typeLabel(shop.business_type ?? "shop")}
            {shop.city ? ` · ${shop.city.name}` : ""}
          </Text>
          {/*
            `closed` is NOT passed: the cover already carries a "Shut" tag, and
            saying it twice on one card spends the row's slots on a fact the
            eye has already had.
          */}
          <ShopFactsRow shop={shop} limit={3} />
        </View>
      </Touchable>
    );
  }

  return (
    <Touchable style={[styles.railCard, closed && styles.shopClosed]} onPress={onPress}>
      {/*
        A COVER BAND, not a pale letter tile.

        Every card carried the same brand-50 square with a red initial in it, so
        a row of shops was a row of identical pink squares — which reads as a
        page whose images failed rather than as a page designed without any.
        The colour is derived from the slug, so a shop looks the same on every
        screen and two shops never look like one. It follows the theme now as
        well: see `shopCover.ts`, and the six grounds it no longer uses.
      */}
      <View style={[styles.railCover, { backgroundColor: cover.bg }]}>
        {/*
          THE SHOP'S OWN PICTURE, which this band never showed.

          It drew `shopLogo`, so the one slot in the app shaped like a
          photograph carried a logo — and a shop with a cover and no logo drew
          a letter. `shopBanner` prefers the cover and says which it gave back,
          because a logo must be fitted rather than cropped: a square mark
          filled into a 120×264 band is a slice of its middle.
        */}
        <SmartImage
          uri={banner.uri}
          resizeMode={banner.kind === "logo" ? "contain" : "cover"}
          fallback={shopInitial(shop.business_name)}
          fallbackBackground={cover.bg}
          fallbackColor={cover.fg}
          style={styles.railCoverImg}
        />
        <RatingChip rating={shop.rating} variant="plate" style={styles.railRating} />
        {shop.is_featured === true && <FeaturedTag onImage style={styles.railFeatured} />}
        {closed && (
          <View style={styles.railShut}>
            <Text style={styles.shutText}>{shutLabel(shop)}</Text>
          </View>
        )}
      </View>

      <View style={styles.railBody}>
        <Text style={styles.railName} numberOfLines={1}>{shop.business_name}</Text>
        {/*
          Two facts, not three: the rating is on the cover already, and this
          card is 264 wide — a fee, a distance and a prep time run past its own
          edge and are cut off mid-word by the card beside it.
        */}
        <ShopFactsRow shop={shop} limit={2} />
      </View>
    </Touchable>
  );
}

const makeStyles = (c: ThemeColors, ts: TileSize = tileSize(390)) =>
  StyleSheet.create({
    pause: {
      marginHorizontal: spacing.md,
      marginTop: spacing.md,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.warning,
      backgroundColor: c.warmSoft,
    },
    pauseTitle: { ...typography.body, color: c.onWarmSoft, fontWeight: "700" },
    pauseBody: { ...typography.small, color: c.onWarmSoft, marginTop: 2 },
  scroll: { flex: 1, backgroundColor: c.bg },
  sticky: { position: "absolute", top: 0, left: 0, right: 0, paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  stickySearch: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: c.surface,
    borderRadius: 22,
    paddingHorizontal: spacing.md,
    height: 44,
    marginTop: spacing.xs,
  },
  // Outside every service zone: said first, in the deal colour's soft tint
  // with a warning's words — not a red error, nobody did anything wrong.
  outsideCard: {
    flexDirection: "row",
    gap: spacing.ms,
    marginHorizontal: spacing.md,
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: c.warmSoft,
  },
  outsideIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: c.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  outsideText: { flex: 1, gap: spacing.sm },
  outsideTitle: { ...typography.name, color: c.text },
  outsideBody: { ...typography.small, color: c.textSecondary },

  /**
   * ── THE HEADER IS PART OF THE PAGE NOW ──────────────────────────
   *
   * It was a brand-red slab with rounded bottom corners and white type on it.
   * One hairline under it does the same job — it separates the controls you
   * pass through from the shops you came for — and leaves the colour for the
   * things that mean something.
   */
  // Even steps: 8 above the row, 12 between the row and the search, 12 from
  // the search to the banner — the banner used to touch the search field.
  header: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.ms,
    gap: spacing.ms,
    // No background of its own: it sits on the hero, whose colour follows
    // the slide in view (see `HomeHero`).
  },
  headerTop: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  /** One shape for both round controls — they were `burger` and `bell`, two
   *  declarations of the same 42pt square that had drifted to two radii. */
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    /**
     * Translucent white, not `surfaceAlt`.
     *
     * A solid token here is a pale disc on a dark gradient — correct in the
     * palette and wrong on the ground, because the ground is the one thing a
     * semantic token cannot know about. White at 18% picks up whatever stop
     * of the ramp is behind it, so the two buttons at opposite ends of the
     * row stay the same WEIGHT while sitting on different colours.
     */
    backgroundColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  // Left-aligned and allowed to shrink: a forty-character street address sets
  // the ellipsis, not the height of the header.
  place: { flex: 1, gap: 1, paddingHorizontal: spacing.xs },
  placeLabel: {
    ...typography.tiny,
    // `inkMuted`, which is the muted tier FOR AN INK GROUND — `textMuted` is
    // muted against the page and disappears here. Both exist for this.
    // On the hero, whose colour changes with the slide — so the inverse ink,
    // softened, which reads on every one of them (`inkMuted` vanished on the
    // orange slide).
    color: c.textInverse,
    opacity: 0.75,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  placeRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  placeName: { ...typography.label, color: c.textInverse, fontSize: 14, lineHeight: 18, flexShrink: 1 },
  searchFilter: {
    width: 34,
    height: 34,
    borderRadius: 17,
    /**
     * THE ACCENT, not the primary — and the reason is the ground.
     *
     * This was `c.primary`, chosen when the header was the page colour:
     * "solid brand, because it is the one control in the header that is a
     * destination rather than a field". Still true. But the header is now
     * the brand's own ramp, and #1a759f on an ocean gradient is a button
     * drawn in the colour behind it — 1.3:1 at the stop it lands on, which
     * is the same 1.4:1 "read as disabled" defect the old comment was
     * written about, arriving from the other direction.
     *
     * The fresh accent is the one colour on this palette that stands off the
     * deep half at any size. It is a fill with a dark glyph on it, which is
     * what `onAccent` is for.
     */
    backgroundColor: c.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    // A white field on the gradient — the one opaque thing in the header, so
    // it reads as the control rather than as another panel of the hero.
    backgroundColor: c.surface,
    borderWidth: 0,
    borderRadius: 24,
    paddingLeft: spacing.md,
    paddingRight: 7,
    height: 48,
  },
  searchHint: { ...typography.body, color: c.textMuted, flex: 1 },

  // Body
  // The page colour, behind the header's rounded bottom corners as well as
  // under the content. `SafeScreen` paints this screen brand red so the status
  // bar matches the header — which also meant the header's corners revealed
  // red on red and the rounding could not be seen at all.
  // The gradient is the first thing in the scroll, so the container itself
  // must NOT be painted — a `bg` here draws a page-coloured strip over the
  // top of the hero on an over-scroll bounce.
  scrollGround: {},
  /** The page under the hero: its own ground, continuing below the curve. */
  body: {
    backgroundColor: c.bg,
    // The hero ends in its own curve now; the page continues under it.
    // Clipped, or the first chip row's shadow-free card corners poke out
    // past the rounding.
    overflow: "hidden",
  },
  /**
   * THE FOUR THAT NARROW THE AISLE — a scrolling row, not four more squares.
   *
   * They used to be the first four tiles of the grid below, identical in size
   * and shape to the trades. "Offers" and "Pharmacy & Medical" are not the same
   * kind of thing — one is a filter, the other is a place — and drawing them
   * identically is most of why that grid never read as anything. A chip is a
   * different shape, so the difference needs no words.
   */
  // 12 under the chips before the category tiles, which sat 4 below them.
  chipRow: { paddingHorizontal: spacing.md, gap: 8, paddingTop: spacing.sm, paddingBottom: spacing.xs },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingLeft: 6,
    paddingRight: spacing.sm + 2,
    paddingVertical: 6,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.border,
    // Not `radius.full` — 9999 renders SQUARE on small views under Fabric, and
    // this is one of the small views that proved it.
    borderRadius: 20,
  },
  chipIcon: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  chipLabel: { ...typography.label, color: c.text, fontSize: 13, lineHeight: 18 },

  // A scrolling row of trades — foodpanda's verticals: a big tinted tile,
  // its picture large, the name under it in up to two lines.
  // Five across on any phone — see `tileSize`.
  tiles: { paddingHorizontal: spacing.md, gap: TILE_GAP, paddingTop: spacing.sm, paddingBottom: spacing.xs },
  tile: { width: ts.tile, alignItems: "center", gap: 6 },
  // A tinted tile, not an outlined white box — the tint makes them read as
  // one set of buttons before anyone reads a label.
  tileIcon: {
    width: ts.tile,
    height: ts.tile,
    borderRadius: ts.radius,
    backgroundColor: c.brand[100],
    alignItems: "center",
    justifyContent: "center",
  },
  tilePic: { width: ts.pic, height: ts.pic },
  // Full-bleed, with the tile's own corner (under half — Fabric squares a half radius).
  tilePhoto: { width: ts.tile, height: ts.tile, borderRadius: ts.radius },
  chipPic: { width: 22, height: 22 },
  tileLabel: { ...typography.caption, color: c.text, fontSize: 12, lineHeight: 16, textAlign: "center" },
  tileRow: { paddingHorizontal: spacing.md, gap: spacing.ms, paddingVertical: 2 },
  /**
   * The "view all" tile is deliberately NOT brand-tinted.
   *
   * Eight orange tiles and a ninth orange tile is nine categories. A grey one
   * reads as the control it is — the way out of the row rather than another
   * thing in it.
   */
  tileMore: { backgroundColor: c.surfaceAlt, borderWidth: 1, borderColor: c.border },

  notice: {
    marginHorizontal: spacing.md,
    marginTop: spacing.md,
    backgroundColor: c.warningBg,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  noticeText: { ...typography.small, color: c.warning },


  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    marginTop: spacing.lg,
    marginBottom: 12,
  },
  sectionTitle: { ...typography.h3, color: c.text, fontSize: 18, lineHeight: 24 },
  // Breathing room around the mid-page advert, so it reads as its own thing
  // rather than as a shop card that lost its name.
  midBanners: { marginTop: spacing.xs, marginBottom: spacing.md },
  // Where the Featured heading would sit, so the row does not jump when the
  // answer lands.
  featuredWait: { marginTop: spacing.lg },
  // Room under the last card for the floating tab bar, and the end-of-list
  // line when there is one.
  listFoot: { paddingBottom: spacing.xxl },
  endNote: { ...typography.caption, color: c.textMuted, textAlign: "center", paddingVertical: spacing.md },
  seeAll: { ...typography.label, color: c.brand[600] },

  // 12 between siblings, 16 to the page edge. They were both 8, which is the
  // gap that makes a rail read as one striped block instead of as cards.
  hRow: { paddingHorizontal: spacing.md, gap: 12, paddingVertical: 2 },
  grid: { paddingHorizontal: spacing.md, gap: 12 },
  tailCard: { paddingHorizontal: spacing.md },
  empty: { ...typography.small, color: c.gray[400], paddingVertical: spacing.md },

  // ── Rail card ────────────────────────────────────────────────────
  // 264, not 240: the cover band needs to read as a picture rather than as a
  // stripe, and two-thirds of a third card peeking in at the right edge is
  // what tells a thumb the rail scrolls.
  railCard: {
    width: 264,
    backgroundColor: c.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: c.border,
    overflow: "hidden",
  },
  railCover: { height: 118, alignItems: "center", justifyContent: "center" },
  railCoverImg: { width: "100%", height: "100%" },
  railRating: { position: "absolute", top: 8, right: 8 },
  railFeatured: { position: "absolute", top: 8, left: 8 },
  railShut: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(12,7,5,0.72)",
    paddingVertical: 4,
  },
  railBody: { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 12, gap: 1 },
  railName: { ...typography.h3, color: c.text, fontSize: 16, lineHeight: 22 },

  // ── Wide row ─────────────────────────────────────────────────────
  wideCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    width: "100%",
    backgroundColor: c.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: c.border,
    padding: 12,
  },
  wideLogo: { width: 64, height: 64, borderRadius: 16, overflow: "hidden" },
  wideLogoImg: { width: 64, height: 64 },
  wideNameRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  wideName: { ...typography.h3, color: c.text, fontSize: 16, lineHeight: 22, flexShrink: 1 },

  shopClosed: { opacity: 0.72 },
  // Over the cover rather than beside the name: on a closed shop the cover is
  // the first thing the eye lands on, and it is the fact that decides whether
  // to read the rest.
  shutTag: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: "rgba(12,7,5,0.72)",
    paddingVertical: 2,
  },
  shutText: {
    ...typography.tiny,
    color: "#ffffff",
    textAlign: "center",
    fontWeight: "800",
  },
  shopInfo: { flex: 1, gap: 2 },
  shopMeta: { ...typography.tiny, color: c.textMuted },

  // Deals carousel
  dealCard: {
    width: 176,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.lg,
    overflow: "hidden",
  },
  dealImgWrap: {
    height: 124,
    backgroundColor: c.surfaceAlt,
    alignItems: "center",
    justifyContent: "center",
  },
  dealImg: { width: "100%", height: "100%" },
  dealInitial: { fontSize: 40, fontWeight: "800", letterSpacing: -1 },
  // Position only — `OfferBadge` owns its own fill, and that fill is AMBER.
  // It was `brand[500]`, which is the colour of every button in this app, on a
  // label nobody can press, sitting on a photograph.
  offBadge: { position: "absolute", left: 8, top: 8 },
  dealBody: { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 12, gap: 3 },
  dealName: { ...typography.label, color: c.text, fontSize: 15, lineHeight: 22 },
  dealShop: { ...typography.tiny, color: c.gray[500] },
});
