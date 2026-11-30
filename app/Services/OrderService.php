<?php

namespace App\Services;

use App\Actions\Restaurant\SendAnOrderToTheKitchen;
use App\Actions\Sale\CreateSaleAction;
use App\Enums\FulfillmentType;
use App\Enums\ItemType;
use App\Enums\OrderStatus;
use App\Enums\SaleChannel;
use App\Exceptions\DomainException;
use App\Exceptions\OrderQuoted;
use App\Models\Branch;
use App\Models\Customer;
use App\Models\Income;
use App\Models\Order;
use App\Models\Product;
use App\Models\ProductUnit;
use App\Models\ProductVariant;
use App\Models\Rider;
use App\Models\Sale;
use App\Models\StockMovement;
use App\Models\Tenant;
use App\Models\User;
use App\Support\BillTax;
use App\Support\BranchContext;
use App\Support\CatalogPlaces;
use App\Support\FulfillingBranch;
use App\Support\Geo;
use App\Support\ModifierResolver;
use App\Support\OrderCharges;
use App\Support\Permissions;
use App\Support\PlatformPause;
use App\Support\PlatformSettings;
use App\Support\ServiceZones;
use App\Support\ShopDay;
use App\Support\SoldOut;
use App\Support\TenantContext;
use App\Support\UnitCost;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;

/**
 * Online order lifecycle. Stock is held at PLACEMENT (decremented through the
 * audited InventoryService), released on cancel, and on completion converted
 * into a Sale — identical stock-safety guarantees to reservations & POS sales.
 *
 * Edge cases:
 *  - double-submit checkout       → idempotency_key replays the same order
 *  - oversell (two orders, last)  → row-locked stock decrement; the loser
 *                                    gets INSUFFICIENT_STOCK, whole order
 *                                    rolls back (no order, no number gap)
 *  - product removed mid-checkout → PRODUCT_UNAVAILABLE, rollback
 *  - illegal status jump          → ORDER_INVALID_TRANSITION
 *  - cancel after completion      → blocked; stock never double-restored
 */
class OrderService
{
    public function __construct(
        private readonly InventoryService $inventory,
        private readonly CreateSaleAction $createSale,
        private readonly NotificationService $notifications,
        private readonly TenantContext $context,
        private readonly BranchContext $branchContext,
        private readonly CommissionService $commission,
    ) {}

    /**
     * RUN THIS AS THE ORDER'S OWN SHOP.
     *
     * Completing an order writes a Sale, and `CreateSaleAction` takes the
     * tenant from the CONTEXT — which is right for the till and for the
     * panel, where the person pressing the button is standing in the shop.
     *
     * A rider is not. Their request resolves no tenant at all, so when a rider
     * closed a delivery from their phone the sale was built with a null tenant
     * id and threw. It never showed up in a test because a test reuses one
     * container across requests: the shop owner's `assign-rider` call a moment
     * earlier left its tenant behind, and the rider's call quietly borrowed it.
     * Clearing the context for non-tenant roles is what made it visible.
     *
     * So the shop is taken from the ORDER, which has always known it, and put
     * back afterwards — a shop's own request must not come out of this
     * pointing somewhere else.
     */
    private function asShopOf(Order $order, callable $work): mixed
    {
        return $this->asShop(
            $order->tenant_id,
            $work,
            // AT THE BRANCH THAT FILLED IT. `orders.branch_id` is recorded at
            // placement and never re-derived, so it is the only branch whose
            // shelves this order actually came off.
            //
            // `CreateSaleAction` decrements `BranchContext`, which for a rider
            // closing a delivery holds whatever the LAST request left there —
            // in a shared container, another shop's branch entirely. That is
            // the same bug as the hand adjustments that always hit Main and
            // the forecourt tanks that belonged to no branch: a write that
            // takes its branch from the ambient context rather than from the
            // thing being written.
            $order->branch_id,
        );
    }

    /**
     * The same, given the shop directly — placement has one before it has an
     * order.
     *
     * BOTH SIDES OR NEITHER, and that is the part that bit. Holding stock and
     * releasing it are one arithmetic in two halves: the hold ran on a customer
     * request with no tenant, so `branch_id` fell to whatever
     * `InventoryService` resolves without one, while completing ran as the shop
     * and resolved its real default branch. Two different branches, and the
     * second half found nothing to take. Wrapping only `complete()` made a
     * symmetric wrong into an asymmetric one, which is worse.
     */
    private function asShop(Tenant|string $shop, callable $work, ?string $branchId = null): mixed
    {
        $tenantId = $shop instanceof Tenant ? $shop->id : $shop;
        $before = $this->context->get();
        $beforeBranch = $this->branchContext->get();

        if ($before?->id !== $tenantId) {
            $resolved = $shop instanceof Tenant ? $shop : Tenant::query()->find($tenantId);
            if ($resolved !== null) {
                $this->context->set($resolved);
            }
        }

        // Named branch → use it. No branch named → make sure we are not
        // standing in the previous request's, which is worse than standing in
        // none: unset, the inventory path falls back to this tenant's Main.
        $this->branchContext->set(
            $branchId !== null ? Branch::withoutTenancy()->find($branchId) : null,
        );

        try {
            return $work();
        } finally {
            if ($before !== null) {
                $this->context->set($before);
            } else {
                $this->context->clear();
            }
            $this->branchContext->set($beforeBranch);
        }
    }

    /**
     * Place an order.
     *
     * Two doors into the same fulfilment chain. A CUSTOMER order arrives from
     * the marketplace and is checked against everything a stranger could get
     * wrong: is the shop online at all, is it open, is the address inside the
     * delivery radius, is the item published.
     *
     * A COUNTER order (`$staff` set) is a phone call or a WhatsApp message
     * taken by a person who is standing in the shop. Every one of those gates
     * is answered by the fact that they picked up:
     *
     *   ONLINE?    a pharmacy that delivers but sells nothing online has
     *              marketplace off. Refusing here would lock out precisely the
     *              shop that needs phone orders most — which is why riders
     *              were already gated on `delivery`, not marketplace.
     *   OPEN?      somebody answered the phone.
     *   RADIUS?    the shopkeeper decides whether they'll go that far. A radius
     *              is a promise to strangers, not a rule for their own staff.
     *   PUBLISHED? `visible_in_marketplace` decides what a stranger may browse.
     *              It has nothing to do with what a shop will sell someone who
     *              rings up and asks for it by name.
     *
     * Everything downstream — pricing, stock holds, coupons, the status
     * machine, riders — is deliberately identical. A phone order that behaved
     * differently from an online one would need its own second implementation
     * of all of it, and the two would drift.
     */
    /**
     * WHAT THIS ORDER WOULD COME TO — without placing it.
     *
     * The Take-order page added its lines up itself and called the answer
     * "Approximately": it knew nothing of the delivery fee, the free-delivery
     * threshold, a coupon, a size's own price or what an extra costs. This runs
     * the path that places the order and stops it at the first line the bill
     * is known, so the figure on the screen is the figure the order will carry.
     *
     * A refusal is still a refusal — a dish taken off for today, a size not
     * chosen — and comes back in the same words placing it would use.
     *
     * @return array{subtotal: float, discount: float, coupon_code: ?string, delivery_fee: float, total: float, lines: list<array<string, mixed>>}
     */
    public function worth(?User $customer, Tenant $shop, array $data, ?User $staff = null): array
    {
        unset($data['idempotency_key']); // a question is never a replay of an order

        try {
            $this->place($customer, $shop, ['quote_only' => true] + $data, $staff);
        } catch (OrderQuoted $said) {
            return $said->figures;
        }

        throw new \LogicException('An order that was only asked about was placed.');
    }

