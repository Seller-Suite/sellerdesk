import { CORNER_MOTIF_OPACITY, NARROW_CORNER_MOTIF, WIDE_CORNER_MOTIF } from '@/inbox/constants';
import { CornerMotif } from '@/inbox/cornerMotif';
import { isHiddenFromAccessibility, render, screen } from '@testing-library/react-native';
import { processColor } from 'react-native';

// Brand colour of the WhatsApp motif, used as a fixed input so the test does not depend on channel order.
const MOTIF_COLOR = '#166D3E';

// react-native-svg hands the host circle the native colour value of its fill, so the expected payload is the processed colour.
const EXPECTED_FILL_PAYLOAD = expect.objectContaining({ payload: processColor(MOTIF_COLOR) });

// Host element types react-native-svg renders for the motif's svg container and its circles.
const SVG_HOST_TYPE = 'RNSVGSvgView';
const CIRCLE_HOST_TYPE = 'RNSVGCircle';

// Returns every rendered host element of one native type, failing the test when nothing is mounted.
function findHostElements(hostType: string) {
  const { root } = screen;
  if (root === null) throw new Error('Expected the corner motif to be rendered.');
  return root.queryAll((node) => node.type === hostType);
}

describe('CornerMotif', () => {
  it.each([
    { label: 'wide', isWide: true, layout: WIDE_CORNER_MOTIF },
    { label: 'narrow', isWide: false, layout: NARROW_CORNER_MOTIF },
  ])('draws three circles in the given colour on the $label layout', async ({ isWide, layout }) => {
    await render(<CornerMotif color={MOTIF_COLOR} isWide={isWide} />);

    const [svg] = findHostElements(SVG_HOST_TYPE);
    const circles = findHostElements(CIRCLE_HOST_TYPE);
    expect(svg).toHaveProp('width', layout.width);
    expect(svg).toHaveProp('height', layout.height);
    expect(circles).toHaveLength(3);
    layout.circles.forEach((expectedCircle, index) => {
      expect(circles[index]).toHaveProp('cx', expectedCircle.cx);
      expect(circles[index]).toHaveProp('cy', expectedCircle.cy);
      expect(circles[index]).toHaveProp('r', layout.radius);
      expect(circles[index]).toHaveProp('fill', EXPECTED_FILL_PAYLOAD);
      expect(circles[index]).toHaveProp('fillOpacity', CORNER_MOTIF_OPACITY);
    });
  });

  it('uses the translucent opacity of 0.12 for every circle', async () => {
    await render(<CornerMotif color={MOTIF_COLOR} isWide />);

    expect(CORNER_MOTIF_OPACITY).toBe(0.12);
    for (const circle of findHostElements(CIRCLE_HOST_TYPE)) {
      expect(circle).toHaveProp('fillOpacity', 0.12);
    }
  });

  it.each([true, false])('is hidden from assistive technology (isWide: %s)', async (isWide) => {
    await render(<CornerMotif color={MOTIF_COLOR} isWide={isWide} />);

    const [svg] = findHostElements(SVG_HOST_TYPE);
    expect(isHiddenFromAccessibility(svg)).toBe(true);
    for (const circle of findHostElements(CIRCLE_HOST_TYPE)) {
      expect(isHiddenFromAccessibility(circle)).toBe(true);
    }
  });
});
