import { render } from '@testing-library/react-native';

import { IntroArtwork } from '../../../src/components/introPanel/introArtwork';

describe('IntroArtwork', () => {
  it.each(['inboxPreview', 'chatToOrder'] as const)(
    'renders the %s placeholder hidden from assistive technology',
    async (variant) => {
      const view = await render(<IntroArtwork variant={variant} />);

      expect(view.toJSON()).toMatchObject({
        props: {
          accessibilityElementsHidden: true,
          importantForAccessibility: 'no-hide-descendants',
        },
      });
    }
  );
});
