import { render, screen } from '@testing-library/react-native';

import { Banner } from '../../src/banner';

// Splits a className string into its individual class names for exact-token checks.
function classListOf(className: string | undefined): string[] {
  return (className ?? '').split(/\s+/).filter((name) => name.length > 0);
}

describe('Banner', () => {
  it('announces the error tone as an alert on the muted surface with danger text', async () => {
    await render(<Banner tone="error">Could not sign in.</Banner>);

    const banner = screen.getByRole('alert');
    const classes = classListOf(banner.props.className);

    expect(banner).toHaveTextContent('Could not sign in.');
    expect(classes).toEqual(expect.arrayContaining(['rounded-sm', 'p-3', 'bg-surface-muted']));
    expect(classes.some((name) => name.startsWith('border'))).toBe(false);
    expect(screen.getByText('Could not sign in.').props.className).toContain('text-danger');
    expect(screen.getByText('Could not sign in.').props.className).not.toContain('text-foreground');
  });

  it('draws no icon for the error tone unless one is passed', async () => {
    await render(<Banner tone="error">Could not sign in.</Banner>);

    expect(JSON.stringify(screen.toJSON())).not.toContain('"size-5"');
  });

  it('defaults to the flat info tone and does not announce it as an alert', async () => {
    await render(<Banner testID="banner">Check your inbox.</Banner>);

    const classes = classListOf(screen.getByTestId('banner').props.className);

    expect(screen.queryByRole('alert')).toBeNull();
    expect(classes).toEqual(expect.arrayContaining(['bg-info-subtle', 'rounded-sm', 'p-3']));
    expect(classes.some((name) => name.startsWith('border'))).toBe(false);
    expect(screen.getByText('Check your inbox.').props.className).toContain(
      'font-inter text-body-compact'
    );
    expect(screen.getByText('Check your inbox.').props.className).toContain('text-info');
  });

  it('uses the success tint and success text for the success tone', async () => {
    await render(<Banner tone="success">Saved.</Banner>);

    expect(JSON.stringify(screen.toJSON())).toContain('bg-success-subtle');
    expect(screen.getByText('Saved.').props.className).toContain('text-success');
  });

  it('renders a leading icon at 20px when one is given', async () => {
    await render(
      <Banner icon="alertCircle" tone="error">
        Something failed.
      </Banner>
    );

    expect(JSON.stringify(screen.toJSON())).toContain('size-5');
  });

  it('omits the leading icon when none is given', async () => {
    await render(<Banner>Plain message.</Banner>);

    expect(JSON.stringify(screen.toJSON())).not.toContain('"size-5"');
  });

  it('appends caller className to the root', async () => {
    await render(<Banner className="mb-4">Spaced.</Banner>);

    expect(JSON.stringify(screen.toJSON())).toContain('mb-4');
  });
});
