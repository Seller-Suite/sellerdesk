import { useLayoutEffect } from 'react';

type FocusCleanup = void | (() => void);

/** Every push the mounted Customers route sent to the router; the synthetic router never navigates anywhere. */
export const routerPush = jest.fn();

const routerApi = { push: routerPush, replace: jest.fn(), back: jest.fn(), navigate: jest.fn() };
let runFocusEffect: (() => FocusCleanup) | undefined;
let focusCleanup: FocusCleanup;
let mountsFocused = true;

/** The `expo-router` surface the Customers route uses: a stable router and a focus effect the test can blur and refocus. */
export const expoRouterModule = {
  useRouter: () => routerApi,
  useFocusEffect: (effect: () => FocusCleanup) =>
    useLayoutEffect(() => {
      runFocusEffect = effect;
      focusCleanup = mountsFocused ? effect() : undefined;
      return () => {
        if (typeof focusCleanup === 'function') focusCleanup();
        focusCleanup = undefined;
      };
    }, [effect]),
};

/** Stacks another screen on top of the route, as Expo Router does when an order opens; wrap the call in act. */
export function blurRoute() {
  if (typeof focusCleanup === 'function') focusCleanup();
  focusCleanup = undefined;
}

/** Returns to the route (the order detail was closed); wrap the call in act. */
export function focusRoute() {
  focusCleanup = runFocusEffect?.();
}

/** Makes the next mounted route start behind another screen: its focus effect does not run until `focusRoute`. */
export function mountRouteUnfocused() {
  mountsFocused = false;
}

/** Clears recorded pushes and the unfocused-mount setting between tests. */
export function resetRouterMock() {
  routerPush.mockReset();
  mountsFocused = true;
}
