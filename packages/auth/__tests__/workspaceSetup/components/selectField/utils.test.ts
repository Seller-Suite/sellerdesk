import { getSelectPanelPlacement } from '../../../../src/workspaceSetup/components/selectField/utils';

describe('getSelectPanelPlacement', () => {
  it('opens above a low trigger without exceeding the visible space', () => {
    expect(getSelectPanelPlacement({ top: 528, bottom: 576 }, 760, 314)).toEqual({
      opensAbove: true,
      maxHeight: 512,
    });
  });

  it('uses the space below when there is room for the full list', () => {
    expect(getSelectPanelPlacement({ top: 190, bottom: 238 }, 760, 314)).toEqual({
      opensAbove: false,
      maxHeight: 506,
    });
  });

  it('caps the available height when neither side fits the full list', () => {
    expect(getSelectPanelPlacement({ top: 199, bottom: 247 }, 400, 314)).toEqual({
      opensAbove: true,
      maxHeight: 183,
    });
  });
});
