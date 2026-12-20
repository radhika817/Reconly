import { Compass } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, EmptyState, PageHeader } from '../components/ui';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function NotFoundPage() {
  useDocumentTitle('Page not found');

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Page not found" description="The requested route does not exist." />
      <EmptyState
        icon={<Compass className="h-4 w-4" strokeWidth={1.5} />}
        title="404 — Route not found"
        description="Check the URL or return to the Overview page."
        action={
          <Link to="/">
            <Button variant="secondary" size="sm">
              Back to Overview
            </Button>
          </Link>
        }
      />
    </div>
  );
}