    public function place(?User $customer, Tenant $shop, array $data, ?User $staff = null): Order
    {
        $counter = $staff !== null;

        // REPLAY FIRST: same key → the original order, whatever the shop is
        // doing now. Below the open/paused checks, a phone retrying an order
        // that HAD gone through was told "busy" the moment the shop paused —
        // and showed its customer a failure for an order the kitchen had.
        if (! empty($data['idempotency_key'])) {
            $existing = Order::withoutTenancy()
                ->where('tenant_id', $shop->id)
                ->where('idempotency_key', $data['idempotency_key'])
                ->first();
            if ($existing !== null) {
                return $existing->load('items');
            }
        }

        if (! $counter && ! $shop->sellsOnline()) {
            throw DomainException::unprocessable('This shop is not accepting online orders.', 'ORDERING_DISABLED');
        }

        // Business hours: shops with a configured schedule don't take orders
        // while closed (shops with no schedule are always orderable).
        if (! $counter && $shop->ordersPausedUntil() !== null) {
            throw DomainException::unprocessable(
                'This shop is busy and not taking orders right now — please try again a little later.',
                'ORDERS_PAUSED',
            );
        }
        if (! $counter && ! $shop->isOpenNow()) {
            throw DomainException::unprocessable(
                'This shop is closed right now — please order during business hours.',
                'SHOP_CLOSED',
            );
        }

        // A transfer goes to the shop's own account — a shop that has given
        // none takes cash only, and a customer is told so before ordering.
        if (! $counter && ($data['payment_method'] ?? null) === 'transfer'
            && trim((string) $shop->setting('transfer_details')) === '') {
            throw DomainException::unprocessable(
                'This shop takes cash on delivery only — it has not given an account to transfer to.',
                'TRANSFER_UNAVAILABLE',
            );
        }

        // ONE TRANSFER, ONE ORDER. The reference is only what the customer
        // typed; the same one on a second order at the same shop is either a
        // mistake or somebody paying once and ordering twice. Refused before
        // the shop has to notice it in its own account.
        if (! $counter && ($data['payment_method'] ?? null) === 'transfer' && trim((string) ($data['payment_reference'] ?? '')) !== '') {
            $used = Order::withoutTenancy()
                ->where('tenant_id', $shop->id)
                ->where('payment_method', 'transfer')
                ->where('payment_reference', trim((string) $data['payment_reference']))
                ->where('status', '!=', OrderStatus::Cancelled->value)
                ->value('order_number');
            if ($used !== null) {
                throw DomainException::unprocessable(
                    "This transaction ID was already used for order {$used}. Check it, or pay cash on delivery.",
                    'TRANSFER_REFERENCE_USED',
                );
            }
        }

        // The platform's own pause — rain, a strike — above any shop's.
        if (! $counter) {
            PlatformPause::assertTakes($shop, (string) $data['fulfillment_type']);
        }

        // Fulfillment config: each business chooses pickup / delivery / both.
        $fulfillment = $data['fulfillment_type'];
        if ($fulfillment === FulfillmentType::Delivery->value && ! $shop->deliveryEnabled()) {
            throw DomainException::unprocessable('This shop does not offer delivery.', 'DELIVERY_DISABLED');
        }
        if ($fulfillment === FulfillmentType::Pickup->value && ! $shop->pickupEnabled()) {
            throw DomainException::unprocessable('This shop is delivery-only.', 'PICKUP_DISABLED');
        }

        // Delivery radius — the LAST word on "does this shop reach this pin",
        // and the word `Tenant::deliversTo()` promises in its own docblock.
        //
        // The limit comes from `deliveryLimitKm()` and no longer from a local
        // read of the setting. That local read was guarded by
        // `if ($radius !== null)`, so a shop that had never opened the setting
        // had NO fence here at all — while the listing scope and the shop card
        // both capped it at the city-wide default. One question, three answers,
        // and this was the one that said yes.
        //
        // Still only measured when there is something to measure: an order with
        // a typed address and no pin is not refused, because nothing is known
        // about where it is. The shop sees the address and decides.
        if ($fulfillment === FulfillmentType::Delivery->value && ! $counter) {
            if (isset($data['latitude'], $data['longitude'])
                && $shop->latitude !== null && $shop->longitude !== null) {
                $limit = $shop->deliveryLimitKm();
                $distance = Geo::distanceKm(
                    (float) $data['latitude'], (float) $data['longitude'],
                    (float) $shop->latitude, (float) $shop->longitude,
                );
                if ($distance > $limit) {
                    throw DomainException::unprocessable(
                        'This shop delivers within '.rtrim(rtrim(number_format($limit, 1), '0'), '.')
                        .' km — your location is '.number_format($distance, 1).' km away.',
                        'OUT_OF_DELIVERY_AREA',
                    );
                }
            }

            // …and the platform's own map: a delivery goes only inside a
            // zone the admin drew for the SHOP's city (none drawn for that
            // city → it is not fenced). Asked of
            // the pin; a typed address with no pin is the shop's call, as
            // with the radius above.
            if (isset($data['latitude'], $data['longitude'])
                && ! ServiceZones::serves((float) $data['latitude'], (float) $data['longitude'], $shop->city_id)) {
                throw DomainException::unprocessable(
                    "We don't deliver to this area yet — choose an address inside our delivery zone, or collect it from the shop.",
                    'OUTSIDE_SERVICE_AREA',
                );
            }
        }

        try {
            return $this->asShop($shop, fn () => DB::transaction(function () use ($customer, $shop, $data, $fulfillment, $staff, $counter): Order {
                // Serialize order-number generation for this tenant.
                $lockedShop = Tenant::query()->whereKey($shop->id)->lockForUpdate()->first();

                $lines = [];
                $subtotal = 0.0;

                foreach ($data['items'] as $item) {
                    /** @var Product|null $product */
                    $product = Product::withoutTenancy()
                        ->where('tenant_id', $shop->id)
                        ->where('id', $item['product_id'])
                        ->where('is_active', true)
                        // A stranger browsing the storefront sees only what was
                        // published; a shopkeeper on the phone sells anything they
                        // stock, which is what the caller just asked for by name.
                        ->when(! $counter, fn ($q) => $q->where('visible_in_marketplace', true))
                        ->where('type', ItemType::Product)
                        ->lockForUpdate()
                        ->first();

                    if ($product === null) {
                        throw DomainException::unprocessable('An item is no longer available.', 'PRODUCT_UNAVAILABLE');
                    }
                    $product->mustBeForSale();

                    $variant = null;
                    if (! empty($item['variant_id'])) {
                        $variant = ProductVariant::withoutTenancy()
                            ->where('product_id', $product->id)
                            ->where('id', $item['variant_id'])
                            ->where('is_active', true)
                            ->lockForUpdate()
                            ->first();
                        if ($variant === null) {
                            throw DomainException::unprocessable('An option is no longer available.', 'VARIANT_UNAVAILABLE');
                        }
                    }

                    // A DISH THAT COMES IN SIZES IS ORDERED IN ONE.
                    //
                    // Without this an order for "a karahi" was taken at the
                    // parent row's price — the Half's — whichever the caller
                    // wanted, and the kitchen was sent a karahi of no size at
                    // all. The till and the table both ask; this door did not.
                    if ($variant === null && ProductVariant::withoutTenancy()
                        ->where('product_id', $product->id)->where('is_active', true)->exists()) {
                        throw DomainException::unprocessable(
                            "{$product->name} comes in sizes — choose one.",
                            'VARIANT_REQUIRED',
                        );
                    }

                    // Prescription items are dispensed in person — a pharmacist
                    // must sight the script. They can be BROWSED online (so the
                    // customer knows the shop stocks them) but never checked out.
                    //
                    // `drug_schedule` is asked too, and not because the flag
                    // above should ever be false on a controlled drug — the
                    // model now guarantees it is not. It is asked because the
                    // TILL refuses on `drug_schedule` and this path refused on
                    // `requires_prescription`, and for as long as those were two
                    // different questions a Schedule-G medicine went out of the
                    // phone-order door with no prescription recorded while the
                    // counter three feet away refused the very same product.
                    //
                    // One question, every path. Two fences reading two fields is
                    // how they drifted in the first place.
                    if ($product->requires_prescription || filled($product->drug_schedule)) {
                        throw DomainException::unprocessable(
                            "{$product->name} requires a prescription — please visit the pharmacy to purchase it.",
                            'RX_IN_PERSON_ONLY',
                        );
                    }

                    // Food serving window: a "breakfast 07:00–11:00" item can't be
                    // ordered at 20:00. Compared in the shop's own timezone.
                    if (! $product->isAvailableNow($shop->timezone)) {
                        throw DomainException::unprocessable(
                            "{$product->name} isn't available right now — it's served "
                            .substr((string) $product->available_from, 0, 5).'–'.substr((string) $product->available_until, 0, 5).'.',
                            'ITEM_NOT_AVAILABLE_NOW',
                        );
                    }

                    // 86 is asked AFTER the branch is chosen — see below.

                    $qty = (float) $item['quantity'];

                    // Pack-breaking (parity with the POS): an online line may be a
                    // defined pack (strip/box). Packs don't combine with variants.
                    $unit = null;
                    if ($variant === null && ! empty($item['product_unit_id'])) {
                        $unit = ProductUnit::withoutTenancy()
                            ->where('product_id', $product->id)
                            ->where('id', $item['product_unit_id'])
                            ->first();
                        if ($unit === null) {
                            throw DomainException::unprocessable('A pack option is no longer available.', 'UNIT_UNAVAILABLE');
                        }
                    }
                    $factor = $unit !== null ? (float) $unit->factor : 1.0;

                    // Unit-sold items can't be ordered in fractions (only weight/
                    // volume items take decimals).
                    if ($product->sold_by !== 'weight' && fmod($qty, 1.0) !== 0.0) {
                        throw DomainException::unprocessable(
                            "\"{$product->name}\" is sold by unit — order a whole quantity.",
                            'FRACTIONAL_QTY_NOT_ALLOWED',
                        );
                    }

                    // Wholesale: enforce the item's minimum order quantity online.
                    if ($product->min_order_qty !== null && $qty < (float) $product->min_order_qty) {
                        throw DomainException::unprocessable(
                            "Minimum order quantity for {$product->name} is {$product->min_order_qty}.",
                            'MIN_ORDER_QTY',
                        );
                    }

                    // Menu modifiers / add-ons: validate selection, add price deltas.
                    [$modifierDelta, $modifierSnapshot] = ModifierResolver::resolve(
                        $product,
                        $item['modifier_option_ids'] ?? [],
                    );

                    // Sale/tier price wins for product-priced lines (qty breaks
                    // apply); a pack multiplies the per-base rate (or its own price).
                    $basePrice = $variant !== null
                        ? $product->priceOfSize($variant)
                        : ($unit !== null ? $unit->priceUsing($product->priceForQty($qty)) : $product->priceForQty($qty));
                    $unitPrice = round($basePrice + $modifierDelta, 2);
                    $lineTotal = round($unitPrice * $qty, 2);
                    $subtotal = round($subtotal + $lineTotal, 2);

                    $lines[] = compact('product', 'variant', 'unit', 'factor', 'qty') + [
                        'unit_price' => $unitPrice,
                        // Cost tracks base units — a pack's cost is base cost × factor.
                        'unit_cost' => UnitCost::ofPack($product, $variant, $factor),
                        'line_total' => $lineTotal,
                        'modifiers' => $modifierSnapshot,
                    ];
                }

                // Delivery economics — the minimum basket (refused, or made up
                // by a small-order fee), the flat fee and its kilometres, the
                // rush fee, free delivery, and the platform's service fee. One
                // place, `OrderCharges`, which the shop page reads too. The
                // minimum is a rule for strangers: a shopkeeper who agrees to
                // run one packet round the corner decided that on the phone.
                $charges = OrderCharges::for(
                    $lockedShop,
                    $subtotal,
                    $fulfillment === FulfillmentType::Delivery->value,
                    $counter,
                    isset($data['latitude'], $data['longitude']) && $lockedShop->latitude !== null && $lockedShop->longitude !== null
                        ? Geo::distanceKm((float) $data['latitude'], (float) $data['longitude'], (float) $lockedShop->latitude, (float) $lockedShop->longitude)
                        : null,
                );
                $deliveryFee = $charges['delivery_fee'];

                // Coupon: validate + consume against the item subtotal.
                $discount = 0.0;
                $couponCode = null;
                if (! empty($data['coupon_code'])) {
                    // A shop without the module has no coupons to honour — the
                    // same rule the till's sale keeps. Said to the CUSTOMER,
                    // who typed the code: silently ignoring it would place an
                    // order for more than the basket in front of them showed.
                    if (! $shop->featureEnabled('promotions')) {
                        throw DomainException::unprocessable(
                            'This shop is not accepting coupons at the moment — remove the code to place the order.',
                            'COUPONS_UNAVAILABLE',
                        );
                    }
                    $result = app(CouponService::class)->apply($shop->id, $data['coupon_code'], $subtotal);
                    $discount = $result['discount'];
                    $couponCode = $result['code'];
                }

                // ── THE TILL'S RULES, ON AN ORDER TOO ─────────────────
                //
                // The till took "Lunch −20%" and a member's 10% off and
                // charged 5% tax; the same basket ordered online or on the
                // phone got only the coupon and no tax. The owner asked for
                // the market standard: one price whichever door the customer
                // came in by. Same order as the till — coupon, then the best
                // live promotion, then the member's discount on what is still
                // owed — and each only while the shop HAS the module, as the
                // till asks. Loyalty points stay a till's act; earning them
                // already happens when the order completes (Q6).
                $promotionDiscount = 0.0;
                $promotionId = null;
                $promotionName = null;
                if ($shop->featureEnabled('promotions')) {
                    $best = app(PromotionService::class)->best(
                        array_map(fn (array $l): array => [
                            'product' => $l['product'],
                            'quantity' => $l['qty'],
                            'line_total' => $l['line_total'],
                        ], $lines),
                        $subtotal,
                        now()->setTimezone($shop->timezone ?: 'Asia/Karachi'),
                    );
                    if ($best !== null) {
                        $off = round(min($best['discount'], round($subtotal - $discount, 2)), 2);
                        if ($off > 0) {
                            $promotionDiscount = $off;
                            $discount = round($discount + $off, 2);
                            $promotionId = $best['promotion']->id;
                            $promotionName = $best['promotion']->name;
                        }
                    }
                }

                $memberDiscount = 0.0;
                if ($shop->featureEnabled('customers')) {
                    $group = Customer::byPhone($shop->id, $customer?->phone ?? ($data['customer_phone'] ?? null))?->group;
                    if ($group !== null) {
                        $memberDiscount = $group->discountOn(round($subtotal - $discount, 2));
                        $discount = round($discount + $memberDiscount, 2);
                    }
                }

                // Tax by the till's rule: each line at its own rate, on its
                // share of the bill after the money off, in the shop's mode.
                // The delivery fee is not goods and is not taxed here.
                $taxInclusive = (bool) $lockedShop->setting('tax_inclusive', false);
                $defaultTaxRate = (float) ($lockedShop->setting('default_tax_rate', 0) ?? 0);
                foreach ($lines as $i => $line) {
                    $lines[$i]['tax_rate'] = $line['product']->effectiveTaxRate($defaultTaxRate);
                }
                $tax = BillTax::of($lines, $subtotal, $discount, $taxInclusive);
                $goods = round($subtotal - $discount + ($taxInclusive ? 0.0 : $tax), 2);
                $total = round($goods + $deliveryFee + $charges['small_order_fee'] + $charges['service_fee'], 2);

                // ── WHICH BRANCH IS FILLING THIS ──────────────────────
                //
                // The nearest one that actually holds the whole basket. Not
                // simply the nearest: if the branch round the corner is out of
                // one line a shop fills the order from the next one along
                // rather than turning the customer away, and that difference is
                // the entire reason a chain has more than one shop.
                //
                // When no single branch holds all of it we fall back to the
                // nearest, and the ordinary per-line check below refuses with a
                // message naming the ITEM — which is what the customer and the
                // shop can each act on. "No branch has all of this" is true and
                // useless to both.
                //
                // A single-branch business gets its one branch either way, so
                // nothing about this changes for them.
                $ranked = FulfillingBranch::ranked(
                    $shop->id,
                    isset($data['latitude']) ? (float) $data['latitude'] : null,
                    isset($data['longitude']) ? (float) $data['longitude'] : null,
                );
                // Only a branch that SELLS every line may fill it (v2): an
                // item listed at Johar Town only is not Main's to send, however
                // near Main is. None that sells it all → the nearest, and the
                // per-line check below names the item it does not sell.
                $selling = $ranked->filter(fn (Branch $b): bool => collect($lines)
                    ->every(fn (array $l): bool => CatalogPlaces::isSoldAt($l['product'], $b->id)))->values();
                $ranked = $selling->isNotEmpty() ? $selling : $ranked;
                $branch = FulfillingBranch::holdingAll($ranked, self::needFrom($lines))
                    ?? $ranked->first();

                // ── AND WHAT THAT BRANCH WILL SELL ────────────────────
                //
                // Eighty-six: whoever is cooking took this off tonight's menu.
                // One question — MAY THIS BE SOLD RIGHT NOW — and three places
                // that can start selling an item: this one, the counter and
                // AddTicketItemsAction.
                //
                // It is asked HERE, after the branch is known, rather than in
                // the parse loop above, because the answer belongs to a branch:
                // a dish 86'd in Gulberg is still on in Main. Asked any earlier
                // and it would be answered by whichever branch happened to be
                // the default, which is the bug this whole change exists to end.
                //
                // What makes missing it worse than an ordinary omission is that
                // CreateSaleAction EXEMPTS the trusted path from this rule, and
                // says why: an online order is food the customer already
                // committed to, so refusing to bill it because the kitchen has
                // since run out is a shop that cannot close its own tab. That
                // exemption is only safe if placement refused first.
                foreach ($lines as $line) {
                    $line['product']->mustBeSoldAt($branch?->id);
                    SoldOut::assertSellable($line['product'], $line['variant'], $branch?->id);
                }

                // ASKED, NOT PLACED. Everything above has been said — the price
                // of each line, the delivery, the coupon — and nothing below
                // has happened: no order, no stock held. The transaction rolls
                // back, so a coupon looked at here is not a coupon spent.
                if (! empty($data['quote_only'])) {
                    throw new OrderQuoted([
                        'subtotal' => $subtotal,
                        'discount' => $discount,
                        'coupon_code' => $couponCode,
                        // How the money off was made up, so a screen can say
                        // each in its own line. The coupon's is what is left.
                        'coupon_discount' => round($discount - $promotionDiscount - $memberDiscount, 2),
                        'promotion_name' => $promotionName,
                        'promotion_discount' => $promotionDiscount,
                        'member_discount' => $memberDiscount,
                        'tax' => $tax,
                        'tax_inclusive' => $taxInclusive,
                        'delivery_fee' => $deliveryFee,
                        'distance_fee' => $charges['distance_fee'],
                        'rush_fee' => $charges['rush_fee'],
                        'small_order_fee' => $charges['small_order_fee'],
                        'service_fee' => $charges['service_fee'],
                        'minimum' => $charges['minimum'],
                        'total' => $total,
                        'lines' => array_map(fn (array $l): array => [
                            'product_id' => $l['product']->id,
                            'variant_id' => $l['variant']?->id,
                            'quantity' => $l['qty'],
                            'unit_price' => $l['unit_price'],
                            'line_total' => $l['line_total'],
                        ], $lines),
                    ]);
                }

                $seq = Order::withoutTenancy()->where('tenant_id', $shop->id)->count() + 1;

                /** @var Order $order */
                $order = Order::withoutTenancy()->create([
                    'tenant_id' => $shop->id,
                    'customer_id' => $customer?->id,
                    // WHICH BRANCH FILLS IT. Recorded, never inferred later:
                    // branches gain and lose stock all day, so re-deriving this
                    // next week would answer about next week's shelves.
                    'branch_id' => $branch?->id,
                    // Who took the call. When the address turns out to be wrong,
                    // somebody has to be askable.
                    'created_by' => $staff?->id,
                    'order_number' => 'ORD-'.str_pad((string) $seq, 6, '0', STR_PAD_LEFT),
                    'status' => OrderStatus::Pending,
                    'channel' => $counter ? ($data['channel'] ?? 'phone') : 'online',
                    'fulfillment_type' => $fulfillment,
                    'payment_method' => $data['payment_method'] ?? 'cod',
                    'payment_status' => 'unpaid',
                    'payment_reference' => ($data['payment_method'] ?? null) === 'transfer'
                        ? trim((string) ($data['payment_reference'] ?? ''))
                        : null,
                    // A caller has no account, so the name and number come off the
                    // form the staff member filled in while they were talking.
                    'customer_name' => $customer?->name ?? $data['customer_name'],
                    'customer_phone' => $customer?->phone ?? ($data['customer_phone'] ?? null),
                    'delivery_address' => $data['delivery_address'] ?? null,
                    'latitude' => $data['latitude'] ?? null,
                    'longitude' => $data['longitude'] ?? null,
                    'subtotal' => $subtotal,
                    'discount' => $discount,
                    'promotion_discount' => $promotionDiscount,
                    'member_discount' => $memberDiscount,
                    'promotion_id' => $promotionId,
                    'promotion_name' => $promotionName,
                    'coupon_code' => $couponCode,
                    'tax' => $tax,
                    'tax_inclusive' => $taxInclusive,
                    'delivery_fee' => $deliveryFee,
                    'distance_fee' => $charges['distance_fee'],
                    'rush_fee' => $charges['rush_fee'],
                    'small_order_fee' => $charges['small_order_fee'],
                    'service_fee' => $charges['service_fee'],
                    'total' => $total,
                    'notes' => $data['notes'] ?? null,
                    'idempotency_key' => $data['idempotency_key'] ?? null,
                    'placed_at' => now(),
                ]);

                foreach ($lines as $line) {
                    $orderItem = $order->items()->create([
                        'tenant_id' => $shop->id,
                        'product_id' => $line['product']->id,
                        'variant_id' => $line['variant']?->id,
                        'product_unit_id' => $line['unit']?->id,
                        'product_name' => $line['product']->name,
                        'variant_name' => $line['variant']?->name,
                        'unit_name' => $line['unit']?->name,
                        'modifiers' => $line['modifiers'] ?: null,
                        'quantity' => $line['qty'],
                        'unit_factor' => $line['factor'],
                        'unit_price' => $line['unit_price'],
                        'unit_cost' => $line['unit_cost'],
                        'line_total' => $line['line_total'],
                        // The rate it was quoted at, so the sale it becomes —
                        // and any return off that sale — uses exactly this.
                        'tax_rate' => $line['tax_rate'],
                    ]);

                    // Hold stock now (audited, row-locked), at the branch that
                    // is going to fill this order.
                    //
                    // WHAT the line draws is asked of `stockDraw` and nowhere
                    // else — the same function `FulfillingBranch` was given to
                    // choose the branch with. Two copies of "what does this
                    // basket take off a shelf" would answer differently the
                    // first time anybody ordered a deal or a pack, and the
                    // branch would be chosen against one basket and debited
                    // against another.
                    foreach (self::stockDraw($line) as $draw) {
                        $this->inventory->adjust([
                            'product_id' => $draw['product_id'],
                            'variant_id' => $draw['variant_id'],
                            // The branch, at last. Left out, this fell to the
                            // tenant's default one and a chain's whole online
                            // shop was its main branch's shop.
                            'branch_id' => $order->branch_id,
                            'type' => 'out',
                            'quantity' => $draw['qty'],
                            'reason' => $draw['reason'] === null
                                ? "Order {$order->order_number}"
                                : "Order {$order->order_number} (deal: {$draw['reason']})",
                            'reference_type' => 'order',
                            'reference_id' => $order->id,
                            // Key by the ORDER-ITEM row, not the product — two
                            // lines of the same product (or a deal added twice)
                            // must each hold their own stock, and releaseStock
                            // keys the same way so the release matches the hold
                            // exactly.
                            'idempotency_key' => "order-{$order->id}-item-{$orderItem->id}{$draw['key']}",
                        ]);
                    }
                }

                // CRM: capture the buyer into the shop's directory (by phone).
                // This is where a phone caller persists — not as a platform login,
                // which is a different thing entirely and one they never asked for.
                Customer::capture($shop->id, $order->customer_phone, $order->customer_name);

                // A counter order was entered by the shop; telling the owner a
                // "new online order" arrived would be false, and the distinction
                // is the whole point of tracking a channel.
                // Whoever PACKS it. Until now an owner heard about every
                // order and the staff who had to put it together heard about
                // none — and with the branch chosen by distance, the shop that
                // has to fill it is not necessarily the one the owner is
                // standing in. Told at that branch only: five branches told
                // about one branch's order is how a bell stops being read.
                $this->notifications->notifyWhoCanAct(
                    $shop,
                    Permissions::ORDERS_MANAGE,
                    'order.placed',
                    $counter ? 'New '.($order->channel === 'whatsapp' ? 'WhatsApp' : 'phone').' order' : 'New online order',
                    "{$order->customer_name} — order {$order->order_number} — {$shop->money($order->total)}.",
                    ['order_id' => $order->id],
                    "order-placed-{$order->id}",
                    $order->branch_id,
                );

                return $order->load('items');
            }));
        } catch (QueryException $e) {
            // A concurrent same-key order request won the race — return the
            // original order instead of a unique-constraint 500.
            if (! empty($data['idempotency_key']) && (string) $e->getCode() === '23000') {
                $existing = Order::withoutTenancy()
                    ->where('tenant_id', $shop->id)
                    ->where('idempotency_key', $data['idempotency_key'])
                    ->first();
                if ($existing !== null) {
                    return $existing->load('items');
                }
            }
            throw $e;
        }
    }

