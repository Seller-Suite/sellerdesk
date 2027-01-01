import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { onlineManager } from '@tanstack/react-query';
import { Platform } from 'react-native';

import { createStockAdjustmentPermissionKey } from '@/inventory/stockAdjustmentDraft';
import {
  createStockAdjustmentCapability,
  createStockAdjustmentConnectionProof,
  createStockAdjustmentOpenId,
  createStockAdjustmentStock,
  isStockAdjustmentHostAvailable,
  readStockAdjustmentProof,
  readStockWhileConnected,
} from '@/inventory/stockAdjustmentMount/utils';
import type { StockVariant } from '@/inventory/stockWorkspace/types';

let mockMountEnabled = false;
jest.mock('@/inventory/constants', () =>
  Object.defineProperty(
    { ...jest.requireActual('@/inventory/constants') },
    'STOCK_ADJUSTMENT_MOUNT_ENABLED',
    { enumerable: true, get: () => mockMountEnabled }
  )
);

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const VARIANT = '44444444-4444-4444-8444-444444444444';
const permissions = ['products.write', 'products.read'];
const scope = {
  userId: 'TEST-ONLY user',
  sessionId: 'TEST-ONLY session',
  openId: 'open-1',
  workspaceId: WORKSPACE,
  variantId: VARIANT,
};
const variant = {
  id: VARIANT,
  productName: 'TEST-ONLY shirt',
  label: null,
  onHand: 9,
  reserved: 4,
  available: 5,
  version: 3,
} as unknown as StockVariant;
const proof: WorkspaceWriteCapabilities = {
  workspaceId: WORKSPACE,
  memberId: '99999999-9999-4999-8999-999999999999',
  currency: 'INR',
  permissions: ['products.read', 'products.write'],
  canCreateOrder: false,
  canCreateProduct: false,
  canAdjustStock: true,
};

describe('stock adjustment mount utils', () => {
  it('never reuses an opening id', () => {
    expect(createStockAdjustmentOpenId()).not.toBe(createStockAdjustmentOpenId());
  });

  it('tags the loaded variant figures and version for exactly this opening', () => {
    expect(createStockAdjustmentStock(scope, permissions, variant)).toEqual({
      ...scope,
      permissionKey: createStockAdjustmentPermissionKey(permissions),
      version: 3,
      onHand: 9,
      reserved: 4,
      available: 5,
      variantLabel: 'TEST-ONLY shirt · Default variant',
    });
  });

  it('yields no stock when the variant is not loaded or belongs to another opening', () => {
    expect(createStockAdjustmentStock(scope, permissions, undefined)).toBeUndefined();
    expect(
      createStockAdjustmentStock({ ...scope, variantId: 'other' }, permissions, variant)
    ).toBeUndefined();
  });

  it('accepts only a positive proof for the same workspace', () => {
    expect(readStockAdjustmentProof(proof, WORKSPACE)).toBe(proof);
    expect(readStockAdjustmentProof({ ...proof, canAdjustStock: false }, WORKSPACE)).toBeNull();
    expect(readStockAdjustmentProof(proof, '22222222-2222-4222-8222-222222222222')).toBeNull();
    expect(readStockAdjustmentProof(null, WORKSPACE)).toBeNull();
  });

  it('binds the capability to the opening scope and the permission set', () => {
    expect(createStockAdjustmentCapability(scope, permissions)).toEqual({
      ...scope,
      enabled: true,
      permissionKey: createStockAdjustmentPermissionKey(permissions),
    });
  });
});

