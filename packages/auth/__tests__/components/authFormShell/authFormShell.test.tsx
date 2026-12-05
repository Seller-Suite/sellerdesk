import { render, screen } from '@testing-library/react-native';
import { Text } from '@repo/ui';

import { AuthFormShell } from '../../../src/components/authFormShell';
import {
  AUTH_CENTERED_HEADING_CLASSES,
  AUTH_HEADING_CLASSES,
} from '../../../src/components/authFormShell/constants';

describe('AuthFormShell', () => {
  it('renders the heading as a header with the responsive heading classes', async () => {
    await render(
      <AuthFormShell heading="Sign in">
        <Text>Field</Text>
      </AuthFormShell>
    );

    expect(screen.getByRole('header', { name: 'Sign in' })).toHaveProp(
      'className',
      expect.stringContaining(AUTH_HEADING_CLASSES)
    );
    expect(screen.getByText('Field')).toBeOnTheScreen();
  });

  it('centres the heading when requested', async () => {
    await render(
      <AuthFormShell centered heading="Centred">
        <Text>Field</Text>
      </AuthFormShell>
    );

    expect(screen.getByRole('header', { name: 'Centred' })).toHaveProp(
      'className',
      expect.stringContaining(AUTH_CENTERED_HEADING_CLASSES)
    );
  });

  it('renders the optional leading, subtitle, banner and footer slots only when given', async () => {
    await render(
      <AuthFormShell
        banner={<Text>Banner text</Text>}
        footer={<Text>Footer text</Text>}
        heading="Heading"
        leading={<Text>Leading text</Text>}
        subtitle={<Text>Subtitle text</Text>}
      >
        <Text>Body</Text>
      </AuthFormShell>
    );

    expect(screen.getByText('Leading text')).toBeOnTheScreen();
    expect(screen.getByText('Subtitle text')).toBeOnTheScreen();
    expect(screen.getByText('Banner text')).toBeOnTheScreen();
    expect(screen.getByText('Footer text')).toBeOnTheScreen();
  });

  it('omits the optional slots when they are not given', async () => {
    await render(
      <AuthFormShell heading="Plain">
        <Text>Only body</Text>
      </AuthFormShell>
    );

    expect(screen.queryByText('Leading text')).toBeNull();
    expect(screen.queryByText('Footer text')).toBeNull();
    expect(screen.getByText('Only body')).toBeOnTheScreen();
  });

  it('keeps 16px between blocks when compact spacing is requested', async () => {
    await render(
      <AuthFormShell heading="Compact" spacing="compact">
        <Text>Compact body</Text>
      </AuthFormShell>
    );

    expect(screen.toJSON()).toMatchObject({
      props: { className: 'w-full gap-4' },
    });
  });

  it('uses 24px between sections at lg and 16px below lg by default', async () => {
    await render(
      <AuthFormShell heading="Relaxed">
        <Text>Relaxed body</Text>
      </AuthFormShell>
    );

    expect(screen.toJSON()).toMatchObject({
      props: { className: 'w-full gap-4 lg:gap-6' },
    });
  });
});
