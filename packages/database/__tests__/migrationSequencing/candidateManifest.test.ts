import { readCandidateManifest, type CandidateRecord } from '../utils/candidateManifest';
import {
  findObjectCollisions,
  raiseWhenAboveHead,
  simulateDeployments,
  type JournalEntry,
} from '../utils/migrationSequencing';

/**
 * Facts about the staged candidates, read from the committed manifest (no SQL is stored, and no real data).
 * The manifest was derived from exact commits by realCandidateOverlay.test.ts; see
 * docs/migration-sequencing/central-test-harness.md for how to regenerate and check it.
 *
 * This is the PRE-MERGE record, read at main 7450519 (journal head 22). "Approved" and "unapproved" below are the
 * approvals as they stood then; the migrations that have since merged (0023, 0024) are in mergedChain.json and are
 * checked in actualChain.test.ts. Only the migration marked approved had a consensus number at that time. The others are listed so collisions are
 * visible. Their order, numbers and merge are not decided here.
 */
describe('staged migration candidates', () => {
  const manifest = readCandidateManifest();
  const candidates = manifest.candidates;
  const byKey = (key: string) =>
    candidates.find((candidate) => candidate.key === key) as CandidateRecord;

  it('records, as of the pre-merge reading, one approved migration (the assignment revision) and the rest as unapproved', () => {
    expect(candidates.filter((c) => c.approval === 'approved').map((c) => c.key)).toEqual([
      'assignment',
    ]);
    expect(
      candidates
        .filter((c) => c.approval === 'unapproved')
        .map((c) => c.key)
        .sort()
    ).toEqual(['customer', 'invoices', 'variant', 'whatsapp']);
  });

  it('records recovery and invitations as unavailable, so nobody assumes a migration exists for them', () => {
    expect(manifest.unavailable.map((item) => item.key).sort()).toEqual([
      'invitations',
      'recovery',
    ]);
    for (const item of manifest.unavailable) {
      expect(candidates.some((candidate) => candidate.key === item.key)).toBe(false);
    }
  });

  it('shows every candidate claiming the same idx and the same snapshot parent', () => {
    expect(new Set(candidates.map((c) => c.journalEntry.idx))).toEqual(new Set([23]));
    expect(new Set(candidates.map((c) => c.snapshot.prevId))).toEqual(
      new Set([manifest.main.snapshotHeadId])
    );
    expect(candidates.every((c) => c.journalEntry.idx === manifest.main.journalHeadIdx + 1)).toBe(
      true
    );
  });

  it('has distinct tags, snapshot ids and when values, and a when above the main head', () => {
    const distinct = (values: (string | number)[]) => new Set(values).size === values.length;
    expect(distinct(candidates.map((c) => c.journalEntry.tag))).toBe(true);
    expect(distinct(candidates.map((c) => c.snapshot.id))).toBe(true);
    expect(distinct(candidates.map((c) => c.journalEntry.when))).toBe(true);
    for (const candidate of candidates) {
      expect(candidate.journalEntry.when).toBeGreaterThan(manifest.main.journalHeadWhen);
    }
  });

  it('has no name clash between candidates, so only numbering, when and the snapshot chain constrain order', () => {
    const owners = Object.fromEntries(candidates.map((c) => [c.key, c.objects]));
    expect(findObjectCollisions(owners)).toEqual([]);
  });

  describe('out-of-order application with the whens as the candidates ship them', () => {
    const approved = byKey('assignment');

    it('skips customer and invoices if the then-approved assignment migration is applied first', () => {
      for (const candidate of candidates.filter((c) => c.approval === 'unapproved')) {
        const steps = simulateDeployments([
          [approved.journalEntry],
          [approved.journalEntry, candidate.journalEntry],
        ]);
        const skipped = steps[1]?.skipped ?? [];
        expect(skipped.includes(candidate.journalEntry.tag)).toBe(
          candidate.journalEntry.when <= approved.journalEntry.when
        );
      }
      const hazard = candidates
        .filter((c) => c.journalEntry.when <= approved.journalEntry.when && c.key !== 'assignment')
        .map((c) => c.key)
        .sort();
      expect(hazard).toEqual(['customer', 'invoices']);
    });

    it('applies all five, one deployment each, only when they ship in ascending when order', () => {
      const ordered = [...candidates].sort((a, b) => a.journalEntry.when - b.journalEntry.when);
      expect(ordered.map((c) => c.key)).toEqual([
        'customer',
        'invoices',
        'assignment',
        'whatsapp',
        'variant',
      ]);
      const shipped: JournalEntry[] = [];
      const steps = ordered.map((candidate) => {
        shipped.push(candidate.journalEntry);
        return [...shipped];
      });
      expect(simulateDeployments(steps).flatMap((step) => step.skipped)).toEqual([]);
    });

    it('skips something in 119 of the 120 shipping orders, so the order alone cannot be trusted', () => {
      const permutations = (items: CandidateRecord[]): CandidateRecord[][] =>
        items.length <= 1
          ? [items]
          : items.flatMap((item, position) =>
              permutations([...items.slice(0, position), ...items.slice(position + 1)]).map(
                (rest) => [item, ...rest]
              )
            );
      const all = permutations(candidates);
      const skipFree = all.filter((order) => {
        const shipped: JournalEntry[] = [];
        const steps = order.map((candidate) => {
          shipped.push(candidate.journalEntry);
          return [...shipped];
        });
        return simulateDeployments(steps).every((step) => step.skipped.length === 0);
      });
      expect(all).toHaveLength(120);
      expect(skipFree).toHaveLength(1);
    });

    it('skips nothing in any shipping order once each when is raised above the head it follows', () => {
      const orders = [
        ['assignment', 'customer', 'invoices', 'whatsapp', 'variant'],
        ['variant', 'whatsapp', 'invoices', 'customer', 'assignment'],
      ];
      for (const order of orders) {
        let headWhen = manifest.main.journalHeadWhen;
        const shipped: JournalEntry[] = [];
        const steps = order.map((key) => {
          const raised = raiseWhenAboveHead(byKey(key).journalEntry, headWhen);
          headWhen = Math.max(headWhen, raised.when);
          shipped.push(raised);
          return [...shipped];
        });
        expect(simulateDeployments(steps).flatMap((step) => step.skipped)).toEqual([]);
      }
    });
  });
});