describe('stock adjustment connection proof', () => {
  const setNavigatorOnline = (online: boolean) =>
    Object.defineProperty(globalThis.navigator, 'onLine', { value: online, configurable: true });
  let platform: { replaceValue: (value: typeof Platform.OS) => unknown; restore: () => void };
  beforeEach(() => {
    platform = jest.replaceProperty(Platform, 'OS', 'web');
    setNavigatorOnline(true);
    onlineManager.setOnline(true);
  });
  afterEach(() => {
    platform.restore();
    Reflect.deleteProperty(globalThis.navigator, 'onLine');
    onlineManager.setOnline(true);
  });

  it('is never proven on native', () => {
    platform.replaceValue('ios');
    expect(createStockAdjustmentConnectionProof().getSnapshot()).toBeNull();
    platform.replaceValue('android');
    expect(createStockAdjustmentConnectionProof().getSnapshot()).toBeNull();
  });

  it('is null while the browser or TanStack reports offline, and unknown is not online', () => {
    const proof = createStockAdjustmentConnectionProof();
    setNavigatorOnline(false);
    expect(proof.getSnapshot()).toBeNull();
    setNavigatorOnline(true);
    onlineManager.setOnline(false);
    expect(proof.getSnapshot()).toBeNull();
    Reflect.deleteProperty(globalThis.navigator, 'onLine');
    onlineManager.setOnline(true);
    expect(proof.getSnapshot()).toBeNull();
  });

  it('keeps one generation while online and never reuses one after an outage', () => {
    const proof = createStockAdjustmentConnectionProof();
    const first = proof.getSnapshot();
    expect(typeof first).toBe('number');
    expect(proof.getSnapshot()).toBe(first);
    setNavigatorOnline(false);
    expect(proof.getSnapshot()).toBeNull();
    setNavigatorOnline(true);
    const second = proof.getSnapshot();
    expect(second).not.toBeNull();
    expect(second).toBeGreaterThan(first as number);
  });

  it('retires a stock preflight immediately if its connection is lost before the query settles', async () => {
    const proof = createStockAdjustmentConnectionProof();
    const generation = proof.getSnapshot()!;
    let finish!: (value: string) => void;
    const read = jest.fn(() => new Promise<string>((resolve) => (finish = resolve)));
    const pending = readStockWhileConnected(proof, generation, read);
    onlineManager.setOnline(false);
    expect(await pending).toBeUndefined();
    onlineManager.setOnline(true);
    finish('late');
    expect(await readStockWhileConnected(proof, generation, read)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('notifies subscribers on a TanStack transition, retires a same-tick outage and releases when the last subscriber leaves', () => {
    const proof = createStockAdjustmentConnectionProof();
    const before = proof.getSnapshot();
    const listener = jest.fn();
    const other = jest.fn();
    const stop = proof.subscribe(listener);
    const stopOther = proof.subscribe(other);
    onlineManager.setOnline(false);
    expect(listener).toHaveBeenCalled();
    expect(proof.getSnapshot()).toBeNull();
    onlineManager.setOnline(true);
    expect(proof.getSnapshot()).toBeGreaterThan(before as number);
    stop();
    listener.mockClear();
    other.mockClear();
    onlineManager.setOnline(false);
    expect(listener).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalled();
    stopOther();
    other.mockClear();
    onlineManager.setOnline(true);
    expect(other).not.toHaveBeenCalled();
  });
});

describe('stock adjustment host availability', () => {
  let platform: { replaceValue: (value: typeof Platform.OS) => unknown; restore: () => void };
  beforeEach(() => {
    platform = jest.replaceProperty(Platform, 'OS', 'web');
  });
  afterEach(() => {
    platform.restore();
    mockMountEnabled = false;
  });

  it.each(['web', 'ios', 'android'] as const)('is off by default on %s', (os) => {
    platform.replaceValue(os);
    expect(isStockAdjustmentHostAvailable()).toBe(false);
  });

  it('is on only for web while the staged flag is on', () => {
    mockMountEnabled = true;
    expect(isStockAdjustmentHostAvailable()).toBe(true);
    platform.replaceValue('ios');
    expect(isStockAdjustmentHostAvailable()).toBe(false);
    platform.replaceValue('android');
    expect(isStockAdjustmentHostAvailable()).toBe(false);
  });

  it('ships with the staged flag hard off', () => {
    expect(
      jest.requireActual<typeof import('@/inventory/constants')>('@/inventory/constants')
        .STOCK_ADJUSTMENT_MOUNT_ENABLED
    ).toBe(false);
  });
});
