import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AMOUNT_GROUPINGS,
  AMOUNT_UNITS,
  GATEWAY_KINDS,
  type DateFormatOption,
  type GetImportMappingResponse,
  type ImportBatch,
  type ImportPreview,
  type MappingCheck,
  type MappingProfile,
} from '@reconly/shared';
import { AlertTriangle, Check, RotateCcw, X } from 'lucide-react';
import {
  Button,
  Checkbox,
  Input,
  Panel,
  Select,
  useToast,
} from '../../../components/ui';
import { ApiError, NetworkError } from '../../../lib/api';
import { checkImportMapping, putImportMapping } from '../api';
import { MappingCheckPanel } from './MappingCheckPanel';
import {
  buildColumnSelectOptions,
  COMMON_TIMEZONES,
  formatMappingOrigin,
  getAllTimezones,
  getDistinctPreviewValues,
  getFormatOptionsForColumn,
  getUsedColumnMap,
} from './mapping-helpers';

export interface MappingFormProps {
  orgId: string;
  batch: ImportBatch;
  preview: ImportPreview;
  initialMapping: GetImportMappingResponse;
  onSaved: () => void;
  onReload: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

const IDENTIFICATION_KEYS = [
  'externalId',
  'reference',
  'referenceAlt',
  'settlementId',
  'description',
  'status',
  'kind',
] as const;

type IdentificationKey = (typeof IDENTIFICATION_KEYS)[number];

function createFallbackProfile(sourceKind: 'gateway' | 'bank'): MappingProfile {
  if (sourceKind === 'gateway') {
    return {
      schemaVersion: 1,
      sourceKind: 'gateway',
      fields: {},
      referenceOptions: { trim: true, uppercase: true, stripPrefixes: [] },
      amount: {
        mode: 'single',
        column: '',
        unit: 'major_decimal',
        grouping: 'auto',
        stripSymbols: [],
      },
      currency: { fixed: 'INR' },
      direction: { source: 'kind' },
      kindMap: {},
      dates: { timezone: 'Asia/Kolkata' },
    };
  }
  return {
    schemaVersion: 1,
    sourceKind: 'bank',
    fields: {},
    referenceOptions: { trim: true, uppercase: true, stripPrefixes: [] },
    amount: {
      mode: 'debit_credit',
      debitColumn: '',
      creditColumn: '',
      unit: 'major_decimal',
      grouping: 'auto',
      stripSymbols: [],
    },
    currency: { fixed: 'INR' },
    direction: { source: 'debit_credit' },
    dates: { timezone: 'Asia/Kolkata' },
  };
}

function getInitialUnselectedDateFormats(
  mapping: GetImportMappingResponse,
  preview: ImportPreview,
): { occurredAt: boolean; valueDate: boolean } {
  const profile = mapping.current.profile;
  if (!profile || mapping.current.origin !== 'suggested') {
    return { occurredAt: false, valueDate: false };
  }
  const needs = new Set(mapping.current.needsConfirmation);
  const occurredAtCandidates = profile.dates.occurredAt
    ? getFormatOptionsForColumn(preview.columns, profile.dates.occurredAt.column)
    : [];
  const valueDateCandidates = profile.dates.valueDate
    ? getFormatOptionsForColumn(preview.columns, profile.dates.valueDate.column)
    : [];

  return {
    occurredAt:
      occurredAtCandidates.length > 1 && needs.has('dates.occurredAt.format'),
    valueDate:
      valueDateCandidates.length > 1 && needs.has('dates.valueDate.format'),
  };
}

function ConfirmationControl({
  fieldPath,
  unconfirmed,
  lowConfidence,
  onConfirm,
}: {
  fieldPath: string;
  unconfirmed: boolean;
  lowConfidence: boolean;
  onConfirm: (path: string) => void;
}) {
  if (!unconfirmed && !lowConfidence) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
      {unconfirmed && (
        <>
          <span className="inline-flex items-center gap-1 font-medium text-warning">
            <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            Needs your confirmation
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onConfirm(fieldPath)}
            aria-label={`Confirm ${fieldPath}`}
          >
            <Check className="h-3 w-3" strokeWidth={1.5} aria-hidden="true" />
            Confirm
          </Button>
        </>
      )}
      {!unconfirmed && lowConfidence && (
        <span className="text-text-secondary">Low confidence</span>
      )}
    </div>
  );
}

