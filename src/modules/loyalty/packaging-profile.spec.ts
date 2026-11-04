import { profileReady } from '@modules/customers/customers.service';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { PACKAGING_PRODUCT_CATEGORIES, PutPackagingProfileDto } from './activity-rewards.dto';
import { packagingProfileDto } from './packaging-profile.service';

const VALID = {
  monthlyBoxVolume: '500_2000',
  productCategories: ['food', 'cosmetics'],
  shipToRegions: ['bangkok_metro', 'north'],
  peakMonths: [11, 12],
  purposeAccepted: true,
};

const errorsOf = (body: Record<string, unknown>) =>
  validateSync(plainToInstance(PutPackagingProfileDto, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).map((e) => e.property);

describe('packaging profile (API-CHANGES-P1.md, D-475)', () => {
  it('accepts the contract example, with no peak months too', () => {
    expect(errorsOf(VALID)).toEqual([]);
    expect(errorsOf({ ...VALID, peakMonths: [] })).toEqual([]);
    expect(errorsOf({ ...VALID, productCategories: [...PACKAGING_PRODUCT_CATEGORIES] })).toEqual([]);
  });

  it('refuses values outside the contract', () => {
    expect(errorsOf({ ...VALID, monthlyBoxVolume: '100_200' })).toEqual(['monthlyBoxVolume']);
    expect(errorsOf({ ...VALID, productCategories: [] })).toEqual(['productCategories']);
    expect(errorsOf({ ...VALID, productCategories: ['food', 'toys'] })).toEqual(['productCategories']);
    expect(errorsOf({ ...VALID, productCategories: ['food', 'food'] })).toEqual(['productCategories']);
    expect(errorsOf({ ...VALID, shipToRegions: [] })).toEqual(['shipToRegions']);
    expect(errorsOf({ ...VALID, shipToRegions: ['mars'] })).toEqual(['shipToRegions']);
    expect(errorsOf({ ...VALID, peakMonths: [0] })).toEqual(['peakMonths']);
    expect(errorsOf({ ...VALID, peakMonths: [13] })).toEqual(['peakMonths']);
    expect(errorsOf({ ...VALID, peakMonths: [1.5] })).toEqual(['peakMonths']);
    // PDPA: the purpose shown on the form must be accepted.
    expect(errorsOf({ ...VALID, purposeAccepted: false })).toEqual(['purposeAccepted']);
    expect(errorsOf({ ...VALID, purposeAccepted: 'true' })).toEqual(['purposeAccepted']);
    expect(errorsOf({ ...VALID, completedAt: '2026-11-04T15:00:00+07:00' })).toEqual(['completedAt']);
  });

  it('answers null fields before the first save (never 404)', () => {
    expect(packagingProfileDto(null)).toEqual({
      monthlyBoxVolume: null,
      productCategories: null,
      shipToRegions: null,
      peakMonths: null,
      purposeAccepted: null,
      completedAt: null,
      updatedAt: null,
    });
    const at = new Date('2026-11-04T08:00:00Z');
    expect(
      packagingProfileDto({
        userId: 1n,
        monthlyBoxVolume: '500_2000',
        productCategories: ['food'],
        shipToRegions: ['north'],
        peakMonths: [12],
        purposeAcceptedAt: at,
        completedAt: at,
        createdAt: at,
        updatedAt: at,
        rowVersion: 1,
      }),
    ).toMatchObject({ purposeAccepted: true, completedAt: '2026-11-04T15:00:00+07:00' });
  });
});

describe('profile completeness (D-475 customer.profile_completed)', () => {
  const ready = {
    displayName: 'สมชาย ทดสอบ',
    phoneVerifiedAt: new Date(),
    customerProfile: { profileCompletedAt: new Date() },
  };

  it('needs a display name, a verified phone and the customer’s own profile save', () => {
    expect(profileReady(ready)).toBe(true);
    expect(profileReady({ ...ready, displayName: '  ' })).toBe(false);
    expect(profileReady({ ...ready, phoneVerifiedAt: null })).toBe(false);
    expect(profileReady({ ...ready, customerProfile: { profileCompletedAt: null } })).toBe(false);
    expect(profileReady({ ...ready, customerProfile: null })).toBe(false);
  });
});
