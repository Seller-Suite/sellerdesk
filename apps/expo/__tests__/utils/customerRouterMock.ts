import { useLayoutEffect } from 'react';

type FocusCleanup = void | (() => void);
type FocusRegistration = {
  effect: () => FocusCleanup;
  cleanup: FocusCleanup;
  active: boolean;
};

/** Every push the mounted Customers route sent to the router; the synthetic router never navigates anywhere. */
export const routerPush = jest.fn();

const routerApi = { push: routerPush, replace: jest.fn(), back: jest.fn(), navigate: jest.fn() };
const registrations = new Set<FocusRegistration>();
let routeFocused = true;

function start(registration: FocusRegistration) {
  if (registration.active) return;
  registration.active = true;
  registration.cleanup = registration.effect();
}
function stop(registration: FocusRegistration) {
  if (!registration.active) return;
  registration.active = false;
  if (typeof registration.cleanup === 'function') registration.cleanup();
  registration.cleanup = undefined;
}

/** A stable router with independent focus listeners; nested order/invoice hooks must not replace each other. */
export const expoRouterModule = {
  useRouter: () => routerApi,
  useFocusEffect: (effect: () => FocusCleanup) =>
    useLayoutEffect(() => {
      const registration: FocusRegistration = { effect, cleanup: undefined, active: false };
      registrations.add(registration);
      if (routeFocused) start(registration);
      return () => {
        stop(registration);
        registrations.delete(registration);
      };
    }, [effect]),
};

/** Stacks another screen on top of the route; every registered focus listener is retired. Wrap in act. */
export function blurRoute() {
  routeFocused = false;
  for (const registration of [...registrations]) stop(registration);
}

/** Returns to the route, publishing a fresh focus receipt for each mounted listener. Wrap in act. */
export function focusRoute() {
  routeFocused = true;
  for (const registration of [...registrations]) start(registration);
}

/** Makes the next mounted route start behind another screen, until focusRoute is called. */
export function mountRouteUnfocused() {
  routeFocused = false;
}

/** Clears recorded pushes and restores the initial focus state between tests. */
export function resetRouterMock() {
  routerPush.mockReset();
  registrations.clear();
  routeFocused = true;
}
