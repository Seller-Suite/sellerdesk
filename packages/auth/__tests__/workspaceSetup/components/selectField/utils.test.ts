import {
  getSelectPanelPlacement,
  subscribeToSelectDismissal,
} from '../../../../src/workspaceSetup/components/selectField/utils';

describe('getSelectPanelPlacement', () => {
  it('opens above a low trigger without exceeding the visible space', () => {
    expect(getSelectPanelPlacement({ top: 529, bottom: 577 }, 760, 314)).toEqual({
      opensAbove: true,
      maxHeight: 513,
    });
  });

  it('uses the space below when there is room for the full list', () => {
    expect(getSelectPanelPlacement({ top: 190, bottom: 238 }, 760, 314)).toEqual({
      opensAbove: false,
      maxHeight: 506,
    });
  });

  it('stays below when a scrollable list fits even if the full list does not', () => {
    expect(getSelectPanelPlacement({ top: 425, bottom: 473 }, 760, 314)).toEqual({
      opensAbove: false,
      maxHeight: 271,
    });
  });

  it('caps the available height when neither side fits the full list', () => {
    expect(getSelectPanelPlacement({ top: 199, bottom: 247 }, 400, 314)).toEqual({
      opensAbove: true,
      maxHeight: 183,
    });
  });
});

describe('subscribeToSelectDismissal', () => {
  it('captures outside pointer and focus events and removes both listeners on close', () => {
    const document = {
      addEventListener: jest.fn<void, [string, (event: Event) => void, boolean]>(),
      removeEventListener: jest.fn(),
    };
    const anchor = { ownerDocument: document } as unknown as HTMLElement;
    const dismiss = jest.fn();
    const unsubscribe = subscribeToSelectDismissal(anchor, dismiss);
    const [pointerRegistration, focusRegistration] = document.addEventListener.mock.calls;
    expect(pointerRegistration).toEqual(['pointerdown', expect.any(Function), true]);
    expect(focusRegistration).toEqual(['focusin', expect.any(Function), true]);

    pointerRegistration?.[1](
      Object.assign(new Event('pointerdown'), { composedPath: () => [anchor] })
    );
    expect(dismiss).not.toHaveBeenCalled();
    pointerRegistration?.[1](new Event('pointerdown'));
    focusRegistration?.[1](new Event('focusin'));
    expect(dismiss).toHaveBeenCalledTimes(2);

    unsubscribe();
    expect(document.removeEventListener).toHaveBeenNthCalledWith(1, ...pointerRegistration!);
    expect(document.removeEventListener).toHaveBeenNthCalledWith(2, ...focusRegistration!);
  });
});
