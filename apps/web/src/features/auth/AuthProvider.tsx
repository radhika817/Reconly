import {
  loginResponseSchema,
  meResponseSchema,
  type LoginResponse,
  type MeResponse,
} from '@reconly/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ApiError,
  NetworkError,
  apiFetch,
  setCsrfToken,
  setUnauthorizedHandler,
} from '../../lib/api';
import { queryKeys } from '../../lib/queryKeys';

export type AuthStatus = 'loading' | 'signedOut' | 'signedIn';

export type AuthUser = MeResponse['user'];
export type AuthMembership = MeResponse['memberships'][number];

interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  memberships: AuthMembership[];
  csrfToken: string | null;
  networkError: NetworkError | null;
  login: (email: string, password: string) => Promise<LoginResponse>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
  retryStartup: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  const [sessionData, setSessionData] = useState<MeResponse | null>(null);
  const [explicitSignedOut, setExplicitSignedOut] = useState(false);

  const meQuery = useQuery({
    queryKey: queryKeys.me,
    queryFn: () =>
      apiFetch('/me', {
        schema: meResponseSchema,
        skipUnauthorizedHandler: true,
      }),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (meQuery.data) {
      setSessionData(meQuery.data);
      setCsrfToken(meQuery.data.csrfToken);
      setExplicitSignedOut(false);
    } else if (meQuery.error instanceof ApiError && meQuery.error.status === 401) {
      setSessionData(null);
      setCsrfToken(null);
      setExplicitSignedOut(true);
    }
  }, [meQuery.data, meQuery.error]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setCsrfToken(null);
      setSessionData(null);
      setExplicitSignedOut(true);
      queryClient.removeQueries({ queryKey: queryKeys.orgPrefix });
      queryClient.removeQueries({ queryKey: queryKeys.me });

      const currentPath = `${location.pathname}${location.search}${location.hash}`;
      if (location.pathname !== '/sign-in') {
        navigate('/sign-in', {
          replace: true,
          state: { reason: 'expired', returnTo: currentPath },
        });
      }
    });

    return () => {
      setUnauthorizedHandler(null);
    };
  }, [location.hash, location.pathname, location.search, navigate, queryClient]);

  const login = useCallback(
    async (email: string, password: string): Promise<LoginResponse> => {
      const data = await apiFetch('/auth/login', {
        method: 'POST',
        body: { email, password },
        schema: loginResponseSchema,
        skipUnauthorizedHandler: true,
      });

      setCsrfToken(data.csrfToken);
      setSessionData(data);
      setExplicitSignedOut(false);
      queryClient.setQueryData(queryKeys.me, data);
      return data;
    },
    [queryClient],
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await apiFetch('/auth/logout', {
        method: 'POST',
        skipUnauthorizedHandler: true,
      });
    } catch {
      // Clear client state even if the server request fails
    } finally {
      setCsrfToken(null);
      setSessionData(null);
      setExplicitSignedOut(true);
      queryClient.clear();
      navigate('/sign-in', { replace: true });
    }
  }, [navigate, queryClient]);

  const refreshMe = useCallback(async (): Promise<void> => {
    const data = await apiFetch('/me', {
      schema: meResponseSchema,
      skipUnauthorizedHandler: true,
    });
    setCsrfToken(data.csrfToken);
    setSessionData(data);
    setExplicitSignedOut(false);
    queryClient.setQueryData(queryKeys.me, data);
  }, [queryClient]);

  const retryStartup = useCallback(() => {
    void meQuery.refetch();
  }, [meQuery]);

  const networkError =
    meQuery.error instanceof NetworkError && !sessionData ? meQuery.error : null;

  const status: AuthStatus = useMemo(() => {
    if (sessionData && !explicitSignedOut) {
      return 'signedIn';
    }
    if (meQuery.isPending && !explicitSignedOut) {
      return 'loading';
    }
    return 'signedOut';
  }, [explicitSignedOut, meQuery.isPending, sessionData]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user: sessionData?.user ?? null,
      memberships: sessionData?.memberships ?? [],
      csrfToken: sessionData?.csrfToken ?? null,
      networkError,
      login,
      logout,
      refreshMe,
      retryStartup,
    }),
    [login, logout, networkError, refreshMe, retryStartup, sessionData, status],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}

