import * as SecureStore from 'expo-secure-store';

import { THEME_MODE_STORAGE_KEY } from '../../src/theme/constants';

jest.mock('expo-secure-store', () => ({ getItem: jest.fn() }));
jest.mock('react-native/Libraries/Utilities/Appearance', () => ({
  setColorScheme: mockApplyAppearance,
}));

const mockApplyAppearance = jest.fn();

describe('iOS theme bootstrap', () => {
  afterEach(() => jest.resetAllMocks());

  it.each(['light', 'dark'])(
    'applies the saved %s appearance during entry-point loading',
    (mode) => {
      jest.mocked(SecureStore.getItem).mockReturnValue(mode);

      jest.isolateModules(() => {
        jest.requireActual('../../src/theme/bootstrapThemeMode.ios');
      });

      expect(SecureStore.getItem).toHaveBeenCalledWith(THEME_MODE_STORAGE_KEY);
      expect(mockApplyAppearance).toHaveBeenCalledWith(mode);
    }
  );

  it('leaves the system appearance in place when the keychain is unavailable', () => {
    jest.mocked(SecureStore.getItem).mockImplementation(() => {
      throw new Error('Unavailable');
    });

    jest.isolateModules(() => {
      jest.requireActual('../../src/theme/bootstrapThemeMode.ios');
    });

    expect(mockApplyAppearance).not.toHaveBeenCalled();
  });
});
