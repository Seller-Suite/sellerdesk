import { render, screen } from '@testing-library/react-native';
import type { ColorSchemeName } from 'react-native';

import { IntroPanel } from '../../../src/components/introPanel';

const mockUseColorScheme = jest.fn<ColorSchemeName | null, []>();

// Replaces the native colour scheme hook so the exported image follows the chosen scheme.
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => mockUseColorScheme(),
}));

describe('IntroPanel', () => {
  it('renders the eyebrow, heading, body and benefit when they are given', async () => {
    await render(
      <IntroPanel
        content={{
          eyebrow: 'SELLERDESK · TEST',
          heading: 'Intro heading',
          body: 'Intro body',
          benefit: { title: 'Benefit title', body: 'Benefit body' },
          artwork: 'inboxPreview',
        }}
      />
    );

    expect(screen.getByText('SELLERDESK · TEST')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Intro heading' })).toBeOnTheScreen();
    expect(screen.getByText('Intro body')).toBeOnTheScreen();
    expect(screen.getByText('Benefit title')).toBeOnTheScreen();
    expect(screen.getByText('Benefit body')).toBeOnTheScreen();
  });

  it('keeps the explicit line break in the headline and sets the benefit title in the title style', async () => {
    await render(
      <IntroPanel
        content={{
          heading: 'One inbox.\nEvery customer.',
          benefit: { title: 'Benefit title', body: 'Benefit body' },
          artwork: 'inboxPreview',
        }}
      />
    );

    expect(screen.getByText('One inbox.\nEvery customer.')).toBeOnTheScreen();
    expect(screen.getByText('Benefit title')).toHaveProp(
      'className',
      expect.stringContaining('font-inter-semibold text-title')
    );
  });

  it('omits the optional copy and still renders the chat-to-order artwork', async () => {
    await render(
      <IntroPanel content={{ heading: 'From chat to order.', artwork: 'chatToOrder' }} />
    );

    expect(screen.getByRole('header', { name: 'From chat to order.' })).toBeOnTheScreen();
    expect(screen.queryByText('Benefit title')).toBeNull();
  });
});

describe('IntroPanel with an exported image', () => {
  it('shows only the exported image and none of the composed copy', async () => {
    mockUseColorScheme.mockReturnValue('light');

    await render(<IntroPanel content={{ image: 'signInIntro', label: 'From chat to order.' }} />);

    expect(screen.queryByRole('header')).toBeNull();
    expect(screen.queryByText('Eyebrow')).toBeNull();
    expect(JSON.stringify(screen.toJSON())).toContain('signInIntroLight.png');
    expect(screen.getByLabelText('From chat to order.')).toBeTruthy();
  });
});
