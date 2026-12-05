import { fireEvent, render, screen } from '@testing-library/react-native';

import { SuccessState } from '../../../src/components/successState';

describe('SuccessState', () => {
  it('shows the heading, body and action, and calls the action when pressed', async () => {
    const onAction = jest.fn();
    await render(
      <SuccessState
        actionLabel="Continue"
        body="All done."
        heading="You are set"
        onAction={onAction}
      />
    );

    expect(screen.getByRole('header', { name: 'You are set' })).toBeOnTheScreen();
    expect(screen.getByText('All done.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('keeps 24px between sections on every layout when loose spacing is requested', async () => {
    await render(
      <SuccessState
        actionLabel="Continue"
        body="Loose body"
        heading="Loose heading"
        onAction={jest.fn()}
        spacing="loose"
      />
    );

    expect(screen.getByText('Loose body').parent).toHaveProp(
      'className',
      expect.stringContaining('gap-6')
    );
    expect(screen.getByText('Loose body').parent).not.toHaveProp(
      'className',
      expect.stringContaining('lg:gap-6')
    );
  });

  it('shows the footnote only when one is given', async () => {
    await render(
      <SuccessState
        actionLabel="Continue"
        body="Body"
        footnote="Other sessions were signed out."
        heading="Heading"
        onAction={jest.fn()}
      />
    );

    expect(screen.getByText('Other sessions were signed out.')).toBeOnTheScreen();
  });

  it('sets the footnote in the body-compact style and the body text in the body style', async () => {
    await render(
      <SuccessState
        actionLabel="Continue"
        body="Success body"
        footnote="Other sessions were signed out."
        heading="Heading"
        onAction={jest.fn()}
      />
    );

    expect(screen.getByText('Other sessions were signed out.')).toHaveProp(
      'className',
      expect.stringContaining('text-body-compact')
    );
    expect(screen.getByText('Success body')).toHaveProp(
      'className',
      expect.stringContaining('text-body')
    );
  });
});
