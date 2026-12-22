import type { MeResponse } from '@reconly/shared';
import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ReconlyMark } from '../components/layout/ReconlyMark';
import { Button, IconButton, Input, Panel } from '../components/ui';
import { useAuth } from '../features/auth/AuthProvider';
import { getLastOrgId, sanitizeReturnTo, setLastOrgId } from '../features/auth/returnTo';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError, NetworkError } from '../lib/api';

interface DemoAccount {
  email: string;
  role: string;
}

const DEMO_ACCOUNTS: DemoAccount[] = [
  { email: 'admin@acme.test', role: 'Acme · Admin' },
  { email: 'analyst@acme.test', role: 'Acme · Analyst' },
  { email: 'reviewer@acme.test', role: 'Acme · Reviewer' },
  { email: 'auditor@acme.test', role: 'Acme · Auditor' },
  { email: 'admin@northwind.test', role: 'Northwind · Admin' },
  { email: 'multi@reconly.test', role: 'Acme (Analyst) & Northwind (Reviewer)' },
];

export function resolvePostLoginPath(
  memberships: MeResponse['memberships'],
  rawReturnTo: unknown,
): string {
  const safeReturnTo = sanitizeReturnTo(rawReturnTo);
  if (safeReturnTo) {
    return safeReturnTo;
  }

  const lastOrgId = getLastOrgId();
  if (lastOrgId && memberships.some((m) => m.orgId === lastOrgId)) {
    return `/orgs/${lastOrgId}/overview`;
  }

  if (memberships.length === 1 && memberships[0]) {
    setLastOrgId(memberships[0].orgId);
    return `/orgs/${memberships[0].orgId}/overview`;
  }

  return '/select-organization';
}

interface LocationState {
  reason?: string;
  returnTo?: string;
}

