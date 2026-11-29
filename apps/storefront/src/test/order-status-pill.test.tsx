import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OrderStatusPill } from '@/components/order-status-pill';

describe('OrderStatusPill', () => {
  it('renders the localized status label', () => {
    render(<OrderStatusPill status="paid" />);

    expect(screen.getByText('Pagado')).toBeInTheDocument();
    expect(screen.getByText('Pagado')).toHaveClass('rounded-full');
  });
});
