<?php

namespace App\Support;

use App\Exceptions\DomainException;
use App\Models\City;
use App\Models\Tenant;
use Illuminate\Support\Carbon;

/**
 * THE PLATFORM PAUSES ONLINE ORDERS — rain, a strike, a storm, a city shut.
 *
 * "admin b sb shops ko bnd kr skta hai? online delivery k liye? like rainy
 * days? … online shops ko sirf."
 *
 * One switch the admin holds, above every shop's own Busy button:
 *
 *   delivery_only  true  → deliveries stop; customers may still COLLECT
 *                  false → no online orders at all
 *   city_ids       []    → everywhere; otherwise only shops in those cities
 *   until          null  → until the admin switches it off; else it ends itself
 *   reason               → what the customer reads ("Heavy rain — riders are
 *                          off the road until 6 pm")
 *
 * Only ONLINE orders — the marketplace and the apps. A shop's own counter, its
 * phone and WhatsApp orders, and the till are never touched: the platform has
 * no business closing somebody's shop door.
 */
final class PlatformPause
{
    public const KEY = 'online_pause';

    /** @return array{reason: string, until: ?string, delivery_only: bool, city_ids: list<string>}|null */
    public static function current(): ?array
    {
        $p = PlatformSettings::get(self::KEY);
        if (! is_array($p) || empty($p['on'])) {
            return null;
        }
        if (! empty($p['until'])) {
            try {
                if (Carbon::parse($p['until'])->isPast()) {
                    return null; // it ended itself
                }
            } catch (\Throwable) {
                return null;
            }
        }

        return [
            'reason' => (string) ($p['reason'] ?? ''),
            'until' => $p['until'] ?? null,
            'delivery_only' => (bool) ($p['delivery_only'] ?? true),
            'city_ids' => array_values(array_map('strval', (array) ($p['city_ids'] ?? []))),
        ];
    }

    /** The pause that covers shops in this city, if one does (null city = only a pause everywhere). */
    public static function forCity(?string $cityId): ?array
    {
        $p = self::current();
        if ($p === null) {
            return null;
        }
        if ($p['city_ids'] !== [] && ($cityId === null || ! in_array($cityId, $p['city_ids'], true))) {
            return null;
        }

        return $p;
    }

    /** Refuses an ONLINE order the pause covers. Counter orders never come here. */
    public static function assertTakes(Tenant $shop, string $fulfillment): void
    {
        $p = self::forCity($shop->city_id);
        if ($p === null) {
            return;
        }
        if ($p['delivery_only'] && $fulfillment !== 'delivery') {
            return; // collecting it is still fine
        }

        $when = $p['until'] !== null ? ' until '.Carbon::parse($p['until'])->setTimezone(ShopTime::zone($shop))->format('g:i a') : ' for now';
        $what = $p['delivery_only'] ? 'Deliveries are paused' : 'Online orders are paused';

        throw DomainException::unprocessable(
            trim($what.$when.'. '.$p['reason']).($p['delivery_only'] ? ' You can still order for pickup.' : ''),
            'PLATFORM_PAUSED',
        );
    }

    /** What a screen shows: the pause, said for a customer, or null. */
    public static function said(?string $cityId): ?array
    {
        $p = self::forCity($cityId);
        if ($p === null) {
            return null;
        }

        return [
            'delivery_only' => $p['delivery_only'],
            'reason' => $p['reason'],
            'until' => $p['until'],
        ];
    }

    /** @param array{reason: string, until?: ?string, delivery_only?: bool, city_ids?: list<string>} $pause */
    public static function start(array $pause, ?string $userId): void
    {
        PlatformSettings::put([self::KEY => [
            'on' => true,
            'reason' => trim($pause['reason']),
            'until' => $pause['until'] ?? null,
            'delivery_only' => (bool) ($pause['delivery_only'] ?? true),
            'city_ids' => array_values($pause['city_ids'] ?? []),
            'started_at' => now()->toIso8601String(),
        ]], $userId);
    }

    public static function stop(?string $userId): void
    {
        PlatformSettings::put([self::KEY => null], $userId);
    }

    /** For the admin: the pause as set, with city names. */
    public static function forAdmin(): array
    {
        $p = self::current();
        if ($p === null) {
            return ['active' => false];
        }

        return ['active' => true] + $p + [
            'cities' => $p['city_ids'] === [] ? [] : City::query()->whereIn('id', $p['city_ids'])->orderBy('name')->get(['id', 'name'])->map->only(['id', 'name'])->all(),
        ];
    }
}
