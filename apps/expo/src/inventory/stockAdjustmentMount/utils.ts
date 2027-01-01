import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { onlineManager } from '@tanstack/react-query';
import { Platform } from 'react-native';

import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { STOCK_ADJUSTMENT_MOUNT_ENABLED } from '../constants';

import type { StockAdjustmentScope, StockAdjustmentStock } from '../stockAdjustmentDraft';
import { createStockAdjustmentPermissionKey } from '../stockAdjustmentDraft';
import type { StockAdjustmentCapability } from '../stockAdjustmentSubmission/types';
import type { StockVariant } from '../stockWorkspace/types';
import { describeStockVariant } from '../stockWorkspace/utils';

let openingSerial = 0;

/** Returns an identity no earlier opening in this runtime has used, so a terminal opening is never reused. */
export function createStockAdjustmentOpenId(): string {
  openingSerial += 1;
  return `stock-adjustment-opening-${openingSerial}`;
}

/** Tags the loaded variant's authoritative figures and version for exactly this opening; undefined when no variant is loaded. */
export function createStockAdjustmentStock(
  scope: StockAdjustmentScope,
  permissions: readonly string[],
  variant: StockVariant | undefined
): StockAdjustmentStock | undefined {
  if (!variant || variant.id !== scope.variantId) return undefined;
  return {
    ...scope,
    permissionKey: createStockAdjustmentPermissionKey(permissions),
    version: variant.version,
    onHand: variant.onHand,
    reserved: variant.reserved,
    available: variant.available,
    variantLabel: `${variant.productName} · ${describeStockVariant(variant)}`,
  };
}

/** Accepts only a positive proof for this workspace; the flag being off or anything unknown yields no capability. */
export function readStockAdjustmentProof(
  capability: WorkspaceWriteCapabilities | null,
  workspaceId: string
): WorkspaceWriteCapabilities | null {
  return capability?.canAdjustStock === true && capability.workspaceId === workspaceId
    ? capability
    : null;
}

/** Tags a current server proof for this exact opening and permission set. */
export function createStockAdjustmentCapability(
  scope: StockAdjustmentScope,
  permissions: readonly string[]
): StockAdjustmentCapability {
  return {
    ...scope,
    enabled: true,
    permissionKey: createStockAdjustmentPermissionKey(permissions),
  };
}

/** The adjustment host exists only on web and only while the staged flag is on; native is false because its connectivity is unproven. */
export function isStockAdjustmentHostAvailable(): boolean {
  return STOCK_ADJUSTMENT_MOUNT_ENABLED && Platform.OS === 'web';
}

/** True only for a browser that reports itself online and that TanStack agrees is online; native and non-browser hosts are never proven. */
function isBrowserOnline(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    navigator.onLine === true &&
    onlineManager.isOnline()
  );
}

/**
 * Authoritative connection proof for the capability reader. It is null while the browser is offline or unknown (always on
 * native) and otherwise a generation that grows on every offline-to-online transition and is never reused, so a callback
 * kept from before an outage can never be mistaken for the recovered connection.
 */
export function createStockAdjustmentConnectionProof(): CapabilityConnectionProof {
  let generation = 0;
  let wasOnline = false;
  const listeners = new Set<() => void>();
  /** Reads connectivity and advances the generation on a transition to online. */
  const observe = () => {
    const online = isBrowserOnline();
    if (online && !wasOnline) generation += 1;
    wasOnline = online;
    return online;
  };
  /** Re-reads connectivity, then tells every subscriber so each can retire any proof it held. */
  const notifyAll = () => {
    observe();
    listeners.forEach((listener) => listener());
  };
  let detach: (() => void) | undefined;
  /** Attaches the browser and TanStack connectivity listeners once, while at least one subscriber exists. */
  const attach = () => {
    const stopOnline = onlineManager.subscribe(notifyAll);
    const canListen =
      typeof window !== 'undefined' && typeof window.addEventListener === 'function';
    if (canListen) {
      window.addEventListener('online', notifyAll);
      window.addEventListener('offline', notifyAll);
    }
    return () => {
      stopOnline();
      if (canListen) {
        window.removeEventListener('online', notifyAll);
        window.removeEventListener('offline', notifyAll);
      }
    };
  };
  return {
    getSnapshot: () => (observe() ? generation : null),
    subscribe: (listener) => {
      listeners.add(listener);
      detach ??= attach();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          detach?.();
          detach = undefined;
        }
      };
    },
  };
}

/** Retire a preflight immediately on connection loss rather than waiting for a paused query to resume. */
export async function readStockWhileConnected<T>(
  connection: CapabilityConnectionProof,
  generation: number,
  read: () => Promise<T>
): Promise<T | undefined> {
  if (connection.getSnapshot() !== generation) return undefined;
  let stop = () => {};
  const interrupted = new Promise<undefined>((resolve) => {
    stop = connection.subscribe(() => {
      if (connection.getSnapshot() !== generation) resolve(undefined);
    });
  });
  try {
    if (connection.getSnapshot() !== generation) return undefined;
    const value = await Promise.race([read(), interrupted]);
    return connection.getSnapshot() === generation ? value : undefined;
  } finally {
    stop();
  }
}
