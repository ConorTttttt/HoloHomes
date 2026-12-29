import { useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronDown, Circle } from 'lucide-react';
import type {
  CompletenessTarget,
  PropertyCompletenessReport,
} from './propertyCompleteness';

type PropertyCompletenessPanelProps = {
  listingHash: string;
  report: PropertyCompletenessReport;
  onNavigate: (target: CompletenessTarget) => void;
};

/**
 * Displays honest property setup completeness based strictly on saved listing fields,
 * with direct navigation to incomplete sections and clear labelling of optional items.
 */
export function PropertyCompletenessPanel({
  listingHash,
  report,
  onNavigate,
}: PropertyCompletenessPanelProps) {
  const [expanded, setExpanded] = useState(false);

  const missingCore = report.coreTotalCount - report.coreCompletedCount;
  const missingOptional = report.incompleteItems.filter((item) => item.optional).length;

  return (
    <div
      data-testid={`completeness-panel-${listingHash}`}
      className="mt-3 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6]"
    >
      <button
        type="button"
        aria-expanded={expanded}
        data-testid={`completeness-toggle-${listingHash}`}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs hover:bg-[#F4EDE4]/70 rounded-xl cursor-pointer"
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="font-semibold text-[#231D1A] tabular-nums">
            Setup checklist · {report.completedCount} of {report.totalCount} complete
          </span>
          {missingCore > 0 ? (
            <span className="rounded-full bg-[#FEF3C7] px-2 py-0.5 text-[10px] font-semibold text-[#92400E]">
              {missingCore} core to review
            </span>
          ) : missingOptional > 0 ? (
            <span className="rounded-full bg-[#F4EDE4] px-2 py-0.5 text-[10px] font-medium text-[#6B625C]">
              {missingOptional} optional {missingOptional === 1 ? 'tip' : 'tips'}
            </span>
          ) : (
            <span className="rounded-full bg-[#E7F4ED] px-2 py-0.5 text-[10px] font-semibold text-[#1F6E4A]">
              All set
            </span>
          )}
        </div>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-[#6B625C] transition-transform motion-reduce:transition-none ${
            expanded ? 'rotate-180' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {expanded && (
        <div
          data-testid={`completeness-list-${listingHash}`}
          className="border-t border-[#E8E2D9] px-3.5 py-3"
        >
          <p className="mb-2.5 text-[11px] leading-relaxed text-[#6B625C]">
            Review your listing details below. Optional recommendations never prevent your
            property from staying live.
          </p>
          <ul className="space-y-2">
            {report.items.map((item) => (
              <li
                key={item.id}
                data-testid={`completeness-item-${listingHash}-${item.id}`}
                data-complete={item.complete ? 'true' : 'false'}
                className="flex items-start justify-between gap-2.5 rounded-lg border border-[#E8E2D9]/80 bg-white px-2.5 py-2 text-xs"
              >
                <div className="flex min-w-0 items-start gap-2">
                  {item.complete ? (
                    <CheckCircle2
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1F6E4A]"
                      aria-hidden="true"
                    />
                  ) : (
                    <Circle
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]"
                      aria-hidden="true"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`font-semibold ${
                          item.complete ? 'text-[#231D1A]' : 'text-[#231D1A]'
                        }`}
                      >
                        {item.label}
                      </span>
                      {item.optional && (
                        <span className="rounded bg-[#F4EDE4] px-1.5 py-0.5 text-[10px] font-medium text-[#6B625C]">
                          Optional
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#6B625C]">
                      {item.recommendation}
                    </p>
                  </div>
                </div>

                {!item.complete && (
                  <button
                    type="button"
                    data-testid={`completeness-action-${listingHash}-${item.id}`}
                    onClick={() => onNavigate(item.target)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#E8E2D9] bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-semibold text-[#B86B21] hover:bg-[#F4EDE4] cursor-pointer"
                  >
                    <span>{item.actionLabel}</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
