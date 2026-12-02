import { apiGet, apiPost } from "../../../common/api/client";
import type { LoginResponse } from "../../auth/types";

export interface PublicShop {
  slug: string;
  business_name: string;
  business_type: string | null;
  business_category: string | null;
  city: { id: string; name: string } | null;
  /**
   * A STORAGE PATH, which `<Image>` cannot load.
   *
   * Kept because older payloads carry only this. Read `logo_url` instead —
   * `shopLogo()` below does, and every screen goes through it.
   */
  logo_path: string | null;
  /** The absolute URL. Null when the shop has not uploaded one. */
  logo_url?: string | null;
  /**
   * The wide photograph at the top of the shop page.
   *
   * Separate from the gallery, which is a PORTFOLIO and is gated on the
   * services module — that gate is why a restaurant could not set the biggest
   * image in the app at all.
   */
  cover_url?: string | null;
  rating: number | null;
  reviews_count: number;
  is_open_now?: boolean;
  /** Closed because the shop paused orders for a while — say "Busy", see `shutLabel`. */
  is_busy?: boolean;
  distance_km?: number | null;
  address?: string | null;
  phone?: string | null;
  phone_requires_login?: boolean;
  features?: { delivery: boolean; reservations: boolean; services: boolean };
  /** Whether it delivers at all — a zero fee alone cannot say. */
  delivers?: boolean;
  delivery_fee?: number;
  delivery_radius_km?: number | null;
  delivers_to_me?: boolean;
  prep_time_minutes?: number | null;
  /** A paid place at the top of the home screen — the card says so. */
  is_featured?: boolean;
  /**
   * A FEW OF THIS SHOP'S OWN ITEMS, for the card to show.
   *
   * Present on the home feed's shop list and absent everywhere else, which is
   * why it is optional — the browse aisle already shows products and does not
   * need them twice.
   *
   * Always an array when present, never missing: a card that has to check
   * whether the field exists is a card that will one day forget.
   */
  preview_products?: Array<{
    id: string;
    name: string;
    price: number;
    /** Only when there IS a cut. A strike-through against the same number lies. */
    original_price: number | null;
    image: string | null;
  }>;
  fulfillment?: { pickup: boolean; delivery: boolean };
  min_order_amount?: number | null;
  /** Below the minimum: order anyway and pay the difference (`fee`), or refused. */
  below_minimum?: "fee" | "refuse";
  delivery_fee_per_km?: number | null;
  delivery_fee_base_km?: number;
  service_fee?: number;
  /** The rain/rush fee being charged now — 0 when off. */
  rush_fee?: number;
  /** Where to send a transfer (signed in only). */
  transfer_details?: string | null;
  takes_transfer?: boolean;
  free_delivery_threshold?: number | null;
  accepts_orders?: boolean;
  gallery?: string[];
  categories?: Array<{ id: string; name: string }>;
}

export interface LocateResult {
  city: { id: string; name: string; latitude: number; longitude: number } | null;
  distance_km?: number;
  in_service_area: boolean;
}

export interface HomeBanner {
  id: string;
  title: string | null;
  image_url: string | null;
  target: { type: "shop" | "product" | "url" | "none"; shop_slug?: string; product_id?: string; url?: string };
}

/**
 * A TOP-HEADER BANNER — the admin's own slide at the head of home.
 *
 * Shown ONLY there, and the whole top block takes its `color` (checked dark
 * enough for white type by the server). `words` is laid out by the app —
 * title, line, button, picture at `image_size` points; `artwork` is one
 * finished 2:1 image edge to edge. A tap goes where `target` says, the same
 * as any banner.
 */
export interface HeroBanner extends HomeBanner {
  body: string | null;
  cta: string | null;
  color: string;
  style: "words" | "artwork";
  image_size: number | null;
}

export interface DealProduct {
  id: string;
  name: string;
  price: number;
  original_price: number;
  percent_off: number;
  image: string | null;
  shop: { slug: string; business_name: string; business_type: string | null } | null;
  distance_km: number | null;
}

export interface HomeFeed {
  /**
   * The paid row, first on the home screen, in the admin's order. Only shops
   * this customer could order from anyway — featuring buys position, never
   * visibility. Optional because a server older than the row sends none.
   */
  featured?: PublicShop[];
  /** The strip further down the page. */
  banners: HomeBanner[];
  /** The top header's slides. Optional: a server older than them sends none. */
  hero?: HeroBanner[];
  /** The platform paused online orders here (rain, a strike). Null = ordering as normal. */
  pause?: { delivery_only: boolean; reason: string; until: string | null } | null;
  nearby: PublicShop[];
  top_rated: PublicShop[];
  deals: DealProduct[];
  /**
   * Every trade with a visible shop in it, most shops first.
   *
   * `label` comes from the SERVER — `BusinessTypes::all()`, which has called
   * these "Mart & Grocery" and "Petroleum & Energy" since the types existed.
   * The app used to capitalise the code instead, so the tiles read "Mart" and
   * "Petroleum". A label map in here would be a second copy that drifts the
   * first time a type is renamed and nothing fails.
   */
  business_types: Array<{ type: string; label: string; shops_count: number }>;
}

