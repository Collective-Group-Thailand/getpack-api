import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  Max,
  Min,
} from 'class-validator';

import { TASK_CODES } from './activity-rewards';

/** P1 earn checklist and packaging profile (API-CHANGES-P1.md; D-475, D-476, D-477). */

/** D-508 adds `claimed_by_company` (a colleague of my verified company earned it; never names who). */
export const TASK_STATUSES = ['todo', 'held', 'done', 'claimed_by_company'] as const;
export const MONTHLY_BOX_VOLUMES = ['lt_500', '500_2000', '2000_10000', 'gt_10000'] as const;
export const PACKAGING_PRODUCT_CATEGORIES = [
  'food',
  'beverage',
  'cosmetics',
  'apparel',
  'electronics',
  'ecommerce',
  'industrial',
  'other',
] as const;
export const SHIP_TO_REGIONS = [
  'bangkok_metro',
  'central',
  'north',
  'northeast',
  'east',
  'west',
  'south',
] as const;

export class EarnTaskDto {
  @ApiProperty({
    enum: TASK_CODES,
    enumName: 'LoyaltyTaskCode',
    example: 'tax_profile',
    description: 'The web owns titles, descriptions and routes (i18n `account.points.tasks.<code>.*`)',
  })
  code!: string;

  @ApiProperty({
    type: 'integer',
    example: 40,
    description: 'Points of the reward: the configured value for todo / held, the points written for done',
  })
  points!: number;

  @ApiProperty({ enum: TASK_STATUSES, enumName: 'LoyaltyTaskStatus', example: 'todo' })
  status!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  doneAt!: string | null;

  @ApiProperty({
    enum: ['duplicate_identity'],
    enumName: 'LoyaltyTaskHeldReason',
    nullable: true,
    example: null,
    description: 'Set when `held` (D-477); the UI shows only "รอตรวจสอบ"',
  })
  heldReason!: string | null;

  @ApiProperty({
    example: true,
    description: 'Exactly one todo task, the one with the most points (ties in `code` order), or none',
  })
  recommended!: boolean;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: null,
    description:
      'P2: when the yearly `data_refresh` is due again once it is done (D-490); null for every other task',
  })
  nextDueAt!: string | null;
}

export class EarnTasksDto {
  @ApiProperty({
    type: [EarnTaskDto],
    description:
      '`todo` and `held` by points desc, then `done` by `doneAt` desc; tasks worth 0 points are omitted',
  })
  tasks!: EarnTaskDto[];

  @ApiProperty({ type: 'integer', example: 56, description: 'Points written for the done tasks' })
  earnedPoints!: number;

  @ApiProperty({
    type: 'integer',
    example: 136,
    description: 'Sum of the todo tasks, capped by `capRemainingPoints`',
  })
  remainingPoints!: number;

  @ApiProperty({
    type: 'integer',
    example: 600,
    description: 'D-476 cap on activity + bonus points in a rolling 365 days',
  })
  capPoints!: number;

  @ApiProperty({ type: 'integer', example: 564 })
  capRemainingPoints!: number;

  @ApiProperty({ example: '2.50', description: 'THB per point (D-131)' })
  pointValue!: string;
}

export const TASKS_EXAMPLE: EarnTasksDto = {
  tasks: [
    {
      code: 'tax_profile',
      points: 40,
      status: 'todo',
      doneAt: null,
      heldReason: null,
      recommended: true,
      nextDueAt: null,
    },
    {
      code: 'address',
      points: 8,
      status: 'held',
      doneAt: null,
      heldReason: 'duplicate_identity',
      recommended: false,
      nextDueAt: null,
    },
    {
      code: 'phone_verified',
      points: 8,
      status: 'done',
      doneAt: '2026-11-02T10:10:00+07:00',
      heldReason: null,
      recommended: false,
      nextDueAt: null,
    },
    {
      code: 'data_refresh',
      points: 12,
      status: 'done',
      doneAt: '2026-11-01T09:00:00+07:00',
      heldReason: null,
      recommended: false,
      nextDueAt: '2027-11-01T09:00:00+07:00',
    },
  ],
  earnedPoints: 68,
  remainingPoints: 136,
  capPoints: 600,
  capRemainingPoints: 564,
  pointValue: '2.50',
};

