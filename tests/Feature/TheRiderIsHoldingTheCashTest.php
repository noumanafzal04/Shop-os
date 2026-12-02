<?php

namespace Tests\Feature;

use App\Models\AppNotification;
use App\Models\CashMovement;
use App\Models\City;
use App\Models\Order;
use App\Models\Product;
use App\Models\RiderProfile;
use App\Models\Sale;
use App\Models\Tenant;
use App\Models\User;
use App\Support\BusinessTypes;
use App\Support\PlatformSettings;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Routing\Middleware\ThrottleRequests;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * A RIDER WHO STILL HAS THE SHOP'S MONEY CANNOT BE REMOVED.
 *
 * Cash on delivery is how most of these shops are paid. The rider carries the
 * goods out, carries the notes back, and until they hand them over the shop's
 * takings are in somebody's pocket. The riders screen is the only place that
 * says how much and whose pocket: `cash_in_hand`, and a Settle button beside
 * it.
 *
 * Remove was a plain soft delete. One press on the wrong row — the commonest
 * reason being a typo in the rider's name, because there is no way to CORRECT
 * one — and the row left the list with the money still on it. The orders keep
 * their rider_id, so nothing is lost in the database; but `index` reads live
 * riders, the statement reads a live rider, and settle posts to a live rider.
 * Every door to that money closes at once, and the figure the shop was
 * watching simply stops being displayed.
 *
 * Nothing warned, and nothing could be undone from the panel.
 *
 * The rule, in the same shape as every other refusal here: the shop is told
 * what is in the way and how much it is.
 */
class TheRiderIsHoldingTheCashTest extends TestCase
{
    use RefreshDatabase;

    private Tenant $shop;

    private User $owner;

    private User $customer;

    private User $rider;

    private User $admin;

    private Product $product;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutMiddleware(ThrottleRequests::class);
        Storage::fake('local');

        $city = City::query()->create([
            'name' => 'Lahore', 'is_active' => true, 'latitude' => 31.52, 'longitude' => 74.35,
        ]);

        $this->shop = Tenant::factory()->create([
            'online_shop_enabled' => true, 'setup_completed' => true, 'city_id' => $city->id,
            'business_type' => 'grocery', 'features' => BusinessTypes::defaultFeatures('grocery'),
            'delivery_fee' => 100, 'latitude' => 31.52, 'longitude' => 74.35,
        ]);

        $this->owner = User::factory()->shopOwner($this->shop)->create();
        $this->customer = User::factory()->create();
        $this->rider = User::factory()->create(['name' => 'Bilal Khan']);
        $this->admin = User::factory()->superAdmin()->create();

