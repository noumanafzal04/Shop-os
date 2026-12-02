<?php

namespace App\Models;

use App\Models\Concerns\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/**
 * The shop counted the cash and took it. See the migration for why nothing
 * else about a rider's money is stored.
 */
class RiderSettlement extends Model
{
    use BelongsToTenant, HasUuids;

    protected $guarded = ['id'];

    protected function casts(): array
    {
        return [
            'cash_collected' => 'decimal:2',
            'rider_earned' => 'decimal:2',
            'amount_paid' => 'decimal:2',
            'orders_count' => 'integer',
            'settled_at' => 'datetime',
        ];
    }

    public function riderProfile(): BelongsTo
    {
        return $this->belongsTo(RiderProfile::class);
    }

    public function rider(): BelongsTo
    {
        return $this->belongsTo(Rider::class);
    }

    public function orders(): HasMany
    {
        return $this->hasMany(Order::class);
    }

    public function settledBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'settled_by');
    }

    public function tenant(): BelongsTo
    {
        return $this->belongsTo(Tenant::class);
    }

    /**
     * WHAT WAS OWED, WHAT CHANGED HANDS — said the same way to the shop and to
     * the rider. `expected` is the cash less the rider's own fees; negative is
     * the shop paying the rider (prepaid pool orders). `short_by` > 0 is a
     * rider who handed in less than was owed — the note says why.
     */
    public function summary(): array
    {
        $expected = round((float) $this->cash_collected - (float) $this->rider_earned, 2);
        $paid = round((float) $this->amount_paid, 2);

        return [
            'id' => $this->id,
            'settled_at' => $this->settled_at?->toIso8601String(),
            'orders_count' => $this->orders_count,
            'cash_collected' => round((float) $this->cash_collected, 2),
            'rider_fees' => round((float) $this->rider_earned, 2),
            'expected' => $expected,
            'amount_paid' => $paid,
            'short_by' => $expected > 0 && $paid < $expected ? round($expected - $paid, 2) : 0.0,
            'note' => $this->note,
            'shop' => $this->relationLoaded('tenant') ? $this->tenant?->business_name : null,
            'rider' => $this->relationLoaded('rider') ? $this->rider?->name : null,
            'recorded_by' => $this->relationLoaded('settledBy') ? $this->settledBy?->name : null,
        ];
    }
}
