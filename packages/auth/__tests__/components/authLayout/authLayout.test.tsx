import { render, screen } from '@testing-library/react-native';
import { Text } from '@repo/ui';

import {
  AUTH_FORM_WIDTH_CLASSES,
  AUTH_LAYOUT_BODY_CLASSES,
  AUTH_LAYOUT_CONTENT_CLASSES,
} from '../../../src/components/authLayout/constants';
import {
  AuthLayout,
  type AuthLayoutGeometry,
  type AuthLayoutProps,
} from '../../../src/components/authLayout';
import { AUTH_SCREEN_CONTENT, type AuthContentKey } from '../../../src/screens/constants';

const intro = {
  eyebrow: 'SELLERDESK · TEST',
  heading: 'Intro heading',
  body: 'Intro body',
  benefit: { title: 'Benefit title', body: 'Benefit body' },
  artwork: 'inboxPreview' as const,
};

const AUTH_GEOMETRIES: AuthLayoutGeometry[] = ['standard', 'copyPanel'];

/** Every auth frame paired with both page geometries, so each screen's layout is covered. */
const FRAME_GEOMETRY_CASES = (Object.keys(AUTH_SCREEN_CONTENT) as AuthContentKey[]).flatMap(
  (frame): [AuthContentKey, AuthLayoutGeometry][] =>
    AUTH_GEOMETRIES.map((geometry) => [frame, geometry])
);

/** Splits a class string into its tokens so assertions match whole classes, not substrings. */
function classTokens(className: string): string[] {
  return className.split(' ');
}

/** Renders the layout around a form child and returns nothing; tests query the rendered nodes. */
async function renderAuthLayout(props: Omit<AuthLayoutProps, 'children' | 'intro'> = {}) {
  await render(
    <AuthLayout intro={intro} {...props}>
      <Text>Form child</Text>
    </AuthLayout>
  );
}

