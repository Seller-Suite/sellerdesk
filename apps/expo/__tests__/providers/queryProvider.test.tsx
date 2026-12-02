import { useQueryClient } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { QueryProvider, createQueryClient } from '@/providers/queryProvider';

describe('QueryProvider', () => {
  it('provides a query client to descendants', async () => {
    function Probe() {
      return <Text>{useQueryClient() ? 'has client' : 'no client'}</Text>;
    }

    await render(
      <QueryProvider>
        <Probe />
      </QueryProvider>
    );

    expect(screen.getByText('has client')).toBeOnTheScreen();
  });

  it('never retries mutations and retries queries once', () => {
    const defaults = createQueryClient().getDefaultOptions();

    expect(defaults.mutations?.retry).toBe(false);
    expect(defaults.queries?.retry).toBe(1);
  });
});