    /**
     * The kitchen ticket the last `advance()` sent, if it sent one — for the
     * screen to print. The same shape a counter sale hands back
     * (`CreateSaleAction::$kitchenTicket`).
     *
     * @var array{ticket_id: string, ticket_number: string, kots: list<array{id: string, kot_number: int, station: ?string}>}|null
     */
    public ?array $kitchenTicket = null;

    /**
     * TAKEN BY THE SHOP ITSELF, AND COOKED NOW.
     *
     * An order the shop took on the phone was put in the queue as "new —
     * waiting to be accepted", by the very people who had just accepted it, and
     * needed two more presses before a cook heard of it. This is those two
     * presses: accepted, and being prepared, in the breath it was taken.
     *
     * Only where there is a kitchen to tell. Anywhere else the order is left
     * as it was taken — there is no "being prepared" to announce.
     */
    public function straightToTheKitchen(Order $order): Order
    {
        $shop = Tenant::query()->find($order->tenant_id);
        if ($shop === null || ! $shop->featureEnabled('kitchen')) {
            return $order;
        }

        $order = $this->advance($order, OrderStatus::Confirmed);

        return $this->advance($order->refresh(), OrderStatus::Preparing);
    }

    public function advance(Order $order, OrderStatus $to): Order
    {
        $this->kitchenTicket = null;

        $allowed = $order->status->nextStates($order->fulfillment_type->value);

        if (! in_array($to, $allowed, strict: true)) {
            throw DomainException::conflict(
                "Cannot move an order from {$order->status->value} to {$to->value}.",
                'ORDER_INVALID_TRANSITION',
            );
        }

        // A TRANSFER IS CHECKED BEFORE THE KITCHEN STARTS. The reference is
        // only what the customer typed; until the shop has seen the money in
        // its own account, accepting would cook for a payment that may not
        // exist. Cancelling stays open — that is how a fake one is refused.
        if ($order->awaitsItsTransfer() && $to !== OrderStatus::Cancelled) {
            throw DomainException::conflict(
                "Check the transfer first — {$order->customer_name} says they sent it with reference "
                    ."\"{$order->payment_reference}\". Press \"Payment received\" once it is in your account, or cancel the order.",
                'TRANSFER_NOT_VERIFIED',
            );
        }

        if ($to === OrderStatus::Completed) {
            return $this->complete($order);
        }
        if ($to === OrderStatus::Cancelled) {
            return $this->cancel($order, 'Cancelled by shop');
        }

        $order->forceFill(['status' => $to])->save();

        // THE KITCHEN IS TOLD. "Being prepared" is the shop saying the cooking
        // starts now — and until this line, it said so to nobody: an order
        // from the phone or the online shop never reached the pass. Sent once,
        // at whichever of these the order reaches first (a pickup can go
        // straight to "ready"); a shop with no kitchen has nothing to send to.
        if (in_array($to, [OrderStatus::Preparing, OrderStatus::Ready, OrderStatus::OutForDelivery], strict: true)) {
            $sent = $this->asShopOf($order, fn () => app(SendAnOrderToTheKitchen::class)->execute($order));

            // …and the screen that pressed the button is handed what it needs
            // to PRINT the slip: half of "sent to the kitchen" is paper, and a
            // browser prints, not a server.
            $this->kitchenTicket = $sent === null ? null : [
                'ticket_id' => $sent->id,
                'ticket_number' => $sent->ticket_number,
                'kots' => $sent->kitchenTickets
                    ->map(fn ($kot): array => ['id' => $kot->id, 'kot_number' => $kot->kot_number, 'station' => $kot->station])
                    ->values()
                    ->all(),
            ];
        }

        $this->notifyCustomer($order, "order.{$to->value}", 'Order update',
            "Your order {$order->order_number} is now: ".str_replace('_', ' ', $to->value).'.');

        // ── The moment a pool job becomes real ───────────────────────
        //
        // A shop ACCEPTING is when there is something to collect. Before that
        // the order is a request the shop may still refuse, and offering it to
        // riders would fill their phones with work that evaporates.
        //
        // Only for a shop that has opted into the platform pool, and only
        // while nobody is carrying it — a shop that assigns its own riders has
        // already chosen, and telling strangers about that order would be
        // offering work that is not going.
        if ($to === OrderStatus::Confirmed
            && $order->fulfillment_type === FulfillmentType::Delivery
            && $order->rider_id === null) {
            $shop = $this->context->get() ?? Tenant::query()->find($order->tenant_id);
            if ($shop?->setting('delivery_provider') === 'platform') {
                // `beginOffering`, not `offerToPool`: the first writes the
                // opening radius, offers it to the riders inside it and
                // queues the widening; the second is one rung of that ladder
                // and, called alone, offered every rider in eight kilometres
                // at once — which is the flat board the staging replaced.
                app(RiderService::class)->beginOffering($order);
            }
        }

        return $order;
    }

