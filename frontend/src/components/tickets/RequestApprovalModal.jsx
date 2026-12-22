import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowLeft, ArrowRight, BadgeDollarSign, Check, ChevronDown, HardDrive, ImagePlus, Laptop, Loader2, Mail, Minus, Paperclip, PencilLine, Plus, Search, Send, ShieldAlert, ShieldCheck, Stamp, X,
} from 'lucide-react';
import { PersonAvatar } from './ticketUi';
import RichTextEditor, { isRichContent } from './RichTextEditor';
import StagedFileChip from './StagedFileChip';
import { formatMoney } from './ApprovalHandoff';
import LaptopPicker, { RecipientField, assetTitle } from './LaptopPicker';
import OldLaptops, { comingBackFrom, needsAnswer, saidNone, useOldLaptops } from './OldLaptops';
import { useHardwareOwner } from './useHardwareOwner';

const MAX_FILES = 5;
const NL2 = String.fromCharCode(10, 10);
const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const STEP_LABEL = { what: 'What', hardware: 'Hardware', details: 'Details' };
const NL = String.fromCharCode(10);
// Hardware items (29 Sep 2026): up to 5 per request, each from Assetron or entered by hand.
const MAX_ITEMS = 5;
let itemSeq = 0;
const newItem = () => ({ key: `hw-${(itemSeq += 1)}`, source: null, device: null, html: '', text: '' });
const itemDone = (it) => (it.source === 'assetron' ? Boolean(it.device) : it.source === 'manual' ? it.text.trim().length > 0 : false);

/**
 * "Request approval" — a wide dialog in steps (approval redesign B1 + C1, 29 Sep 2026).
 *
 *  1. What: every category as a compact card, two per row: name, one line of
 *     description, the tier chain with avatars. Picking one moves on.
 *  2. Hardware (hardware categories only): "Reserve from Assetron" (the device
 *     finder: filters with counts + a paged table) or "Manual entry" (what and
 *     how many; nothing is reserved, the line goes into the request note).
 *  3. Details: amount (monetary categories, with the tier read-out), context
 *     with pasted/dropped files, the self-approval notices, e-mail the approvers.
 *
 * `onSubmit` gets { approvalCategoryId, note, noteHtml, notifyApprover, amount,
 * files, hardware } and should resolve/reject; the parent closes the dialog.
 */
