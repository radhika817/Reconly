import { useEffect } from 'react';

export function useDocumentTitle(title: string, orgName?: string) {
  useEffect(() => {
    document.title = orgName ? `${title} · ${orgName} · Reconly` : `${title} · Reconly`;
  }, [orgName, title]);
}