    /**
     * NOBODY AT THE SHOP ANSWERED — the order is let go, and both sides told.
     *
     * An online order still waiting for its shop after the platform's
     * `accept_within_minutes` is cancelled: a customer left watching
     * "waiting for the shop" for an hour is a customer who ordered somewhere
     * else forty minutes ago, and a shop that comes back to it then cooks for
     * nobody. A transfer order is given twice as long — the shop has to look
     * in its account before it may accept.
     *
     * Orders the shop took itself (phone, WhatsApp) are never touched: the
     * shop accepted those in the act of typing them.
     *
     * @return int how many were cancelled
     */
    public function cancelUnaccepted(): int
    {
        $minutes = PlatformSettings::get('accept_within_minutes');
        if ($minutes === null || (int) $minutes <= 0) {
            return 0;
        }
        $minutes = (int) $minutes;

        $stale = Order::withoutTenancy()
            ->where('status', OrderStatus::Pending->value)
            ->where('channel', 'online')
            ->where('placed_at', '<=', now()->subMinutes($minutes))
            ->get();

        $count = 0;
        foreach ($stale as $order) {
            $allowed = $order->paysByTransfer() ? $minutes * 2 : $minutes;
            if ($order->placed_at->gt(now()->subMinutes($allowed))) {
                continue;
            }

            $this->cancel($order, 'The shop did not accept it in time — nothing will be charged.');
            $count++;

            $shop = Tenant::query()->find($order->tenant_id);
            if ($shop !== null) {
                $this->notifications->notifyWhoCanAct(
                    $shop,
                    Permissions::ORDERS_MANAGE,
                    'order.expired',
                    'Order missed',
                    "{$order->order_number} from {$order->customer_name} was cancelled — nobody accepted it within {$allowed} minutes.",
                    ['order_id' => $order->id],
                    "order-expired-{$order->id}",
                    $order->branch_id,
                );
            }
        }

        return $count;
    }

