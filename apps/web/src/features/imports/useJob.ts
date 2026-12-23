import type { JobResponse } from '@reconly/shared';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '../../lib/queryKeys';
import { getJob } from './api';

export function useJob(orgId: string, jobId: string | null) {
  return useQuery<JobResponse>({
    queryKey: queryKeys.job(orgId, jobId ?? ''),
    queryFn: () => getJob(orgId, jobId!),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (!status || status === 'queued' || status === 'running') {
        return 2000;
      }
      return false;
    },
    retry: false,
  });
}

