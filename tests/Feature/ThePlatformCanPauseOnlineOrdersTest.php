<?php

namespace Tests\Feature;

use App\Models\City;
use App\Models\Product;
use App\Models\Tenant;
use App\Models\User;
use App\Support\BusinessTypes;
use App\Support\Permissions;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Routing\Middleware\ThrottleRequests;
use Tests\TestCase;

/**
 * THE PLATFORM CAN PAUSE ONLINE ORDERS — "rainy days, or any other situation".
 *
 *  - deliveries only (collecting still works) or every online order
 *  - everywhere, or only shops in the cities chosen
 *  - until a time (it ends itself) or until switched off
 *  - the shop's own counter and phone orders are never touched
 *  - the customer is told on the home screen and the shop page first
 */
class ThePlatformCanPauseOnlineOrdersTest extends TestCase
{
    use RefreshDatabase;

    private City $lahore;

    private City $karachi;

    private Tenant $shop;

    private Tenant $elsewhere;

    private User $owner;

    private User $customer;

    private User $desk;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutMiddleware(ThrottleRequests::class);
        $this->lahore = City::query()->create(['name' => 'Lahore', 'is_active' => true, 'latitude' => 31.52, 'longitude' => 74.35]);
        $this->karachi = City::query()->create(['name' => 'Karachi', 'is_active' => true, 'latitude' => 24.86, 'longitude' => 67.0]);
        $make = fn (City $c) => Tenant::factory()->create([
            'online_shop_enabled' => true, 'setup_completed' => true, 'city_id' => $c->id,
            'business_type' => 'grocery', 'features' => BusinessTypes::defaultFeatures('grocery'), 'delivery_fee' => 100,
            'settings' => ['pickup_enabled' => true, 'delivery_enabled' => true],
        ]);
        $this->shop = $make($this->lahore);
        $this->elsewhere = $make($this->karachi);
        $this->owner = User::factory()->shopOwner($this->shop)->create();
        $this->customer = User::factory()->create();
        $this->desk = User::factory()->adminStaff([Permissions::ORDERS_OVERSEE])->create();
    }

    private function as(User $user): static
    {
        $this->app['auth']->forgetGuards();

        return $this->withToken($user->createToken('t', ['access'])->plainTextToken);
    }

    private function order(Tenant $shop, string $how = 'delivery')
    {
        $item = Product::withoutTenancy()->create(['tenant_id' => $shop->id, 'type' => 'product', 'name' => 'Rice '.uniqid(), 'price' => 1000, 'stock_quantity' => 50]);

        return $this->as($this->customer)->postJson('/api/v1/customer/orders', [
            'shop_slug' => $shop->slug, 'fulfillment_type' => $how,
            'delivery_address' => $how === 'delivery' ? 'House 1' : null,
            'items' => [['product_id' => $item->id, 'quantity' => 1]],
        ]);
    }

    private function pause(array $body)
    {
        return $this->as($this->desk)->postJson('/api/v1/admin/online-pause', $body + ['reason' => 'Heavy rain — riders are off the road.']);
    }

    public function test_deliveries_pause_and_collecting_still_works(): void
    {
        $this->pause(['delivery_only' => true])->assertOk()->assertJsonPath('data.active', true);

        $this->order($this->shop)->assertStatus(422)->assertJsonPath('meta.error_code', 'PLATFORM_PAUSED')
            ->assertJsonPath('message', 'Deliveries are paused for now. Heavy rain — riders are off the road. You can still order for pickup.');
        $this->order($this->shop, 'pickup')->assertCreated();
    }

    public function test_everything_online_can_pause_but_never_the_shops_own_orders(): void
    {
        $this->pause(['delivery_only' => false])->assertOk();

        $this->order($this->shop, 'pickup')->assertStatus(422)->assertJsonPath('meta.error_code', 'PLATFORM_PAUSED');

        $item = Product::withoutTenancy()->create(['tenant_id' => $this->shop->id, 'type' => 'product', 'name' => 'Phone rice', 'price' => 500, 'stock_quantity' => 5]);
        $this->as($this->owner)->postJson('/api/v1/orders', [
            'fulfillment_type' => 'delivery', 'delivery_address' => 'Round the corner',
            'customer_name' => 'Caller', 'customer_phone' => '03001234567',
            'items' => [['product_id' => $item->id, 'quantity' => 1]],
        ])->assertCreated();
    }

    public function test_only_the_cities_chosen_and_only_until_the_time_given(): void
    {
        $this->pause(['delivery_only' => true, 'city_ids' => [$this->lahore->id], 'until' => now()->addHours(2)->toIso8601String()])->assertOk();

        $this->order($this->shop)->assertStatus(422);
        $this->order($this->elsewhere)->assertCreated();

        $this->travel(3)->hours();
        $this->order($this->shop)->assertCreated();
        $this->assertFalse($this->as($this->desk)->getJson('/api/v1/admin/online-pause')->json('data.active'));
    }

    public function test_the_customer_is_told_before_filling_a_basket_and_it_switches_off(): void
    {
        $this->pause(['delivery_only' => true, 'city_ids' => [$this->lahore->id]])->assertOk();

        $home = $this->getJson('/api/v1/marketplace/home?city_id='.$this->lahore->id)->assertOk()->json('data.pause');
        $this->assertSame('Heavy rain — riders are off the road.', $home['reason']);
        $this->assertTrue($home['delivery_only']);
        $this->assertNull($this->getJson('/api/v1/marketplace/home?city_id='.$this->karachi->id)->json('data.pause'));
        $this->assertNotNull($this->getJson("/api/v1/marketplace/shops/{$this->shop->slug}")->json('data.platform_pause'));

        $this->as($this->desk)->deleteJson('/api/v1/admin/online-pause')->assertOk()->assertJsonPath('data.active', false);
        $this->order($this->shop)->assertCreated();
    }

    public function test_only_the_desk_may_pause_and_it_must_say_why(): void
    {
        $this->as($this->owner)->postJson('/api/v1/admin/online-pause', ['reason' => 'x', 'delivery_only' => true])->assertForbidden();
        $this->as($this->desk)->postJson('/api/v1/admin/online-pause', ['delivery_only' => true])->assertStatus(422)->assertJsonValidationErrors('reason');
        $this->as($this->desk)->postJson('/api/v1/admin/online-pause', ['reason' => 'Rain', 'delivery_only' => true, 'until' => now()->subHour()->toIso8601String()])
            ->assertStatus(422)->assertJsonValidationErrors('until');
    }
}
