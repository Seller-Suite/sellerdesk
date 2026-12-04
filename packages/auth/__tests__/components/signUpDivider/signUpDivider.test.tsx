import { render, screen } from '@testing-library/react-native';

import { SignUpDivider } from '../../../src/components/signUpDivider';

describe('SignUpDivider', () => {
  it('shows the label between the two rules', async () => {
    await render(<SignUpDivider label="or continue with email" />);

    expect(screen.getByText('or continue with email')).toBeOnTheScreen();
  });

  it('uses the 23px row height from the sign-up frames', async () => {
    const divider = await render(<SignUpDivider label="or continue with email" />);

    expect(JSON.stringify(divider.toJSON())).toContain('h-[23px]');
  });
});