export class PackagingProfileDto {
  @ApiProperty({
    enum: MONTHLY_BOX_VOLUMES,
    enumName: 'PackagingMonthlyBoxVolume',
    nullable: true,
    example: '500_2000',
    description: 'Boxes per month',
  })
  monthlyBoxVolume!: string | null;

  @ApiProperty({
    enum: PACKAGING_PRODUCT_CATEGORIES,
    enumName: 'PackagingProductCategory',
    isArray: true,
    nullable: true,
    example: ['food', 'cosmetics'],
  })
  productCategories!: string[] | null;

  @ApiProperty({
    enum: SHIP_TO_REGIONS,
    enumName: 'PackagingShipToRegion',
    isArray: true,
    nullable: true,
    example: ['bangkok_metro', 'north'],
  })
  shipToRegions!: string[] | null;

  @ApiProperty({
    type: 'integer',
    isArray: true,
    nullable: true,
    example: [11, 12],
    description: 'Peak months, 1–12',
  })
  peakMonths!: number[] | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    example: true,
    description: 'The PDPA purpose shown on the form was accepted',
  })
  purposeAccepted!: boolean | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-11-04T15:00:00+07:00',
    description: 'The first complete save (earns `earn_packaging_profile` once)',
  })
  completedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2026-11-04T15:00:00+07:00' })
  updatedAt!: string | null;
}

export const PACKAGING_PROFILE_EXAMPLE: PackagingProfileDto = {
  monthlyBoxVolume: '500_2000',
  productCategories: ['food', 'cosmetics'],
  shipToRegions: ['bangkok_metro', 'north'],
  peakMonths: [11, 12],
  purposeAccepted: true,
  completedAt: '2026-11-04T15:00:00+07:00',
  updatedAt: '2026-11-04T15:00:00+07:00',
};

export const EMPTY_PACKAGING_PROFILE_EXAMPLE: PackagingProfileDto = {
  monthlyBoxVolume: null,
  productCategories: null,
  shipToRegions: null,
  peakMonths: null,
  purposeAccepted: null,
  completedAt: null,
  updatedAt: null,
};

export class PutPackagingProfileDto {
  @ApiProperty({ enum: MONTHLY_BOX_VOLUMES, enumName: 'PackagingMonthlyBoxVolume', example: '500_2000' })
  @IsIn(MONTHLY_BOX_VOLUMES)
  monthlyBoxVolume!: (typeof MONTHLY_BOX_VOLUMES)[number];

  @ApiProperty({
    enum: PACKAGING_PRODUCT_CATEGORIES,
    enumName: 'PackagingProductCategory',
    isArray: true,
    minItems: 1,
    maxItems: 8,
    example: ['food', 'cosmetics'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @ArrayUnique()
  @IsIn(PACKAGING_PRODUCT_CATEGORIES, { each: true })
  productCategories!: (typeof PACKAGING_PRODUCT_CATEGORIES)[number][];

  @ApiProperty({
    enum: SHIP_TO_REGIONS,
    enumName: 'PackagingShipToRegion',
    isArray: true,
    minItems: 1,
    maxItems: 7,
    example: ['bangkok_metro', 'north'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsIn(SHIP_TO_REGIONS, { each: true })
  shipToRegions!: (typeof SHIP_TO_REGIONS)[number][];

  @ApiProperty({
    type: 'integer',
    isArray: true,
    maxItems: 12,
    example: [11, 12],
    description: '1–12, may be empty',
  })
  @IsArray()
  @ArrayMaxSize(12)
  @ArrayUnique()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(12, { each: true })
  peakMonths!: number[];

  @ApiProperty({
    type: Boolean,
    example: true,
    description: 'Must be `true`: the PDPA purpose shown on the form',
  })
  @IsBoolean()
  @Equals(true)
  purposeAccepted!: true;
}
