import { Fragment } from 'react';
import { Lock } from 'lucide-react';
import { PHONE_FIELD_RE, valueSegments } from '../../../utils/ispFormat';

/**
 * Emergency ISP information — how a verbatim value and each kind of block
 * (fields, table, list, text, note) is drawn. Values keep their line breaks
 * and are never shortened; links, e-mail addresses and (in phone-ish fields)
 * phone numbers become tappable. A credential is never here: the server sends
 * `{ redacted: true, vault }` in its place, and that is what is shown.
 */

export function IspValue({ value, phones = false, className = '', empty = 'Not recorded' }) {
  const text = String(value ?? '');
  if (!text.trim()) return <span className="text-muted-foreground/75">{empty}</span>;
  return (
    <span className={`whitespace-pre-line break-words [overflow-wrap:anywhere] ${className}`}>
      {valueSegments(text, { phones }).map((seg, i) => {
        if (seg.type === 'text') return <Fragment key={i}>{seg.text}</Fragment>;
        const external = seg.type === 'link' && /^https?:/i.test(seg.href);
        return (
          <a
            key={i}
            href={seg.href}
            {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
            className="tp-focus-ring rounded-sm font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
          >
            {seg.text}
          </a>
        );
      })}
    </span>
  );
}

export function VaultMark({ vault, className = '' }) {
  return (
    <span className={`inline-flex items-start gap-1.5 text-sm text-foreground/85 ${className}`}>
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-300" aria-hidden="true" />
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">
        {vault ? <>Vault: <span className="font-medium">{vault}</span></> : 'In the vault'}
      </span>
    </span>
  );
}

function BlockTitle({ children }) {
  if (!children) return null;
  return <h4 className="px-4 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:px-5">{children}</h4>;
}

function FieldsBlock({ block }) {
  const fields = block.fields || [];
  if (!fields.length) return <p className="px-4 py-3 text-sm text-muted-foreground sm:px-5">No rows.</p>;
  return (
    <dl className="divide-y divide-border">
      {fields.map((f, i) => (
        <div key={`${f.key}-${i}`} className="grid gap-x-6 gap-y-0.5 px-4 py-2.5 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] sm:px-5">
          <dt className="text-sm font-medium text-muted-foreground">{f.key || <span className="italic">Untitled</span>}</dt>
          <dd className="min-w-0 text-sm text-foreground">
            {f.redacted ? <VaultMark vault={f.vault} /> : <IspValue value={f.value} phones={PHONE_FIELD_RE.test(f.key || '')} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function TableBlock({ block }) {
  const columns = block.columns || [];
  const rows = block.rows || [];
  const phoneCols = columns.map((c) => PHONE_FIELD_RE.test(c || ''));
  const redacted = block.redactedColumns || [];
  return (
    <div>
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground sm:px-5">No rows.</p>
      ) : (
        <>
          {/* Phones: each row as its own small list, so nothing scrolls sideways. */}
          <ul className="divide-y divide-border md:hidden">
            {rows.map((row, r) => (
              <li key={r} className="px-4 py-2.5">
                <dl className="space-y-1">
                  {columns.map((c, k) => (
                    <div key={k} className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] gap-x-3">
                      <dt className="text-xs font-medium text-muted-foreground">{c || '—'}</dt>
                      <dd className="min-w-0 text-sm text-foreground"><IspValue value={row[k]} phones={phoneCols[k]} empty="—" /></dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto settings-scrollbar md:block">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border">
                  {columns.map((c, k) => (
                    <th key={k} scope="col" className="whitespace-nowrap px-5 py-2 text-xs font-semibold text-muted-foreground">{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((row, r) => (
                  <tr key={r} className="align-top">
                    {columns.map((_, k) => (
                      <td key={k} className="min-w-[7rem] px-5 py-2 text-foreground"><IspValue value={row[k]} phones={phoneCols[k]} empty="—" /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {redacted.length > 0 && (
        <p className="px-4 pb-3 pt-1 sm:px-5">
          <VaultMark vault={null} className="text-xs" />
          <span className="ml-1 text-xs text-muted-foreground">{redacted.join(', ')} not shown.</span>
        </p>
      )}
    </div>
  );
}

const LEVEL_INDENT = ['', 'ml-5', 'ml-10', 'ml-14', 'ml-16', 'ml-20', 'ml-24'];

function ListBlock({ block }) {
  const items = block.items || [];
  const levels = block.levels || [];
  if (!items.length) return <p className="px-4 py-3 text-sm text-muted-foreground sm:px-5">No items.</p>;
  return (
    <ul className="list-disc space-y-1 py-2.5 pl-9 pr-4 text-sm text-foreground marker:text-muted-foreground sm:pl-10 sm:pr-5">
      {items.map((item, i) => (
        <li key={i} className={`${LEVEL_INDENT[Math.min(6, Number(levels[i]) || 0)]} ${levels[i] ? 'list-[circle]' : ''}`}>
          <IspValue value={item} />
        </li>
      ))}
    </ul>
  );
}

export function IspBlock({ block }) {
  let body = null;
  if (block.type === 'fields') body = <FieldsBlock block={block} />;
  else if (block.type === 'table') body = <TableBlock block={block} />;
  else if (block.type === 'list') body = <ListBlock block={block} />;
  else if (block.type === 'note') {
    body = (
      <p className="mx-4 my-2.5 border-l-2 border-border pl-3 text-sm leading-relaxed text-muted-foreground sm:mx-5">
        <IspValue value={block.text} />
      </p>
    );
  } else if (String(block.text || '').trim()) {
    body = <p className="px-4 py-2.5 text-sm leading-relaxed text-foreground sm:px-5"><IspValue value={block.text} /></p>;
  }
  return (
    <div data-testid={`isp-block-${block.id}`}>
      <BlockTitle>{block.title}</BlockTitle>
      {body}
    </div>
  );
}
