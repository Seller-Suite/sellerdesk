import { render, screen } from '@testing-library/react-native';

import { Banner } from '../../src/banner';

describe('Banner', () => {
  it('announces the error tone as an alert with the danger tint', async () => {
    await render(<Banner tone="error">Could not sign in.</Banner>);

    const banner = screen.getByRole('alert');

    expect(banner).toHaveTextContent('Could not sign in.');
    expect(banner.props.className).toContain('rounded-sm border p-4');
    expect(banner.props.className).toContain('bg-danger-subtle border-danger');
  });

  it('defaults to the info tone and does not announce it as an alert', async () => {
    await render(<Banner>Check your inbox.</Banner>);

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Check your inbox.').props.className).toContain('text-body-compact');
    expect(JSON.stringify(screen.toJSON())).toContain('bg-surface-selected border-primary');
  });

  it('uses the success tint for the success tone', async () => {
    await render(<Banner tone="success">Saved.</Banner>);

    expect(JSON.stringify(screen.toJSON())).toContain('bg-success-subtle border-success');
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
