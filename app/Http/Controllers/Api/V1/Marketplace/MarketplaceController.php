<?php

namespace App\Http\Controllers\Api\V1\Marketplace;

use App\Http\Controllers\Controller;
use App\Models\Banner;
use App\Models\Branch;
use App\Models\Category;
use App\Models\City;
use App\Models\GalleryImage;
use App\Models\Product;
use App\Models\Tenant;
use App\Support\ApiResponse;
use App\Support\BusinessTypes;
use App\Support\Currencies;
use App\Support\Geo;
use App\Support\OrderCharges;
use App\Support\PlatformPause;
use App\Support\ServiceZones;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

/**
 * PUBLIC marketplace — no auth required. Serialization here is deliberately
 * separate from tenant-side resources: cost, stock counts, and internal
 * flags NEVER leak to customers.
 */
class MarketplaceController extends Controller
{
    /**
     * GPS → market: resolve the caller's coordinates to the nearest active
     * city, so the app never needs a manual city picker.
     *
     * The nearest city WITH SHOPS, first. With eight cities the nearest one
     * always had a market; with every town in the country it is often a
     * village beside the city, with no shop in it, and the marketplace opened
     * empty. Only a platform with no shop anywhere yet names the nearest town.
     */
    public function locate(Request $request): JsonResponse
    {
        $data = $request->validate([
            'lat' => ['required', 'numeric', 'between:-90,90'],
            'lng' => ['required', 'numeric', 'between:-180,180'],
        ]);

        $nearest = fn (bool $withShops) => City::query()
            ->where('is_active', true)
            ->whereNotNull('latitude')
            ->whereNotNull('longitude')
            ->when($withShops, fn ($q) => $q->whereIn('id', Tenant::query()->marketplaceVisible()->select('city_id')))
            ->orderByRaw(Geo::sqlDistanceKm((float) $data['lat'], (float) $data['lng']))
            ->first();

        $city = $nearest(true) ?? $nearest(false);

        if ($city === null) {
            return ApiResponse::ok(['city' => null, 'in_service_area' => false]);
        }

        $distance = Geo::distanceKm(
            (float) $data['lat'], (float) $data['lng'],
            (float) $city->latitude, (float) $city->longitude,
        );

        return ApiResponse::ok([
            'city' => $city->only(['id', 'name', 'latitude', 'longitude']),
            'distance_km' => $distance,
            // Beyond ~60 km of any city centre we're honest: not served yet.
            'in_service_area' => $distance <= 60,
        ]);
    }

    /**
     * Shop discovery. With lat/lng: nearest-first with distance_km on every
     * shop (location-based, foodpanda-style). Without: city/name browse.
     */
    /**
     * The cities somebody can actually be delivered in.
     *
     * ── Why this exists beside the map provider ──────────────────────
     *
     * Street-level search ("Johar Town") comes from a geocoder, which needs a
     * key. Without one the picker returns nothing and the person is stuck on
     * whatever GPS guessed — a screen whose only control does not work.
     *
     * A city is a row in our own database, so this always answers. It is also
     * the more useful half: the marketplace lists by CITY, and a pin four
     * streets away changes nothing about which shops appear.
     *
     * Only cities with a marketplace-visible shop. Offering one with nothing
     * in it is the same fault as a filter rail counting from a hardcoded list.
     */
    public function cities(Request $request): JsonResponse
    {
        $q = trim((string) $request->query('q', ''));

        $cities = City::query()
            ->where('is_active', true)
            ->whereIn('id', Tenant::query()->marketplaceVisible()->select('city_id'))
            ->when($q !== '', fn ($b) => $b->where('name', 'like', "%{$q}%"))
            ->orderBy('name')
            ->limit(30)
            ->get(['id', 'name', 'latitude', 'longitude'])
            ->map(fn (City $c) => [
                'id' => $c->id,
                'name' => $c->name,
                'latitude' => $c->latitude,
                'longitude' => $c->longitude,
                'shops_count' => Tenant::query()->marketplaceVisible()->where('city_id', $c->id)->count(),
            ]);

        return ApiResponse::ok($cities);
    }

    public function shops(Request $request): JsonResponse
    {
        $lat = $request->query('lat') !== null ? (float) $request->query('lat') : null;
        $lng = $request->query('lng') !== null ? (float) $request->query('lng') : null;
        $near = $lat !== null && $lng !== null;

        $query = Tenant::query()
            ->marketplaceVisible()
            /**
             * ── CAN IT SERVE THIS PIN ────────────────────────────────
             *
             * The city AND the shop's own `delivery_radius_km`, in one scope
             * shared with the home feed and the aisle. This list used to
             * filter by city only when the caller asked, and never by the
             * shop's radius at all — so a shop 30 km away that delivers 5
             * was listed, tapped, filled with a basket, and refused at
             * checkout. See `Tenant::scopeServesPin`.
             */
            ->servesPin($lat, $lng, $request->query('city_id'))
            ->with('city:id,name')
            ->withAvg(['reviews as rating_avg' => fn ($q) => $q->where('is_published', true)], 'rating')
            ->withCount(['reviews as reviews_count' => fn ($q) => $q->where('is_published', true)])
            /**
             * EVERY CODE THAT MEANS THE SAME TRADE.
             *
             * This was `where('business_type', $type)` — exact. The Grocery
             * tab passes `grocery`, which is the LEGACY name for `mart`, so it
             * asked for a code no shop created since the rename actually has
             * and came back empty on an app full of grocery shops.
             *
             * The same trap sits under `food`/`restaurant` and under the four
             * codes that became `retail`; `codesFor` is the one place that
             * knows which names are the same trade.
             */
            ->when(
                $request->query('business_type'),
                fn ($q, $type) => $q->whereIn('business_type', BusinessTypes::codesFor($type)),
            )
            /**
             * THE FINER TRADE — garments, footwear, electronics, grocery.
             *
             * `business_type` is one of eight; what a shop actually calls
             * itself is its `business_category`, picked from that type's list
             * at setup. Without this filter the categories page could name
             * Garments and then had nowhere to send anybody: the closest thing
             * was `search=garments`, a LIKE over the same column that also
             * matches shop NAMES, so "Garments" returned any shop with the
             * word in its title and missed every garment shop that had not put
             * it there.
             *
             * Exact, not `like`: these are values the setup form wrote from a
             * fixed list, and `like '%toys%'` would answer the Toys row with
             * every shop whose category merely contains it.
             */
            ->when(
                $request->query('business_category'),
                fn ($q, $category) => $q->where('business_category', $category),
            )
            ->when($request->query('search'), function ($q, $search): void {
                $q->where(function ($q) use ($search): void {
                    $q->where('business_name', 'like', "%{$search}%")
                        ->orWhere('business_category', 'like', "%{$search}%");
                });
            })
            /**
             * ── THE SAME THREE QUESTIONS, ON A LIST OF SHOPS ─────────
             *
             * These went to the product aisle first, which is where they were
             * asked for — and they belong here MORE. The aisle is a list of
             * things; this is a list of shops, and "is it open" is a question
             * about a shop. Somebody on the Grocery tab at nine in the evening
             * is looking at a page of names, half of which are shut, with no
             * way to say so.
             *
             * Identical parameter names to the aisle's on purpose: one
             * vocabulary, so a filter means the same thing wherever it is
             * asked, and the app can carry a shopper's choice from one screen
             * to the other without translating it.
             */
            ->when($request->boolean('open_now'), fn ($q) => $q->whereIn('id', $this->openShopIds()))
            ->when($request->boolean('free_delivery'), fn ($q) => $q
                ->where('delivery_fee', '<=', 0)
                ->whereJsonContains('features->delivery', true))
            /**
             * A SCALAR SUBQUERY, not a HAVING — the same shape the aisle uses.
             *
             * `withAvg` puts the average in the SELECT, and a paginator's
             * `count(*)` query throws the select away: "HAVING clause on a
             * non-aggregate query", which SQLite says out loud and MySQL would
             * quietly answer something to. `browseQuery` hit this and settled
             * it; writing it a second way here would be the same rule with two
             * implementations and one of them wrong.
             *
             * `COALESCE(..., 0)` means a shop nobody has reviewed reads zero
             * and drops out, which is the honest answer to "four stars and
             * up": it has not earned four stars, it has not been asked.
             */
            ->when($request->query('rating_min'), fn ($q, $min) => $q
                ->whereRaw(
                    'COALESCE((SELECT AVG(rating) FROM reviews WHERE reviews.tenant_id = tenants.id'
                    .' AND reviews.is_published = ?), 0) >= CAST(? AS DECIMAL(4,2))',
                    [true, (float) $min],
                ));

        /*
         * `featured=1` — the "See all" of the paid row: only shops featured
         * today, in the order the admin sold the places, nearest breaking a
         * tie. Same visibility as every other list; featuring buys position.
         */
        if ($request->boolean('featured')) {
            $query->featuredNow()->orderBy('tenants.featured_rank');
        }

        /*
         * THE SHOPPER'S SORT COMES FIRST, distance breaks the tie.
         *
         * With a pin, the list was ordered by distance and nothing else — so
         * "Top rated" did nothing for anybody whose location was known, which
         * is nearly everybody. The chosen sort is now the first ORDER BY and
         * nearness the second, as the delivery apps do it.
         */
        $sort = (string) $request->query('sort', '');
        if ($sort === 'rating') {
            // Nulls last: a shop nobody has reviewed sinks rather than disappearing.
            $query->orderByRaw('rating_avg IS NULL, rating_avg DESC');
        } elseif ($sort === 'fee') {
            // Lowest delivery fee first — free delivery at the top.
            $query->orderBy('tenants.delivery_fee');
        }

        if ($near) {
            $expr = Geo::sqlDistanceKm($lat, $lng);
            $query->selectRaw("tenants.*, CASE WHEN latitude IS NULL OR longitude IS NULL THEN NULL ELSE {$expr} END as distance_km")
                // Un-pinned shops sink to the end instead of disappearing.
                ->orderByRaw('distance_km IS NULL, distance_km')
                /**
                 * THE EXPRESSION, NOT THE ALIAS — and this was a 500.
                 *
                 * It was `havingRaw('distance_km <= ?')`. `distance_km` is an
                 * alias invented by the `selectRaw` two lines up, and a
                 * paginator runs `select count(*)` FIRST, with the select list
                 * thrown away. So the HAVING referred to a column that no
                 * longer existed in that query and the endpoint answered
                 * "HAVING clause on a non-aggregate query" — SQLite says it
                 * out loud, MySQL says `Unknown column 'distance_km'`.
                 *
                 * The trap is written up forty lines above this, on
                 * `rating_min`, which hit it first and was settled with a
                 * scalar expression. This filter was added afterwards and used
                 * the shape that had already been ruled out. Nothing sent
                 * `radius` yet, which is the only reason it had not been seen.
                 *
                 * The whole expression goes in the WHERE, where it survives
                 * the count query, and the NULL check is explicit because a
                 * shop with no pin has no distance — and `NULL <= 5` is not
                 * false, it is unknown, which a WHERE drops anyway but a
                 * reader should not have to work out.
                 *
                 * ── AND THE CAST, which is the second bug in one line ──
                 *
                 * Without it this filter is applied and does NOTHING. Laravel
                 * binds a PHP float as `PDO::PARAM_STR`, so the parameter
                 * arrives as TEXT; the left side is an expression, which has
                 * no column affinity for SQLite to convert it by. Comparing a
                 * REAL to a TEXT then falls back to storage-class ordering,
                 * where every number sorts BEFORE every string — so
                 * `2.96 <= '2'` is TRUE and every shop passes every radius.
                 *
                 * Silent, and it survived the rewrite above: the clause was in
                 * the SQL, the binding was in the list, and a six-value sweep
                 * from 0.5 km to 50 km returned the same three shops.
                 *
                 * `min_price` and `max_price` forty lines down already cast
                 * for exactly this reason. That is now three separate filters
                 * in this file that have hit the same trap.
                 */
                ->when($request->query('radius'), fn ($q, $r) => $q
                    ->whereNotNull('tenants.latitude')
                    ->whereNotNull('tenants.longitude')
                    ->whereRaw("{$expr} <= CAST(? AS DECIMAL(8,3))", [min((float) $r, 100)]));
        } elseif (! in_array($sort, ['rating', 'fee'], true)) {
            $query->orderBy('business_name');
        }

        $shops = $query->stably()->paginate(min((int) $request->query('per_page', 20), 100));
        $models = collect($shops->items());
        $rows = $models->map(fn (Tenant $t) => $this->publicShop($t) + [
            'distance_km' => isset($t->distance_km) && $t->distance_km !== null ? round((float) $t->distance_km, 2) : null,
            // The same name the shop DETAIL payload has used since the
            // radius existed. One field for one fact, so a card cannot
            // promise a delivery the checkout will refuse.
            'delivers_to_me' => $t->deliversTo($lat, $lng),
        ]);

        /*
         * `previews=1` — the home screen's "All shops" list, which scrolls on
         * page after page of the same cards the first twelve were drawn as. A
         * card without its strip there would change shape mid-scroll. Asked
         * for, not always sent: search and the trade lists draw plain rows
         * and should not pay a product query per page for a strip they hide.
         */
        if ($request->boolean('previews')) {
            $rows = $this->withPreviews($rows, $models);
        }

        return ApiResponse::paginated($shops->setCollection($rows->values()));
    }