/**
 * EVERY TRADE, AND EVERY CATEGORY INSIDE IT.
 *
 * Not `HomeFeed.business_types`, which is the trades that HAVE shops, four of
 * them, ordered by how many — the right list for four tiles and the wrong one
 * for a page that has to name Garments and Electronics as things you can tap.
 *
 * `shops_count` is 0 for a trade or a category nobody has joined yet, and the
 * server sends the zero on purpose: this screen draws the platform's whole
 * breadth, and a row without a count is a coin toss.
 */
export interface CategoryTrade {
  type: string;
  label: string;
  shops_count: number;
  categories: Array<{ value: string; label: string; shops_count: number }>;
}

export interface SearchResult {
  query: string;
  products: Array<{
    id: string;
    name: string;
    brand: string | null;
    price: number;
    original_price: number | null;
    image: string | null;
    shop: { slug: string; business_name: string; business_type: string | null } | null;
    distance_km: number | null;
  }>;
  shops: PublicShop[];
  categories: Array<{ name: string; shops_count: number }>;
}

export interface PublicModifierOption {
  id: string;
  name: string;
  price_delta: string | number;
  is_default: boolean;
}

export interface PublicModifierGroup {
  id: string;
  name: string;
  type: "modifier" | "addon";
  min_select: number;
  max_select: number;
  options: PublicModifierOption[];
}

export interface PublicProduct {
  id: string;
  type: "product" | "service";
  name: string;
  description: string | null;
  /** The selling price (sale price already applied by the server). */
  price: string | number;
  /** Regular price when a sale is active — show a strikethrough. */
  original_price: number | null;
  brand: string | null;
  /**
   * A prescription-only medicine. The server has always sent this and the app
   * never read it, so the refusal arrived at CHECKOUT — after a basket had
   * been built around an item that could never be in it.
   */
  requires_prescription?: boolean;
  unit: string | null;
  sold_by: "unit" | "weight";
  min_order_qty: number | null;
  duration_minutes: number | null;
  category: { id: string; name: string } | null;
  images: string[];
  in_stock: boolean;
  available_now: boolean;
  variants: Array<{ id: string; name: string; price: string | number; in_stock: boolean }>;
  modifier_groups: PublicModifierGroup[];
}

/**
 * Everything the aisle can be narrowed by.
 *
 * These names are the SERVER's — `/marketplace/products` validates exactly this
 * set — so a filter added on one side is a compile error on the other rather
 * than a control that silently does nothing.
 */
/**
 * WHAT A LIST OF SHOPS CAN BE NARROWED BY.
 *
 * Deliberately the same NAMES as `BrowseFilters` where they overlap —
 * `open_now`, `free_delivery`, `rating_min`. One vocabulary, so a filter means
 * the same thing wherever it is asked, and a shopper's choice can be carried
 * from the shop list into the aisle without translating it.
 *
 * It is a separate type because the two lists answer different questions: a
 * shop has no size and no sale price, and offering `min_price` on a list of
 * shops would be a control with nothing behind it.
 */
export interface ShopQuery {
  city_id?: string;
  search?: string;
  business_type?: string;
  /**
   * The finer trade — `garments`, `electronics`, `grocery`.
   *
   * A shop's `business_category`, picked at setup from its type's list. The
   * categories page names these, so without it a Garments row had nowhere to
   * send anybody: the nearest thing was `search=garments`, which also matches
   * shop NAMES and missed every garment shop that had not put the word in its
   * title.
   */
  business_category?: string;
  lat?: number;
  lng?: number;
  open_now?: boolean;
  free_delivery?: boolean;
  rating_min?: number | null;
  /**
   * Kilometres from the caller's pin.
   *
   * The server only applies it when a `lat`/`lng` came with the request — it
   * has nothing to measure from otherwise — so the sheet says so rather than
   * offering a control that silently does nothing.
   */
  radius?: number;
  /** Top rated, or lowest delivery fee first — distance breaks the tie either way. */
  sort?: "rating" | "fee";
  page?: number;
  per_page?: number;
  /**
   * Each card carries five of its shop's own items — the home screen's "All
   * shops" list, which draws the same cards page after page. Off for search
   * and the trade lists, which draw plain rows and would pay for a strip
   * they hide.
   */
  previews?: boolean;
  /** Only shops featured today, in the admin's order — the paid row's "See all". */
  featured?: boolean;
}

