import { type PermissionKey } from '@modules/iam/permissions.catalog';
import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';

export const REQUIRED_PERMISSIONS = 'getpack:required-permissions';
export const ANY_PERMISSIONS = 'getpack:any-permissions';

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
 * Requires at least ONE of the listed permissions. Two uses share it: a read that two teams own through
 * their own resources (D-512: the co-funding shares are a promotion fact for Marketing and a payable
 * deduction for Finance), and a handler that scopes what the caller sees by which one they hold (D-469:
 * `sales.pipeline.self` or `sales.pipeline.manage`). Checked by `PermissionGuard` like `@Can()`, which
 * still requires every `@Can` permission next to it; the contract shows them as
 * `x-required-permissions-any`. Never use it for a write that has one owner.
 */
export const CanAny = (...permissions: [PermissionKey, PermissionKey, ...PermissionKey[]]) =>
  applyDecorators(
    SetMetadata(ANY_PERMISSIONS, permissions),
    ApiExtension('x-required-permissions-any', permissions),
  );
