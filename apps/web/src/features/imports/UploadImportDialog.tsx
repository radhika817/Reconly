import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { FileUp, Upload } from 'lucide-react';
import { useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, Dialog, Select, Spinner } from '../../components/ui';
import { queryKeys } from '../../lib/queryKeys';
import { listSources, uploadImport } from './api';
import {
  formatBytes,
  mapUploadError,
  MAX_CLIENT_UPLOAD_BYTES,
} from './formatters';

export interface UploadImportDialogProps {
  orgId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function UploadImportDialog({
  orgId,
  open,
  onOpenChange,
}: UploadImportDialogProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dropHelpId = useId();

  const [selectedSourceId, setSelectedSourceId] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const [duplicateBatchId, setDuplicateBatchId] = useState<string | null>(null);

  const sourcesQuery = useQuery({
    queryKey: queryKeys.sources(orgId),
    queryFn: () => listSources(orgId),
    enabled: open,
    staleTime: 60_000,
  });

  const sources = sourcesQuery.data?.items ?? [];

  useEffect(() => {
    if (open && !selectedSourceId && sources.length > 0) {
      setSelectedSourceId(sources[0]!.id);
    }
  }, [open, selectedSourceId, sources]);

  useEffect(() => {
    if (!open) {
      setSelectedFile(null);
      setClientError(null);
      setDuplicateBatchId(null);
      setDragActive(false);
    }
  }, [open]);

  const uploadMutation = useMutation({
    mutationFn: async (vars: { sourceId: string; file: File }) => {
      return uploadImport(orgId, vars);
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['org', orgId, 'imports'] });
      if (res.duplicate) {
        setDuplicateBatchId(res.batch.id);
        return;
      }
      onOpenChange(false);
      navigate(`/orgs/${orgId}/imports/${res.batch.id}`, {
        state: res.jobId ? { jobId: res.jobId } : undefined,
      });
    },
  });

  const handleFileSelected = (file: File | null) => {
    setClientError(null);
    setDuplicateBatchId(null);
    uploadMutation.reset();

    if (!file) {
      setSelectedFile(null);
      return;
    }

    if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
      setSelectedFile(null);
      setClientError(
        `File "${file.name}" (${formatBytes(file.size)}) exceeds the 50 MB limit.`,
      );
      return;
    }

    setSelectedFile(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0] ?? null;
    handleFileSelected(file);
  };

  const serverError = uploadMutation.error
    ? mapUploadError(uploadMutation.error)
    : null;
  const activeError = clientError
    ? { message: clientError, requestId: undefined }
    : serverError;

  const canSubmit =
    Boolean(selectedSourceId) &&
    Boolean(selectedFile) &&
    !clientError &&
    !uploadMutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Upload CSV file"
      description="Select a data source and upload a CSV or plain text file (up to 50 MB)."
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onOpenChange(false)}
            disabled={uploadMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={uploadMutation.isPending}
            disabled={!canSubmit}
            onClick={() => {
              if (!selectedSourceId || !selectedFile) return;
              uploadMutation.mutate({ sourceId: selectedSourceId, file: selectedFile });
            }}
          >
            Upload
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {sourcesQuery.isLoading ? (
          <p className="text-[13px] text-text-secondary">Loading data sources...</p>
        ) : sources.length === 0 ? (
          <div className="rounded-[var(--radius-md)] border border-border bg-surface-subtle p-3 text-[13px] text-text-secondary">
            No data sources exist for this organization yet. Sources are created by an admin or analyst.
          </div>
        ) : (
          <Select
            label="Data source"
            value={selectedSourceId}
            onChange={(e) => {
              setSelectedSourceId(e.target.value);
              setDuplicateBatchId(null);
            }}
            disabled={uploadMutation.isPending}
            options={sources.map((s) => ({
              value: s.id,
              label: `${s.name} (${s.kind})`,
            }))}
          />
        )}

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          aria-describedby={dropHelpId}
          className={clsx(
            'flex flex-col items-center justify-center gap-2 rounded-[var(--radius-md)] border border-dashed px-4 py-6 text-center transition-colors duration-150',
            dragActive
              ? 'border-accent bg-accent-soft/40'
              : 'border-border bg-surface-subtle',
          )}
        >
          <FileUp className="h-5 w-5 text-text-tertiary" strokeWidth={1.5} />
          <div className="flex flex-col items-center gap-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={uploadMutation.isPending}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="h-3.5 w-3.5" strokeWidth={1.5} />
              Choose file
            </Button>
            <p id={dropHelpId} className="text-[12px] text-text-tertiary">
              or drag and drop a .csv or .txt file here
            </p>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            className="sr-only"
            aria-label="Choose CSV file"
            onChange={(e) => handleFileSelected(e.target.files?.[0] ?? null)}
          />
          {selectedFile && (
            <div className="mt-1 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 py-1 text-[12px] text-text-primary tabular-nums">
              <span className="font-medium">{selectedFile.name}</span>
              <span className="ml-2 text-text-tertiary">
                {formatBytes(selectedFile.size)}
              </span>
            </div>
          )}
        </div>

        {uploadMutation.isPending && (
          <div
            role="progressbar"
            aria-label="Uploading file"
            className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-3 py-2 text-[12px] text-text-secondary"
          >
            <Spinner className="h-3.5 w-3.5" />
            <span>Streaming file and verifying checksum...</span>
          </div>
        )}

        {duplicateBatchId && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-info-bg px-3 py-2.5 text-[13px] text-text-primary"
          >
            <span>This file was already uploaded.</span>
            <Link
              to={`/orgs/${orgId}/imports/${duplicateBatchId}`}
              onClick={() => onOpenChange(false)}
              className="font-medium text-accent hover:underline"
            >
              Open existing batch
            </Link>
          </div>
        )}

        {activeError && (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3 py-2 text-[13px] text-danger"
          >
            <p>{activeError.message}</p>
            {activeError.requestId && (
              <p className="mt-1 font-mono text-[11px] text-text-tertiary">
                Request ID: {activeError.requestId}
              </p>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