export function MappingForm({
  orgId,
  batch,
  preview,
  initialMapping,
  onSaved,
  onReload,
  onDirtyChange,
}: MappingFormProps) {
  const { toast } = useToast();
  const formRef = useRef<HTMLFormElement>(null);

  const baseProfile = useMemo(
    () => initialMapping.current.profile ?? createFallbackProfile(batch.kind),
    [initialMapping.current.profile, batch.kind],
  );

  const [profile, setProfile] = useState<MappingProfile>(baseProfile);
  const [unconfirmedFields, setUnconfirmedFields] = useState<Set<string>>(
    () => new Set(initialMapping.current.needsConfirmation),
  );
  const [unselectedDateFormats, setUnselectedDateFormats] = useState(() =>
    getInitialUnselectedDateFormats(initialMapping, preview),
  );
  const [saveAsProfile, setSaveAsProfile] = useState(true);
  const [isDirty, setIsDirty] = useState(false);

  const [tzFilter, setTzFilter] = useState('');
  const [stripSymbolInput, setStripSymbolInput] = useState('');
  const [stripSymbolError, setStripSymbolError] = useState<string | null>(null);
  const [stripPrefixInput, setStripPrefixInput] = useState('');
  const [stripPrefixError, setStripPrefixError] = useState<string | null>(null);

  const [checkResult, setCheckResult] = useState<MappingCheck | null>(
    initialMapping.check,
  );
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const checkSeqRef = useRef(0);
  const isFirstRenderRef = useRef(true);

  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<{
    message: string;
    requestId?: string;
    isConflict?: boolean;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // Reset form state if initialMapping or batch version reloads
  useEffect(() => {
    setProfile(initialMapping.current.profile ?? createFallbackProfile(batch.kind));
    setUnconfirmedFields(new Set(initialMapping.current.needsConfirmation));
    setUnselectedDateFormats(
      getInitialUnselectedDateFormats(initialMapping, preview),
    );
    setCheckResult(initialMapping.check);
    setCheckError(null);
    setSubmitError(null);
    setFieldErrors({});
    setIsDirty(false);
    isFirstRenderRef.current = true;
  }, [initialMapping, batch.kind, batch.version, preview]);

  // Debounced live check (400ms) with stale-response guard
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }

    const seq = ++checkSeqRef.current;
    const timer = window.setTimeout(async () => {
      setChecking(true);
      setCheckError(null);
      try {
        const res = await checkImportMapping(orgId, batch.id, profile);
        if (seq !== checkSeqRef.current) return;
        setCheckResult(res);
      } catch (err) {
        if (seq !== checkSeqRef.current) return;
        if (err instanceof ApiError) {
          if (err.status === 422) {
            setCheckError('Fix incomplete mapping fields to preview normalized rows.');
          } else {
            setCheckError(
              err.requestId
                ? `${err.detail} (Request ID: ${err.requestId})`
                : err.detail,
            );
          }
        } else if (err instanceof NetworkError) {
          setCheckError('Cannot reach the server');
        } else {
          setCheckError('Unable to check mapping.');
        }
      } finally {
        if (seq === checkSeqRef.current) {
          setChecking(false);
        }
      }
    }, 400);

    return () => {
      window.clearTimeout(timer);
    };
  }, [orgId, batch.id, profile]);

  const confirmPath = useCallback((path: string) => {
    setUnconfirmedFields((prev) => {
      if (!prev.has(path)) return prev;
      const next = new Set(prev);
      next.delete(path);
      return next;
    });
  }, []);

  const updateProfile = useCallback(
    (updater: (prev: MappingProfile) => MappingProfile, confirmedPath?: string) => {
      setProfile((prev) => updater(prev));
      setIsDirty(true);
      setSubmitError(null);
      if (confirmedPath) {
        confirmPath(confirmedPath);
        setFieldErrors((prev) => {
          if (!prev[confirmedPath]) return prev;
          const next = { ...prev };
          delete next[confirmedPath];
          return next;
        });
      }
    },
    [confirmPath],
  );

  const handleReset = () => {
    setProfile(baseProfile);
    setUnconfirmedFields(new Set(initialMapping.current.needsConfirmation));
    setUnselectedDateFormats(
      getInitialUnselectedDateFormats(initialMapping, preview),
    );
    setCheckResult(initialMapping.check);
    setCheckError(null);
    setSubmitError(null);
    setFieldErrors({});
    setIsDirty(false);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (unconfirmedFields.size > 0 || unselectedDateFormats.occurredAt || unselectedDateFormats.valueDate) {
      return;
    }

    setSaving(true);
    setSubmitError(null);
    setFieldErrors({});

    try {
      await putImportMapping(orgId, batch.id, {
        profile,
        saveAsProfile,
        version: batch.version,
        idempotencyKey: crypto.randomUUID(),
      });
      setIsDirty(false);
      toast({
        variant: 'success',
        title: 'Mapping saved',
        description: saveAsProfile
          ? 'Profile saved for future imports with matching headers.'
          : 'Mapping applied to this batch.',
      });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 409 && err.code === 'version_conflict') {
          setSubmitError({
            message: 'This import changed while you were editing.',
            requestId: err.requestId,
            isConflict: true,
          });
        } else if (err.status === 422 && err.errors?.length) {
          const mapped: Record<string, string> = {};
          for (const item of err.errors) {
            if (!mapped[item.field]) {
              mapped[item.field] = item.message;
            }
          }
          setFieldErrors(mapped);
          setSubmitError({
            message: 'Please fix the highlighted mapping errors.',
            requestId: err.requestId,
          });
          window.requestAnimationFrame(() => {
            const firstInvalid = formRef.current?.querySelector<HTMLElement>(
              '[aria-invalid="true"]',
            );
            firstInvalid?.focus();
          });
        } else {
          setSubmitError({
            message: err.detail || err.title,
            requestId: err.requestId,
          });
        }
      } else if (err instanceof NetworkError) {
        setSubmitError({ message: 'Cannot reach the server' });
      } else {
        setSubmitError({ message: 'Failed to save mapping.' });
      }
    } finally {
      setSaving(false);
    }
  };

  const usedMap = useMemo(() => getUsedColumnMap(profile), [profile]);
  const allTimezones = useMemo(() => getAllTimezones(), []);
  const filteredTimezones = useMemo(() => {
    const query = tzFilter.trim().toLowerCase();
    if (!query) {
      const rest = allTimezones.filter(
        (z) => !(COMMON_TIMEZONES as readonly string[]).includes(z),
      );
      return [...COMMON_TIMEZONES, ...rest];
    }
    return allTimezones.filter((z) => z.toLowerCase().includes(query));
  }, [allTimezones, tzFilter]);

  const identificationCatalogue = useMemo(
    () =>
      initialMapping.fieldCatalogue.filter((item) =>
        (IDENTIFICATION_KEYS as readonly string[]).includes(item.key),
      ),
    [initialMapping.fieldCatalogue],
  );

  const distinctKinds = useMemo(() => {
    const fromPreview = getDistinctPreviewValues(preview, profile.fields.kind?.column);
    const fromMap = Object.keys(profile.kindMap ?? {});
    return Array.from(new Set([...fromPreview, ...fromMap]));
  }, [preview, profile.fields.kind?.column, profile.kindMap]);

  const distinctDirections = useMemo(() => {
    if (profile.direction.source !== 'column') return [];
    const fromPreview = getDistinctPreviewValues(preview, profile.direction.column);
    const fromMap = Object.keys(profile.direction.map ?? {});
    return Array.from(new Set([...fromPreview, ...fromMap]));
  }, [preview, profile.direction]);

  const occurredAtFormatOpts = useMemo(
    () => getFormatOptionsForColumn(preview.columns, profile.dates.occurredAt?.column),
    [preview.columns, profile.dates.occurredAt?.column],
  );

  const valueDateFormatOpts = useMemo(
    () => getFormatOptionsForColumn(preview.columns, profile.dates.valueDate?.column),
    [preview.columns, profile.dates.valueDate?.column],
  );

  const hasUnconfirmed =
    unconfirmedFields.size > 0 ||
    unselectedDateFormats.occurredAt ||
    unselectedDateFormats.valueDate;

  const isLowConfidence = (path: string) =>
    initialMapping.current.fieldConfidence[path] === 'low';

  const handleAddStripSymbol = () => {
    const val = stripSymbolInput.trim();
    if (!val) return;
    if (/[\d.,]/.test(val)) {
      setStripSymbolError('Symbols cannot contain digits, "." or ",".');
      return;
    }
    if (profile.amount.stripSymbols.length >= 5) {
      setStripSymbolError('Maximum 5 strip symbols allowed.');
      return;
    }
    if (profile.amount.stripSymbols.includes(val)) {
      setStripSymbolInput('');
      setStripSymbolError(null);
      return;
    }
    setStripSymbolError(null);
    setStripSymbolInput('');
    updateProfile((prev) => ({
      ...prev,
      amount: {
        ...prev.amount,
        stripSymbols: [...prev.amount.stripSymbols, val],
      },
    }));
  };

  const handleAddStripPrefix = () => {
    const val = stripPrefixInput.trim();
    if (!val) return;
    if (val.length > 20) {
      setStripPrefixError('Prefix must be 20 characters or fewer.');
      return;
    }
    if (profile.referenceOptions.stripPrefixes.length >= 10) {
      setStripPrefixError('Maximum 10 prefixes allowed.');
      return;
    }
    if (profile.referenceOptions.stripPrefixes.includes(val)) {
      setStripPrefixInput('');
      setStripPrefixError(null);
      return;
    }
    setStripPrefixError(null);
    setStripPrefixInput('');
    updateProfile((prev) => ({
      ...prev,
      referenceOptions: {
        ...prev.referenceOptions,
        stripPrefixes: [...prev.referenceOptions.stripPrefixes, val],
      },
    }));
  };

  return (
    <div className="flex flex-col gap-5">
      <Panel
        title="Column mapping"
        description={formatMappingOrigin(
          initialMapping.current.origin,
          initialMapping.current.profileVersion,
        )}
      >
        <form ref={formRef} onSubmit={handleSave} className="flex flex-col gap-6" noValidate>
          {batch.status === 'validated' && (
            <div
              role="status"
              className="rounded-[var(--radius-md)] border border-border bg-surface-subtle px-3 py-2 text-[12px] text-text-secondary"
            >
              This batch is already validated. Saving a changed mapping will reset validation so you can re-validate.
            </div>
          )}

          {submitError && (
            <div
              role="alert"
              className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3 py-2.5 text-[12px] text-danger sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <p className="font-medium">{submitError.message}</p>
                {submitError.requestId && (
                  <p className="mt-0.5 font-mono text-[11px] text-text-tertiary">
                    Request ID: {submitError.requestId}
                  </p>
                )}
              </div>
              {submitError.isConflict && (
                <Button type="button" variant="secondary" size="sm" onClick={onReload}>
                  Reload
                </Button>
              )}
            </div>
          )}

          {/* 1. Identification */}
          <fieldset className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border p-4">
            <legend className="px-1.5 text-[13px] font-semibold text-text-primary">
              Identification
            </legend>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {identificationCatalogue.map((item) => {
                const key = item.key as IdentificationKey;
                const fieldPath = `fields.${key}`;
                const value = profile.fields[key]?.column ?? '';
                const options = buildColumnSelectOptions(
                  preview.columns,
                  usedMap,
                  key,
                  !item.requiredAtProfile,
                );
                return (
                  <div key={key} className="flex flex-col">
                    <Select
                      label={`${item.label}${item.requiredAtProfile ? ' *' : ''}`}
                      options={options}
                      value={value}
                      error={fieldErrors[fieldPath]}
                      onChange={(e) => {
                        const col = e.target.value;
                        updateProfile((prev) => {
                          const nextFields = { ...prev.fields };
                          if (col) {
                            nextFields[key] = { column: col };
                          } else {
                            delete nextFields[key];
                          }
                          return { ...prev, fields: nextFields };
                        }, fieldPath);
                      }}
                    />
                    <p className="mt-1 text-[11px] text-text-secondary">{item.description}</p>
                    <ConfirmationControl
                      fieldPath={fieldPath}
                      unconfirmed={unconfirmedFields.has(fieldPath)}
                      lowConfidence={isLowConfidence(fieldPath)}
                      onConfirm={confirmPath}
                    />
                  </div>
                );
              })}
            </div>
          </fieldset>

          {/* 2. Amount */}
          <fieldset className="flex flex-col gap-4 rounded-[var(--radius-md)] border border-border p-4">
            <legend className="px-1.5 text-[13px] font-semibold text-text-primary">
              Amount
            </legend>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="flex flex-col">
                <Select
                  label="Amount mode"
                  value={profile.amount.mode}
                  error={fieldErrors['amount.mode']}
                  options={[
                    { value: 'single', label: 'Single amount column' },
                    ...(profile.sourceKind === 'bank'
                      ? [{ value: 'debit_credit', label: 'Separate debit & credit columns' }]
                      : []),
                    { value: 'gross_fee_tax_net', label: 'Gross, fee, tax & net columns' },
                  ]}
                  onChange={(e) => {
                    const mode = e.target.value as MappingProfile['amount']['mode'];
                    updateProfile((prev) => {
                      const base = {
                        unit: prev.amount.unit,
                        grouping: prev.amount.grouping,
                        stripSymbols: prev.amount.stripSymbols,
                      };
                      if (mode === 'single') {
                        return {
                          ...prev,
                          amount: { mode: 'single', column: '', ...base },
                          direction:
                            prev.direction.source === 'debit_credit'
                              ? prev.sourceKind === 'gateway'
                                ? { source: 'kind' }
                                : { source: 'sign' }
                              : prev.direction,
                        };
                      }
                      if (mode === 'debit_credit') {
                        return {
                          ...prev,
                          amount: {
                            mode: 'debit_credit',
                            debitColumn: '',
                            creditColumn: '',
                            ...base,
                          },
                          direction: { source: 'debit_credit' },
                        };
                      }
                      return {
                        ...prev,
                        amount: { mode: 'gross_fee_tax_net', grossColumn: '', ...base },
                        direction:
                          prev.direction.source === 'debit_credit'
                            ? prev.sourceKind === 'gateway'
                              ? { source: 'kind' }
                              : { source: 'sign' }
                            : prev.direction,
                      };
                    }, 'amount.mode');
                  }}
                />
                <ConfirmationControl
                  fieldPath="amount.mode"
                  unconfirmed={unconfirmedFields.has('amount.mode')}
                  lowConfidence={isLowConfidence('amount.mode')}
                  onConfirm={confirmPath}
                />
              </div>

              <div className="flex flex-col">
                <Select
                  label="Amount unit"
                  value={profile.amount.unit}
                  error={fieldErrors['amount.unit']}
                  options={AMOUNT_UNITS.map((u) => ({
                    value: u,
                    label:
                      u === 'major_decimal'
                        ? 'Major decimal (e.g. rupees: 100.50)'
                        : 'Minor integer (e.g. paise: 10050)',
                  }))}
                  onChange={(e) => {
                    const unit = e.target.value as (typeof AMOUNT_UNITS)[number];
                    updateProfile(
                      (prev) => ({ ...prev, amount: { ...prev.amount, unit } }),
                      'amount.unit',
                    );
                  }}
                />
                <p className="mt-1 text-[11px] text-text-secondary">
                  {profile.amount.unit === 'major_decimal'
                    ? 'Values are in major units such as rupees (e.g. 100.50 means 100 rupees and 50 paise).'
                    : 'Values are already in minor integer units such as paise (e.g. 10050 means 100 rupees and 50 paise).'}
                </p>
                <ConfirmationControl
                  fieldPath="amount.unit"
                  unconfirmed={unconfirmedFields.has('amount.unit')}
                  lowConfidence={isLowConfidence('amount.unit')}
                  onConfirm={confirmPath}
                />
              </div>

              <Select
                label="Thousands grouping"
                value={profile.amount.grouping}
                error={fieldErrors['amount.grouping']}
                options={AMOUNT_GROUPINGS.map((g) => ({
                  value: g,
                  label:
                    g === 'auto'
                      ? 'Auto (detect western & Indian)'
                      : g === 'none'
                        ? 'None'
                        : g === 'western'
                          ? 'Western (100,000.00)'
                          : 'Indian (1,00,000.00)',
                }))}
                onChange={(e) => {
                  const grouping = e.target.value as (typeof AMOUNT_GROUPINGS)[number];
                  updateProfile(
                    (prev) => ({ ...prev, amount: { ...prev.amount, grouping } }),
                    'amount.grouping',
                  );
                }}
              />
            </div>

            {profile.amount.mode === 'single' && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="flex flex-col">
                  <Select
                    label="Amount column *"
                    value={profile.amount.column}
                    error={fieldErrors['amount.column']}
                    options={buildColumnSelectOptions(preview.columns, usedMap, 'amount', true)}
                    onChange={(e) => {
                      const column = e.target.value;
                      updateProfile(
                        (prev) =>
                          prev.amount.mode === 'single'
                            ? { ...prev, amount: { ...prev.amount, column } }
                            : prev,
                        'amount.column',
                      );
                    }}
                  />
                  <ConfirmationControl
                    fieldPath="amount.column"
                    unconfirmed={unconfirmedFields.has('amount.column')}
                    lowConfidence={isLowConfidence('amount.column')}
                    onConfirm={confirmPath}
                  />
                </div>
              </div>
            )}

            {profile.amount.mode === 'debit_credit' && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="flex flex-col">
                  <Select
                    label="Debit column *"
                    value={profile.amount.debitColumn}
                    error={fieldErrors['amount.debitColumn']}
                    options={buildColumnSelectOptions(
                      preview.columns,
                      usedMap,
                      'debitColumn',
                      true,
                    )}
                    onChange={(e) => {
                      const debitColumn = e.target.value;
                      updateProfile(
                        (prev) =>
                          prev.amount.mode === 'debit_credit'
                            ? { ...prev, amount: { ...prev.amount, debitColumn } }
                            : prev,
                        'amount.debitColumn',
                      );
                    }}
                  />
                  <ConfirmationControl
                    fieldPath="amount.debitColumn"
                    unconfirmed={unconfirmedFields.has('amount.debitColumn')}
                    lowConfidence={isLowConfidence('amount.debitColumn')}
                    onConfirm={confirmPath}
                  />
                </div>
                <div className="flex flex-col">
                  <Select
                    label="Credit column *"
                    value={profile.amount.creditColumn}
                    error={fieldErrors['amount.creditColumn']}
                    options={buildColumnSelectOptions(
                      preview.columns,
                      usedMap,
                      'creditColumn',
                      true,
                    )}
                    onChange={(e) => {
                      const creditColumn = e.target.value;
                      updateProfile(
                        (prev) =>
                          prev.amount.mode === 'debit_credit'
                            ? { ...prev, amount: { ...prev.amount, creditColumn } }
                            : prev,
                        'amount.creditColumn',
                      );
                    }}
                  />
                  <ConfirmationControl
                    fieldPath="amount.creditColumn"
                    unconfirmed={unconfirmedFields.has('amount.creditColumn')}
                    lowConfidence={isLowConfidence('amount.creditColumn')}
                    onConfirm={confirmPath}
                  />
                </div>
              </div>
            )}

            {profile.amount.mode === 'gross_fee_tax_net' && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="flex flex-col">
                  <Select
                    label="Gross amount column *"
                    value={profile.amount.grossColumn}
                    error={fieldErrors['amount.grossColumn']}
                    options={buildColumnSelectOptions(
                      preview.columns,
                      usedMap,
                      'grossColumn',
                      true,
                    )}
                    onChange={(e) => {
                      const grossColumn = e.target.value;
                      updateProfile(
                        (prev) =>
                          prev.amount.mode === 'gross_fee_tax_net'
                            ? { ...prev, amount: { ...prev.amount, grossColumn } }
                            : prev,
                        'amount.grossColumn',
                      );
                    }}
                  />
                  <ConfirmationControl
                    fieldPath="amount.grossColumn"
                    unconfirmed={unconfirmedFields.has('amount.grossColumn')}
                    lowConfidence={isLowConfidence('amount.grossColumn')}
                    onConfirm={confirmPath}
                  />
                </div>
                <Select
                  label="Fee column"
                  value={profile.amount.feeColumn ?? ''}
                  error={fieldErrors['amount.feeColumn']}
                  options={buildColumnSelectOptions(preview.columns, usedMap, 'feeColumn', true)}
                  onChange={(e) => {
                    const feeColumn = e.target.value || undefined;
                    updateProfile(
                      (prev) =>
                        prev.amount.mode === 'gross_fee_tax_net'
                          ? { ...prev, amount: { ...prev.amount, feeColumn } }
                          : prev,
                      'amount.feeColumn',
                    );
                  }}
                />
                <Select
                  label="Tax column"
                  value={profile.amount.taxColumn ?? ''}
                  error={fieldErrors['amount.taxColumn']}
                  options={buildColumnSelectOptions(preview.columns, usedMap, 'taxColumn', true)}
                  onChange={(e) => {
                    const taxColumn = e.target.value || undefined;
                    updateProfile(
                      (prev) =>
                        prev.amount.mode === 'gross_fee_tax_net'
                          ? { ...prev, amount: { ...prev.amount, taxColumn } }
                          : prev,
                      'amount.taxColumn',
                    );
                  }}
                />
                <Select
                  label="Net amount column"
                  value={profile.amount.netColumn ?? ''}
                  error={fieldErrors['amount.netColumn']}
                  options={buildColumnSelectOptions(preview.columns, usedMap, 'netColumn', true)}
                  onChange={(e) => {
                    const netColumn = e.target.value || undefined;
                    updateProfile(
                      (prev) =>
                        prev.amount.mode === 'gross_fee_tax_net'
                          ? { ...prev, amount: { ...prev.amount, netColumn } }
                          : prev,
                      'amount.netColumn',
                    );
                  }}
                />
              </div>
            )}

            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-48">
                  <Input
                    label="Strip currency symbols"
                    placeholder="e.g. ₹ or INR"
                    value={stripSymbolInput}
                    error={stripSymbolError ?? undefined}
                    onChange={(e) => setStripSymbolInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddStripSymbol();
                      }
                    }}
                  />
                </div>
                <Button type="button" variant="secondary" size="sm" onClick={handleAddStripSymbol}>
                  Add symbol
                </Button>
              </div>
              {profile.amount.stripSymbols.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {profile.amount.stripSymbols.map((sym) => (
                    <span
                      key={sym}
                      className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-2 py-0.5 font-mono text-[12px] text-text-primary"
                    >
                      {sym}
                      <button
                        type="button"
                        onClick={() =>
                          updateProfile((prev) => ({
                            ...prev,
                            amount: {
                              ...prev.amount,
                              stripSymbols: prev.amount.stripSymbols.filter((s) => s !== sym),
                            },
                          }))
                        }
                        aria-label={`Remove symbol ${sym}`}
                        className="rounded text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <X className="h-3 w-3" strokeWidth={1.5} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </fieldset>

          {/* 3. Currency */}
          <fieldset className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border p-4">
            <legend className="px-1.5 text-[13px] font-semibold text-text-primary">
              Currency
            </legend>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Select
                label="Currency source"
                value={'fixed' in profile.currency ? 'fixed' : 'column'}
                options={[
                  { value: 'fixed', label: 'Fixed currency code' },
                  { value: 'column', label: 'From column' },
                ]}
                onChange={(e) => {
                  const mode = e.target.value;
                  updateProfile(
                    (prev) => ({
                      ...prev,
                      currency: mode === 'fixed' ? { fixed: 'INR' } : { column: '' },
                    }),
                    'currency',
                  );
                }}
              />
              {'fixed' in profile.currency ? (
                <div className="flex flex-col">
                  <Input
                    label="Currency code (3-letter ISO) *"
                    value={profile.currency.fixed}
                    maxLength={3}
                    error={fieldErrors['currency.fixed']}
                    onChange={(e) => {
                      const fixed = e.target.value.toUpperCase();
                      updateProfile(
                        (prev) => ({ ...prev, currency: { fixed } }),
                        'currency.fixed',
                      );
                    }}
                  />
                  <ConfirmationControl
                    fieldPath="currency.fixed"
                    unconfirmed={unconfirmedFields.has('currency.fixed')}
                    lowConfidence={isLowConfidence('currency.fixed')}
                    onConfirm={confirmPath}
                  />
                </div>
              ) : (
                <div className="flex flex-col">
                  <Select
                    label="Currency column *"
                    value={profile.currency.column}
                    error={fieldErrors['currency.column']}
                    options={buildColumnSelectOptions(preview.columns, usedMap, 'currency', true)}
                    onChange={(e) => {
                      const column = e.target.value;
                      updateProfile(
                        (prev) => ({ ...prev, currency: { column } }),
                        'currency.column',
                      );
                    }}
                  />
                  <ConfirmationControl
                    fieldPath="currency.column"
                    unconfirmed={unconfirmedFields.has('currency.column')}
                    lowConfidence={isLowConfidence('currency.column')}
                    onConfirm={confirmPath}
                  />
                </div>
              )}
            </div>
          </fieldset>

          {/* 4. Direction & Kind values */}
          <fieldset className="flex flex-col gap-4 rounded-[var(--radius-md)] border border-border p-4">
            <legend className="px-1.5 text-[13px] font-semibold text-text-primary">
              Direction{profile.sourceKind === 'gateway' ? ' & Kind values' : ''}
            </legend>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Select
                label="Direction source"
                value={profile.direction.source}
                error={fieldErrors['direction.source']}
                options={
                  profile.amount.mode === 'debit_credit'
                    ? [{ value: 'debit_credit', label: 'From debit and credit columns' }]
                    : [
                        ...(profile.sourceKind === 'gateway'
                          ? [{ value: 'kind', label: 'From transaction kind' }]
                          : []),
                        { value: 'sign', label: 'From amount sign' },
                        { value: 'column', label: 'From a column' },
                        { value: 'fixed', label: 'Fixed direction' },
                      ]
                }
                onChange={(e) => {
                  const source = e.target.value as MappingProfile['direction']['source'];
                  updateProfile((prev) => {
                    if (source === 'kind') return { ...prev, direction: { source: 'kind' } };
                    if (source === 'debit_credit') {
                      return { ...prev, direction: { source: 'debit_credit' } };
                    }
                    if (source === 'sign') return { ...prev, direction: { source: 'sign' } };
                    if (source === 'column') {
                      return { ...prev, direction: { source: 'column', column: '', map: {} } };
                    }
                    return { ...prev, direction: { source: 'fixed', value: 'credit' } };
                  }, 'direction.source');
                }}
              />

              {profile.direction.source === 'fixed' && (
                <Select
                  label="Fixed direction"
                  value={profile.direction.value}
                  options={[
                    { value: 'credit', label: 'Credit' },
                    { value: 'debit', label: 'Debit' },
                  ]}
                  onChange={(e) => {
                    const value = e.target.value as 'credit' | 'debit';
                    updateProfile((prev) => ({
                      ...prev,
                      direction: { source: 'fixed', value },
                    }));
                  }}
                />
              )}

              {profile.direction.source === 'column' && (
                <Select
                  label="Direction column *"
                  value={profile.direction.column}
                  error={fieldErrors['direction.column']}
                  options={buildColumnSelectOptions(preview.columns, usedMap, 'direction', true)}
                  onChange={(e) => {
                    const column = e.target.value;
                    updateProfile((prev) => ({
                      ...prev,
                      direction: {
                        source: 'column',
                        column,
                        map: prev.direction.source === 'column' ? prev.direction.map : {},
                      },
                    }));
                  }}
                />
              )}
            </div>

            {profile.direction.source === 'column' && distinctDirections.length > 0 && (
              <div className="flex flex-col gap-2">
                <p className="text-[12px] font-medium text-text-secondary">
                  Map column values to credit or debit
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {distinctDirections.map((rawVal) => (
                    <div key={rawVal} className="flex items-center gap-2">
                      <span className="min-w-28 truncate font-mono text-[12px] text-text-primary">
                        {rawVal}
                      </span>
                      <Select
                        aria-label={`Direction for ${rawVal}`}
                        value={
                          profile.direction.source === 'column'
                            ? profile.direction.map[rawVal] ?? ''
                            : ''
                        }
                        options={[
                          { value: '', label: 'Select...' },
                          { value: 'credit', label: 'Credit' },
                          { value: 'debit', label: 'Debit' },
                        ]}
                        onChange={(e) => {
                          const dir = e.target.value as 'credit' | 'debit' | '';
                          updateProfile((prev) => {
                            if (prev.direction.source !== 'column') return prev;
                            const nextMap = { ...prev.direction.map };
                            if (dir) nextMap[rawVal] = dir;
                            else delete nextMap[rawVal];
                            return { ...prev, direction: { ...prev.direction, map: nextMap } };
                          });
                        }}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {profile.sourceKind === 'gateway' && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[12px] font-medium text-text-secondary">
                    Kind value mapping
                  </p>
                  <ConfirmationControl
                    fieldPath="kindMap"
                    unconfirmed={unconfirmedFields.has('kindMap')}
                    lowConfidence={isLowConfidence('kindMap')}
                    onConfirm={confirmPath}
                  />
                </div>
                {fieldErrors['kindMap'] && (
                  <p role="alert" className="text-[12px] text-danger">
                    {fieldErrors['kindMap']}
                  </p>
                )}
                {distinctKinds.length === 0 ? (
                  <p className="text-[12px] text-text-secondary">
                    Select a Kind column under Identification to map kind values from the preview.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {distinctKinds.map((rawKind) => (
                      <div key={rawKind} className="flex items-center gap-2">
                        <span
                          className="min-w-28 truncate font-mono text-[12px] text-text-primary"
                          title={rawKind}
                        >
                          {rawKind}
                        </span>
                        <Select
                          aria-label={`Canonical kind for ${rawKind}`}
                          value={profile.kindMap?.[rawKind] ?? ''}
                          options={[
                            { value: '', label: 'Select kind...' },
                            ...GATEWAY_KINDS.map((k) => ({ value: k, label: k })),
                          ]}
                          onChange={(e) => {
                            const mappedKind = e.target.value as
                              | (typeof GATEWAY_KINDS)[number]
                              | '';
                            updateProfile((prev) => {
                              const nextMap = { ...(prev.kindMap ?? {}) };
                              if (mappedKind) nextMap[rawKind] = mappedKind;
                              else delete nextMap[rawKind];
                              return { ...prev, kindMap: nextMap };
                            }, 'kindMap');
                          }}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </fieldset>

          {/* 5. Dates & Timezone */}
          <fieldset className="flex flex-col gap-4 rounded-[var(--radius-md)] border border-border p-4">
            <legend className="px-1.5 text-[13px] font-semibold text-text-primary">
              Dates &amp; Timezone
            </legend>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Input
                label="Filter timezones"
                placeholder="Search IANA timezone..."
                value={tzFilter}
                onChange={(e) => setTzFilter(e.target.value)}
              />
              <div className="flex flex-col">
                <Select
                  label="Source timezone *"
                  value={profile.dates.timezone}
                  error={fieldErrors['dates.timezone']}
                  options={filteredTimezones.map((tz) => ({ value: tz, label: tz }))}
                  onChange={(e) => {
                    const timezone = e.target.value;
                    updateProfile(
                      (prev) => ({ ...prev, dates: { ...prev.dates, timezone } }),
                      'dates.timezone',
                    );
                  }}
                />
                <ConfirmationControl
                  fieldPath="dates.timezone"
                  unconfirmed={unconfirmedFields.has('dates.timezone')}
                  lowConfidence={isLowConfidence('dates.timezone')}
                  onConfirm={confirmPath}
                />
              </div>
            </div>

            {/* Occurred At */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="flex flex-col">
                <Select
                  label={`Occurred at column${profile.sourceKind === 'gateway' ? ' *' : ''}`}
                  value={profile.dates.occurredAt?.column ?? ''}
                  error={fieldErrors['dates.occurredAt.column']}
                  options={buildColumnSelectOptions(
                    preview.columns,
                    usedMap,
                    'occurredAt',
                    profile.sourceKind !== 'gateway',
                  )}
                  onChange={(e) => {
                    const column = e.target.value;
                    const candidates = getFormatOptionsForColumn(preview.columns, column);
                    setUnselectedDateFormats((prev) => ({
                      ...prev,
                      occurredAt: Boolean(column && candidates.length > 1),
                    }));
                    updateProfile((prev) => {
                      const nextDates = { ...prev.dates };
                      if (!column) {
                        delete nextDates.occurredAt;
                      } else {
                        nextDates.occurredAt = {
                          column,
                          format: candidates[0] ?? 'ISO8601',
                        };
                      }
                      return { ...prev, dates: nextDates };
                    }, 'dates.occurredAt.column');
                  }}
                />
                <ConfirmationControl
                  fieldPath="dates.occurredAt.column"
                  unconfirmed={unconfirmedFields.has('dates.occurredAt.column')}
                  lowConfidence={isLowConfidence('dates.occurredAt.column')}
                  onConfirm={confirmPath}
                />
              </div>

              {profile.dates.occurredAt && (
                <div className="flex flex-col">
                  <Select
                    label="Occurred at format *"
                    value={
                      unselectedDateFormats.occurredAt
                        ? ''
                        : profile.dates.occurredAt.format
                    }
                    error={fieldErrors['dates.occurredAt.format']}
                    options={[
                      ...(unselectedDateFormats.occurredAt
                        ? [{ value: '', label: 'Select date format...' }]
                        : []),
                      ...occurredAtFormatOpts.map((f) => ({ value: f, label: f })),
                    ]}
                    onChange={(e) => {
                      const format = e.target.value as DateFormatOption;
                      if (!format) return;
                      setUnselectedDateFormats((prev) => ({
                        ...prev,
                        occurredAt: false,
                      }));
                      updateProfile(
                        (prev) => ({
                          ...prev,
                          dates: {
                            ...prev.dates,
                            occurredAt: prev.dates.occurredAt
                              ? { ...prev.dates.occurredAt, format }
                              : undefined,
                          },
                        }),
                        'dates.occurredAt.format',
                      );
                    }}
                  />
                  <ConfirmationControl
                    fieldPath="dates.occurredAt.format"
                    unconfirmed={unconfirmedFields.has('dates.occurredAt.format')}
                    lowConfidence={isLowConfidence('dates.occurredAt.format')}
                    onConfirm={confirmPath}
                  />
                </div>
              )}
            </div>

            {/* Value Date */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="flex flex-col">
                <Select
                  label={`Value date column${profile.sourceKind === 'bank' ? ' *' : ''}`}
                  value={profile.dates.valueDate?.column ?? ''}
                  error={fieldErrors['dates.valueDate.column']}
                  options={buildColumnSelectOptions(
                    preview.columns,
                    usedMap,
                    'valueDate',
                    profile.sourceKind !== 'bank',
                  )}
                  onChange={(e) => {
                    const column = e.target.value;
                    const candidates = getFormatOptionsForColumn(preview.columns, column);
                    setUnselectedDateFormats((prev) => ({
                      ...prev,
                      valueDate: Boolean(column && candidates.length > 1),
                    }));
                    updateProfile((prev) => {
                      const nextDates = { ...prev.dates };
                      if (!column) {
                        delete nextDates.valueDate;
                      } else {
                        nextDates.valueDate = {
                          column,
                          format: candidates[0] ?? 'DD/MM/YYYY',
                        };
                      }
                      return { ...prev, dates: nextDates };
                    }, 'dates.valueDate.column');
                  }}
                />
                <ConfirmationControl
                  fieldPath="dates.valueDate.column"
                  unconfirmed={unconfirmedFields.has('dates.valueDate.column')}
                  lowConfidence={isLowConfidence('dates.valueDate.column')}
                  onConfirm={confirmPath}
                />
              </div>

              {profile.dates.valueDate && (
                <div className="flex flex-col">
                  <Select
                    label="Value date format *"
                    value={
                      unselectedDateFormats.valueDate
                        ? ''
                        : profile.dates.valueDate.format
                    }
                    error={fieldErrors['dates.valueDate.format']}
                    options={[
                      ...(unselectedDateFormats.valueDate
                        ? [{ value: '', label: 'Select date format...' }]
                        : []),
                      ...valueDateFormatOpts.map((f) => ({ value: f, label: f })),
                    ]}
                    onChange={(e) => {
                      const format = e.target.value as DateFormatOption;
                      if (!format) return;
                      setUnselectedDateFormats((prev) => ({
                        ...prev,
                        valueDate: false,
                      }));
                      updateProfile(
                        (prev) => ({
                          ...prev,
                          dates: {
                            ...prev.dates,
                            valueDate: prev.dates.valueDate
                              ? { ...prev.dates.valueDate, format }
                              : undefined,
                          },
                        }),
                        'dates.valueDate.format',
                      );
                    }}
                  />
                  <ConfirmationControl
                    fieldPath="dates.valueDate.format"
                    unconfirmed={unconfirmedFields.has('dates.valueDate.format')}
                    lowConfidence={isLowConfidence('dates.valueDate.format')}
                    onConfirm={confirmPath}
                  />
                </div>
              )}
            </div>
          </fieldset>

          {/* 6. Reference cleanup */}
          <fieldset className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border p-4">
            <legend className="px-1.5 text-[13px] font-semibold text-text-primary">
              Reference cleanup
            </legend>
            <div className="flex flex-col gap-2">
              <Checkbox
                label="Trim leading and trailing whitespace"
                checked={profile.referenceOptions.trim}
                onChange={(e) => {
                  const trim = e.target.checked;
                  updateProfile((prev) => ({
                    ...prev,
                    referenceOptions: { ...prev.referenceOptions, trim },
                  }));
                }}
              />
              <Checkbox
                label="Convert references to uppercase"
                checked={profile.referenceOptions.uppercase}
                onChange={(e) => {
                  const uppercase = e.target.checked;
                  updateProfile((prev) => ({
                    ...prev,
                    referenceOptions: { ...prev.referenceOptions, uppercase },
                  }));
                }}
              />
            </div>

            <div className="flex flex-col gap-2 pt-1">
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-56">
                  <Input
                    label="Strip prefixes"
                    placeholder="e.g. REF-"
                    value={stripPrefixInput}
                    error={stripPrefixError ?? undefined}
                    onChange={(e) => setStripPrefixInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddStripPrefix();
                      }
                    }}
                  />
                </div>
                <Button type="button" variant="secondary" size="sm" onClick={handleAddStripPrefix}>
                  Add prefix
                </Button>
              </div>
              {profile.referenceOptions.stripPrefixes.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {profile.referenceOptions.stripPrefixes.map((prefix) => (
                    <span
                      key={prefix}
                      className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-2 py-0.5 font-mono text-[12px] text-text-primary"
                    >
                      {prefix}
                      <button
                        type="button"
                        onClick={() =>
                          updateProfile((prev) => ({
                            ...prev,
                            referenceOptions: {
                              ...prev.referenceOptions,
                              stripPrefixes: prev.referenceOptions.stripPrefixes.filter(
                                (p) => p !== prefix,
                              ),
                            },
                          }))
                        }
                        aria-label={`Remove prefix ${prefix}`}
                        className="rounded text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <X className="h-3 w-3" strokeWidth={1.5} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </fieldset>

          {/* Save & Reset bar */}
          <div className="flex flex-col gap-3 border-t border-border pt-4">
            {checkResult?.allPreviewRowsRejected && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning-bg px-3 py-2 text-[12px] text-warning"
              >
                <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                <span>
                  All preview rows are currently rejected. Review your mapping before saving.
                </span>
              </div>
            )}

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <Checkbox
                label="Save as reusable profile for this header layout"
                checked={saveAsProfile}
                onChange={(e) => setSaveAsProfile(e.target.checked)}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleReset}
                  disabled={!isDirty && unconfirmedFields.size === initialMapping.current.needsConfirmation.length}
                >
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                  Reset to suggestion
                </Button>
                <Button
                  type="submit"
                  loading={saving}
                  disabled={hasUnconfirmed || saving}
                >
                  Save mapping
                </Button>
              </div>
            </div>

            {hasUnconfirmed && (
              <p className="text-[12px] text-text-secondary">
                Confirm all flagged fields and choose ambiguous date formats before saving.
              </p>
            )}
          </div>
        </form>
      </Panel>

      <MappingCheckPanel
        check={checkResult}
        timezone={profile.dates.timezone}
        checking={checking}
        error={checkError}
      />
    </div>
  );
}

