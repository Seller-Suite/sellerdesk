import { fireEvent, render, screen } from '@testing-library/react-native';

import { Checkbox, type CheckboxProps } from '../../src/checkbox';
import { TextLink } from '../../src/textLink';

describe('Checkbox', () => {
  it('is a controlled checkbox named by its string label', async () => {
    const onCheckedChange = jest.fn();

    await render(
      <Checkbox checked={false} label="Remember me" onCheckedChange={onCheckedChange} />
    );

    const box = screen.getByRole('checkbox', { name: 'Remember me' });
    expect(box.props.accessibilityState).toEqual({ checked: false, disabled: false });

    await fireEvent.press(box);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it('reports the unchecked value when a checked box is pressed', async () => {
    const onCheckedChange = jest.fn();

    await render(<Checkbox checked label="Subscribed" onCheckedChange={onCheckedChange} />);

    await fireEvent.press(screen.getByRole('checkbox', { name: 'Subscribed' }));

    expect(onCheckedChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole('checkbox', { name: 'Subscribed' }).props.accessibilityState).toEqual({
      checked: true,
      disabled: false,
    });
  });

  it('toggles when the string label text itself is pressed', async () => {
    const onCheckedChange = jest.fn();

    await render(
      <Checkbox checked={false} label="Remember me" onCheckedChange={onCheckedChange} />
    );

    await fireEvent.press(screen.getByText('Remember me'));

    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it('shows the on-primary check glyph and primary fill only when checked', async () => {
    await render(<Checkbox checked label="Checked" onCheckedChange={jest.fn()} />);

    const json = JSON.stringify(screen.toJSON());

    expect(json).toContain('bg-primary border-primary');
    expect(json).toContain('size-4');
  });

  it('uses the control border for an unchecked box', async () => {
    await render(<Checkbox checked={false} label="Plain" onCheckedChange={jest.fn()} />);

    const json = JSON.stringify(screen.toJSON());

    expect(json).toContain('bg-surface border-control-border');
    expect(json).not.toMatch(/\bborder-border\b/);
  });

  it('does not toggle while disabled', async () => {
    const onCheckedChange = jest.fn();

    await render(
      <Checkbox disabled checked={false} label="Locked" onCheckedChange={onCheckedChange} />
    );

    const box = screen.getByRole('checkbox', { name: 'Locked' });
    await fireEvent.press(box);

    expect(box.props.accessibilityState).toEqual({ checked: false, disabled: true });
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it('uses the danger border for an invalid unchecked box', async () => {
    await render(
      <Checkbox invalid checked={false} label="Accept terms" onCheckedChange={jest.fn()} />
    );

    // The border sits on the box inside the labelled row, so the check reads the rendered tree.
    expect(JSON.stringify(screen.toJSON())).toContain('bg-surface border-danger');
  });

  it('prefers an explicit accessibilityLabel over the string label as the control name', async () => {
    await render(
      <Checkbox
        accessibilityLabel="Accept marketing emails"
        checked={false}
        label="Email me offers"
        onCheckedChange={jest.fn()}
      />
    );

    expect(screen.getByRole('checkbox', { name: 'Accept marketing emails' })).toBeOnTheScreen();
  });

  it('names the control with accessibilityLabel when the label is a node', async () => {
    const onCheckedChange = jest.fn();

    await render(
      <Checkbox
        accessibilityLabel="Accept the terms"
        checked={false}
        label={<TextLink onPress={jest.fn()}>Terms</TextLink>}
        onCheckedChange={onCheckedChange}
      />
    );

    await fireEvent.press(screen.getByRole('checkbox', { name: 'Accept the terms' }));

    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it('keeps inline links independent of the checkbox toggle', async () => {
    const onCheckedChange = jest.fn();
    const onOpenTerms = jest.fn();

    await render(
      <Checkbox
        accessibilityLabel="Accept"
        checked={false}
        label={<TextLink onPress={onOpenTerms}>Terms</TextLink>}
        onCheckedChange={onCheckedChange}
      />
    );

    await fireEvent.press(screen.getByRole('link', { name: 'Terms' }));

    expect(onOpenTerms).toHaveBeenCalledTimes(1);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it('names a checkbox without a label from its accessibilityLabel', async () => {
    const onCheckedChange = jest.fn();

    await render(
      <Checkbox accessibilityLabel="Select row" checked={false} onCheckedChange={onCheckedChange} />
    );

    await fireEvent.press(screen.getByRole('checkbox', { name: 'Select row' }));

    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it('rejects a node label or a missing label without accessibilityLabel at compile time', () => {
    // @ts-expect-error a node label has no text to name the checkbox, so accessibilityLabel is required
    const nodeLabelProps: CheckboxProps = {
      checked: false,
      label: <TextLink onPress={jest.fn()}>Terms</TextLink>,
      onCheckedChange: jest.fn(),
    };
    // @ts-expect-error a checkbox without a label has no name, so accessibilityLabel is required
    const unnamedProps: CheckboxProps = { checked: false, onCheckedChange: jest.fn() };

    expect([nodeLabelProps, unnamedProps]).toHaveLength(2);
  });
});
