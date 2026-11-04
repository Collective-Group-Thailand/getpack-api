import { PageQuery } from '@common/pagination/pagination.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UserRefDto } from '@platform/approvals/approvals.dto';
import {
  ArrayMaxSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/** P2 engagement surfaces (API-CHANGES-P2.md "Data refresh", "Showcase consent"; D-490). */

/** The PDPA consent text the showcase form shows; a grant of an older version is refused (`showcase.text_outdated`). */
export const SHOWCASE_CONSENT_TEXT_VERSION = '2026-11-v1';
export const SHOWCASE_SCOPES = ['brand_name', 'logo', 'packaging_photos', 'review_quote'] as const;
export type ShowcaseScope = (typeof SHOWCASE_SCOPES)[number];

export class DataRefreshCompanyDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000c0001' })
  id!: string;

  @ApiProperty({ example: 'บริษัท ตัวอย่าง จำกัด' })
  legalName!: string;
}

export class DataRefreshTaxProfileDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000c0101' })
  id!: string;

  @ApiProperty({ example: 'บริษัท ตัวอย่าง จำกัด (สำนักงานใหญ่)' })
  label!: string;
}

export class DataRefreshAddressDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000c0201' })
  id!: string;

  @ApiProperty({ example: 'คลังสินค้า บางนา' })
  label!: string;

  @ApiProperty({ example: true })
  isDefault!: boolean;
}

export class DataRefreshDto {
  @ApiProperty({ example: true, description: 'Never confirmed, or the last confirmation is 12 months old' })
  due!: boolean;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  lastConfirmedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  nextDueAt!: string | null;

  @ApiProperty({
    type: 'integer',
    example: 12,
    description:
      'Points confirming earns now (THB 30); 0 when it was already earned within 12 months or the D-476 cap is reached',
  })
  rewardPoints!: number;

  @ApiProperty({ type: DataRefreshCompanyDto, nullable: true })
  company!: DataRefreshCompanyDto | null;

  @ApiProperty({ type: [DataRefreshTaxProfileDto] })
  taxProfiles!: DataRefreshTaxProfileDto[];

  @ApiProperty({ type: [DataRefreshAddressDto] })
  addresses!: DataRefreshAddressDto[];
}

export const DATA_REFRESH_EXAMPLE: DataRefreshDto = {
  due: true,
  lastConfirmedAt: null,
  nextDueAt: null,
  rewardPoints: 12,
  company: { id: '0192f3a0-7c1e-7d2a-9b1f-0000000c0001', legalName: 'บริษัท ตัวอย่าง จำกัด' },
  taxProfiles: [{ id: '0192f3a0-7c1e-7d2a-9b1f-0000000c0101', label: 'บริษัท ตัวอย่าง จำกัด (สำนักงานใหญ่)' }],
  addresses: [{ id: '0192f3a0-7c1e-7d2a-9b1f-0000000c0201', label: 'คลังสินค้า บางนา', isDefault: true }],
};

export class ConfirmDataRefreshDto {
  @ApiProperty({ example: true, description: 'Must be true' })
  @IsBoolean()
  @Equals(true)
  confirmed!: boolean;
}

export class ShowcaseConsentDto {
  @ApiProperty({
    enum: ['none', 'requested', 'approved', 'rejected', 'withdrawn'],
    enumName: 'ShowcaseConsentStatus',
    example: 'requested',
  })
  status!: string;

  @ApiProperty({
    enum: SHOWCASE_SCOPES,
    enumName: 'ShowcaseScope',
    isArray: true,
    example: ['brand_name', 'packaging_photos'],
  })
  scope!: string[];

  @ApiProperty({ example: '2026-11-v1', description: 'The consent text version (current one when `none`)' })
  consentTextVersion!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2026-11-04T15:00:00+07:00' })
  requestedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  decidedAt!: string | null;

  @ApiProperty({
    type: 'integer',
    example: 40,
    description: 'The reward on approval (THB 100), or what was earned; 0 when the D-476 cap leaves no room',
  })
  rewardPoints!: number;
}

export const SHOWCASE_CONSENT_EXAMPLE: ShowcaseConsentDto = {
  status: 'requested',
  scope: ['brand_name', 'packaging_photos'],
  consentTextVersion: '2026-11-v1',
  requestedAt: '2026-11-04T15:00:00+07:00',
  decidedAt: null,
  rewardPoints: 40,
};

export class PutShowcaseConsentDto {
  @ApiProperty({ example: true, description: '`false` withdraws (never reverses the reward)' })
  @IsBoolean()
  granted!: boolean;

  @ApiPropertyOptional({
    enum: SHOWCASE_SCOPES,
    enumName: 'ShowcaseScope',
    isArray: true,
    example: ['brand_name', 'packaging_photos'],
    description: 'Required when granting',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsIn(SHOWCASE_SCOPES, { each: true })
  scope?: string[];

  @ApiPropertyOptional({ example: '2026-11-v1', description: 'The PDPA text version shown; required when granting' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  consentTextVersion?: string;
}

export class AdminShowcaseConsentDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000c3001' })
  id!: string;

  @ApiProperty({ type: UserRefDto })
  customer!: UserRefDto;

  @ApiProperty({ type: String, nullable: true, example: 'บริษัท ตัวอย่าง จำกัด' })
  companyName!: string | null;

  @ApiProperty({ enum: ['approved', 'withdrawn'], enumName: 'ShowcaseListStatus', example: 'approved' })
  status!: string;

  @ApiProperty({ enum: SHOWCASE_SCOPES, enumName: 'ShowcaseScope', isArray: true, example: ['brand_name'] })
  scope!: string[];

  @ApiProperty({ example: false, description: 'Withdrawn: "ห้ามใช้" — no material may be used' })
  doNotUse!: boolean;

  @ApiProperty({ example: '2026-11-v1' })
  consentTextVersion!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2026-11-05T10:00:00+07:00' })
  decidedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  withdrawnAt!: string | null;
}

export const ADMIN_SHOWCASE_EXAMPLE: AdminShowcaseConsentDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000c3001',
  customer: { id: '0192f3a0-7c1e-7d2a-9b1f-0000000e0009', displayName: 'สมหญิง ทดสอบ' },
  companyName: 'บริษัท ตัวอย่าง จำกัด',
  status: 'approved',
  scope: ['brand_name', 'packaging_photos'],
  doNotUse: false,
  consentTextVersion: '2026-11-v1',
  decidedAt: '2026-11-05T10:00:00+07:00',
  withdrawnAt: null,
};

export class ShowcaseListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['approved', 'withdrawn'], enumName: 'ShowcaseListStatus' })
  @IsOptional()
  @IsIn(['approved', 'withdrawn'])
  status?: 'approved' | 'withdrawn';
}
