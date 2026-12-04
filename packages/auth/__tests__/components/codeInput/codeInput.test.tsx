import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';

import { CodeInput } from '../../../src/components/codeInput';

/** Controlled wrapper so typing, pasting and deleting update the value the way a screen would. */
function ControlledCodeInput({
  initialValue = '',
  invalid = false,
  disabled = false,
  onChange,
  onSubmit,
}: {
  initialValue?: string;
  invalid?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
  onSubmit?: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  return (
    <CodeInput
      disabled={disabled}
      invalid={invalid}
      onChangeValue={(nextValue) => {
        setValue(nextValue);
        onChange(nextValue);
      }}
      onSubmitEditing={onSubmit}
      value={value}
    />
  );
}

describe('CodeInput', () => {
  it('renders six labelled digit boxes inside a named group', async () => {
    await render(<ControlledCodeInput onChange={jest.fn()} />);

    expect(screen.getByLabelText('Verification code')).toBeOnTheScreen();
    expect(screen.getByLabelText('Digit 1 of 6')).toBeOnTheScreen();
    expect(screen.getByLabelText('Digit 6 of 6')).toBeOnTheScreen();
  });

  it('shows the dash placeholder in empty boxes and sizes every box with the shared box classes', async () => {
    await render(<ControlledCodeInput onChange={jest.fn()} />);

    const firstBox = screen.getByLabelText('Digit 1 of 6');
    expect(firstBox).toHaveProp('placeholder', '–');
    expect(firstBox).toHaveProp('className', expect.stringContaining('h-14'));
    expect(firstBox).toHaveProp('className', expect.stringContaining('flex-1'));
  });

  it('draws each digit with the 56px digit size and the control-border outline', async () => {
    await render(<ControlledCodeInput onChange={jest.fn()} />);

    const lastBox = screen.getByLabelText('Digit 6 of 6');
    expect(lastBox).toHaveProp('className', expect.stringContaining('text-title'));
    expect(lastBox).toHaveProp('className', expect.stringContaining('border-control-border'));
    expect(lastBox).not.toHaveProp('className', expect.stringContaining('border-border'));
  });

  it('writes a typed digit into its box and reports the new code', async () => {
    const onChange = jest.fn();
    await render(<ControlledCodeInput onChange={onChange} />);

    await fireEvent.changeText(screen.getByLabelText('Digit 1 of 6'), '4');
    await fireEvent.changeText(screen.getByLabelText('Digit 2 of 6'), '8');
    expect(onChange).toHaveBeenNthCalledWith(1, '4');
    expect(onChange).toHaveBeenNthCalledWith(2, '48');
    expect(screen.getByLabelText('Digit 2 of 6')).toHaveProp('value', '8');
  });

  it('fills several boxes from one pasted or autofilled value', async () => {
    const onChange = jest.fn();
    await render(<ControlledCodeInput onChange={onChange} />);

    await fireEvent.changeText(screen.getByLabelText('Digit 1 of 6'), '482916');
    expect(onChange).toHaveBeenLastCalledWith('482916');
    expect(screen.getByLabelText('Digit 6 of 6')).toHaveProp('value', '6');
  });

  it('replaces a digit when a box is typed over', async () => {
    const onChange = jest.fn();
    await render(<ControlledCodeInput initialValue="4" onChange={onChange} />);

    await fireEvent.changeText(screen.getByLabelText('Digit 1 of 6'), '45');
    expect(onChange).toHaveBeenLastCalledWith('5');
  });

  it.each([1, 2])('replaces a partial code with a full code entered in box %i', async (digit) => {
    const onChange = jest.fn();
    await render(<ControlledCodeInput initialValue="1" onChange={onChange} />);

    await fireEvent.changeText(screen.getByLabelText(`Digit ${digit} of 6`), '123456');

    expect(onChange).toHaveBeenLastCalledWith('123456');
    expect(screen.getByLabelText('Digit 6 of 6')).toHaveProp('value', '6');
  });

  it('ignores text that has no digits', async () => {
    const onChange = jest.fn();
    await render(<ControlledCodeInput onChange={onChange} />);

    await fireEvent.changeText(screen.getByLabelText('Digit 1 of 6'), 'abc');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('removes the digit when a filled box is cleared', async () => {
    const onChange = jest.fn();
    await render(<ControlledCodeInput initialValue="482" onChange={onChange} />);

    await fireEvent.changeText(screen.getByLabelText('Digit 2 of 6'), '');
    expect(onChange).toHaveBeenLastCalledWith('42');
  });

  it('ignores an empty change on a box that has no digit', async () => {
    const onChange = jest.fn();
    await render(<ControlledCodeInput initialValue="48" onChange={onChange} />);

    await fireEvent.changeText(screen.getByLabelText('Digit 5 of 6'), '');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('removes the previous digit when Backspace is pressed in an empty box', async () => {
    const onChange = jest.fn();
    await render(<ControlledCodeInput initialValue="48" onChange={onChange} />);

    await fireEvent(screen.getByLabelText('Digit 3 of 6'), 'keyPress', {
      nativeEvent: { key: 'Backspace' },
    });
    expect(onChange).toHaveBeenLastCalledWith('4');
  });

  it('leaves the first box alone on Backspace and ignores other keys', async () => {
    const onChange = jest.fn();
    await render(<ControlledCodeInput onChange={onChange} />);

    await fireEvent(screen.getByLabelText('Digit 1 of 6'), 'keyPress', {
      nativeEvent: { key: 'Backspace' },
    });
    await fireEvent(screen.getByLabelText('Digit 2 of 6'), 'keyPress', {
      nativeEvent: { key: 'a' },
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('submits when Enter is pressed in a box', async () => {
    const onSubmit = jest.fn();
    await render(
      <ControlledCodeInput initialValue="482916" onChange={jest.fn()} onSubmit={onSubmit} />
    );

    await fireEvent(screen.getByLabelText('Digit 6 of 6'), 'submitEditing');
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('shows the invalid border and disables editing when the caller asks for it', async () => {
    await render(<ControlledCodeInput disabled invalid onChange={jest.fn()} />);

    const box = screen.getByLabelText('Digit 1 of 6');
    expect(box).toHaveProp('className', expect.stringContaining('border-danger'));
    expect(box).toHaveProp('editable', false);
  });
});
