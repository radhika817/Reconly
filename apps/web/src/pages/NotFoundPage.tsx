import { Compass } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, EmptyState, PageHeader } from '../components/ui';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function NotFoundPage() {
  useDocumentTitle('Page not found');

  return (
    <div className="flex min-h-[60vh] flex-col justify-center gap-6 px-4 py-8 mx-auto max-w-[720px]">
      <PageHeader title="Page not found" description="The requested route does not exist." />
      <EmptyState
        icon={<Compass className="h-4 w-4" strokeWidth={1.5} />}
        title="404 — Route not found"
        description="Check the URL or return to your workspace."
        action={
          <Link to="/">
            <Button variant="secondary" size="sm">
              Back to home
            </Button>
          </Link>
        }
      />
    </div>
  );
}
