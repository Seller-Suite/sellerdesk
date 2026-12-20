import { render } from '@testing-library/react-native';

import {
  FacebookLogo,
  GoogleLogo,
  SOCIAL_PROVIDER_LOGOS,
} from '../../../src/components/socialSignInRow/providerLogos';

describe('provider logos', () => {
  it.each([
    ['Google', GoogleLogo],
    ['Facebook', FacebookLogo],
  ])('draws the %s mark at 24 points by default and at a custom size', async (_name, Logo) => {
    const defaultLogo = await render(<Logo />);
    expect(defaultLogo.toJSON()).toMatchObject({ props: { height: 24, width: 24 } });

    const customLogo = await render(<Logo size={40} />);
    expect(customLogo.toJSON()).toMatchObject({ props: { height: 40, width: 40 } });
  });

  it('maps each supported provider to its logo', () => {
    expect(SOCIAL_PROVIDER_LOGOS).toEqual({ google: GoogleLogo, facebook: FacebookLogo });
  });
});