    /**
     * THE TRANSFER ARRIVED — the shop's word, after looking at its own account.
     * Once, by somebody at the shop, and only while the order is still open.
     */
    public function paymentReceived(Order $order, User $by): Order
    {
        if (! $order->paysByTransfer()) {
            throw DomainException::unprocessable('This order is not paid by transfer.', 'NOT_A_TRANSFER');
        }
        if (! $order->status->isOpen()) {
            throw DomainException::conflict('This order is closed.', 'ORDER_CLOSED');
        }
        if ($order->payment_verified_at !== null) {
            return $order;
        }

        $order->forceFill([
            'payment_verified_at' => now(),
            'payment_verified_by' => $by->id,
            'payment_status' => 'paid',
        ])->save();

        $this->notifyCustomer($order, 'order.payment_received', 'Payment received',
            "The shop received your transfer for order {$order->order_number}.");

        return $order;
    }

    /**
     * Assign (or clear, with null) the shop's own rider on a delivery order.
     * Model A: no rider app — the shop drives the status; the rider name shows
     * on the customer's tracking. Only open delivery orders can be assigned.
     */
    public function assignRider(Order $order, ?Rider $rider): Order
    {
        if ($order->fulfillment_type !== FulfillmentType::Delivery) {
            throw DomainException::unprocessable('Only delivery orders can have a rider.', 'ORDER_NOT_DELIVERY');
        }
        if (! $order->status->isOpen()) {
            throw DomainException::conflict('This order is closed — a rider can no longer be assigned.', 'ORDER_NOT_ASSIGNABLE');
        }

        $order->forceFill([
            'rider_id' => $rider?->id,
            'rider_assigned_at' => $rider !== null ? now() : null,
        ])->save();

        if ($rider !== null) {
            $this->notifyCustomer($order, 'order.rider_assigned', 'Rider assigned',
                "{$rider->name} will deliver your order {$order->order_number}.");

            // AND THE RIDER. Nothing did this: a shop handed an order to
            // somebody and the only way they found out was by happening to
            // look at their board, which on a phone in a pocket is never.
            app(RiderService::class)->offerToRider($order, $rider);
        }

        return $order->load('rider');
    }

