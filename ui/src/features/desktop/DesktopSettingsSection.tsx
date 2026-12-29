import { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  HardDrive,
  Info,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  formatBytes,
  type DesktopBridge,
  type DesktopInfo,
  type DesktopStorageCategory,
} from './desktopBridge';

export interface DesktopSettingsSectionProps {
  desktopBridge: DesktopBridge;
  onOpenAbout: () => void;
  onNotify?: (message: string, isError?: boolean) => void;
}

export function DesktopSettingsSection({
  desktopBridge,
  onOpenAbout,
  onNotify,
}: DesktopSettingsSectionProps) {
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  const [storage, setStorage] = useState<DesktopStorageCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [techOpen, setTechOpen] = useState(false);
  const [reportPreview, setReportPreview] = useState<{
    privacyNotice: string;
    redactedFields: string[];
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [nextInfo, nextStorage] = await Promise.all([
        desktopBridge.getInfo(),
        desktopBridge.getStorageUsage(),
      ]);
      setInfo(nextInfo);
      setStorage(nextStorage);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Unable to read desktop settings.', true);
    } finally {
      setLoading(false);
    }
  }, [desktopBridge, onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleClearCache = async () => {
    setClearing(true);
    try {
      const result = await desktopBridge.clearMediaCache();
      setStorage(result.usage);
      onNotify?.(
        `Cleared ${formatBytes(result.clearedBytes)} of cached property photos. Your identity, bookings, messages, and wallet records were untouched.`,
      );
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Could not clear media cache.', true);
    } finally {
      setClearing(false);
    }
  };

  const handleRestartService = async () => {
    setRestarting(true);
    try {
      await desktopBridge.restartLocalService();
      onNotify?.('Local HoloHomes service restarted.');
      await load();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Failed to restart local service.', true);
    } finally {
      setRestarting(false);
    }
  };

  const handlePreviewAndExport = async () => {
    if (!reportPreview) {
      const preview = await desktopBridge.previewDiagnostics();
      setReportPreview({
        privacyNotice: preview.privacyNotice,
        redactedFields: preview.redactedFields,
      });
      return;
    }
    setExporting(true);
    try {
      const res = await desktopBridge.exportDiagnostics();
      if (res.saved) {
        onNotify?.(`Diagnostic report saved (${res.filePath}).`);
        setReportPreview(null);
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Could not export diagnostics.', true);
    } finally {
      setExporting(false);
    }
  };

  const mediaCacheBytes = storage.find(s => s.id === 'media_cache')?.bytes ?? 0;

  return (
    <section
      aria-labelledby="desktop-settings-heading"
      data-testid="desktop-settings-section"
      className="rounded-2xl border border-[#E8E2D9] bg-white p-5 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="desktop-settings-heading"
            className="font-editorial text-lg font-semibold text-[#231D1A]"
          >
            Desktop application &amp; storage
          </h2>
          <p className="mt-0.5 text-xs text-[#6B625C]">
            Version compatibility, local credential protection, storage usage, and privacy-redacted diagnostics.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenAbout}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
          >
            <Info className="h-3.5 w-3.5 text-[#6B625C]" aria-hidden="true" />
            <span>About HoloHomes</span>
          </button>
          <button
            type="button"
            disabled={restarting}
            onClick={handleRestartService}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] disabled:opacity-50 cursor-pointer"
          >
            {restarting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-[#6B625C]" aria-hidden="true" />
            )}
            <span>Restart local service</span>
          </button>
        </div>
      </div>

      {loading && !info ? (
        <div className="flex items-center gap-2 text-xs text-[#6B625C]">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Reading desktop application status…</span>
        </div>
      ) : info ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6]/70 p-3.5 text-xs space-y-1">
              <div className="text-[11px] font-medium text-[#6B625C]">Application version</div>
              <div className="font-semibold text-[#231D1A]">{info.appVersion}</div>
              <div className="text-[11px] text-[#6B625C]">
                Profile: <span className="font-mono">{info.profile}</span> ·{' '}
                {info.compatibility.rentalsDnaExperimental ? 'Experimental build' : 'Canonical build'}
              </div>
            </div>

            <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6]/70 p-3.5 text-xs space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#6B625C]">
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Credential storage</span>
              </div>
              <div className="font-semibold text-[#231D1A]">
                {info.credentials?.backendLabel ?? 'Unavailable'}
              </div>
              <div className="text-[11px] text-[#6B625C]">
                Automatic key backup is not yet implemented.
              </div>
            </div>

            <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6]/70 p-3.5 text-xs space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#6B625C]">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Updates &amp; compatibility</span>
              </div>
              <div className="font-semibold text-[#231D1A]">Unsigned auto-updates disabled</div>
              <div className="text-[11px] text-[#6B625C]">
                Networks are never migrated or reinstalled automatically.
              </div>
            </div>
          </div>

          {/* Storage usage breakdown */}
          <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6]/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#231D1A]">
                <HardDrive className="h-4 w-4 text-[#6B625C]" aria-hidden="true" />
                <span>Local storage on this device</span>
              </div>
              <button
                type="button"
                disabled={clearing || mediaCacheBytes === 0}
                onClick={handleClearCache}
                data-testid="desktop-clear-media-cache"
                className="inline-flex min-h-8 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3 py-1 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] disabled:opacity-50 cursor-pointer"
              >
                {clearing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5 text-[#6B625C]" aria-hidden="true" />
                )}
                <span>Clear media cache ({formatBytes(mediaCacheBytes)})</span>
              </button>
            </div>
            <p className="text-[11px] text-[#6B625C]">
              Clearing the media cache only removes temporary local photo copies. Your participant identity,
              listings, bookings, messages, and financial records are never deleted automatically.
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {storage.map(item => (
                <div
                  key={item.id}
                  className="flex items-center justify-between rounded-lg border border-[#E8E2D9] bg-white px-3 py-2 text-xs"
                >
                  <span className="text-[#231D1A]">{item.label}</span>
                  <span className="font-mono font-semibold text-[#6B625C] tabular-nums">
                    {formatBytes(item.bytes)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Privacy-redacted diagnostic export */}
          <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6]/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#231D1A]">
                Privacy-conscious diagnostic export
              </div>
              <button
                type="button"
                disabled={exporting}
                onClick={handlePreviewAndExport}
                data-testid="desktop-export-diagnostics"
                className="inline-flex min-h-8 items-center gap-1.5 rounded-xl bg-[#231D1A] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3A302B] disabled:opacity-50 cursor-pointer"
              >
                {exporting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{reportPreview ? 'Save redacted report…' : 'Export diagnostic report…'}</span>
              </button>
            </div>
            {reportPreview && (
              <div className="rounded-xl border border-[#C5E5D4] bg-[#F3FAF6] p-3 text-[11px] text-[#1F6E4A] space-y-1.5">
                <p className="font-medium">{reportPreview.privacyNotice}</p>
                <ul className="list-disc pl-4 space-y-0.5 text-[#231D1A]">
                  {reportPreview.redactedFields.map(field => (
                    <li key={field}>{field}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Collapsed technical details */}
          <div>
            <button
              type="button"
              onClick={() => setTechOpen(o => !o)}
              aria-expanded={techOpen}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
            >
              <span>Technical component versions</span>
              {techOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
            {techOpen && (
              <dl className="mt-3 grid grid-cols-1 gap-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 font-mono text-[11px] text-[#231D1A] sm:grid-cols-2">
                <div>
                  <dt className="text-[#6B625C]">Desktop shell</dt>
                  <dd>Electron {info.electronVersion} (Chromium {info.chromeVersion})</dd>
                </div>
                <div>
                  <dt className="text-[#6B625C]">Managed runtime</dt>
                  <dd>{info.runtime?.version ?? 'Not resolved'} ({info.runtime?.source ?? 'n/a'})</dd>
                </div>
                <div>
                  <dt className="text-[#6B625C]">Rentals DNA</dt>
                  <dd className="break-all">{info.compatibility.rentalsDnaVersion} · {info.compatibility.rentalsDnaHash ?? 'n/a'}</dd>
                </div>
                <div>
                  <dt className="text-[#6B625C]">Optional media DNA</dt>
                  <dd className="break-all">
                    {info.compatibility.mediaBundlePresent ? info.compatibility.mediaDnaHash ?? 'present' : 'Not bundled'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#6B625C]">Unyt wallet bundle</dt>
                  <dd>{info.compatibility.unytTag} ({info.compatibility.unytLicence}) · {info.compatibility.unytVerified ? 'SHA-256 verified' : 'unverified'}</dd>
                </div>
                <div>
                  <dt className="text-[#6B625C]">Data directory</dt>
                  <dd>{info.storageSummary.dataRootRedacted}</dd>
                </div>
              </dl>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}