    public function shop(Request $request, string $slug): JsonResponse
    {
        $tenant = Tenant::query()
            ->marketplaceVisible()
            ->with('city:id,name')
            ->withAvg(['reviews as rating_avg' => fn ($q) => $q->where('is_published', true)], 'rating')
            ->withCount(['reviews as reviews_count' => fn ($q) => $q->where('is_published', true)])
            ->where('slug', $slug)
            ->firstOrFail();

        $payload = $this->publicShop($tenant, detailed: true);

        // Caller sent their pin → answer "how far, and do you deliver to me?"
        $lat = $request->query('lat') !== null ? (float) $request->query('lat') : null;
        $lng = $request->query('lng') !== null ? (float) $request->query('lng') : null;
        if ($lat !== null && $lng !== null && $tenant->latitude !== null && $tenant->longitude !== null) {
            $distance = Geo::distanceKm($lat, $lng, (float) $tenant->latitude, (float) $tenant->longitude);
            $radius = $tenant->setting('delivery_radius_km');
            $payload['distance_km'] = $distance;
            $payload['delivers_to_me'] = $tenant->deliveryEnabled()
                && ($radius === null || $distance <= (float) $radius);
        }

        return ApiResponse::ok($payload);
    }

    /**
     * THE AISLE. Everything on sale anywhere, not one shop at a time.
     *
     * `products()` below answers "what does this shop sell", which is the only
     * question the storefront could ask — so the marketplace could only ever be
     * a directory of shops with a catalog hidden one click inside each. A
     * customer does not shop for a shop. They shop for a thing, and then care
     * who has it.
     *
     * Every filter is optional and they compose. Sorting is explicit rather
     * than "relevance" magic, because a customer who picks "cheapest first"
     * has told you exactly what they want and reordering it is a bug.
     */
    public function browse(Request $request): JsonResponse
    {
        $f = $this->browseFilters($request);

        $query = $this->browseQuery($f);

        $sorted = match ($f['sort']) {
            'price_asc' => $query->orderByRaw(self::SELLING_PRICE.' ASC'),
            'price_desc' => $query->orderByRaw(self::SELLING_PRICE.' DESC'),
            'newest' => $query->orderByDesc('products.created_at'),
            // Deepest cut first. A zero-discount row would divide by price and
            // sort as 0, which is where it belongs.
            'discount' => $query->orderByRaw('((products.price - COALESCE(products.discount_price, products.price)) / NULLIF(products.price, 0)) DESC'),
            'rating' => $query->orderByDesc('shop_rating')->orderBy('products.name'),
            default => $query->orderBy('products.name'),
        };

        $page = $sorted
            ->with([
                'category:id,name', 'images',
                'variants' => fn ($q) => $q->where('is_active', true),
                'modifierGroups' => fn ($q) => $q->with(['options' => fn ($o) => $o->where('is_active', true)]),
            ])
            ->stably()->paginate(min((int) $request->query('per_page', 24), 60));

        // The shops these products belong to, in ONE query rather than one per
        // row — a page of twenty-four products from twelve shops is twelve
        // lookups repeated twice otherwise.
        $shops = Tenant::query()
            ->whereIn('id', $page->getCollection()->pluck('tenant_id')->unique())
            ->with('city:id,name')
            ->withAvg(['reviews as rating_avg' => fn ($q) => $q->where('is_published', true)], 'rating')
            ->withCount(['reviews as reviews_count' => fn ($q) => $q->where('is_published', true)])
            ->get()
            ->keyBy('id');

        $page->through(fn (Product $p) => $this->publicProductAt(
            $p,
            $this->defaultBranchOf($p->tenant_id),
            $shops->get($p->tenant_id)?->timezone,
        ) + [
            'shop' => ($shop = $shops->get($p->tenant_id)) === null ? null : [
                'slug' => $shop->slug,
                'business_name' => $shop->business_name,
                'business_type' => $shop->business_type,
                'city' => $shop->city?->only(['id', 'name']),
                'rating' => $shop->rating_avg !== null ? round((float) $shop->rating_avg, 1) : null,
                'delivery_fee' => (float) $shop->delivery_fee,
                // An aisle holds many shops' goods: each price is in its own shop's money.
                'currency' => Currencies::describe($shop->currency()),
            ],
        ]);

        return ApiResponse::paginated($page);
    }

