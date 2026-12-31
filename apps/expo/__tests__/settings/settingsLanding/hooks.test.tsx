// The press guard on its own: one mounted visit, with the committed scope and the navigator under the test's control.
import { render } from '@testing-library/react-native';
import type { Href } from 'expo-router';

import { SETTINGS_LANDING_ENTRIES } from '@/settings/settingsLanding/constants';
import { useGuardedSettingsOpen } from '@/settings/settingsLanding/hooks';
import type { SettingsLandingEntry } from '@/settings/settingsLanding/types';

const ALL_ENTRIES = SETTINGS_LANDING_ENTRIES;
const ACCOUNT_ONLY = SETTINGS_LANDING_ENTRIES.filter((entry) => entry.key === 'account');

type ProbeProps = {
  scopeKey: string;
  entries: readonly SettingsLandingEntry[];
  committed: () => string | undefined;
  navigate: (href: Href) => void;
  isCurrent?: (href: Href) => boolean;
};

let openers: ((href: Href) => boolean)[];

/** Renders nothing; it records the opener each render gets, so a test can fire one kept from an earlier render. */
function Probe({ scopeKey, entries, committed, navigate, isCurrent = () => true }: ProbeProps) {
  openers.push(useGuardedSettingsOpen(scopeKey, entries, committed, navigate, isCurrent));
  return null;
}

beforeEach(() => {
  openers = [];
});

describe('useGuardedSettingsOpen', () => {
  it('navigates for a destination on offer while the visit and the committed scope are current', async () => {
    const navigate = jest.fn();
    await render(
      <Probe committed={() => 'a'} entries={ALL_ENTRIES} navigate={navigate} scopeKey="a" />
    );
    expect(openers.at(-1)!('/members')).toBe(true);
    expect(navigate).toHaveBeenCalledWith('/members');
  });

  it('retires a callback from an earlier render even when the visit and scope match', async () => {
    const navigate = jest.fn();
    const props = { committed: () => 'a', entries: ALL_ENTRIES, navigate, scopeKey: 'a' };
    const view = await render(<Probe {...props} />);
    const early = openers[0]!;
    await view.rerender(<Probe {...props} />);
    expect(early('/account-settings')).toBe(false);
    expect(openers.at(-1)!('/account-settings')).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('consumes a current render before the push, and refuses a second same-tick press', async () => {
    const navigate = jest.fn();
    await render(
      <Probe committed={() => 'a'} entries={ALL_ENTRIES} navigate={navigate} scopeKey="a" />
    );
    const open = openers.at(-1)!;
    expect(open('/members')).toBe(true);
    expect(open('/account-settings')).toBe(false);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('rechecks the actual current proof before navigating even without a new render', async () => {
    const navigate = jest.fn();
    let current = true;
    await render(
      <Probe
        committed={() => 'a'}
        entries={ALL_ENTRIES}
        navigate={navigate}
        scopeKey="a"
        isCurrent={() => current}
      />
    );
    current = false;
    expect(openers.at(-1)!('/members')).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('refuses when the screen is committed under another scope or none', async () => {
    const navigate = jest.fn();
    let committed: string | undefined = 'a';
    await render(
      <Probe committed={() => committed} entries={ALL_ENTRIES} navigate={navigate} scopeKey="a" />
    );
    committed = 'b';
    expect(openers.at(-1)!('/members')).toBe(false);
    committed = undefined;
    expect(openers.at(-1)!('/members')).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('refuses a destination that is not on offer', async () => {
    const navigate = jest.fn();
    await render(
      <Probe committed={() => 'a'} entries={ACCOUNT_ONLY} navigate={navigate} scopeKey="a" />
    );
    expect(openers.at(-1)!('/business-settings')).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('refuses a callback from the old scope once the same mount moves to a new one, and a destination dropped with it', async () => {
    const navigate = jest.fn();
    let committed = 'a';
    const view = await render(
      <Probe committed={() => committed} entries={ALL_ENTRIES} navigate={navigate} scopeKey="a" />
    );
    const old = openers.at(-1)!;
    committed = 'b';
    await view.rerender(
      <Probe committed={() => committed} entries={ACCOUNT_ONLY} navigate={navigate} scopeKey="b" />
    );
    expect(old('/members')).toBe(false);
    expect(openers.at(-1)!('/members')).toBe(false);
    expect(openers.at(-1)!('/account-settings')).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('refuses after the visit unmounts, and a new mount of the same scope does not revive the old callback', async () => {
    const navigate = jest.fn();
    const props = { committed: () => 'a', entries: ALL_ENTRIES, navigate, scopeKey: 'a' };
    const first = await render(<Probe {...props} />);
    const retained = openers.at(-1)!;
    await first.unmount();
    expect(retained('/members')).toBe(false);

    await render(<Probe {...props} />);
    expect(retained('/members')).toBe(false);
    expect(openers.at(-1)!('/members')).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(1);
  });
});