    public function cancel(Order $order, string $reason): Order
    {
        if (! $order->status->isOpen()) {
            throw DomainException::conflict('This order can no longer be cancelled.', 'ORDER_NOT_CANCELLABLE');
        }

        return $this->asShopOf($order, fn () => DB::transaction(function () use ($order, $reason): Order {
            $this->releaseStock($order);

            $order->forceFill([
                'status' => OrderStatus::Cancelled,
                'cancel_reason' => $reason,
            ])->save();

            // …and whatever of it is still cooking comes off the pass. A cook
            // is otherwise making a meal nobody will collect or pay for.
            app(SendAnOrderToTheKitchen::class)->takeBack($order);

            $this->notifyCustomer($order, 'order.cancelled', 'Order cancelled',
                "Your order {$order->order_number} was cancelled. {$reason}");

            return $order;
        }));
    }

    private function complete(Order $order): Order
    {
        return $this->asShopOf($order, fn () => DB::transaction(function () use ($order): Order {
            // Release the hold, then let the Sale re-decrement → net zero,
            // with proper revenue + invoice.
            $this->releaseStock($order);

            // The coupon was validated + consumed at placement — carry its
            // discount into the sale (NOT the coupon code, which would consume
            // a second use). The sale records goods revenue only, so
            // amount_paid equals the sale total exactly and a discounted order
            // can always complete. The delivery fee is booked below.
            //
            // Its tax too: settled when the order was placed, in the mode it
            // was quoted in. An order from before orders were taxed carries
            // 0 and exclusive, and completes exactly as it always did.
            $taxOnTop = $order->tax_inclusive ? 0.0 : (float) $order->tax;
            $goodsPaid = round((float) $order->subtotal - (float) $order->discount + $taxOnTop, 2);

            /** @var Sale $sale */
            $sale = $this->createSale->execute([
                // HOW IT CAME IN (B17): a phone or WhatsApp order's sale said
                // "online". Only those two are carried — a counter channel here
                // would hold a doorstep delivery to the till's shift rule.
                'channel' => in_array((string) $order->channel, [SaleChannel::Phone->value, SaleChannel::WhatsApp->value], true)
                    ? (string) $order->channel
                    : SaleChannel::Online->value,
                'customer_name' => $order->customer_name,
                'customer_phone' => $order->customer_phone,
                'items' => $order->items->map(fn ($i) => [
                    'product_id' => $i->product_id,
                    'variant_id' => $i->variant_id,
                    // Carry the pack so the sale re-decrements base units (and a
                    // deal re-draws its components) exactly as the hold did.
                    'product_unit_id' => $i->product_unit_id,
                    'quantity' => $i->quantity,
                    'unit_price' => (float) $i->unit_price,
                    // Carry the captured modifier snapshot forward — the trusted
                    // path keeps the itemization on the sale line without
                    // re-pricing or re-validating (a required group must not
                    // reject a completing order).
                    'modifiers' => $i->modifiers,
                    // The rate this line was quoted at. Absent on an order from
                    // before orders were taxed — the sale then blends the
                    // order's (zero) tax over its lines, as it always did.
                    ...($i->tax_rate !== null ? ['tax_rate' => (float) $i->tax_rate] : []),
                ])->all(),
                'discount' => (float) $order->discount,
                // The promotion it was given, for the record; the money is
                // already in `discount`, as the till's is.
                'promotion_id' => $order->promotion_id,
                'promo_name' => $order->promotion_name,
                'promo_discount' => (float) $order->promotion_discount,
                'payment_method' => $order->tenderForTheBooks(),
                'amount_paid' => max(0, $goodsPaid),
                'trusted_prices' => true,
                // WHERE THE MONEY WAS TAKEN, which is not what `channel` says.
                //
                // A pickup order is collected and paid for at the till, so the
                // open drawer must expect it. A delivery is not: the rider is
                // still out with the goods, and a COD order becomes a `cash`
                // tender — crediting it to whichever drawer happens to be open
                // would leave that cashier counting SHORT for money that never
                // reached them. `fulfillment_type` is the only field that knows
                // the difference. See BooksDrawer::tillFor.
                'collected_at_the_counter' => $order->fulfillment_type === FulfillmentType::Pickup,
                // Replay the money the customer was quoted at checkout — the
                // tax settled at placement, never today's catalogue rate: a
                // rate changed while the order was out would otherwise make
                // completion ask for a different sum (PAYMENT_INSUFFICIENT).
                'tax' => (float) $order->tax,
                'tax_inclusive' => (bool) $order->tax_inclusive,
                'notes' => "Online order {$order->order_number}"
                    .($order->coupon_code !== null ? " (coupon {$order->coupon_code})" : ''),
                'idempotency_key' => "order-sale-{$order->id}",
            ]);

            /*
             * NOBODY AT THE SHOP RANG THIS UP when a rider closed it.
             *
             * `created_by` is filled from whoever is signed in, and a rider is
             * not the shop's staff — so the pool rider showed in the shop's
             * staff report as its top seller (found by the end-to-end run,
             * ORD-000003). A shop member completing it at the counter is
             * still its seller, as before.
             */
            $outsider = auth()->check() && auth()->user()->tenant_id !== $order->tenant_id;
            if ($outsider) {
                Sale::query()->whereKey($sale->id)->update(['created_by' => null, 'updated_by' => null]);
                $sale->forceFill(['created_by' => null, 'updated_by' => null]);
            }

            /**
             * THE DELIVERY FEE REACHES THE BOOKS (#ON1).
             *
             * It was charged and collected — Rs 6,050 at the door for a
             * Rs 5,900 sale — and written nowhere but the order, so the
             * cashbook, reports and dashboard all said 5,900 while the rider
             * handed in 6,050. When the fee is the shop's (its own rider, or
             * none), it is the shop's income from today, beside the sale, as a
             * forfeited advance is. No drawer moves here: the rider still has
             * the money, and handing it in is the drawer's moment (settle).
             * A pool rider keeps it, and the shop's books never held it.
             */
            $shopsFee = round((float) $order->delivery_fee - $order->feeToTheRider(), 2);
            if ($order->fulfillment_type === FulfillmentType::Delivery && $shopsFee > 0) {
                $income = Income::query()->create([
                    'tenant_id' => $order->tenant_id,
                    'branch_id' => $sale->branch_id,
                    'description' => "Delivery charge · {$order->order_number}",
                    'reference' => $order->order_number,
                    'amount' => $shopsFee,
                    'payment_method' => $order->tenderForTheBooks(),
                    'income_date' => ShopDay::today(),
                ]);
                if ($outsider) {
                    Income::query()->whereKey($income->id)->update(['created_by' => null, 'updated_by' => null]);
                }
            }

            /*
             * …AND THE OTHER CHARGES ON THE BILL. The customer paid them with
             * the goods, so the cash (or the transfer) the shop receives holds
             * them; booked nowhere, the drawer would count over by exactly
             * these. The small-order fee is the shop's — it makes up the
             * shop's own minimum. The service fee is the platform's: booked
             * here as money the shop COLLECTED for it, and billed back on the
             * shop's commission invoice (CommissionService::chargeFor).
             */
            foreach ([
                ['small_order_fee', "Small order fee · {$order->order_number}"],
                ['service_fee', "Service fee (collected for the platform) · {$order->order_number}"],
            ] as [$column, $description]) {
                $amount = round((float) $order->{$column}, 2);
                if ($amount <= 0) {
                    continue;
                }
                $income = Income::query()->create([
                    'tenant_id' => $order->tenant_id,
                    'branch_id' => $sale->branch_id,
                    'description' => $description,
                    'reference' => $order->order_number,
                    'amount' => $amount,
                    'payment_method' => $order->tenderForTheBooks(),
                    'income_date' => ShopDay::today(),
                ]);
                if ($outsider) {
                    Income::query()->whereKey($income->id)->update(['created_by' => null, 'updated_by' => null]);
                }
            }

            $order->forceFill([
                'status' => OrderStatus::Completed,
                'payment_status' => 'paid',
                'sale_id' => $sale->id,
                /**
                 * THE GOODS REACHED THE CUSTOMER, WHOEVER PRESSED THE BUTTON.
                 *
                 * Exactly one line used to write `delivered_at`, and it was
                 * inside `RiderService::deliver()` — the rider-APP endpoint.
                 * But the documented design on `assignRider()` is Model A:
                 * "no rider app — the shop drives the status", a name and a
                 * phone number on the riders screen and the boy on the bike.
                 *
                 * Those shops completed every delivery here, left the column
                 * null, and the two readers of it — `cash_in_hand` on the
                 * riders screen and `settle()` — therefore said the rider was
                 * holding nothing. Settle refused, for ever, on exactly the
                 * riders the screen was built for, while the day's takings
                 * sat in somebody's pocket with no way to book them in.
                 *
                 * A PICKUP is not stamped. Nobody carried it; the customer
                 * walked in and took it off the counter, and marking it
                 * delivered would put a collection on a rider's statement.
                 *
                 * Never overwritten: the rider app stamps its own moment
                 * immediately after calling this, and that one is the truer
                 * of the two — it is when the door was actually knocked on.
                 */
                'delivered_at' => $order->fulfillment_type === FulfillmentType::Delivery
                    ? ($order->delivered_at ?? now())
                    : $order->delivered_at,
            ])->save();

            /**
             * WHAT THE PLATFORM EARNED, recorded here and nowhere else.
             *
             * At completion, not at placement: an order that is placed may be
             * cancelled, refused, or never collected, and money that has not
             * changed hands is not revenue. A platform that bills on intent
             * spends its week issuing credit notes.
             *
             * Online orders only, and silently nothing for the rest — see
             * `CommissionService`. Inside the same transaction as the sale, so
             * a shop is never billed for a completion that rolled back.
             */
            $this->commission->chargeFor($order);

            // …and the pass stops asking for it (#RS2). Delivered and paid,
            // its docket was still NEW and flagged LATE 26 minutes later.
            app(SendAnOrderToTheKitchen::class)->finished($order);

            $this->notifyCustomer($order, 'order.completed', 'Order completed',
                "Your order {$order->order_number} is complete. Thank you!");

            return $order->load('sale');
        }));
    }