export function SignInPage() {
  useDocumentTitle('Sign in');

  const { status, memberships, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state as LocationState | null) ?? null;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});

  const alertRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (status === 'signedIn') {
      const target = resolvePostLoginPath(memberships, state?.returnTo);
      navigate(target, { replace: true });
    }
  }, [memberships, navigate, state?.returnTo, status]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setRequestId(null);
    setFieldErrors({});
    setSubmitting(true);

    try {
      const res = await login(email, password);
      const target = resolvePostLoginPath(res.memberships, state?.returnTo);
      navigate(target, { replace: true });
    } catch (err) {
      if (err instanceof NetworkError) {
        setFormError(err.message);
        queueMicrotask(() => alertRef.current?.focus());
      } else if (err instanceof ApiError) {
        if (err.status === 401 && err.code === 'invalid_credentials') {
          setFormError('Email or password is incorrect.');
          queueMicrotask(() => alertRef.current?.focus());
        } else if (err.status === 429 && err.code === 'too_many_attempts') {
          const minutes = err.retryAfterSeconds
            ? Math.max(1, Math.ceil(err.retryAfterSeconds / 60))
            : 15;
          setFormError(
            `Too many attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
          );
          setRequestId(err.requestId);
          queueMicrotask(() => alertRef.current?.focus());
        } else if (err.status === 422 && err.errors && err.errors.length > 0) {
          const nextFieldErrors: { email?: string; password?: string } = {};
          for (const issue of err.errors) {
            if (issue.field === 'email' && !nextFieldErrors.email) {
              nextFieldErrors.email = issue.message;
            } else if (issue.field === 'password' && !nextFieldErrors.password) {
              nextFieldErrors.password = issue.message;
            }
          }
          setFieldErrors(nextFieldErrors);
          if (!nextFieldErrors.email && !nextFieldErrors.password) {
            setFormError(err.detail || 'Validation failed.');
            setRequestId(err.requestId);
            queueMicrotask(() => alertRef.current?.focus());
          } else {
            queueMicrotask(() => {
              if (nextFieldErrors.email) {
                emailRef.current?.focus();
              } else if (nextFieldErrors.password) {
                passwordRef.current?.focus();
              }
            });
          }
        } else {
          setFormError(err.detail || err.title);
          setRequestId(err.requestId);
          queueMicrotask(() => alertRef.current?.focus());
        }
      } else {
        setFormError('An unexpected error occurred.');
        queueMicrotask(() => alertRef.current?.focus());
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-bg-page px-4 py-10">
      <div className="w-full max-w-[360px]">
        <div className="mb-6 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em] text-text-primary">
            <ReconlyMark />
            <span>Reconly</span>
          </div>
          <h1 className="mt-2 text-[20px] font-semibold leading-7 tracking-[-0.01em] text-text-primary">
            Sign in to Reconly
          </h1>
          <p className="text-[13px] leading-5 text-text-secondary">
            Payment reconciliation and exception workspace.
          </p>
        </div>

        {state?.reason === 'expired' && !formError && (
          <div
            role="status"
            className="mb-4 rounded-[var(--radius-md)] border border-border bg-surface-subtle px-3 py-2.5 text-[13px] text-text-secondary"
          >
            Your session expired. Sign in again to continue.
          </div>
        )}

        <Panel>
          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col gap-4">
            {formError && (
              <div
                ref={alertRef}
                role="alert"
                tabIndex={-1}
                className="rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3 py-2.5 text-[13px] text-danger outline-none"
              >
                <p>{formError}</p>
                {requestId && (
                  <p className="mt-1 font-mono text-[11px] text-text-tertiary">
                    Request ID: {requestId}
                  </p>
                )}
              </div>
            )}

            <Input
              ref={emailRef}
              label="Email"
              type="email"
              name="email"
              autoComplete="username"
              placeholder="name@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              error={fieldErrors.email}
              disabled={submitting}
              required
            />

            <div className="flex flex-col gap-1">
              <label htmlFor="signin-password" className="text-[12px] font-medium text-text-secondary">
                Password
              </label>
              <div className="relative">
                <input
                  ref={passwordRef}
                  id="signin-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                  aria-invalid={fieldErrors.password ? true : undefined}
                  required
                  className={`h-8 w-full rounded-[var(--radius-sm)] border bg-surface px-2.5 pr-9 text-[14px] text-text-primary placeholder:text-text-tertiary transition-colors duration-150 ease-out disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-tertiary ${
                    fieldErrors.password
                      ? 'border-danger focus:border-danger'
                      : 'border-border hover:border-border-strong focus:border-accent'
                  }`}
                />
                <div className="absolute right-1 top-1/2 -translate-y-1/2">
                  <IconButton
                    label={showPassword ? 'Hide password' : 'Show password'}
                    size="sm"
                    onClick={() => setShowPassword((prev) => !prev)}
                    disabled={submitting}
                  >
                    {showPassword ? (
                      <EyeOff className="h-3.5 w-3.5" strokeWidth={1.5} />
                    ) : (
                      <Eye className="h-3.5 w-3.5" strokeWidth={1.5} />
                    )}
                  </IconButton>
                </div>
              </div>
              {fieldErrors.password && (
                <p className="text-[12px] text-danger">{fieldErrors.password}</p>
              )}
            </div>

            <Button type="submit" variant="primary" loading={submitting} className="mt-1 w-full">
              Sign in
            </Button>
          </form>
        </Panel>

        {import.meta.env.DEV && (
          <details className="mt-4 rounded-[var(--radius-lg)] border border-border bg-surface px-3.5 py-2.5 text-[12px]">
            <summary className="cursor-pointer select-none font-medium text-text-secondary hover:text-text-primary">
              Demo accounts
            </summary>
            <ul className="mt-2.5 flex flex-col gap-1 border-t border-border pt-2">
              {DEMO_ACCOUNTS.map((acct) => (
                <li key={acct.email}>
                  <button
                    type="button"
                    onClick={() => {
                      setEmail(acct.email);
                      setFieldErrors((prev) => ({ ...prev, email: undefined }));
                      passwordRef.current?.focus();
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] px-1.5 py-1 text-left transition-colors duration-150 hover:bg-surface-subtle"
                  >
                    <span className="font-mono text-[12px] text-accent">{acct.email}</span>
                    <span className="truncate text-[11px] text-text-tertiary">{acct.role}</span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </main>
  );
}

