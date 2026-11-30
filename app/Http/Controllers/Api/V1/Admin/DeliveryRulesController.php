<?php

namespace App\Http\Controllers\Api\V1\Admin;

use App\Http\Controllers\Controller;
use App\Support\ApiResponse;
use App\Support\PlatformPause;
use App\Support\PlatformSettings;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;

/**
 * DELIVERY & FEES — the market's rules, set once for every shop that has not
 * set its own: the least a delivery basket may be and what happens below it,
 * the per-km fee, the platform's service fee, the rain-or-rush fee, how long
 * a shop has to accept, and how much cash a pool rider may carry.
 */
class DeliveryRulesController extends Controller
{
    public function show(): JsonResponse
    {
        return ApiResponse::ok($this->current());
    }

    public function update(Request $request): JsonResponse
    {
        $data = $request->validate(PlatformSettings::deliveryRules());

        PlatformSettings::put($data, $request->user()->id);

        return ApiResponse::ok($this->current(), 'Delivery rules saved');
    }

    /** The platform's pause on online orders, as set. */
    public function pause(): JsonResponse
    {
        return ApiResponse::ok(PlatformPause::forAdmin());
    }

    /** Pause online orders — everywhere or in some cities, deliveries only or everything. */
    public function startPause(Request $request): JsonResponse
    {
        $data = $request->validate([
            'reason' => ['required', 'string', 'min:3', 'max:200'],
            'until' => ['nullable', 'date', 'after:now'],
            'delivery_only' => ['required', 'boolean'],
            'city_ids' => ['sometimes', 'array', 'max:200'],
            'city_ids.*' => ['uuid', 'exists:cities,id'],
        ]);

        PlatformPause::start([
            'reason' => $data['reason'],
            'until' => isset($data['until']) ? Carbon::parse($data['until'])->toIso8601String() : null,
            'delivery_only' => (bool) $data['delivery_only'],
            'city_ids' => $data['city_ids'] ?? [],
        ], $request->user()->id);

        return ApiResponse::ok(PlatformPause::forAdmin(), $data['delivery_only'] ? 'Deliveries paused' : 'Online orders paused');
    }

    public function stopPause(Request $request): JsonResponse
    {
        PlatformPause::stop($request->user()->id);

        return ApiResponse::ok(PlatformPause::forAdmin(), 'Online orders are back on');
    }

    /** @return array<string, mixed> */
    private function current(): array
    {
        $all = PlatformSettings::all();

        return array_intersect_key($all, PlatformSettings::deliveryRules()) + ['pause' => PlatformPause::forAdmin()];
    }
}