    /**
     * WHAT IS WORTH CLICKING, AND HOW MANY OF IT.
     *
     * A filter rail with hardcoded options is a rail that offers a city with
     * nothing in it and hides one with forty. Every option here is counted from
     * the same query the listing runs.
     *
     * Each axis is counted with every OTHER filter applied but not its own —
     * the standard behaviour, and the reason it matters: counting a city's
     * options with the city filter still on makes every unselected city read
     * zero, so choosing a different one looks impossible.
     */
    public function facets(Request $request): JsonResponse
    {
        $f = $this->browseFilters($request);

        $ids = fn (?string $except) => $this->browseQuery($f, $except)->reorder();

        $cities = City::query()
            ->whereIn('id', (clone $ids('city_id'))->select('tenants.city_id'))
            ->orderBy('name')
            ->get(['id', 'name'])
            ->map(fn (City $c) => [
                'id' => $c->id,
                'name' => $c->name,
                'products_count' => (clone $ids('city_id'))->where('tenants.city_id', $c->id)->count(),
            ]);

        $types = (clone $ids('business_type'))
            ->reorder()
            ->select('tenants.business_type')
            ->selectRaw('COUNT(*) as products_count')
            ->groupBy('tenants.business_type')
            ->orderByDesc('products_count')
            ->get()
            ->map(fn ($r) => ['type' => $r->business_type, 'products_count' => (int) $r->products_count])
            ->values();

        // Categories are per-shop rows, so across shops they can only be
        // grouped by NAME — "Beverages" at one shop and "Beverages" at another
        // are the same aisle to a customer and two ids to the database.
        $categories = (clone $ids('category'))
            ->reorder()
            ->join('categories', 'categories.id', '=', 'products.category_id')
            ->select('categories.name')
            ->selectRaw('COUNT(*) as products_count')
            ->groupBy('categories.name')
            ->orderByDesc('products_count')
            ->limit(40)
            ->get()
            ->map(fn ($r) => ['name' => $r->name, 'products_count' => (int) $r->products_count])
            ->values();

        // The sizes a customer can actually ask for, by name, across shops.
        $sizes = (clone $ids('size'))
            ->reorder()
            ->join('product_variants', function ($j): void {
                $j->on('product_variants.product_id', '=', 'products.id')
                    ->where('product_variants.is_active', true)
                    ->whereNull('product_variants.deleted_at');
            })
            ->select('product_variants.name')
            ->selectRaw('COUNT(DISTINCT products.id) as products_count')
            ->groupBy('product_variants.name')
            ->orderByDesc('products_count')
            ->limit(30)
            ->get()
            ->map(fn ($r) => ['name' => $r->name, 'products_count' => (int) $r->products_count])
            ->values();

        // `select`, NOT `selectRaw`. selectRaw APPENDS, so this aggregate
        // arrived on top of the base query's `products.*` and its shop-rating
        // subselect — and MySQL under only_full_group_by refuses an aggregate
        // beside a non-aggregated column. SQLite allows it, which is exactly
        // how this reached a running server: every test was green and the
        // endpoint answered 500 on the first real request.
        $range = (clone $ids('price'))
            ->reorder()
            ->select(DB::raw(
                'MIN('.self::SELLING_PRICE.') as low, MAX('.self::SELLING_PRICE.') as high',
            ))
            ->first();

        return ApiResponse::ok([
            'total' => $this->browseQuery($f)->reorder()->count(),
            'cities' => $cities,
            'business_types' => $types,
            'categories' => $categories,
            'sizes' => $sizes,
            'price' => [
                'min' => $range?->low !== null ? (float) $range->low : 0.0,
                'max' => $range?->high !== null ? (float) $range->high : 0.0,
            ],
            'on_sale_count' => (clone $ids('on_sale'))->whereNotNull('products.discount_price')
                ->whereColumn('products.discount_price', '<', 'products.price')->count(),
            /**
             * COUNTED THE SAME WAY EVERY OTHER FACET IS.
             *
             * `$ids($axis)` drops that one axis, so a count says "what this
             * filter would give you FROM HERE" rather than "how many there are
             * in total" — which is the whole reason a facet is worth showing.
             * A count that ignored the rest of the filters would promise 40 and
             * hand back 3.
             */
            'open_now_count' => (clone $ids('open_now'))
                ->whereIn('products.tenant_id', $this->openShopIds())->count(),
            'free_delivery_count' => (clone $ids('free_delivery'))
                ->where('tenants.delivery_fee', '<=', 0)
                ->whereJsonContains('tenants.features->delivery', true)->count(),
        ]);
    }

    /**
     * One product, on its own page, with the shop that sells it.
     *
     * There was no public endpoint for a single item at all: the only way to
     * see a product was to load its shop's whole catalog and find it in the
     * array, which cannot be linked to, shared, or opened from a search
     * result.
     */
    public function product(Request $request, string $id): JsonResponse
    {
        $visibleShopIds = Tenant::query()->marketplaceVisible()->select('id');

        $product = Product::withoutTenancy()
            ->whereIn('tenant_id', $visibleShopIds)
            ->where('is_active', true)
            ->where('visible_in_marketplace', true)
            ->with([
                'category:id,name', 'images',
                'variants' => fn ($q) => $q->where('is_active', true),
                'modifierGroups' => fn ($q) => $q->with(['options' => fn ($o) => $o->where('is_active', true)]),
            ])
            ->findOrFail($id);

        $shop = Tenant::query()
            ->with('city:id,name')
            ->withAvg(['reviews as rating_avg' => fn ($q) => $q->where('is_published', true)], 'rating')
            ->withCount(['reviews as reviews_count' => fn ($q) => $q->where('is_published', true)])
            ->findOrFail($product->tenant_id);

        // What else this shop sells, so the page has somewhere to go next.
        $also = Product::withoutTenancy()
            ->where('tenant_id', $product->tenant_id)
            ->where('is_active', true)
            ->where('visible_in_marketplace', true)
            ->whereKeyNot($product->id)
            ->when($product->category_id, fn ($q, $cid) => $q->where('category_id', $cid))
            ->with('images')
            ->inRandomOrder()
            ->limit(8)
            ->get()
            ->map(fn (Product $p) => [
                'id' => $p->id,
                'name' => $p->name,
                'price' => $p->sellingPrice(),
                'original_price' => $p->sellingPrice() < (float) $p->price ? (float) $p->price : null,
                'images' => $p->images->map(fn ($i) => $i->url)->filter()->values()->all(),
                'shop_slug' => $shop->slug,
            ]);

        return ApiResponse::ok(
            $this->publicProductAt($product, $this->defaultBranchOf($product->tenant_id), $shop->timezone) + [
                'shop' => $this->publicShop($shop),
                'also_from_this_shop' => $also,
            ],
        );
    }

    /**
     * The price a customer is actually charged, in SQL.
     *
     * Written once because `Product::sellingPrice()` decides the same thing in
     * PHP, and a filter that disagrees with the price on the card is worse than
     * no filter: "under Rs 500" would list a product whose sticker says 800.
     * The two conditions here are that method's, exactly — a discount counts
     * only when it is set, positive, and actually lower.
     */
    private const SELLING_PRICE = '(CASE WHEN products.discount_price IS NOT NULL'
        .' AND products.discount_price > 0 AND products.discount_price < products.price'
        .' THEN products.discount_price ELSE products.price END)';

    /** @return array<string, mixed> */
    private function browseFilters(Request $request): array
    {
        return $request->validate([
            'q' => ['nullable', 'string', 'max:80'],
            // A named set of items rather than a search — what the saved list
            // asks for. One request instead of one per heart.
            'ids' => ['nullable', 'string', 'max:2000'],
            'city_id' => ['nullable', 'uuid'],
            // THE PIN. Not a filter a shopper sets — the fence every list now
            // applies: a product is only in the aisle if the shop behind it can
            // actually get it here. The aisle had no idea where anybody was.
            'lat' => ['nullable', 'numeric', 'between:-90,90'],
            'lng' => ['nullable', 'numeric', 'between:-180,180'],
            'business_type' => ['nullable', 'string', 'max:40'],
            'shop_slug' => ['nullable', 'string', 'max:120'],
            'category' => ['nullable', 'string', 'max:100'],
            'item_type' => ['nullable', 'string', 'max:40'],
            'size' => ['nullable', 'string', 'max:100'],
            'min_price' => ['nullable', 'numeric', 'min:0'],
            'max_price' => ['nullable', 'numeric', 'min:0'],
            'on_sale' => ['nullable', 'boolean'],
            'in_stock' => ['nullable', 'boolean'],
            'rating_min' => ['nullable', 'numeric', 'between:0,5'],
            // ── FINDING A SHOP, not a product ─────────────────────
            //
            // Every filter above narrows by what a thing IS. These two narrow
            // by whether it can actually be bought right now, which is the
            // question somebody hungry at nine in the evening is asking — and
            // the aisle had no way to ask it.
            'open_now' => ['nullable', 'boolean'],
            'free_delivery' => ['nullable', 'boolean'],
            'sort' => ['nullable', 'string', 'in:name,price_asc,price_desc,newest,discount,rating'],
        ]) + ['sort' => $request->query('sort', 'name')];
    }

    /**
     * The one query the listing and every facet count are built from.
     *
     * Shared rather than written twice, because a facet that says "Lahore (12)"
     * over a list that shows nine is a bug nobody can explain — and two copies
     * of a filter chain is how that happens.
     *
     * `$except` drops a single axis, which is what a facet needs to count its
     * own alternatives.
     */
    /**
     * The shops that are open at this moment.
     *
     * Cached for the request because `browseQuery` is built several times per
     * response — once for the listing and once per facet — and each of those
     * would otherwise repeat the same scan and the same clock arithmetic.
     *
     * @var list<string>|null
     */
    private ?array $openShopIds = null;

    /** @return list<string> */
    private function openShopIds(): array
    {
        return $this->openShopIds ??= Tenant::query()
            ->marketplaceVisible()
            ->select(['id', 'business_hours', 'timezone'])
            ->get()
            ->filter(fn (Tenant $t) => $t->isOpenNow())
            ->pluck('id')
            ->all();
    }