    private function releaseStock(Order $order): void
    {
        // Reverse the exact holds this order placed — read from stock_movements,
        // NOT the live product recipe. A deal's components can be edited between
        // placement and release (SyncComboItemsAction full-replaces them); the
        // recipe read would restore the wrong items. Each hold 'out' becomes an
        // 'in' of the same amount to the same product/variant. Release is
        // whole-order (cancel, or complete-then-re-decrement), so reversing
        // every hold is correct.
        $holds = StockMovement::query()
            ->where('reference_type', 'order')
            ->where('reference_id', $order->id)
            ->where('quantity_change', '<', 0)
            ->get();

        foreach ($holds as $mv) {
            $product = Product::withoutTenancy()->whereKey($mv->product_id)->first();
            if ($product === null || ! $product->track_inventory) {
                continue;
            }

            $this->inventory->adjust([
                'product_id' => $mv->product_id,
                'variant_id' => $mv->variant_id,
                // READ OFF THE MOVEMENT, not re-derived from the order.
                //
                // Stock goes back exactly where it came from. Re-deriving the
                // branch here would be a second opinion about a fact already
                // recorded, and the two would part company the moment an order
                // was cancelled after its branch was renamed, closed, or the
                // order was moved — putting a Gulberg hold back on Main's shelf
                // and leaving both counts wrong in opposite directions.
                'branch_id' => $mv->branch_id,
                'type' => 'in',
                'quantity' => abs((float) $mv->quantity_change),
                'reason' => "Order {$order->order_number} released",
                'reference_type' => 'order_release',
                'reference_id' => $order->id,
                'idempotency_key' => "order-release-mv-{$mv->id}",
            ]);
        }
    }

