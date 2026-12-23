import type { GetImportMappingResponse } from '@reconly/shared';
import { Panel } from '../../../components/ui';
import { formatMappingOrigin } from './mapping-helpers';

export interface ReadOnlyMappingSummaryProps {
  mapping: GetImportMappingResponse;
}

export function ReadOnlyMappingSummary({ mapping }: ReadOnlyMappingSummaryProps) {
  const profile = mapping.current.profile;

  return (
    <Panel
      title="Column mapping"
      description={formatMappingOrigin(
        mapping.current.origin,
        mapping.current.profileVersion,
      )}
    >
      {!profile ? (
        <p className="text-[13px] text-text-secondary">
          No mapping profile has been saved for this batch yet.
        </p>
      ) : (
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-[13px] sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <dt className="text-[12px] text-text-secondary">Amount mode</dt>
            <dd className="font-mono text-text-primary">
              {profile.amount.mode} ({profile.amount.unit})
            </dd>
          </div>
          <div>
            <dt className="text-[12px] text-text-secondary">Currency</dt>
            <dd className="font-mono text-text-primary">
              {'fixed' in profile.currency
                ? `Fixed: ${profile.currency.fixed}`
                : `Column: ${profile.currency.column}`}
            </dd>
          </div>
          <div>
            <dt className="text-[12px] text-text-secondary">Timezone</dt>
            <dd className="font-mono text-text-primary">{profile.dates.timezone}</dd>
          </div>
          <div>
            <dt className="text-[12px] text-text-secondary">Direction source</dt>
            <dd className="font-mono text-text-primary">{profile.direction.source}</dd>
          </div>
          {profile.dates.occurredAt && (
            <div>
              <dt className="text-[12px] text-text-secondary">Occurred at</dt>
              <dd className="font-mono text-text-primary">
                {profile.dates.occurredAt.column} ({profile.dates.occurredAt.format})
              </dd>
            </div>
          )}
          {profile.dates.valueDate && (
            <div>
              <dt className="text-[12px] text-text-secondary">Value date</dt>
              <dd className="font-mono text-text-primary">
                {profile.dates.valueDate.column} ({profile.dates.valueDate.format})
              </dd>
            </div>
          )}
        </dl>
      )}
    </Panel>
  );
}