    private function browseQuery(array $f, ?string $except = null): Builder
    {
        $on = fn (string $axis) => $except !== $axis && ($f[$axis] ?? null) !== null && ($f[$axis] ?? '') !== '';

        return Product::withoutTenancy()
            ->join('tenants', 'tenants.id', '=', 'products.tenant_id')
            ->where('products.is_active', true)
            ->where('products.visible_in_marketplace', true)
            // The same fence every other marketplace read goes through — a demo
            // shop's catalog must never appear beside a real one's.
            ->whereIn('products.tenant_id', Tenant::query()->marketplaceVisible()
                /**
                 * ── THE PIN IS PART OF THE CITY AXIS ─────────────────
                 *
                 * Dropped together when the CITY facet is being counted, and
                 * that is deliberate: a facet reading "Lahore (12)" exists so
                 * somebody can switch to Lahore, and counting those twelve
                 * against a Karachi pin would answer "Lahore (0)" for every
                 * city but the one they are already in.
                 *
                 * Every other facet keeps the fence, or the rail says 24 over
                 * a list of 6 — the bug this shared query was written to
                 * prevent.
                 */
                ->servesPin(
                    $except === 'city_id' || ! isset($f['lat']) ? null : (float) $f['lat'],
                    $except === 'city_id' || ! isset($f['lng']) ? null : (float) $f['lng'],
                    $except === 'city_id' ? null : ($f['city_id'] ?? null),
                )
                ->select('id'))
            ->select('products.*')
            ->selectSub(
                fn ($q) => $q->from('reviews')
                    ->selectRaw('AVG(rating)')
                    ->whereColumn('reviews.tenant_id', 'products.tenant_id')
                    ->where('reviews.is_published', true),
                'shop_rating',
            )
            // PRESENT-BUT-EMPTY IS A REAL ANSWER for this one axis, and the
            // only one where it is. `?ids=` means "none of them" — a saved
            // list somebody has just emptied — while every other filter treats
            // an empty string as "not asked". Sharing the generic test would
            // fill that page with the entire aisle.
            ->when($except !== 'ids' && array_key_exists('ids', $f), function ($q) use ($f): void {
                $ids = array_slice(array_filter(array_map('trim', explode(',', (string) $f['ids']))), 0, 60);
                // An EMPTY set is not "no filter" — it is "none of them", and
                // answering it with the whole aisle would fill a saved list
                // somebody had just emptied.
                $q->whereIn('products.id', $ids === [] ? [''] : $ids);
            })
            ->when($on('q'), fn ($q) => $q->where(fn ($w) => $w
                ->where('products.name', 'like', "%{$f['q']}%")
                ->orWhere('products.brand', 'like', "%{$f['q']}%")
                ->orWhere('products.generic_name', 'like', "%{$f['q']}%")
                ->orWhere('products.description', 'like', "%{$f['q']}%")
                ->orWhere('tenants.business_name', 'like', "%{$f['q']}%")))
            ->when($on('city_id'), fn ($q) => $q->where('tenants.city_id', $f['city_id']))
            // The aisle's own filter, same rule — see the note on the shop
            // list above. A shopper narrowing to Grocery there was hitting the
            // identical exact-match.
            ->when(
                $on('business_type'),
                fn ($q) => $q->whereIn('tenants.business_type', BusinessTypes::codesFor($f['business_type'])),
            )
            ->when($on('shop_slug'), fn ($q) => $q->where('tenants.slug', $f['shop_slug']))
            ->when($on('item_type'), fn ($q) => $q->where('products.item_type', $f['item_type']))
            ->when($on('category'), fn ($q) => $q->whereExists(fn ($e) => $e->from('categories')
                ->whereColumn('categories.id', 'products.category_id')
                ->where('categories.name', $f['category'])))
            ->when($on('size'), fn ($q) => $q->whereExists(fn ($e) => $e->from('product_variants')
                ->whereColumn('product_variants.product_id', 'products.id')
                ->whereNull('product_variants.deleted_at')
                ->where('product_variants.is_active', true)
                ->where('product_variants.name', $f['size'])))
            // CAST, and not because the column needs it — because the BINDING
            // does. A PHP float binds as PDO::PARAM_STR, and SQLite orders every
            // number BELOW every string, so `2400 <= '500'` is true and a
            // "under Rs 500" filter returned the whole aisle. MySQL coerces and
            // hides it, so this only ever fails where the tests run.
            ->when($except !== 'price' && ($f['min_price'] ?? null) !== null,
                fn ($q) => $q->whereRaw(self::SELLING_PRICE.' >= CAST(? AS DECIMAL(14,2))', [(float) $f['min_price']]))
            ->when($except !== 'price' && ($f['max_price'] ?? null) !== null,
                fn ($q) => $q->whereRaw(self::SELLING_PRICE.' <= CAST(? AS DECIMAL(14,2))', [(float) $f['max_price']]))
            /**
             * FREE DELIVERY — pure SQL, because the fee is a column.
             *
             * Zero AND delivering. A shop that only does pickup also has a fee
             * of zero, and offering it under "free delivery" is the app
             * inventing a promise the shop never made — the same trap
             * `shopFacts` names on the customer side.
             */
            ->when($except !== 'free_delivery' && ! empty($f['free_delivery']), fn ($q) => $q
                ->where('tenants.delivery_fee', '<=', 0)
                ->whereJsonContains('tenants.features->delivery', true))
            /**
             * OPEN NOW — resolved in PHP, and the cost is stated.
             *
             * `isOpenNow()` reads a JSON schedule in each shop's OWN timezone
             * and handles a closing time past midnight. Reimplementing that in
             * SQL, twice, for MySQL and sqlite, to save one query is a trade
             * nobody should take: it would be the second copy of an
             * opening-hours rule, and the two would disagree on the night one
             * of them was wrong.
             *
             * So the open shops are resolved first and matched by id. That is
             * one lightweight query over marketplace-visible tenants — hundreds
             * in a city, not millions — and if this marketplace ever reaches a
             * size where that is the wrong shape, the fix is a materialised
             * `is_open_now` column, not a hand-written SQL clock.
             */
            ->when($except !== 'open_now' && ! empty($f['open_now']), fn ($q) => $q
                ->whereIn('products.tenant_id', $this->openShopIds()))
            ->when($except !== 'on_sale' && ! empty($f['on_sale']), fn ($q) => $q
                ->whereNotNull('products.discount_price')
                ->whereColumn('products.discount_price', '<', 'products.price'))
            // A scalar subquery rather than EXISTS + HAVING: an aggregate needs
            // a GROUP BY to hang off, and SQLite says so out loud ("HAVING
            // clause on a non-aggregate query") while MySQL would quietly
            // answer something. A shop with no reviews reads 0 and is filtered
            // out, which is the honest answer to "4 stars and up".
            ->when($except !== 'rating_min' && ($f['rating_min'] ?? null) !== null, fn ($q) => $q
                ->whereRaw(
                    'COALESCE((SELECT AVG(rating) FROM reviews WHERE reviews.tenant_id = products.tenant_id'
                    .' AND reviews.is_published = ?), 0) >= CAST(? AS DECIMAL(4,2))',
                    [true, (float) $f['rating_min']],
                ))
            // "Available" means a customer can actually put it in a basket, so
            // it is BOTH questions: is there stock, and has the counter turned
            // it off tonight. Answering only the first offers a basket that is
            // refused at checkout, which is where the 86 button came from.
            ->when($except !== 'in_stock' && ! empty($f['in_stock']), fn ($q) => $q
                ->where(fn ($w) => $w
                    ->where('products.track_inventory', false)
                    ->orWhere('products.stock_quantity', '>', 0)
                    ->orWhereExists(fn ($e) => $e->from('product_variants')
                        ->whereColumn('product_variants.product_id', 'products.id')
                        ->whereNull('product_variants.deleted_at')
                        ->where('product_variants.is_active', true)
                        ->where('product_variants.stock_quantity', '>', 0)))
                ->whereNotExists(fn ($e) => $e->from('branch_sold_out')
                    ->join('branches', 'branches.id', '=', 'branch_sold_out.branch_id')
                    ->whereColumn('branch_sold_out.product_id', 'products.id')
                    ->whereNull('branch_sold_out.variant_id')
                    ->where('branches.is_default', true)));
    }

    /**
     * A shop's public catalog — active, marketplace-visible items only.
     */
    public function products(Request $request, string $slug): JsonResponse
    {
        $tenant = Tenant::query()
            ->marketplaceVisible()
            ->where('slug', $slug)
            ->firstOrFail();

        $products = Product::withoutTenancy()
            ->where('tenant_id', $tenant->id)
            ->where('is_active', true)
            ->where('visible_in_marketplace', true)
            ->with([
                'category:id,name', 'images',
                'variants' => fn ($q) => $q->where('is_active', true),
                'modifierGroups' => fn ($q) => $q->with(['options' => fn ($o) => $o->where('is_active', true)]),
            ])
            ->when($request->query('search'), fn ($q, $s) => $q->where(fn ($w) => $w
                ->where('name', 'like', "%{$s}%")
                ->orWhere('brand', 'like', "%{$s}%")
                ->orWhere('generic_name', 'like', "%{$s}%")))
            ->when($request->query('category_id'), fn ($q, $id) => $q->whereIn('category_id', Category::selfAndBelow((string) $id, $tenant->id)))
            ->when($request->query('type'), fn ($q, $type) => $q->where('type', $type))
            /**
             * BY CATEGORY, THEN BY NAME.
             *
             * The app draws this menu as sections a customer can jump between
             * — Pizza, Burgers, Starters, Drinks — which only works if a
             * category's items are CONTIGUOUS. Ordered by name alone they
             * interleave, and a menu of four sections becomes forty.
             *
             * Uncategorised items sort last rather than first: a shop that has
             * filed most of its menu and not all of it should not open on the
             * part it has not got round to. `category_id IS NULL` is 0/1 in
             * both MySQL and sqlite, so this needs no driver split.
             */
            ->orderByRaw('category_id IS NULL')
            // A correlated SUBQUERY, not a join. `categories` carries a
            // `tenant_id` too, so joining it makes every existing `where` on
            // this builder ambiguous — including the tenant fence, which is
            // the one clause on the query that must never become uncertain.
            ->orderBy(Category::query()
                ->select('name')
                ->whereColumn('categories.id', 'products.category_id'))
            ->orderBy('name')
            ->stably()->paginate(min((int) $request->query('per_page', 20), 100))
            ->through(fn (Product $p) => $this->publicProduct($p, $tenant->timezone));

        return ApiResponse::paginated($products);
    }