    private function notifyCustomer(Order $order, string $type, string $title, string $body): void
    {
        if ($order->customer !== null) {
            $this->notifications->notify(
                $order->customer, $type, $title, $body,
                ['order_id' => $order->id],
                "{$type}-{$order->id}",
            );
        }
    }

    /**
     * The branch an online order actually comes out of.
     *
     * Nothing on `orders` names a branch, and `InventoryService` defaults to the
     * tenant's default one — so this is where the goods leave from, and
     * therefore the only branch whose "we have run out" answer is true for this
     * order.
     *
     * Cached per call-site tenant: a fifty-line basket must not ask the
     * database fifty times for a row that cannot change mid-transaction.
     */
    /**
     * WHAT ONE LINE TAKES OFF A SHELF. One answer, two readers.
     *
     * The hold debits it and `FulfillingBranch` is given it to decide which
     * branch can fill the order. Those have to be the same arithmetic or the
     * branch is chosen against one basket and debited against another — and it
     * would go wrong on exactly the two shapes that are easy to forget:
     *
     *   a DEAL holds nothing of its own and draws each component down, at the
     *   component's own SIZE (a parent's stock figure is an orphaned leftover
     *   and always zero);
     *   a PACK is a multiplier — a box of twelve draws twelve base units.
     *
     * `key` is the suffix that keeps a deal's components from colliding in the
     * idempotency key; `reason` names the deal on the movement, and is null for
     * an ordinary line.
     *
     * @param  array<string, mixed>  $line
     * @return list<array{product_id: string, variant_id: ?string, qty: float, key: string, reason: ?string}>
     */
    private static function stockDraw(array $line): array
    {
        /** @var Product $product */
        $product = $line['product'];

        if ($product->isCombo()) {
            $draws = [];
            foreach ($product->comboItems()->with('component')->get() as $ci) {
                $component = $ci->component;
                if ($component === null || ! $component->track_inventory) {
                    continue;
                }
                $draws[] = [
                    'product_id' => $component->id,
                    'variant_id' => $ci->variant_id,
                    'qty' => round((float) $ci->quantity * $line['qty'], 3),
                    'key' => "-c{$component->id}",
                    'reason' => $product->name,
                ];
            }

            return $draws;
        }

        if (! $product->track_inventory) {
            return [];
        }

        return [[
            'product_id' => $product->id,
            'variant_id' => $line['variant']?->id,
            'qty' => round((float) $line['qty'] * (float) $line['factor'], 3),
            'key' => '',
            'reason' => null,
        ]];
    }

    /**
     * The whole basket as "how much of what", for `FulfillingBranch::holdingAll`.
     *
     * Summed across lines, because two lines of the same product are two draws
     * on one shelf. A branch holding three when the basket wants two-and-two has
     * enough for either line on its own and not for the order, and choosing it
     * would produce a refusal after the customer had been told yes.
     *
     * @param  list<array<string, mixed>>  $lines
     * @return array<string, float>
     */
    private static function needFrom(array $lines): array
    {
        $need = [];
        foreach ($lines as $line) {
            foreach (self::stockDraw($line) as $draw) {
                $key = $draw['product_id'].($draw['variant_id'] === null ? '' : ':'.$draw['variant_id']);
                $need[$key] = ($need[$key] ?? 0.0) + $draw['qty'];
            }
        }

        return $need;
    }
}
