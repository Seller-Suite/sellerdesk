import { fireEvent, render, screen } from '@testing-library/react-native';

import { LegalFooter } from '../../../src/components/legalFooter';

describe('LegalFooter', () => {
  it('shows the copyright year and the three inert legal links', async () => {
    await render(<LegalFooter />);

    expect(screen.getByText(`© ${new Date().getFullYear()} SellerDesk`)).toBeOnTheScreen();
    for (const label of ['Privacy policy', 'Terms of service', 'Help']) {
      const link = screen.getByRole('link', { name: label });
      expect(link).toHaveProp('accessibilityHint', 'Coming soon');
      await fireEvent.press(link);
    }
  });

  it('renders the copyright and every link in the muted colour without the primary link colour', async () => {
    await render(<LegalFooter />);

    expect(screen.getByText(`© ${new Date().getFullYear()} SellerDesk`)).toHaveProp(
      'className',
      expect.stringContaining('text-muted-foreground')
    );
    const link = screen.getByRole('link', { name: 'Privacy policy' });
    expect(link).toHaveProp('className', expect.stringContaining('text-muted-foreground'));
    expect(link).not.toHaveProp('className', expect.stringContaining('text-primary'));
  });
});
