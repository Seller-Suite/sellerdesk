import { FOOTER_WAVE_OPACITY } from '@/inbox/constants';
import { FooterWave } from '@/inbox/footerWave';
import { resolveFooterWave } from '@/inbox/utils';
import { darkColors, lightColors } from '@repo/theme';
import { ThemeModeProvider, type ThemeMode, type ThemeModeStorage } from '@repo/ui';
import { isHiddenFromAccessibility, render, screen, waitFor } from '@testing-library/react-native';
import { processColor } from 'react-native';

// Host element type react-native-svg renders for the wave's path.
const PATH_HOST_TYPE = 'RNSVGPath';

// Renders the footer wave inside a theme provider whose saved choice is the given mode.
async function renderFooterWave(mode: ThemeMode, isWide: boolean) {
  const storage: ThemeModeStorage = { read: () => mode, write: jest.fn() };
  await render(
    <ThemeModeProvider storage={storage}>
      <FooterWave isWide={isWide} />
    </ThemeModeProvider>
  );
}

// Returns the single path of the rendered wave, failing the test when the wave is not mounted.
function findWavePath() {
  const { root } = screen;
  if (root === null) throw new Error('Expected the footer wave to be rendered.');
  const [path] = root.queryAll((node) => node.type === PATH_HOST_TYPE);
  if (path === undefined) throw new Error('Expected the footer wave to draw a path.');
  return path;
}

describe('FooterWave', () => {
  it.each([
    { mode: 'light' as const, accent: lightColors.accent },
    { mode: 'dark' as const, accent: darkColors.accent },
  ])(
    'fills the wave with the accent colour of the $mode theme at half opacity',
    async ({ mode, accent }) => {
      await renderFooterWave(mode, true);

      // The saved mode is read after mount, so the colour settles on a later tick.
      await waitFor(() =>
        expect(findWavePath()).toHaveProp(
          'fill',
          expect.objectContaining({ payload: processColor(accent) })
        )
      );
      expect(findWavePath()).toHaveProp('fillOpacity', FOOTER_WAVE_OPACITY);
      expect(FOOTER_WAVE_OPACITY).toBe(0.5);
    }
  );

  it.each([true, false])('draws the path of the %s layout', async (isWide) => {
    await renderFooterWave('light', isWide);

    expect(findWavePath()).toHaveProp('d', resolveFooterWave(isWide).path);
  });

  it('is hidden from assistive technology and ignores touches', async () => {
    await renderFooterWave('light', true);

    const wavePath = findWavePath();
    expect(isHiddenFromAccessibility(wavePath)).toBe(true);

    // The view that wraps the svg is the nearest ancestor that sets pointerEvents.
    let container = wavePath.parent;
    while (container !== null && container.props.pointerEvents === undefined) {
      container = container.parent;
    }
    expect(container?.props.pointerEvents).toBe('none');
  });
});
