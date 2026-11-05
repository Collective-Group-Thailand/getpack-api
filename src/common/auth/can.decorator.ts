import { type PermissionKey } from '@modules/iam/permissions.catalog';
import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';

export const REQUIRED_PERMISSIONS = 'getpack:required-permissions';
export const ANY_OF_PERMISSIONS = 'getpack:any-of-permissions';

/**
 * Requires every listed permission (`resource.action`, D-140). Checked by `PermissionGuard` after
 * authentication; a denial is 403 `auth.forbidden` and an audit row. The permissions also appear in
 * the contract as `x-required-permissions` so the frontend can hide what a user cannot do.
 */
export const Can = (...permissions: PermissionKey[]) =>
  applyDecorators(
    SetMetadata(REQUIRED_PERMISSIONS, permissions),
    ApiExtension('x-required-permissions', permissions),
  );

/**
 * Requires at least one of the listed permissions — for a read that two teams own through their
 * own resources (D-512: the co-funding shares are a promotion fact for Marketing and a payable
 * deduction for Finance). Checked by `PermissionGuard` like `@Can`; in the contract as
 * `x-required-permissions-any`. Never use it for a write: a write has one owner.
 */
export const CanAny = (...permissions: [PermissionKey, PermissionKey, ...PermissionKey[]]) =>
  applyDecorators(
    SetMetadata(ANY_OF_PERMISSIONS, permissions),
    ApiExtension('x-required-permissions-any', permissions),
  );
