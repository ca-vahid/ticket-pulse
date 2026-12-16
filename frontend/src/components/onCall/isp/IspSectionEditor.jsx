import { useEffect, useState } from 'react';
import { Lock, Plus, Trash2 } from 'lucide-react';
import { Button, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../ui';
import { isSecretName } from '../../../utils/ispFormat';

/**
 * Edit one section of an ISP sheet (admins). Fields are key/value rows,
 * tables are editable row by row, lists one item per line, text as text.
 * A field named like a credential (password, PIN, key …) gets a "vault entry"
 * box instead of a value box: the server refuses a secret anyway, this just
 * says so before anyone types one.
 */

const inputCls = 'tp-focus-ring w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground/75';

const clone = (v) => JSON.parse(JSON.stringify(v ?? null));

function blankBlock(type) {
  if (type === 'fields') return { type, title: null, fields: [{ key: '', value: '' }] };
  if (type === 'table') return { type, title: null, columns: ['Column 1', 'Column 2'], rows: [['', '']] };
  if (type === 'list') return { type, title: null, items: [''] };
  return { type: 'text', title: null, text: '' };
}

function FieldRow({ field, onChange, onRemove }) {
  const secret = field.redacted || isSecretName(field.key);
  return (
    <div className="grid gap-2 rounded-lg border border-border p-2.5 sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto]">
      <input aria-label="Field name" className={inputCls} value={field.key} onChange={(e) => onChange({ ...field, key: e.target.value })} placeholder="Field" />
      {secret ? (
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Lock className="h-3.5 w-3.5 shrink-0 text-violet-600 dark:text-violet-300" aria-hidden="true" />
            <input
              aria-label={`Vault entry for ${field.key || 'this field'}`}
              className={inputCls}
              value={field.vault || ''}
              onChange={(e) => onChange({ key: field.key, redacted: true, vault: e.target.value })}
              placeholder="Vault entry name (never the secret)"
            />
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Kept in the vault. Name the entry; the value itself never goes here.</p>
        </div>
      ) : (
        <textarea aria-label={`Value of ${field.key || 'this field'}`} rows={Math.min(6, Math.max(1, String(field.value || '').split('\n').length, Math.ceil(String(field.value || '').length / 55)))} className={`${inputCls} resize-y`} value={field.value || ''} onChange={(e) => onChange({ key: field.key, value: e.target.value })} />
      )}
      <Button type="button" variant="ghost" size="iconSm" onClick={onRemove} aria-label={`Remove ${field.key || 'this row'}`}>
        <Trash2 aria-hidden="true" />
      </Button>
    </div>
  );
}

function BlockEditor({ block, onChange, onRemove }) {
  const set = (patch) => onChange({ ...block, ...patch });
  return (
    <fieldset className="space-y-2 rounded-xl border border-border bg-card p-3">
      <div className="flex items-center gap-2">
        <input aria-label="Part title" className={inputCls} value={block.title || ''} onChange={(e) => set({ title: e.target.value || null })} placeholder={`Title (optional) · ${block.type}`} />
        <Button type="button" variant="ghost" size="iconSm" onClick={onRemove} aria-label="Remove this part">
          <Trash2 aria-hidden="true" />
        </Button>
      </div>

      {block.type === 'fields' && (
        <>
          {(block.fields || []).map((f, i) => (
            <FieldRow
              key={i}
              field={f}
              onChange={(next) => set({ fields: block.fields.map((x, k) => (k === i ? next : x)) })}
              onRemove={() => set({ fields: block.fields.filter((_, k) => k !== i) })}
            />
          ))}
          <Button type="button" variant="ghost" size="sm" onClick={() => set({ fields: [...(block.fields || []), { key: '', value: '' }] })}>
            <Plus aria-hidden="true" />
            Add a row
          </Button>
        </>
      )}

      {block.type === 'table' && (
        <>
          <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.max(1, block.columns.length)}, minmax(0, 1fr)) auto` }}>
            {block.columns.map((c, k) => (
              <input key={k} aria-label={`Column ${k + 1} name`} className={`${inputCls} font-semibold`} value={c} onChange={(e) => set({ columns: block.columns.map((x, j) => (j === k ? e.target.value : x)) })} />
            ))}
            <span />
            {block.rows.map((row, r) => (
              <RowCells
                key={r}
                row={row}
                columns={block.columns}
                onChange={(next) => set({ rows: block.rows.map((x, j) => (j === r ? next : x)) })}
                onRemove={() => set({ rows: block.rows.filter((_, j) => j !== r) })}
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => set({ rows: [...block.rows, block.columns.map(() => '')] })}>
              <Plus aria-hidden="true" />
              Add a row
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => set({ columns: [...block.columns, `Column ${block.columns.length + 1}`], rows: block.rows.map((r) => [...r, '']) })}>
              <Plus aria-hidden="true" />
              Add a column
            </Button>
          </div>
          {(block.redactedColumns || []).length > 0 && (
            <p className="text-xs text-muted-foreground">Not shown, kept in the vault: {block.redactedColumns.join(', ')}.</p>
          )}
        </>
      )}

      {block.type === 'list' && (
        <textarea
          aria-label="List items, one per line"
          rows={Math.max(3, (block.items || []).length + 1)}
          className={`${inputCls} resize-y`}
          value={(block.items || []).join('\n')}
          onChange={(e) => set({ items: e.target.value.split('\n') })}
        />
      )}

      {(block.type === 'text' || block.type === 'note') && (
        <textarea aria-label="Text" rows={4} className={`${inputCls} resize-y`} value={block.text || ''} onChange={(e) => set({ text: e.target.value })} />
      )}
    </fieldset>
  );
}

function RowCells({ row, columns, onChange, onRemove }) {
  return (
    <>
      {columns.map((c, k) => {
        const secret = isSecretName(c) || (k > 0 && isSecretName(row[0]));
        return secret ? (
          <span key={k} className="inline-flex items-center gap-1 px-1 text-xs text-muted-foreground"><Lock className="h-3 w-3" aria-hidden="true" />Vault</span>
        ) : (
          <textarea key={k} aria-label={`${c || `Column ${k + 1}`}`} rows={1} className={`${inputCls} resize-y`} value={row[k] ?? ''} onChange={(e) => onChange(columns.map((_, j) => (j === k ? e.target.value : (row[j] ?? ''))))} />
        );
      })}
      <Button type="button" variant="ghost" size="iconSm" onClick={onRemove} aria-label="Remove this row">
        <Trash2 aria-hidden="true" />
      </Button>
    </>
  );
}

/**
 * @param section  the section to edit, or { id: 'new', title: '', blocks: [] } to add one
 * @param onSave   async (section) => void; throws with the server's message on refusal
 */
export default function IspSectionEditor({ open, siteName, section, onClose, onSave }) {
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && section) { setDraft(clone(section)); setError(null); setSaving(false); }
  }, [open, section]);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const out = {
        ...draft,
        blocks: (draft.blocks || []).map((b) => {
          if (b.type === 'list') return { ...b, items: (b.items || []).filter((x) => String(x).trim()) };
          // A row renamed into a credential keeps only its vault entry name.
          if (b.type === 'fields') return { ...b, fields: (b.fields || []).map((f) => (isSecretName(f.key) && !f.redacted ? { key: f.key, redacted: true, vault: f.vault || null } : f)) };
          return b;
        }),
      };
      await onSave(out);
    } catch (err) {
      setError(err?.message || 'Could not save. Try again.');
      setSaving(false);
    }
  };

  const setBlocks = (blocks) => setDraft((d) => ({ ...d, blocks }));

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col overflow-y-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>{section?.id === 'new' ? 'Add a section' : `Edit ${section?.title || 'section'}`}</SheetTitle>
          <SheetDescription>{siteName}. Passwords, PINs and keys stay in the vault; name the vault entry instead.</SheetDescription>
        </SheetHeader>
        {draft && (
          <div className="mt-2 flex-1 space-y-3">
            <label className="block text-sm font-medium text-foreground">
              Section title
              <input className={`${inputCls} mt-1`} value={draft.title || ''} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} />
            </label>
            {(draft.blocks || []).map((block, i) => (
              <BlockEditor
                key={block.id || i}
                block={block}
                onChange={(next) => setBlocks(draft.blocks.map((b, k) => (k === i ? next : b)))}
                onRemove={() => setBlocks(draft.blocks.filter((_, k) => k !== i))}
              />
            ))}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Add:</span>
              {[['fields', 'Rows'], ['table', 'Table'], ['list', 'List'], ['text', 'Text']].map(([type, label]) => (
                <Button key={type} type="button" variant="outline" size="sm" onClick={() => setBlocks([...(draft.blocks || []), blankBlock(type)])}>{label}</Button>
              ))}
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="mt-3 flex items-start gap-2 text-sm text-foreground" data-testid="isp-editor-error">
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-red-500 dark:bg-red-400" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}
        <div className="sticky bottom-0 -mx-6 mt-4 flex justify-end gap-2 border-t border-border bg-background px-6 py-3">
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving || !draft?.title?.trim()}>{saving ? 'Saving…' : 'Save'}</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
