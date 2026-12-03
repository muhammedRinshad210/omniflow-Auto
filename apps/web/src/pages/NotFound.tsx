import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { Button } from '../components/ui';

export default function NotFoundPage() {
  return (
    <div className="min-h-[60dvh] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-evergreen-card border border-evergreen-border rounded-card p-6 text-center space-y-3 shadow-mist-sm">
        <div className="w-12 h-12 mx-auto rounded-full bg-evergreen-surface text-evergreen-primary dark:text-evergreen-mint flex items-center justify-center">
          <Compass className="w-6 h-6" />
        </div>
        <h1 className="text-xl font-bold text-evergreen-text">Page not found</h1>
        <p className="text-sm text-evergreen-text-muted">
          That link does not lead to any screen in OmniFlow. Head back to your Inbox to continue.
        </p>
        <Link to="/inbox" className="inline-block pt-1">
          <Button>Go to Inbox</Button>
        </Link>
      </div>
    </div>
  );
}