export interface BrowseFilters {
  q?: string;
  city_id?: string;
  /**
   * THE PIN — the fence, not a filter somebody sets.
   *
   * A product is in the aisle only if the shop behind it can get it here.
   * `city_id` alone is not enough: a shop with a 3 km radius across town is in
   * the same city and cannot reach you. See `useServingPin`.
   */
  lat?: number;
  lng?: number;
  business_type?: string;
  /** Pins the aisle to one shop, for a filter opened from a shop's own menu. */
  shop_slug?: string;
  item_type?: string;
  category?: string;
  size?: string;
  min_price?: number | null;
  max_price?: number | null;
  on_sale?: boolean;
  in_stock?: boolean;
  /**
   * ── FINDING A SHOP, not a product ─────────────────────────────────
   *
   * Every filter above narrows by what a thing IS. These two narrow by
   * whether it can be bought RIGHT NOW — which is the question somebody
   * hungry at nine in the evening is actually asking, and the aisle had no
   * way to ask it.
   */
  open_now?: boolean;
  free_delivery?: boolean;
  rating_min?: number | null;
  sort?: "name" | "price_asc" | "price_desc" | "newest" | "discount" | "rating";
  page?: number;
  per_page?: number;
}

/** A product in the aisle carries the shop that sells it. */
export type AisleProduct = PublicProduct & {
  shop: {
    slug: string;
    business_name: string;
    business_type: string | null;
    city: { id: string; name: string } | null;
    rating: number | null;
    delivery_fee: number;
  } | null;
};

/**
 * What is worth choosing, and how many of it.
 *
 * Each axis is counted with every OTHER filter applied but not its own, so
 * picking a different city never reads zero. `price` is the real range of the
 * current result — the slider's bounds, not a guess.
 */
export interface AisleFacets {
  total: number;
  cities: Array<{ id: string; name: string; products_count: number }>;
  business_types: Array<{ type: string | null; products_count: number }>;
  categories: Array<{ name: string; products_count: number }>;
  sizes: Array<{ name: string; products_count: number }>;
  price: { min: number; max: number };
  on_sale_count: number;
  open_now_count: number;
  free_delivery_count: number;
}

/** A city the marketplace actually delivers in. */
export interface MarketCity {
  id: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  shops_count: number;
}

export interface RegisterPayload {
  name: string;
  email?: string;
  phone?: string;
  password: string;
  password_confirmation: string;
}


/**
 * A filter set, as query parameters.
 *
 * Two things this does that a spread would not:
 *
 *  - drops empty values, so an untouched filter is ABSENT rather than sent as
 *    "" — the server treats a present-but-empty axis as a real answer on one
 *    of them (`ids`), and an empty string is not what any of the others mean;
 *  - sends booleans as 1/0. `false` in a query string arrives as the STRING
 *    "false", which Laravel's `boolean` rule accepts and which is truthy —
 *    so "on sale" would switch on the moment it was switched off.
 */
function browseParams(f: BrowseFilters): Record<string, string | number | undefined> {
  const out: Record<string, string | number | undefined> = {};
  const put = (k: string, v: string | number | null | undefined) => {
    if (v !== null && v !== undefined && v !== "") out[k] = v;
  };
  put("q", f.q?.trim());
  put("city_id", f.city_id);
  put("lat", f.lat);
  put("lng", f.lng);
  put("business_type", f.business_type);
  put("shop_slug", f.shop_slug);
  put("item_type", f.item_type);
  put("category", f.category);
  put("size", f.size);
  put("min_price", f.min_price);
  put("max_price", f.max_price);
  put("rating_min", f.rating_min);
  put("sort", f.sort);
  put("page", f.page);
  put("per_page", f.per_page);
  if (f.on_sale) out.on_sale = 1;
  if (f.in_stock) out.in_stock = 1;
  if (f.open_now) out.open_now = 1;
  if (f.free_delivery) out.free_delivery = 1;
  return out;
}

/** Does the platform serve this pin? (Service zones the admin drew.) */
export interface ServiceArea {
  zones_drawn: boolean;
  served: boolean;
  zone: { name: string } | null;
}