    /**
     * Universal search — one box handles anything typed. Returns grouped
     * results: products (with their shop), shops, and category names.
     * Ranking: exact name > prefix > contains > brand/category match,
     * then rating/popularity. Response shape is engine-agnostic so a
     * search service (Meilisearch) can replace the SQL later untouched.
     */
    public function search(Request $request): JsonResponse
    {
        $data = $request->validate([
            'q' => ['required', 'string', 'min:2', 'max:80'],
            'lat' => ['nullable', 'numeric', 'between:-90,90'],
            'lng' => ['nullable', 'numeric', 'between:-180,180'],
            'city_id' => ['nullable', 'uuid'],
        ]);

        $q = trim($data['q']);
        $like = '%'.str_replace(['%', '_'], ['\%', '\_'], $q).'%';
        $prefix = str_replace(['%', '_'], ['\%', '\_'], $q).'%';
        $near = isset($data['lat'], $data['lng']);

        $visibleTenantIds = Tenant::query()->marketplaceVisible()
            ->when($data['city_id'] ?? null, fn ($qq, $id) => $qq->where('city_id', $id))
            ->pluck('id');

        // ── Products across every visible shop ──────────────────────
        $products = Product::withoutTenancy()
            ->whereIn('tenant_id', $visibleTenantIds)
            ->where('is_active', true)
            ->where('visible_in_marketplace', true)
            ->where(function ($w) use ($like): void {
                $w->where('name', 'like', $like)
                    ->orWhere('brand', 'like', $like)
                    ->orWhere('generic_name', 'like', $like)
                    ->orWhere('description', 'like', $like);
            })
            ->selectRaw(
                'products.*, (CASE
                    WHEN name = ? THEN 100
                    WHEN name LIKE ? THEN 60
                    WHEN name LIKE ? THEN 30
                    WHEN brand LIKE ? THEN 20
                    WHEN generic_name LIKE ? THEN 20
                    ELSE 10 END) as relevance',
                [$q, $prefix, $like, $like, $like],
            )
            ->with('images')
            ->orderByDesc('relevance')
            ->orderBy('name')
            ->limit(20)
            ->get();

        $shopsById = Tenant::query()->whereIn('id', $products->pluck('tenant_id')->unique())
            ->get(['id', 'slug', 'business_name', 'business_type', 'latitude', 'longitude', 'settings'])
            ->keyBy('id');

        $productResults = $products->map(function (Product $p) use ($shopsById, $near, $data) {
            $shop = $shopsById[$p->tenant_id] ?? null;

            return [
                'id' => $p->id,
                'name' => $p->name,
                'brand' => $p->brand,
                'price' => $p->sellingPrice(),
                'original_price' => $p->sellingPrice() < (float) $p->price ? (float) $p->price : null,
                'image' => $p->images->first()?->url,
                // With its currency: the price beside it is in this shop's money.
                'shop' => $shop === null ? null : [...$shop->only(['slug', 'business_name', 'business_type']), 'currency' => Currencies::describe($shop->currency())],
                'distance_km' => $near && $shop?->latitude !== null && $shop?->longitude !== null
                    ? Geo::distanceKm((float) $data['lat'], (float) $data['lng'], (float) $shop->latitude, (float) $shop->longitude)
                    : null,
            ];
        })->values();

        // ── Shops ────────────────────────────────────────────────────
        $shopQuery = Tenant::query()->marketplaceVisible()
            ->when($data['city_id'] ?? null, fn ($qq, $id) => $qq->where('city_id', $id))
            ->with('city:id,name')
            ->withAvg(['reviews as rating_avg' => fn ($r) => $r->where('is_published', true)], 'rating')
            ->withCount(['reviews as reviews_count' => fn ($r) => $r->where('is_published', true)])
            ->where(function ($w) use ($like): void {
                $w->where('business_name', 'like', $like)
                    ->orWhere('business_category', 'like', $like)
                    ->orWhere('business_type', 'like', $like);
            });

        if ($near) {
            $expr = Geo::sqlDistanceKm((float) $data['lat'], (float) $data['lng']);
            $shopQuery->selectRaw("tenants.*, CASE WHEN latitude IS NULL OR longitude IS NULL THEN NULL ELSE {$expr} END as distance_km")
                ->orderByRaw('distance_km IS NULL, distance_km');
        } else {
            $shopQuery->orderByDesc('rating_avg');
        }

        $shopResults = $shopQuery->limit(10)->get()
            ->map(fn (Tenant $t) => $this->publicShop($t) + [
                'distance_km' => isset($t->distance_km) && $t->distance_km !== null ? round((float) $t->distance_km, 2) : null,
            ])->values();

        // ── Category names (with how many shops use them) ────────────
        $categories = Category::withoutTenancy()
            ->whereIn('tenant_id', $visibleTenantIds)
            ->where('is_active', true)
            ->where('name', 'like', $like)
            ->selectRaw('MIN(id) as id, name, COUNT(DISTINCT tenant_id) as shops_count')
            ->groupBy('name')
            ->orderByDesc('shops_count')
            ->limit(8)
            ->get()
            ->map(fn ($c) => ['name' => $c->name, 'shops_count' => (int) $c->shops_count]);

