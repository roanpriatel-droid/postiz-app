'use client';

import React, {
  ChangeEvent,
  FC,
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/react/form/button';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import useSWR from 'swr';
import clsx from 'clsx';

const REQUIRED_COLUMNS = [
  'media_url',
  'caption',
  'publish_at',
  'accounts',
  'post_type',
] as const;

const VIDEO_EXTENSIONS = ['.mp4'];
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp'];
const ALL_EXTENSIONS = [...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS];

const INSTAGRAM_IDENTIFIERS = new Set(['instagram', 'instagram-standalone']);

const SAMPLE_CSV = [
  'media_url,caption,publish_at,accounts,post_type',
  'https://example.com/reel.mp4,"Hello, world!",2030-01-01T15:00:00Z,"@myhandle, secondhandle",reel',
  'https://example.com/image.jpg,Single account post,2030-01-02T12:30:00Z,@myhandle,post',
].join('\n');

type Integration = {
  id: string;
  name: string;
  identifier: string;
  picture?: string;
};

type RawRow = Record<(typeof REQUIRED_COLUMNS)[number], string>;

type RuntimeStatus =
  | { kind: 'pending' }
  | { kind: 'sending' }
  | { kind: 'waiting'; resumeAt: number }
  | { kind: 'success' }
  | { kind: 'failed'; message: string }
  | { kind: 'skipped' };

type ParsedRow = {
  index: number;
  raw: RawRow;
  publishAtIso?: string;
  matchedIntegrationIds: string[];
  unmatchedAccountNames: string[];
  validationErrors: string[];
  runtime: RuntimeStatus;
};

type Phase = 'upload' | 'review' | 'running' | 'done';

const normalizeAccount = (s: string) =>
  s.trim().toLowerCase().replace(/^@+/, '');

const fileExtension = (url: string): string => {
  const beforeQuery = url.split('?')[0] || '';
  const dot = beforeQuery.lastIndexOf('.');
  return dot === -1 ? '' : beforeQuery.slice(dot).toLowerCase();
};

const isValidHttpUrl = (s: string) => {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
};

const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  const stripped = text.replace(/^﻿/, '');
  for (let i = 0; i < stripped.length; i++) {
    const c = stripped[i];
    if (inQuotes) {
      if (c === '"') {
        if (stripped[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else {
      if (c === '"') {
        inQuotes = true;
      } else if (c === ',') {
        row.push(field);
        field = '';
      } else if (c === '\r') {
        // ignore; \n handles end of line
      } else if (c === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += c;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 0 && !(r.length === 1 && r[0] === ''));
};

const validatePublishAt = (value: string): { iso?: string; error?: string } => {
  if (!value) return { error: 'publish_at is empty' };
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    return { error: `publish_at "${value}" is not a valid date` };
  }
  if (d.getTime() < Date.now() - 60_000) {
    return { error: 'publish_at is in the past' };
  }
  return { iso: d.toISOString() };
};

const validateRow = (
  raw: RawRow,
  integrationsByName: Map<string, Integration>
): Pick<
  ParsedRow,
  | 'publishAtIso'
  | 'matchedIntegrationIds'
  | 'unmatchedAccountNames'
  | 'validationErrors'
> => {
  const errors: string[] = [];

  const media = (raw.media_url || '').trim();
  if (!media) {
    errors.push('media_url is empty');
  } else if (!isValidHttpUrl(media)) {
    errors.push('media_url is not a valid http(s) URL');
  } else if (!ALL_EXTENSIONS.includes(fileExtension(media))) {
    errors.push(
      `media_url extension must be one of ${ALL_EXTENSIONS.join(', ')}`
    );
  }

  const caption = (raw.caption || '').trim();
  if (!caption) {
    errors.push('caption is empty');
  }

  const publishCheck = validatePublishAt((raw.publish_at || '').trim());
  if (publishCheck.error) {
    errors.push(publishCheck.error);
  }
  const publishAtIso = publishCheck.iso;

  const postType = (raw.post_type || '').trim().toLowerCase();
  if (!postType) {
    errors.push('post_type is empty');
  } else if (postType !== 'post' && postType !== 'reel') {
    errors.push(`post_type must be "post" or "reel" (got "${raw.post_type}")`);
  } else if (postType === 'reel') {
    if (media && isValidHttpUrl(media)) {
      const ext = fileExtension(media);
      if (!VIDEO_EXTENSIONS.includes(ext)) {
        errors.push(`post_type=reel requires a video file (.mp4), got "${ext}"`);
      }
    }
  }

  const accountTokens = (raw.accounts || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (accountTokens.length === 0) {
    errors.push('accounts is empty');
  }
  const matchedIds: string[] = [];
  const unmatched: string[] = [];
  const seenIds = new Set<string>();
  for (const token of accountTokens) {
    const integration = integrationsByName.get(normalizeAccount(token));
    if (!integration) {
      unmatched.push(token);
    } else if (!seenIds.has(integration.id)) {
      matchedIds.push(integration.id);
      seenIds.add(integration.id);
    }
  }
  for (const u of unmatched) {
    errors.push(`account "${u}" not found among connected Instagram accounts`);
  }

  return {
    publishAtIso,
    matchedIntegrationIds: matchedIds,
    unmatchedAccountNames: unmatched,
    validationErrors: errors,
  };
};

const StatusBadge: FC<{ status: RuntimeStatus; now: number }> = ({
  status,
  now,
}) => {
  const base =
    'inline-block px-[8px] py-[2px] rounded-[4px] text-[11px] font-[600]';
  switch (status.kind) {
    case 'pending':
      return (
        <span className={clsx(base, 'bg-newBgColor text-textItemBlur')}>
          Queued
        </span>
      );
    case 'sending':
      return (
        <span className={clsx(base, 'bg-blue-500/20 text-blue-300')}>
          Sending…
        </span>
      );
    case 'waiting': {
      const remaining = Math.max(0, Math.ceil((status.resumeAt - now) / 1000));
      return (
        <span className={clsx(base, 'bg-yellow-500/20 text-yellow-300')}>
          Rate-limited — retrying in {remaining}s
        </span>
      );
    }
    case 'success':
      return (
        <span className={clsx(base, 'bg-green-500/20 text-green-300')}>
          Scheduled
        </span>
      );
    case 'failed':
      return (
        <span
          className={clsx(base, 'bg-red-500/20 text-red-300')}
          title={status.message}
        >
          Failed
        </span>
      );
    case 'skipped':
      return (
        <span className={clsx(base, 'bg-newBgColor text-textItemBlur')}>
          Skipped (invalid)
        </span>
      );
  }
};

const buildPostBody = (row: ParsedRow, caption: string, media: string) => {
  const group = makeId(10);
  return {
    type: 'schedule' as const,
    date: row.publishAtIso!,
    shortLink: false,
    tags: [] as { value: string; label: string }[],
    posts: row.matchedIntegrationIds.map((id) => ({
      integration: { id },
      group,
      value: [
        {
          content: caption,
          image: [{ id: '', path: media }],
        },
      ],
      settings: { post_type: 'post' as const },
    })),
  };
};

const parseRetryAfter = (header: string | null): number => {
  if (!header) return 30_000;
  const asInt = parseInt(header, 10);
  if (!Number.isNaN(asInt) && asInt > 0) return asInt * 1000;
  const asDate = Date.parse(header);
  if (!Number.isNaN(asDate)) {
    return Math.max(0, asDate - Date.now());
  }
  return 30_000;
};

export const BulkUploadComponent: FC = () => {
  const fetch = useFetch();
  const toast = useToaster();
  const [phase, setPhase] = useState<Phase>('upload');
  const [fileName, setFileName] = useState<string>('');
  const [rows, setRows] = useState<ParsedRow[]>([]);
  const [parseError, setParseError] = useState<string>('');
  const [now, setNow] = useState<number>(Date.now());
  const cancelledRef = useRef(false);

  const loadIntegrations = useCallback(async (): Promise<Integration[]> => {
    const res = await fetch('/integrations/list');
    const json = (await res.json()) as { integrations: Integration[] };
    return json.integrations || [];
  }, [fetch]);

  const { data: integrationsRaw, isLoading: integrationsLoading } = useSWR(
    'bulk-upload/integrations',
    loadIntegrations,
    { revalidateOnFocus: false }
  );

  const instagramIntegrations = useMemo<Integration[]>(
    () =>
      (integrationsRaw || []).filter((i) =>
        INSTAGRAM_IDENTIFIERS.has(i.identifier)
      ),
    [integrationsRaw]
  );

  const integrationsByName = useMemo(() => {
    const map = new Map<string, Integration>();
    for (const i of instagramIntegrations) {
      map.set(normalizeAccount(i.name), i);
    }
    return map;
  }, [instagramIntegrations]);

  useEffect(() => {
    if (phase !== 'running') return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [phase]);

  const validCount = useMemo(
    () => rows.filter((r) => r.validationErrors.length === 0).length,
    [rows]
  );
  const invalidCount = rows.length - validCount;

  const onFile = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      setFileName(file.name);
      setParseError('');
      let text: string;
      try {
        text = await file.text();
      } catch {
        setParseError('Could not read file');
        return;
      }
      const matrix = parseCsv(text);
      if (matrix.length === 0) {
        setParseError('CSV is empty');
        return;
      }
      const header = matrix[0].map((h) => h.trim().toLowerCase());
      const missing = REQUIRED_COLUMNS.filter((c) => !header.includes(c));
      if (missing.length > 0) {
        setParseError(`CSV missing required columns: ${missing.join(', ')}`);
        return;
      }
      const colIndex: Record<string, number> = {};
      REQUIRED_COLUMNS.forEach((c) => {
        colIndex[c] = header.indexOf(c);
      });
      const dataRows = matrix.slice(1);
      const parsed: ParsedRow[] = dataRows.map((cells, idx) => {
        const raw = REQUIRED_COLUMNS.reduce((acc, col) => {
          acc[col] = cells[colIndex[col]] ?? '';
          return acc;
        }, {} as RawRow);
        const v = validateRow(raw, integrationsByName);
        return {
          index: idx + 1,
          raw,
          ...v,
          runtime: { kind: 'pending' } as RuntimeStatus,
        };
      });
      setRows(parsed);
      setPhase('review');
    },
    [integrationsByName]
  );

  const updateRow = useCallback(
    (index: number, runtime: RuntimeStatus) => {
      setRows((prev) =>
        prev.map((r) => (r.index === index ? { ...r, runtime } : r))
      );
    },
    []
  );

  const runBatch = useCallback(async () => {
    cancelledRef.current = false;
    setPhase('running');
    setRows((prev) =>
      prev.map((r) =>
        r.validationErrors.length > 0
          ? { ...r, runtime: { kind: 'skipped' } }
          : { ...r, runtime: { kind: 'pending' } }
      )
    );

    const snapshot = rows;
    for (const row of snapshot) {
      if (cancelledRef.current) break;
      if (row.validationErrors.length > 0) continue;

      const caption = row.raw.caption.trim();
      const media = row.raw.media_url.trim();

      let attempts = 0;
      while (true) {
        attempts++;
        updateRow(row.index, { kind: 'sending' });
        let res: Response;
        try {
          res = await fetch('/posts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(buildPostBody(row, caption, media)),
          });
        } catch (err: any) {
          updateRow(row.index, {
            kind: 'failed',
            message: err?.message || 'Network error',
          });
          break;
        }

        if (res.status === 429) {
          const waitMs = parseRetryAfter(res.headers.get('retry-after'));
          const resumeAt = Date.now() + waitMs;
          updateRow(row.index, { kind: 'waiting', resumeAt });
          while (Date.now() < resumeAt) {
            if (cancelledRef.current) break;
            await new Promise((r) => setTimeout(r, 250));
          }
          if (cancelledRef.current) {
            updateRow(row.index, {
              kind: 'failed',
              message: 'Cancelled while waiting for rate limit',
            });
            break;
          }
          if (attempts >= 5) {
            updateRow(row.index, {
              kind: 'failed',
              message: 'Rate-limited after 5 retries; giving up on this row',
            });
            break;
          }
          continue;
        }

        if (!res.ok) {
          let message = `HTTP ${res.status}`;
          try {
            const body = await res.text();
            if (body) message = `${message} — ${body.slice(0, 300)}`;
          } catch {
            // ignore
          }
          updateRow(row.index, { kind: 'failed', message });
          break;
        }

        updateRow(row.index, { kind: 'success' });
        break;
      }
    }

    setPhase('done');
    toast.show('Bulk upload finished', 'success');
  }, [rows, fetch, updateRow, toast]);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
  }, []);

  const reset = useCallback(() => {
    setRows([]);
    setFileName('');
    setParseError('');
    setPhase('upload');
  }, []);

  const downloadSample = useCallback(() => {
    const blob = new Blob([SAMPLE_CSV], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bulk-upload-sample.csv';
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const waitingRow = rows.find((r) => r.runtime.kind === 'waiting');
  const sendingRow = rows.find((r) => r.runtime.kind === 'sending');

  return (
    <div className="w-full p-[40px] flex flex-col gap-[20px]">
      <div className="bg-newBgColorInner rounded-[20px] p-[24px] flex flex-col gap-[16px]">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[20px] font-[600]">Bulk Upload</div>
            <div className="text-[13px] text-textItemBlur">
              Schedule many Instagram posts at once from a CSV.
            </div>
          </div>
          <Button secondary onClick={downloadSample}>
            Download sample CSV
          </Button>
        </div>

        <div className="text-[13px] text-textItemBlur leading-[20px]">
          <strong>Required columns:</strong> media_url, caption, publish_at
          (ISO-8601 UTC, e.g. 2030-01-01T15:00:00Z), accounts (comma-separated
          connected Instagram account names; @ optional), post_type (
          <code>post</code> or <code>reel</code>).
        </div>

        {integrationsLoading && (
          <div className="text-[13px] text-textItemBlur">
            Loading connected accounts…
          </div>
        )}
        {!integrationsLoading && instagramIntegrations.length === 0 && (
          <div className="text-[13px] text-yellow-300">
            No connected Instagram accounts found. Connect one under
            Integrations before bulk-uploading.
          </div>
        )}
        {!integrationsLoading && instagramIntegrations.length > 0 && (
          <div className="text-[12px] text-textItemBlur">
            Connected Instagram accounts:{' '}
            {instagramIntegrations.map((i) => i.name).join(', ')}
          </div>
        )}
      </div>

      {phase === 'upload' && (
        <div className="bg-newBgColorInner rounded-[20px] p-[24px] flex flex-col gap-[16px]">
          <label className="flex items-center gap-[12px] cursor-pointer">
            <span className="bg-forth text-white px-[24px] h-[40px] flex items-center justify-center">
              Choose CSV file
            </span>
            <span className="text-[13px] text-textItemBlur">
              {fileName || 'No file selected'}
            </span>
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={onFile}
            />
          </label>
          {parseError && (
            <div className="text-[13px] text-red-300">{parseError}</div>
          )}
        </div>
      )}

      {(phase === 'review' || phase === 'running' || phase === 'done') && (
        <div className="bg-newBgColorInner rounded-[20px] p-[24px] flex flex-col gap-[16px]">
          <div className="flex items-center justify-between">
            <div className="flex flex-col gap-[4px]">
              <div className="text-[16px] font-[600]">
                {fileName} — {rows.length} rows ({validCount} valid,{' '}
                {invalidCount} invalid)
              </div>
              {phase === 'review' && validCount === 0 && (
                <div className="text-[12px] text-red-300">
                  No valid rows to upload. Fix the errors below or upload a new
                  file.
                </div>
              )}
            </div>
            <div className="flex gap-[8px]">
              {phase === 'review' && (
                <>
                  <Button secondary onClick={reset}>
                    Upload a different file
                  </Button>
                  <Button onClick={runBatch} disabled={validCount === 0}>
                    Start upload ({validCount} rows)
                  </Button>
                </>
              )}
              {phase === 'running' && (
                <Button secondary onClick={cancel}>
                  Cancel
                </Button>
              )}
              {phase === 'done' && (
                <Button secondary onClick={reset}>
                  Upload another file
                </Button>
              )}
            </div>
          </div>

          {phase === 'running' && waitingRow && (
            <div className="text-[13px] text-yellow-300 bg-yellow-500/10 rounded-[8px] px-[12px] py-[8px]">
              Hit the post-creation rate limit. Waiting up to{' '}
              {Math.max(
                0,
                Math.ceil(
                  (waitingRow.runtime.kind === 'waiting'
                    ? waitingRow.runtime.resumeAt - now
                    : 0) / 1000
                )
              )}
              s before retrying row #{waitingRow.index}. The batch will resume
              automatically — don't close the page.
            </div>
          )}
          {phase === 'running' && !waitingRow && sendingRow && (
            <div className="text-[13px] text-blue-300">
              Sending row #{sendingRow.index}…
            </div>
          )}

          <RowTable rows={rows} now={now} />
        </div>
      )}
    </div>
  );
};

const RowTable: FC<{ rows: ParsedRow[]; now: number }> = ({ rows, now }) => {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px] border-collapse">
        <thead>
          <tr className="text-left text-textItemBlur border-b border-newBorder">
            <th className="py-[8px] pr-[8px] font-[600]">#</th>
            <th className="py-[8px] pr-[8px] font-[600]">Accounts</th>
            <th className="py-[8px] pr-[8px] font-[600]">Type</th>
            <th className="py-[8px] pr-[8px] font-[600]">Publish at</th>
            <th className="py-[8px] pr-[8px] font-[600]">Caption</th>
            <th className="py-[8px] pr-[8px] font-[600]">Media</th>
            <th className="py-[8px] pr-[8px] font-[600]">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Fragment key={row.index}>
              <tr
                className={clsx(
                  'border-b border-newBorder/40 align-top',
                  row.validationErrors.length > 0 && 'bg-red-500/5'
                )}
              >
                <td className="py-[8px] pr-[8px]">{row.index}</td>
                <td className="py-[8px] pr-[8px]">
                  <div className="flex flex-col gap-[2px]">
                    <span>
                      {row.matchedIntegrationIds.length} matched
                      {row.unmatchedAccountNames.length > 0 && (
                        <>
                          ,{' '}
                          <span className="text-red-300">
                            {row.unmatchedAccountNames.length} unmatched
                          </span>
                        </>
                      )}
                    </span>
                    <span className="text-[11px] text-textItemBlur">
                      {row.raw.accounts}
                    </span>
                  </div>
                </td>
                <td className="py-[8px] pr-[8px]">{row.raw.post_type}</td>
                <td className="py-[8px] pr-[8px] whitespace-nowrap">
                  {row.publishAtIso ?? row.raw.publish_at}
                </td>
                <td className="py-[8px] pr-[8px] max-w-[280px]">
                  <div className="truncate" title={row.raw.caption}>
                    {row.raw.caption}
                  </div>
                </td>
                <td className="py-[8px] pr-[8px] max-w-[200px]">
                  <a
                    href={row.raw.media_url}
                    target="_blank"
                    rel="noreferrer"
                    className="truncate block underline text-blue-300"
                    title={row.raw.media_url}
                  >
                    {row.raw.media_url}
                  </a>
                </td>
                <td className="py-[8px] pr-[8px]">
                  <StatusBadge status={row.runtime} now={now} />
                </td>
              </tr>
              {row.validationErrors.length > 0 && (
                <tr className="bg-red-500/5">
                  <td />
                  <td colSpan={6} className="pb-[8px] pr-[8px]">
                    <ul className="list-disc list-inside text-[12px] text-red-300">
                      {row.validationErrors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  </td>
                </tr>
              )}
              {row.runtime.kind === 'failed' && (
                <tr>
                  <td />
                  <td colSpan={6} className="pb-[8px] pr-[8px]">
                    <div className="text-[12px] text-red-300">
                      {row.runtime.message}
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
};