export const marketplaceService = {
  serviceArea: (lat: number, lng: number, cityId?: string | null) =>
    apiGet<ServiceArea>("/marketplace/service-area", { params: { lat, lng, ...(cityId ? { city_id: cityId } : {}) } }),
  /** GPS → nearest city (no manual picker). */
  locate: (lat: number, lng: number) =>
    apiGet<LocateResult>("/marketplace/locate", { params: { lat, lng } }),

  /**
   * The cities somebody can be delivered in.
   *
   * Answered from our own rows, so the location picker works whether or not a
   * geocoding key is configured — street search needs a provider, a city does
   * not, and the marketplace lists by city anyway.
   */
  cities: (q?: string) =>
    apiGet<MarketCity[]>("/marketplace/cities", { params: { q: q?.trim() || undefined } }),

  /** The whole home screen in one round trip. */
  home: (params: { lat?: number; lng?: number; city_id?: string }) =>
    apiGet<HomeFeed>("/marketplace/home", { params }),

  /** Universal search: products + shops + categories. */
  search: (q: string, params: { lat?: number; lng?: number; city_id?: string } = {}) =>
    apiGet<SearchResult>("/marketplace/search", { params: { q, ...params } }),

  bannerClick: (id: string) =>
    apiPost<{ target: HomeBanner["target"] }>(`/marketplace/banners/${id}/click`),

  categories: (params: { city_id?: string } = {}) =>
    apiGet<{ business_types: CategoryTrade[] }>("/marketplace/categories", {
      params: { city_id: params.city_id || undefined },
    }),

  shops: (params: ShopQuery) =>
    apiGet<PublicShop[]>("/marketplace/shops", {
      params: {
        city_id: params.city_id || undefined,
        search: params.search || undefined,
        lat: params.lat,
        lng: params.lng,
        business_type: params.business_type || undefined,
        business_category: params.business_category || undefined,
        // Sent only when ON. A `false` on the wire is a filter the server has
        // to decide the meaning of; an absent one is unambiguous.
        open_now: params.open_now ? 1 : undefined,
        free_delivery: params.free_delivery ? 1 : undefined,
        rating_min: params.rating_min ?? undefined,
        radius: params.radius ?? undefined,
        sort: params.sort || undefined,
        previews: params.previews ? 1 : undefined,
        featured: params.featured ? 1 : undefined,
        per_page: params.per_page ?? undefined,
        page: params.page ?? 1,
      },
    }),

  /**
   * The aisle: every marketplace product, filtered.
   *
   * Separate from `products(slug)` — that one is a single shop's menu and
   * takes no price or sort. This is the cross-shop list the filter sheet
   * drives, and the only endpoint that answers a price range.
   */
  browse: (f: BrowseFilters) =>
    apiGet<AisleProduct[]>("/marketplace/products", { params: browseParams(f) }),

  /** The same query, counted per axis — see `AisleFacets`. */
  facets: (f: BrowseFilters) =>
    apiGet<AisleFacets>("/marketplace/products/facets", { params: browseParams(f) }),

  shop: (slug: string, params: { lat?: number; lng?: number } = {}) =>
    apiGet<PublicShop>(`/marketplace/shops/${slug}`, { params }),

  /**
   * One PAGE of a shop's menu, envelope and all.
   *
   * `products` above unwraps to the array, which is what a caller wanting a
   * single page wants and useless to one that has to know whether there is
   * another. The menu is read whole — see `useShopMenu` — and that needs the
   * meta.
   */
  productsPage: (
    slug: string,
    params: { search?: string; page?: number; per_page?: number },
  ) =>
    apiGet<PublicProduct[]>(`/marketplace/shops/${slug}/products`, {
      params: {
        search: params.search || undefined,
        page: params.page ?? 1,
        per_page: params.per_page ?? 100,
      },
    }),

  products: (slug: string, params: { search?: string; category_id?: string; page?: number }) =>
    apiGet<PublicProduct[]>(`/marketplace/shops/${slug}/products`, {
      params: {
        search: params.search || undefined,
        category_id: params.category_id || undefined,
        page: params.page ?? 1,
      },
    }),

  /**
   * One product, by id. The list endpoint pages, so a shared link to the
   * ninetieth item on a menu cannot be answered by searching what happens to
   * be on screen — this asks for the one thing by name.
   *
   * Carries its shop, which is how a link that names only a product still
   * knows which counter it came from.
   */
  product: (id: string) =>
    apiGet<PublicProduct & { shop: PublicShop }>(`/marketplace/products/${id}`),

  register: (payload: RegisterPayload) =>
    apiPost<LoginResponse>("/auth/register", { device_name: "mobile", ...payload }),

  favorites: () => apiGet<PublicShop[]>("/customer/favorites"),

  toggleFavorite: (slug: string) =>
    apiPost<{ favorited: boolean }>(`/customer/favorites/${slug}`),

  reservations: () => apiGet<CustomerReservation[]>("/customer/reservations"),

  reserve: (payload: {
    shop_slug: string;
    product_id: string;
    variant_id?: string | null;
    quantity: number;
    notes?: string;
  }) => apiPost<CustomerReservation>("/customer/reservations", payload),

  cancelReservation: (id: string) =>
    apiPost<CustomerReservation>(`/customer/reservations/${id}/cancel`),
};

export interface CustomerReservation {
  id: string;
  shop?: { slug: string | null; business_name: string | null };
  product_name: string;
  variant_name: string | null;
  quantity: number;
  unit_price: string;
  status: "pending" | "accepted" | "rejected" | "cancelled" | "completed" | "expired";
  expires_at: string | null;
  created_at: string | null;
}
