import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Badge } from '@/components/ui/badge';

describe('Badge', () => {
  it('renders its label in a status-style pill', () => {
    render(<Badge>Published</Badge>);

    expect(screen.getByText('Published')).toBeInTheDocument();
    expect(screen.getByText('Published')).toHaveClass('rounded-full');
  });
});
