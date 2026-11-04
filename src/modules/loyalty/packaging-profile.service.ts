import { type UserActor } from '@common/context/actor';
import { toBangkokIso } from '@common/time/bangkok';
import { PrismaService } from '@database/prisma.service';
import { type PackagingProfile } from '@generated/prisma/client';
import { Injectable } from '@nestjs/common';
import { ActivityLogService } from '@platform/activity/activity-log.service';
import { DomainEvents } from '@platform/domain-events/domain-events.service';

import { type PutPackagingProfileDto } from './activity-rewards.dto';

/**
 * The customer's packaging profile (D-475 `earn_packaging_profile`, API-CHANGES-P1.md): monthly box volume, product
 * categories, ship-to regions and peak months, for demand mapping. Internal data: shown back only to its owner on this
 * endpoint, never on a public response, never exported outside Marketing and Finance (PDPA purpose on the form).
 * The first complete save stamps `completed_at` and emits `customer.packaging_profile_completed` (the reward); later
 * saves emit `customer.packaging_profile_updated`. Activity rows carry no values.
 */
@Injectable()
export class PackagingProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: DomainEvents,
    private readonly activity: ActivityLogService,
  ) {}

  get(userId: bigint): Promise<PackagingProfile | null> {
    return this.prisma.packagingProfile.findUnique({ where: { userId } });
  }

  async put(actor: UserActor, body: PutPackagingProfileDto, now = new Date()): Promise<PackagingProfile> {
    return this.prisma.withTx(async (tx) => {
      const before = await tx.packagingProfile.findUnique({ where: { userId: actor.userId } });
      const data = {
        monthlyBoxVolume: body.monthlyBoxVolume,
        productCategories: [...new Set(body.productCategories)],
        shipToRegions: [...new Set(body.shipToRegions)],
        peakMonths: [...new Set(body.peakMonths)].sort((a, b) => a - b),
        purposeAcceptedAt: now,
      };
      const row = await tx.packagingProfile.upsert({
        where: { userId: actor.userId },
        create: { userId: actor.userId, ...data, completedAt: now },
        update: {
          ...data,
          // Every accepted save is complete (validation): only a profile saved before that rule gets its stamp here.
          ...(before?.completedAt ? {} : { completedAt: now }),
          rowVersion: { increment: 1 },
        },
      });
      const type = before?.completedAt
        ? 'customer.packaging_profile_updated'
        : 'customer.packaging_profile_completed';
      const event = await this.events.record(
        tx,
        {
          type,
          aggregateType: 'customer',
          aggregateId: actor.publicId,
          payload: { customerId: actor.publicId },
        },
        actor,
      );
      await this.activity.record(tx, {
        aggregateType: 'customer',
        aggregatePublicId: actor.publicId,
        action: type,
        messageKey: `activity.${type}`,
        messageParams: {},
        visibility: ['internal', 'customer'],
        domainEventId: event.id,
        actor,
      });
      return row;
    });
  }
}

export function packagingProfileDto(row: PackagingProfile | null) {
  return {
    monthlyBoxVolume: row?.monthlyBoxVolume ?? null,
    productCategories: row?.productCategories ?? null,
    shipToRegions: row?.shipToRegions ?? null,
    peakMonths: row?.peakMonths ?? null,
    purposeAccepted: row ? true : null,
    completedAt: row?.completedAt ? toBangkokIso(row.completedAt) : null,
    updatedAt: row ? toBangkokIso(row.updatedAt) : null,
  };
}