describe('AuthLayout', () => {
  it('renders the form, the intro and the legal footer, without its own brand header', async () => {
    await renderAuthLayout();

    expect(screen.getByText('Form child')).toBeOnTheScreen();
    expect(screen.getByText('Intro heading')).toBeOnTheScreen();
    expect(screen.queryByTestId('auth-brand-header')).toBeNull();
    expect(screen.getByTestId('auth-legal-footer')).toBeOnTheScreen();
  });

  it.each(FRAME_GEOMETRY_CASES)(
    'renders the %s frame in the %s geometry with no insight card under the form',
    async (frame, geometry) => {
      await render(
        <AuthLayout geometry={geometry} intro={AUTH_SCREEN_CONTENT[frame].intro}>
          <Text>Form child</Text>
        </AuthLayout>
      );

      expect(screen.getByText('Form child')).toBeOnTheScreen();
      expect(screen.queryByTestId(/insight/)).toBeNull();
    }
  );

  it('centres the form vertically in the page below lg, inside the page container', async () => {
    await renderAuthLayout();

    const body = classTokens(screen.getByTestId('auth-layout-body').props.className);
    expect(body).toEqual(expect.arrayContaining(['grow', 'justify-center']));
    expect(screen.getByTestId('auth-layout-body').props.className).toBe(AUTH_LAYOUT_BODY_CLASSES);
    expect(classTokens(AUTH_LAYOUT_CONTENT_CLASSES)).toContain('grow');
  });

  it('gives the standard form column 28px sides, a 24px minimum above and below, and no hard-coded bottom spacing', async () => {
    await renderAuthLayout();

    const formColumn = classTokens(screen.getByTestId('auth-layout-form').props.className);
    expect(formColumn).toEqual(expect.arrayContaining(['px-7', 'py-6', 'items-center']));
    expect(formColumn.filter((token) => /^pb-/.test(token))).toEqual([]);
    expect(formColumn).not.toContain('gap-8');
  });

  it('gives the copy-panel form column 24px sides and a 24px minimum above and below, centred by the body', async () => {
    await renderAuthLayout({ geometry: 'copyPanel' });

    expect(screen.getByTestId('auth-layout-body').props.className).toBe(AUTH_LAYOUT_BODY_CLASSES);
    const formColumn = classTokens(screen.getByTestId('auth-layout-form').props.className);
    expect(formColumn).toEqual(expect.arrayContaining(['px-6', 'py-6']));
    expect(formColumn).not.toContain('justify-between');
    expect(formColumn).not.toContain('pb-[50px]');
    expect(formColumn.filter((token) => /^pb-/.test(token))).toEqual([]);
    expect(classTokens(AUTH_LAYOUT_BODY_CLASSES)).toEqual(
      expect.arrayContaining(['grow', 'justify-center'])
    );
  });

  it.each(AUTH_GEOMETRIES)(
    'keeps desktop centring and resets form padding in %s geometry',
    async (geometry) => {
      await renderAuthLayout({ geometry });

      expect(classTokens(screen.getByTestId('auth-layout-form').props.className)).toEqual(
        expect.arrayContaining(['lg:flex-1', 'lg:justify-center', 'lg:px-0', 'lg:pt-0', 'lg:pb-0'])
      );
      expect(classTokens(AUTH_LAYOUT_BODY_CLASSES)).toEqual(
        expect.arrayContaining(['lg:flex-1', 'lg:justify-center'])
      );
    }
  );

  it('hides the intro below lg through breakpoint classes', async () => {
    await renderAuthLayout();

    expect(screen.getByTestId('auth-layout-intro')).toHaveProp(
      'className',
      'hidden lg:flex lg:w-[52%] lg:max-w-[736px]'
    );
    expect(classTokens(screen.getByTestId('auth-layout-intro').props.className)).toEqual(
      expect.arrayContaining(['hidden', 'lg:flex'])
    );
  });

  it('sizes the standard intro relative to the row and caps it at the design width', async () => {
    await renderAuthLayout();

    const introColumn = classTokens(screen.getByTestId('auth-layout-intro').props.className);
    expect(introColumn).toEqual(expect.arrayContaining(['lg:w-[52%]', 'lg:max-w-[736px]']));
    expect(introColumn).not.toContain('lg:w-[736px]');
  });

  it('stretches the standard sign-in illustration frame to the form height', async () => {
    await render(
      <AuthLayout intro={{ image: 'signInIntro', label: 'Sign-in illustration' }}>
        <Text>Sign-in form</Text>
      </AuthLayout>
    );

    expect(classTokens(screen.getByTestId('auth-layout-intro').props.className)).toContain(
      'lg:self-stretch'
    );
  });

  it('keeps the standard geometry by default and switches to the copy-panel geometry on request', async () => {
    const { unmount } = await render(
      <AuthLayout intro={intro}>
        <Text>Standard child</Text>
      </AuthLayout>
    );
    expect(screen.getByTestId('auth-layout-intro')).toHaveProp(
      'className',
      'hidden lg:flex lg:w-[52%] lg:max-w-[736px]'
    );
    expect(screen.getByTestId('auth-layout-form')).toHaveProp(
      'className',
      'w-full items-center px-7 py-6 lg:flex-1 lg:justify-center lg:gap-0 lg:px-0 lg:pt-0 lg:pb-0'
    );
    await unmount();

    await render(
      <AuthLayout geometry="copyPanel" intro={intro}>
        <Text>Copy panel child</Text>
      </AuthLayout>
    );
    expect(screen.getByTestId('auth-layout-intro')).toHaveProp(
      'className',
      'hidden lg:flex lg:w-[648px] lg:shrink-0 lg:pr-12'
    );
    expect(screen.getByTestId('auth-layout-form')).toHaveProp(
      'className',
      'w-full items-center px-6 py-6 lg:flex-1 lg:justify-center lg:gap-0 lg:px-0 lg:pt-0 lg:pb-0'
    );
    expect(screen.getByText('Copy panel child')).toBeOnTheScreen();
  });

  it('caps the form column at the wide or the narrow width', async () => {
    const { unmount } = await render(
      <AuthLayout formWidth="wide" intro={intro}>
        <Text>Wide child</Text>
      </AuthLayout>
    );
    expect(screen.getByTestId('auth-layout-form-width')).toHaveProp(
      'className',
      AUTH_FORM_WIDTH_CLASSES.wide
    );
    await unmount();

    await render(
      <AuthLayout intro={intro}>
        <Text>Narrow child</Text>
      </AuthLayout>
    );
    expect(screen.getByTestId('auth-layout-form-width')).toHaveProp(
      'className',
      AUTH_FORM_WIDTH_CLASSES.narrow
    );
  });
});
