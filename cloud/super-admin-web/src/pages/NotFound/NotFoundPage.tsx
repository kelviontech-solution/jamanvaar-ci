import { useLocation, useNavigate } from 'react-router-dom';
import { MapPinOff } from 'lucide-react';
import { Button, EmptyState } from '../../components/ui';

/**
 * security-audit: an unknown address silently redirected to the Dashboard with no explanation --
 * indistinguishable from the Dashboard being the thing you actually asked for, so a stale
 * bookmark, a typo, or a broken link looked like it worked. This says plainly that the address
 * doesn't exist and shows it, instead of pretending it was never typed.
 */
export function NotFoundPage() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <div className="page-container">
      <EmptyState
        icon={<MapPinOff className="w-6 h-6 text-slate-400" />}
        title="Page not found"
        description={`There's no page at "${location.pathname}". Check the address, or go back to the Dashboard.`}
        action={<Button variant="accent" onClick={() => navigate('/')}>Back to Dashboard</Button>}
      />
    </div>
  );
}