        return ApiResponse::ok([
            'query' => $q,
            'products' => $productResults,
            'shops' => $shopResults,
            'categories' => $categories,
        ]);
    }

    /**
     * DOES THE PLATFORM SERVE THIS PIN?
     *
     * The app asks when a location is chosen, so a customer outside every
     * zone the admin drew is told so on the home screen — "we're not in your
     * area yet" — instead of meeting it at checkout. With no zone drawn the
     * answer is yes everywhere.
     */
    public function serviceArea(Request $request): JsonResponse
    {
        $data = $request->validate([
            'lat' => ['required', 'numeric', 'between:-90,90'],
            'lng' => ['required', 'numeric', 'between:-180,180'],
            'city_id' => ['sometimes', 'nullable', 'uuid'],
        ]);
        [$lat, $lng] = [(float) $data['lat'], (float) $data['lng']];

        // Whose zones answer: the city the app already resolved for this pin,
        // else the nearest city with a centre. Unknown → every zone (strict).
        $cityId = $data['city_id'] ?? City::query()
            ->where('is_active', true)->whereNotNull('latitude')->whereNotNull('longitude')
            ->orderByRaw(Geo::sqlDistanceKm($lat, $lng))
            ->value('id');

        // Inside ANY city's zone is served — a pin over a city border is
        // still somewhere the platform delivers.
        $zone = ServiceZones::zoneAt($lat, $lng, $cityId) ?? ServiceZones::zoneAt($lat, $lng);

        return ApiResponse::ok([
            'zones_drawn' => ServiceZones::anyActive($cityId),
            'served' => $zone !== null || ServiceZones::serves($lat, $lng, $cityId),
            'zone' => $zone !== null ? ['name' => $zone['name']] : null,
        ]);
    }

    /**
     * The mobile home screen in ONE round trip: banners, nearby shops,
     * top-rated shops, and business-type chips with live counts.
     */
    public function home(Request $request): JsonResponse
    {
        $data = $request->validate([
            'lat' => ['nullable', 'numeric', 'between:-90,90'],
            'lng' => ['nullable', 'numeric', 'between:-180,180'],
            'city_id' => ['nullable', 'uuid'],
        ]);
        $near = isset($data['lat'], $data['lng']);

        /*
         * TWO PLACES, NEVER BOTH. A `home_top` banner heads the page in its
         * own colour and is shown nowhere else ("agr wo checked ho to wo sirf
         * top py show ho"); a `home` banner is the strip further down.
         */
        $live = Banner::query()->live()
            ->whereIn('placement', ['home', 'home_top'])
            ->with('advertiser:id,slug')
            ->orderBy('sort_order')
            ->get()
            ->each->increment('impression_count');
        $banners = $live->where('placement', 'home')->values()->map(fn (Banner $b) => $b->forApp());
        $hero = $live->where('placement', 'home_top')->values()->map(fn (Banner $b) => $b->forApp());

        /**
         * WHICH SHOPS THIS SHOPPER MAY SEE — the fence, and nothing else.
         *
         * Split out from `$base()` because two different queries need the same
         * fence and only one of them can carry a subselect. See the comment on
         * `$base` immediately below, which is where that went wrong.
         */
        $visible = fn () => Tenant::query()->marketplaceVisible()->servesPin(
            isset($data['lat']) ? (float) $data['lat'] : null,
            isset($data['lng']) ? (float) $data['lng'] : null,
            $data['city_id'] ?? null,
        );

        /**
         * …and what a CARD needs on top of it.
         *
         * Every section of the home screen — nearby, top rated, and the shops
         * behind the deals — is built from this.
         *
         * `withAvg` and `withCount` each append a SUBSELECT to the select list.
         * That is exactly right for a list of cards and fatal for a GROUP BY:
         * MySQL under `only_full_group_by` refuses a query that groups while
         * selecting an unaggregated subselect, and SQLite allows it. So a
         * grouped count built on this passed every test and answered 500 on the
         * first real request — which is the SECOND time that has happened in
         * this file, and the first is written up forty lines further down.
         *
         * Anything that GROUPS uses `$visible()`.
         */
        $base = fn () => $visible()
            ->with('city:id,name')
            ->withAvg(['reviews as rating_avg' => fn ($r) => $r->where('is_published', true)], 'rating')
            ->withCount(['reviews as reviews_count' => fn ($r) => $r->where('is_published', true)]);

        $serialize = fn ($shops) => $shops->map(fn (Tenant $t) => $this->publicShop($t) + [
            'distance_km' => isset($t->distance_km) && $t->distance_km !== null ? round((float) $t->distance_km, 2) : null,
            'delivers_to_me' => $t->deliversTo(
                isset($data['lat']) ? (float) $data['lat'] : null,
                isset($data['lng']) ? (float) $data['lng'] : null,
            ),
        ])->values();

        $nearby = $base();
        if ($near) {
            $expr = Geo::sqlDistanceKm((float) $data['lat'], (float) $data['lng']);
            $nearby->selectRaw("tenants.*, CASE WHEN latitude IS NULL OR longitude IS NULL THEN NULL ELSE {$expr} END as distance_km")
                ->orderByRaw('distance_km IS NULL, distance_km');
        } else {
            $nearby->orderBy('business_name');
        }

        $topRated = $base()
            ->whereHas('reviews', fn ($r) => $r->where('is_published', true))
            ->orderByDesc('rating_avg')
            ->orderByDesc('reviews_count')
            ->limit(8)
            ->get();

        /**
         * THE LABEL COMES FROM HERE, not from the phone.
         *
         * The app was building its own by capitalising the CODE — so a mart
         * showed as "Mart" and a forecourt as "Petroleum", while this codebase
         * has called them "Mart & Grocery" and "Petroleum & Energy" since the
         * types existed. Two names for one thing, and the wrong one on the
         * screen everybody opens first.
         *
         * A label map in the app would be a second copy that drifts the first
         * time a type is renamed and nothing fails. One line here instead.
         */
        /**
         * COUNTED THROUGH THE SAME FENCE THE LIST USES.
         *
         * This counted every visible shop in the city and the tile it feeds
         * navigates to `/marketplace/shops`, which fences by `servesPin` — the
         * city AND each shop's own delivery radius. So a tile read "Mart &
         * Grocery 4" and opened a list of 2, and the two numbers were both
         * right about different questions.
         *
         * A count beside a link has to be a count of what the link opens.
         * `$base()` is the same closure the nearby list is built from, so there
         * is now one answer rather than two.
         */
        $counts = [];
        // `$visible()`, NOT `$base()` — see the note on both. A card's rating
        // subselect in a grouped query is a 500 on MySQL and silence on SQLite.
        $rows = $visible()
            ->select(DB::raw('tenants.business_type, COUNT(*) as shops_count'))
            ->groupBy('tenants.business_type')
            ->get();

        foreach ($rows as $row) {
            /**
             * FOLDED TO THE PRIMARY CODE, which this did not do.
             *
             * `grocery` and `mart` are one trade with two spellings — the
             * second is a legacy code kept so old rows still resolve. Grouping
             * on the raw column drew them as TWO tiles, both saying a version
             * of "Mart", with the shops split between them. The categories
             * page has folded them since it was written; the home screen, which
             * is the one everybody opens first, did not.
             */
            $primary = BusinessTypes::primary((string) $row->business_type);
            $counts[$primary] = ($counts[$primary] ?? 0) + (int) $row->shops_count;
        }

        /**
         * EVERY TRADE, not only the ones that happen to have a shop here.
         *
         * This returned exactly the trades with shops in this city, so the home
         * screen's tile grid was a different size in every city — eight tiles
         * in Lahore, four in a town with two shops, and a ragged half-row in
         * between. The count of tiles is a LAYOUT decision and it was being
         * made by whatever the data happened to be.
         *
         * Same gate as `categories()` so the two agree: a trade belongs if it
         * SELLS something, or if it already has shops. Not `features.marketplace`
         * — pharmacy defaults that to false and is one of the three trades this
         * product makes its daily money in.
         *
         * Ordered by shops_count so the ones worth opening come first; the
         * empty ones tail off the end, carrying an honest zero the app can draw
         * differently.
         */
        $types = collect(BusinessTypes::all())
            ->filter(fn (array $t, string $code) => ($t['available'] ?? false)
                && (($t['features']['products'] ?? false)
                    || ($t['features']['services'] ?? false)
                    || ($counts[$code] ?? 0) > 0))
            ->map(fn (array $t, string $code) => [
                'type' => $code,
                // Falls back to the code rather than to null: a tile with no
                // words on it is worse than a tile with a rough one, and a
                // shop created before a type was named would give exactly that.
                'label' => $t['label'] ?? ucfirst($code),
                'shops_count' => $counts[$code] ?? 0,
            ])
            ->sortBy(fn (array $t) => [-$t['shops_count'], $t['label']])
            ->values();

        // Deals: discounted products across visible shops — the "% off" carousel.
        $visibleIds = Tenant::query()->marketplaceVisible()
            ->when($data['city_id'] ?? null, fn ($q, $id) => $q->where('city_id', $id))
            ->pluck('id');
        $dealShops = Tenant::query()->whereIn('id', $visibleIds)
            ->get(['id', 'slug', 'business_name', 'business_type', 'latitude', 'longitude', 'settings'])
            ->keyBy('id');
        $deals = Product::withoutTenancy()
            ->whereIn('tenant_id', $visibleIds)
            ->where('is_active', true)
            ->where('visible_in_marketplace', true)
            ->whereNotNull('discount_price')
            ->whereColumn('discount_price', '<', 'price')
            ->with('images')
            ->orderByRaw('(price - discount_price) / price DESC') // deepest cut first
            ->limit(12)
            ->get()
            ->map(function (Product $p) use ($dealShops, $near, $data) {
                $shop = $dealShops[$p->tenant_id] ?? null;

                return [
                    'id' => $p->id,
                    'name' => $p->name,
                    'price' => $p->sellingPrice(),
                    'original_price' => (float) $p->price,
                    'percent_off' => (int) round((1 - $p->sellingPrice() / (float) $p->price) * 100),
                    'image' => $p->images->first()?->url,
                    // With its currency: the price beside it is in this shop's money.
                    'shop' => $shop === null ? null : [...$shop->only(['slug', 'business_name', 'business_type']), 'currency' => Currencies::describe($shop->currency())],
                    'distance_km' => $near && $shop?->latitude !== null && $shop?->longitude !== null
                        ? Geo::distanceKm((float) $data['lat'], (float) $data['lng'], (float) $shop->latitude, (float) $shop->longitude)
                        : null,
                ];
            })
            ->values();

        $nearbyShops = $nearby->limit(12)->get();

        /*
         * FEATURED — the paid row, first on the home screen. Only shops this
         * customer could order from anyway (same visibility and pin rules as
         * every other row), in the order the admin ranked them, then nearest.
         */
        $featured = $base()->featuredNow()->orderBy('tenants.featured_rank');
        if ($near) {
            $expr = Geo::sqlDistanceKm((float) $data['lat'], (float) $data['lng']);
            $featured->selectRaw("tenants.*, CASE WHEN latitude IS NULL OR longitude IS NULL THEN NULL ELSE {$expr} END as distance_km")
                ->orderByRaw('distance_km IS NULL, distance_km');
        }
        $featuredShops = $featured->limit(10)->get();

        return ApiResponse::ok([
            'featured' => $this->withPreviews($serialize($featuredShops), $featuredShops),
            'banners' => $banners,
            'hero' => $hero,
            // The platform's pause for this shopper's city, said on the home
            // screen before they fill a basket. Null = ordering as normal.
            'pause' => PlatformPause::said($data['city_id'] ?? null),
            'nearby' => $this->withPreviews($serialize($nearbyShops), $nearbyShops),
            'top_rated' => $serialize($topRated),
            'deals' => $deals,
            'business_types' => $types,
        ]);
    }

    /**
     * EVERY KIND OF SHOP THE PLATFORM SELLS, ON ONE PAGE.
     *
     * ── Why this is not `home`'s list ────────────────────────────────
     *
     * `home` returns the trades that HAVE shops, ordered by how many, because
     * four tiles on a home screen should be four tiles worth tapping. That
     * makes it the wrong list for a categories page twice over: it is silent
     * about a trade nobody has joined yet, and it stops at the trade — so a
     * marketplace that supports Garments, Electronics and Grocery showed a
     * shopper "Retail Store" and "Mart & Grocery" and no way to ask for
     * garments.
     *
     * This returns all of it: every selectable trade, and inside each one the
     * `business_category` values a shop actually picks at setup, each with the
     * number of visible shops in it.
     *
     * ── A count is the whole point ───────────────────────────────────
     *
     * A category row without one is a coin toss — a shopper taps Footwear and
     * gets an empty list, which is the "offered but not doable" shape this
     * codebase keeps finding. Zero is RETURNED rather than dropped, because
     * the caller is the only side that knows whether it is drawing a shopping
     * list (hide the empties) or the platform's full breadth (show them, not
     * tappable). Dropping them here would take that choice away.
     *
     * ── One query ────────────────────────────────────────────────────
     *
     * Grouped by both columns at once, so the trade totals and the category
     * totals come from the same read and cannot disagree. Legacy codes are
     * folded into the trade they were absorbed into (`primary`), which is why
     * a shop still typed `grocery` counts towards Mart & Grocery instead of
     * vanishing from a page whose whole job is to account for every shop.
     */
    public function categories(Request $request): JsonResponse
    {
        // `uuid`, and the same rule every other marketplace endpoint uses —
        // cities are keyed by UUID, so `integer` here 422'd every real
        // request while the tests that only ever called it without a city
        // stayed green.
        $data = $request->validate([
            'city_id' => ['nullable', 'uuid'],
        ]);

        $rows = Tenant::query()
            ->marketplaceVisible()
            ->when($data['city_id'] ?? null, fn ($q, $id) => $q->where('city_id', $id))
            ->selectRaw('business_type, business_category, COUNT(*) as shops_count')
            ->groupBy('business_type', 'business_category')
            ->get();

        /** @var array<string, int> $perType */
        $perType = [];
        /** @var array<string, array<string, int>> $perCategory */
        $perCategory = [];

        foreach ($rows as $row) {
            $primary = BusinessTypes::primary((string) $row->business_type);
            $count = (int) $row->shops_count;
            $perType[$primary] = ($perType[$primary] ?? 0) + $count;

            $category = (string) ($row->business_category ?? '');

            if ($category !== '') {
                $perCategory[$primary][$category] = ($perCategory[$primary][$category] ?? 0) + $count;
            }
        }

        $types = collect(BusinessTypes::all())
            /**
             * A trade belongs here if it SELLS something, or if it already has
             * shops.
             *
             * NOT `features.marketplace`, which is the obvious gate and the
             * wrong one: **Pharmacy defaults it to false** — a chemist takes
             * phone orders and delivers while listing nothing online — and
             * pharmacy is one of the three trades this product makes its daily
             * money in. Gating on it would have dropped Pharmacy & Medical
             * from the categories page in every city that had no chemist
             * listed yet, which is the opposite of what the page is for.
             *
             * `products || services` excludes exactly one trade: Finance
             * Manager, which keeps books and has no catalog, no till and
             * nothing to browse. The `$perType` clause is the escape hatch —
             * a proposal is not a grant, and a page that accounts for every
             * visible shop cannot hide the row those shops are counted in.
             */
            ->filter(fn (array $t, string $code) => ($t['available'] ?? false)
                && (($t['features']['products'] ?? false)
                    || ($t['features']['services'] ?? false)
                    || ($perType[$code] ?? 0) > 0))
            ->map(function (array $t, string $code) use ($perType, $perCategory): array {
                $counts = $perCategory[$code] ?? [];

                return [
                    'type' => $code,
                    'label' => $t['label'],
                    'shops_count' => $perType[$code] ?? 0,
                    'categories' => collect(BusinessTypes::categoriesFor($code))
                        ->map(fn (array $cat) => [
                            'value' => $cat['value'],
                            'label' => $cat['label'],
                            'shops_count' => (int) ($counts[$cat['value']] ?? 0),
                        ])
                        ->values()
                        ->all(),
                ];
            })
            /**
             * Busiest trade first, then alphabetical — never insertion order.
             * `all()` is written in the order the types were invented, so
             * without this a shopper's list would open on whatever happened to
             * be added first and the trade with forty shops could sit ninth.
             */
            ->sortBy(fn (array $t) => [-$t['shops_count'], $t['label']])
            ->values();

        return ApiResponse::ok(['business_types' => $types]);
    }

    /**
     * A FEW OF EACH SHOP'S ITEMS, ON THE SHOP'S OWN CARD.
     *
     * A row of shop names is a directory. A card that shows three of the things
     * the shop actually sells is a reason to tap it — and it is how somebody
     * decides between two burger places without opening either.
     *
     * ── One query for all of them ────────────────────────────────────
     *
     * Not one per shop. Twelve shops on a home screen is twelve round trips
     * that each look cheap, and the home feed is the single most requested
     * endpoint in the product. So this fetches for every shop at once and
     * groups in PHP, capped so a shop with four thousand items cannot drag the
     * whole page down.
     *
     * ── Discounted first ─────────────────────────────────────────────
     *
     * Given five slots, the five worth showing are the ones with a price cut on
     * them. A shop with nothing on offer falls back to its newest, which is the
     * next most useful thing a card can say about a shop.
     *
     * @param  Collection<int, array<string, mixed>>  $serialized
     * @param  Collection<int, Tenant>  $shops
     */
    private function withPreviews($serialized, $shops)
    {
        /**
         * HOW MANY THINGS A SHOP CARD SHOWS.
         *
         * Five, and the ceiling is what matters rather than the number. The
         * strip scrolls sideways, so a sixth costs nothing in height — which
         * is exactly why it needs a limit written down: with no ceiling this
         * quietly becomes "everything the shop sells", and the home feed is
         * the most requested endpoint in the product.
         *
         * Two would be too few to say what a shop IS. Beyond five, nobody
         * scrolls a strip on a card they have not decided to open yet — that
         * is what opening the shop is for, and the last tile in the strip is
         * the way to do it.
         */
        $perShop = 5;

        $ids = $shops->pluck('id');
        if ($ids->isEmpty()) {
            return $serialized;
        }

        $bySlug = $shops->keyBy('id');

        /*
         * FIVE EACH, counted per shop — not one ceiling shared by the page.
         *
         * This took `shops × 15` rows across ALL the shops, newest first, and
         * trusted that to be "enough that every shop is represented". It was
         * not: one shop that had just loaded sixty items took every row, and
         * the other cards on the page came back with an empty strip — the
         * busiest catalogue blanking its neighbours. Numbered inside each
         * shop, every card gets its own five whatever its neighbour did.
         */
        $ranked = Product::withoutTenancy()
            ->select('products.*')
            /*
             * WHICH FIVE — the ones that sell the shop. "Food items b to show
             * hon": a karahi house's card showed a soft drink, a margarita and
             * a naan (its newest rows) and not one karahi. Now: an item with a
             * photograph first (a letter tile sells nothing), then one on
             * offer, then the dearer ones — a shop's mains cost more than its
             * sides and drinks, so price stands in for "the signature dish"
             * without counting sales on the busiest endpoint — then newest.
             */
            ->selectRaw('ROW_NUMBER() OVER (PARTITION BY products.tenant_id ORDER BY '
                .'CASE WHEN EXISTS (SELECT 1 FROM product_images pi WHERE pi.product_id = products.id) THEN 0 ELSE 1 END, '
                .'products.discount_price IS NULL, products.price DESC, products.created_at DESC, products.id DESC) AS preview_rank')
            ->whereIn('tenant_id', $ids)
            ->where('is_active', true)
            ->where('visible_in_marketplace', true);

        $products = Product::withoutTenancy()
            ->fromSub($ranked, 'products')
            ->where('preview_rank', '<=', $perShop)
            ->with('images')
            ->orderBy('preview_rank')
            ->get()
            ->groupBy('tenant_id');

        return $serialized->map(function (array $shop) use ($products, $bySlug, $perShop) {
            $tenantId = $bySlug->firstWhere('slug', $shop['slug'])?->id;

            $shop['preview_products'] = collect($products[$tenantId] ?? [])
                ->take($perShop)
                ->map(fn (Product $p) => [
                    'id' => $p->id,
                    'name' => $p->name,
                    'price' => $p->sellingPrice(),
                    // Only when there IS a cut — a strike-through against the
                    // same number is a discount badge that lies.
                    'original_price' => $p->sellingPrice() < (float) $p->price ? (float) $p->price : null,
                    'image' => $p->images->first()?->url,
                ])
                ->values()
                ->all();

            return $shop;
        });
    }

    private function publicShop(Tenant $tenant, bool $detailed = false): array
    {
        $base = [
            'slug' => $tenant->slug,
            'business_name' => $tenant->business_name,
            'business_type' => $tenant->business_type,
            // A paid place on the home screen — the card says so ("Featured").
            'is_featured' => $tenant->isFeatured(),
            // The money this shop's prices are IN — its mark and how its
            // amounts are written. Every price a customer is shown belongs to
            // some shop, and was being written in rupees whichever it was.
            'currency' => Currencies::describe($tenant->currency()),
            'business_category' => $tenant->business_category,
            // What the key is called — the key is for filters, never for a reader.
            'business_category_label' => BusinessTypes::categoryLabel($tenant->business_type, $tenant->business_category),
            'city' => $tenant->city?->only(['id', 'name']),
            /**
             * A PATH THE APP CANNOT LOAD, and the URL it can.
             *
             * `logo_path` is a storage path — `logos/{id}/abc.png`. The phone
             * hands it straight to `<Image source={{ uri }}>`, which cannot
             * resolve a relative path, so every shop that had uploaded a logo
             * still showed the derived letter and looked like a shop that had
             * not. `TenantResource` has carried the absolute one for the panel
             * since it was written; the marketplace payload never gained it.
             *
             * Both are sent. `logo_path` stays because it is what the panel and
             * older builds read, and removing a field a shipped APK asks for
             * breaks the shops it was meant to fix.
             */
            'logo_path' => $tenant->logo_path,
            'logo_url' => $tenant->logo_path !== null
                ? Storage::disk('public')->url($tenant->logo_path)
                : null,
            /**
             * THE WIDE ONE, for the top of the shop page.
             *
             * On the CARD as well as the detail, because the card is where a
             * shopper decides — and a list where one shop has a photograph and
             * the rest have letters is a list that says which shop cared.
             */
            'cover_url' => $tenant->cover_path !== null
                ? Storage::disk('public')->url($tenant->cover_path)
                : null,
            'rating' => $tenant->rating_avg !== null ? round((float) $tenant->rating_avg, 1) : null,
            'reviews_count' => (int) ($tenant->reviews_count ?? 0),
            // On every card, so lists can grey-out closed shops.
            'is_open_now' => $tenant->isOpenNow(),
            // Closed BECAUSE the shop paused orders for a while — the card
            // says "Busy" rather than "Closed", which reads as shut for the day.
            'is_busy' => $tenant->ordersPausedUntil() !== null,

            // ── What a card needs to be DECIDABLE ──────────────────────
            //
            // These were detail-only, so a list of shops could show a name, a
            // rating and a distance and nothing about the two things anyone
            // actually chooses on: how long it takes and what it costs to
            // deliver. Every shop had to be opened to find out, and the one
            // that turned out to be an hour away and Rs 200 was found last.
            //
            // Free to add: `delivery_fee` is a column, and `setting()` reads
            // the settings JSON already loaded on the model — no query per
            // shop, no eager load to remember.
            // Whether it delivers AT ALL. Without this a fee of zero is two
            // different shops — one that delivers free, and one you have to
            // walk to — and a card reading the fee alone puts "Free delivery"
            // on the counter you have to visit.
            'delivers' => $tenant->deliveryEnabled(),
            'delivery_fee' => (float) $tenant->delivery_fee,
            'prep_time_minutes' => $tenant->setting('prep_time_minutes') !== null
                ? (int) $tenant->setting('prep_time_minutes')
                : null,
            'free_delivery_threshold' => $tenant->setting('free_delivery_threshold') !== null
                ? (float) $tenant->setting('free_delivery_threshold')
                : null,
        ];

        if ($detailed) {
            $base += [
                'address' => $tenant->address,
                // Contact number only for signed-in users — anonymous visitors
                // must register/login to contact the business.
                'phone' => auth('sanctum')->check() ? $tenant->phone : null,
                'phone_requires_login' => ! auth('sanctum')->check(),
                'latitude' => $tenant->latitude,
                'longitude' => $tenant->longitude,
                'business_hours' => $tenant->business_hours,
                'is_open_now' => $tenant->isOpenNow(),
                'is_busy' => $tenant->ordersPausedUntil() !== null,
                'categories' => Category::withoutTenancy()
                    ->where('tenant_id', $tenant->id)
                    ->where('is_active', true)
                    ->whereNull('parent_id')
                    ->orderBy('sort_order')
                    ->get(['id', 'name'])
                    ->map(fn ($c) => $c->only(['id', 'name']))
                    ->all(),
                'features' => [
                    'delivery' => $tenant->featureEnabled('delivery'),
                    'reservations' => $tenant->featureEnabled('reservations'),
                    'services' => $tenant->featureEnabled('services'),
                ],
                // Order fulfillment config — clients only show what's supported.
                'fulfillment' => [
                    'pickup' => $tenant->pickupEnabled(),
                    'delivery' => $tenant->deliveryEnabled(),
                ],
                'delivery_radius_km' => $tenant->setting('delivery_radius_km') !== null ? (float) $tenant->setting('delivery_radius_km') : null,
                // The rules the order will be charged by — the same numbers
                // `OrderCharges::for` uses, read BEFORE ordering: the least a
                // delivery basket may be (the shop's own or the platform's),
                // what happens below it, the per-km part, the service and
                // rush fees.
                ...OrderCharges::terms($tenant),
                // Where to send a transfer — only to somebody signed in, as
                // the phone number is. Null = cash on delivery only.
                'transfer_details' => auth('sanctum')->check() && trim((string) $tenant->setting('transfer_details')) !== ''
                    ? (string) $tenant->setting('transfer_details')
                    : null,
                'takes_transfer' => trim((string) $tenant->setting('transfer_details')) !== '',
                // Rain or a strike: online orders paused by the platform here.
                'platform_pause' => PlatformPause::said($tenant->city_id),
                'accepts_orders' => $tenant->sellsOnline(),
                'service_area' => $tenant->setting('service_area'),
                'gallery' => GalleryImage::withoutTenancy()
                    ->where('tenant_id', $tenant->id)
                    ->orderBy('sort_order')
                    ->get()
                    ->map(fn ($g) => $g->url)
                    ->filter()
                    ->values()
                    ->all(),
            ];
        }

        return $base;
    }

    private function publicProduct(Product $product, ?string $timezone = null): array
    {
        return $this->publicProductAt($product, $this->defaultBranchOf($product->tenant_id), $timezone);
    }

    /**
     * The branch a shopfront answers from.
     *
     * Cached per tenant: a page of forty products must not ask forty times for
     * a row that cannot change while the page is being built.
     *
     * @var array<string, string|null>
     */
    private array $defaultBranch = [];

    /** @var array<string, bool> */
    private array $distributor = [];

    /**
     * A DISTRIBUTOR'S PRICE BREAKS ARE ITS DEALERS' TERMS.
     *
     * Wholesale #W1: "8,600 at ten, 8,450 at fifty" — the one number a
     * distributor guards from its own dealers — was readable here with no
     * login. Even a distributor that chooses to sell online shows the public
     * its shelf price; the breaks stay with the dealers. A shop of any other
     * trade keeps its "buy more, pay less" on show.
     */
    private function isDistributor(string $tenantId): bool
    {
        return $this->distributor[$tenantId] ??= BusinessTypes::primary(
            (string) Tenant::withoutGlobalScopes()->whereKey($tenantId)->value('business_type'),
        ) === 'wholesale';
    }

    private function defaultBranchOf(string $tenantId): ?string
    {
        return $this->defaultBranch[$tenantId] ??= Branch::withoutTenancy()
            ->where('tenant_id', $tenantId)
            ->where('is_default', true)
            ->value('id');
    }

    private function publicProductAt(Product $product, ?string $defaultBranchId, ?string $timezone = null): array
    {
        // Customers see availability, never counts or costs. A variant product
        // holds its stock on the variants, so roll them up — the parent
        // stock_quantity is orphaned and would otherwise mis-flag in/out.
        $inStock = ! $product->track_inventory || $product->effectiveStock() > 0;

        return [
            'id' => $product->id,
            'type' => $product->type,
            'name' => $product->name,
            'description' => $product->description,
            'price' => $product->sellingPrice(),
            // Original price when a sale price is active, so clients can show a strikethrough.
            'original_price' => $product->sellingPrice() < (float) $product->price ? (float) $product->price : null,
            'brand' => $product->brand,
            'generic_name' => $product->generic_name,
            'strength' => $product->strength,
            'dosage_form' => $product->dosage_form,
            'requires_prescription' => (bool) $product->requires_prescription,
            'unit' => $product->unit,
            'sold_by' => $product->sold_by,
            'price_tiers' => $this->isDistributor((string) $product->tenant_id) ? null : $product->price_tiers,
            'min_order_qty' => $product->min_order_qty !== null ? (float) $product->min_order_qty : null,
            'duration_minutes' => $product->duration_minutes,
            'category' => $product->category?->only(['id', 'name']),
            'images' => $product->images->map(fn ($i) => $i->url)->filter()->values()->all(),
            'in_stock' => $inStock,
            'available_now' => $product->isAvailableNow($timezone),
            // Off the menu tonight. Published rather than filtered out, for the
            // same reason the serving window is: the shop HAS this normally,
            // the customer wants to know it exists, and the flag is undone when
            // the next delivery lands. Without it the only way to find out is
            // to build a basket and be refused at checkout.
            // Off at the branch the order will actually come out of — the
            // shop's default one, because nothing on `orders` names a branch
            // and the stock is drawn from there. A chain's online shop is its
            // main branch's shop until an order can say which kitchen it is
            // for. See docs/decisions/shopos-one-branch-runs-out.md.
            'sold_out' => $product->isSoldOut($defaultBranchId),
            'available_from' => $product->available_from,
            'available_until' => $product->available_until,
            'variants' => $product->variants->map(fn ($v) => [
                'id' => $v->id,
                'name' => $v->name,
                // What the customer will be charged for it — the design's sale
                // reaches a size priced as the design. See Product::priceOfSize.
                'price' => $product->priceOfSize($v),
                // A dish whose stock is not counted is never "out" — the same
                // rule as the product's own `in_stock` above. Read as the count
                // alone, every size of an uncounted karahi said unavailable and
                // the app greyed out a dish the server would happily sell.
                'in_stock' => ! $product->track_inventory || $v->stock_quantity > 0,
            ])->all(),
            'modifier_groups' => $product->modifierGroups->map(fn ($g) => [
                'id' => $g->id,
                'name' => $g->name,
                'type' => $g->type,
                'min_select' => $g->min_select,
                'max_select' => $g->max_select,
                'options' => $g->options->map(fn ($o) => [
                    'id' => $o->id,
                    'name' => $o->name,
                    'price_delta' => $o->price_delta,
                    'is_default' => $o->is_default,
                ])->all(),
            ])->all(),
        ];
    }
}