        $this->product = Product::withoutTenancy()->create([
            'tenant_id' => $this->shop->id, 'type' => 'product', 'item_type' => 'physical_product',
            'name' => 'Rice Bag', 'price' => 2000, 'cost' => 1500,
            'stock_quantity' => 50, 'track_inventory' => true,
        ]);
    }

    private function as(User $user): static
    {
        $token = $user->createToken('t', ['access'])->plainTextToken;
        $this->app['auth']->forgetGuards();

        return $this->withToken($token);
    }

    /** A card on the shop's riders screen, held by somebody with the app. */
    private function card(): string
    {
        $this->as($this->rider)->postJson('/api/v1/rider/apply', [
            'vehicle_type' => 'bike', 'cnic' => '35202-1234567-1',
        ])->assertCreated();

        foreach (['cnic_front', 'cnic_back', 'selfie', 'licence'] as $type) {
            $this->as($this->rider)->post('/api/v1/rider/documents', [
                'type' => $type, 'file' => UploadedFile::fake()->image("{$type}.jpg"),
            ])->assertOk();
        }

        $this->as($this->rider)->postJson('/api/v1/rider/submit')->assertOk();
        $profile = RiderProfile::query()->where('user_id', $this->rider->id)->firstOrFail();
        $this->as($this->admin)->postJson("/api/v1/admin/riders/{$profile->id}/review", ['verdict' => 'approve'])->assertOk();
        $this->as($this->rider)->postJson('/api/v1/rider/online', [
            'is_online' => true, 'latitude' => 31.52, 'longitude' => 74.35,
        ])->assertOk();

        return $this->as($this->owner)
            ->postJson('/api/v1/riders/invite', ['rider_code' => $profile->fresh()->rider_code])
            ->assertCreated()->json('data.id');
    }

    /** One cash-on-delivery order, out and delivered, money in the rider's pocket. */
    private function deliveredForCash(string $cardId): void
    {
        $order = $this->as($this->customer)->postJson('/api/v1/customer/orders', [
            'shop_slug' => $this->shop->slug,
            'fulfillment_type' => 'delivery',
            'delivery_address' => 'House 12, Johar Town, Lahore',
            'latitude' => 31.47, 'longitude' => 74.27,
            'payment_method' => 'cod',
            'items' => [['product_id' => $this->product->id, 'quantity' => 1]],
        ])->assertCreated()->json('data');

        $this->as($this->owner)->postJson("/api/v1/orders/{$order['id']}/advance", ['status' => 'confirmed'])->assertOk();
        $this->as($this->owner)->postJson("/api/v1/orders/{$order['id']}/assign-rider", ['rider_id' => $cardId])->assertOk();
        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$order['id']}/accept")->assertOk();
        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$order['id']}/pick-up")->assertOk();

        $otp = Order::withoutTenancy()->find($order['id'])->delivery_otp;
        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$order['id']}/deliver", ['code' => $otp])->assertOk();
    }

    private function cashOnTheScreen(string $cardId): ?float
    {
        $rows = $this->as($this->owner)->getJson('/api/v1/riders')->assertOk()->json('data');
        foreach ($rows as $row) {
            if ($row['id'] === $cardId) {
                return (float) $row['cash_in_hand'];
            }
        }

        return null; // the rider is no longer on the screen at all
    }

    public function test_a_rider_holding_the_shops_cash_cannot_be_removed(): void
    {
        $cardId = $this->card();
        $this->deliveredForCash($cardId);

        $held = $this->cashOnTheScreen($cardId);
        $this->assertSame(2100.0, $held, 'the fixture did not actually put cash in the rider\'s hands');

        $this->as($this->owner)->deleteJson("/api/v1/riders/{$cardId}")
            ->assertStatus(422)
            ->assertJsonPath('meta.error_code', 'RIDER_HOLDS_CASH');

        // And the figure is still on the screen, which is the whole point —
        // a refusal that still loses sight of the money is not a refusal.
        $this->assertSame(2100.0, $this->cashOnTheScreen($cardId));
    }

    public function test_the_refusal_says_how_much_is_in_the_rider_s_pocket(): void
    {
        $cardId = $this->card();
        $this->deliveredForCash($cardId);

        $message = $this->as($this->owner)->deleteJson("/api/v1/riders/{$cardId}")
            ->assertStatus(422)->json('message');

        // A shop cannot act on "this rider has unsettled cash". It can act on
        // a number it can count out of a pocket.
        $this->assertStringContainsString('2,100', (string) $message);
    }

    /**
     * THE DENOMINATOR. Without these two the rule above is satisfied by a
     * delete that refuses everybody, which would be a worse bug than the one
     * it replaced.
     */
    public function test_a_rider_holding_nothing_is_removed(): void
    {
        $cardId = $this->card();

        $this->as($this->owner)->deleteJson("/api/v1/riders/{$cardId}")->assertOk();
        $this->assertNull($this->cashOnTheScreen($cardId));
    }

    /**
     * The rider's cash comes into the drawer of whoever takes it — once.
     *
     * Money pass 2026-10-16 ($11): "Cash received" wrote a settlement and
     * nothing else. The delivered order's sale is rung with no drawer (the
     * rider still has the notes), so 2,048.98 crossed the counter and no
     * drawer heard of it; the till would close that much over.
     */
    public function test_the_cash_a_rider_hands_in_reaches_the_drawer_that_took_it(): void
    {
        $cardId = $this->card();
        $this->as($this->owner)->postJson('/api/v1/pos/session/open', ['opening_float' => 1000])->assertSuccessful();
        $expected = fn (): float => (float) $this->as($this->owner)->getJson('/api/v1/pos/session/report')->assertOk()->json('data.drawer.expected_cash');

        $this->deliveredForCash($cardId);
        // Delivered and rung: still in the rider's pocket, not in this drawer.
        $this->assertEquals(1000, $expected());
        $revenue = (float) Sale::withoutTenancy()->sum('total');

        $this->as($this->owner)->postJson("/api/v1/riders/{$cardId}/settle", ['amount_paid' => 2100])->assertCreated();

        $this->assertEquals(3100, $expected(), 'the cash the rider handed in reached no drawer');
        $movement = CashMovement::withoutTenancy()->where('type', 'rider_in')->sole();
        $this->assertEquals(2100, (float) $movement->amount);
        $this->assertSame('rider_settlement', $movement->source_type);
        // Handing it in is not a second sale.
        $this->assertEquals($revenue, (float) Sale::withoutTenancy()->sum('total'));
    }

    public function test_once_the_cash_is_settled_the_rider_can_go(): void
    {
        $cardId = $this->card();
        $this->deliveredForCash($cardId);

        $this->as($this->owner)->postJson("/api/v1/riders/{$cardId}/settle")->assertCreated();
        $this->assertSame(0.0, $this->cashOnTheScreen($cardId));

        $this->as($this->owner)->deleteJson("/api/v1/riders/{$cardId}")->assertOk();
        $this->assertNull($this->cashOnTheScreen($cardId));
    }

    /**
     * AND THE REASON THE WRONG ROW GETS PRESSED IN THE FIRST PLACE.
     *
     * The riders screen offers Settle cash, Deactivate and Remove. It does not
     * offer a way to change a name or a phone number — yet `PATCH /riders/{id}`
     * has accepted both since the module was written. A shop that typed
     * "Blial" or an old number had exactly one way to correct it: remove the
     * rider and add them again. That is how a row with cash on it gets
     * deleted.
     *
     * The endpoint is asserted here so the panel control added beside it has
     * something that fails when the door closes again.
     */
    public function test_a_rider_s_name_and_number_can_be_corrected(): void
    {
        $cardId = $this->card();

        $this->as($this->owner)->patchJson("/api/v1/riders/{$cardId}", [
            'name' => 'Bilal Khan', 'phone' => '0300-7654321',
        ])->assertOk();

        $this->assertDatabaseHas('riders', [
            'id' => $cardId, 'name' => 'Bilal Khan', 'phone' => '0300-7654321',
        ]);
    }

    // ── Found by the end-to-end run (ORD-000003 / ORD-000004) ──────────

    public function test_the_rider_who_delivered_is_not_the_shops_seller(): void
    {
        $this->deliveredForCash($this->card());

        $sale = Sale::withoutTenancy()->where('tenant_id', $this->shop->id)->latest()->firstOrFail();
        $this->assertNull($sale->created_by, 'the rider was booked as the shop staff who rang the sale');

        $staff = $this->as($this->owner)->getJson('/api/v1/reports/staff?period=daily')->assertOk()->json('data');
        $this->assertStringNotContainsString('Bilal Khan', json_encode($staff));
    }

    public function test_a_shop_that_pressed_out_for_delivery_first_does_not_strand_the_rider(): void
    {
        $cardId = $this->card();
        $order = $this->as($this->customer)->postJson('/api/v1/customer/orders', [
            'shop_slug' => $this->shop->slug, 'fulfillment_type' => 'delivery',
            'delivery_address' => 'House 12, Johar Town, Lahore', 'latitude' => 31.47, 'longitude' => 74.27,
            'payment_method' => 'cod', 'items' => [['product_id' => $this->product->id, 'quantity' => 1]],
        ])->assertCreated()->json('data');
        $this->as($this->owner)->postJson("/api/v1/orders/{$order['id']}/advance", ['status' => 'confirmed'])->assertOk();
        $this->as($this->owner)->postJson("/api/v1/orders/{$order['id']}/assign-rider", ['rider_id' => $cardId])->assertOk();
        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$order['id']}/accept")->assertOk();
        $this->as($this->owner)->postJson("/api/v1/orders/{$order['id']}/advance", ['status' => 'preparing'])->assertOk();
        $this->as($this->owner)->postJson("/api/v1/orders/{$order['id']}/advance", ['status' => 'out_for_delivery'])->assertOk();

        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$order['id']}/pick-up")->assertOk();
        $otp = Order::withoutTenancy()->find($order['id'])->delivery_otp;
        $this->assertNotNull($otp);
        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$order['id']}/deliver", ['code' => $otp])->assertOk();
        $this->assertSame('completed', Order::withoutTenancy()->find($order['id'])->status->value);
    }

    public function test_the_customer_is_sent_the_handover_code(): void
    {
        $this->deliveredForCash($this->card());

        $otp = Order::withoutTenancy()->where('tenant_id', $this->shop->id)->latest()->firstOrFail()->delivery_otp;
        $this->assertTrue(
            AppNotification::query()->where('user_id', $this->customer->id)->where('body', 'like', "%{$otp}%")->exists(),
            'the code push was dropped as a duplicate of the stage push',
        );
    }

    public function test_the_rider_s_screen_says_what_goes_back_and_the_statement_agrees_with_itself(): void
    {
        $cardId = $this->card();
        $this->deliveredForCash($cardId);

        $mine = $this->as($this->rider)->getJson('/api/v1/rider/earnings')->assertOk()->json('data');
        $this->assertArrayHasKey('to_hand_in', $mine);
        $this->assertEqualsWithDelta($mine['cash_in_hand'] - $mine['earned'], $mine['to_hand_in'], 0.001);

        $statement = $this->as($this->owner)->getJson("/api/v1/riders/{$cardId}/statement")->assertOk()->json('data');
        $this->assertEqualsWithDelta($statement['cash_in_hand'], $statement['rider']['cash_in_hand'], 0.001);
        $this->assertSame(1, $statement['rider']['unsettled_orders']);
    }

    public function test_an_order_retried_after_the_shop_paused_comes_back_as_the_order_it_was(): void
    {
        $body = [
            'shop_slug' => $this->shop->slug, 'fulfillment_type' => 'delivery',
            'delivery_address' => 'House 12, Johar Town, Lahore', 'latitude' => 31.47, 'longitude' => 74.27,
            'payment_method' => 'cod', 'items' => [['product_id' => $this->product->id, 'quantity' => 1]],
            'idempotency_key' => 'retry-after-pause-1',
        ];
        $first = $this->as($this->customer)->postJson('/api/v1/customer/orders', $body)->assertCreated()->json('data.id');
        $this->as($this->owner)->postJson('/api/v1/shop/orders/pause', ['minutes' => 30])->assertOk();

        $again = $this->as($this->customer)->postJson('/api/v1/customer/orders', $body);
        $this->assertTrue(in_array($again->status(), [200, 201], true), 'a retry of a placed order was refused as ORDERS_PAUSED');
        $this->assertSame($first, $again->json('data.id'));
    }

    public function test_a_pool_rider_holding_the_cash_limit_is_offered_no_pool_work_until_it_is_raised_or_handed_in(): void
    {
        PlatformSettings::put(['rider_cash_limit' => 2000]);
        $cardId = $this->card();
        $this->as($this->rider)->putJson('/api/v1/rider/pool', ['is_platform' => true])->assertOk();
        $this->deliveredForCash($cardId); // Rs 2,100 at the door — over the limit

        $pool = $this->as($this->customer)->postJson('/api/v1/customer/orders', [
            'shop_slug' => $this->shop->slug, 'fulfillment_type' => 'delivery',
            'delivery_address' => 'House 9, Model Town', 'latitude' => 31.48, 'longitude' => 74.32,
            'items' => [['product_id' => $this->product->id, 'quantity' => 1]],
        ])->assertCreated()->json('data.id');
        $this->as($this->owner)->postJson("/api/v1/orders/{$pool}/advance", ['status' => 'confirmed'])->assertOk();
        $this->as($this->rider)->postJson('/api/v1/rider/ping', ['latitude' => 31.52, 'longitude' => 74.35])->assertOk();

        $board = $this->as($this->rider)->getJson('/api/v1/rider/board')->assertOk()->json('data');
        $this->assertSame('cash_limit', $board['blocked']['code']);
        $this->assertStringContainsString('2,100', $board['blocked']['message']);
        $this->assertNotContains($pool, array_column($board['offers'], 'id'));
        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$pool}/accept")
            ->assertStatus(409)->assertJsonPath('meta.error_code', 'RIDER_CASH_LIMIT');

        PlatformSettings::put(['rider_cash_limit' => 5000]);
        $board = $this->as($this->rider)->getJson('/api/v1/rider/board')->json('data');
        $this->assertNull($board['blocked']);
        $this->assertContains($pool, array_column($board['offers'], 'id'));
        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$pool}/accept")->assertOk();
    }

    public function test_a_pool_rider_who_carried_a_transfer_order_is_paid_their_fee_at_settle(): void
    {
        $this->shop->forceFill(['settings' => array_merge($this->shop->settings ?? [], ['transfer_details' => 'JazzCash 0300 1234567'])])->save();
        $cardId = $this->card();
        $this->as($this->rider)->putJson('/api/v1/rider/pool', ['is_platform' => true])->assertOk();

        // Paid ahead by transfer; the rider takes it from the pool, collects nothing.
        $order = $this->as($this->customer)->postJson('/api/v1/customer/orders', [
            'shop_slug' => $this->shop->slug, 'fulfillment_type' => 'delivery',
            'delivery_address' => 'House 9, Model Town', 'latitude' => 31.48, 'longitude' => 74.32,
            'payment_method' => 'transfer', 'payment_reference' => 'TX-POOL-1',
            'items' => [['product_id' => $this->product->id, 'quantity' => 1]],
        ])->assertCreated()->json('data');
        $this->as($this->owner)->postJson("/api/v1/orders/{$order['id']}/payment-received")->assertOk();
        $this->as($this->owner)->postJson("/api/v1/orders/{$order['id']}/advance", ['status' => 'confirmed'])->assertOk();
        $this->as($this->rider)->postJson('/api/v1/rider/ping', ['latitude' => 31.52, 'longitude' => 74.35])->assertOk();
        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$order['id']}/accept")->assertOk();
        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$order['id']}/pick-up")->assertOk();
        $otp = Order::withoutTenancy()->find($order['id'])->delivery_otp;
        $this->as($this->rider)->postJson("/api/v1/rider/jobs/{$order['id']}/deliver", ['code' => $otp])->assertOk();

        // The rider's screen: nothing in hand, Rs 100 owed to them.
        $earn = $this->as($this->rider)->getJson('/api/v1/rider/earnings')->json('data');
        $this->assertEquals(0, $earn['cash_in_hand']);
        $this->assertEquals(100, $earn['owed_to_you']);
        $this->assertEquals(-100, $earn['to_hand_in']);

        // The shop's statement agrees, and settling pays the rider.
        $statement = $this->as($this->owner)->getJson("/api/v1/riders/{$cardId}/statement")->json('data');
        $this->assertEquals(-100, $statement['to_hand_in']);
        $settled = $this->as($this->owner)->postJson("/api/v1/riders/{$cardId}/settle")->assertCreated()->json('data');
        $this->assertEquals(-100, (float) $settled['amount_paid']);
        $this->assertEquals(100, (float) $settled['rider_earned']);
        $this->assertEquals(0, $this->as($this->rider)->getJson('/api/v1/rider/earnings')->json('data.owed_to_you'));
    }

    public function test_a_hand_in_short_of_what_is_owed_needs_a_reason_and_both_sides_keep_the_receipt(): void
    {
        $cardId = $this->card();
        $this->deliveredForCash($cardId); // the shop's own rider: Rs 2,100 owed

        // The orders list finds the cash in the rider's pocket.
        $pocket = $this->as($this->owner)->getJson('/api/v1/orders?cash_with_rider=1')->assertOk()->json('data');
        $this->assertCount(1, $pocket);
        $this->assertSame([], $this->as($this->owner)->getJson('/api/v1/orders?cash_with_rider=1&payment=transfer')->json('data'));

        $this->as($this->owner)->postJson("/api/v1/riders/{$cardId}/settle", ['amount_paid' => 2000])
            ->assertStatus(422)->assertJsonPath('meta.error_code', 'SETTLE_SHORT_NEEDS_NOTE');

        $this->as($this->owner)->postJson("/api/v1/riders/{$cardId}/settle", ['amount_paid' => 2000, 'note' => 'Rs 100 change given to the customer'])
            ->assertCreated();

        $mine = $this->as($this->owner)->getJson("/api/v1/riders/{$cardId}/settlements")->assertOk()->json('data.0');
        $this->assertEquals(2100, $mine['expected']);
        $this->assertEquals(2000, $mine['amount_paid']);
        $this->assertEquals(100, $mine['short_by']);
        $this->assertSame('Rs 100 change given to the customer', $mine['note']);
        $this->assertNotNull($mine['recorded_by']);

        // The rider's receipt, on their phone.
        $theirs = $this->as($this->rider)->getJson('/api/v1/rider/settlements')->assertOk()->json('data.0');
        $this->assertSame($this->shop->business_name, $theirs['shop']);
        $this->assertEquals(2000, $theirs['amount_paid']);
        $this->assertDatabaseHas('app_notifications', ['user_id' => $this->rider->id, 'type' => 'rider.settled']);

        // And nothing is in the pocket any more.
        $this->assertSame([], $this->as($this->owner)->getJson('/api/v1/orders?cash_with_rider=1')->json('data'));
    }

    public function test_the_orders_list_reads_yesterday_and_the_week_by_the_shops_day(): void
    {
        $order = $this->as($this->customer)->postJson('/api/v1/customer/orders', [
            'shop_slug' => $this->shop->slug, 'fulfillment_type' => 'delivery', 'delivery_address' => 'House 1',
            'items' => [['product_id' => $this->product->id, 'quantity' => 1]],
        ])->assertCreated()->json('data.id');

        $ids = fn (string $when) => array_column($this->as($this->owner)->getJson("/api/v1/orders?when={$when}")->json('data'), 'id');
        $this->assertContains($order, $ids('today'));
        $this->assertNotContains($order, $ids('yesterday'));

        $this->travel(1)->days();
        $this->assertContains($order, $ids('yesterday'));
        $this->assertNotContains($order, $ids('today'));
        $this->assertContains($order, $ids('week'));

        $this->travel(8)->days();
        $this->assertNotContains($order, $ids('week'));
    }
}
