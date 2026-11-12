import { ANY_OF_PERMISSIONS, REQUIRED_PERMISSIONS } from '@common/auth/can.decorator';
import { RequestContext } from '@common/context/request-context';
import { AdminLoyaltyAnalyticsController } from '@modules/loyalty/loyalty.controller';
import { AdminCofundingContributionsController } from '@modules/promotions/cofunding/cofunding.controller';
import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { PermissionGuard } from './permission.guard';
import { ROLES } from './roles.catalog';

type Handler = (...args: never[]) => unknown;

const grantsOf = (role: string): Set<string> =>
  new Set<string>(ROLES.find((r) => r.key === role)!.permissions as readonly string[]);

function contextFor(controller: new (...args: never[]) => unknown, handler: Handler): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => ({ method: 'GET', route: { path: '/' } }) }),
  } as unknown as ExecutionContext;
}

/** The guard as the app runs it, for a user who holds exactly `held`. */
function canOpen(held: Set<string>, controller: new (...args: never[]) => unknown, handler: Handler) {
  const audit = { recordStandalone: jest.fn().mockResolvedValue(undefined) };
  const resolver = { forUser: jest.fn().mockResolvedValue({ permissions: held }) };
  const guard = new PermissionGuard(new Reflector(), resolver as never, audit as never);
  const actor = { type: 'user' as const, userId: 1n, publicId: 'u', audience: 'staff' as const, scopes: [] };
  return {
    audit,
    run: () => RequestContext.run({ actor }, () => guard.canActivate(contextFor(controller, handler))),
  };
}

describe('PermissionGuard — Finance reads the co-funding shares (D-512)', () => {
  const contributions = [
    AdminCofundingContributionsController,
    AdminCofundingContributionsController.prototype.list as Handler,
  ] as const;
  const funding = [
    AdminLoyaltyAnalyticsController,
    AdminLoyaltyAnalyticsController.prototype.funding as Handler,
  ] as const;

  it('declares the contributions list as promotions.read or payables.read, the funding split as loyalty.read', () => {
    expect(Reflect.getMetadata(ANY_OF_PERMISSIONS, contributions[1])).toEqual([
      'promotions.read',
      'payables.read',
    ]);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS, contributions[1])).toBeUndefined();
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS, funding[1])).toEqual(['loyalty.read']);
  });

  it.each(['finance', 'finance_manager', 'marketing'])('opens both reads for %s', async (role) => {
    await expect(canOpen(grantsOf(role), ...contributions).run()).resolves.toBe(true);
    await expect(canOpen(grantsOf(role), ...funding).run()).resolves.toBe(true);
  });

  it('keeps Finance read-only on co-funding and the programme', () => {
    for (const role of ['finance', 'finance_manager']) {
      const held = [...grantsOf(role)];
      expect([role, held.filter((p) => p.startsWith('promotions.') && p !== 'promotions.read')]).toEqual([
        role,
        [],
      ]);
      expect(held.filter((p) => p.startsWith('factory_cofunding.'))).toEqual([]);
    }
  });

  it('refuses a role with neither permission (support) and audits the denial', async () => {
    const cs = grantsOf('cs');
    expect(cs.has('promotions.read') || cs.has('payables.read')).toBe(false);
    const { run, audit } = canOpen(cs, ...contributions);
    await expect(run()).rejects.toMatchObject({ code: 'auth.forbidden' });
    expect(audit.recordStandalone).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.permission_denied',
        data: expect.objectContaining({ missing: ['promotions.read', 'payables.read'] }),
      }),
    );
  });

  it('still requires every @Can permission next to the any-of list', async () => {
    const handler = (() => undefined) as Handler;
    Reflect.defineMetadata(REQUIRED_PERMISSIONS, ['ledger.read'], handler);
    Reflect.defineMetadata(ANY_OF_PERMISSIONS, ['promotions.read', 'payables.read'], handler);
    class Probe {}
    await expect(canOpen(new Set(['payables.read']), Probe, handler).run()).rejects.toMatchObject({
      code: 'auth.forbidden',
    });
    await expect(canOpen(new Set(['payables.read', 'ledger.read']), Probe, handler).run()).resolves.toBe(
      true,
    );
  });
});
