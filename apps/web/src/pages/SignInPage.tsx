import type { MeResponse } from '@reconly/shared';
import { ChevronDown, Eye, EyeOff, Loader2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AuthLayout } from '../components/layout/AuthLayout';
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
  const [demoOpen, setDemoOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});

  const alertRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const emailId = useId();
  const passwordId = useId();
  const emailErrorId = useId();
  const passwordErrorId = useId();
  const demoPanelId = useId();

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
    <AuthLayout>
      <div className="mb-6">
        <h1 className="text-[23px] font-semibold leading-7 tracking-[-0.02em] text-text-primary">
          Welcome back
        </h1>
        <p className="mt-1 text-[13.5px] leading-5 text-text-secondary">
          Sign in to your reconciliation workspace.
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

        <div className="flex flex-col gap-1.5">
          <label htmlFor={emailId} className="text-[12.5px] font-medium text-text-primary">
            Email
          </label>
          <input
            ref={emailRef}
            id={emailId}
            name="email"
            type="email"
            autoComplete="username"
            placeholder="name@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={submitting}
            aria-invalid={fieldErrors.email ? true : undefined}
            aria-describedby={fieldErrors.email ? emailErrorId : undefined}
            required
            className={`min-h-[44px] sm:min-h-[42px] w-full rounded-[var(--radius-md)] border bg-bg-page/70 px-3.5 text-[14px] text-text-primary placeholder:text-text-tertiary transition-all duration-150 ease-out focus:bg-surface focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-tertiary ${
              fieldErrors.email
                ? 'border-danger focus:border-danger focus:ring-danger/20'
                : 'border-border hover:border-border-strong focus:border-auth-royal focus:ring-auth-royal/20'
            }`}
          />
          {fieldErrors.email && (
            <p id={emailErrorId} className="text-[12px] text-danger">
              {fieldErrors.email}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={passwordId} className="text-[12.5px] font-medium text-text-primary">
            Password
          </label>
          <div className="relative">
            <input
              ref={passwordRef}
              id={passwordId}
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              aria-invalid={fieldErrors.password ? true : undefined}
              aria-describedby={fieldErrors.password ? passwordErrorId : undefined}
              required
              className={`min-h-[44px] sm:min-h-[42px] w-full rounded-[var(--radius-md)] border bg-bg-page/70 px-3.5 pr-11 text-[14px] text-text-primary placeholder:text-text-tertiary transition-all duration-150 ease-out focus:bg-surface focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-text-tertiary ${
                fieldErrors.password
                  ? 'border-danger focus:border-danger focus:ring-danger/20'
                  : 'border-border hover:border-border-strong focus:border-auth-royal focus:ring-auth-royal/20'
              }`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              disabled={submitting}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              className="absolute right-0.5 top-1/2 -translate-y-1/2 inline-flex h-[40px] w-[40px] sm:h-8 sm:w-8 items-center justify-center rounded-[var(--radius-sm)] text-text-secondary transition-colors duration-150 ease-out hover:bg-surface-subtle hover:text-text-primary disabled:pointer-events-none disabled:opacity-50"
            >
              {showPassword ? (
                <EyeOff className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <Eye className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
              )}
            </button>
          </div>
          {fieldErrors.password && (
            <p id={passwordErrorId} className="text-[12px] text-danger">
              {fieldErrors.password}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="mt-1.5 inline-flex min-h-[44px] sm:min-h-[42px] w-full items-center justify-center gap-2 rounded-[var(--radius-md)] bg-auth-royal px-4 text-[14px] font-medium text-white shadow-xs transition-colors duration-150 ease-out hover:bg-auth-royal-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-auth-royal disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          <span>Sign in</span>
        </button>
      </form>

      {import.meta.env.DEV && (
        <div className="mt-5 rounded-[var(--radius-md)] border border-border bg-bg-page/80 p-2">
          <button
            type="button"
            aria-expanded={demoOpen}
            aria-controls={demoPanelId}
            onClick={() => setDemoOpen((prev) => !prev)}
            className="flex min-h-[44px] sm:min-h-[34px] w-full items-center justify-between rounded-[var(--radius-sm)] px-2 text-[12px] font-medium text-text-secondary transition-colors duration-150 ease-out hover:text-text-primary"
          >
            <span className="inline-flex items-center gap-2">
              <span>Demo accounts</span>
              <span
                aria-hidden="true"
                className="rounded-full border border-border bg-surface px-1.5 py-0.2 text-[10.5px] tabular-nums text-text-tertiary"
              >
                {DEMO_ACCOUNTS.length}
              </span>
            </span>
            <ChevronDown
              className={`h-4 w-4 transition-transform duration-150 ease-out ${
                demoOpen ? 'rotate-180' : ''
              }`}
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </button>

          {demoOpen && (
            <ul id={demoPanelId} className="mt-1.5 flex flex-col gap-1 border-t border-border pt-2">
              {DEMO_ACCOUNTS.map((acct) => (
                <li key={acct.email}>
                  <button
                    type="button"
                    onClick={() => {
                      setEmail(acct.email);
                      setFieldErrors((prev) => ({ ...prev, email: undefined }));
                      passwordRef.current?.focus();
                    }}
                    className="flex min-h-[44px] sm:min-h-[34px] w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] bg-surface px-2.5 py-1 text-left transition-colors duration-150 ease-out hover:bg-surface-subtle"
                  >
                    <span className="font-mono text-[12px] font-medium text-accent">
                      {acct.email}
                    </span>
                    <span className="truncate rounded-[var(--radius-sm)] border border-border bg-bg-page px-1.5 py-0.5 text-[10.5px] font-medium text-text-secondary">
                      {acct.role}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </AuthLayout>
  );
}