export default function RequestApprovalModal({
  categories = [], technicians = [], members = [], busy = false, onSubmit, onClose, allowFiles = true, actorEmail = null,
  requester = null, ticketId = null,
}) {
  const [categoryId, setCategoryId] = useState(categories.length === 1 ? categories[0].id : null);
  const [step, setStep] = useState(categories.length === 1 ? (categories[0].gatesHardware ? 'hardware' : 'details') : 'what');
  const [note, setNote] = useState('');
  const [noteHtml, setNoteHtml] = useState('');
  const [amount, setAmount] = useState('');
  const [files, setFiles] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [notifyApprover, setNotifyApprover] = useState(true);
  const [amountTouched, setAmountTouched] = useState(false);
  // Hardware categories: null = not chosen yet; 'assetron' = reserve a device;
  // 'manual' = something Assetron does not track (chargers, docks…).
  const [items, setItems] = useState(() => [newItem()]);
  const [activeKey, setActiveKey] = useState(null);
  const [deviceCount, setDeviceCount] = useState(null);
  const [returnPick, setReturnPick] = useState(null); // old laptops coming back
  const pasteCount = useRef(0);
  const fileInputRef = useRef(null);

  const people = useMemo(() => {
    const map = new Map();
    for (const t of [...(technicians || []), ...(members || [])]) {
      if (!t?.email) continue;
      const key = String(t.email).toLowerCase();
      if (!map.has(key) || (!map.get(key).photoUrl && t.photoUrl)) map.set(key, t);
    }
    return map;
  }, [technicians, members]);
  const person = (email) => {
    const m = people.get(String(email || '').toLowerCase());
    return { email, name: m?.name || email, photoUrl: m?.photoUrl || null };
  };

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const selected = categories.find((c) => c.id === categoryId) || null;
  const tiers = selected ? (Array.isArray(selected.tiers) && selected.tiers.length ? selected.tiers : [{ name: 'Tier 1', managerEmails: selected.managerEmails || [], limit: null }]) : [];
  const monetary = Boolean(selected?.hasAmount);
  const hardwareOn = Boolean(selected?.gatesHardware);
  const { recipient, setRecipient, field: ownerField, requestedFor } = useHardwareOwner({ ticketId, requester, enabled: hardwareOn });
  const steps = hardwareOn ? ['what', 'hardware', 'details'] : ['what', 'details'];
  const stepIdx = steps.indexOf(step);
  const currency = selected?.amountCurrency || 'CAD';
  const amountNumber = amount.trim() === '' ? null : Number(String(amount).replace(/[^0-9.]/g, ''));
  const amountValid = !monetary || (amountNumber !== null && Number.isFinite(amountNumber) && amountNumber >= 0);
  const openKey = activeKey === null ? items[0]?.key : activeKey;
  const anyDevice = items.some((it) => it.source === 'assetron');
  const hardwareReady = !hardwareOn
    || (items.length > 0 && items.every(itemDone) && (!anyDevice || Boolean(recipient?.email)));
  // The old laptop (22 Dec 2026): a new device waits for an answer about the one they have now.
  const oldLaptops = useOldLaptops(recipient, hardwareOn);
  const returnOpen = hardwareOn && anyDevice && needsAnswer(oldLaptops, returnPick, recipient);
  const comingBack = hardwareOn ? comingBackFrom(oldLaptops, returnPick, recipient) : [];
  const noReturn = saidNone(returnPick, recipient) ? 'No old laptop comes back'
    : oldLaptops.error ? 'Old laptop not checked: Assetron did not answer'
      : !oldLaptops.available && !oldLaptops.unknown ? 'Old laptop not checked: Assetron did not share it'
        : !oldLaptops.laptops.length ? 'No old laptop to collect'
          : oldLaptops.laptops.every((l) => l.waitingIn) ? 'Their old laptop is already coming back in another ticket'
            : 'No old laptop chosen to come back';
  const updateItem = (key, patch) => setItems((list) => list.map((it) => (it.key === key ? { ...it, ...patch } : it)));
  const addItem = () => {
    if (items.length >= MAX_ITEMS) return;
    const it = newItem();
    setItems((list) => [...list, it]);
    setActiveKey(it.key);
  };
  const removeItem = (key) => {
    setItems((list) => (list.length > 1 ? list.filter((it) => it.key !== key) : list));
    if (openKey === key) setActiveKey('');
  };

  // Which tiers this amount has to pass through (limits are "may finalise up to").
  const route = useMemo(() => {
    if (!selected) return [];
    if (!monetary || amountNumber === null || !Number.isFinite(amountNumber)) return tiers.slice(0, 1);
    const out = [];
    for (let i = 0; i < tiers.length; i += 1) {
      out.push(tiers[i]);
      const limit = tiers[i].limit;
      if (limit === null || limit === undefined || amountNumber <= Number(limit) || i === tiers.length - 1) break;
    }
    return out;
  }, [selected, monetary, amountNumber, tiers]);

  const addFiles = (list) => {
    const incoming = Array.from(list || []);
    if (!incoming.length) return;
    setFiles((prev) => {
      const merged = [...prev];
      for (const f of incoming) if (!merged.some((x) => x.name === f.name && x.size === f.size)) merged.push(f);
      return merged.slice(0, MAX_FILES);
    });
  };

  const pickCategory = (c) => {
    if (c.id !== categoryId) {
      setCategoryId(c.id);
      if (!c.hasAmount) setAmount('');
      if (!c.gatesHardware) { setItems([newItem()]); setActiveKey(null); }
    }
    setStep(c.gatesHardware ? 'hardware' : 'details');
  };

  // Approvals v3: an approver may request on their own category — the request
  // starts at the first tier that has someone OTHER than them (self-approval
  // stays prohibited). Surface that before they send.
  const me = String(actorEmail || '').trim().toLowerCase();
  const startTierIdx = selected ? tiers.findIndex((t) => (t.managerEmails || []).some((e) => String(e).toLowerCase() !== me)) : 0;
  const startTier = startTierIdx >= 0 ? tiers[startTierIdx] : null;
  const selfOnEveryTier = Boolean(selected) && startTierIdx === -1;
  const skipped = startTierIdx > 0 ? tiers.slice(0, startTierIdx) : [];
  const startApprovers = startTier ? (startTier.managerEmails || []).filter((e) => String(e).toLowerCase() !== me) : [];
  const tierOneCount = startApprovers.length;

  const canSend = Boolean(selected) && !busy && !selfOnEveryTier && hardwareReady && !returnOpen && !(monetary && amountTouched && !amountValid);
  const submit = (e) => {
    e.preventDefault();
    if (step !== 'details') { if (step === 'hardware' && hardwareReady && !returnOpen) setStep('details'); return; }
    if (!categoryId || busy) return;
    if (!amountValid) { setAmountTouched(true); return; }
    if (!hardwareReady || returnOpen) { setStep('hardware'); return; }
    // Assetron items are reserved; manual items are not reserved anywhere —
    // they lead the request note so the approver reads exactly what is asked
    // for (pasted tables and lists included).
    const deviceItems = hardwareOn ? items.filter((it) => it.source === 'assetron' && it.device) : [];
    const manualItems = hardwareOn ? items.filter((it) => it.source === 'manual' && it.text.trim()) : [];
    const numbered = manualItems.length > 1;
    const manualText = manualItems.length
      ? ['Hardware requested (manual entry):', ...manualItems.map((it, i) => `${numbered ? `${i + 1}. ` : ''}${it.text.trim()}`)].join(NL)
      : null;
    const manualHtml = manualItems.length
      ? `<p><strong>Hardware requested (manual entry)</strong></p>${manualItems.map((it, i) => `${numbered ? `<p><strong>${i + 1}.</strong></p>` : ''}${it.html && isRichContent(it.html) ? it.html : `<p>${escHtml(it.text.trim())}</p>`}`).join('')}`
      : '';
    const text = [manualText, note.trim()].filter(Boolean).join(NL2);
    const rich = note.trim() && isRichContent(noteHtml);
    const contextHtml = rich ? noteHtml : (note.trim() ? `<p>${escHtml(note.trim())}</p>` : '');
    onSubmit({
      approvalCategoryId: Number(categoryId),
      note: text || null,
      noteHtml: manualHtml ? `${manualHtml}${contextHtml}` : (rich ? noteHtml : null),
      notifyApprover,
      amount: monetary ? Math.round(amountNumber * 100) / 100 : null,
      files,
      hardware: deviceItems.length && recipient?.email ? deviceItems.map((it) => ({ assetId: it.device.id, recipient })) : null,
      requestedFor: hardwareOn ? requestedFor : null,
      returnAssetIds: comingBack.length ? comingBack.map((l) => l.id) : null,
    });
  };

  const wide = step === 'hardware' && anyDevice;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-fadeIn" role="dialog" aria-modal="true" aria-labelledby="req-approval-title">
      <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-[2px]" onClick={onClose} aria-hidden="true" />
      <form onSubmit={submit} className={`relative tp-card rounded-2xl shadow-soft w-full ${wide ? 'max-w-6xl' : 'max-w-4xl'} max-h-[92vh] flex flex-col animate-scaleIn transition-[max-width] duration-200`}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2.5 border-b border-border/60">
          <Stamp className="h-4 w-4 flex-shrink-0 text-primary" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2 id="req-approval-title" className="text-base font-bold text-foreground">Request approval</h2>
            {step === 'what' && <p className="text-xs text-muted-foreground">The first tier decides, or moves it up.</p>}
          </div>
          <ol className="flex items-center gap-2 text-xs" aria-label="Steps" data-testid="approval-steps">
            {steps.map((s, i) => {
              const done = i < stepIdx;
              const on = s === step;
              return (
                <li key={s} className="flex items-center gap-2">
                  {i > 0 && <span className="h-px w-5 bg-border" aria-hidden="true" />}
                  <button
                    type="button" disabled={!done} onClick={() => setStep(s)} aria-current={on ? 'step' : undefined}
                    className={`tp-focus-ring inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 ${on ? 'font-semibold text-foreground' : done ? 'text-muted-foreground hover:text-foreground' : 'text-muted-foreground/60'}`}
                  >
                    <span className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-semibold ${on ? 'bg-primary text-primary-foreground' : done ? 'bg-primary/15 text-primary' : 'border border-border'}`}>
                      {done ? <Check className="h-3 w-3" aria-hidden="true" /> : i + 1}
                    </span>
                    {STEP_LABEL[s]}
                  </button>
                </li>
              );
            })}
          </ol>
          <button type="button" onClick={onClose} aria-label="Close" className="tp-focus-ring p-1.5 rounded-lg text-muted-foreground/75 hover:text-muted-foreground hover:bg-muted">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="px-5 py-4 overflow-y-auto settings-scrollbar space-y-4 flex-1">
          {step === 'what' && (
            <CategoryGrid categories={categories} value={selected} onPick={pickCategory} person={person} />
          )}

          {step === 'details' && selected && (
            <ChosenCategory category={selected} tiers={tiers} person={person} onChange={() => setStep('what')} />
          )}

          {step === 'hardware' && selected && (
            <div data-testid="hardware-step" className="space-y-3 tp-enter">
              <dl className="divide-y divide-border/70 rounded-lg border border-border">
                <FactRow label="Request"><ChosenCategory bare category={selected} tiers={tiers} person={person} onChange={() => setStep('what')} /></FactRow>
                <FactRow label="For" tone={ownerField.warning ? 'bg-amber-50 dark:bg-amber-500/10' : ''}>
                  <RecipientField bare recipient={recipient} onRecipient={setRecipient} {...ownerField} />
                </FactRow>
                {recipient?.email && (
                  <FactRow label="Old laptop" tone={returnOpen && oldLaptops.ready ? 'bg-blue-50/70 shadow-[inset_3px_0_0_hsl(var(--primary))] dark:bg-blue-500/10' : ''}>
                    <OldLaptops always bare required={anyDevice} lookup={oldLaptops} person={recipient} pick={returnPick} onPick={setReturnPick}
                      title={`Which laptop comes back from ${recipient.name || recipient.email}?`} hint="Once this is approved, a ticket opens to collect it." />
                  </FactRow>
                )}
              </dl>
              <h3 className="text-sm font-semibold text-foreground">New hardware</h3>
              {items.map((it, i) => (
                <HardwareItem
                  key={it.key} index={i} item={it} count={items.length}
                  open={openKey === it.key}
                  onToggle={() => setActiveKey(openKey === it.key ? '' : it.key)}
                  onChange={(patch) => updateItem(it.key, patch)}
                  onRemove={items.length > 1 ? () => removeItem(it.key) : null}
                  onDevicePicked={() => setActiveKey('')}
                  recipient={recipient} deviceCount={deviceCount} onLoaded={setDeviceCount}
                  excludeIds={items.filter((x) => x.key !== it.key && x.device).map((x) => x.device.id)}
                />
              ))}
              {items.length < MAX_ITEMS ? (
                <button type="button" onClick={addItem} data-testid="add-hardware"
                  className="tp-focus-ring inline-flex items-center gap-1.5 rounded-lg border border-dashed border-primary/50 px-3 py-1.5 text-xs font-semibold text-primary transition-colors hover:bg-primary/5">
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add hardware
                </button>
              ) : (
                <p className="text-[11px] text-muted-foreground">Up to {MAX_ITEMS} items on one request.</p>
              )}
            </div>
          )}

          {step === 'details' && selected && (
            <>
              {hardwareOn && (
                <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm" data-testid="hardware-summary">
                  <div className="flex items-start gap-2.5">
                    <ul className="min-w-0 flex-1 space-y-1">
                      {!anyDevice && requestedFor?.name && <li className="text-muted-foreground">For <span className="font-medium text-foreground">{requestedFor.name}</span></li>}
                      {items.map((it, i) => (
                        <li key={it.key} className="flex items-start gap-2 text-foreground/85">
                          {it.source === 'assetron' ? <Laptop className="mt-0.5 h-4 w-4 flex-shrink-0 text-primary" aria-hidden="true" /> : <HardDrive className="mt-0.5 h-4 w-4 flex-shrink-0 text-primary" aria-hidden="true" />}
                          <span className="min-w-0">
                            {items.length > 1 && <span className="mr-1 text-xs font-semibold text-muted-foreground">{i + 1}.</span>}
                            {it.source === 'assetron' && it.device
                              ? <><span className="font-medium text-foreground">{assetTitle(it.device)}</span>{it.device.serialNumber ? ` · S/N ${it.device.serialNumber}` : ''} held in Assetron for <span className="font-medium text-foreground">{recipient?.name || recipient?.email}</span></>
                              : <span className="line-clamp-2">Manual entry: <span className="text-foreground">{it.text.trim()}</span></span>}
                          </span>
                        </li>
                      ))}
                      {comingBack.map((l) => (
                        <li key={l.id} className="flex items-start gap-2 text-foreground/85" data-testid="coming-back">
                          <ArrowLeft className="mt-0.5 h-4 w-4 flex-shrink-0 text-primary" aria-hidden="true" />
                          <span className="min-w-0"><span className="font-medium text-foreground">{assetTitle(l)}</span>{l.serialNumber ? ` · S/N ${l.serialNumber}` : ''} comes back once this is approved</span>
                        </li>
                      ))}
                      {recipient?.email && oldLaptops.ready && !comingBack.length && (
                        <li className="flex items-start gap-2 text-muted-foreground" data-testid="coming-back">
                          <ArrowLeft className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
                          {noReturn}
                        </li>
                      )}
                    </ul>
                    <button type="button" onClick={() => setStep('hardware')} className="tp-focus-ring text-xs font-semibold text-primary hover:underline">Change</button>
                  </div>
                </div>
              )}

              {monetary && (
                <div>
                  <label htmlFor="approval-amount" className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-2">
                    Amount <span className="font-normal normal-case text-muted-foreground/50">— {currency}, required</span>
                  </label>
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="relative w-44">
                      <BadgeDollarSign className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-emerald-600 dark:text-emerald-300" aria-hidden="true" />
                      <input
                        id="approval-amount" inputMode="decimal" value={amount}
                        onChange={(e) => setAmount(e.target.value)} onBlur={() => setAmountTouched(true)}
                        placeholder="0.00" aria-invalid={amountTouched && !amountValid}
                        className={`tp-focus-ring w-full text-sm font-semibold tabular-nums bg-card border rounded-lg pl-8 pr-3 py-2 ${amountTouched && !amountValid ? 'border-red-400' : 'border-input'}`}
                      />
                    </div>
                    <div className="min-w-0 flex-1 text-xs text-muted-foreground leading-relaxed">
                      {amountNumber !== null && Number.isFinite(amountNumber) ? (
                        <RouteReadout route={route} tiers={tiers} amountLabel={formatMoney(amountNumber, currency)} person={person} />
                      ) : (
                        <span>Enter the total. Each tier has a limit it may approve up to — anything above moves to the next tier automatically after they approve.</span>
                      )}
                    </div>
                  </div>
                  {amountTouched && !amountValid && <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-200">Enter the amount (numbers only).</p>}
                </div>
              )}

              <div>
                <label htmlFor="approval-note" className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-2">
                  Context for the approver{tierOneCount === 1 ? '' : 's'} <span className="font-normal normal-case text-muted-foreground/50">— optional · paste or drop screenshots</span>
                </label>
                <div
                  onDragOver={(e) => { if (!allowFiles) return; e.preventDefault(); setDragging(true); }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => { if (!allowFiles) return; e.preventDefault(); setDragging(false); addFiles(e.dataTransfer?.files); }}
                  className={`relative rounded-xl transition-shadow ${dragging ? 'ring-2 ring-blue-400 ring-offset-2 ring-offset-card' : ''}`}
                >
                  <RichTextEditor
                    value={noteHtml}
                    onChange={({ html, text }) => { setNoteHtml(html); setNote(text); }}
                    placeholder="Why does this need approval? e.g. “New hire starting Monday needs a dev laptop — quote attached, budget code IT-204.”"
                    ariaLabel="Approval context"
                    minHeight={130}
                    onImagePaste={allowFiles ? (file) => {
                      const ext = ((file.type || 'image/png').split('/')[1] || 'png').replace('jpeg', 'jpg');
                      const name = `pasted-image-${++pasteCount.current}.${ext}`;
                      addFiles([new File([file], name, { type: file.type || 'image/png' })]);
                      return name;
                    } : undefined}
                  />
                  {dragging && (
                    <div className="pointer-events-none absolute inset-0 grid place-items-center rounded-xl bg-blue-50/80 dark:bg-blue-500/20 text-sm font-semibold text-blue-700 dark:text-blue-200">
                      <span className="inline-flex items-center gap-2"><ImagePlus className="w-4 h-4" aria-hidden="true" /> Drop to attach</span>
                    </div>
                  )}
                </div>
                {allowFiles && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button" onClick={() => fileInputRef.current?.click()} disabled={files.length >= MAX_FILES}
                      className="tp-focus-ring inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-border text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-50"
                    >
                      <Paperclip className="w-3.5 h-3.5" aria-hidden="true" /> Attach files
                    </button>
                    <input ref={fileInputRef} type="file" multiple className="hidden" aria-label="Attach files" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
                    <span className="text-[11px] text-muted-foreground/75">Files land on the ticket; approvers open it to see them. Up to {MAX_FILES}.</span>
                  </div>
                )}
                {files.length > 0 && (
                  <ul className="mt-2 flex flex-wrap gap-2 items-start" aria-label="Files to attach">
                    {files.map((file) => (
                      <StagedFileChip key={`${file.name}-${file.size}`} file={file} onRemove={() => setFiles((prev) => prev.filter((f) => f !== file))} />
                    ))}
                  </ul>
                )}
              </div>

              {skipped.length > 0 && !selfOnEveryTier && (
                <div role="status" className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100" data-testid="auto-start-warning">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
                  <p className="text-xs leading-relaxed">
                    <span className="font-semibold">You are a {skipped.map((t) => t.name).join(' / ')} approver on {selected.name}</span>, and self-approval is not allowed — so this request goes straight to{' '}
                    <span className="font-semibold">{startApprovers.map((e) => person(e).name).join(', ')}</span> ({startTier.name}). The skip is recorded on the ticket.
                  </p>
                </div>
              )}
              {selfOnEveryTier && (
                <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-red-300 bg-red-50 px-3 py-2.5 text-red-900 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-100">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <p className="text-xs leading-relaxed">You are the only approver on every tier of {selected.name}, and self-approval is not allowed. Ask a colleague to request it, or add another approver in Settings.</p>
                </div>
              )}

              <div className="space-y-2">
                <label className="flex items-start gap-2 rounded-xl bg-muted/50 border border-border/60 px-3 py-2.5 cursor-pointer hover:border-blue-200 dark:hover:border-blue-500/30">
                  <input type="checkbox" checked={notifyApprover} onChange={(e) => setNotifyApprover(e.target.checked)} className="tp-focus-ring mt-0.5" />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground/85">
                      <Mail className="w-3.5 h-3.5 text-muted-foreground/75" aria-hidden="true" /> Email the approver{tierOneCount === 1 ? '' : 's'} a decision link
                    </span>
                    <span className="block text-[11px] text-muted-foreground leading-relaxed mt-0.5">
                      {notifyApprover
                        ? 'Each approver gets a personal email link to approve, not approve, ask a question, escalate or forward — no sign-in needed.'
                        : 'No email — approvers will only see the request in-app under Approvals.'}
                    </span>
                  </span>
                </label>
                <p className="text-[11px] text-muted-foreground leading-relaxed px-1">
                  Goes to the <span className="font-medium text-muted-foreground">{tierOneCount}</span> {startTier?.name || tiers[0]?.name || 'Tier 1'} approver{tierOneCount === 1 ? '' : 's'} of
                  <span className="font-medium text-muted-foreground"> {selected.name}</span>{notifyApprover ? ' in-app and by email' : ' in-app'}. The first to respond decides;
                  the rest auto-cancel.{tiers.length > (startTierIdx + 1) ? ` They can escalate to ${tiers.slice(startTierIdx + 1).map((t) => t.name).join(' then ')} or forward to anyone.` : ''}
                </p>
              </div>
            </>
          )}

          {step !== 'hardware' && <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground leading-relaxed px-1">
            <ShieldCheck className="w-3.5 h-3.5 text-amber-500 flex-shrink-0 mt-px" aria-hidden="true" />
            <span>Approvals stay inside Ticket Pulse — never synced to FreshService. You&apos;ll get an email when the decision is made.</span>
          </p>}
        </div>

        <div className="flex items-center gap-2 px-5 py-3.5 border-t border-border/60">
          {stepIdx > 0 && (
            <button type="button" onClick={() => setStep(steps[stepIdx - 1])} className="tp-focus-ring inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium rounded-lg text-muted-foreground hover:bg-muted">
              <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back
            </button>
          )}
          <span className="flex-1" />
          {step === 'hardware' && hardwareReady && returnOpen && <span className="text-xs text-muted-foreground" role="status">{oldLaptops.ready ? 'Say which laptop comes back first' : 'Looking up their laptops…'}</span>}
          <button type="button" onClick={onClose} className="tp-focus-ring px-3.5 py-2 text-sm font-medium rounded-lg text-muted-foreground hover:bg-muted">Cancel</button>
          {step === 'what' && (
            <button type="button" disabled={!selected} onClick={() => selected && pickCategory(selected)}
              className="tp-focus-ring inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-primary text-primary-foreground hover:bg-blue-700 disabled:opacity-50">
              Next <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          {step === 'hardware' && (
            <button type="button" disabled={!hardwareReady || returnOpen} onClick={() => setStep('details')}
              className="tp-focus-ring inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-primary text-primary-foreground hover:bg-blue-700 disabled:opacity-50">
              Next <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          {step === 'details' && (
            <button type="submit" disabled={!canSend}
              className="tp-focus-ring inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-primary text-primary-foreground hover:bg-blue-700 disabled:opacity-50">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}
              {busy ? (files.length ? 'Uploading & sending…' : 'Sending…') : 'Send approval request'}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

/**
 * One hardware item (29 Sep 2026): a folding card. Open: the source tiles and
 * either the device finder or a full editor (paste a list or an Excel range).
 * Folded: a one-line summary. The finder stays mounted once opened, so folding
 * and unfolding slide smoothly and never reload the devices.
 */
function HardwareItem({ index, item, count, open, onToggle, onChange, onRemove, onDevicePicked, recipient, deviceCount, onLoaded, excludeIds }) {
  const [mounted, setMounted] = useState(open);
  // A lone item needs no heading until it has been folded once; tied to that and
  // not to "finished", so the editor never moves while someone types.
  const [folded, setFolded] = useState(!open);
  useEffect(() => { if (open) setMounted(true); else setFolded(true); }, [open]);
  const plain = count === 1 && open && !folded;
  const done = itemDone(item);
  const summary = item.source === 'assetron'
    ? (item.device ? `${assetTitle(item.device)}${item.device.serialNumber ? ` · S/N ${item.device.serialNumber}` : ''}` : 'Reserve from Assetron: pick a device')
    : item.source === 'manual'
      ? (item.text.trim() ? item.text.trim().split(NL)[0] : 'Manual entry: describe the hardware')
      : 'Choose where it comes from';
  const bodyId = `${item.key}-body`;
  return (
    <div className={`tp-enter ${plain ? '' : `rounded-lg border bg-card ${open ? 'border-primary/40' : 'border-border'}`}`} data-testid="hardware-item">
      <div className={`items-center gap-2 px-3 py-2 ${plain ? 'hidden' : 'flex'}`}>
        <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={bodyId} className="tp-focus-ring flex min-w-0 flex-1 items-center gap-2 rounded text-left">
          <span className={`inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full text-[10px] font-semibold ${done ? 'bg-primary text-primary-foreground' : 'border border-input text-muted-foreground'}`}>
            {done ? <Check className="h-3 w-3" aria-hidden="true" /> : index + 1}
          </span>
          {count > 1 && <span className="flex-shrink-0 text-xs text-muted-foreground">Item {index + 1}</span>}
          <span className={`min-w-0 flex-1 truncate text-sm ${done ? 'text-foreground' : 'text-muted-foreground'}`}>{summary}</span>
          <ChevronDown className={`h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
        {onRemove && (
          <button type="button" onClick={onRemove} aria-label={`Remove item ${index + 1}`} title="Remove this item"
            className="tp-focus-ring inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full border border-input text-muted-foreground transition-colors hover:border-red-300 hover:text-red-600 dark:hover:text-red-300">
            <Minus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      <div id={bodyId} className={`tp-collapse ${plain ? '-m-1' : ''}`} data-open={open ? 'true' : 'false'}>
        <div>
          {mounted && (
            <div className={plain ? 'space-y-3 p-1' : 'space-y-3 border-t border-border/70 px-3 pb-3 pt-2.5'}>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[3fr_2fr]" role="radiogroup" aria-label={`Item ${index + 1} source`}>
                <SourceTile main inviting={!item.source}
                  on={item.source === 'assetron'} onPick={() => onChange({ source: 'assetron' })} Icon={Laptop}
                  title="Reserve from Assetron"
                  hint={deviceCount === null ? 'Pick the laptop from stock. It is held until the approval is decided.' : `${deviceCount} new device${deviceCount === 1 ? '' : 's'} in stock · held until the approval is decided`}
                />
                <SourceTile
                  on={item.source === 'manual'} onPick={() => onChange({ source: 'manual', device: null })} Icon={PencilLine}
                  title="Manual entry" warning="Only if it isn’t in Assetron"
                />
              </div>
              {item.source === 'assetron' && (
                <LaptopPicker hideRecipient recipient={recipient} onRecipient={() => {}} value={item.device}
                  onChange={(d) => { onChange({ device: d }); if (d) onDevicePicked?.(); }}
                  onLoaded={onLoaded} excludeIds={excludeIds} />
              )}
              {item.source === 'manual' && (
                <p className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-200" data-testid="manual-warning">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                  <span>Nothing is reserved for a manual entry. Use it for docks, monitors and the like; if the laptop is in Assetron’s stock, reserve it there instead.</span>
                </p>
              )}
              {item.source === 'manual' && (
                <RichTextEditor
                  value={item.html}
                  onChange={({ html, text }) => onChange({ html, text })}
                  placeholder="What is needed? e.g. “USB-C dock and two 27-inch monitors for the Calgary desk” — or paste the list from Excel."
                  ariaLabel={`Hardware item ${index + 1}`}
                  minHeight={90}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Hardware source choice (22 Dec 2026): Assetron is the main way (`main`: wider
 * and tinted before anything is chosen); manual entry carries its warning.
 */
function SourceTile({ on, onPick, Icon, title, hint = null, warning = null, main = false, inviting = false }) {
  return (
    <button
      type="button" role="radio" aria-checked={on} onClick={onPick}
      className={`tp-focus-ring flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-[border-color,background-color,box-shadow] duration-200 ${on ? 'border-primary bg-primary/5 ring-2 ring-primary/20' : inviting ? 'border-primary bg-primary/5 hover:bg-primary/10' : 'border-border bg-card hover:bg-muted/50'}`}
    >
      <span className={`h-3.5 w-3.5 flex-shrink-0 rounded-full border ${on ? 'border-primary bg-primary shadow-[inset_0_0_0_3px_hsl(var(--card))]' : inviting ? 'border-primary bg-card' : 'border-input'}`} aria-hidden="true" />
      <span className="min-w-0">
        <span className={`flex items-center gap-1.5 text-sm ${main ? 'font-semibold text-foreground' : 'font-medium text-foreground/85'}`}>
          <Icon className={`h-3.5 w-3.5 flex-shrink-0 ${main ? 'text-primary' : 'text-muted-foreground'}`} aria-hidden="true" />{title}
        </span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
        {warning && <span className="flex items-center gap-1 text-xs text-amber-800 dark:text-amber-200"><AlertTriangle className="h-3 w-3 flex-shrink-0" aria-hidden="true" />{warning}</span>}
      </span>
    </button>
  );
}

/** One line of the request's panel: what it is on the left, the answer on the right. */
function FactRow({ label, tone = '', children }) {
  return (
    <div className={`flex flex-col gap-x-3 px-3 py-2 first:rounded-t-lg last:rounded-b-lg sm:flex-row ${tone}`}>
      <dt className="w-20 flex-shrink-0 text-xs leading-5 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  );
}

const tierChain = (c) => (Array.isArray(c.tiers) && c.tiers.length ? c.tiers : [{ name: 'Tier 1', managerEmails: c.managerEmails || [] }]);

/** Step 1 (B1): every category as a compact card, two per row; search + arrow keys. */
function CategoryGrid({ categories, value, onPick, person }) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter((c) => `${c.name} ${c.description || ''}`.toLowerCase().includes(q));
  }, [categories, query]);
  useEffect(() => { setCursor(0); }, [query]);

  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-2">What needs approval?</p>
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground/75" aria-hidden="true" />
        <input
          role="combobox" aria-expanded="true" aria-controls="approval-category-list" aria-autocomplete="list" aria-label="Approval category"
          autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); setCursor((c) => Math.min(filtered.length - 1, c + (e.key === 'ArrowDown' ? 2 : 1))); }
            else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); setCursor((c) => Math.max(0, c - (e.key === 'ArrowUp' ? 2 : 1))); }
            else if (e.key === 'Enter') { e.preventDefault(); if (filtered[cursor]) onPick(filtered[cursor]); }
          }}
          placeholder={`Search ${categories.length} categor${categories.length === 1 ? 'y' : 'ies'}…`}
          className="tp-focus-ring w-full text-sm bg-card border border-input rounded-xl pl-9 pr-3 py-2 placeholder:text-muted-foreground/75"
        />
      </div>
      {filtered.length === 0 && <p className="px-3 py-6 text-sm text-muted-foreground/75 text-center">No categories match “{query}”.</p>}
      <ul id="approval-category-list" role="listbox" aria-label="Approval categories" className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {filtered.map((c, i) => {
          const tiers = tierChain(c);
          const t1 = (tiers[0]?.managerEmails || []).map(person);
          const on = value?.id === c.id;
          return (
            <li key={c.id}>
              <button
                type="button" role="option" aria-selected={i === cursor || on}
                onMouseEnter={() => setCursor(i)} onClick={() => onPick(c)}
                className={`tp-focus-ring h-full w-full text-left rounded-xl border px-3 py-2.5 ${on ? 'border-primary bg-primary/5 ring-2 ring-primary/20' : i === cursor ? 'border-blue-300 dark:border-blue-500/40 bg-blue-50/60 dark:bg-blue-500/10' : 'border-border hover:bg-muted/50'}`}
              >
                <span className="flex items-start gap-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-sm font-semibold text-foreground">{c.name}</span>
                      {c.gatesHardware && <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary"><Laptop className="h-3 w-3" aria-hidden="true" />Hardware</span>}
                      {c.hasAmount && <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"><BadgeDollarSign className="h-3 w-3" aria-hidden="true" />Amount</span>}
                    </span>
                    {c.description && <span className="mt-0.5 block text-xs text-muted-foreground line-clamp-1" title={c.description}>{c.description}</span>}
                    <TierChain tiers={tiers} person={person} className="mt-1" compact />
                  </span>
                  <span className="flex -space-x-2 flex-shrink-0 mt-0.5" title={`${t1.length} approver${t1.length === 1 ? '' : 's'}`}>
                    {t1.slice(0, 3).map((m) => (
                      <span key={m.email} className="ring-2 ring-card rounded-full"><PersonAvatar name={m.name} photoUrl={m.photoUrl} size="h-6 w-6" textSize="text-[9px]" /></span>
                    ))}
                    {t1.length > 3 && <span className="h-6 w-6 rounded-full bg-muted border-2 border-card text-[9px] font-semibold text-muted-foreground flex items-center justify-center">+{t1.length - 3}</span>}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Steps 2–3: the chosen category, compact, with "Change" back to step 1. */
function ChosenCategory({ category, tiers, person, onChange, bare = false }) {
  if (bare) {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-medium text-foreground">{category.name}</span>
        <span className="text-muted-foreground">· goes to</span>
        <TierRows tiers={tiers} person={person} />
        <button type="button" onClick={onChange} className="tp-focus-ring text-xs font-medium text-primary hover:underline">Change</button>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-border bg-muted/40 px-3 py-2">
      <div className="flex items-start gap-2.5">
        <span className="h-5 w-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center flex-shrink-0 mt-0.5"><Check className="w-3 h-3" aria-hidden="true" /></span>
        <div className="min-w-0 flex-1">
          <span className="text-sm font-semibold text-foreground">{category.name}</span>
          <TierRows tiers={tiers} person={person} className="mt-1" />
        </div>
        <button type="button" onClick={onChange} className="tp-focus-ring text-xs font-semibold text-primary hover:underline flex-shrink-0">Change</button>
      </div>
    </div>
  );
}

function RouteReadout({ route, tiers, amountLabel, person }) {
  if (!route.length) return null;
  const last = route[route.length - 1];
  const finaliser = (last.managerEmails || []).map((e) => person(e).name).join(', ') || last.name;
  if (route.length === 1) {
    return (
      <span>
        <span className="font-semibold text-foreground">{amountLabel}</span> can be approved by <span className="font-semibold text-foreground">{finaliser}</span>
        {tiers.length > 1 && last.limit !== null && last.limit !== undefined ? ` (${last.name} limit ${formatMoney(last.limit)})` : ''}.
      </span>
    );
  }
  return (
    <span>
      <span className="font-semibold text-foreground">{amountLabel}</span> is over the {route[0].name} limit ({formatMoney(route[0].limit)}) — after{' '}
      {route.slice(0, -1).map((t, i) => (
        <span key={t.name}>{i > 0 ? ' and ' : ''}<span className="font-semibold text-foreground">{(t.managerEmails || []).map((e) => person(e).name).join(', ') || t.name}</span></span>
      ))}
      {' '}approve{route.length - 1 === 1 ? 's' : ''}, it goes on to <span className="font-semibold text-foreground">{finaliser}</span> ({last.name}) automatically.
    </span>
  );
}

/** Every tier as a row: chip, the people on it (avatar + name), and the limit. */
function TierRows({ tiers, person, className = '' }) {
  if (!tiers?.length) return null;
  return (
    <ol className={`space-y-1 ${className}`} aria-label="Approval tiers" data-testid="tier-rows">
      {tiers.map((t, i) => {
        const ppl = (t.managerEmails || []).map(person);
        return (
          <li key={t.name || i} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
            {(tiers.length > 1 || (t.name && t.name !== 'Tier 1')) && <span className="shrink-0 text-[11px] text-muted-foreground">{t.name || `Tier ${i + 1}`}</span>}
            {ppl.length === 0 && <span className="text-muted-foreground/70">no approver yet</span>}
            {ppl.map((m) => (
              <span key={m.email} className="inline-flex items-center gap-1.5 text-foreground/85">
                <PersonAvatar name={m.name} photoUrl={m.photoUrl} size="h-4 w-4" textSize="text-[7px]" />
                <span className="font-medium">{m.name}</span>
              </span>
            ))}
            {t.limit !== null && t.limit !== undefined && <span className="text-muted-foreground/70">· up to {formatMoney(t.limit)}</span>}
            {i < tiers.length - 1 && <ArrowRight className="h-3 w-3 text-muted-foreground/40" aria-hidden="true" />}
          </li>
        );
      })}
    </ol>
  );
}

function TierChain({ tiers, person, className = '', compact = false }) {
  if (!tiers?.length) return null;
  const names = (t) => (t.managerEmails || []).map((e) => person(e).name.split(' ')[0]).join(', ') || '—';
  return (
    <p className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground ${className}`}>
      {tiers.map((t, i) => (
        <span key={t.name || i} className="inline-flex items-center gap-1">
          {i > 0 && <ArrowRight className="w-3 h-3 text-muted-foreground/50" aria-hidden="true" />}
          <span className={compact ? '' : 'font-medium text-foreground/80'}>{names(t)}</span>
          {tiers.length > 1 && <span className="text-muted-foreground/60">({t.name}{t.limit !== null && t.limit !== undefined ? ` · up to ${formatMoney(t.limit)}` : ''})</span>}
        </span>
      ))}
    </p>
  );
}
