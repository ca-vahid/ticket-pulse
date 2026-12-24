import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ApprovalEventCard from '../components/tickets/ApprovalEventCard';
import ReplyAudienceWarning from '../components/tickets/ReplyAudienceWarning';
import { personalKeyNameOf } from '../components/apiKeys/personalKeyText';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ticketShortLink } from '../utils/ticketShortLink';
import {
  Image as ImageIcon, Reply, Activity, SlidersHorizontal, GitBranch, AlertCircle, AlertTriangle, ArrowLeft, ArrowRightLeft, Bell, BellRing, BadgeCheck, CheckCheck, CheckCircle2, Lightbulb, CheckSquare, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CircleMinus, Copy, CopyPlus, Download, ExternalLink, Eye, FileText, Flame, Forward, GitMerge, Hand, History, Inbox, Info, Loader2, Lock, Mail, MessageCircleQuestion, MessageSquare, MoreHorizontal, Paperclip, Pencil, Phone, Pin, Plus, RefreshCw, Scissors, Send, ShieldCheck, Smartphone, Smile, Sparkles, Stamp, StickyNote, Trash2, VolumeX, X, XCircle, PauseCircle, Play, Keyboard, UserPlus, UsersRound, RotateCcw,
} from 'lucide-react';
import ComposerShortcuts, { Keys, MOD } from '../components/tickets/composer/ComposerShortcuts';
import EmojiPicker from '../components/tickets/composer/EmojiPicker';
import useComposerAssist from '../components/tickets/composer/ComposerAssist';
import { forgetPhrases, ownPhrases, phrasesFor, rememberSentText } from '../utils/composerPhrases';
import { MAX_COMPOSER_FILES, droppedFilesMessage, failedFilesMessage, mergeComposerFiles } from '../utils/composerFiles';
import {
  forgetPastedPictures, highestPasteNumber, markerNames, missingPictures, pastedInBody, picturesSignature, restorePastedPictures,
  stashPastedPictures, sweepPastedPictures,
} from '../utils/pastedPictures';
// The new editor (early access) loads only for the people who switch it on.
const TiptapEditor = lazy(() => import('../components/tickets/composer/TiptapEditor'));
import QuoteSelection from '../components/tickets/composer/QuoteSelection';
import { Switch } from '../components/ui/switch';
import AttachmentPreviewModal from '../components/tickets/AttachmentPreviewModal';
import TicketTagEditor from '../components/tickets/TicketTagEditor';
import AlertOccurrenceStrip from '../components/tickets/AlertOccurrenceStrip';
import ApprovalTimeline from '../components/tickets/ApprovalTimeline';
import { AskedYouBanner } from '../components/approvals/WaitingForYourAnswer';
import { useApprovalsWaitingOnMe } from '../hooks/useApprovalsWaitingOnMe';
import ProposedReplyCard from '../components/tickets/ProposedReplyCard';
import { CustomFieldsCard, MacroMenu, TicketLinksCard } from '../components/tickets/TicketOpsCards';
import FancySelect from '../components/common/FancySelect';
import { fillGreetingPlaceholders, wrapWithGreeting } from '../utils/replyGreeting';
import { canDeleteNoteEntry } from '../utils/noteDeleteRules';
import FieldCardNote from '../components/tickets/FieldCardNote';
import PinnedIntakeCard from '../components/tickets/PinnedIntakeCard';
import PinnedNotesCard from '../components/tickets/PinnedNotesCard';
import ThreadSummaryCard from '../components/tickets/ThreadSummaryCard';
import RequestApprovalModal from '../components/tickets/RequestApprovalModal';
import ResolveReasonModal from '../components/tickets/ResolveReasonModal';
import { ticketNeedsResolutionReason, reasonLabel } from '../utils/resolutionReasons';
import { rememberTicket } from '../utils/recentSearches';
import { RichBody, SentSignature, IMG_REF_RE, cleanRefName, openingMessageHtml, openingRepeatsDescription, picturesShownInBody, hasTicketPictures } from '../components/tickets/InlineImageBody';
import { bareEmail, ccAddressesOf, forwardRecipientsOf, incomingAuthorRole, participantReplySubject, senderFirstName } from '../components/tickets/threadAuthorRole';
import ForwardAttachmentPicker from '../components/tickets/ForwardAttachmentPicker';
import { defaultForwardSelection, forwardAttachmentIds, groupForwardAttachments, includesInternal } from '../components/tickets/forwardAttachments';
import { replyBodyParts } from '../utils/quotedHistory';
import { entryMeta } from '../utils/threadEntryMeta';
import { mergeThreadRefetch, prependEarlierPage, earlierHint, scrollParentOf } from '../utils/threadPaging';
import { EntryMenu, InlineAnswers, OriginalEmailDialog } from '../components/tickets/InlineAnswers';
import { integrationIdentity, requesterIntegrationIdentity } from '../utils/integrationIdentity';
import { buildHistoryItems, countMachine } from '../utils/ticketHistory';
import { subcategoryFieldState } from '../utils/subcategoryField';
import TicketHistoryTimeline from '../components/tickets/TicketHistoryTimeline';
import { IntegrationAvatar } from '../components/tickets/IntegrationAvatar';
import AppHeader from '../components/AppHeader';
import MobileTabBar from '../components/nav/MobileTabBar';
import AiAssignModal from '../components/tickets/AiAssignModal';
import AssigneePicker from '../components/tickets/AssigneePicker';
import EscalationNote from '../components/tickets/EscalationNote';
import DueDateEditor from '../components/tickets/DueDateEditor';
import MobileAssignSheet from '../components/tickets/MobileAssignSheet';
import { familyConfirmText, needsFamilyConfirm, useFamilyParentConfirm } from '../components/tickets/FamilyParentConfirm';
import CcChips from '../components/tickets/CcChips';
import RecipientsLine, { seedReplyCc, ccSourceForReply } from '../components/tickets/RecipientsLine';
import FsSyncConfirm from '../components/tickets/FsSyncConfirm';
import RichTextEditor, { htmlToPlainText, isRichContent } from '../components/tickets/RichTextEditor';
import SolutionNoteModal from '../components/tickets/SolutionNoteModal';
import TurnIntoArticleButton, { TurnIntoArticleMenuItem, useCanManageKnowledge } from '../components/knowledge/TurnIntoArticleButton';
import ComposerSignatureStrip from '../components/tickets/ComposerSignatureStrip';
import StagedFileChip from '../components/tickets/StagedFileChip';
import ImageMarkupModal from '../components/tickets/ImageMarkupModal';
import TicketAiTab from '../components/tickets/TicketAiTab';
import AutoHelpRunCard from '../components/tickets/AutoHelpRunCard';
import TicketKnowledgeCard from '../components/tickets/TicketKnowledgeCard';
import SaveAsKnowledgePrompt from '../components/tickets/SaveAsKnowledgePrompt';
import AutofillRunCard from '../components/tickets/AutofillRunCard';
import TicketTasksTab from '../components/tickets/TicketTasksTab';
import TicketFamilyCard from '../components/tickets/TicketFamilyCard';
import LaptopReturnCard from '../components/tickets/LaptopReturnCard';
import LaptopReturnDialog from '../components/tickets/LaptopReturnDialog';
import { useLaptopReturn } from '../components/tickets/useLaptopReturn';
import TicketAttachmentsTab from '../components/tickets/TicketAttachmentsTab';
import { attachmentName, originalNameIfRenamed } from '../components/tickets/attachmentNames';
import PriorityReasonLine from '../components/tickets/PriorityReasonLine';
import GroupedBanner, { isGroupedCopy as isGroupedCopyOf } from '../components/tickets/GroupedBanner';
import MentionNotice from '../components/tickets/MentionNotice';
import {
  BrandArt, ExternalChip, SolutionMark, MirrorBadge, OriginChip, LinkedText, PersonAvatar, PriorityBadge, ProvenanceChip, SafeHtml, SlaTargetChip, StateChip, StatusBadge, StatusPill, TypeBadge, PRIORITY_LABELS, PRIORITY_STRIP_COLORS, formatBytes, formatPhone, isConversationEntry, phoneCopyValue, sourcePickerOptions, ticketCategoryLabels, timeAgo, freshserviceEnabledFrom, isAdoptedTicket, isImportedTicket,
} from '../components/tickets/ticketUi';
import FsProvenanceLine from '../components/tickets/FsProvenanceLine';
import ParkDialog, { ParkLine, ParkSuggestion, formatParkDate, formatWakeTime } from '../components/tickets/ParkControls';
import { celebrateClosed, useHolidayFrame } from '../holiday/holidayState';
import { useHolidayStill } from '../holiday/HolidaySky';
import { UrgentAckButton, UrgentClockSpoken, useUrgentClock } from '../components/tickets/UrgentClock';
import NewRequestSuggestionLine from '../components/tickets/NewRequestSuggestionLine';
import { FRESHSERVICE_DOMAIN } from '../components/tech-detail/constants';
import { readHideMachinePreference, writeHideMachinePreference } from '../components/tickets/activityKind';

// UUID for the composer's Idempotency-Key (Phase DR3). crypto.randomUUID is
// secure-context only; the fallback is plenty for a per-session nonce.
export function newIdempotencyKey() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch { /* fall through */ }
  return `tp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}
import { useWorkspaceRole } from '../components/nav/navDestinations';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { applyWidth, useLayoutWidth } from '../contexts/LayoutContext';
import { ticketsAPI, uiPreferencesAPI } from '../services/api';
import { useSSE } from '../hooks/useSSE';
import useIsPhone from '../hooks/useIsPhone';
import { useTicketPresence } from '../hooks/useTicketPresence';
import TicketViewers from '../components/tickets/TicketViewers';
import { forgetServerDraft, useServerDraft } from '../hooks/useServerDraft';
import { useTicketTypes } from '../hooks/useTicketTypes';
import MergeTicketsModal from '../components/tickets/MergeTicketsModal';
import SplitTicketModal from '../components/tickets/SplitTicketModal';
import { MERGE_FS_BLOCKED_REASON, MERGE_TERMINAL_BLOCKED_REASON, mergeSurvivorBlockedReason } from '../components/tickets/mergeRules';
import RelatedMergeButton from '../components/tickets/RelatedMergeButton';
import EditTicketModal from '../components/tickets/EditTicketModal';
import { groupMoveFor } from '../components/tickets/assigneeGroupMove';
import FsDeleteDialog from '../components/tickets/FsDeleteDialog';
import TeamForwardDialog from '../components/tickets/TeamForwardDialog';
import HandOverDialog from '../components/tickets/HandOverDialog';
import HandOverEventCard, { isHandOverEntry } from '../components/tickets/HandOverEventCard';
import HandBackMarker from '../components/tickets/HandBackMarker';
import { handOverHidesOtherTeams, handedOverByName, handedOverLabel, pickerHandOverTeamsFrom, ticketMayHandOver } from '../utils/handOver';
import { mayAssignToMe } from '../utils/assignToMe';
import { FOLD_ORDER, FOLD_ORDER_CLOSED, useActionFold } from '../hooks/useActionFold';
import HeaderChipsText from '../components/tickets/HeaderChipsText';
import MeasureCopy from '../components/tickets/MeasureCopy';
import { MacroPreviewDialog, MacroSubmenu } from '../components/tickets/MacroMenu';
import HandedOverAssignee from '../components/tickets/HandedOverAssignee';
import TypingDots from '../components/tickets/TypingDots';
import { baseStatusOf, fsBornStatusNames, isTerminalStatus, statusDefsFromMeta, statusDotClass, statusToneFromDefs } from '../components/tickets/statusDefs';
import { looksLikeRealHtml } from '../utils/htmlContent';
import { readTicketList } from '../utils/lastTicketList';
import { cityOf, departmentOf, ticketRequesterPlace, useDepartmentMap } from '../utils/requesterDepartment';
import { agoWords, viewerWhen, viewerWhenOnce } from '../utils/ticketDates';
import { TicketTimeProvider, makeTicketTime, ticketZones, useTicketTime } from '../components/tickets/TicketTime';
import { useViewerTime } from '../utils/viewerTimeZone';

// Canonical 4 — FS-born tickets keep this vocabulary (FreshService owns their
// fields; custom labels can't write back until 8c). TP-born tickets use the
// workspace status registry from meta.statuses (Phase 8b, see statusDefs.js).
// "Show in conversation" for a message older than the loaded pages loads at
// most this many pages of 50 to reach it (perf Phase 2D).
const JUMP_MAX_PAGES = 10;
const CONVERSATION_TABS = [
  { key: 'all', label: 'All' },
  { key: 'replies', label: 'Replies' },
  { key: 'notes', label: 'Notes' },
];
// Fields watched for changes made by OTHER users while this page is open.
const LIVE_FIELDS = {
  status: 'Status',
  priority: 'Priority',
  assignedTechId: 'Assignee',
  ticketType: 'Type',
  internalCategoryId: 'Category',
  internalSubcategoryId: 'Subcategory',
  groupId: 'Group',
  subject: 'Subject',
};
// History timeline: icon + tone per activity type.

// FS activity-feed lines we surface as History rows (RO-2): "Dominic Bautista
// set Status as Closed" → "Closed by Dominic Bautista in FreshService".
const FS_EVENT_PATTERNS = {
  status_event: /set Status as (.+?)\s*$/i,
  assignment_event: /set Agent as (.+?)\s*$/i,
  group_event: /set Group as (.+?)(?:\s*,\s*set\s+.*|\s+and\s+set\s+.*)?\s*$/i,
};
export function describeFsEvent(entry) {
  const text = String(entry?.content || entry?.bodyText || '').trim();
  const pattern = FS_EVENT_PATTERNS[entry?.eventType];
  if (!pattern) return null;
  const m = pattern.exec(text);
  if (!m) return null;
  const value = m[1].trim();
  if (entry.eventType === 'status_event') return { kind: 'status', value, verb: value };
  if (entry.eventType === 'assignment_event') {
    return { kind: 'assignment', value, verb: /^none$/i.test(value) ? 'Unassigned' : `Assigned to ${value}` };
  }
  return { kind: 'group', value, verb: /^none$/i.test(value) ? 'Group cleared' : `Group set to ${value}` };
}

// Known-tag detector (QA 08-06 #5): plain text carrying angle-bracket tokens
// like <Processed> renders via the pre-wrap branch with the tokens intact.
function looksLikeHtml(s) {
  return looksLikeRealHtml(s);
}

function Body({ html, text, className = '' }) {
  if (html && looksLikeHtml(html)) return <SafeHtml html={html} className={className} />;
  const value = text || html || '';
  return <LinkedText text={value} className={`text-sm text-foreground/85 ${className}`} />;
}

// QA 10-06 #4: a visible one-click copy beside the requester's e-mail and
// phone numbers (the e-mail was click-to-copy with nothing saying so).
function CopyValueButton({ value, label, onCopy }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={() => { onCopy(value); setCopied(true); }}
      aria-label={`Copy ${label}`}
      title={copied ? 'Copied' : `Copy ${label}`}
      data-testid={`copy-${label.replace(/\s+/g, '-')}`}
      className={`tp-focus-ring flex-shrink-0 rounded p-0.5 transition-colors ${copied ? 'text-emerald-600 dark:text-emerald-300' : 'text-muted-foreground/60 hover:bg-muted hover:text-foreground'}`}
    >
      {copied ? <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
    </button>
  );
}

/**
 * Approval-lifecycle thread entries (written by the approval service as system
 * notes) get their own compact, color-coded event style so approved / rejected /
 * needs-info reads at a glance — distinct from ordinary internal notes.
 */
const APPROVAL_EVENT_STYLES = {
  approved: { Icon: CheckCircle2, wrap: 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/30', accent: 'bg-emerald-500', text: 'text-emerald-800 dark:text-emerald-200', chip: 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-200 border-emerald-200 dark:border-emerald-500/30' },
  closed: { Icon: CircleMinus, wrap: 'bg-sky-50 dark:bg-sky-500/15 border-sky-200 dark:border-sky-500/30', accent: 'bg-sky-500', text: 'text-sky-800 dark:text-sky-200', chip: 'bg-sky-100 dark:bg-sky-500/20 text-sky-700 dark:text-sky-200 border-sky-200 dark:border-sky-500/30' },
  rejected: { Icon: XCircle, wrap: 'bg-red-50 dark:bg-red-500/15 border-red-200 dark:border-red-500/30', accent: 'bg-red-500', text: 'text-red-800 dark:text-red-200', chip: 'bg-red-100 dark:bg-red-500/20 text-red-700 dark:text-red-200 border-red-200 dark:border-red-500/30' },
  clarification: { Icon: MessageCircleQuestion, wrap: 'bg-violet-50 dark:bg-violet-500/15 border-violet-200 dark:border-violet-500/30', accent: 'bg-violet-500', text: 'text-violet-800 dark:text-violet-200', chip: 'bg-violet-100 dark:bg-violet-500/20 text-violet-700 dark:text-violet-200 border-violet-200 dark:border-violet-500/30' },
  // The request itself (what the agent asked for) — blue like the request button.
  requested: { Icon: Stamp, wrap: 'bg-blue-50 dark:bg-blue-500/15 border-blue-200 dark:border-blue-500/30', accent: 'bg-blue-500', text: 'text-blue-800 dark:text-blue-200', chip: 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-200 border-blue-200 dark:border-blue-500/30' },
};

export function approvalEventMeta(entry) {
  if (entry?.authorType !== 'system') return null;
  // Structured discriminator first: the approval service stamps
  // rawPayload.kind === 'approval_event' with an `event` name at write time
  // (custom-fields activation Phase 1). The body-text regexes below stay as
  // the legacy fallback for entries written before the discriminator existed.
  const meta = entryMeta(entry);
  if (meta.kind === 'approval_event') {
    const event = String(meta.event || '').toLowerCase();
    const changed = meta.changed === true || event.includes('changed');
    if (event === 'closed') return { label: 'Closed', ...APPROVAL_EVENT_STYLES.closed };
    if (event.includes('reject')) return { label: changed ? 'Not approved (changed)' : 'Not approved', ...APPROVAL_EVENT_STYLES.rejected };
    if (event.includes('clarif') || event.includes('info')) return { label: 'Clarification requested', ...APPROVAL_EVENT_STYLES.clarification };
    if (event.includes('approv')) return { label: changed ? 'Approved (changed)' : 'Approved', ...APPROVAL_EVENT_STYLES.approved };
    if (event === 'requested' || event === 'auto_start') return { label: event === 'auto_start' ? 'Started' : 'Requested', ...APPROVAL_EVENT_STYLES.requested };
    // Unknown event name — fall through to the text heuristics.
  }
  const t = String(entry.bodyText || entry.content || '');
  if (/^Approval (CHANGED to )?APPROVED/i.test(t)) return { label: /CHANGED/i.test(t) ? 'Approved (changed)' : 'Approved', ...APPROVAL_EVENT_STYLES.approved };
  if (/^Approval CLOSED/i.test(t)) return { label: 'Closed', ...APPROVAL_EVENT_STYLES.closed };
  if (/^Approval (CHANGED to )?(REJECTED|NOT APPROVED)/i.test(t)) return { label: /CHANGED/i.test(t) ? 'Not approved (changed)' : 'Not approved', ...APPROVAL_EVENT_STYLES.rejected };
  if (/^Clarification requested/i.test(t)) return { label: 'Clarification requested', ...APPROVAL_EVENT_STYLES.clarification };
  if (/^Approval requested/i.test(t)) return { label: 'Requested', ...APPROVAL_EVENT_STYLES.requested };
  return null;
}

// QA 07-06 #8: descriptions render fully by default — only genuinely long ones
// (taller than ~2 screens of content) collapse to a generous preview. Measured
// on the rendered height, not character count, so image-heavy or formatted
// emails aren't clipped mid-read.
const BODY_CLAMP_AT_PX = 1200; // collapse only when taller than this
const BODY_PREVIEW_PX = 800; // collapsed preview height

function CollapsibleBody({ html, text, ticketId = null, inlineImages = null, onImageRef = null }) {
  // QA 10-13 #1: a description that names pictures ("[Image: file]") shows them where they were.
  // Any other description renders exactly as before.
  const hasPictureRefs = Boolean(ticketId) && (((inlineImages || []).length > 0 && new RegExp(IMG_REF_RE.source).test(`${html || ''}${text || ''}`))
    // Pictures copied from FreshService (data-tp-picture) are filled by RichBody (2 Dec 2026).
    || hasTicketPictures(html));
  const bodyRef = useRef(null);
  const userToggled = useRef(false);
  const [collapsed, setCollapsed] = useState(false);
  const [isLong, setIsLong] = useState(false);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return undefined;
    const measure = () => {
      if (el.scrollHeight > BODY_CLAMP_AT_PX) {
        setIsLong(true);
        if (!userToggled.current) setCollapsed(true);
      }
    };
    measure();
    // Late image loads can push a "short" description past the threshold.
    el.addEventListener('load', measure, true);
    return () => el.removeEventListener('load', measure, true);
  }, [html, text]);

  return (
    <div>
      <div
        ref={bodyRef}
        className={collapsed ? 'overflow-hidden relative' : ''}
        style={collapsed ? { maxHeight: `${BODY_PREVIEW_PX}px` } : undefined}
      >
        {hasPictureRefs
          ? <RichBody html={html} text={text} ticketId={ticketId} inlineImages={inlineImages} onImageRef={onImageRef} />
          : <Body html={html} text={text} />}
        {collapsed && <div className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-card to-transparent" aria-hidden="true" />}
      </div>
      {isLong && (
        <button
          onClick={() => { userToggled.current = true; setCollapsed((v) => !v); }}
          className="tp-focus-ring mt-1.5 text-xs font-semibold text-blue-600 dark:text-blue-300 hover:underline rounded"
        >
          {collapsed ? 'Show more' : 'Show less'}
        </button>
      )}
    </div>
  );
}

// email -> Promise<dataUri|null>. Module-level so revisiting tickets (or the
// same participant on different tickets) never re-fetches within the session.
const participantPhotoCache = new Map();

const isImageAttachment = (a) =>
  /^image\//i.test(a?.contentType || a?.mimeType || '') ||
  /\.(png|jpe?g|gif|webp|bmp|svg|heic|avif)$/i.test(a?.fileName || '');

/**
 * QA 07-06 #9: images attached to the DESCRIPTION (ticket-level, not a reply)
 * surface as a thumbnail strip right under the description text instead of
 * hiding only in the attachments rail. Click → the existing preview lightbox.
 * The rail stays the canonical list of everything attached.
 */
function DescriptionImageStrip({ ticketId, images, onPreview, className = 'mt-3 pt-3 border-t border-border/60', ariaLabel = 'Images attached to the description', onPreviewList = null }) {
  const [urls, setUrls] = useState({}); // attachmentId → object URL
  useEffect(() => {
    if (!images.length) return undefined;
    let alive = true;
    const made = [];
    images.forEach((a) => {
      ticketsAPI.attachmentObjectUrl(ticketId, a.id)
        .then((res) => {
          if (!alive) { URL.revokeObjectURL(res.url); return; }
          made.push(res.url);
          setUrls((u) => ({ ...u, [a.id]: res.url }));
        })
        .catch(() => {});
    });
    return () => { alive = false; setTimeout(() => made.forEach((u) => URL.revokeObjectURL(u)), 300); };
  }, [ticketId, images]);

  if (!images.length) return null;
  return (
    <div className={`${className} flex flex-wrap gap-2`} aria-label={ariaLabel}>
      {images.map((a) => (
        <button
          key={a.id}
          type="button"
          onClick={() => (onPreviewList ? onPreviewList(a) : onPreview(a))}
          className="tp-focus-ring group relative rounded-lg overflow-hidden border border-border bg-muted/50 hover:border-blue-300 dark:hover:border-blue-500/40 transition-colors"
          title={`Preview ${a.fileName}`}
        >
          {urls[a.id]
            ? <img src={urls[a.id]} alt={a.fileName} loading="lazy" className="h-24 w-auto max-w-[220px] object-cover" />
            : (
              <span className="flex items-center justify-center h-24 w-32">
                <ImageIcon className="w-5 h-5 text-muted-foreground/50" aria-hidden="true" />
              </span>
            )}
          <span className="absolute inset-x-0 bottom-0 bg-slate-900/55 text-white text-[10px] px-1.5 py-0.5 truncate opacity-0 group-hover:opacity-100 transition-opacity">
            {a.fileName}
          </span>
        </button>
      ))}
    </div>
  );
}

function AttachmentChip({ attachment, onPreview }) {
  const isImage = isImageAttachment(attachment);
  // 4.4.08: the name people see; the original rides in the hover text.
  const name = attachmentName(attachment);
  const was = originalNameIfRenamed(attachment);
  return (
    <button
      onClick={onPreview}
      className="tp-focus-ring inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-border bg-card text-sm font-medium text-foreground/85 hover:border-blue-300 dark:hover:border-blue-500/40 hover:text-blue-700 dark:hover:text-blue-200 hover:bg-blue-50/40 dark:hover:bg-blue-500/10"
      title={`Preview ${name} (${formatBytes(attachment.sizeBytes)})${was ? `, was ${was}` : ''}`}
    >
      {isImage
        ? <ImageIcon className="w-4 h-4 flex-none text-muted-foreground/75" aria-hidden="true" />
        : <Paperclip className="w-4 h-4 flex-none text-muted-foreground/75" aria-hidden="true" />}
      <span className="truncate max-w-[260px]">{name}</span>
      <span className="text-xs text-muted-foreground/75">{formatBytes(attachment.sizeBytes)}</span>
    </button>
  );
}

/**
 * Chat-style message: requester messages sit LEFT with an indigo tint, agent
 * replies sit RIGHT with a blue tint (avatars + role + channel on both sides),
 * internal notes stay full-width amber so they can't be mistaken for either.
 */
/**
 * Forwarded / agent-filed intake metadata for a thread entry. Forwards ride
 * `rawPayload.forwarded` (kind 'forward'); an agent reply-all with the mailbox
 * in Cc rides `rawPayload.agentIntake` (kind 'agent_cc') on the agent's own
 * entry - normalised here so the chips read both the same way.
 */
/**
 * An agent's forward of the thread by e-mail (POST /tickets/:id/forward):
 * stored private (eventType 'forward', isPrivate true) because the requester
 * is not on it, and shown as a forward, never as an internal note.
 */
export function isOutboundForward(entry) {
  return entry?.eventType === 'forward';
}

export function forwardedMetaOf(entry) {
  const raw = entryMeta(entry);
  if (raw.forwarded && typeof raw.forwarded === 'object') return raw.forwarded;
  const ai = raw.agentIntake;
  if (ai && typeof ai === 'object' && ai.kind === 'agent_cc') {
    const requester = ai.requester && typeof ai.requester === 'object' ? ai.requester : (ai.requester ? { email: ai.requester } : null);
    return {
      kind: 'agent_cc',
      byName: entry.actorName || null,
      byEmail: entry.actorEmail || null,
      byTechnicianId: ai.technicianId ?? null,
      receivedAt: entry.occurredAt || entry.createdAt || null,
      originalFrom: requester,
      client: ai.client || null,
      parser: ai.parser || null,
      hasQuotedOriginal: Boolean(ai.hasQuotedOriginal),
    };
  }
  return null;
}

/**
 * QA 12-07 #1: what can be pinned — an internal note (written here, or synced
 * from FreshService as 'private_note'). The server applies the same rule.
 */
export function isPinnableNoteEntry(entry) {
  if (!entry || (entry.eventType !== 'note' && entry.eventType !== 'private_note')) return false;
  if (entry.isPrivate === true) return true;
  return (entry.isPrivate === null || entry.isPrivate === undefined) && entry.eventType === 'private_note';
}

/**
 * QA 12-07 #2: the agent who wrote the ticket for someone else, or null. The
 * header's created line says "by <name>" only then: when the requester wrote
 * it (mail, portal) the requester card already says who.
 */
export function ticketCreatedByOther(ticket) {
  const agent = ticket?.createdByAgent;
  if (!agent?.name) return null;
  const a = String(agent.email || '').trim().toLowerCase();
  const r = String(ticket?.requester?.email || '').trim().toLowerCase();
  if (a && r && a === r) return null;
  return agent.name;
}

export function ThreadEntry({ entry, attachments = [], ticketId = null, onPreview, onImageRef, photoFor, nameForEmail = null, onCopy, canDelete = false, onDelete, deleting = false, canEdit = false, onEdit, customFields = null, onEditField = null, onCopied = null, onFilterNavigate = undefined, onSplitFrom = null, openingHtml = null, openingImages = null, authorRole = null, onReplyToSender = null, pinned = false, onTogglePin = null }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The page's one time-zone rule (review round 1).
  const tt = useTicketTime();
  // QA 10-13 #3: the opening e-mail's entry held only a 255-character plain-text preview;
  // `openingHtml` is the description's formatted body for those older entries (display only).
  const shownHtml = entry.bodyHtml || openingHtml || null;
  const meta = entryMeta(entry);
  // QA 10-16: a requester's reply shows what they wrote; the earlier thread
  // their mail client quoted under it is one click away, never lost. Perf
  // Phase 2D: that whole e-mail is fetched on the click, not shipped in the thread.
  const [fetchedFullMail, setFetchedFullMail] = useState(null);
  const [loadingFullMail, setLoadingFullMail] = useState(false);
  const replyParts = useMemo(() => replyBodyParts(entry, shownHtml, fetchedFullMail), [entry, shownHtml, fetchedFullMail]);
  const [showFullMail, setShowFullMail] = useState(false);
  // What the fetch said when there was nothing to add, or it failed.
  const [fullMailNote, setFullMailNote] = useState(null);
  const toggleFullMail = async () => {
    if (showFullMail || replyParts.full || !replyParts.fullOnDemand) { setShowFullMail((v) => !v); return; }
    if (loadingFullMail || !ticketId) return;
    setLoadingFullMail(true);
    setFullMailNote(null);
    try {
      const res = await ticketsAPI.entryFullMail(ticketId, entry.id);
      const html = res?.data?.html || null;
      if (!html || html.trim() === String(shownHtml || '').trim()) {
        setFullMailNote({ tone: 'quiet', text: 'Nothing more in the original e-mail' });
      } else {
        setFetchedFullMail(html);
        setShowFullMail(true);
      }
    } catch (err) {
      const status = err?.status || err?.response?.status;
      setFullMailNote({ tone: 'error', text: status === 404 ? 'The original e-mail is no longer stored' : 'The full e-mail could not be loaded. Try again.' });
    } finally {
      setLoadingFullMail(false);
    }
  };
  // Inline answers (20 Nov 2026): the whole mail kept beside a reply opens from the "…" menu.
  const [originalOpen, setOriginalOpen] = useState(false);
  const hasOriginal = Boolean(ticketId && entry?.id && meta.hasOriginalEmail);
  const closeOriginal = useCallback(() => setOriginalOpen(false), []);
  // Stable lists: the thumbnail strip loads pictures per list identity.
  const allImageAttachments = useMemo(() => (ticketId ? attachments.filter(isImageAttachment) : []), [attachments, ticketId]);
  // QA 10-13 #2: a picture the message names ("[Image: file]") is shown where it was, small and
  // clickable, and is not repeated in the strip under the message. The opening e-mail's pictures
  // belong to the ticket, not to the entry, so they are handed in as `openingImages`.
  const inlineImages = useMemo(() => {
    if (!ticketId) return [];
    const candidates = entry.eventType === 'original_email' ? [...allImageAttachments, ...(openingImages || [])] : allImageAttachments;
    return picturesShownInBody(candidates, shownHtml, entry.bodyText || entry.content);
  }, [ticketId, allImageAttachments, openingImages, shownHtml, entry.eventType, entry.bodyText, entry.content]);
  const imageAttachments = useMemo(() => {
    const inBody = new Set(inlineImages.map((a) => a.id));
    // Signature logos are not repeated in the strip under a message (19 Oct 2026).
    return allImageAttachments.filter((a) => !inBody.has(a.id) && !a.recurring);
  }, [allImageAttachments, inlineImages]);
  const fileAttachments = useMemo(() => (ticketId ? attachments.filter((a) => !isImageAttachment(a)) : attachments), [attachments, ticketId]);
  const shownImageNames = useMemo(() => (ticketId ? new Set(imageAttachments.map((a) => String(a.fileName || '').trim().toLowerCase())) : null), [imageAttachments, ticketId]);
  // QA 11-24 #12: a picture named in THIS message opens THIS message's file.
  // Several messages often carry the same name (every Outlook mail has an
  // image001.png, every composer paste starts at pasted-image-1.png), and the
  // ticket-wide lookup by name opened the first one on the ticket.
  const openImageRef = useCallback((name, hit = null) => {
    if (hit) { onImageRef?.(name, hit); return; }
    const wanted = cleanRefName(name).toLowerCase();
    const own = (entry.eventType === 'original_email' ? [...attachments, ...(openingImages || [])] : attachments)
      .find((a) => String(a.fileName || '').trim().toLowerCase() === wanted);
    onImageRef?.(name, own || null);
  }, [onImageRef, attachments, openingImages, entry.eventType]);
  // Inline note editing (FR 08-07 #8): the pencil swaps the note body for the
  // small rich-text composer variant; Save PATCHes through the parent.
  const [editing, setEditing] = useState(false);
  const [editSeed, setEditSeed] = useState('');
  const [editDraft, setEditDraft] = useState({ html: '', text: '' });
  const [savingEdit, setSavingEdit] = useState(false);
  const startEdit = () => {
    const seed = entry.bodyHtml || entry.bodyText || entry.content || '';
    setEditSeed(seed);
    setEditDraft({ html: entry.bodyHtml || '', text: entry.bodyText || entry.content || '' });
    setEditing(true);
  };
  const saveEdit = async () => {
    const text = (editDraft.text || '').trim();
    if (!text || savingEdit) return;
    setSavingEdit(true);
    try {
      await onEdit?.(entry.id, { bodyHtml: editDraft.html || null, bodyText: text });
      setEditing(false);
    } catch { /* parent shows the toast; keep the draft open */ } finally {
      setSavingEdit(false);
    }
  };
  // A forward is private (the requester never sees it) but it is not a note:
  // it went out by e-mail to the people named on it. QA 11-16 #1: keyed on
  // isPrivate alone, every forward read "Internal note".
  const isForward = isOutboundForward(entry);
  // "Reply to <name>" (QA 11-24 #8): stored as a forward (private, the
  // requester is not on it) with `directReply` naming who it answered.
  const directReply = isForward && meta.directReply && typeof meta.directReply === 'object'
    ? meta.directReply : null;
  const forwardedFiles = isForward && Array.isArray(meta.forwardedAttachments) ? meta.forwardedAttachments : [];
  const isNote = !isForward && (entry.eventType === 'note' || entry.isPrivate === true);
  const body = entry.bodyText || entry.content || '';
  // Identity beats channel: an agent replying by email syncs from FS as
  // "incoming", but the server resolves the author against the roster and
  // stamps authorType 'agent' — those render agent-side, not as requester.
  const isAgentAuthor = entry.authorType === 'agent';
  const incoming = !isAgentAuthor && (entry.incoming === true || entry.authorType === 'requester');
  const outgoing = !isNote && !incoming;
  // QA 11-24 #7: who the sender is on this ticket. A forward recipient's
  // answer is not "From requester".
  const role = incoming && authorRole ? authorRole : null;
  const notRequester = Boolean(role && role.kind !== 'requester');
  const canReplyToSender = notRequester && typeof onReplyToSender === 'function' && Boolean(entry.actorEmail);
  const senderFirst = canReplyToSender ? senderFirstName(entry) : '';
  const viaEmail = entry.source === 'email_inbound' || Boolean(entry.emailMessageId)
    || (entry.incoming === true && isAgentAuthor);
  const apEvent = approvalEventMeta(entry);
  const teamMailbox = meta.teamMailbox?.address ? meta.teamMailbox : null;
  // Agent-forwarded / Cc'd intake (Phase FW): the entry is the ORIGINAL
  // sender's message, re-attributed; the forwarding agent rides rawPayload.
  const forwarded = forwardedMetaOf(entry);
  const forwardedBy = forwarded?.byName || forwarded?.byEmail || 'an agent';
  // A message copied in by a merge (18 Oct 2026) says which ticket it came from.
  const mergedFrom = meta.mergedFrom || null;
  const personalKeyName = personalKeyNameOf(entry);
  const forwardedTitle = forwarded
    ? [
      forwarded.kind === 'agent_cc' ? `Filed by ${forwardedBy} (Cc'd on the original email)` : `Forwarded by ${forwardedBy}`,
      forwarded.originalFrom?.email ? `Original sender: ${forwarded.originalFrom.name || ''} <${forwarded.originalFrom.email}>`.replace('  ', ' ') : null,
      forwarded.originalSubject ? `Original subject: ${forwarded.originalSubject}` : null,
      forwarded.receivedAt ? `Received by mailbox ${tt.when(forwarded.receivedAt)}` : null,
    ].filter(Boolean).join('\n')
    : '';

  // Workflow-written field cards (structured rawPayload discriminator — never
  // regex): a dedicated interactive card that keeps its timeline position.
  if (meta.kind === 'field_card') {
    return (
      <FieldCardNote
        entry={entry}
        currentValues={customFields}
        onEditField={onEditField}
        onCopied={onCopied}
        {...(onFilterNavigate ? { onFilterNavigate } : {})}
      />
    );
  }

  // Approval-lifecycle events read as their own compact, color-coded card so
  // approved / rejected / needs-info is obvious at a glance vs. ordinary notes.
  if (apEvent) return <ApprovalEventCard entry={entry} meta={apEvent} body={body} nameForEmail={nameForEmail} />;

  // DS hand-over (Nov 2026): one event card for the whole hand-over.
  if (isHandOverEntry(entry)) return <HandOverEventCard entry={entry} />;

  // TP-authored notes (assignment/system) get the brand mark, not "TP"
  // initials — keyed off authorType so renamed system actors still read as
  // "Ticket Pulse · Auto" (audit cleanup: never key off the actorName string).
  // Pipeline notes ("[Ticket Pulse] Assignment auto-assigned…") arrive with the
  // app as actorName but not always authorType=system — they wear the logo too
  // (16 Sep 2026: Vahid saw "TP" initials on them).
  const isTicketPulse = entry.authorType === 'system' || /^ticket pulse(\b|$)/i.test(String(entry.actorName || '').trim());
  // Integration voices (Simorgh / Rostam): their own avatar and name instead
  // of "S·" initials over "Simorgh · Tier 2 (Rostam)".
  const integration = isTicketPulse ? null : integrationIdentity(entry);
  const avatar = (
    <div className="flex-shrink-0 flex flex-col items-center gap-1 pt-0.5 w-12">
      {integration ? (
        <IntegrationAvatar identity={integration} size="h-10 w-10" />
      ) : isTicketPulse ? (
        <span className="h-10 w-10 rounded-full bg-gradient-to-br from-blue-50 dark:from-blue-500/15 to-indigo-100 dark:to-indigo-500/20 border border-blue-200 dark:border-blue-500/30 flex items-center justify-center shadow-subtle overflow-hidden" title="Ticket Pulse">
          <img src="/brand/logo-mark.png" alt="Ticket Pulse" className="h-full w-full object-contain p-0.5" />
        </span>
      ) : (
        <PersonAvatar name={entry.actorName} photoUrl={photoFor?.(entry)} size="h-10 w-10" textSize="text-xs" />
      )}
      <span
        data-testid="entry-role"
        className={`text-[9px] font-bold uppercase text-center leading-tight ${notRequester ? 'tracking-normal' : 'tracking-wide'} ${
          isTicketPulse ? 'text-blue-400' : isNote ? 'text-amber-500' : notRequester ? 'text-violet-500 dark:text-violet-300' : incoming ? 'text-indigo-400' : 'text-blue-400'
        }`}
      >
        {isTicketPulse ? 'Auto' : integration ? (integration.key === 'rostam' ? 'Tier 2' : 'Agent') : isNote ? 'Note' : incoming ? (role?.avatarLabel || 'Requester') : 'Agent'}
      </span>
    </div>
  );

  return (
    <li className={`flex gap-2.5 group ${outgoing ? 'flex-row-reverse' : ''}`}>
      {avatar}
      <div
        className={`min-w-0 rounded-2xl border p-4 shadow-subtle ${
          isNote
            ? 'flex-1 bg-amber-50/80 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30 rounded-tl-md'
            : isForward
              ? 'max-w-[92%] flex-1 bg-violet-50/60 dark:bg-violet-500/10 border-violet-200/70 dark:border-violet-500/30 rounded-tr-md'
              : incoming
                ? 'max-w-[92%] flex-1 bg-card border-indigo-200/70 dark:border-indigo-500/30 rounded-tl-md'
                : 'max-w-[92%] flex-1 bg-blue-50/60 dark:bg-blue-500/10 border-blue-200/70 dark:border-blue-500/30 rounded-tr-md'
        }`}
        data-entry-kind={isForward ? 'forward' : isNote ? 'note' : incoming ? 'incoming' : 'reply'}
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pb-2.5 mb-3 border-b border-foreground/10">
          {integration ? (
            <>
              <span className="text-sm font-bold text-foreground">{integration.name}</span>
              <span className="inline-flex items-center text-[10px] font-semibold text-teal-800 dark:text-teal-200 bg-teal-100 dark:bg-teal-500/20 border border-teal-200 dark:border-teal-500/30 rounded-full px-1.5 py-0.5" title={entry.actorName || ''}>
                {integration.subtitle}
              </span>
            </>
          ) : (
            <span className="text-sm font-bold text-foreground">{entry.actorName || (entry.isPrivate ? 'Ticket Pulse' : 'Unknown')}</span>
          )}
          {isNote && meta.partnerReply?.teamLabel ? (
            /* DS hand-over: another team's mail, filed as a note so it never reopened the ticket. */
            <span
              data-testid="partner-reply-label"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-200"
              title={`An e-mail from ${meta.partnerReply.teamLabel}, filed as an internal note. It did not reopen the ticket or send an acknowledgement.`}
            >
              <ArrowRightLeft className="w-3 h-3" aria-hidden="true" /> Reply from {meta.partnerReply.teamLabel}
              <Lock className="w-2.5 h-2.5 opacity-70" aria-label="Internal note" />
            </span>
          ) : isNote ? (
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 dark:text-amber-200 bg-amber-100 dark:bg-amber-500/20 border border-amber-200 dark:border-amber-500/30 rounded-full px-1.5 py-0.5">
              <Lock className="w-2.5 h-2.5" aria-hidden="true" /> Internal note
            </span>
          ) : isForward ? (
            <span
              data-testid={directReply ? 'direct-reply-badge' : undefined}
              className="inline-flex items-center gap-1 text-[10px] font-semibold text-violet-700 dark:text-violet-200 bg-violet-50 dark:bg-violet-500/15 border border-violet-200 dark:border-violet-500/30 rounded-full px-1.5 py-0.5"
              title={directReply
                ? `E-mailed to ${directReply.name || directReply.email} only. The requester was not included, and only your team sees this entry.`
                : 'E-mailed to the people named here. The requester was not included, and only your team sees this entry.'}
            >
              {directReply
                ? <><Reply className="w-2.5 h-2.5" aria-hidden="true" /> Reply to {directReply.name || directReply.email}</>
                : <><Forward className="w-2.5 h-2.5" aria-hidden="true" /> Forwarded</>}
              <Lock className="w-2.5 h-2.5 opacity-70" aria-label="Not visible to the requester" />
            </span>
          ) : (
            <span
              data-testid="entry-kind-badge"
              className={`inline-flex items-center gap-1 text-[10px] font-semibold rounded-full px-1.5 py-0.5 border ${
                notRequester ? 'text-violet-700 dark:text-violet-200 bg-violet-50 dark:bg-violet-500/15 border-violet-200 dark:border-violet-500/30'
                  : incoming ? 'text-indigo-700 dark:text-indigo-200 bg-indigo-50 dark:bg-indigo-500/15 border-indigo-200 dark:border-indigo-500/30' : 'text-blue-700 dark:text-blue-200 bg-blue-50 dark:bg-blue-500/15 border-blue-200 dark:border-blue-500/30'
              }`}
              title={notRequester ? `${entry.actorEmail || entry.actorName || 'This sender'} is not the requester of this ticket` : undefined}
            >
              <Mail className="w-2.5 h-2.5" aria-hidden="true" /> {incoming ? (role?.badge || 'From requester') : 'Reply to requester'}
            </span>
          )}
          {teamMailbox ? (
            /* 28 Nov 2026: the team mailbox's own reply, sent by a person in Outlook and filed here. */
            <span
              data-testid="team-mailbox-label"
              className="text-[10px] text-muted-foreground"
              title={`${teamMailbox.name && teamMailbox.name !== teamMailbox.address ? `${teamMailbox.name}, ` : ''}${teamMailbox.address}. Sent in Outlook and already delivered; Ticket Pulse sent nothing again.`}
            >
              {teamMailbox.writer?.email ? `Sent by ${teamMailbox.writer.name || teamMailbox.writer.email} from ` : 'Sent from '}
              {teamMailbox.name || teamMailbox.address} in Outlook{teamMailbox.notToRequester ? ', not to the requester' : ''}
            </span>
          ) : viaEmail && <span className="text-[10px] text-muted-foreground/75">via email</span>}
          {mergedFrom && (
            <Link
              to={`/tickets/${mergedFrom.ticketId}`}
              data-testid="merged-from-chip"
              className="tp-focus-ring inline-flex items-center gap-1 text-[10px] font-semibold text-violet-800 dark:text-violet-100 bg-violet-100 dark:bg-violet-500/25 border border-violet-300 dark:border-violet-400/40 rounded-full px-1.5 py-0.5 hover:underline"
              title={`Copied from ${mergedFrom.ref}${mergedFrom.subject ? ` "${mergedFrom.subject}"` : ''} when it was merged into this ticket${mergedFrom.part === 'opening_email' ? ' (its opening e-mail)' : ''}`}
            >
              <GitMerge className="w-2.5 h-2.5" aria-hidden="true" />
              Merged from {mergedFrom.ref}{mergedFrom.part === 'opening_email' ? ' · opening e-mail' : ''}
            </Link>
          )}
          {forwarded && (
            <span
              data-testid="forwarded-intake-chip"
              className="inline-flex items-center gap-1 text-[10px] font-semibold text-violet-800 dark:text-violet-100 bg-violet-100 dark:bg-violet-500/25 border border-violet-300 dark:border-violet-400/40 rounded-full px-1.5 py-0.5"
              title={forwardedTitle}
            >
              <Inbox className="w-2.5 h-2.5" aria-hidden="true" />
              {forwarded.kind === 'agent_cc' ? `Filed by ${forwardedBy} (Cc)` : `Forwarded by ${forwardedBy}`}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1">
            {canReplyToSender && (
              /* QA 11-24 #8: answer this person directly; the requester is not on it. */
              <button
                type="button"
                onClick={() => onReplyToSender(entry)}
                data-testid="reply-to-sender"
                title={`Reply to ${entry.actorName || entry.actorEmail} only (${bareEmail(entry.actorEmail)}). The requester is not included.`}
                className="tp-focus-ring inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/10"
              >
                <Reply className="w-3 h-3" aria-hidden="true" />
                Reply to {senderFirst}
              </button>
            )}
            {canEdit && isNote && entry.authorType !== 'system' && !editing && (
              <button
                onClick={startEdit}
                aria-label="Edit note"
                title="Edit note"
                className="tp-focus-ring p-1 rounded text-muted-foreground/50 hover:text-amber-700 dark:hover:text-amber-200 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
              >
                <Pencil className="w-3 h-3" aria-hidden="true" />
              </button>
            )}
            {canDelete && isNote && entry.authorType !== 'system' && (
              confirmDelete ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 dark:text-red-200">
                  Delete?
                  <button
                    onClick={() => { setConfirmDelete(false); onDelete?.(entry.id); }}
                    disabled={deleting}
                    className="tp-focus-ring px-1.5 py-0.5 rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-60"
                  >
                    {deleting ? 'Deleting…' : 'Yes'}
                  </button>
                  <button
                    onClick={() => setConfirmDelete(false)}
                    className="tp-focus-ring px-1.5 py-0.5 rounded text-muted-foreground hover:bg-muted"
                  >
                    No
                  </button>
                </span>
              ) : (
                <button
                  onClick={() => setConfirmDelete(true)}
                  aria-label="Delete note"
                  title="Delete note"
                  className="tp-focus-ring p-1 rounded text-muted-foreground/50 hover:text-red-600 dark:hover:text-red-300 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                >
                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                </button>
              )
            )}
            {typeof onSplitFrom === 'function' && entry?.id && (
              /* QA 09-18 #6: FreshService's split-from-a-note — this message and
                 everything after it become a new ticket. */
              <button
                onClick={() => onSplitFrom(entry.id)}
                aria-label="Split into a new ticket from here"
                title="Split into a new ticket from this message onward"
                data-testid="split-from-here"
                className="tp-focus-ring p-1 rounded text-muted-foreground/50 hover:text-violet-700 dark:hover:text-violet-300 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
              >
                <Scissors className="w-3 h-3" aria-hidden="true" />
              </button>
            )}
            <button
              onClick={() => onCopy?.(body)}
              aria-label="Copy message text"
              title="Copy message text"
              className="tp-focus-ring p-1 rounded text-muted-foreground/50 hover:text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
            >
              <Copy className="w-3 h-3" aria-hidden="true" />
            </button>
            {pinned && isNote && (
              <span role="img" aria-label="Pinned to the top" className="inline-flex text-amber-600 dark:text-amber-300" title="Pinned to the top of the ticket" data-testid="entry-pinned-mark">
                <Pin className="w-3 h-3" aria-hidden="true" />
              </span>
            )}
            <EntryMenu
              items={[
                ...(hasOriginal ? [{ key: 'original', label: 'View the original e-mail', onSelect: () => setOriginalOpen(true) }] : []),
                // QA 12-07 #1: internal notes only, when the workspace allows pins.
                ...(typeof onTogglePin === 'function' && isNote && isPinnableNoteEntry(entry)
                  ? [{ key: 'pin', label: pinned ? 'Unpin' : 'Pin to top', onSelect: () => onTogglePin(entry.id, !pinned) }]
                  : []),
              ]}
            />
            {entry.editedAt && (
              <span
                className="inline-flex items-center text-[10px] font-medium text-muted-foreground/75 bg-muted/80 border border-border rounded-full px-1.5 py-0.5 whitespace-nowrap"
                title={`Edited ${entry.editedBy ? `by ${entry.editedBy} · ` : ''}${tt.title(entry.editedAt)}`}
              >
                edited {tt.dayTime(entry.editedAt)} · {tt.ago(entry.editedAt)}
              </span>
            )}
            <span className="flex flex-col items-end">
              <span
                className="text-xs text-muted-foreground/75 whitespace-nowrap"
                data-testid="entry-time"
                title={forwarded?.originalDate
                  ? `Original message date · received by mailbox ${tt.when(forwarded.receivedAt || entry.occurredAt)} · ${tt.title(forwarded.receivedAt || entry.occurredAt)}`
                  : tt.title(entry.occurredAt)}
              >
                {tt.dayTime(forwarded?.originalDate || entry.occurredAt)}
                {' · '}{tt.ago(forwarded?.originalDate || entry.occurredAt)}
              </span>
              {/* Personal API keys (4.4.05): how a 2 am reply arrived. */}
              {personalKeyName && (
                <span
                  data-testid="sent-with-api-key"
                  className="text-[11px] text-muted-foreground/75"
                  title="Sent through this person's own API key. It acts as them, with their signature."
                >
                  Sent with API key &ldquo;{personalKeyName}&rdquo;
                </span>
              )}
            </span>
          </span>
        </div>
        {/* Per-message recipients (QA 08-05 #3): rawPayload carries the FS
            conversation shape for every origin. Cc always earns the line;
            To only for forwards (elsewhere it's just the requester). */}
        <RecipientsLine
          to={entry.eventType === 'forward' ? meta.to_emails : null}
          cc={meta.cc_emails}
          compact
          ticketId={ticketId}
          className="-mt-1 mb-2.5"
        />
        {editing ? (
          <div>
            <RichTextEditor
              value={editSeed}
              onChange={({ html, text }) => setEditDraft({ html, text })}
              onSubmit={saveEdit}
              minHeight={110}
              placeholder="Edit this note… (Ctrl+Enter to save)"
              ariaLabel="Edit note body"
              className="bg-card border-amber-300 dark:border-amber-500/40"
            />
            <div className="mt-2 flex items-center justify-end gap-1.5">
              <button
                onClick={() => setEditing(false)}
                disabled={savingEdit}
                className="tp-focus-ring px-2.5 py-1 rounded-lg text-xs font-semibold text-muted-foreground hover:bg-muted disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                onClick={saveEdit}
                disabled={savingEdit || !(editDraft.text || '').trim()}
                className="tp-focus-ring px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50"
              >
                {savingEdit ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Inline answers (20 Nov 2026): what the requester typed inside the quote of our
                message, rendered inside the reply's own e-mail well, under its text. */}
            <RichBody
              html={showFullMail && replyParts.full ? replyParts.full : replyParts.fresh}
              text={body}
              onImageRef={openImageRef}
              shownImages={shownImageNames}
              ticketId={ticketId}
              inlineImages={inlineImages}
              after={incoming && Array.isArray(meta.inlineAnswers) && meta.inlineAnswers.length
                ? <InlineAnswers answers={meta.inlineAnswers} />
                : null}
            />
            {fullMailNote?.tone === 'quiet' ? (
              <p className="mt-1 text-xs text-muted-foreground" data-testid="full-mail-note">{fullMailNote.text}</p>
            ) : (replyParts.full || replyParts.fullOnDemand) && (
              <button
                type="button"
                onClick={toggleFullMail}
                aria-expanded={showFullMail}
                aria-busy={loadingFullMail || undefined}
                disabled={loadingFullMail}
                className="tp-focus-ring mt-1 inline-flex items-center gap-1 rounded text-xs font-medium text-primary hover:underline disabled:opacity-60"
                data-testid="show-full-mail"
              >
                {loadingFullMail && <Activity className="h-3 w-3 animate-spin" aria-hidden="true" />}
                {showFullMail ? 'Hide the earlier messages' : 'Show the full e-mail (earlier messages it quoted)'}
              </button>
            )}
            {fullMailNote?.tone === 'error' && (
              <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300" data-testid="full-mail-error">{fullMailNote.text}</p>
            )}
            {/* QA 10-13 #4: the signature that was added when this reply was mailed. */}
            {!isNote && <SentSignature entry={entry} />}
            {/* QA 11-24 #5: the ticket's own files this forward carried. */}
            {forwardedFiles.length > 0 && (
              <p data-testid="forwarded-files" className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
                <Paperclip className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground/75" aria-hidden="true" />
                <span className="min-w-0">
                  Sent with {forwardedFiles.length === 1 ? 'this file' : `these ${forwardedFiles.length} files`} from the ticket: {forwardedFiles.map((f) => f.name).join(', ')}
                </span>
              </p>
            )}
          </>
        )}
        {/* Pictures as thumbnails (name on hover); other files as chips. */}
        {imageAttachments.length > 0 && (
          <DescriptionImageStrip
            ticketId={ticketId}
            images={imageAttachments}
            onPreview={(a) => onPreview?.(a)}
            className="mt-2"
            ariaLabel="Pictures in this message"
          />
        )}
        {fileAttachments.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {fileAttachments.map((a) => (
              <AttachmentChip
                key={a.id}
                attachment={a}
                onPreview={() => onPreview?.(a)}
              />
            ))}
          </div>
        )}
      </div>
      {hasOriginal && (
        <OriginalEmailDialog
          open={originalOpen}
          onClose={closeOriginal}
          ticketId={ticketId}
          entryId={entry.id}
          from={entry.actorName || entry.actorEmail || null}
        />
      )}
    </li>
  );
}

/**
 * Sidebar property row. `flash` marks a change someone ELSE just made — an
 * amber pulse that sticks until the user hovers/focuses it (acknowledgment).
 */
// Generated action pictograms (gpt-image-2, 16 Sep 2026): flat duotone blue,
// transparent, exported at 72px from public/brand/actions. Decorative — the
// button text / aria-label carries the meaning.
function ActionIcon({ name, className = 'h-[18px] w-[18px]' }) {
  return <img src={`/brand/actions/${name}.png`} alt="" aria-hidden="true" draggable={false} className={`tp-action-icon flex-shrink-0 select-none ${className}`} />;
}

function SidebarField({ label, children, flash = false, onAck }) {
  return (
    <div
      onMouseEnter={flash ? onAck : undefined}
      onFocusCapture={flash ? onAck : undefined}
      className={`rounded-lg transition-all duration-500 ${flash ? 'ring-2 ring-amber-300 dark:ring-amber-500/50 bg-amber-50/80 dark:bg-amber-500/10 p-1.5 -m-1.5' : ''}`}
    >
      <span className="flex items-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-1">
        {label}
        {flash && (
          <span className="ml-auto inline-flex items-center gap-1 text-[10px] font-bold text-amber-600 dark:text-amber-300 normal-case tracking-normal animate-pulse">
            <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-amber-500" />
            updated
          </span>
        )}
      </span>
      {children}
    </div>
  );
}

/** One event on the History tab's vertical timeline. Exported for tests.
 * Timestamps follow the "absolute · relative" convention (QA 08-14 #3). */
export function HistoryEvent({ icon: Icon, tone, title, meta, at, isLast }) {
  const tt = useTicketTime();
  return (
    <li className="relative flex gap-3 pb-5">
      {!isLast && <span aria-hidden="true" className="absolute left-[15px] top-8 bottom-0 w-px bg-secondary" />}
      <span className={`relative z-10 flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center ${tone}`}>
        <Icon className="w-3.5 h-3.5" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p className="text-sm text-foreground/85">{title}</p>
        {meta && <p className="text-xs text-muted-foreground/75 mt-0.5">{meta}</p>}
      </div>
      <span
        className="text-xs text-muted-foreground/75 whitespace-nowrap pt-1"
        title={tt.title(at)}
      >
        {tt.dayTime(at)}
        {' · '}{tt.ago(at)}
      </span>
    </li>
  );
}

export default function TicketDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  // Origin pages (agent page rows/markers, etc.) hand us a `{ from }` return
  // address — the Back control goes there instead of the generic queue.
  const backTo = location.state?.from || null;
  const ticketId = Number(id);
  // QA 11-24 #1: job class → department table (defaults + admin override).
  const departmentMap = useDepartmentMap();
  // This ticket belongs to the workspace it was opened in. If the user switches
  // workspace while viewing it, the ticket won't exist in the new one — bounce
  // to that workspace's queue instead of showing a "not found" error.
  // NOTE: WorkspaceContext exposes currentWorkspace, not workspaceId — the old
  // `const { workspaceId } = useWorkspace()` destructure was always undefined,
  // which silently disabled the switch-bounce below AND left the SSE stream
  // un-keyed on workspace (realtime plan Phase 1).
  const { currentWorkspace, switchWorkspace, availableWorkspaces } = useWorkspace();
  const { width: layoutWidth } = useLayoutWidth();
  const workspaceId = currentWorkspace?.id;
  const openedWsRef = useRef(null);
  useEffect(() => {
    if (!workspaceId) return;
    // Capture the first known workspace (context hydrates async), then bounce to
    // the queue if the user switches to a different workspace while viewing this
    // ticket — it won't exist there.
    if (openedWsRef.current === null) { openedWsRef.current = workspaceId; return; }
    if (workspaceId !== openedWsRef.current) navigate('/tickets', { replace: true });
  }, [workspaceId, navigate]);
  const [searchParams, setSearchParams] = useSearchParams();
  const pageTab = ['approvals', 'history', 'ai', 'tasks', 'links', 'attachments'].includes(searchParams.get('tab')) ? searchParams.get('tab') : 'conversation';
  // Arriving with ?tab=approvals (the Approvals page's ticket link): bring the
  // approvals card to the top of the view once, after the ticket renders.
  const approvalsSectionRef = useRef(null);
  const approvalsScrolledRef = useRef(false);
  useEffect(() => {
    if (pageTab !== 'approvals' || approvalsScrolledRef.current) return undefined;
    const t = setTimeout(() => {
      if (!approvalsSectionRef.current) return;
      approvalsScrolledRef.current = true;
      approvalsSectionRef.current.scrollIntoView({ behavior: 'auto', block: 'start' });
    }, 60);
    return () => clearTimeout(t);
  });
  // QA 11-05 #4: every in-page URL change keeps the router state, or the first
  // tab switch wiped `from` and Close landed on a bare /tickets.
  const setPageTab = (tab) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (tab === 'conversation') next.delete('tab'); else next.set('tab', tab);
      return next;
    }, { replace: true, state: location.state });
  };
  // Moving to another ticket (prev/next, clone, merged-into, grouped copy)
  // carries the same return address, so closing that one still goes back.
  const goToTicket = (targetId) => navigate(`/tickets/${targetId}`, backTo ? { state: { from: backTo } } : undefined);
  // Tasks tab badge: the ticket's relationCounts.openTasks until the tab reports its own (perf Phase 2D).
  const [taskOpenCountLive, setTaskOpenCount] = useState(null);
  const [mobileAssignOpen, setMobileAssignOpen] = useState(false); // mobile assign bottom sheet
  // Phone header (12 Oct 2026): a long subject shows two lines and the
  // requester's contact lines fold away, so the description is on screen one.
  const isPhone = useIsPhone();
  const [subjectFull, setSubjectFull] = useState(false);
  const [requesterOpen, setRequesterOpen] = useState(false);
  // Phone (12 Oct 2026): the properties column opens as a sheet from the
  // action bar instead of sitting under the whole conversation.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const composerSectionRef = useRef(null);
  useEffect(() => {
    if (!detailsOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setDetailsOpen(false); };
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = prev; document.removeEventListener('keydown', onKey); };
  }, [detailsOpen]);

  const [ticket, setTicket] = useState(null);
  // The ticket as last rendered, for async handlers that outlive a render.
  const latestTicketRef = useRef(null);
  latestTicketRef.current = ticket;
  const [meta, setMeta] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [toast, setToast] = useState(null);
  const [savingField, setSavingField] = useState(null);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  // AI assignment/review is reviewer/admin only (endpoints are reviewer-gated).
  const wsRole = useWorkspaceRole();
  const canReview = wsRole === 'admin' || wsRole === 'reviewer';

  // ---- Live collaboration: flag fields changed by other users ----
  const [liveChanges, setLiveChanges] = useState({});
  const ticketRef = useRef(null);
  const lastLocalMutationRef = useRef(0);
  const ackChange = useCallback((field) => {
    setLiveChanges((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }, []);
  // Stale-highlight backstop: a flash nobody acknowledges fades after 45s.
  useEffect(() => {
    const keys = Object.keys(liveChanges);
    if (keys.length === 0) return undefined;
    const timer = setTimeout(() => {
      const cutoff = Date.now() - 45000;
      setLiveChanges((prev) => Object.fromEntries(Object.entries(prev).filter(([, at]) => at > cutoff)));
    }, 5000);
    return () => clearTimeout(timer);
  }, [liveChanges]);

  // ---- Requester photo from Entra (lazy, server-cached) ----
  const [requesterPhoto, setRequesterPhoto] = useState(null);
  const requesterEmail = ticket?.requester?.email || null;
  useEffect(() => {
    let cancelled = false;
    setRequesterPhoto(null);
    if (!requesterEmail) return undefined;
    ticketsAPI.requesterPhoto(requesterEmail)
      .then((res) => { if (!cancelled) setRequesterPhoto(res.data?.photo || null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [requesterEmail]);

  // ---- GAL photos for every OTHER thread participant (QA 07-10) ----
  // Third parties (cc'd colleagues, external repliers) resolve to real names
  // now — give them their directory photo too. Server caches per email
  // (12h, nulls included); the module map dedupes across mounts.
  const [participantPhotos, setParticipantPhotos] = useState({});
  const threadEmailsKey = useMemo(() => {
    const emails = new Set();
    for (const e of (ticket?.thread || [])) {
      const em = String(e.actorEmail || '').trim().toLowerCase();
      if (em && em.includes('@') && em !== (requesterEmail || '').toLowerCase()) emails.add(em);
    }
    return [...emails].sort().slice(0, 20).join(',');
  }, [ticket?.thread, requesterEmail]);
  useEffect(() => {
    if (!threadEmailsKey) return undefined;
    let cancelled = false;
    const emails = threadEmailsKey.split(',').filter(Boolean);
    (async () => {
      for (const email of emails) {
        if (participantPhotoCache.has(email)) {
          const photo = await participantPhotoCache.get(email);
          if (!cancelled && photo) setParticipantPhotos((p) => (p[email] ? p : { ...p, [email]: photo }));
          continue;
        }
        const promise = ticketsAPI.requesterPhoto(email)
          .then((res) => res.data?.photo || null)
          .catch(() => null);
        participantPhotoCache.set(email, promise);
        const photo = await promise;
        if (!cancelled && photo) setParticipantPhotos((p) => ({ ...p, [email]: photo }));
      }
    })();
    return () => { cancelled = true; };
  }, [threadEmailsKey]);  

  const [composerMode, setComposerMode] = useState('note'); // default to internal note
  // QA 12-07 #1: pin the note being written once it is added (internal notes only).
  const [pinNextNote, setPinNextNote] = useState(false);
  // QA 11-24 #8: a reply to someone who is not the requester (the person the
  // ticket was forwarded to): { entryId, email, name, firstName, wasForwardedTo }.
  // Null = a reply goes to the requester, as always.
  const [replyTarget, setReplyTarget] = useState(null);
  // QA 11-24 #5: which of the ticket's files a forward carries; null = the default (all files).
  const [forwardPick, setForwardPick] = useState(null);
  const [composerBody, setComposerBody] = useState(''); // sanitized html from the editor
  // Full-screen composer (25 Oct 2026): room for a long write-up such as a verified solution.
  const [composerExpanded, setComposerExpanded] = useState(false);
  // Nov 2026: on a wide screen the bigger editor docks on the right and the
  // thread stays readable beside it (agents elsewhere draft in Word because a
  // full-screen box hides the message they are answering). Narrow screens keep
  // the full-screen sheet.
  const [wideScreen, setWideScreen] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(min-width: 1024px)').matches));
  useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(min-width: 1024px)') : null;
    if (!mq?.addEventListener) return undefined;
    const on = () => setWideScreen(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const composerDocked = composerExpanded && wideScreen;
  useEffect(() => {
    if (!composerExpanded) return undefined;
    if (composerDocked) {
      document.documentElement.setAttribute('data-composer-dock', 'true');
      return () => document.documentElement.removeAttribute('data-composer-dock');
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [composerExpanded, composerDocked]);
  const inComposerPortal = (node) => (composerExpanded && typeof document !== 'undefined'
    ? createPortal(
      <>
        {!composerDocked && <div className="fixed inset-0 z-40 bg-slate-950/45" aria-hidden="true" onClick={() => setComposerExpanded(false)} />}
        {node}
      </>,
      document.body,
    )
    : node);
  // Keyboard list + the personal choice for single-letter keys (R, N, ?).
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [singleKeys, setSingleKeys] = useState(true);
  // "Send and set status": the status used last, for Ctrl+Shift+Enter.
  const [sendStatusPref, setSendStatusPref] = useState(null);
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  const sendMenuRef = useRef(null);
  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => uiPreferencesAPI?.get?.('composer.singleKeys'))
      .then((res) => { if (alive && res?.data?.value === 'off') setSingleKeys(false); }).catch(() => {});
    Promise.resolve().then(() => uiPreferencesAPI?.get?.('composer.sendStatus'))
      .then((res) => { const v = res?.data?.value; if (alive && typeof v === 'string' && v) setSendStatusPref(v); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const saveSingleKeys = (on) => {
    setSingleKeys(on);
    Promise.resolve().then(() => uiPreferencesAPI?.set?.('composer.singleKeys', on ? 'on' : 'off')).catch(() => {});
  };
  useEffect(() => {
    if (!sendMenuOpen) return undefined;
    const onDoc = (e) => { if (sendMenuRef.current && !sendMenuRef.current.contains(e.target)) setSendMenuOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setSendMenuOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [sendMenuOpen]);
  // The new editor (Tiptap, early access): a personal switch, off by default.
  // People who switch it on get it for replies and notes (Vahid, 11 Nov 2026).
  // "Complete as I type" is its own switch, also off by default.
  const [newEditorOn, setNewEditorOn] = useState(false);
  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => uiPreferencesAPI?.get?.('composer.editor'))
      .then((res) => { if (alive && res?.data?.value === 'new') setNewEditorOn(true); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const saveNewEditor = (on) => {
    setNewEditorOn(on);
    Promise.resolve().then(() => uiPreferencesAPI?.set?.('composer.editor', on ? 'new' : 'classic')).catch(() => {});
  };
  const [completionOn, setCompletionOn] = useState(false);
  const [phraseTick, setPhraseTick] = useState(0); // bumps when the remembered phrases change
  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => uiPreferencesAPI?.get?.('composer.completion'))
      .then((res) => { if (alive && res?.data?.value === 'on') setCompletionOn(true); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const saveCompletion = (on) => {
    setCompletionOn(on);
    Promise.resolve().then(() => uiPreferencesAPI?.set?.('composer.completion', on ? 'on' : 'off')).catch(() => {});
  };
  // Writing help (AI) in the composer: on unless the person switched it off.
  const [aiAssistOn, setAiAssistOn] = useState(true);
  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => uiPreferencesAPI?.get?.('composer.ai'))
      .then((res) => { if (alive && res?.data?.value === 'off') setAiAssistOn(false); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const saveAiAssist = (on) => {
    setAiAssistOn(on);
    Promise.resolve().then(() => uiPreferencesAPI?.set?.('composer.ai', on ? 'on' : 'off')).catch(() => {});
  };
  // Undo send (Nov 2026): a personal choice, off by default. A reply waits
  // 5 seconds with Undo / Send now; Ctrl+Enter again sends at once.
  const [undoSendOn, setUndoSendOn] = useState(false);
  const [pendingSend, setPendingSend] = useState(null); // { until, opts, ticketId }
  const [pendingLeft, setPendingLeft] = useState(0);
  // Leaving the ticket while a reply waits (Vahid, 11 Nov 2026): the reply is
  // sent, not left behind as a draft. `heldFlushRef` carries what to send; if
  // the tab is closed instead, the draft is marked and says so on return.
  const heldFlushRef = useRef(null);
  const [heldDraftNotice, setHeldDraftNotice] = useState(false);
  const pageAliveRef = useRef(true);
  useEffect(() => { pageAliveRef.current = true; return () => { pageAliveRef.current = false; }; }, []);
  const ticketIdRef = useRef(ticketId);
  ticketIdRef.current = ticketId;
  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => uiPreferencesAPI?.get?.('composer.undoSend'))
      .then((res) => { if (alive && res?.data?.value === 'on') setUndoSendOn(true); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const saveUndoSend = (on) => {
    setUndoSendOn(on);
    Promise.resolve().then(() => uiPreferencesAPI?.set?.('composer.undoSend', on ? 'on' : 'off')).catch(() => {});
  };
  const sendNowRef = useRef(null);
  useEffect(() => {
    if (!pendingSend) return undefined;
    const tick = () => {
      const left = Math.max(0, Math.ceil((pendingSend.until - Date.now()) / 1000));
      setPendingLeft(left);
      if (left <= 0 && pendingSend.ticketId === ticketIdRef.current) { const opts = pendingSend.opts; setPendingSend(null); sendNowRef.current?.({ ...opts, immediate: true }); }
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [pendingSend]);
  // Leaving this ticket (another ticket, another page) while a reply waits:
  // send it now. The same idempotency key means it can never go twice.
  useEffect(() => () => {
    const held = heldFlushRef.current;
    heldFlushRef.current = null;
    if (!held) return;
    setPendingSend(null);
    const say = (tone, message) => { if (pageAliveRef.current) showToast(tone, message, { duration: 6000 }); };
    ticketsAPI.reply(held.ticketId, held.request)
      .then(() => {
        try { localStorage.removeItem(held.draftKey); } catch { /* no-op */ }
        forgetPastedPictures(held.ticketId);
        forgetServerDraft(held.ticketId);
        if (held.thenStatus) ticketsAPI.setStatus(held.ticketId, held.thenStatus).catch(() => {});
        say('emerald', `Your reply on ${held.displayRef} was sent when you left the ticket`);
      })
      .catch(() => say('red', `Your reply on ${held.displayRef} was NOT sent. It is kept as a draft on that ticket.`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId]);
  // Files dragged onto the composer.
  const [composerDragOver, setComposerDragOver] = useState(false);
  const [templateQuery, setTemplateQuery] = useState('');
  // Note-versus-reply safety: text typed as an internal note that is now a reply.
  const noteOriginRef = useRef(false);
  const [noteToReplyNotice, setNoteToReplyNotice] = useState(false);
  const [mentionInReplyConfirm, setMentionInReplyConfirm] = useState(false);
  const [composerText, setComposerText] = useState(''); // plain-text mirror for guards/sending
  const [composerCc, setComposerCc] = useState([]);
  const [composerFiles, setComposerFiles] = useState([]);
  // Pictures pasted into the text (QA 12-14 #1): inline only — no chip, and
  // sent with the message only while their "[Image: name]" is still in it.
  // Kept in a ref (a paste of several pictures sees the ones before it) with a
  // preview URL each, which the editor uses to show a restored draft's pictures.
  const composerPastedRef = useRef([]);
  const pastedUrlsRef = useRef(new Map());
  const [composerPasted, setComposerPastedState] = useState([]);
  // Bumped on every change, so the editor brings its previews up to date
  // (a restored draft's pictures arriving, an annotated picture).
  const [pictureVersion, setPictureVersion] = useState(0);
  // Review round 1: the draft's pictures come back from IndexedDB (async); until
  // they have, nothing is re-stashed (it would wipe them) and no "not available" hint shows.
  const [picturesReady, setPicturesReady] = useState(false);
  // Review round 2: the "not available" hint is for a draft that came back (this
  // browser's stash or another computer's), not for any "[Image: …]" text typed in.
  const [draftRestored, setDraftRestored] = useState(false);
  const lastStashSigRef = useRef('');
  const draftSaveWarnedRef = useRef(false);
  // Pasted, not yet in the text (several pictures in one paste reach it together).
  const pendingPastedRef = useRef(new Set());
  const [annotateName, setAnnotateName] = useState(null);
  const setComposerPasted = useCallback((files) => {
    const list = Array.isArray(files) ? files : [];
    const keep = new Set(list.map((f) => f.name.toLowerCase()));
    for (const [name, url] of pastedUrlsRef.current) {
      if (!keep.has(name)) { try { URL.revokeObjectURL(url); } catch { /* nothing to release */ } pastedUrlsRef.current.delete(name); }
    }
    composerPastedRef.current = list;
    setComposerPastedState(list);
    setPictureVersion((n) => n + 1);
  }, []);
  // Annotate (review round 1): the edited picture replaces the pasted one under
  // the same name (the marker in the text stays right); its old preview URL goes.
  const replacePastedPicture = useCallback((name, edited) => {
    const key = String(name || '').toLowerCase();
    const old = pastedUrlsRef.current.get(key);
    if (old) { try { URL.revokeObjectURL(old); } catch { /* nothing to release */ } pastedUrlsRef.current.delete(key); }
    const file = new File([edited], name, { type: edited.type || 'image/png' });
    setComposerPasted(composerPastedRef.current.map((f) => (f.name.toLowerCase() === key ? file : f)));
  }, [setComposerPasted]);
  const pastedPictureSrc = useCallback((name) => {
    const key = String(name || '').trim().toLowerCase();
    if (pastedUrlsRef.current.has(key)) return pastedUrlsRef.current.get(key);
    const file = composerPastedRef.current.find((f) => f.name.toLowerCase() === key);
    if (!file) return null;
    try {
      const url = URL.createObjectURL(file);
      pastedUrlsRef.current.set(key, url);
      return url;
    } catch {
      return null;
    }
  }, []);
  useEffect(() => () => {
    for (const url of pastedUrlsRef.current.values()) { try { URL.revokeObjectURL(url); } catch { /* nothing to release */ } }
    pastedUrlsRef.current.clear();
  }, []);
  // @mentions picked in a note (29 Oct 2026): sent only if the name is still in the text.
  const [composerMentions, setComposerMentions] = useState([]);
  // "You were mentioned": kept from the first load, until dismissed.
  const [mentionNotice, setMentionNotice] = useState(null);
  // Reply subject override (Phase SN5, QA 08-27 #8): '' = use the server's
  // default (`ticket.replySubjectDefault`); the row is collapsed until the
  // agent opens it. TP-born only — FreshService composes FS-born subjects.
  const [composerSubject, setComposerSubject] = useState('');
  const [subjectOpen, setSubjectOpen] = useState(false);
  // Idempotency key per composer session (Phase DR3): the same key on a
  // retried/double-submitted POST returns the existing entry instead of a
  // twin; regenerated after every successful send.
  const idemKeyRef = useRef(newIdempotencyKey());
  useEffect(() => {
    setComposerSubject('');
    setSubjectOpen(false);
    idemKeyRef.current = newIdempotencyKey();
  }, [ticketId]);
  const [editFile, setEditFile] = useState(null);
  const [cloneConfirm, setCloneConfirm] = useState(false);
  // "Delete in FreshService" (2 Oct 2026): { busy, error } while the confirm is open.
  const [fsDelete, setFsDelete] = useState(null);
  const [mergeOpen, setMergeOpen] = useState(false); // multi-merge modal (QA 07-13 #1)
  const [splitOpen, setSplitOpen] = useState(false); // split into a new ticket (QA 09-08)
  const [splitFromId, setSplitFromId] = useState(null); // QA 09-18 #6: opened from a message's "Split from here"
  const [isSending, setIsSending] = useState(false);
  const [requestApprovalOpen, setRequestApprovalOpen] = useState(false);
  const requestableApprovalCategories = useMemo(
    () => (meta?.approvalCategories || []).filter((c) => (c.managerCount || 0) > 0),
    [meta?.approvalCategories],
  );
  const [deleteApprovalTarget, setDeleteApprovalTarget] = useState(null); // approval group pending delete-confirm
  const [changeApprovalTarget, setChangeApprovalTarget] = useState(null); // {approvalId, from, to, categoryName, approverName}
  const [changeNote, setChangeNote] = useState('');
  const [conversationTab, setConversationTab] = useState('all');
  const [confirmPickup, setConfirmPickup] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingSubject, setEditingSubject] = useState(false);
  const [subjectDraft, setSubjectDraft] = useState('');
  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState({ html: '', text: '' }); // rich editor draft (Phase ET4)
  const [editOpen, setEditOpen] = useState(false); // Edit ticket modal (Phase ET3)
  const composerRef = useRef(null);
  const composerFileInputRef = useRef(null);
  const pasteCountRef = useRef(0);
  // Cc seeding guard (QA 08-05 #3): true once the reply composer was seeded
  // (or deliberately left alone) for THIS ticket; reset on ticket change.
  const ccSeededRef = useRef(false);
  // The seed the composer currently carries (Phase MR4): while the user has
  // not touched the Cc row (it still equals this seed), an "Also for" edit on
  // the ticket re-seeds it — a requester added after the draft was opened is
  // not silently left out. Any user edit breaks the equality and wins.
  const ccSeedRef = useRef([]);

  const showToast = useCallback((tone, message, { undo = null, duration = 3500 } = {}) => {
    setToast({ tone, message, undo });
    setTimeout(() => setToast(null), undo ? Math.max(duration, 5000) : duration);
  }, []);

  // ---- Draft guard: per-ticket stash so navigating away never loses a reply ----
  const draftKey = `tp_ticket_draft_${ticketId}`;
  const draftLoadedRef = useRef(false);
  // What this browser's stash held when the ticket opened (the server copy is compared with it).
  const [restoredDraft, setRestoredDraft] = useState({ id: null, body: '' });
  // One composer line = one text line (QA 09-21 #7). innerText renders every
  // block boundary as a blank line AND an empty <p><br></p> as its own line,
  // so two blank lines in the editor became six in the e-mail (each newline
  // is a <br> on the way out). Walk the blocks instead.
  // One reader for every path (draft restore, templates, greeting) — the
  // editor's own emit uses the same walker (QA 09-22 #1).
  const htmlToText = (html) => htmlToPlainText(html);
  useEffect(() => {
    draftLoadedRef.current = false;
    ccSeededRef.current = false;
    setComposerBody('');
    setComposerText('');
    setComposerCc([]);
    setComposerFiles([]);
    setComposerPasted([]);
    pendingPastedRef.current.clear();
    lastStashSigRef.current = '';
    setPicturesReady(false);
    setDraftRestored(false);
    setHeldDraftNotice(false);
    setReplyTarget(null);
    setForwardPick(null);
    let restored = '';
    let waitForPictures = false;
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const draft = JSON.parse(raw);
        if (draft.body) {
          // A name the draft still names is never given to a new paste, even when
          // its picture did not come back (review round 1).
          pasteCountRef.current = Math.max(pasteCountRef.current, highestPasteNumber([...markerNames(draft.body)]));
          // Its pasted pictures come back from IndexedDB; the editor shows them in
          // place when they arrive (pictureVersion) (QA 12-14 #1).
          waitForPictures = true;
          setDraftRestored(true);
          const forTicket = ticketId;
          restorePastedPictures(ticketId).then((files) => {
            if (ticketIdRef.current !== forTicket) return;
            const kept = pastedInBody(files, draft.body, '');
            const keptNames = new Set(kept.map((f) => f.name.toLowerCase()));
            // A picture pasted while they were on their way stays.
            setComposerPasted([...kept, ...composerPastedRef.current.filter((f) => !keptNames.has(f.name.toLowerCase()))]);
            lastStashSigRef.current = picturesSignature(kept);
            pasteCountRef.current = Math.max(pasteCountRef.current, highestPasteNumber(kept));
          }).finally(() => {
            if (ticketIdRef.current === forTicket) setPicturesReady(true);
          });
          restored = draft.body;
          setComposerBody(draft.body);
          setComposerText(htmlToText(draft.body));
        }
        if (Array.isArray(draft.cc) && draft.cc.length) {
          setComposerCc(draft.cc);
          // A restored cc counts as the current seed (the create page stashes
          // the "Also for" list this way) — so a later "Also for" edit still
          // re-seeds an otherwise untouched row (Phase MR4).
          ccSeedRef.current = draft.cc;
          ccSeededRef.current = true;
        }
        if (draft.mode === 'note' || draft.mode === 'reply') setComposerMode(draft.mode);
        // A draft written to someone other than the requester comes back
        // addressed to them, never silently to the requester (QA 11-24 #8).
        const to = draft.replyTo;
        if (draft.mode === 'reply' && to && Number.isInteger(to.entryId) && typeof to.email === 'string' && to.email.includes('@')) {
          setReplyTarget({ entryId: to.entryId, email: to.email, name: to.name || null, firstName: to.firstName || to.email, wasForwardedTo: to.wasForwardedTo === true });
          ccSeededRef.current = true;
        }
        // A reply that was waiting to send when the tab was closed.
        setHeldDraftNotice(Boolean(draft.held && draft.body));
      }
    } catch { /* corrupt stash — start clean */ }
    if (!waitForPictures) setPicturesReady(true);
    draftLoadedRef.current = true;
    setRestoredDraft({ id: ticketId, body: restored });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  // The same draft on the server, so it follows the person to another computer.
  useServerDraft({
    ticketId,
    enabled: Number.isFinite(ticketId),
    restoredBody: restoredDraft.id === ticketId ? restoredDraft.body : undefined,
    body: composerBody,
    text: composerText,
    cc: composerCc,
    mode: composerMode,
    onAdopt: (draft) => {
      // Review round 2: its pictures were pasted on the other computer. Pictures held
      // here that it does not name go, its names are never given to a new paste, and
      // the ones it names but this browser lacks get the "paste it again" hint.
      pasteCountRef.current = Math.max(pasteCountRef.current, highestPasteNumber([...markerNames(draft.body)]));
      setComposerPasted(pastedInBody(composerPastedRef.current, draft.body, ''));
      pendingPastedRef.current.clear();
      setDraftRestored(true);
      setComposerBody(draft.body);
      setComposerText(htmlToText(draft.body));
      if (Array.isArray(draft.cc) && draft.cc.length) { setComposerCc(draft.cc); ccSeedRef.current = draft.cc; ccSeededRef.current = true; }
      if (draft.mode === 'note' || draft.mode === 'reply') setComposerMode(draft.mode);
      // The server copy does not carry who a reply was to: it is the requester's.
      setReplyTarget(null);
      showToast('sky', 'Picked up the draft you started on another computer', { duration: 5000 });
    },
    onDrop: () => {
      setComposerBody('');
      setComposerText('');
      setComposerPasted([]);
      setDraftRestored(false);
      setHeldDraftNotice(false);
      try { localStorage.removeItem(draftKey); } catch { /* no-op */ }
      forgetPastedPictures(ticketId);
    },
  });

  // Writing help (AI): works on the selected text or the whole draft; the
  // suggestion is shown first and only a click puts it in.
  const assist = useComposerAssist({
    ticketId,
    enabled: aiAssistOn,
    mode: composerMode,
    editorRef: composerRef,
    body: composerBody,
    text: composerText,
    disabled: Boolean(pendingSend),
    onSetBody: (html, text) => {
      setComposerBody(html);
      setComposerText(text === null || text === undefined ? htmlToText(html) : text);
    },
  });

  useEffect(() => {
    if (!draftLoadedRef.current) return undefined;
    const timer = setTimeout(() => {
      if (composerText.trim() || composerCc.length) {
        // The text draft on its own (review round 1): a full browser storage
        // costs this copy only, said once, and never stops the pictures' copy.
        try {
          localStorage.setItem(draftKey, JSON.stringify({
            body: composerBody, cc: composerCc, mode: composerMode, savedAt: Date.now(),
            ...(composerMode === 'reply' && replyTarget ? { replyTo: replyTarget } : {}),
            ...(pendingSend ? { held: true } : {}),
          }));
        } catch {
          if (!draftSaveWarnedRef.current) {
            draftSaveWarnedRef.current = true;
            showToast('amber', 'This browser could not keep a copy of your draft (its storage is full). Send it, or copy it, before you leave the ticket.', { duration: 8000 });
          }
        }
        // The pictures still in the text go with the draft, kept again only when
        // that set changes — and never before the draft's own pictures are back.
        if (picturesReady) {
          const kept = pastedInBody(composerPastedRef.current, composerBody, composerText);
          const sig = picturesSignature(kept);
          if (sig !== lastStashSigRef.current) {
            lastStashSigRef.current = sig;
            stashPastedPictures(ticketId, kept);
          }
        }
      } else {
        try { localStorage.removeItem(draftKey); } catch { /* storage unavailable */ }
        if (picturesReady && lastStashSigRef.current !== '') {
          lastStashSigRef.current = '';
          forgetPastedPictures(ticketId);
        }
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [composerBody, composerText, composerCc, composerMode, draftKey, pendingSend, replyTarget, composerPasted, ticketId, picturesReady, showToast]);

  // Review round 1: pictures no draft needs any more (its text draft is gone,
  // or kept over 14 days) are cleared out once per page load.
  useEffect(() => {
    sweepPastedPictures({
      hasDraft: (id) => { try { return localStorage.getItem(`tp_ticket_draft_${id}`) !== null; } catch { return true; } },
    });
  }, []);

  // Tab-close guard while a draft is in flight (SPA navigation is already safe:
  // the stash restores the draft when the user comes back to this ticket).
  useEffect(() => {
    if (!composerText.trim()) return undefined;
    const onBeforeUnload = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [composerText]);

  // Cc seeding (QA 08-05 #3, FS parity): opening the REPLY composer starts
  // from the ticket's reply-cc (or cc) list — initial value only, once per
  // ticket. User edits (including clearing) stay authoritative, restored
  // drafts win, and notes/forwards never seed.
  // ---- Reply greeting + sign-off (QA 09-18 #4) ----
  // Workspace wording rides on /tickets/meta; the per-agent choice (auto |
  // manual) is a remembered preference. Auto is the default once the
  // workspace turns it on — one click on "auto" turns it off for good.
  const greetingCfg = meta?.replyGreeting || null;
  const greetingOn = Boolean(greetingCfg?.enabled);
  const [greetingPref, setGreetingPref] = useState(null);
  const [greetingMenuOpen, setGreetingMenuOpen] = useState(false); // QA 09-21 #4: the remembered choice lives in a menu, not a bare tick box
  const greetingPrefRef = useRef(null);
  useEffect(() => {
    if (!greetingOn || greetingPrefRef.current) return;
    greetingPrefRef.current = 'loading';
    Promise.resolve()
      .then(() => uiPreferencesAPI?.get?.('composer.greeting'))
      .then((res) => { const v = res?.data?.value; greetingPrefRef.current = v === 'manual' ? 'manual' : 'auto'; setGreetingPref(greetingPrefRef.current); })
      .catch(() => { greetingPrefRef.current = 'auto'; setGreetingPref('auto'); });
  }, [greetingOn]);
  // `target`: a reply to someone else greets them, not the requester (QA 11-24 #8).
  const greetingCtx = (target = replyTarget) => ({
    requester: target ? { name: target.name || target.firstName || '', email: target.email } : (ticket?.requester || null),
    agent: { name: meta?.actor?.name || '', email: meta?.actor?.email || '' },
    ticket: { displayRef: ticket?.displayRef || '', subject: ticket?.subject || '' },
  });
  const applyGreeting = (currentBody = composerBody, target = replyTarget) => {
    if (!greetingOn) return;
    const next = wrapWithGreeting(currentBody, greetingCfg, greetingCtx(target));
    if (next === String(currentBody || '').trim()) return;
    setComposerBody(next);
    setComposerText(htmlToText(next));
  };
  const saveGreetingPref = (value) => {
    greetingPrefRef.current = value;
    setGreetingPref(value);
    Promise.resolve().then(() => uiPreferencesAPI?.set?.('composer.greeting', value)).catch(() => {});
  };

  const switchComposerMode = (mode) => {
    // Any mode button ends a reply to someone else; "Reply to requester" then
    // starts from the requester's Cc row as it always does.
    let ccNow = composerCc;
    if (replyTarget) {
      setReplyTarget(null);
      ccSeededRef.current = false;
      ccNow = [];
      setComposerCc([]);
    }
    if (mode === 'reply' && greetingOn && greetingPrefRef.current !== 'manual' && !composerText.trim()) {
      applyGreeting('', null);
    }
    if (mode === 'reply' && !ccSeededRef.current) {
      ccSeededRef.current = true;
      if (ccNow.length === 0) {
        const seed = seedReplyCc(ticket);
        ccSeedRef.current = seed;
        if (seed.length > 0) setComposerCc(seed);
      }
    }
    // Text that began as an internal note is about to face the requester: say so once.
    setNoteToReplyNotice(mode === 'reply' && composerMode === 'note' && noteOriginRef.current && Boolean(composerText.trim()));
    if (mode !== 'reply') setMentionInReplyConfirm(false);
    setComposerMode(mode);
    setTimeout(() => composerRef.current?.focus(), 0);
  };
  // "Reply to <name>" on a message from someone who is not the requester (QA
  // 11-24 #8): the composer, in reply mode, addressed To that person only. No
  // requester, no Cc (a forward has none; the agent may add one), their
  // subject, threaded under their message (the server does both).
  const startReplyToSender = (entry, role = null) => {
    const email = bareEmail(entry?.actorEmail);
    if (!email) return;
    const rawName = String(entry.actorName || '').trim();
    const target = {
      entryId: entry.id,
      email,
      name: rawName && !rawName.includes('@') ? rawName : null,
      firstName: senderFirstName(entry),
      wasForwardedTo: role?.kind === 'forwardee',
    };
    if (pageTab !== 'conversation') setPageTab('conversation');
    setReplyTarget(target);
    ccSeededRef.current = true;
    setComposerCc([]);
    setNoteToReplyNotice(false);
    setMentionInReplyConfirm(false);
    if (greetingOn && greetingPrefRef.current !== 'manual' && !composerText.trim()) applyGreeting('', target);
    setComposerMode('reply');
    setTimeout(() => {
      composerSectionRef.current?.scrollIntoView?.({ behavior: 'auto', block: 'center' });
      composerRef.current?.focus();
    }, 80);
  };

  // Phone action bar: jump to the composer in the chosen mode from anywhere.
  const jumpToComposer = (mode) => {
    if (pageTab !== 'conversation') setPageTab('conversation');
    switchComposerMode(mode);
    setTimeout(() => {
      composerSectionRef.current?.scrollIntoView?.({ behavior: 'auto', block: 'center' });
      composerRef.current?.focus();
    }, 80);
  };

  // Re-seed on "Also for" changes (Phase MR4): the ticket's list changed
  // (sidebar edit, SSE from a colleague) while the reply composer still holds
  // the untouched seed → swap in the new seed. Untouched = the Cc row equals
  // the last seed as a set; a user edit (add/remove/clear) ends re-seeding.
  const alsoForKey = (ticket?.ccEmails || []).join('|') + '||' + (ticket?.replyCcEmails || []).join('|');
  useEffect(() => {
    if (composerMode !== 'reply' || !ccSeededRef.current || replyTarget) return;
    const current = [...composerCc].map((e) => String(e).toLowerCase()).sort();
    const lastSeed = [...ccSeedRef.current].map((e) => String(e).toLowerCase()).sort();
    const untouched = current.length === lastSeed.length && current.every((e, i) => e === lastSeed[i]);
    if (!untouched) return;
    const seed = seedReplyCc(ticket);
    const sortedSeed = [...seed].sort();
    if (sortedSeed.length === current.length && sortedSeed.every((e, i) => e === current[i])) return;
    ccSeedRef.current = seed;
    setComposerCc(seed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alsoForKey]);

  // Additional requesters the agent has taken off the reply's Cc row (QA 09-09
  // #6). Drives both the composer hint and the `ccRemoved` the server needs to
  // stop its safety net putting them back.
  const removedAdditionalRequesters = useMemo(() => {
    // A reply to someone else never carries the requester's side (QA 11-24 #8).
    if (composerMode !== 'reply' || !ccSeededRef.current || replyTarget) return [];
    const kept = new Set(composerCc.map((e) => String(e).toLowerCase()));
    return ccSourceForReply(ticket).filter((a) => !kept.has(a));
  }, [composerMode, composerCc, ticket, replyTarget]);

  // QA 11-16 #3: files past the cap are refused out loud (they were dropped
  // silently). Counted from a ref, not state, so twelve screenshots pasted at
  // once all see the files staged before them in the same paste.
  const composerFilesRef = useRef(composerFiles);
  useEffect(() => { composerFilesRef.current = composerFiles; }, [composerFiles]);
  const addComposerFiles = (fileList) => {
    // Pasted pictures still in the text share the per-message cap (QA 12-14 #1).
    const pictures = pastedInBody(composerPastedRef.current, composerBody, composerText).length;
    const { merged, dropped } = mergeComposerFiles(composerFilesRef.current, [...(fileList || [])], Math.max(0, MAX_COMPOSER_FILES - pictures));
    composerFilesRef.current = merged;
    setComposerFiles(merged);
    if (dropped.length) showToast('red', droppedFilesMessage(dropped), { duration: 6000 });
    return dropped;
  };

  const fetchTicket = useCallback(async ({ silent = false, diff = false } = {}) => {
    if (!silent) setIsLoading(true);
    try {
      // Only the initial explicit open runs the live FreshService reconcile;
      // silent live-update / post-action refetches skip it (reconcile:false) so
      // a burst of SSE events can't pile up 30s-timeout FS calls.
      const res = await ticketsAPI.get(ticketId, { reconcile: !silent });
      // SSE-triggered refetch: mark fields another user changed (own edits are
      // exempt — they refetch within the local-mutation grace window).
      if (diff && ticketRef.current && Date.now() - lastLocalMutationRef.current > 2500) {
        const prev = ticketRef.current;
        const next = res.data;
        const changed = {};
        for (const field of Object.keys(LIVE_FIELDS)) {
          if (String(prev[field] ?? '') !== String(next[field] ?? '')) changed[field] = Date.now();
        }
        if (Object.keys(changed).length > 0) setLiveChanges((existing) => ({ ...existing, ...changed }));
      }
      ticketRef.current = res.data;
      // Perf Phase 2D: older messages the page loaded ("Load earlier") survive
      // a refetch — merged by id, never reset to the newest 50.
      setTicket((prev) => mergeThreadRefetch(prev, res.data));
      if (!silent) rememberTicket(res.data); // Search v2: "Recently viewed"
      setLoadError(null);
    } catch (err) {
      // The API client rethrows a plain Error: the problem body rides on
      // `err.data` (not `err.response`).
      const body = err.data || err.response?.data;
      // The ticket lives in another workspace the user may see (14 Sep: a
      // Simorgh link opened while the session sat on Accounting). Switch and
      // stay on this URL — the bounce-to-queue effect must not fire first.
      if (body?.code === 'ticket_in_other_workspace' && body.workspace?.id && body.workspace.id !== workspaceId) {
        openedWsRef.current = body.workspace.id;
        setLoadError(`This ticket is in ${body.workspace.name} — switching workspace…`);
        try { sessionStorage.setItem('tp_wsAutoSwitched', JSON.stringify({ name: body.workspace.name, at: Date.now() })); } catch { /* ignore */ }
        switchWorkspace?.(body.workspace.id, { keepPath: true });
        return;
      }
      setLoadError(body?.message || err.message);
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [ticketId]);

  useEffect(() => { fetchTicket(); }, [fetchTicket]);
  // FreshService switch: a meta that never arrives must not leave FS-born
  // tickets on hold forever — retry once after 2 s, then fall back to today's
  // default (FreshService on) via metaFailed.
  const [metaFailed, setMetaFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;
    const fetchMeta = (retry) => ticketsAPI.meta()
      .then((res) => { if (!cancelled) setMeta(res.data); })
      .catch(() => {
        if (cancelled) return;
        if (retry) retryTimer = setTimeout(() => fetchMeta(false), 2000);
        else setMetaFailed(true);
      });
    fetchMeta(true);
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); };
  }, []);

  // Browser tab shows the ticket ref
  useEffect(() => {
    if (ticket?.displayRef) {
      const prev = document.title;
      document.title = `${ticket.displayRef} · ${ticket.subject || 'Ticket'} — Ticket Pulse`;
      return () => { document.title = prev; };
    }
    return undefined;
  }, [ticket?.displayRef, ticket?.subject]);

  // Live updates, coalesced: a burst of SSE ticket-change events for this
  // ticket collapses into a single refetch after a short quiet period, instead
  // of one refetch per event. Keeps the page live without a refetch storm.
  const liveRefetchTimerRef = useRef(null);
  const onTicketChange = useCallback((data) => {
    if (data?.ticketId !== ticketId) return;
    if (liveRefetchTimerRef.current) clearTimeout(liveRefetchTimerRef.current);
    liveRefetchTimerRef.current = setTimeout(() => {
      liveRefetchTimerRef.current = null;
      fetchTicket({ silent: true, diff: true });
    }, 600);
  }, [ticketId, fetchTicket]);
  // "Also viewing" (gap plan 2 P4.1): heartbeat while open, live avatar list
  // over the same SSE connection.
  // What I am writing right now, announced to others on this ticket (and theirs to me).
  const myComposing = composerText.trim() && (composerMode === 'reply' || composerMode === 'note') ? composerMode : null;
  const { viewers: alsoViewing, onPresence } = useTicketPresence(ticketId, Number.isFinite(ticketId), myComposing);
  // 8 Dec 2026: presence rows carry the person's photo when we have one (header eye list, writing strip).
  const presencePhotos = useMemo(() => {
    const map = new Map();
    for (const t of meta?.technicians || []) if (t?.email && t.photoUrl) map.set(String(t.email).toLowerCase(), t.photoUrl);
    return map;
  }, [meta?.technicians]);
  const viewersShown = useMemo(
    () => alsoViewing.map((v) => ({ ...v, photoUrl: v.photoUrl || presencePhotos.get(String(v.email || '').toLowerCase()) || null })),
    [alsoViewing, presencePhotos],
  );
  const othersWriting = viewersShown.filter((v) => v.composing === 'reply' || v.composing === 'note');
  useSSE({ onTicketChange, onPresence, enabled: Number.isFinite(ticketId), reconnectKey: workspaceId });
  useEffect(() => () => { if (liveRefetchTimerRef.current) clearTimeout(liveRefetchTimerRef.current); }, []);

  const isNative = ticket?.origin === 'ticketpulse';
  // FreshService switch (25 Nov 2026): Off (or never connected) hides every
  // FreshService affordance. An FS-born ticket is then imported history —
  // read-only until someone adopts it. An old meta without the flag reads as
  // on. While meta is still loading the answer is "hold": no FreshService-only
  // affordance (strip, Edit, Open in FreshService, inline write-backs) shows,
  // and nothing reads as imported. If meta fails (after one retry), today's
  // default applies: FreshService on, everything as before.
  const metaLoaded = Boolean(meta) || metaFailed;
  const fsOn = metaLoaded && freshserviceEnabledFrom(meta);
  const isImported = Boolean(meta) && isImportedTicket(ticket, freshserviceEnabledFrom(meta));
  // QA 10-28 #4: closed into another ticket by grouping (kept out of totals with is_noise).
  const isGroupedCopy = isGroupedCopyOf(ticket);
  const ticketingOn = meta?.nativeTicketingEnabled !== false;
  const canWrite = isNative && ticketingOn;
  // Workspace status registry (Phase 8b): TP-born tickets pick from it
  // (custom statuses included); FS-born stay on the canonical 4. Base-aware
  // helpers below key lifecycle affordances off baseStatus, not the label.
  const statusDefs = useMemo(() => statusDefsFromMeta(meta), [meta]);
  const statusOptions = useMemo(() => {
    if (!isNative) return fsBornStatusNames(statusDefs);
    return statusDefs.map((d) => d.name);
  }, [isNative, statusDefs]);
  const ticketTerminal = ticket ? isTerminalStatus(statusDefs, ticket.status) : false;
  // Urgent response: "I'm on it" and the countdown, in the header's badge row.
  const urgentClock = useUrgentClock({
    clock: ticketTerminal ? null : ticket?.urgentClock || null,
    // Priority below High, or closed: the clock, and "You're on it", are over.
    ticketId: ticket && !ticketTerminal && Number(ticket.priority) >= 3 ? ticket.id : null,
    ownerId: ticket?.assignedTechId ?? null,
    onError: (message) => showToast('red', message),
  });
  // Holiday look: clear skies while an urgent clock runs on this ticket.
  const holidayFrame = useHolidayFrame();
  useHolidayStill(Boolean(urgentClock.button || (urgentClock.badge && urgentClock.badge.tone !== 'done')));
  // On a phone the two badges make room for the clock, so the three stay on one line.
  const phoneBadgeClass = urgentClock.button || urgentClock.badge
    ? 'max-sm:gap-1 max-sm:px-2 max-sm:py-1 max-sm:text-xs max-sm:tracking-normal max-sm:[&_img]:h-5 max-sm:[&_img]:w-5'
    : 'max-sm:gap-1.5 max-sm:px-2.5 max-sm:py-1 max-sm:text-xs';
  const ticketOpenLike = ticket ? ['Open', 'Pending'].includes(baseStatusOf(statusDefs, ticket.status)) : false;
  const ticketSlaPaused = ticket ? baseStatusOf(statusDefs, ticket.status) === 'Pending' : false;
  // Per-workspace type registry: sidebar Type options ('Case' for Accounting…).
  const { activeTypes: activeTicketTypes } = useTicketTypes();
  const canConverse = ticketingOn && (isNative || (Boolean(ticket?.freshserviceTicketId) && fsOn));
  // Parked (plans/PARKED_BUILD_PLAN.md): any origin, Standard role or higher
  // (the server refuses read-only members too).
  const canPark = Boolean(ticket) && meta?.actor?.workspaceRole !== 'readonly' && meta?.actor?.role !== 'readonly'
    && !['Deleted', 'Spam'].includes(ticket?.status) && baseStatusOf(statusDefs, ticket?.status) !== 'Resolved' && baseStatusOf(statusDefs, ticket?.status) !== 'Closed';
  const parkTicket = async (data) => {
    setParkBusy(true); setParkError(null);
    try {
      const res = await ticketsAPI.park(ticketId, data);
      setParkDialog(null);
      lastLocalMutationRef.current = Date.now();
      await fetchTicket({ silent: true });
      // QA 10-26 #2: say the wake time on the clock of the zone it wakes in.
      const zone = res?.data?.wakeZone;
      const wakeAt = res?.data?.park?.until;
      showToast('emerald', zone && wakeAt
        ? `Parked until ${formatParkDate(wakeAt, zone.timeZone)}, ${formatWakeTime(wakeAt, zone.timeZone)} ${zone.label}`
        : `Parked until ${new Date(`${data.until}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`);
    } catch (err) {
      setParkError(err.response?.data?.message || err.message || 'Could not park the ticket');
    } finally {
      setParkBusy(false);
    }
  };
  const unparkTicket = async () => {
    setParkBusy(true);
    try {
      await ticketsAPI.unpark(ticketId);
      lastLocalMutationRef.current = Date.now();
      await fetchTicket({ silent: true });
      showToast('emerald', 'Unparked — the ticket is back in the queue');
    } catch (err) {
      showToast('red', err.response?.data?.message || 'Could not unpark');
    } finally {
      setParkBusy(false);
    }
  };
  // Forward sends from the workspace mailbox over Graph; without a send-capable
  // mailbox the server refuses (400). meta.forwardAvailable tells us up front;
  // an older backend (no flag) keeps the old behaviour.
  const forwardAvailable = meta?.forwardAvailable !== false;
  // "Forward to <team>" (QA 09-25 item 6): enabled teams with an address only.
  const teamForwards = useMemo(
    () => (Array.isArray(meta?.teamForwards) ? meta.teamForwards.filter((t) => t && t.email) : []),
    [meta?.teamForwards],
  );
  const [teamForward, setTeamForward] = useState(null);
  // DS hand-over (Nov 2026): a hand-over team row offers "Hand over to <team>"
  // (forward, tell the requester, close) instead of "Forward to <team>".
  const [handOverTeam, setHandOverTeam] = useState(null);
  const canHandOver = Boolean(ticket) && ticketMayHandOver(ticket, meta, (st) => baseStatusOf(statusDefs, st));
  const pickerHandOverTeams = useMemo(() => (canHandOver ? pickerHandOverTeamsFrom(meta) : []), [canHandOver, meta]);
  // FS-born tickets take confirmed write-backs for assignee/status/priority/category.
  // Never while the workspace's FreshService is off: there is nothing to write to.
  const fsEditable = !isNative && Boolean(ticket?.freshserviceTicketId) && fsOn;
  // "Send and set status": every status this ticket can move to, bar the one it has.
  const sendStatusChoices = useMemo(
    () => ((canWrite || fsEditable) ? statusOptions.filter((st) => st !== ticket?.status) : []),
    [canWrite, fsEditable, statusOptions, ticket?.status],
  );
  // Page keys (Nov 2026): R reply, N note, ? the list; Ctrl+Shift+F the bigger
  // editor. Never while typing in a box or while a dialog is open. The handler
  // reads the latest state through a ref, so it is bound once.
  const pageKeysRef = useRef({});
  pageKeysRef.current = { singleKeys, canConverse, jumpToComposer, shortcutsOpen };
  useEffect(() => {
    const onKey = (e) => {
      const st = pageKeysRef.current;
      if (e.defaultPrevented || st.shortcutsOpen) return;
      const typing = Boolean(e.target?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]'));
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'F' || e.key === 'f')) {
        if (!st.canConverse || e.target?.closest?.('[aria-label="Reply composer"]')) return; // the composer handles its own
        e.preventDefault();
        setComposerExpanded((v) => !v);
        setTimeout(() => composerRef.current?.focus(), 0);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || typing || !st.singleKeys) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (key === '?') { e.preventDefault(); setShortcutsOpen(true); return; }
      if (!st.canConverse) return;
      if (key === 'r') { e.preventDefault(); st.jumpToComposer('reply'); }
      else if (key === 'n') { e.preventDefault(); st.jumpToComposer('note'); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  // Header Close (2 Oct 2026): any ticket that is not Closed yet, either origin.
  const canCloseFromHeader = Boolean(ticket) && (canWrite || fsEditable) && wsRole !== 'readonly'
    && meta?.actor?.workspaceRole !== 'readonly' && meta?.actor?.role !== 'readonly'
    && !['Deleted', 'Spam'].includes(ticket?.status) && baseStatusOf(statusDefs, ticket?.status) !== 'Closed';
  // Header Reopen (Dec 2026): a resolved or closed ticket, the people the
  // Status picker lets change it (and never a read-only member, like Close).
  const canReopenFromHeader = Boolean(ticket) && (canWrite || fsEditable) && wsRole !== 'readonly'
    && meta?.actor?.workspaceRole !== 'readonly' && meta?.actor?.role !== 'readonly'
    && !['Deleted', 'Spam'].includes(ticket?.status) && ticketTerminal;
  const closedStatusName = useMemo(
    () => (statusDefs || []).find((d) => d.baseStatus === 'Closed')?.name || 'Closed',
    [statusDefs],
  );
  const [closeConfirm, setCloseConfirm] = useState(false);
  // "Delete in FreshService" (2 Oct 2026): FS-born only, same people as the
  // TP delete (reviewer/admin); TP-born tickets keep their own Delete button.
  const canDeleteInFs = fsEditable && canReview && !['Deleted', 'Spam'].includes(ticket?.status);
  // Why this ticket cannot RECEIVE a merge (Phase MB1) — null when it can.
  // Same copy as the survivor radios in MergeTicketsModal.
  const mergeBlockedReason = !ticket ? null
    : isImported ? 'Imported from FreshService (read-only) — adopt it to edit, then merge'
      : !isNative ? MERGE_FS_BLOCKED_REASON
        : !ticketOpenLike ? MERGE_TERMINAL_BLOCKED_REASON
          : null;
  const fsUrl = ticket?.freshserviceTicketId && fsOn
    ? `https://${FRESHSERVICE_DOMAIN}/a/tickets/${ticket.freshserviceTicketId}`
    : null;
  // "Adopt to edit" (imported tickets): agents and admins, the same people the server allows.
  const canAdopt = Boolean(meta?.actor && (meta.actor.role === 'admin' || meta.actor.workspaceRole === 'admin' || meta.actor.technicianId));
  const [adopting, setAdopting] = useState(false);
  const [adoptError, setAdoptError] = useState(null);
  const adoptTicket = async () => {
    setAdopting(true);
    setAdoptError(null);
    try {
      const res = await ticketsAPI.adopt(ticketId);
      lastLocalMutationRef.current = Date.now();
      await fetchTicket({ silent: true });
      showToast('emerald', res?.data?.displayRef ? `Adopted — now ${res.data.displayRef}, editable here` : 'Adopted — editable here');
    } catch (err) {
      setAdoptError(err?.response?.data?.message || err?.message || 'The ticket could not be adopted');
    } finally {
      setAdopting(false);
    }
  };

  // At-a-glance approval state for the header (open > approved > rejected).
  const approvalSummary = useMemo(() => {
    const list = ticket?.approvals || [];
    if (!list.length) return null;
    const open = list.filter((a) => a.status === 'pending' || a.status === 'info_requested');
    if (open.length) return { label: open.length > 1 ? `Awaiting approval (${open.length})` : 'Awaiting approval', cls: 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-200 border-amber-200 dark:border-amber-500/30' };
    if (list.some((a) => a.status === 'approved')) return { label: 'Approved', cls: 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-200 border-emerald-200 dark:border-emerald-500/30' };
    if (list.some((a) => a.status === 'rejected')) return { label: 'Rejected', cls: 'bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-200 border-red-200 dark:border-red-500/30' };
    if (list.some((a) => a.status === 'closed')) return { label: 'Approval closed', cls: 'bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-200 border-sky-200 dark:border-sky-500/30' };
    return null;
  }, [ticket?.approvals]);

  // QA 12-01 add-on: an approver asked ME a question on this ticket's approval.
  // The ticket's approvals payload (GET /tickets/:id/approvals/messages) says
  // so in `waitingOnMe`; an older backend without it falls back to the app-wide
  // list. Asked again whenever the approvals change; fails silently.
  const hasOpenApproval = (ticket?.approvals || []).some((a) => a.status === 'pending' || a.status === 'info_requested');
  const [ticketWaiting, setTicketWaiting] = useState({ known: false, value: null });
  const { items: questionsForMe, refresh: refreshQuestionsForMe } = useApprovalsWaitingOnMe({ enabled: Boolean(workspaceId), workspaceId: workspaceId ?? null });
  useEffect(() => {
    if (!ticketId || !hasOpenApproval) { setTicketWaiting({ known: true, value: null }); return undefined; }
    let alive = true;
    setTicketWaiting((prev) => (prev.ticketId === ticketId ? prev : { known: false, value: null, ticketId }));
    Promise.resolve()
      .then(() => ticketsAPI.approvalMessages(ticketId))
      .then((res) => {
        if (!alive || !res || typeof res !== 'object' || !('waitingOnMe' in res)) return;
        const w = res.waitingOnMe;
        setTicketWaiting({ known: true, value: w && w.questionId !== null && w.questionId !== undefined ? w : null, ticketId });
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [ticketId, hasOpenApproval, ticket?.approvals]);
  const approvalQuestionForMe = useMemo(() => {
    if (ticketWaiting.known && (ticketWaiting.ticketId === undefined || ticketWaiting.ticketId === ticketId)) return ticketWaiting.value;
    const hit = (questionsForMe || []).filter((i) => String(i.ticketId) === String(ticketId));
    return hit.length ? hit[hit.length - 1] : null;
  }, [ticketWaiting, questionsForMe, ticketId]);
  // "Answer" (banner, or ?question= from the Approvals page): open the
  // Approvals tab at that question with the cursor in the answer box.
  const [focusApprovalQuestion, setFocusApprovalQuestion] = useState(() => {
    const q = searchParams.get('question');
    return q ? { questionId: q, key: `url-${q}` } : null;
  });
  const answerApprovalQuestion = useCallback(() => {
    if (!approvalQuestionForMe) return;
    setFocusApprovalQuestion({ questionId: approvalQuestionForMe.questionId, key: `banner-${approvalQuestionForMe.questionId}-${Date.now()}` });
    setPageTab('approvals');
  }, [approvalQuestionForMe]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- FS write-back confirmation flow (write-verify-then-mirror) ----
  const [fsConfirm, setFsConfirm] = useState(null); // { changes, payload, resolve?, reject? }
  const [fsBusy, setFsBusy] = useState(false);
  const [fsError, setFsError] = useState(null);
  const requestFsSync = useCallback((changes, payload) => new Promise((resolve, reject) => {
    setFsError(null);
    setFsConfirm({ changes, payload, resolve, reject });
  }), []);
  const runFsSync = async () => {
    if (!fsConfirm) return;
    setFsBusy(true);
    setFsError(null);
    try {
      const res = await ticketsAPI.fsUpdate(ticketId, fsConfirm.payload);
      celebrateClosed(fsConfirm.payload?.status);
      lastLocalMutationRef.current = Date.now();
      await fetchTicket({ silent: true });
      showToast('sky', 'Written to FreshService & verified ✓');
      // Resolve WITH the {success, data} envelope so the awaiting picker sees
      // data.aiOverride and can raise the "why the override?" prompt (QA 08-04 #9).
      fsConfirm.resolve?.(res);
      setFsConfirm(null);
    } catch (err) {
      // FS refused (or didn't accept the value) — nothing changed locally.
      setFsError(err.response?.data?.message || err.message || 'FreshService rejected the change');
      // A timeout can fire while the write actually lands (QA 231648) —
      // refetch so the page shows the TRUE state alongside the error.
      fetchTicket({ silent: true });
    } finally {
      setFsBusy(false);
    }
  };
  const cancelFsSync = () => {
    fsConfirm?.reject?.(new Error('cancelled'));
    setFsConfirm(null);
    setFsError(null);
  };
  // extra.handBack (QA 09-25 item 3) rides the write-back so the reason is kept.
  const fsAssign = useCallback((techId, extra = null) => {
    const tech = techId ? (meta?.technicians || []).find((t) => t.id === techId) : null;
    const groupMove = groupMoveFor(tech, ticket?.groupId, meta?.groups);
    return requestFsSync(
      [
        ...(groupMove ? [groupMove] : []),
        { field: 'Assignee', from: ticket?.assignedTech?.name || 'Unassigned', to: tech?.name || 'Unassigned' },
      ],
      { assignedTechId: techId, ...(extra?.handBack ? { handBack: extra.handBack } : {}), ...(extra?.confirmFamilyParent ? { confirmFamilyParent: true } : {}), ...(extra?.confirmOnLeave ? { confirmOnLeave: true } : {}) },
    );
  }, [requestFsSync, meta?.technicians, meta?.groups, ticket?.assignedTech?.name, ticket?.groupId]);

  // FS tickets often carry TP taxonomy only as names (tp_skill) — resolve them
  // against the canonical tree so the editable selects show the true value.
  const effectiveCategoryId = useMemo(() => {
    if (ticket?.internalCategoryId) return ticket.internalCategoryId;
    if (!ticket?.tpSkill) return '';
    return (meta?.categoryTree || []).find((c) => c.name === ticket.tpSkill)?.id || '';
  }, [ticket?.internalCategoryId, ticket?.tpSkill, meta?.categoryTree]);
  const effectiveSubcategoryId = useMemo(() => {
    if (ticket?.internalSubcategoryId) return ticket.internalSubcategoryId;
    if (!ticket?.tpSubskill || !effectiveCategoryId) return '';
    const top = (meta?.categoryTree || []).find((c) => c.id === effectiveCategoryId);
    return top?.subcategories.find((s) => s.name === ticket.tpSubskill)?.id || '';
  }, [ticket?.internalSubcategoryId, ticket?.tpSubskill, effectiveCategoryId, meta?.categoryTree]);

  // Prev/next within the queue ordering the user came from
  const navIds = useMemo(() => {
    try { return JSON.parse(sessionStorage.getItem('tp_ticket_nav') || '[]'); } catch { return []; }
  }, []);
  const navIndex = navIds.indexOf(ticketId);
  const prevId = navIndex > 0 ? navIds[navIndex - 1] : null;
  const nextId = navIndex >= 0 && navIndex < navIds.length - 1 ? navIds[navIndex + 1] : null;

  const conversationEntries = useMemo(() => {
    const entries = [...(ticket?.thread || [])];
    entries.sort((a, b) => new Date(a.occurredAt) - new Date(b.occurredAt));
    return entries;
  }, [ticket?.thread]);

  // Conversation stream: real MESSAGES only — the FS activity feed (workflow
  // executions, field sets) is excluded here and surfaces on History instead.
  const timeline = useMemo(() => {
    const conv = conversationEntries
      .filter(isConversationEntry)
      .map((e) => ({ kind: 'entry', at: new Date(e.occurredAt).getTime(), e }));
    if (conversationTab === 'replies') return conv.filter((i) => !i.e.isPrivate);
    if (conversationTab === 'notes') return conv.filter((i) => i.e.isPrivate === true);
    return conv;
  }, [conversationEntries, conversationTab]);

  // Long threads: keep the original request + the newest messages in view;
  // everything between folds behind a divider until asked for.
  const [showFolded, setShowFolded] = useState(false);
  // QA 10-14 #5: the opening e-mail folded to one line when it repeats the Description.
  const [openedOpening, setOpenedOpening] = useState(() => new Set());
  // Attachments tab → "Show in conversation": open Conversation (All, unfolded)
  // and bring the message into view with a short highlight.
  const jumpToEntry = useCallback(async (entryId) => {
    setPageTab('conversation');
    setConversationTab('all');
    setShowFolded(true);
    // Perf Phase 2D: a message older than the loaded pages is loaded first
    // (page by page, at most JUMP_MAX_PAGES), then brought into view.
    const current = latestTicketRef.current;
    if (current && current.id === ticketId && !(current.thread || []).some((e) => e.id === entryId)) {
      let before = current.threadPage?.hasEarlier ? current.threadPage.before : null;
      for (let i = 0; before && i < JUMP_MAX_PAGES; i += 1) {
        let data = null;
        try {
          data = (await ticketsAPI.threadPage(ticketId, before))?.data || null;
        } catch { break; }
        if (!data) break;
        const asked = before;
        setTicket((prev) => (prev && prev.id === ticketId ? prependEarlierPage(prev, data, asked) : prev));
        if ((data.entries || []).some((e) => e.id === entryId)) break;
        before = data.page?.hasEarlier ? data.page.before : null;
      }
    }
    setTimeout(() => {
      const el = document.getElementById(`entry-${entryId}`);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('ring-2', 'ring-primary/60');
      setTimeout(() => el.classList.remove('ring-2', 'ring-primary/60'), 1800);
    }, 150);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- setters are stable; setPageTab is defined above; the ticket is read from latestTicketRef
  }, [ticketId]);
  useEffect(() => { setShowFolded(false); }, [ticketId, conversationTab]);
  // @mentions: the server hands unseen ones over once (and marks them seen).
  useEffect(() => { setMentionNotice(null); setComposerMentions([]); setPinNextNote(false); }, [ticketId]);
  useEffect(() => {
    if (Array.isArray(ticket?.mentionsForMe) && ticket.mentionsForMe.length) setMentionNotice(ticket.mentionsForMe);
  }, [ticket?.mentionsForMe]);
  // Who a note can mention: the workspace's active agents, not the author.
  const mentionPeople = useMemo(() => (meta?.technicians || [])
    .filter((t) => t?.id && t.name && !t.assignableOnly && t.id !== meta?.actor?.technicianId)
    .map((t) => ({ id: t.id, name: t.name, photoUrl: t.photoUrl || null, away: t.away || null })), [meta?.technicians, meta?.actor?.technicianId]);
  const FOLD_THRESHOLD = 8;
  const KEEP_TAIL = 5;
  const folded = !showFolded && timeline.length > FOLD_THRESHOLD;
  const visibleTimeline = folded
    ? [timeline[0], ...timeline.slice(timeline.length - KEEP_TAIL)]
    : timeline;
  const foldedCount = timeline.length - 1 - KEEP_TAIL;

  // ---- Older messages (perf Phase 2D): the page opens on the newest 50 + the opening one ----
  const threadPage = ticket?.threadPage || null;
  const hasEarlier = Boolean(threadPage?.hasEarlier && threadPage?.before);
  const openingId = threadPage?.openingId ?? null;
  // "Load earlier messages" sits where the older pages go: before the first
  // shown message that is not the opening one. Folded, the fold row stands in.
  const loadEarlierAt = hasEarlier && !folded ? visibleTimeline.findIndex((item) => item.e.id !== openingId) : -1;
  // What a Replies / Notes filter is looking at: the shown messages it keeps (not the opening one).
  const loadedFilteredCount = timeline.filter((item) => item.e.id !== openingId).length;
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  // Screen-reader note after a load ("Loaded 50 earlier messages").
  const [earlierLoadedNote, setEarlierLoadedNote] = useState('');
  useEffect(() => { setEarlierLoadedNote(''); }, [ticketId]);
  const loadEarlierButtonRef = useRef(null);
  // Scroll + focus restore run on the commit that carries THIS prepend
  // (prependSeq), never on some other update of the thread (an SSE refetch).
  const pendingScrollRef = useRef(null);
  const [prependSeq, setPrependSeq] = useState(0);
  const loadEarlier = async () => {
    const before = threadPage?.before;
    if (!before || loadingEarlier) return;
    // Keep the message the reader is looking at exactly where it is on screen.
    const anchorId = loadEarlierAt >= 0 ? visibleTimeline[loadEarlierAt]?.e?.id : null;
    const anchorEl = anchorId !== null && anchorId !== undefined ? document.getElementById(`entry-${anchorId}`) : null;
    const anchor = anchorEl
      ? { id: anchorId, top: anchorEl.getBoundingClientRect().top, container: scrollParentOf(anchorEl) }
      : null;
    setLoadingEarlier(true);
    // What was asked for stays open: the longer list must not fold away.
    setShowFolded(true);
    try {
      const res = await ticketsAPI.threadPage(ticketId, before);
      const data = res?.data;
      if (data) {
        const shownIds = (data.entries || []).filter(isConversationEntry).map((e) => e.id);
        pendingScrollRef.current = { anchor, focusId: shownIds[shownIds.length - 1] ?? null };
        setTicket((prev) => (prev && prev.id === ticketId ? prependEarlierPage(prev, data, before) : prev));
        setPrependSeq((n) => n + 1);
        setEarlierLoadedNote(shownIds.length
          ? `Loaded ${shownIds.length} earlier message${shownIds.length === 1 ? '' : 's'}`
          : 'No earlier messages to show');
      }
    } catch (err) {
      showToast('red', err?.data?.message || err?.message || 'Could not load earlier messages');
    } finally {
      setLoadingEarlier(false);
    }
  };
  useLayoutEffect(() => {
    const pending = pendingScrollRef.current;
    if (!pending) return;
    pendingScrollRef.current = null;
    const { anchor, focusId } = pending;
    const el = anchor ? document.getElementById(`entry-${anchor.id}`) : null;
    const delta = el ? el.getBoundingClientRect().top - anchor.top : 0;
    if (delta) {
      const box = anchor.container;
      try {
        if (!box || box === document.scrollingElement || box === document.documentElement || box === document.body) window.scrollBy?.(0, delta);
        else box.scrollTop += delta;
      } catch { /* a page that cannot scroll keeps its place anyway */ }
    }
    // Focus stays on the button while there is more; when the last page came
    // in, it moves to the newest of the loaded messages (no jump: preventScroll).
    const button = loadEarlierButtonRef.current;
    if (button && document.body.contains(button)) {
      try { button.focus({ preventScroll: true }); } catch { /* ignore */ }
    } else if (focusId !== null) {
      try { document.getElementById(`entry-${focusId}`)?.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }, [prependSeq]);
  const loadEarlierRow = (
    <div className="flex justify-center" data-testid="load-earlier-row">
      {/* aria-disabled, not disabled: a disabled button drops keyboard focus mid-load. */}
      <button
        ref={loadEarlierButtonRef}
        type="button"
        onClick={loadEarlier}
        aria-disabled={loadingEarlier || undefined}
        aria-busy={loadingEarlier || undefined}
        data-testid="load-earlier"
        className="tp-focus-ring inline-flex w-full max-w-md items-center justify-center gap-1.5 rounded-lg border border-dashed border-input bg-card/80 px-3 py-2 text-xs font-semibold text-muted-foreground hover:border-primary/40 hover:bg-muted hover:text-foreground aria-disabled:opacity-70"
      >
        {loadingEarlier
          ? <Activity className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          : <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />}
        {loadingEarlier ? 'Loading earlier messages…' : 'Load earlier messages'}
        {!loadingEarlier && threadPage?.earlierCount > 0 && (
          <span className="font-normal text-muted-foreground/75">({threadPage.earlierCount} more)</span>
        )}
      </button>
    </div>
  );

  // History tab: audit activities + assignment episodes + AI triage, newest first
  const techNameById = useMemo(() => {
    const map = new Map();
    for (const t of meta?.technicians || []) map.set(t.id, t.name);
    return map;
  }, [meta?.technicians]);

  // Phase FW: the requester was swapped in from an agent's forward / Cc —
  // the first thread entry carrying rawPayload.forwarded tells the story.
  const forwardedIntake = useMemo(() => {
    const metas = (ticket?.thread || []).map((e) => forwardedMetaOf(e)).filter(Boolean);
    if (!metas.length) return null;
    return metas.find((m) => m.kind === 'forwarded_intake' || m.kind === 'forward' || m.kind === 'agent_cc') || metas[0];
  }, [ticket?.thread]);

  // History tab machine filter (TU-2): remembered per viewer, default ON.
  const [hideMachine, setHideMachine] = useState(() => readHideMachinePreference());
  const toggleHideMachine = useCallback(() => {
    setHideMachine((prev) => {
      writeHideMachinePreference(!prev);
      return !prev;
    });
  }, []);

  // Activity tab model (14 Sep overhaul): one normalised, deduplicated,
  // burst-folded list — see utils/ticketHistory.js.
  // Dates written into a row read in the page's zone (review round 1; the list says "Times in MT" once).
  // Always the viewer's zone (the same text where its clock matches the workspace's).
  // QA 12-17 #1: the zone follows the person (their choice, a Vacation Pulse
  // trip); a choice made in the account menu applies here at once.
  const viewerTime = useViewerTime(meta?.actor?.viewerTime || null);
  const historyZone = ticketZones({ profileZone: meta?.actor?.timeZone, viewerTime, workspaceZone: currentWorkspace?.defaultTimezone, ready: Boolean(meta) }).viewerZone;
  const historyItems = useMemo(() => buildHistoryItems({
    activities: ticket?.activities || [],
    assignmentEpisodes: ticket?.assignmentEpisodes || [],
    pipelineRuns: ticket?.pipelineRuns || [],
    workflowRuns: ticket?.workflowRuns || [],
    thread: ticket?.thread || [],
    techNameById,
    timeZone: historyZone,
  }), [ticket?.activities, ticket?.assignmentEpisodes, ticket?.pipelineRuns, ticket?.workflowRuns, ticket?.thread, techNameById, historyZone]);
  const techPhotoByName = useMemo(() => {
    const map = new Map();
    for (const t of meta?.technicians || []) if (t.name && t.photoUrl) map.set(String(t.name).trim().toLowerCase(), t.photoUrl);
    return map;
  }, [meta?.technicians]);
  const photoForName = useCallback((name) => techPhotoByName.get(String(name || '').trim().toLowerCase()) || null, [techPhotoByName]);

  const hiddenMachineCount = useMemo(() => countMachine(historyItems), [historyItems]);

  const subcategories = useMemo(() => {
    const top = (meta?.categoryTree || []).find((c) => c.id === effectiveCategoryId);
    return top?.subcategories || [];
  }, [meta, effectiveCategoryId]);
  // QA 12-01 #1: the field stays visible whenever the workspace has subcategories.
  const subcategoryField = useMemo(() => subcategoryFieldState(meta?.categoryTree, effectiveCategoryId), [meta?.categoryTree, effectiveCategoryId]);

  // Category picker scoped by the ticket's group (gap plan P2.3): categories
  // mapped to OTHER groups drop out; unmapped categories stay visible to all.
  // The current value is always kept so an off-scope pick never disappears.
  const scopedCategoryTree = useMemo(() => {
    const tree = meta?.categoryTree || [];
    const links = meta?.categoryGroupLinks || [];
    if (!links.length || !ticket?.groupId) return tree;
    const gid = String(ticket.groupId);
    const mapped = new Set(links.map((l) => l.categoryId));
    const allowed = new Set(links.filter((l) => l.groupId === gid).map((l) => l.categoryId));
    return tree.filter((c) => !mapped.has(c.id) || allowed.has(c.id) || c.id === effectiveCategoryId);
  }, [meta?.categoryTree, meta?.categoryGroupLinks, ticket?.groupId, effectiveCategoryId]);

  // One copy per file per message (2 Oct 2026): the FreshService conversation
  // sync used to attach FS's copy of a file the agent had just uploaded in
  // Ticket Pulse — same message, name and size. Keep the Ticket Pulse upload.
  const ticketAttachments = useMemo(() => {
    const seen = new Map();
    for (const a of ticket?.attachments || []) {
      const key = `${a.threadEntryId || 0}|${String(a.fileName || '').toLowerCase()}|${a.sizeBytes || 0}`;
      const prev = seen.get(key);
      if (!prev || (prev.source === 'freshservice' && a.source !== 'freshservice')) seen.set(key, a);
    }
    return [...seen.values()];
  }, [ticket?.attachments]);
  // 19 Oct 2026: a signature logo found on many tickets (`recurring`, from the server) still
  // shows where the e-mail places it, but is not counted or listed as a file of this ticket.
  const listedAttachments = useMemo(() => ticketAttachments.filter((a) => !a.recurring), [ticketAttachments]);

  const attachmentsByEntry = useMemo(() => {
    const map = new Map();
    for (const a of ticketAttachments) {
      if (!a.threadEntryId) continue;
      if (!map.has(a.threadEntryId)) map.set(a.threadEntryId, []);
      map.get(a.threadEntryId).push(a);
    }
    return map;
  }, [ticketAttachments]);

  // Ticket-level (description) image attachments — shown as an inline strip
  // under the description (QA 07-06 #9).
  const descriptionImages = useMemo(
    () => ticketAttachments.filter((a) => !a.threadEntryId && isImageAttachment(a)),
    [ticketAttachments],
  );
  // Pictures the description already shows in place are not repeated in the strip under it.
  const descriptionStripImages = useMemo(() => {
    const inBody = new Set(picturesShownInBody(descriptionImages, ticket?.description, ticket?.descriptionText).map((a) => a.id));
    return descriptionImages.filter((a) => !inBody.has(a.id) && !a.recurring);
  }, [descriptionImages, ticket?.description, ticket?.descriptionText]);
  // Non-image ticket-level files (invoices, docs) — a chip row under the
  // description so the original message's files live with the message, not
  // only in the sidebar (QA 07-08).
  const descriptionFiles = useMemo(
    () => ticketAttachments.filter((a) => !a.threadEntryId && !isImageAttachment(a)),
    [ticketAttachments],
  );

  // QA 11-24 #5: the ticket's files a forward can carry. Pictures a message
  // shows in place (and signature logos) are "pictures from the e-mail", left
  // out unless asked for.
  const inlinePictureIds = useMemo(() => {
    const ids = new Set();
    for (const a of picturesShownInBody(descriptionImages, ticket?.description, ticket?.descriptionText)) ids.add(a.id);
    for (const e of conversationEntries) {
      const pictures = (attachmentsByEntry.get(e.id) || []).filter(isImageAttachment);
      if (pictures.length === 0) continue;
      for (const a of picturesShownInBody(pictures, e.bodyHtml, e.bodyText || e.content)) ids.add(a.id);
    }
    return ids;
  }, [descriptionImages, ticket?.description, ticket?.descriptionText, conversationEntries, attachmentsByEntry]);
  // Files of internal notes / earlier forwards are set apart, never ticked by default (review 24 Nov 2026).
  const forwardGroups = useMemo(
    () => groupForwardAttachments(ticketAttachments, inlinePictureIds, conversationEntries),
    [ticketAttachments, inlinePictureIds, conversationEntries],
  );
  const forwardSelection = forwardPick || defaultForwardSelection(forwardGroups.files);

  // QA 11-24 #7: who wrote each incoming message, on this ticket.
  // Perf Phase 2D: older messages may not be loaded; the server lists the
  // forward recipients and Cc'd addresses on them (threadPage.participants).
  const earlierParticipants = ticket?.threadPage?.participants || null;
  const forwardRecipients = useMemo(() => {
    const set = forwardRecipientsOf(conversationEntries);
    for (const a of earlierParticipants?.forwardRecipients || []) { const b = bareEmail(a); if (b) set.add(b); }
    return set;
  }, [conversationEntries, earlierParticipants]);
  const ccAddresses = useMemo(() => {
    const set = ccAddressesOf(ticket, conversationEntries);
    for (const a of earlierParticipants?.ccAddresses || []) { const b = bareEmail(a); if (b) set.add(b); }
    return set;
  }, [ticket, conversationEntries, earlierParticipants]);
  const authorRoleFor = useCallback((e) => incomingAuthorRole(e, {
    requesterEmail: ticket?.requester?.email || '',
    forwardRecipients,
    ccAddresses,
  }), [ticket?.requester?.email, forwardRecipients, ccAddresses]);

  const techPhotoByEmail = useMemo(() => {
    const map = new Map();
    for (const t of meta?.technicians || []) {
      if (t.email && t.photoUrl) map.set(t.email.toLowerCase(), t.photoUrl);
    }
    return map;
  }, [meta?.technicians]);
  // Approver e-mails on the approval card read as names (23 Sep 2026).
  const nameForEmail = useCallback((email) => {
    const key = String(email || '').trim().toLowerCase();
    if (!key) return null;
    const hit = [...(meta?.technicians || []), ...(meta?.members || [])].find((p) => String(p?.email || '').toLowerCase() === key);
    return hit?.name && String(hit.name).toLowerCase() !== key ? hit.name : null;
  }, [meta?.technicians, meta?.members]);

  const photoFor = useCallback((entry) => {
    const email = entry.actorEmail ? String(entry.actorEmail).toLowerCase() : null;
    if (email && techPhotoByEmail.has(email)) return techPhotoByEmail.get(email);
    // Requester messages reuse the Entra photo fetched for the header.
    if (requesterPhoto && (
      (email && email === (requesterEmail || '').toLowerCase())
      || (!email && entry.authorType !== 'agent' && (entry.authorType === 'requester' || entry.incoming === true))
    )) {
      return requesterPhoto;
    }
    // Any other known participant: their own GAL photo (QA 07-10).
    if (email && participantPhotos[email]) return participantPhotos[email];
    return null;
  }, [techPhotoByEmail, requesterPhoto, requesterEmail, participantPhotos]);

  const applyChange = useCallback(async (field, fn, { undo = null, label = 'Saved' } = {}) => {
    setSavingField(field);
    lastLocalMutationRef.current = Date.now(); // own change — no self-flash
    let ok = false;
    try {
      await fn();
      ok = true;
      await fetchTicket({ silent: true });
      // Instant saves get an Undo (QA 07-06 #3): the toast holds the previous
      // value for ~5s and re-applies it through the same API on click.
      showToast('emerald', label, undo ? {
        undo: async () => {
          lastLocalMutationRef.current = Date.now();
          try {
            await undo();
            await fetchTicket({ silent: true });
            showToast('sky', 'Change undone');
          } catch (err) {
            showToast('red', err.response?.data?.message || err.message || 'Undo failed');
          }
        },
      } : {});
    } catch (err) {
      if (!ok) showToast('red', err.response?.data?.message || err.message || 'Change failed');
    } finally {
      setSavingField(null);
    }
    return ok; // true once the write itself landed (callers chain follow-ups on it)
  }, [fetchTicket, showToast]);

  // "Also for" additional requesters (Phase MR2): optimistic chip edit →
  // PATCH ccEmails (TP-born) or the FS write-back (FS-born, FS owns the
  // list); the silent refetch + the ticket-change SSE reconcile the server
  // truth. On failure the previous list comes back with the error toast.
  const canEditAlsoFor = Boolean(ticket) && (canWrite || fsEditable) && ticket.status !== 'Deleted';
  const saveAlsoFor = useCallback(async (next) => {
    const prev = Array.isArray(ticket?.ccEmails) ? ticket.ccEmails : [];
    setSavingField('alsoFor');
    lastLocalMutationRef.current = Date.now();
    setTicket((t) => (t ? { ...t, ccEmails: next } : t));
    try {
      if (isNative) await ticketsAPI.update(ticketId, { ccEmails: next });
      else await ticketsAPI.fsUpdate(ticketId, { ccEmails: next });
      await fetchTicket({ silent: true });
      showToast('emerald', next.length > prev.length ? 'Additional requester added — they now receive every reply' : 'Additional requesters updated');
    } catch (err) {
      setTicket((t) => (t ? { ...t, ccEmails: prev } : t));
      showToast('red', err.response?.data?.message || err.message || 'Could not update additional requesters');
    } finally {
      setSavingField(null);
    }
  }, [ticket?.ccEmails, isNative, ticketId, fetchTicket, showToast]);

  // Force this native ticket's pending/failed FreshService mirror to run now.
  const retryMirror = useCallback(async () => {
    setSavingField('mirror');
    lastLocalMutationRef.current = Date.now();
    try {
      const res = await ticketsAPI.retryMirror(ticketId);
      await fetchTicket({ silent: true });
      const d = res.data || {};
      if (d.inProgress) {
        showToast('sky', 'Mirroring in the background — this can take a minute when FreshService is busy');
      } else {
        showToast(d.remaining ? 'sky' : 'emerald', d.remaining ? `Mirror retried — ${d.remaining} still pending` : 'Mirrored to FreshService ✓');
      }
    } catch (err) {
      showToast('red', err.response?.data?.message || err.message || 'Mirror failed');
    } finally {
      setSavingField(null);
    }
  }, [ticketId, fetchTicket, showToast]);

  const downloadAttachment = useCallback((a) => {
    // 4.4.08: saved under the name people see (the vendor name when it has one).
    ticketsAPI.downloadAttachment(ticketId, a.id, attachmentName(a))
      .catch((err) => showToast('red', err.response?.data?.message || 'Download failed'));
  }, [ticketId, showToast]);

  // 4.4.08: a rename or revert on the Attachments tab shows everywhere at once
  // (chips, sidebar, preview); the server's activity row arrives on the next load.
  const attachmentRenamed = useCallback((attachmentId, fields) => {
    lastLocalMutationRef.current = Date.now();
    setTicket((prev) => (prev ? {
      ...prev,
      attachments: (prev.attachments || []).map((x) => (x.id === attachmentId ? { ...x, ...fields } : x)),
    } : prev));
    fetchTicket({ silent: true });
  }, [fetchTicket]);

  const isAdmin = meta?.actor?.kind === 'admin' || meta?.actor?.workspaceRole === 'admin';

  // Note editing (FR 08-07 #8): author-or-admin, internal notes only, never
  // system entries. Works on BOTH origins. Notes written in FreshService sync
  // in as 'private_note' — editable too since QA 09-23 #6 (Gaby could not
  // edit her own); their author e-mail is filled in when the thread loads.
  const actorEmail = String(meta?.actor?.email || '').toLowerCase();
  const canEditEntry = useCallback((e) => {
    if ((e?.eventType !== 'note' && e?.eventType !== 'private_note') || e?.authorType === 'system') return false;
    if (isAdmin) return true;
    const em = String(e?.actorEmail || '').toLowerCase();
    return Boolean(em && em === actorEmail);
  }, [isAdmin, actorEmail]);
  // Note deletion (QA 10-09 item 6): the author or an admin, Ticket Pulse
  // tickets only — the same rule the server applies (utils/noteDeleteRules).
  const actorReadOnly = meta?.actor?.workspaceRole === 'readonly' || meta?.actor?.role === 'readonly';
  const canDeleteEntry = useCallback((e) => canDeleteNoteEntry(e, {
    origin: ticket?.origin, isAdmin, actorEmail, readOnly: actorReadOnly,
  }), [ticket?.origin, isAdmin, actorEmail, actorReadOnly]);
  const editNote = useCallback(async (entryId, { bodyHtml, bodyText }) => {
    try {
      await ticketsAPI.updateNote(ticketId, entryId, { bodyHtml, bodyText });
    } catch (err) {
      showToast('red', err.response?.data?.message || 'Could not save the note');
      throw err; // keep the editor open with the draft
    }
    lastLocalMutationRef.current = Date.now();
    // Optimistic: swap the body + edited stamp in place, then silently refetch
    // for the server-derived truth (bodyText derivation, editedBy, history).
    const editedAt = new Date().toISOString();
    setTicket((prev) => (prev ? {
      ...prev,
      thread: (prev.thread || []).map((e) => (e.id === entryId
        ? { ...e, bodyHtml, bodyText, content: bodyText, editedAt, editedBy: actorEmail || e.editedBy }
        : e)),
    } : prev));
    fetchTicket({ silent: true });
    showToast('emerald', 'Note updated');
  }, [ticketId, actorEmail, fetchTicket, showToast]);

  const [deletingNoteId, setDeletingNoteId] = useState(null);
  const deleteNote = useCallback(async (entryId) => {
    setDeletingNoteId(entryId);
    try {
      await ticketsAPI.deleteNote(ticketId, entryId);
      lastLocalMutationRef.current = Date.now();
      await fetchTicket({ silent: true });
      showToast('emerald', 'Note deleted');
    } catch (err) {
      showToast('red', err.response?.data?.message || 'Could not delete note');
    } finally {
      setDeletingNoteId(null);
    }
  }, [ticketId, fetchTicket, showToast]);

  // Pinned notes (QA 12-07 #1): the workspace switch (meta), the people who can
  // add notes here (not read-only), and the notes pinned now (from the server).
  const pinnedNotesOn = meta?.pinnedNotesEnabled === true;
  const canPin = pinnedNotesOn && canConverse && !actorReadOnly;
  const pinnedNotes = useMemo(() => (pinnedNotesOn && Array.isArray(ticket?.pinnedNotes) ? ticket.pinnedNotes : []), [pinnedNotesOn, ticket?.pinnedNotes]);
  const pinnedEntryIds = useMemo(() => new Set(pinnedNotes.map((n) => n.entryId)), [pinnedNotes]);
  const [pinBusyId, setPinBusyId] = useState(null);
  const togglePin = useCallback(async (entryId, pin) => {
    setPinBusyId(entryId);
    try {
      if (pin) await ticketsAPI.pinNote(ticketId, entryId);
      else await ticketsAPI.unpinNote(ticketId, entryId);
      lastLocalMutationRef.current = Date.now();
      await fetchTicket({ silent: true });
      showToast('emerald', pin ? 'Note pinned to the top' : 'Note unpinned');
    } catch (err) {
      showToast('red', err.response?.data?.message || (pin ? 'Could not pin the note' : 'Could not unpin the note'));
    } finally {
      setPinBusyId(null);
    }
  }, [ticketId, fetchTicket, showToast]);

  const [previewAttachment, setPreviewAttachment] = useState(null);
  const [previewList, setPreviewList] = useState(null);
  // Preview image attachments/refs in a lightbox instead of forcing a download.
  // `list` = what ‹ › steps through (the Attachments tab passes its filter);
  // otherwise the ticket's files in conversation order.
  const previewImage = useCallback((a, list = null) => {
    if (!a) return;
    setPreviewList(Array.isArray(list) ? list : null);
    setPreviewAttachment(a);
  }, []);
  const previewItems = useMemo(() => {
    const at = new Map((ticket?.thread || []).map((e) => [e.id, new Date(e.occurredAt).getTime()]));
    const created = ticket?.createdAt ? new Date(ticket.createdAt).getTime() : 0;
    // A message the page has not loaded (perf Phase 2D) sorts by the file's own time.
    const when = (a) => {
      if (!a.threadEntryId) return created;
      return at.get(a.threadEntryId) ?? (a.createdAt ? new Date(a.createdAt).getTime() : 0);
    };
    return [...listedAttachments].sort((x, y) => (when(x) - when(y)) || (x.id - y.id));
  }, [listedAttachments, ticket?.thread, ticket?.createdAt]);
  // Resolve an inline "[Image: name]" reference to an attachment by file name
  // (case/space-insensitive) and preview it; fall back to a download if the
  // exact bytes aren't attached (e.g. an inline paste that didn't upload).
  // QA 11-24 #12: `resolved` is the clicked picture's own file (the message
  // knows which one it showed); the name lookup is only the fallback, and it
  // opened the FIRST file of that name on the ticket — with several
  // "image001.png" or "pasted-image-1.png", the wrong picture.
  const previewImageRef = useCallback((name, resolved = null) => {
    if (resolved && resolved.id !== undefined && resolved.id !== null) {
      setPreviewList(null);
      setPreviewAttachment(resolved);
      return;
    }
    const wanted = String(name || '').trim().toLowerCase();
    if (!wanted) return;
    const all = ticketAttachments;
    const hit = all.find((a) => String(a.fileName || '').trim().toLowerCase() === wanted)
      || all.find((a) => String(a.fileName || '').trim().toLowerCase().includes(wanted));
    if (hit) { setPreviewList(null); setPreviewAttachment(hit); } else showToast('sky', `No attachment named “${name}” on this ticket`);
  }, [ticketAttachments, showToast]);

  const attachmentInputRef = useRef(null);
  const [uploadProgress, setUploadProgress] = useState(null); // { pct, name, count } | null
  const uploadAttachments = async (picked) => {
    const files = Array.from(picked || []);
    if (files.length === 0) return;
    setSavingField('attachments');
    const label = files.length === 1 ? files[0].name : `${files.length} files`;
    setUploadProgress({ pct: 0, name: label, count: files.length });
    try {
      await ticketsAPI.uploadAttachments(ticketId, files, (pct) => setUploadProgress((p) => (p ? { ...p, pct } : p)));
      await fetchTicket({ silent: true });
      showToast('emerald', `${files.length} file${files.length === 1 ? '' : 's'} attached`);
    } catch (err) {
      showToast('red', err.response?.data?.message || err.message || 'Upload failed');
    } finally {
      setSavingField(null);
      setUploadProgress(null);
    }
  };

  const copyText = useCallback((text) => {
    navigator.clipboard?.writeText(text || '').then(
      () => showToast('emerald', 'Copied to clipboard'),
      () => showToast('red', 'Copy failed'),
    );
  }, [showToast]);

  // The short form (ticketpulse.bgcsaas.com/it/TP-1876) when the ticket and workspace allow it.
  const copyLink = () => copyText(ticketShortLink(
    (availableWorkspaces || []).find((w) => w.id === (ticket?.workspaceId ?? currentWorkspace?.id)) || currentWorkspace, ticket,
  ) || window.location.href);

  // Field-card pencils jump to the right-rail custom-fields editor: scroll it
  // into view and flash a short-lived ring so the eye lands on the right card.
  const customFieldsCardRef = useRef(null);
  const cfFlashTimerRef = useRef(null);
  const [cfCardFlash, setCfCardFlash] = useState(false);
  const focusCustomFields = useCallback(() => {
    customFieldsCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setCfCardFlash(true);
    clearTimeout(cfFlashTimerRef.current);
    cfFlashTimerRef.current = setTimeout(() => setCfCardFlash(false), 2400);
  }, []);
  useEffect(() => () => clearTimeout(cfFlashTimerRef.current), []);
  const notifyCopied = useCallback(() => showToast('emerald', 'Copied'), [showToast]);

  const cloneTicket = () => applyChange('clone', async () => {
    const res = await ticketsAPI.clone(ticketId);
    showToast('emerald', `Cloned as ${res.data.displayRef}`);
    goToTicket(res.data.id);
  });

  // QA 12-18 #4 (review round 1): "Assign to me" on a family parent asks the
  // family question first, like the assignee picker.
  const familyAsk = useFamilyParentConfirm();
  const pickUp = async () => {
    if (!confirmPickup) { setConfirmPickup(true); return; }
    setConfirmPickup(false);
    const me = meta.actor.technicianId;
    let extra = null;
    if (needsFamilyConfirm(ticket?.familyParent, ticket?.assignedTechId, me)) {
      if (!(await familyAsk.confirm(familyConfirmText(ticket.familyParent)))) return;
      extra = { confirmFamilyParent: true };
    }
    applyChange('pickup', () => (extra ? ticketsAPI.assign(ticketId, me, extra) : ticketsAPI.assign(ticketId, me)));
  };

  // After a delete, go back to the list the ticket was opened from — with its
  // filters (2 Oct 2026: deleting from a filtered view dropped every filter).
  // Only a /tickets address counts; anything else falls back to the queue.
  // QA 11-05 #4: then the list this tab last showed (sessionStorage, per
  // workspace), which survives a link, a new tab or a lost router state.
  const returnToQueue = (state) => {
    const target = backTo && /^\/tickets(?:[/?#]|$)/.test(backTo) && !backTo.startsWith(`/tickets/${ticketId}`)
      ? backTo
      : (readTicketList(workspaceId) || '/tickets');
    navigate(target, state ? { state } : undefined);
  };

  // Delete a TP-born ticket (soft-delete). Two-click confirm; navigates back to the queue.
  const deleteTicket = () => {
    if (!confirmDelete) { setConfirmDelete(true); return; }
    setConfirmDelete(false);
    applyChange('delete', async () => {
      await ticketsAPI.remove(ticketId);
      showToast('red', 'Ticket deleted');
      returnToQueue();
    });
  };

  // Delete an FS-born ticket IN FreshService (2 Oct 2026): FreshService first
  // (to its trash); Ticket Pulse marks it Deleted only after FS confirms. On a
  // refusal the dialog stays open with FreshService's reason.
  const confirmFsDelete = async () => {
    setFsDelete({ busy: true, error: null });
    lastLocalMutationRef.current = Date.now();
    try {
      await ticketsAPI.fsDelete(ticketId);
      setFsDelete(null);
      returnToQueue({ toast: { tone: 'emerald', message: `FreshService #${ticket?.freshserviceTicketId} deleted in FreshService` } });
    } catch (err) {
      setFsDelete({ busy: false, error: err.response?.data?.message || err.message || 'FreshService did not delete the ticket' });
    }
  };

  const [noiseMenuOpen, setNoiseMenuOpen] = useState(false);

  const [moreMenuAlign, setMoreMenuAlign] = useState('left');
  const noiseMenuRef = useRef(null);
  // "Also for" lives in a popover now (16 Sep 2026) — button + count, editor inside.
  const [alsoForOpen, setAlsoForOpen] = useState(false);
  const alsoForRef = useRef(null);
  const alsoForButtonRef = useRef(null);
  useEffect(() => {
    if (!alsoForOpen) return undefined;
    const onDoc = (e) => { if (alsoForRef.current && !alsoForRef.current.contains(e.target)) setAlsoForOpen(false); };
    // Escape closes and hands focus back to the button (QA 11-05 #8).
    const onKey = (e) => { if (e.key === 'Escape') { setAlsoForOpen(false); alsoForButtonRef.current?.focus(); } };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [alsoForOpen]);
  // A Delete armed inside More disarms when More closes (Dec 2026 fold).
  useEffect(() => { if (!noiseMenuOpen) setConfirmDelete(false); }, [noiseMenuOpen]);
  useEffect(() => {
    if (!noiseMenuOpen) return undefined;
    const onDoc = (e) => { if (noiseMenuRef.current && !noiseMenuRef.current.contains(e.target)) setNoiseMenuOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [noiseMenuOpen]);

  const setNoiseFlag = async (noise, resolve = false) => {
    setNoiseMenuOpen(false);
    setSavingField('noise');
    try {
      const res = await ticketsAPI.setNoise(ticketId, { noise, resolve });
      await fetchTicket({ silent: true });
      showToast('emerald', noise
        ? (res.data.resolved ? 'Flagged as noise & resolved' : 'Flagged as noise — hidden from the default queue')
        : 'Noise flag removed');
    } catch (err) {
      showToast('red', err.response?.data?.message || err.message || 'Change failed');
    } finally {
      setSavingField(null);
    }
  };

  // ---- Related tickets (accuracy-first): facts + clearly-labeled suggestions ----
  const [related, setRelated] = useState(null);
  const [dupeDismissed, setDupeDismissed] = useState(false);
  const relatedHasAny = Boolean(related && (related.sameRequester.length > 0 || related.requesterVolume || (related.nearDuplicates.length > 0 && !dupeDismissed) || related.similarByContent?.length > 0));
  // Header "N other tickets": with the ticket (perf Phase 2D), else from the Related read.
  const sameRequesterCount = Number(ticket?.sameRequesterCount ?? related?.sameRequesterCount ?? 0) || 0;
  // Related tab badge (30 Sep 2026): explicit relations only — parent, children,
  // links — facts, not suggestions. Perf Phase 2D: the badges come with the
  // ticket (relationCounts) and the family / links / tasks lists load only when
  // their tab opens — family and tasks each asked FreshService on every open.
  // Opening Related re-counts from the lists (FreshService's own parent/child
  // links included); a ticket without relationCounts (the counts failed) keeps
  // the old eager read.
  const [linkCountLive, setLinkCount] = useState(null);
  useEffect(() => { setLinkCount(null); setTaskOpenCount(null); }, [ticketId]);
  const linkCount = linkCountLive ?? ticket?.relationCounts?.links ?? 0;
  const taskOpenCount = taskOpenCountLive ?? ticket?.relationCounts?.openTasks ?? 0;
  const relationCountsMissing = Boolean(ticket) && (ticket.relationCounts?.links === null || ticket.relationCounts?.links === undefined);
  const tasksCountMissing = Boolean(ticket) && (ticket.relationCounts?.openTasks === null || ticket.relationCounts?.openTasks === undefined);
  const wantLinkLists = pageTab === 'links' || relationCountsMissing;
  useEffect(() => {
    if (!wantLinkLists) return undefined;
    let cancelled = false;
    const safe = (fn) => Promise.resolve().then(fn).catch(() => null);
    Promise.all([safe(() => ticketsAPI.family(ticketId)), safe(() => ticketsAPI.links(ticketId))])
      .then(([f, l]) => {
        if (cancelled || (!f && !l)) return;
        const fam = f?.data?.data || f?.data || {};
        const links = Array.isArray(l?.data) ? l.data : [];
        // Each related ticket once (14 Oct 2026): a FreshService child is also a
        // "parent of" link, and five children read as 10.
        const ids = new Set([
          ...(fam.parent ? [fam.parent.id] : []),
          ...(fam.children || []).map((c) => c.id),
          ...links.map((x) => x.other?.id).filter(Boolean),
        ]);
        setLinkCount(ids.size);
      });
    return () => { cancelled = true; };
  }, [ticketId, ticket?.updatedAt, wantLinkLists]);
  // Open tasks before the tab is opened, only when the ticket came without the count.
  useEffect(() => {
    if (!tasksCountMissing || pageTab === 'tasks') return undefined;
    let cancelled = false;
    Promise.resolve().then(() => ticketsAPI.tasks(ticketId)).then((t) => {
      const tasks = t?.data?.data || t?.data;
      if (!cancelled && Array.isArray(tasks)) setTaskOpenCount(tasks.filter((x) => x.status !== 'done').length);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [ticketId, tasksCountMissing, pageTab]);

  // ---- Verified solutions in this category (QA 09-22 #6) ----
  const [solutions, setSolutions] = useState(null);
  useEffect(() => {
    let cancelled = false;
    setSolutions(null);
    ticketsAPI.solutions(ticketId)
      .then((res) => { if (!cancelled) setSolutions(res.data); })
      .catch(() => { if (!cancelled) setSolutions({ items: [], scope: null, hasCategory: false }); });
    return () => { cancelled = true; };
  }, [ticketId, ticket?.internalCategoryId, ticket?.internalSubcategoryId, ticket?.solutionVerifiedAt]);
  const [solutionPrompt, setSolutionPrompt] = useState(null); // { note }
  // Parked (plans/PARKED_BUILD_PLAN.md)
  const [parkDialog, setParkDialog] = useState(null); // null | { initial }
  const [parkBusy, setParkBusy] = useState(false);
  const [parkError, setParkError] = useState(null);
  const [parkSuggestion, setParkSuggestion] = useState(null);
  const [parkSuggestionDismissed, setParkSuggestionDismissed] = useState(false);
  // HR notices: the date the notice states, read strictly (null when unclear).
  const parkSuggestionKey = ticket && !ticket.parkedUntil && canPark ? `${ticketId}:${ticket.status}` : null;
  useEffect(() => {
    if (!parkSuggestionKey) { setParkSuggestion(null); return undefined; }
    let alive = true;
    ticketsAPI.parkSuggestion(ticketId)
      .then((res) => { if (alive) setParkSuggestion(res?.data || null); })
      .catch(() => { if (alive) setParkSuggestion(null); });
    return () => { alive = false; };
  }, [parkSuggestionKey, ticketId]);
  const setSolutionFlag = async (verified, note = null) => {
    setSolutionPrompt(null);
    setSavingField('solution');
    try {
      await ticketsAPI.setSolution(ticketId, { verified, note });
      await fetchTicket({ silent: true });
      showToast('emerald', verified
        ? 'Marked as a verified solution — it now shows up for tickets in this category'
        : 'Verified-solution mark removed');
    } catch (err) {
      showToast('red', err.response?.data?.message || err.message || 'Change failed');
    } finally {
      setSavingField(null);
    }
  };
  // Bumped after a merge from the Related card so the list re-reads.
  const [relatedNonce, setRelatedNonce] = useState(0);
  // Perf Phase 2D: related tickets are the Related tab's — read when it opens
  // (the header's "N other tickets" rides on the ticket as sameRequesterCount).
  // Once per ticket (and again after a merge from the card, fresh).
  const relatedLoadedRef = useRef(null);
  const relatedTabOpen = pageTab === 'links';
  useEffect(() => { setRelated(null); relatedLoadedRef.current = null; }, [ticketId]);
  useEffect(() => {
    if (!relatedTabOpen) return undefined;
    const key = `${ticketId}:${relatedNonce}`;
    if (relatedLoadedRef.current === key) return undefined;
    let cancelled = false;
    setRelated(null);
    try { setDupeDismissed(Boolean(sessionStorage.getItem(`tp_dupe_dismiss_${ticketId}`))); } catch { /* no-op */ }
    ticketsAPI.related(ticketId, { fresh: relatedNonce > 0 })
      .then((res) => { if (!cancelled) { relatedLoadedRef.current = key; setRelated(res.data); } })
      .catch(() => { if (!cancelled) setRelated({ sameRequester: [], nearDuplicates: [], similarByContent: [] }); });
    return () => { cancelled = true; };
  }, [ticketId, relatedNonce, relatedTabOpen]);
  // Merge from the Related card (17 Oct 2026): this ticket must be able to
  // receive a merge (Ticket Pulse–born, Open or Pending — mergeRules) and the
  // person a reviewer or admin; any related ticket of either origin can go in.
  const mergeableHere = (r) => Boolean(ticket) && canReview && ticketingOn
    && !mergeSurvivorBlockedReason(ticket, statusDefs)
    && r.id !== ticket.id && !['Deleted', 'Spam'].includes(r.status);
  const afterRelatedMerge = ({ source, fsDelete }) => {
    lastLocalMutationRef.current = Date.now();
    setRelatedNonce((n) => n + 1);
    fetchTicket({ silent: true });
    if (fsDelete && !fsDelete.deleted) {
      showToast('red', `${source.displayRef} was merged, but FreshService did not delete it: ${fsDelete.error || 'unknown reason'}`, { duration: 7000 });
    } else {
      showToast('emerald', `${source.displayRef} merged into ${ticket.displayRef}${fsDelete?.deleted && fsOn ? ' and deleted in FreshService' : ''}`);
    }
  };
  const dismissDupes = () => {
    try { sessionStorage.setItem(`tp_dupe_dismiss_${ticketId}`, '1'); } catch { /* no-op */ }
    setDupeDismissed(true);
  };

  // ---- Watch subscriptions: per category/group, never per ticket ----
  const [watchSubs, setWatchSubs] = useState([]);
  const loadWatchSubs = useCallback(() => {
    ticketsAPI.listWatchSubscriptions().then((res) => setWatchSubs(res.data || [])).catch(() => {});
  }, []);
  useEffect(() => { loadWatchSubs(); }, [loadWatchSubs]);
  const watchingCategory = Boolean(ticket?.internalCategoryId && watchSubs.some(
    (s) => s.scopeType === 'category' && [ticket.internalCategoryId, ticket.internalSubcategoryId].includes(s.categoryId),
  ));
  const watchingGroup = Boolean(ticket?.groupId && watchSubs.some(
    (s) => s.scopeType === 'group' && String(s.groupId) === String(ticket.groupId),
  ));
  const toggleWatch = async (scopeType) => {
    const watching = scopeType === 'category' ? watchingCategory : watchingGroup;
    setSavingField(`watch-${scopeType}`);
    try {
      await ticketsAPI.setWatchSubscription({
        scopeType,
        categoryId: scopeType === 'category' ? ticket.internalCategoryId : null,
        groupId: scopeType === 'group' ? String(ticket.groupId) : null,
        watch: !watching,
        notifyRequesterReply: true,
      });
      loadWatchSubs();
      showToast('emerald', watching
        ? `Stopped watching this ${scopeType}`
        : `Watching this ${scopeType} — emails on new tickets & requester replies`);
    } catch (err) {
      showToast('red', err.response?.data?.message || err.message);
    } finally {
      setSavingField(null);
    }
  };

  // ---- Reply templates ----
  const [templates, setTemplates] = useState([]);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const templatesRef = useRef(null);
  const loadTemplates = useCallback(() => {
    ticketsAPI.listTemplates().then((res) => setTemplates(res.data || [])).catch(() => {});
  }, []);
  useEffect(() => { loadTemplates(); }, [loadTemplates]);
  useEffect(() => {
    if (!templatesOpen) return undefined;
    const onDoc = (e) => { if (templatesRef.current && !templatesRef.current.contains(e.target)) setTemplatesOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [templatesOpen]);
  const insertTemplate = (template) => {
    // QA 09-18 #4: templates may carry the greeting placeholders too.
    const addition = fillGreetingPlaceholders(template.bodyHtml || String(template.bodyText || '').replace(/\n/g, '<br>'), greetingCtx());
    setTemplatesOpen(false);
    setTemplateQuery('');
    // Nov 2026: into a draft, the template goes where the caret is, not at the end.
    if (composerText.trim() && composerRef.current?.insertHtml) { composerRef.current.insertHtml(addition); return; }
    setComposerBody(addition);
    setComposerText(htmlToText(addition));
    setTimeout(() => composerRef.current?.focus(), 0);
  };
  const shownTemplates = useMemo(() => {
    const q = templateQuery.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((t) => `${t.name} ${t.bodyText || ''}`.toLowerCase().includes(q));
  }, [templates, templateQuery]);
  // "Quote in reply": selected text from the thread, as a quote in the composer.
  const quoteIntoComposer = (text) => {
    const esc = document.createElement('div');
    esc.textContent = text;
    const html = `<blockquote>${esc.innerHTML.replace(/\n+/g, '<br>')}</blockquote><p><br></p>`;
    if (!composerText.trim() && composerMode === 'note') switchComposerMode('reply');
    setTimeout(() => {
      if (composerRef.current?.insertHtml) composerRef.current.insertHtml(html);
      else { setComposerBody((b) => `${b}${html}`); setComposerText((t) => `${t}\n${text}`); }
      composerSectionRef.current?.scrollIntoView?.({ behavior: 'auto', block: 'center' });
    }, 30);
  };
  const saveTemplate = async () => {
    const name = templateName.trim();
    if (!name || !composerText.trim()) return;
    try {
      await ticketsAPI.createTemplate({
        name,
        bodyText: composerText.trim(),
        bodyHtml: isRichContent(composerBody) ? composerBody : null,
      });
      setTemplateName('');
      loadTemplates();
      showToast('emerald', `Template “${name}” saved for the workspace`);
    } catch (err) {
      showToast('red', err.response?.data?.message || err.message);
    }
  };
  const removeTemplate = async (template) => {
    try {
      await ticketsAPI.removeTemplate(template.id);
      loadTemplates();
    } catch (err) {
      showToast('red', err.response?.data?.message || err.message);
    }
  };

  // ---- Quick notes: canned INTERNAL notes, scoped by top category (QA 07-06 #12) ----
  const [quickNotes, setQuickNotes] = useState([]);
  const [quickNotesOpen, setQuickNotesOpen] = useState(false);
  const quickNotesRef = useRef(null);
  useEffect(() => {
    ticketsAPI.listQuickNotes().then((res) => setQuickNotes(res.data || [])).catch(() => {});
  }, []);
  useEffect(() => {
    if (!quickNotesOpen) return undefined;
    const onDoc = (e) => { if (quickNotesRef.current && !quickNotesRef.current.contains(e.target)) setQuickNotesOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [quickNotesOpen]);
  // Unscoped notes always show; scoped notes only on tickets in one of their top categories.
  const visibleQuickNotes = useMemo(() => quickNotes.filter((n) =>
    !(n.internalCategoryIds || []).length
    || (effectiveCategoryId && n.internalCategoryIds.includes(effectiveCategoryId)),
  ), [quickNotes, effectiveCategoryId]);
  // Which editor the composer shows: the new one only for people who switched
  // it on, and only for internal notes for now.
  const ComposerEditor = newEditorOn ? TiptapEditor : RichTextEditor;
  const requesterFirstName = String(ticket?.requester?.name || '').trim().split(/\s+/)[0] || '';
  // What "complete as I type" may offer on this ticket: the person's own sent
  // phrases, then the templates (replies) or quick notes (notes).
  const completionPhrases = useMemo(() => {
    if (!newEditorOn || !completionOn) return [];
    const source = composerMode === 'note' ? visibleQuickNotes : templates;
    return phrasesFor({ firstName: requesterFirstName, extraTexts: source.map((t) => fillGreetingPlaceholders(String(t.bodyText || ''), greetingCtx())) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newEditorOn, completionOn, composerMode, visibleQuickNotes, templates, requesterFirstName, phraseTick, ticket?.id]);
  const composerSlashItems = useMemo(() => {
    if (composerMode === 'note') {
      return visibleQuickNotes.map((n) => ({ id: `q${n.id}`, name: n.name, hint: String(n.bodyText || '').slice(0, 70), html: n.bodyHtml || String(n.bodyText || '').replace(/\n/g, '<br>') }));
    }
    // Templates may carry the greeting placeholders: filled for this ticket, as the Templates button does.
    return templates.map((t) => ({ id: `t${t.id}`, name: t.name, hint: String(t.bodyText || '').slice(0, 70), html: fillGreetingPlaceholders(t.bodyHtml || String(t.bodyText || '').replace(/\n/g, '<br>'), greetingCtx()) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerMode, visibleQuickNotes, templates, ticket?.id]);
  const insertQuickNote = (note) => {
    const addition = note.bodyHtml || String(note.bodyText || '').replace(/\n/g, '<br>');
    const joined = composerText.trim() ? `${composerBody}<p><br></p>${addition}` : addition;
    setComposerBody(joined);
    setComposerText(htmlToText(joined));
    setQuickNotesOpen(false);
    setTimeout(() => composerRef.current?.focus(), 0);
  };

  // ---- Forward mode ----
  const [forwardTo, setForwardTo] = useState([]);

  // Resolution reason (Simorgh C4): a Security-category ticket moving to a
  // Resolved/Closed-base status asks why first; everything else is unchanged.
  const [resolvePrompt, setResolvePrompt] = useState(null); // { next, prev, field }
  // `onDone(ok)` (optional) learns whether the status change actually landed —
  // false when the resolution-reason prompt is cancelled or the write fails.
  // A laptop return ticket asks what happened to each laptop first (22 Dec 2026).
  const [laptopReturn, setLaptopReturn] = useLaptopReturn({ ticketId, enabled: isNative, refreshToken: ticket?.updatedAt });
  const [laptopPrompt, setLaptopPrompt] = useState(null); // { then } closes the ticket after it, {} only records
  useEffect(() => { setLaptopPrompt(null); }, [ticketId]);
  const laptopsWaiting = laptopReturn?.state === 'open' && laptopReturn.items.some((i) => i.status === 'PENDING');
  const changeStatusGated = (next, prev, field = 'status', { onDone = null, laptopsDone = false } = {}) => {
    if (laptopsWaiting && !laptopsDone && !ticketTerminal && isTerminalStatus(statusDefs, next)) {
      setLaptopPrompt({ then: () => changeStatusGated(next, prev, field, { onDone, laptopsDone: true }), cancel: () => onDone?.(false) });
      return;
    }
    if (isTerminalStatus(statusDefs, next) && ticketNeedsResolutionReason(ticket)) {
      setResolvePrompt({ next, prev, field, onDone });
      return;
    }
    applyChange(field, () => ticketsAPI.setStatus(ticketId, next), {
      label: `Status → ${next}`,
      undo: () => ticketsAPI.setStatus(ticketId, prev),
    }).then((ok) => onDone?.(ok));
  };
  const cancelResolveReason = () => {
    resolvePrompt?.onDone?.(false);
    setResolvePrompt(null);
  };
  const confirmResolveReason = ({ resolutionReason, resolutionNote, verifiedSolution = false }) => {
    const { next, prev, field, onDone } = resolvePrompt;
    setResolvePrompt(null);
    applyChange(field, () => ticketsAPI.setStatus(ticketId, next, { resolutionReason, resolutionNote }), {
      label: `Status → ${next} · ${reasonLabel(resolutionReason)}`,
      undo: () => ticketsAPI.setStatus(ticketId, prev),
    }).then((ok) => onDone?.(ok));
    // "Mark as a verified solution" on the resolve dialog (QA 09-22 #6): the
    // note doubles as "what fixed it".
    if (verifiedSolution) {
      ticketsAPI.setSolution(ticketId, { verified: true, note: resolutionNote })
        .then(() => fetchTicket({ silent: true }))
        .catch(() => null);
    }
  };
  // Header Close: TP-born confirms in-app, FS-born goes through the FreshService
  // write-back confirm; both return to the list the ticket was opened from.
  const closedToast = () => ({ toast: { tone: 'emerald', message: `${ticket?.displayRef || 'Ticket'} closed` } });
  const closeFromHeader = () => {
    // The laptop popup is the confirmation there: never two in a row.
    if (canWrite && laptopsWaiting) { confirmCloseTp(); return; }
    if (canWrite) { setCloseConfirm(true); return; }
    requestFsSync([{ field: 'Status', from: ticket.status, to: 'Closed' }], { status: 'Closed' })
      .then(() => returnToQueue(closedToast()))
      .catch(() => {});
  };
  const confirmCloseTp = () => {
    setCloseConfirm(false);
    changeStatusGated(closedStatusName, ticket?.status, 'resolve', {
      onDone: (ok) => { if (ok) returnToQueue(closedToast()); },
    });
  };
  // Header Reopen (Dec 2026): exactly what picking the workspace's Open status
  // in the sidebar Status picker does — TP-born through changeStatusGated (Undo
  // toast, same audit), FS-born through the FreshService write-back confirm.
  // The server clears a hand-over marker on reopen, as it does for the picker.
  // The system "Open" first (isSystem with base Open, or the name Open), then
  // any other Open-base status the ticket may take.
  const reopenStatusName = useMemo(() => {
    const allowed = (st) => statusOptions.includes(st);
    const sys = (statusDefs || []).find((d) => d.baseStatus === 'Open' && d.isSystem && allowed(d.name));
    if (sys) return sys.name;
    if (allowed('Open')) return 'Open';
    return statusOptions.find((st) => baseStatusOf(statusDefs, st) === 'Open') || 'Open';
  }, [statusOptions, statusDefs]);
  const reopenFromHeader = () => {
    const prev = ticket.status;
    if (canWrite) changeStatusGated(reopenStatusName, prev, 'status');
    else requestFsSync([{ field: 'Status', from: prev, to: reopenStatusName }], { status: reopenStatusName }).catch(() => {});
  };
  // Team forward's "Resolve as forwarded": resolves true only once the ticket
  // really is resolved (reason prompt confirmed + write landed).
  const resolveTicketConfirmed = () => new Promise((done) => {
    changeStatusGated('Resolved', ticket?.status, 'resolve', { onDone: done });
  });

  const startSubjectEdit = () => {
    setSubjectDraft(ticket.subject || '');
    setEditingSubject(true);
  };
  // Inline pencils (both origins since Phase ET4): TP-born saves directly,
  // FS-born routes through the FreshService write-back confirm.
  const commitSubject = () => {
    setEditingSubject(false);
    const next = subjectDraft.trim();
    if (next && next !== ticket.subject) {
      if (isNative) applyChange('subject', () => ticketsAPI.update(ticketId, { subject: next }));
      else requestFsSync([{ field: 'Subject', from: ticket.subject, to: next }], { subject: next }).catch(() => {});
    }
  };

  const startDescriptionEdit = () => {
    const html = ticket.description || ticket.descriptionText || '';
    setDescriptionDraft({ html, text: ticket.descriptionText || '' });
    setEditingDescription(true);
  };
  const commitDescription = () => {
    setEditingDescription(false);
    const html = descriptionDraft.html;
    if (html === (ticket.description || ticket.descriptionText || '')) return; // untouched
    if (isNative) applyChange('description', () => ticketsAPI.update(ticketId, { description: html }));
    else requestFsSync([{ field: 'Description', from: ticket.descriptionText?.slice(0, 70) || '—', to: descriptionDraft.text?.slice(0, 70) || '—' }], { description: html }).catch(() => {});
  };

  // Edit ticket modal (Phase ET3): requester / subject / description in one
  // dialog. TP-born → one PATCH with the changed fields; FS-born → the same
  // FsSyncConfirm flow every other FS write-back uses (write, verify, mirror).
  const submitTicketEdit = async (payload, changes) => {
    if (isNative) {
      lastLocalMutationRef.current = Date.now();
      await ticketsAPI.update(ticketId, payload);
      await fetchTicket({ silent: true });
      showToast('emerald', 'Ticket updated');
    } else {
      await requestFsSync(changes, payload); // resolves once FreshService confirmed; rejects 'cancelled' on dismiss
    }
    setEditOpen(false);
  };

  // What goes with the message: the files the agent attached, and the pasted
  // pictures still in the text (one taken out again is not sent — QA 12-14 #1).
  const composerSendFiles = () => [...composerFiles, ...pastedInBody(composerPastedRef.current, composerBody, composerText)];
  // Pictures the draft names but this browser no longer holds (review round 1).
  const lostPictures = picturesReady && draftRestored ? missingPictures(composerPasted, composerBody, '') : [];
  const clearComposerPictures = () => {
    setComposerPasted([]);
    setDraftRestored(false);
    pendingPastedRef.current.clear();
    lastStashSigRef.current = '';
    forgetPastedPictures(ticketId);
  };
  // `opts.thenStatus`: after a successful send, set this status too (the
  // split button and Ctrl+Shift+Enter). Called with a click event otherwise.
  const sendComposer = async (opts) => {
    const thenStatus = opts && typeof opts.thenStatus === 'string' ? opts.thenStatus : null;
    const mentionOk = Boolean(opts && opts.mentionOk === true);
    const body = composerText.trim();
    // @mentions only exist in internal notes; one inside a reply means note
    // text is about to be e-mailed. Ask first.
    if (composerMode === 'reply' && !mentionOk && /class="[^"]*tp-mention/.test(composerBody)) {
      setMentionInReplyConfirm({ thenStatus });
      return;
    }
    setMentionInReplyConfirm(false);
    setSendMenuOpen(false);
    // Undo send: hold a reply for 5 seconds. A second send (Ctrl+Enter, the
    // button) while it waits sends at once.
    const immediate = Boolean(opts && opts.immediate === true);
    if (pendingSend && !immediate) { const held = pendingSend.opts; setPendingSend(null); sendNowRef.current?.({ ...held, immediate: true }); return; }
    if (composerMode === 'reply' && undoSendOn && !immediate && body) {
      setPendingSend({ until: Date.now() + 5000, ticketId, opts: { ...(thenStatus ? { thenStatus } : {}), mentionOk: true } });
      setHeldDraftNotice(false);
      // Marked straight away (the stash is otherwise debounced): a tab closed in
      // the next moment must come back saying "this was not sent".
      try { localStorage.setItem(draftKey, JSON.stringify({ body: composerBody, cc: composerCc, mode: 'reply', savedAt: Date.now(), held: true, ...(replyTarget ? { replyTo: replyTarget } : {}) })); } catch { /* storage unavailable */ }
      return;
    }
    setHeldDraftNotice(false);
    const statusBefore = ticket?.status;
    if (composerMode === 'forward') {
      if (forwardTo.length === 0) {
        showToast('red', 'Add at least one destination email to forward to');
        return;
      }
      setIsSending(true);
      try {
        // QA 11-16: the note's HTML rides along so its links survive, and the
        // staged files go with the forward (they were Reply/Note only).
        // QA 11-24 #5: the ticket's own files that are ticked go too.
        const includeAttachmentIds = forwardAttachmentIds(forwardSelection, ticketAttachments);
        const forwardFiles = composerSendFiles();
        const res = await ticketsAPI.forward(ticketId, {
          to: forwardTo,
          note: body,
          ...(isRichContent(composerBody) ? { noteHtml: composerBody } : {}),
          ...(forwardFiles.length ? { files: forwardFiles } : {}),
          ...(includeAttachmentIds.length ? { includeAttachmentIds } : {}),
          // Only when the agent ticked a file under "From internal notes".
          ...(includesInternal(includeAttachmentIds, forwardGroups.internal) ? { includePrivateAttachments: true } : {}),
        });
        const sentFiles = composerFiles.length + includeAttachmentIds.length;
        setComposerBody('');
        setComposerText('');
        setForwardTo([]);
        setForwardPick(null);
        setComposerFiles([]);
        clearComposerPictures();
        setComposerExpanded(false);
        try { localStorage.removeItem(draftKey); } catch { /* no-op */ }
        await fetchTicket({ silent: true });
        const failedNote = failedFilesMessage(res?.data?.attachmentsFailed);
        if (failedNote) showToast('red', `Forwarded to ${forwardTo.join(', ')}. ${failedNote}`, { duration: 8000 });
        else showToast('emerald', `Thread forwarded to ${forwardTo.join(', ')}${sentFiles ? ` · ${sentFiles} file${sentFiles === 1 ? '' : 's'}` : ''}`);
      } catch (err) {
        showToast('red', err.response?.data?.message || err.message || 'Forward failed');
      } finally {
        setIsSending(false);
      }
      return;
    }
    if (!body) return;
    setIsSending(true);
    lastLocalMutationRef.current = Date.now();
    let sendResult = null;
    let pinOutcome = null; // 'pinned', or why pinning the new note failed
    try {
      const payload = {
        bodyText: body,
        ...(isRichContent(composerBody) ? { bodyHtml: composerBody } : {}),
        files: composerSendFiles(),
        idempotencyKey: idemKeyRef.current,
      };
      if (composerMode === 'reply' && replyTarget) {
        // QA 11-24 #8: to that person only. The server checks the address is
        // the sender of that message and never puts the requester in.
        sendResult = await ticketsAPI.reply(ticketId, {
          ...payload,
          cc: composerCc,
          replyToEntryId: replyTarget.entryId,
          replyToEmail: replyTarget.email,
        });
        heldFlushRef.current = null;
      } else if (composerMode === 'reply') {
        // Subject override only when the agent actually changed it (SN5);
        // the server keeps the [TP-n] token either way. FS-born never sends one.
        const subjectDraft = composerSubject.trim();
        const subjectOverride = isNative && subjectDraft && subjectDraft !== (ticket?.replySubjectDefault || '')
          ? subjectDraft
          : null;
        // Name what the agent took OFF the Cc row (QA 09-09 #6). The server
        // unions the ticket's "Also for" list back in as a safety net, so a
        // removal it cannot see reads as an omission and the address is mailed
        // anyway — which is exactly how Marcus's removed Cc still got the mail.
        // Only meaningful once the row was actually seeded; otherwise there was
        // nothing on screen to remove.
        const ccRemoved = removedAdditionalRequesters;
        sendResult = await ticketsAPI.reply(ticketId, {
          ...payload,
          cc: composerCc,
          ...(ccRemoved.length ? { ccRemoved } : {}),
          ...(subjectOverride ? { subject: subjectOverride } : {}),
        });
        heldFlushRef.current = null;
      } else {
        const lower = body.toLowerCase();
        const mentions = composerMentions
          .filter((p) => lower.includes(`@${String(p.name).toLowerCase()}`))
          .map((p) => p.id);
        sendResult = await ticketsAPI.note(ticketId, { ...payload, ...(mentions.length ? { mentions } : {}) });
        setComposerMentions([]);
        // QA 12-07 #1: the pin toggle was on. The note is posted either way;
        // a failed pin only says so.
        if (pinNextNote && canPin) {
          const newEntryId = sendResult?.data?.entry?.id;
          try {
            if (!newEntryId) throw new Error('The note has no id to pin');
            await ticketsAPI.pinNote(ticketId, newEntryId);
            pinOutcome = 'pinned';
          } catch (err) {
            pinOutcome = err?.response?.data?.message || err?.message || 'Pinning failed';
          }
        }
        setPinNextNote(false);
      }
      idemKeyRef.current = newIdempotencyKey();
      // "Complete as I type" learns from what this person sends (kept in this browser only).
      if (newEditorOn && completionOn) { rememberSentText(body, { firstName: requesterFirstName }); setPhraseTick((n) => n + 1); }
      setComposerBody('');
      setComposerText('');
      setComposerCc([]);
      setComposerFiles([]);
      clearComposerPictures();
      setComposerSubject('');
      setSubjectOpen(false);
      setComposerExpanded(false);
      noteOriginRef.current = false;
      setNoteToReplyNotice(false);
      try { localStorage.removeItem(draftKey); } catch { /* no-op */ }
      await fetchTicket({ silent: true });
      if (thenStatus && thenStatus !== statusBefore) {
        // Same paths as the Status field: Ticket Pulse tickets change here,
        // FreshService tickets go through the FreshService confirm.
        if (canWrite) changeStatusGated(thenStatus, statusBefore, 'status');
        else requestFsSync([{ field: 'Status', from: statusBefore, to: thenStatus }], { status: thenStatus }).catch(() => {});
        setSendStatusPref(thenStatus);
        Promise.resolve().then(() => uiPreferencesAPI?.set?.('composer.sendStatus', thenStatus)).catch(() => {});
      }
      const ccNote = composerMode === 'reply' && composerCc.length ? ` (+${composerCc.length} Cc)` : '';
      const fileNote = composerFiles.length ? ` · ${composerFiles.length} file${composerFiles.length === 1 ? '' : 's'}` : '';
      const failedNote = failedFilesMessage(sendResult?.data?.attachmentsFailed);
      const sentTo = composerMode === 'reply' && replyTarget ? (replyTarget.name || replyTarget.email) : null;
      if (sentTo) setReplyTarget(null);
      if (failedNote) showToast('red', `${composerMode === 'reply' ? 'Reply posted' : 'Note added'}. ${failedNote}`, { duration: 8000 });
      else if (sentTo) showToast('emerald', `Reply sent to ${sentTo}${ccNote}${fileNote}. The requester was not included.`);
      else if (pinOutcome && pinOutcome !== 'pinned') showToast('amber', `Internal note added${fileNote}. Pinning it failed: ${pinOutcome}`, { duration: 6000 });
      else showToast('emerald', composerMode === 'reply' ? `Reply posted — requester emailed${ccNote}${fileNote}` : `Internal note added${pinOutcome === 'pinned' ? ' and pinned to the top' : ''}${fileNote}`);
    } catch (err) {
      showToast('red', err.response?.data?.message || err.message || 'Send failed');
    } finally {
      setIsSending(false);
    }
  };

  sendNowRef.current = sendComposer;
  // While a reply waits, keep what would be sent, so leaving the ticket can send it.
  if (pendingSend && pendingSend.ticketId === ticketId) {
    const text = composerText.trim();
    const subjectDraft = composerSubject.trim();
    const subjectOverride = isNative && subjectDraft && subjectDraft !== (ticket?.replySubjectDefault || '') ? subjectDraft : null;
    heldFlushRef.current = text ? {
      ticketId,
      draftKey,
      displayRef: ticket?.displayRef || 'the ticket',
      thenStatus: canWrite ? (pendingSend.opts?.thenStatus || null) : null,
      request: {
        bodyText: text,
        ...(isRichContent(composerBody) ? { bodyHtml: composerBody } : {}),
        files: composerSendFiles(),
        idempotencyKey: idemKeyRef.current,
        cc: composerCc,
        ...(replyTarget
          ? { replyToEntryId: replyTarget.entryId, replyToEmail: replyTarget.email }
          : {
            ...(removedAdditionalRequesters.length ? { ccRemoved: removedAdditionalRequesters } : {}),
            ...(subjectOverride ? { subject: subjectOverride } : {}),
          }),
      },
    } : null;
  } else if (!pendingSend) {
    heldFlushRef.current = null;
  }

  // Header toolbar (16 Sep 2026): quiet icon buttons whose label appears at xl.
  const secondaryActionClass = 'tp-focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-muted-foreground hover:border-blue-300 dark:hover:border-blue-500/40 hover:text-blue-700 dark:hover:text-blue-200';
  const moreItemClass = 'tp-focus-ring flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-foreground/85 hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:text-blue-700 dark:hover:text-blue-200';
  const pipelineRuns = ticket?.pipelineRuns || [];
  // One time-zone rule for every absolute time on this page (QA 12-14 #2,
  // review round 1): the viewer's zone (technician zone; the Vancouver default
  // yields to a different browser zone), its short label only when its clock is
  // not the workspace's, the workspace time and city in the tooltip. Until the
  // page's meta (who is looking) has loaded, the workspace zone: no flash of the
  // browser's zone first.
  const headerZones = ticketZones({ profileZone: meta?.actor?.timeZone, viewerTime, workspaceZone: currentWorkspace?.defaultTimezone, ready: Boolean(meta) });
  // The same rule for the page's own times (the provider below covers its children).
  const pageTime = makeTicketTime(headerZones);
  const withPageTime = (node) => <TicketTimeProvider zones={headerZones}>{node}</TicketTimeProvider>;
  const headerCreated = viewerWhen(ticket?.createdAt, headerZones);
  const headerResolved = viewerWhenOnce(ticket?.resolvedAt, headerZones);
  const headerLastActivity = viewerWhenOnce(ticket?.lastActivityAt, headerZones);
  // "Assign to me" (Dec 2026, was the header's "Pick up this ticket"): an
  // UNASSIGNED ticket that is still open and not handed over to another team.
  // One rule for every pick-up surface (utils/assignToMe).
  const canAssignToMe = mayAssignToMe({ ticket, canWrite, technicianId: meta?.actor?.technicianId, statusDefs });
  const assignToMeButton = canAssignToMe ? (
    <button
      type="button"
      onClick={pickUp}
      onBlur={() => setConfirmPickup(false)}
      disabled={savingField === 'pickup'}
      data-testid="assign-to-me"
      className="tp-focus-ring mt-1.5 inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-xs font-medium text-primary hover:underline disabled:opacity-60"
    >
      {savingField === 'pickup' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />}
      {confirmPickup ? 'Confirm: assign to me?' : 'Assign to me'}
    </button>
  ) : null;

  // ---- Header action row fold (Dec 2026): buttons fold into More instead of
  // wrapping; the chips move to the created line first (hooks/useActionFold).
  // Close folds only beside Reopen (a resolved ticket) — and first there.
  const closeFoldable = canCloseFromHeader && canReopenFromHeader;
  // Turn into an article only counts once the Knowledge check has answered
  // yes — never as a zero width while it is still out.
  const showArticle = useCanManageKnowledge(Boolean(ticket?.solutionVerifiedAt)) === true;
  const foldAvailable = [
    ...(closeFoldable ? ['close'] : []),
    ...(isNative && canReview ? ['delete'] : []),
    'noise',
    ...(canConverse ? ['macros'] : []),
    ...(showArticle ? ['article'] : []),
    'solution',
  ];
  const {
    rowRef: actionRowRef, actionsRef: actionButtonsRef, chipsRef: chipsMeasureRef, pagerRef,
    folded: foldedKeys, chipsOnRow, measuring: foldMeasuring, narrow: actionRowNarrow, overflowing: actionRowOverflowing,
  } = useActionFold({
    available: foldAvailable,
    resetKey: ticketId,
    // A label that changes width (Unmark noise, Verified solution) re-measures.
    remeasureKey: `${ticket?.isNoise ? 1 : 0}-${ticket?.solutionVerifiedAt ? 1 : 0}-${showArticle ? 1 : 0}`,
    // Resolved / closed: Close, Mark as noise and Mark as solution fold first.
    order: ticketTerminal ? FOLD_ORDER_CLOSED : FOLD_ORDER,
    // Delete's "Confirm delete" is wider: hold the row still while it is armed,
    // and never cache that width.
    frozen: confirmDelete,
    noMeasure: confirmDelete ? ['delete'] : [],
  });
  const isFolded = (key) => foldedKeys.includes(key);
  // An armed Delete disarms when it leaves the row.
  const deleteFolded = isFolded('delete');
  useEffect(() => { setConfirmDelete(false); }, [deleteFolded]);
  const [foldMacro, setFoldMacro] = useState(null);
  // A macro confirm belongs to its ticket: opening another one closes it.
  useEffect(() => { setFoldMacro(null); }, [ticketId]);
  // The row's Macros and the folded "Macros ›" in More report the same way.
  const onMacroApplied = (result) => {
    setFoldMacro(null);
    lastLocalMutationRef.current = Date.now();
    fetchTicket({ silent: true });
    const failed = (result?.steps || []).filter((s) => !s.ok);
    // 6 Nov 2026: a skipped step (e.g. a close a Security ticket can't take
    // without a reason) is said too, so nobody reads "applied" as "closed".
    const skipped = (result?.steps || []).filter((s) => s.ok && s.skipped);
    showToast(failed.length || skipped.length ? 'amber' : 'emerald', failed.length
      ? `Macro applied with ${failed.length} failed step${failed.length === 1 ? '' : 's'}`
      : skipped.length
        ? `Macro applied; skipped: ${skipped.map((s) => s.summary || s.type).join(', ')}${skipped.length === 1 && skipped[0].reason ? ` (${skipped[0].reason})` : ''}`
        : `Macro "${result?.macro?.name || ''}" applied`);
  };

  // ---- AI assignment: pending suggestion + live-run modal ----
  const aiPendingRun = pipelineRuns.find((r) => r.status === 'completed' && r.decision === 'pending_review') || null;
  const aiRecs = useMemo(() => {
    const rec = aiPendingRun?.recommendation;
    const list = Array.isArray(rec?.recommendations) ? rec.recommendations : Array.isArray(rec) ? rec : [];
    return list.slice(0, 3);
  }, [aiPendingRun]);
  const aiSuggestionForPicker = aiPendingRun && aiRecs[0]
    ? {
      runId: aiPendingRun.id,
      state: 'suggested',
      techId: aiRecs[0].techId ?? null,
      techName: aiRecs[0].techName || null,
      score: typeof aiRecs[0].score === 'number' ? aiRecs[0].score : null,
    }
    : pipelineRuns.some((r) => r.status === 'running') ? { state: 'analyzing' }
      : pipelineRuns.some((r) => r.status === 'queued') ? { state: 'queued' } : null;

  // QA 12-07 #2: Back is an icon button leading the title row (it was a page
  // row of its own above the header). Same return address as before.
  const backGoesToHistory = Boolean(backTo || window.history.state?.idx > 0);
  const backLabel = backGoesToHistory ? 'Back' : 'Back to the queue';
  const backButton = (
    <button
      type="button"
      onClick={() => {
        // Priority: explicit return address (state.from) → real browser
        // back when there IS in-app history (covers every surface that
        // links here without wiring state) → /tickets for direct opens.
        // QA 11-05 #4: a direct open with no history still finds the
        // tab's last filtered list before the bare queue.
        if (backTo) navigate(backTo);
        else if (window.history.state?.idx > 0) navigate(-1);
        else navigate(readTicketList(workspaceId) || '/tickets');
      }}
      aria-label={backLabel}
      title={backLabel}
      data-testid="ticket-back"
      className="tp-focus-ring print-hide inline-flex h-8 w-8 flex-none items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-primary"
    >
      <ArrowLeft className="h-[18px] w-[18px]" aria-hidden="true" />
    </button>
  );
  // The queue's ‹ n / m ›, at the end of the action row.
  const queueNav = navIndex >= 0 ? (
    <span className="inline-flex items-center gap-0.5" data-testid="queue-nav">
      <button
        type="button"
        onClick={() => prevId && goToTicket(prevId)}
        disabled={!prevId}
        aria-label="Previous ticket"
        title="Previous ticket in the queue"
        className="tp-focus-ring inline-flex h-8 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-primary disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
      </button>
      <span className="px-0.5 text-xs tabular-nums text-muted-foreground/75">{navIndex + 1} / {navIds.length}</span>
      <button
        type="button"
        onClick={() => nextId && goToTicket(nextId)}
        disabled={!nextId}
        aria-label="Next ticket"
        title="Next ticket in the queue"
        className="tp-focus-ring inline-flex h-8 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-primary disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <ChevronRight className="h-4 w-4" aria-hidden="true" />
      </button>
    </span>
  ) : null;
  // The type / origin / mirror / AI chips (QA 12-07 #2): on the action row
  // when there is room, else as text on the created line (HeaderChipsText).
  const headerChips = ticket ? (
    <>
      <TypeBadge type={ticket.ticketType} compact />
      <OriginChip origin={ticket.origin} />
      {ticket.isExternal && <ExternalChip />}
      <MirrorBadge
        ticket={ticket}
        fsUrl={isNative && ticket.freshserviceTicketId ? fsUrl : null}
        onRetry={isNative && isAdmin && ['pending', 'error'].includes(ticket.mirrorState) ? retryMirror : null}
        busy={savingField === 'mirror'}
        fsEnabled={fsOn}
      />
      <ProvenanceChip ticket={ticket} iconOnly />
      <StateChip state={ticket.stateChip} />
      {approvalSummary && (
        <button
          type="button"
          onClick={() => setPageTab('approvals')}
          title="View approvals"
          className={`tp-focus-ring inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${approvalSummary.cls}`}
        >
          <Stamp className="w-3 h-3" aria-hidden="true" /> {approvalSummary.label}
        </button>
      )}
      {ticket.isNoise && (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-muted text-muted-foreground border border-border">{isGroupedCopy ? 'Grouped' : 'Noise'}</span>
      )}
      {/* Requester sentiment (AI, team-safe: requester state only).
        Neutral is the default state — only the actionable ends
        get a chip, so it means something when one appears. */}
      {ticket.sentiment === 'frustrated' && (
        <span
          title={`Requester sounds frustrated in their recent messages (AI classification${ticket.sentimentComputedAt ? `, ${timeAgo(ticket.sentimentComputedAt)}` : ''}). Describes the requester, never the agent.`}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-50 dark:bg-red-500/15 text-red-700 dark:text-red-200 border border-red-200 dark:border-red-500/30"
        >
          <Flame className="w-3 h-3" aria-hidden="true" /> Requester frustrated
        </span>
      )}
      {ticket.sentiment === 'positive' && (
        <span
          title={`Requester sounds positive in their recent messages (AI classification${ticket.sentimentComputedAt ? `, ${timeAgo(ticket.sentimentComputedAt)}` : ''}).`}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-500/30"
        >
          <Smile className="w-3 h-3" aria-hidden="true" /> Requester positive
        </span>
      )}
    </>
  ) : null;
  // Hand-over line (Dec 2026): who handed it over, by name — the same helper
  // as the locked Assignee card, so the two never disagree.
  const handedOverByLabel = ticket?.handedOverTo ? handedOverByName(ticket.handedOverBy, meta?.technicians || []) : '';
  // "Created … by <name>" only when an agent wrote it for someone else.
  const createdByOther = ticketCreatedByOther(ticket);

  // One time-zone rule for every absolute time on this page (review round 1).
  return withPageTime(
    <div className="tp-tickets-backdrop tp-dock-shift min-h-screen md:pl-[var(--tp-rail-w,58px)] print:pl-0">
      <div className="print-hide"><AppHeader activePage="tickets" /></div>

      {/* pb clears the mobile bottom tab bar (QA 07-06 #11) */}
      <main className={applyWidth('max-w-7xl mx-auto px-4 sm:px-6 py-6 pb-36 md:pb-6 animate-fadeIn', layoutWidth)}>
        {/* QA 12-07 #2: no page row above the header any more. Back leads the
            title row inside the card; the queue arrows end the action row. */}
        {isLoading ? (
          <div className="tp-card rounded-xl p-16 flex items-center justify-center relative">
            {/* Back is there while the ticket loads, as the old page row was. */}
            <span className="absolute left-3 top-3">{backButton}</span>
            <Activity className="w-8 h-8 animate-spin text-blue-600 dark:text-blue-300" aria-label="Loading ticket" />
          </div>
        ) : loadError ? (
          <div className="tp-card rounded-xl p-8 text-center relative">
            <span className="absolute left-3 top-3">{backButton}</span>
            <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-2" aria-hidden="true" />
            <p className="text-foreground/85">{loadError}</p>
          </div>
        ) : ticket && (
          <>
            {/* Header — subtle generated artwork behind it (light + dark variants, index.css .tp-ticket-header) */}
            <div className={`tp-card tp-ticket-header rounded-xl p-4 sm:p-5 mb-4 relative ${holidayFrame}`}>
              <div className="tp-dock-single lg:grid lg:grid-cols-[minmax(0,1fr)_clamp(300px,24vw,420px)] lg:gap-5">
                <div className="min-w-0">
                  {/* Row 1 (16 Sep 2026): the subject IS the top — big priority and
                      status badges on the right. */}
                  {/* Phone (12 Oct 2026): badges on their own line above the subject, so
                      the subject has the full width instead of one word a line. */}
                  {/* QA 12-07 #2: Back leads the title row (on a phone it leads the
                      badge line on top), and the created line sits beside the
                      title, wrapping under it when the title is long. */}
                  <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-1 gap-y-2.5 sm:flex sm:flex-wrap sm:items-start sm:gap-y-3">
                    <span className="order-1 -ml-1.5 inline-flex sm:-mt-px">{backButton}</span>
                    <div className="order-3 col-span-2 min-w-0 sm:order-2 sm:flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5" data-testid="ticket-title-row">
                        {editingSubject ? (
                          <input
                            autoFocus
                            value={subjectDraft}
                            onChange={(e) => setSubjectDraft(e.target.value)}
                            onBlur={commitSubject}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitSubject();
                              if (e.key === 'Escape') setEditingSubject(false);
                            }}
                            aria-label="Edit subject"
                            className="tp-focus-ring w-full text-lg sm:text-xl font-bold text-foreground bg-card border border-blue-300 dark:border-blue-500/40 rounded-lg px-2 py-1"
                          />
                        ) : (
                          <h1
                            onMouseEnter={liveChanges.subject ? () => ackChange('subject') : undefined}
                            onClick={isPhone ? () => setSubjectFull((v) => !v) : undefined}
                            // Phone: clamped to two lines; a tap expands it and the full subject is in the tooltip.
                            title={isPhone && !subjectFull ? ticket.subject || undefined : undefined}
                            className={`min-w-0 max-w-full text-lg sm:text-xl font-bold text-foreground leading-snug group rounded-lg transition-all ${subjectFull ? '' : 'max-sm:line-clamp-2'} ${
                              liveChanges.subject ? 'ring-2 ring-amber-300 dark:ring-amber-500/50 bg-amber-50 dark:bg-amber-500/15 px-1.5' : ''
                            }`}
                          >
                            {/* QA 10-09 #8: the number leads the title. QA 11-05 #7:
                              quieter (nobody remembers numbers; the subject is the
                              headline) but still selectable, and a click copies it —
                              agents read it out on calls. */}
                            {ticket.displayRef && (
                              <span
                                role="button"
                                tabIndex={0}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  // A drag-select keeps the selection instead of copying.
                                  if (window.getSelection?.()?.toString()) return;
                                  copyText(ticket.displayRef);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); copyText(ticket.displayRef); }
                                }}
                                title={`${ticket.displayRef} — click to copy`}
                                className="tp-focus-ring mr-2 inline-block cursor-copy select-text rounded align-baseline text-sm sm:text-base font-medium tabular-nums text-muted-foreground hover:text-primary"
                                data-testid="ticket-ref"
                              >{ticket.displayRef}</span>
                            )}
                            {ticket.subject || '(no subject)'}
                            {canConverse && ticket.status !== 'Deleted' && (
                              <button
                                onClick={startSubjectEdit}
                                aria-label="Edit subject"
                                className="tp-focus-ring ml-2 p-1 rounded text-muted-foreground/50 hover:text-blue-600 dark:hover:text-blue-300 align-middle"
                              >
                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </h1>
                        )}
                        {/* QA 11-05 #7: the opened date leads, in Pacific time with its
                          age; last activity / resolved read once each. QA 12-07 #2:
                          small and muted beside the title (under it when the title is
                          long); "by <name>" only when an agent wrote it for someone
                          else. Exact times in the tooltips. */}
                        {!editingSubject && (
                          <p className="text-xs leading-relaxed text-muted-foreground" data-testid="ticket-dates">
                            <span className="whitespace-nowrap">
                            Created{' '}
                              <time dateTime={ticket.createdAt} title={headerCreated.title} className="text-foreground/80" data-testid="ticket-created">
                                {headerCreated.text}
                              </time>
                              {' · '}{agoWords(ticket.createdAt)}
                            </span>
                            {createdByOther ? <> <span className="whitespace-nowrap" data-testid="ticket-created-by">by <span className="text-foreground/80">{createdByOther}</span></span></> : null}
                            {ticket.resolvedAt ? (
                              <>
                                {' · '}
                                <span className="whitespace-nowrap">
                                resolved{' '}
                                  <time dateTime={ticket.resolvedAt} title={headerResolved.title} data-testid="ticket-resolved">{headerResolved.text}</time>
                                </span>
                              </>
                            ) : null}
                            {ticket.lastActivityAt ? (
                              <>
                                {' · '}
                                <span className="whitespace-nowrap">
                                last activity{' '}
                                  <time dateTime={ticket.lastActivityAt} title={headerLastActivity.title} data-testid="ticket-last-activity">{headerLastActivity.text}</time>
                                </span>
                              </>
                            ) : null}
                            {/* Dec 2026 fold: the chips that do not fit on the
                                action row read here as quiet text. */}
                            {!chipsOnRow && (
                              <HeaderChipsText
                                ticket={ticket}
                                fsUrl={isNative && ticket.freshserviceTicketId ? fsUrl : null}
                                onRetry={isNative && isAdmin && ['pending', 'error'].includes(ticket.mirrorState) ? retryMirror : null}
                                busy={savingField === 'mirror'}
                                fsEnabled={fsOn}
                                approvalSummary={approvalSummary}
                                onOpenApprovals={() => setPageTab('approvals')}
                                isGroupedCopy={isGroupedCopy}
                              />
                            )}
                          </p>
                        )}
                      </div>
                      {/* FreshService switch: "Imported from FreshService" (Off) or
                          "Adopted from FreshService #n on <date>" — one quiet line. */}
                      {(metaLoaded || isAdoptedTicket(ticket)) && <FsProvenanceLine
                        ticket={ticket}
                        fsEnabled={fsOn}
                        canAdopt={canAdopt && ticket.status !== 'Deleted'}
                        onAdopt={adoptTicket}
                        adopting={adopting}
                        error={adoptError}
                      />}
                      {ticket.parkedUntil ? (
                        <ParkLine
                          park={ticket.park}
                          parkedUntil={ticket.parkedUntil}
                          wakeZone={ticket.parkZone || null}
                          canEdit={canPark}
                          busy={parkBusy}
                          onExtend={() => { setParkError(null); setParkDialog({ initial: ticket.park || { until: ticket.parkedUntil } }); }}
                          onUnpark={unparkTicket}
                        />
                      ) : (canPark && !parkSuggestionDismissed && (
                        <ParkSuggestion
                          suggestion={parkSuggestion}
                          onUse={() => { setParkError(null); setParkDialog({ initial: { kind: 'until_date', until: parkSuggestion.until, reason: parkSuggestion.reason, suggestedUntil: parkSuggestion.until } }); }}
                          onDismiss={() => setParkSuggestionDismissed(true)}
                        />
                      ))}
                    </div>
                    {/* Phone: the badges share the top line with Back. */}
                    <div className="order-2 flex flex-shrink-0 flex-row flex-wrap items-center gap-2 sm:order-3 sm:ml-2 sm:flex-col sm:flex-nowrap sm:items-end">
                      <div
                        onMouseEnter={() => { ackChange('status'); ackChange('priority'); }}
                        className={`flex items-center gap-2 rounded-xl transition-all max-sm:flex-wrap max-sm:gap-1 ${
                          liveChanges.status || liveChanges.priority ? 'ring-2 ring-amber-300 dark:ring-amber-500/50 bg-amber-50 dark:bg-amber-500/15 p-1' : ''
                        }`}
                      >
                        <PriorityBadge priority={ticket.priority} segment={urgentClock.badge} note={urgentClock.text || undefined} still={Boolean(urgentClock.button || urgentClock.badge?.tone === 'done')} className={phoneBadgeClass} />
                        {/* Parked reads "Parked" (FreshService still sees Pending). */}
                        <StatusBadge status={ticket.parkedUntil ? 'Parked' : ticket.status} tone={ticket.parkedUntil ? 'slate' : statusToneFromDefs(statusDefs, ticket.status)} className={phoneBadgeClass} />
                        {ticket.solutionVerifiedAt && <SolutionMark withLabel className="ml-1" />}
                        {/* 22 Dec 2026: the Urgent clock lives in this row, never on one of its own. */}
                        <UrgentClockSpoken text={urgentClock.text} done={urgentClock.badge?.tone === 'done'} />
                        {urgentClock.button && <UrgentAckButton {...urgentClock.button} text={urgentClock.text} />}
                      </div>
                      {/* Dec 2026: "Pick up this ticket" left the header — it is
                          "Assign to me" under the Assignee picker (and first in
                          the phone assign sheet) now. */}
                    </div>
                  </div>

                  {/* Quick actions (16 Sep 2026, v2): the everyday ones stay in the
                      row — Edit, Delete, Mark as noise, Macros, Close ticket — and
                      the utilities (Print, Copy link, Clone, Merge, Split) live
                      behind More. QA 12-07 #2: the type / mirror / AI chips and
                      the queue's ‹ n / m › end the same row.
                      Dec 2026 fold: the row never wraps. As room runs out the
                      chips move to the created line as quiet text, then Delete,
                      Mark as noise, Macros and Mark as solution fold into More
                      (hooks/useActionFold measures the row). Edit, Close, More
                      and the pager always stay. */}
                  {/* Last resort (a 360 px phone with everything folded): the row
                      may wrap, so More is always reachable. */}
                  <div
                    ref={actionRowRef}
                    className={`relative mt-3 flex items-center gap-x-3 ${actionRowOverflowing ? 'flex-wrap gap-y-2' : 'flex-nowrap'}`}
                    data-testid="ticket-action-row"
                    data-overflowing={actionRowOverflowing ? 'true' : undefined}
                  >
                    <div ref={actionButtonsRef} className={`flex items-center gap-1.5 print-hide ${actionRowOverflowing ? 'min-w-0 flex-wrap gap-y-2' : 'shrink-0 flex-nowrap'}`} data-testid="ticket-actions">
                      {canConverse && ticket.status !== 'Deleted' && (
                        <button
                          onClick={() => setEditOpen(true)}
                          title={isNative ? 'Edit requester, subject and description' : 'Edit requester, subject and description — written to FreshService first'}
                          className="tp-focus-ring inline-flex h-8 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-blue-200 dark:hover:bg-blue-500/20"
                        >
                          <ActionIcon name="edit" />
                        Edit
                        </button>
                      )}
                      {/* Dec 2026: a resolved or closed ticket reopens from here — the
                        same write as choosing Open in the Status picker. Never folds. */}
                      {canReopenFromHeader && (
                        <button
                          onClick={reopenFromHeader}
                          disabled={savingField === 'status' || Boolean(fsConfirm)}
                          data-testid="header-reopen"
                          title={isNative ? `Reopen this ticket (status → ${reopenStatusName})` : `Reopen this ticket (status → ${reopenStatusName}) — written to FreshService first`}
                          className="tp-focus-ring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-muted-foreground hover:border-blue-300 hover:text-blue-700 disabled:opacity-60 dark:hover:border-blue-500/40 dark:hover:text-blue-200"
                        >
                          {savingField === 'status' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />}
                          Reopen
                        </button>
                      )}
                      {/* QA 10-09 #8: an action like its neighbours — the filled green
                        read as a status. Dec 2026: right after Edit, so Edit and
                        Close / Reopen never fold apart. Beside Reopen (a resolved
                        ticket) Close is the first to fold, so Reopen always stays. */}
                      {canCloseFromHeader && !(closeFoldable && isFolded('close')) && (
                        <button
                          onClick={closeFromHeader}
                          disabled={savingField === 'resolve' || Boolean(fsConfirm)}
                          data-testid="header-close"
                          data-fold={closeFoldable ? 'close' : undefined}
                          title={isNative ? 'Close this ticket' : 'Close this ticket — written to FreshService first'}
                          className="tp-focus-ring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-muted-foreground hover:border-emerald-300 hover:text-emerald-700 disabled:opacity-60 dark:hover:border-emerald-500/40 dark:hover:text-emerald-200"
                        >
                          {savingField === 'resolve' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}
                        Close<span className="max-sm:sr-only"> ticket</span>
                        </button>
                      )}
                      {isNative && canReview && !isFolded('delete') && (
                        <button
                          onClick={deleteTicket}
                          onBlur={() => setConfirmDelete(false)}
                          disabled={savingField === 'delete'}
                          title="Delete this Ticket Pulse ticket"
                          data-fold="delete"
                          className={`tp-focus-ring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                            confirmDelete
                              ? 'border-red-600 bg-red-600 text-white hover:bg-red-700'
                              : 'border-border bg-card text-muted-foreground hover:border-red-300 hover:text-red-700 dark:hover:border-red-500/40 dark:hover:text-red-200'
                          }`}
                        >
                          {savingField === 'delete' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <ActionIcon name="delete" className={`h-[18px] w-[18px] ${confirmDelete ? 'brightness-0 invert' : ''}`} />}
                          {confirmDelete ? 'Confirm delete' : 'Delete'}
                        </button>
                      )}
                      {!isFolded('noise') && <button
                        onClick={() => setNoiseFlag(!ticket.isNoise)}
                        disabled={savingField === 'noise'}
                        title={ticket.isNoise ? 'Put this ticket back in the default queue' : 'Flag as noise — leaves the default queue (Views → Noise & spam)'}
                        data-fold="noise"
                        className={`tp-focus-ring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                          ticket.isNoise
                            ? 'border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-500/15 dark:text-violet-200 dark:hover:bg-violet-500/20'
                            : 'border-border bg-card text-muted-foreground hover:border-violet-300 hover:text-violet-700 dark:hover:border-violet-500/40 dark:hover:text-violet-200'
                        }`}
                      >
                        {savingField === 'noise' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <ActionIcon name="noise" />}
                        {ticket.isNoise ? 'Unmark noise' : 'Mark as noise'}
                      </button>}
                      {!isFolded('solution') && <button
                        onClick={() => (ticket.solutionVerifiedAt
                          ? setSolutionFlag(false)
                          : setSolutionPrompt({ note: ticket.solutionNote || ticket.resolutionNote || '' }))}
                        disabled={savingField === 'solution'}
                        title={ticket.solutionVerifiedAt
                          ? 'Remove the verified-solution mark'
                          : 'Mark this ticket as a verified solution — it shows up for tickets in the same category'}
                        data-fold="solution"
                        className={`tp-focus-ring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                          ticket.solutionVerifiedAt
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200'
                            : 'border-border bg-card text-muted-foreground hover:border-emerald-300 hover:text-emerald-700 dark:hover:border-emerald-500/40 dark:hover:text-emerald-200'
                        }`}
                      >
                        {savingField === 'solution' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <BadgeCheck className="w-3.5 h-3.5" aria-hidden="true" />}
                        {ticket.solutionVerifiedAt ? 'Verified solution' : 'Mark as solution'}
                      </button>}
                      {/* empty:hidden — a wrapper whose button renders nothing (no
                          Knowledge rights) takes no room and no gap. */}
                      {showArticle && !isFolded('article') && (
                        <span data-fold="article" className="inline-flex shrink-0 empty:hidden">
                          <TurnIntoArticleButton ticketId={ticketId} />
                        </span>
                      )}
                      {canConverse && !isFolded('macros') && (
                        <span data-fold="macros" className="inline-flex shrink-0 empty:hidden">
                          {/* The confirm lives on the page, so it survives Macros folding mid-confirm. */}
                          <MacroMenu ticketId={ticketId} onApplied={onMacroApplied} onPick={setFoldMacro} />
                        </span>
                      )}
                      {/* QA 11-05: the divider and More wrap together — never a lone
                        divider at a row's end, or More alone with nothing before it. */}
                      <span className="inline-flex items-center gap-1.5">
                        <span aria-hidden="true" className="mx-0.5 hidden h-5 w-px bg-border/80 sm:block" />
                        <span ref={noiseMenuRef} className="relative">
                          <button
                            onClick={(e) => {
                              setConfirmDelete(false);
                              // 16 Nov 2026: on a phone More wraps to the start of its own
                              // row, so a menu pinned to its right edge opened off the left
                              // of the screen. Open toward whichever side has the room.
                              const box = e.currentTarget.getBoundingClientRect();
                              const menuW = Math.min(256, window.innerWidth - 32);
                              setMoreMenuAlign(box.left + menuW <= window.innerWidth - 16 ? 'left' : 'right');
                              setNoiseMenuOpen((v) => !v);
                            }}
                            aria-expanded={noiseMenuOpen}
                            aria-haspopup="menu"
                            aria-label="More actions"
                            title="More: print, copy link, clone, merge, split"
                            data-testid="more-actions"
                            className={`${secondaryActionClass} ${noiseMenuOpen ? 'border-blue-300 text-blue-700 dark:border-blue-500/40 dark:text-blue-200' : ''}`}
                          >
                            {savingField === 'clone' ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <MoreHorizontal className="w-4 h-4" aria-hidden="true" />}
                            <span className="max-sm:sr-only">More</span>
                          </button>
                          {noiseMenuOpen && (
                            <span className={`absolute ${moreMenuAlign === 'right' ? 'right-0' : 'left-0'} top-full mt-1 z-30 w-64 max-w-[calc(100vw-2rem)] tp-card rounded-xl shadow-soft p-1.5 flex flex-col animate-popIn`} role="menu" data-testid="more-actions-menu" data-align={moreMenuAlign}>
                              {/* Dec 2026 fold: the buttons the row had no room for,
                                  first, in the order they folded (open: Delete, Mark
                                  as noise, Macros, Turn into an article, Mark as
                                  solution; resolved / closed: Close, noise,
                                  article, solution, Delete, Macros). */}
                              {(() => {
                                const items = foldedKeys.filter((k) => foldAvailable.includes(k));
                                if (!items.length) return null;
                                return (
                                  <span className="flex flex-col" data-testid="more-actions-folded">
                                    <span className="px-2.5 pb-1 pt-0.5 text-[11px] font-medium text-muted-foreground/75" aria-hidden="true">Moved here at this width</span>
                                    {items.map((key) => {
                                      if (key === 'close') {
                                        return (
                                          <button key={key} onClick={() => { setNoiseMenuOpen(false); closeFromHeader(); }} disabled={savingField === 'resolve' || Boolean(fsConfirm)} role="menuitem" data-fold-item="close" className={moreItemClass}>
                                            <CheckCircle2 className="h-5 w-5 text-muted-foreground" aria-hidden="true" /> Close ticket
                                          </button>
                                        );
                                      }
                                      if (key === 'article') {
                                        return <TurnIntoArticleMenuItem key={key} ticketId={ticketId} className={moreItemClass} />;
                                      }
                                      if (key === 'delete') {
                                        return (
                                          <button key={key} onClick={deleteTicket} disabled={savingField === 'delete'} role="menuitem" data-fold-item="delete" title="Delete this Ticket Pulse ticket" className={`${moreItemClass} ${confirmDelete ? '!text-red-700 dark:!text-red-200' : ''}`}>
                                            {savingField === 'delete' ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <ActionIcon name="delete" className="h-5 w-5" />} {confirmDelete ? 'Click again to delete' : 'Delete'}
                                          </button>
                                        );
                                      }
                                      if (key === 'noise') {
                                        return (
                                          <button key={key} onClick={() => { setNoiseFlag(!ticket.isNoise); setNoiseMenuOpen(false); }} disabled={savingField === 'noise'} role="menuitem" data-fold-item="noise" className={moreItemClass}>
                                            <ActionIcon name="noise" className="h-5 w-5" /> {ticket.isNoise ? 'Unmark noise' : 'Mark as noise'}
                                          </button>
                                        );
                                      }
                                      if (key === 'macros') {
                                        return (
                                          <MacroSubmenu
                                            key={key}
                                            itemClassName={moreItemClass}
                                            onPick={(macro) => { setNoiseMenuOpen(false); setFoldMacro(macro); }}
                                          />
                                        );
                                      }
                                      return (
                                        <button
                                          key={key}
                                          onClick={() => { if (ticket.solutionVerifiedAt) setSolutionFlag(false); else setSolutionPrompt({ note: ticket.solutionNote || ticket.resolutionNote || '' }); setNoiseMenuOpen(false); }}
                                          disabled={savingField === 'solution'}
                                          role="menuitem"
                                          data-fold-item="solution"
                                          className={moreItemClass}
                                        >
                                          <BadgeCheck className="h-5 w-5 text-muted-foreground" aria-hidden="true" /> {ticket.solutionVerifiedAt ? 'Remove solution mark' : 'Mark as solution'}
                                        </button>
                                      );
                                    })}
                                    <span aria-hidden="true" className="my-1 h-px bg-border/60" />
                                  </span>
                                );
                              })()}
                              <button onClick={() => { window.print(); setNoiseMenuOpen(false); }} role="menuitem" className={moreItemClass}>
                                <ActionIcon name="print" className="h-5 w-5" /> Print
                              </button>
                              <button onClick={() => { copyLink(); setNoiseMenuOpen(false); }} role="menuitem" className={moreItemClass}>
                                <ActionIcon name="copylink" className="h-5 w-5" /> Copy link
                              </button>
                              {canPark && !['Deleted', 'Spam'].includes(ticket.status) && (
                                <button
                                  onClick={() => { setParkError(null); setParkDialog({ initial: ticket.park || (ticket.parkedUntil ? { until: ticket.parkedUntil } : null) }); setNoiseMenuOpen(false); }}
                                  role="menuitem"
                                  data-testid="park-button"
                                  title="Park until a date — it waits on purpose and comes back to its assignee then"
                                  className={moreItemClass}
                                >
                                  <PauseCircle className="h-5 w-5 text-muted-foreground" aria-hidden="true" /> {ticket.parkedUntil ? 'Change park date…' : 'Park…'}
                                </button>
                              )}
                              {canPark && ticket.parkedUntil && (
                                <button onClick={() => { unparkTicket(); setNoiseMenuOpen(false); }} role="menuitem" className={moreItemClass}>
                                  <Play className="h-5 w-5 text-muted-foreground" aria-hidden="true" /> Unpark
                                </button>
                              )}
                              {(() => {
                              // Hand-over rows (DS hand-over, Nov 2026) read "Hand over to …";
                              // every other row keeps "Forward to …".
                                const items = forwardAvailable && !['Deleted', 'Spam'].includes(ticket.status)
                                  ? teamForwards.filter((tf) => (tf.handover === true ? canHandOver : canConverse))
                                  : [];
                                if (items.length === 0) return null;
                                return (
                                  <>
                                    <span aria-hidden="true" className="my-1 h-px bg-border/60" />
                                    {items.map((tf) => (tf.handover === true ? (
                                      <button
                                        key={tf.id}
                                        onClick={() => { setHandOverTeam(tf); setNoiseMenuOpen(false); }}
                                        role="menuitem"
                                        data-testid="hand-over-item"
                                        title={`Forward the request to ${tf.email}${tf.notifiesRequester === false || tf.notifyRequester === false ? '' : ', tell the requester'} and close the ticket here`}
                                        className={moreItemClass}
                                      >
                                        <ArrowRightLeft className="h-5 w-5 text-muted-foreground" aria-hidden="true" /> Hand over to {tf.label}
                                      </button>
                                    ) : (
                                      <button
                                        key={tf.id}
                                        onClick={() => { setTeamForward(tf); setNoiseMenuOpen(false); }}
                                        role="menuitem"
                                        data-testid="team-forward-item"
                                        title={`Forward the ticket to ${tf.email}`}
                                        className={moreItemClass}
                                      >
                                        <Forward className="h-5 w-5 text-muted-foreground" aria-hidden="true" /> Forward to {tf.label}
                                      </button>
                                    )))}
                                  </>
                                );
                              })()}
                              {ticketingOn && (
                                <>
                                  <span aria-hidden="true" className="my-1 h-px bg-border/60" />
                                  <button
                                    onClick={() => { setCloneConfirm(true); setNoiseMenuOpen(false); }}
                                    disabled={savingField === 'clone'}
                                    role="menuitem"
                                    title="Create a new draft ticket pre-filled from this one"
                                    className={moreItemClass}
                                  >
                                    <ActionIcon name="clone" className="h-5 w-5" /> Clone
                                  </button>
                                  <button
                                    onClick={mergeBlockedReason ? undefined : () => { setMergeOpen(true); setNoiseMenuOpen(false); }}
                                    disabled={Boolean(mergeBlockedReason)}
                                    aria-disabled={Boolean(mergeBlockedReason)}
                                    title={mergeBlockedReason || 'Merge duplicate or related tickets into this one'}
                                    role="menuitem"
                                    data-testid="merge-button"
                                    className={`${moreItemClass} disabled:opacity-50 disabled:cursor-not-allowed`}
                                  >
                                    <ActionIcon name="merge" className="h-5 w-5" /> Merge
                                  </button>
                                  <button
                                    onClick={() => { setSplitFromId(null); setSplitOpen(true); setNoiseMenuOpen(false); }}
                                    role="menuitem"
                                    title="Carve a separate issue out of this conversation into its own ticket"
                                    data-testid="split-button"
                                    className={moreItemClass}
                                  >
                                    <ActionIcon name="split" className="h-5 w-5" /> Split
                                  </button>
                                </>
                              )}
                              {canDeleteInFs && (
                                <>
                                  <span aria-hidden="true" className="my-1 h-px bg-border/60" />
                                  <button
                                    onClick={() => { setFsDelete({ busy: false, error: null }); setNoiseMenuOpen(false); }}
                                    role="menuitem"
                                    data-testid="fs-delete-item"
                                    title="Delete this ticket in FreshService (moves it to FreshService's trash)"
                                    className="tp-focus-ring flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-500/15 dark:hover:text-red-200"
                                  >
                                    <Trash2 className="h-5 w-5" aria-hidden="true" /> Delete in FreshService…
                                  </button>
                                </>
                              )}
                            </span>
                          )}
                        </span>
                      </span>
                      {/* MEGA 11-14 Part K: who else is here — an eye with the count
                        and the name, after More. */}
                      {/* Dec 2026 fold: the name truncates sooner here, and on a
                          narrow row only the eye and count show. */}
                      <TicketViewers key={ticketId} viewers={viewersShown} compact={actionRowNarrow} lineClassName="max-w-[10rem]" />
                    </div>
                    {/* What kind of ticket and its identity (the row under the created
                      line until QA 12-07 #2), then the queue arrows at the far end.
                      Dec 2026 fold: no room → the chips read as text on the created
                      line instead; the pager always ends the row. */}
                    {(chipsOnRow || queueNav) && (
                      <div className="ml-auto flex shrink-0 flex-nowrap items-center justify-end gap-2" data-testid="ticket-row-end">
                        {chipsOnRow && (
                          <div className="flex flex-nowrap items-center gap-2" data-testid="ticket-chips">{headerChips}</div>
                        )}
                        {queueNav && (
                          <span ref={pagerRef} className="print-hide inline-flex shrink-0 items-center gap-2" data-testid="ticket-pager">
                            <span aria-hidden="true" className="mx-0.5 hidden h-5 w-px bg-border/80 sm:block" />
                            <span className="inline-flex -mr-1.5">{queueNav}</span>
                          </span>
                        )}
                      </div>
                    )}
                    {/* An invisible copy of the chips, so their width is known while
                        they sit on the created line. Only where the row is measured. */}
                    {foldMeasuring && <MeasureCopy measureRef={chipsMeasureRef} className="gap-2">{headerChips}</MeasureCopy>}
                  </div>

                  {/* The header dialogs (overlays) — outside the action row, which is measured. */}
                  {teamForward && (
                    <TeamForwardDialog
                      ticketId={ticketId}
                      ticketRef={ticket.displayRef || null}
                      team={teamForward}
                      canResolve={canWrite && !ticketTerminal}
                      onResolve={resolveTicketConfirmed}
                      suspended={Boolean(resolvePrompt)}
                      onSent={() => fetchTicket({ silent: true })}
                      onClose={() => setTeamForward(null)}
                    />
                  )}
                  {handOverTeam && (
                    <HandOverDialog
                      ticketId={ticketId}
                      ticket={ticket}
                      team={handOverTeam}
                      onClose={() => setHandOverTeam(null)}
                      onDone={(result) => {
                        setHandOverTeam(null);
                        lastLocalMutationRef.current = Date.now();
                        fetchTicket({ silent: true });
                        showToast(result?.partial ? 'amber' : 'emerald', result?.partial
                          ? (result.message || `Forwarded to ${handOverTeam.label}; check the ticket`)
                          : `Handed over to ${handOverTeam.label} and closed`);
                      }}
                    />
                  )}
                  {parkDialog && (
                    <ParkDialog
                      ticketRef={ticket.displayRef || `TP-${ticket.nativeNumber || ticket.id}`}
                      initial={parkDialog.initial}
                      wakeZone={ticket.parkZone || null}
                      busy={parkBusy}
                      error={parkError}
                      onClose={() => setParkDialog(null)}
                      onSubmit={parkTicket}
                      onUsePendingResponse={ticket.origin === 'ticketpulse' ? () => { setParkDialog(null); changeStatusGated('Pending Response', ticket.status); } : null}
                    />
                  )}
                  {solutionPrompt && (
                    <SolutionNoteModal
                      ticketRef={ticket.displayRef || `TP-${ticket.nativeNumber || ticket.id}`}
                      initialNote={solutionPrompt.note}
                      busy={savingField === 'solution'}
                      onConfirm={(note) => setSolutionFlag(true, note)}
                      onClose={() => setSolutionPrompt(null)}
                    />
                  )}
                  {/* A macro picked from the folded "Macros ›" in More: the same confirm. */}
                  {foldMacro && (
                    <MacroPreviewDialog
                      ticketId={ticketId}
                      macro={foldMacro}
                      onClose={() => setFoldMacro(null)}
                      onApplied={onMacroApplied}
                    />
                  )}
                  {/* QA 10-28 #4: a grouped copy is kept out of the totals the way
                      noise is, but it is not noise. Say where it went. */}
                  {/* DS hand-over (Nov 2026): a quiet line, not a banner — the ticket is closed here. */}
                  {ticket.handedOverTo && (
                    <p className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground" data-testid="handed-over-marker">
                      <ArrowRightLeft className="h-3.5 w-3.5 flex-none text-primary" aria-hidden="true" />
                      <span className="font-medium text-foreground/85">{handedOverLabel(ticket)}</span>
                      {ticket.handedOverAt && (
                        <span title={pageTime.title(ticket.handedOverAt)}>
                          · {pageTime.dayTime(ticket.handedOverAt)}{handedOverByLabel ? <> by <span data-testid="handed-over-by">{handedOverByLabel}</span></> : null}
                        </span>
                      )}
                    </p>
                  )}
                  {/* 8 Dec 2026: back from the other team while it is open again. */}
                  {!ticket.handedOverTo && ticket.handBack && (
                    <HandBackMarker handBack={ticket.handBack} technicians={meta?.technicians || []} />
                  )}
                  <GroupedBanner ticket={ticket} onOpen={goToTicket} />
                  <MentionNotice mentions={mentionNotice} onJump={jumpToEntry} onDismiss={() => setMentionNotice(null)} />
                  {ticket.isNoise && !isGroupedCopy && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 p-2.5 bg-violet-50 dark:bg-violet-500/15 border border-violet-200 dark:border-violet-500/30 rounded-lg text-xs text-violet-800 dark:text-violet-200">
                      <VolumeX className="w-3.5 h-3.5 text-violet-500 flex-shrink-0" aria-hidden="true" />
                      <span>Flagged as noise — hidden from the default queue (Views → Noise &amp; spam).</span>
                      <button
                        onClick={() => setNoiseFlag(false)}
                        disabled={savingField === 'noise'}
                        className="tp-focus-ring ml-auto inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-card text-violet-700 dark:text-violet-200 border border-violet-300 dark:border-violet-500/40 hover:bg-violet-100 dark:hover:bg-violet-500/20 disabled:opacity-50"
                      >
                        {savingField === 'noise' ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> : null}
                        Not noise — restore
                      </button>
                    </div>
                  )}

                  {ticket.mergedInto && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 p-2.5 bg-violet-50 dark:bg-violet-500/15 border border-violet-200 dark:border-violet-500/30 rounded-lg text-xs text-violet-800 dark:text-violet-200">
                      <CopyPlus className="w-3.5 h-3.5 text-violet-500 flex-shrink-0" aria-hidden="true" />
                      This ticket was merged into
                      <button
                        onClick={() => goToTicket(ticket.mergedInto.id)}
                        className="tp-focus-ring font-mono font-bold text-violet-700 dark:text-violet-200 hover:underline rounded"
                      >
                        {ticket.mergedInto.displayRef}
                      </button>
                      — the conversation continues there.
                    </div>
                  )}

                  {!isNative && fsOn && (
                    <div className="mt-3 flex items-center gap-2 rounded-lg border border-border/70 bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground" data-testid="fs-owner-strip">
                      <ActionIcon name="freshservice" className="h-[18px] w-[18px]" />
                      <span className="font-medium text-foreground/80">FreshService owns this ticket</span>
                      <span className="hidden md:inline text-muted-foreground/75">· edits confirm and write to FreshService first</span>
                      <span
                        className="inline-flex"
                        title="Requester, subject, description, assignee, status, priority and category are written to FreshService first (with confirmation). Replies are delivered through FreshService."
                      >
                        <Info className="w-3.5 h-3.5 text-muted-foreground/60" aria-hidden="true" />
                      </span>
                      {fsUrl && (
                        <a href={fsUrl} target="_blank" rel="noreferrer" className="tp-focus-ring ml-auto inline-flex items-center gap-1 whitespace-nowrap rounded font-semibold text-blue-700 hover:underline dark:text-blue-200">
                          Open in FreshService <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  )}
                </div>

                {/* Requester panel (16 Sep 2026 rework): identity first, then a
                    quiet contact list — icon + text, no pills — formatted phone
                    numbers, and the helper copy tucked into an info tooltip. */}
                <div className="mt-4 lg:mt-0 lg:border-l lg:border-border/60 lg:pl-5 lg:self-start" data-testid="requester-panel">
                  {ticket.requester ? (
                    <div>
                      <div className="flex items-start gap-3">
                        {requesterIntegrationIdentity(ticket.requester) ? (
                          <IntegrationAvatar identity={requesterIntegrationIdentity(ticket.requester)} size="h-9 w-9 sm:h-10 sm:w-10" className="ring-2" />
                        ) : requesterPhoto ? (
                          <img src={requesterPhoto} alt="" className="h-9 w-9 sm:h-10 sm:w-10 rounded-full object-cover ring-2 ring-card shadow-subtle flex-shrink-0" />
                        ) : (
                          <PersonAvatar name={ticket.requester.name} size="h-9 w-9 sm:h-10 sm:w-10" textSize="text-sm" />
                        )}
                        <div className="min-w-0 flex-1">
                          {/* QA 12-07 #2: name and "N other tickets" share the first
                              line; job title · location the second. */}
                          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            {/* QA 11-05: a long name truncates beside "Also for" — the full name is in the tooltip. */}
                            <p className="min-w-0 max-w-full text-sm font-bold text-foreground truncate" title={ticket.requester.name || undefined} data-testid="requester-name">
                              {ticket.requesterId
                                ? <Link to={`/requesters/${ticket.requesterId}`} state={{ from: `${location.pathname}${location.search}` }} className="tp-focus-ring rounded hover:text-primary hover:underline" title={`${ticket.requester.name} — open their requester page`}>{ticket.requester.name}</Link>
                                : ticket.requester.name}
                            </p>
                            {ticket.requesterId && sameRequesterCount > 0 && (
                              <Link
                                to={`/tickets?requesterId=${ticket.requesterId}&requesterName=${encodeURIComponent(ticket.requester.name || '')}&status=any&created=all`}
                                title={`View all tickets from ${ticket.requester.name || 'this requester'}`}
                                data-testid="requester-other-tickets"
                                className={`tp-focus-ring inline-flex flex-none items-center gap-1 whitespace-nowrap rounded text-[11px] font-semibold text-blue-700 hover:underline dark:text-blue-200 ${requesterOpen ? '' : 'max-sm:hidden'}`}
                              >
                                <History className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
                                {sameRequesterCount} other ticket{sameRequesterCount === 1 ? '' : 's'}
                                <ChevronRight className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
                              </Link>
                            )}
                          </div>
                          {(() => {
                            const jobTitle = ticket.requester.entraJobTitle || ticket.requester.jobTitle || null;
                            const department = departmentOf(ticketRequesterPlace(ticket), departmentMap);
                            const place = [...new Set([ticket.requester.entraOfficeLocation, ticket.requester.entraCity, ticket.requester.entraState].filter(Boolean))].join(' · ');
                            const line = [...new Set([jobTitle, place].filter(Boolean))].join(' · ');
                            const full = [...new Set([jobTitle, department, place].filter(Boolean))].join(' · ');
                            if (!line && !department) return null;
                            return (
                              // 8 Dec 2026: one line. A long job title shortens with "…"; the place
                              // never does (QA 12-07). The full text, department too, is the tooltip.
                              <p className="mt-0.5 flex min-w-0 text-xs leading-snug text-muted-foreground max-sm:flex-wrap" title={full} data-testid="requester-role-line">
                                {jobTitle && place && jobTitle !== place ? (
                                  <>
                                    <span className="min-w-0 sm:truncate">{jobTitle}</span>
                                    <span className="flex-none whitespace-nowrap">&nbsp;· {place}</span>
                                  </>
                                ) : (
                                  <span className="min-w-0 truncate">{line || department}</span>
                                )}
                              </p>
                            );
                          })()}
                        </div>
                        {/* "Also for" (16 Sep 2026: a popover; QA 11-05 #8: in the
                            name row, so the header loses a whole row). Picture +
                            count; with nobody, the picture and a "+". Stays visible
                            on phones even while the contact lines are folded.
                            Every reply to the requester reaches these people; the FS
                            copy carries them as cc_emails (TP-born → PATCH; FS-born
                            → write-back). */}
                        {(() => {
                          const n = ticket.ccEmails?.length || 0;
                          const alsoForLabel = n ? `Also for: ${n} ${n === 1 ? 'person' : 'people'}` : 'Also for: nobody else yet';
                          return (
                            <div ref={alsoForRef} className="relative flex-shrink-0" data-testid="also-for-card" aria-label="Also for (additional requesters)" role="group">
                              <button
                                ref={alsoForButtonRef}
                                type="button"
                                onClick={() => setAlsoForOpen((v) => !v)}
                                aria-expanded={alsoForOpen}
                                aria-haspopup="dialog"
                                aria-label={alsoForLabel}
                                title={n ? `${alsoForLabel} — ${ticket.ccEmails.join(', ')}` : alsoForLabel}
                                data-testid="also-for-button"
                                className={`tp-focus-ring inline-flex h-7 items-center gap-1 rounded-lg border px-1.5 text-xs font-semibold tabular-nums transition-colors ${
                                  alsoForOpen ? 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-500/40 dark:bg-blue-500/15 dark:text-blue-200'
                                    : (n ? 'border-blue-200 bg-card text-blue-700 hover:bg-blue-50 dark:border-blue-500/30 dark:text-blue-200 dark:hover:bg-blue-500/15' : 'border-border bg-card text-muted-foreground hover:border-blue-300 hover:text-blue-700 dark:hover:border-blue-500/40 dark:hover:text-blue-200')
                                }`}
                              >
                                <BrandArt name="also-for" className="h-[18px] w-[18px]" />
                                {n ? <span data-testid="also-for-count">{n}</span> : <Plus className="h-3 w-3" aria-hidden="true" />}
                              </button>
                              {alsoForOpen && (
                                <div role="dialog" aria-label="Also for — additional requesters" className="absolute right-0 top-full z-30 mt-1.5 w-[22rem] max-w-[calc(100vw-2rem)] tp-card rounded-xl p-3 shadow-soft animate-popIn">
                                  <p className="mb-2 flex items-center gap-2 text-xs font-semibold text-foreground">
                                    <BrandArt name="also-for" className="h-5 w-5" /> Additional requesters
                                  </p>
                                  <CcChips
                                    value={ticket.ccEmails || []}
                                    onChange={saveAlsoFor}
                                    prefix="Also for"
                                    label="Also for (additional requesters)"
                                    placeholder={canEditAlsoFor ? 'Add additional requesters…' : 'No additional requesters'}
                                    readOnly={!canEditAlsoFor}
                                    disabled={savingField === 'alsoFor'}
                                  />
                                  <p
                                    className="mt-2 text-[11px] leading-snug text-muted-foreground"
                                    aria-label="About additional requesters"
                                    title={`Additional requesters receive every reply to the requester.${canEditAlsoFor && !isNative ? ' Saved to FreshService first — the list lives on the FreshService ticket.' : ''}`}
                                  >
                                    {savingField === 'alsoFor' ? 'Saving…' : 'They receive every reply to the requester.'}
                                    {canEditAlsoFor && !isNative && ' Saved to FreshService first — the list lives on the FreshService ticket.'}
                                  </p>
                                </div>
                              )}
                            </div>
                          );
                        })()}
                        <button
                          type="button"
                          onClick={() => setRequesterOpen((v) => !v)}
                          aria-expanded={requesterOpen}
                          aria-label={requesterOpen ? 'Hide requester contact' : 'Show requester contact'}
                          data-testid="requester-toggle"
                          className="tp-focus-ring -mr-1 inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground sm:hidden"
                        >
                          <ChevronDown className={`h-4 w-4 transition-transform ${requesterOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                        </button>
                      </div>

                      {/* 8 Dec 2026 (Vahid): the card matches the shorter header — four
                          short lines. Contact sits under the name column; the copy
                          buttons show on hover or focus (the text itself copies), and
                          "work" / "mobile" live in the icons' tooltips. */}
                      <ul className={`mt-1.5 space-y-0.5 pl-12 text-xs sm:pl-[3.25rem] ${requesterOpen ? '' : 'max-sm:hidden'}`} aria-label="Requester contact">
                        <li className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-0.5" data-testid="requester-contact-line">
                          {ticket.requester.email && (
                            <span className="group relative inline-flex min-w-0 max-w-[calc(100%-1.25rem)] items-center gap-1.5">
                              <Mail className="w-3.5 h-3.5 flex-shrink-0 text-muted-foreground/60" aria-hidden="true" />
                              <button
                                onClick={() => copyText(ticket.requester.email)}
                                title={`Copy ${ticket.requester.email}`}
                                className="tp-focus-ring min-w-0 truncate rounded text-left text-foreground/80 hover:text-blue-700 hover:underline dark:hover:text-blue-200"
                              >
                                {ticket.requester.email}
                              </button>
                              <span className="tp-hover-reveal tp-hover-reveal-float flex"><CopyValueButton value={ticket.requester.email} label="e-mail" onCopy={copyText} /></span>
                            </span>
                          )}
                          {/* QA 12-07 #2: work and mobile share one line (the place
                            moved up beside the job title); each keeps its copy. */}
                          {(ticket.requester.phone || (ticket.requester.mobile && ticket.requester.mobile !== ticket.requester.phone)) && (
                            <span className="inline-flex min-w-0 flex-wrap items-center gap-x-6 gap-y-0.5" data-testid="requester-phones">
                              {ticket.requester.phone && (
                                <span className="group relative inline-flex items-center gap-1.5" title="Work phone">
                                  <Phone className="w-3.5 h-3.5 flex-shrink-0 text-muted-foreground/60" aria-hidden="true" />
                                  {/* QA 10-09 #7: plain text, not a tel: link; copy gives the bare digits. */}
                                  <button
                                    type="button"
                                    onClick={() => copyText(phoneCopyValue(ticket.requester.phone))}
                                    title={`Work phone · copy ${formatPhone(ticket.requester.phone)}`}
                                    className="tp-focus-ring rounded tabular-nums text-foreground/80 hover:text-blue-700 hover:underline dark:hover:text-blue-200"
                                  >
                                    {formatPhone(ticket.requester.phone)}
                                  </button>
                                  <span className="sr-only">work</span>
                                  <span className="tp-hover-reveal tp-hover-reveal-float flex"><CopyValueButton value={phoneCopyValue(ticket.requester.phone)} label="work phone" onCopy={copyText} /></span>
                                </span>
                              )}
                              {ticket.requester.mobile && ticket.requester.mobile !== ticket.requester.phone && (
                                <span className="group relative inline-flex items-center gap-1.5" title="Mobile">
                                  <Smartphone className="w-3.5 h-3.5 flex-shrink-0 text-muted-foreground/60" aria-hidden="true" />
                                  <button
                                    type="button"
                                    onClick={() => copyText(phoneCopyValue(ticket.requester.mobile))}
                                    title={`Mobile · copy ${formatPhone(ticket.requester.mobile)}`}
                                    className="tp-focus-ring rounded tabular-nums text-foreground/80 hover:text-blue-700 hover:underline dark:hover:text-blue-200"
                                  >
                                    {formatPhone(ticket.requester.mobile)}
                                  </button>
                                  <span className="sr-only">mobile</span>
                                  <span className="tp-hover-reveal tp-hover-reveal-float flex"><CopyValueButton value={phoneCopyValue(ticket.requester.mobile)} label="mobile" onCopy={copyText} /></span>
                                </span>
                              )}
                            </span>
                          )}
                        </li>
                        {forwardedIntake && (
                          <li
                            data-testid="requester-forwarded-chip"
                            className="flex items-center gap-2 min-w-0 text-violet-700 dark:text-violet-200"
                            title={forwardedIntake.receivedAt
                              ? `Received by mailbox ${pageTime.when(forwardedIntake.receivedAt)}${forwardedIntake.originalSubject ? ` · original subject: ${forwardedIntake.originalSubject}` : ''}`
                              : undefined}
                          >
                            <Inbox className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true" />
                            <span className="truncate">
                              {forwardedIntake.kind === 'agent_cc' ? 'Filed by' : 'Forwarded by'} {forwardedIntake.byName || forwardedIntake.byEmail || 'an agent'}
                            </span>
                          </li>
                        )}
                      </ul>
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground/75">No requester on record</p>
                  )}
                </div>
              </div>
            </div>

            {/* Mobile quick-actions: on phones the properties sidebar stacks
                BELOW the whole conversation, so surface the assignee + status up
                here with a one-tap assign (reuses the touch-first bottom sheet). */}
            <div className="lg:hidden mb-4 flex items-center gap-2 rounded-xl border border-border bg-card p-2 shadow-sm print-hide">
              <button
                type="button"
                onClick={() => { if ((canWrite || fsEditable) && !ticket.handedOverTo) setMobileAssignOpen(true); }}
                disabled={!(canWrite || fsEditable) || Boolean(ticket.handedOverTo)}
                aria-label={ticket.handedOverTo
                  ? `Assignee: ${ticket.handedOverTo}, handed over. Reopen the ticket to take it back.`
                  : (ticket.assignedTech ? `Assignee ${ticket.assignedTech.name} — tap to change` : 'Assign this ticket')}
                className="tp-focus-ring flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left disabled:opacity-100"
              >
                {ticket.handedOverTo ? (
                  <span className="grid h-8 w-8 flex-none place-items-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
                    <UsersRound className="h-4 w-4" />
                  </span>
                ) : (
                  <PersonAvatar name={ticket.assignedTech?.name} photoUrl={ticket.assignedTech?.photoUrl} size="h-8 w-8" />
                )}
                <span className="min-w-0">
                  <span className="block text-[10px] uppercase tracking-wide font-semibold text-muted-foreground/75">{ticket.handedOverTo ? 'Handed over to' : 'Assignee'}</span>
                  <span className="block truncate text-sm font-semibold text-foreground/85">{ticket.handedOverTo || ticket.assignedTech?.name || 'Unassigned'}</span>
                </span>
                {(canWrite || fsEditable) && !ticket.handedOverTo && <ChevronDown className="ml-auto h-4 w-4 flex-shrink-0 text-muted-foreground/50" aria-hidden="true" />}
              </button>
              <button
                type="button"
                onClick={() => setDetailsOpen(true)}
                aria-label={`Status ${ticket.status}. Open ticket details`}
                className="tp-focus-ring flex-shrink-0 rounded-lg p-1 md:pointer-events-none"
              >
                <StatusPill status={ticket.status} tone={statusToneFromDefs(statusDefs, ticket.status)} />
              </button>
            </div>
            {familyAsk.dialog}
            <MobileAssignSheet
              ticket={ticket}
              open={mobileAssignOpen}
              onClose={() => { setMobileAssignOpen(false); setConfirmPickup(false); }}
              technicians={meta?.technicians || []}
              assignFn={fsEditable ? fsAssign : undefined}
              familyParent={ticket.familyParent || null}
              canReview={canReview}
              onAiAssign={canReview ? () => { setMobileAssignOpen(false); setAiModalOpen(true); } : null}
              handOverTeams={forwardAvailable ? pickerHandOverTeams : []}
              onHandOver={(team) => { setMobileAssignOpen(false); setHandOverTeam(team); }}
              hideOtherTeams={handOverHidesOtherTeams(meta)}
              onAssignToMe={canAssignToMe ? pickUp : null}
              assignToMeConfirming={confirmPickup}
              assignToMeBusy={savingField === 'pickup'}
              onAssigned={() => {
                lastLocalMutationRef.current = Date.now();
                fetchTicket({ silent: true });
                if (!fsEditable) showToast('emerald', 'Saved');
              }}
            />

            {/* QA 12-01 add-on: an approver asked me a question — said above the
                tabs so it is not missed (the Approvals tab shows it at its top). */}
            {approvalQuestionForMe && pageTab !== 'approvals' && (
              <AskedYouBanner waiting={approvalQuestionForMe} onAnswer={answerApprovalQuestion} className="mb-3 print-hide" />
            )}

            {/* Page tabs — folder-style: squared, bordered, sitting on a baseline;
                scroll horizontally on narrow screens instead of clipping. */}
            <div role="tablist" aria-label="Ticket sections" className="flex items-end gap-1 border-b border-border mb-4 overflow-x-auto no-scrollbar print-hide">
              {[
                // Older messages not loaded yet still count (perf Phase 2D).
                { key: 'conversation', label: 'Conversation', icon: MessageSquare, count: conversationEntries.filter(isConversationEntry).length + (hasEarlier ? (threadPage?.earlierCount || 0) : 0) },
                { key: 'attachments', label: 'Attachments', icon: Paperclip, count: listedAttachments.length },
                { key: 'approvals', label: 'Approvals', icon: CheckCircle2, count: new Set((ticket.approvals || []).map((a) => a.requestGroupId || `single-${a.id}`)).size },
                { key: 'ai', label: 'AI & Routing', icon: Sparkles, count: (ticket.pipelineRuns || []).length },
                { key: 'links', label: 'Related', icon: GitBranch, count: linkCount },
                { key: 'tasks', label: 'Tasks', icon: CheckSquare, count: taskOpenCount },
                { key: 'history', label: 'Activity', icon: History, count: historyItems.length },
              ].map(({ key, label, icon: TabIcon, count }) => {
                const selected = pageTab === key;
                return (
                  <button
                    key={key}
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setPageTab(key)}
                    className={`tp-focus-ring relative shrink-0 -mb-px inline-flex items-center gap-2 px-4 py-3 rounded-t-lg border text-sm font-semibold transition-colors ${
                      selected
                        ? 'bg-card text-blue-700 dark:text-blue-200 border-border border-b-white'
                        : 'bg-muted/50 text-muted-foreground border-transparent hover:bg-muted hover:text-foreground/85'
                    }`}
                  >
                    {selected && <span className="absolute inset-x-2 top-0 h-0.5 rounded-full bg-blue-600" aria-hidden="true" />}
                    <TabIcon className="w-[18px] h-[18px]" aria-hidden="true" />
                    {label}
                    {count > 0 && (
                      <span className={`inline-flex items-center justify-center rounded-md font-bold ${
                        ['tasks', 'links'].includes(key)
                          ? 'min-w-[22px] h-[22px] px-1.5 text-[11px] bg-blue-600 text-white dark:bg-blue-500 shadow-sm'
                          : `min-w-[18px] h-[18px] px-1 text-[10px] ${selected ? 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-200' : 'bg-secondary/80 text-muted-foreground'}`
                      }`}
                      >
                        {count}
                      </span>
                    )}
                    {/* Approval redesign A1 (29 Sep 2026): a plus you can't miss on the tab itself. */}
                    {key === 'approvals' && requestableApprovalCategories.length > 0 && !['Deleted', 'Spam'].includes(ticket.status) && (
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => { e.stopPropagation(); setRequestApprovalOpen(true); }}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setRequestApprovalOpen(true); } }}
                        aria-label="New approval request"
                        title="New approval request"
                        data-testid="new-approval-request"
                        className="tp-focus-ring -my-1 ml-1 inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm ring-2 ring-primary/25 transition-transform hover:scale-110 hover:bg-blue-700"
                      >
                        <Plus className="h-4 w-4" strokeWidth={3} aria-hidden="true" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Full-width train: the rail scales with the viewport; at ≥ 1800 px
                (full width only) the ticket context — links, custom fields,
                related tickets — takes a third column on the LEFT, so the
                conversation sits centre and the fields stay on the right. */}
            {/* Two columns at every width (16 Sep 2026): Vahid preferred the
                context cards back on the right under the fields — the wide
                screen goes to the description and the conversation instead of
                a third column. */}
            <div className="tp-dock-single grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_clamp(300px,24vw,420px)] lg:grid-rows-[auto_1fr] gap-4 items-start">
              {/* Main column (tabbed) */}
              <div className="space-y-4 min-w-0 lg:col-start-1 lg:row-start-1 lg:row-span-2">
                {pageTab === 'conversation' && (
                  <>
                    {/* Right after the agent resolves the ticket here, and only when the server says it is worth asking. */}
                    <SaveAsKnowledgePrompt ticketId={ticketId} resolved={ticket ? ['Resolved', 'Closed'].includes(baseStatusOf(statusDefs, ticket.status)) : null} />
                    {(ticket.descriptionText || ticket.description) && !editingDescription && (
                      <section className="tp-card rounded-xl p-4 bg-gradient-to-br from-card via-card to-muted/80" aria-label="Ticket description">
                        <div className="flex items-center gap-2 mb-2">
                          <MessageSquare className="w-4 h-4 text-blue-500" aria-hidden="true" />
                          <h2 className="text-sm font-bold text-foreground">Description</h2>
                          {canConverse && ticket.status !== 'Deleted' && (
                            <button
                              onClick={startDescriptionEdit}
                              aria-label="Edit description"
                              className="tp-focus-ring ml-auto p-1 rounded text-muted-foreground/50 hover:text-blue-600 dark:hover:text-blue-300"
                            >
                              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        {/* Who else received the original email (QA 08-05 #3) */}
                        <RecipientsLine to={ticket.toEmails} cc={ticket.ccEmails} ticketId={ticketId} className="-mt-0.5 mb-2" />
                        <CollapsibleBody html={ticket.description} text={ticket.descriptionText} ticketId={ticketId} inlineImages={descriptionImages} onImageRef={previewImageRef} />
                        <DescriptionImageStrip ticketId={ticketId} images={descriptionStripImages} onPreview={previewImage} />
                        {descriptionFiles.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-2">
                            {descriptionFiles.map((a) => (
                              <button
                                key={a.id}
                                onClick={() => previewImage(a)}
                                title={`Preview ${attachmentName(a)}${originalNameIfRenamed(a) ? `, was ${originalNameIfRenamed(a)}` : ''}`}
                                className="tp-focus-ring inline-flex max-w-full items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm font-medium text-foreground/85 hover:border-blue-300 dark:hover:border-blue-500/40 hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:text-blue-700 dark:hover:text-blue-200"
                              >
                                <Paperclip className="w-4 h-4 flex-none text-muted-foreground/75" aria-hidden="true" />
                                <span className="truncate">{attachmentName(a)}</span>
                                <span className="flex-none text-xs text-muted-foreground/75">{formatBytes(a.sizeBytes)}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </section>
                    )}
                    {editingDescription && (
                      <section className="tp-card rounded-xl p-4" aria-label="Edit description" onKeyDown={(e) => { if (e.key === 'Escape') setEditingDescription(false); }}>
                        {/* Rich editor (Phase ET4): the stored HTML round-trips
                            instead of being flattened through a textarea. */}
                        <RichTextEditor
                          value={ticket.description || ticket.descriptionText || ''}
                          onChange={({ html, text }) => setDescriptionDraft({ html, text })}
                          onSubmit={commitDescription}
                          minHeight={160}
                          placeholder="Describe the request… (Ctrl+Enter to save)"
                          ariaLabel="Description"
                          className="bg-card border-blue-300 dark:border-blue-500/40"
                        />
                        {!isNative && (
                          <p className="mt-2 text-[11px] text-muted-foreground">FreshService owns this ticket — saving writes the description there first.</p>
                        )}
                        <div className="flex items-center justify-end gap-2 mt-2">
                          <button onClick={() => setEditingDescription(false)} className="tp-focus-ring px-3 py-1.5 text-xs font-medium text-muted-foreground rounded-lg hover:bg-muted">Cancel</button>
                          <button onClick={commitDescription} className="tp-focus-ring px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700">Save</button>
                        </div>
                      </section>
                    )}

                    {laptopReturn && (
                      <LaptopReturnCard
                        ticketId={ticketId} laptopReturn={laptopReturn} closed={ticketTerminal} canWrite={canWrite}
                        onChanged={(data) => { setLaptopReturn(data); lastLocalMutationRef.current = Date.now(); fetchTicket({ silent: true }); }}
                        onRecord={() => setLaptopPrompt({})}
                      />
                    )}
                    <section aria-label="Conversation">
                      {/* QA 12-07 #1: internal notes an agent pinned to the top. */}
                      <PinnedNotesCard
                        notes={pinnedNotes}
                        canUnpin={canPin}
                        onUnpin={(entryId) => togglePin(entryId, false)}
                        onJump={jumpToEntry}
                        busyEntryId={pinBusyId}
                      />
                      {/* Pinned workflow field cards — intake context that stays
                          visible above the thread even after older notes fold. */}
                      <PinnedIntakeCard
                        ticketId={ticketId}
                        cards={ticket.pinnedCards || []}
                        currentValues={ticket.customFields || {}}
                        canDismiss={canConverse}
                        onCopied={notifyCopied}
                        onDismissed={() => { lastLocalMutationRef.current = Date.now(); fetchTicket({ silent: true }); }}
                      />
                      {/* On-demand AI thread summary (read-only, never stored) */}
                      <ThreadSummaryCard ticketId={ticketId} />
                      <div className="flex flex-wrap items-center gap-2 mb-2 px-1">
                        <h2 className="text-sm font-bold text-foreground">Conversation</h2>
                        <div role="tablist" aria-label="Filter conversation" className="ml-auto flex items-center gap-1">
                          {CONVERSATION_TABS.map((tab) => (
                            <button
                              key={tab.key}
                              role="tab"
                              aria-selected={conversationTab === tab.key}
                              onClick={() => setConversationTab(tab.key)}
                              className={`tp-focus-ring px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                                conversationTab === tab.key
                                  ? 'bg-foreground text-background border-foreground'
                                  : 'bg-card text-muted-foreground border-border hover:border-input'
                              }`}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      {/* A reply to a long-resolved ticket that reads like new
                          work: one quiet line, a person decides (13 Oct 2026). */}
                      <NewRequestSuggestionLine
                        ticketId={ticketId}
                        refreshKey={`${conversationEntries.length}:${ticket.status}`}
                        canSplit={canConverse && meta?.actor?.kind !== 'agent'}
                        onSplit={(result) => {
                          lastLocalMutationRef.current = Date.now();
                          const back = result?.parentStatus?.applied ? `; this ticket is ${result.parentStatus.requested} again` : '; this ticket stays open';
                          showToast('emerald', `Split into ${result?.child?.ref || 'a new ticket'}${back}`);
                          fetchTicket({ silent: true });
                        }}
                        onDismissed={() => showToast('emerald', 'Kept on this ticket')}
                        onError={(message) => showToast('red', message)}
                      />
                      {/* Perf Phase 2D: a Replies / Notes filter only sees what is loaded. */}
                      {hasEarlier && conversationTab !== 'all' && (
                        <p className="mb-2 px-1 text-xs text-muted-foreground" data-testid="earlier-filter-note">{earlierHint(loadedFilteredCount)}</p>
                      )}
                      <p className="sr-only" role="status" aria-live="polite" data-testid="earlier-loaded-note">{earlierLoadedNote}</p>
                      {timeline.length === 0 ? (
                        <>
                          <div className="tp-surface rounded-xl p-6 text-center text-sm text-muted-foreground/75">
                            Nothing here yet{canConverse && conversationTab === 'all' && !hasEarlier ? ' — start the conversation below.' : '.'}
                            {' '}System events live under the History tab.
                          </div>
                          {hasEarlier && <div className="mt-3">{loadEarlierRow}</div>}
                        </>
                      ) : (
                        <div className="rounded-2xl border border-border/70 bg-gradient-to-b from-muted/90 via-indigo-50/40 to-blue-50/40 dark:from-muted/40 dark:via-indigo-500/5 dark:to-blue-500/5 p-3 sm:p-4">
                          <ul className="space-y-5">
                            {/* One flat list: the "Load earlier" row keeps its key (and focus) as it moves. */}
                            {visibleTimeline.flatMap((item, idx) => [
                              ...(idx === loadEarlierAt ? [<li key="load-earlier" className="list-none">{loadEarlierRow}</li>] : []),
                              <li key={`wrap-${item.e.id}`} id={`entry-${item.e.id}`} tabIndex={-1} className="list-none scroll-mt-24 rounded-2xl outline-none transition-shadow duration-700 focus-visible:ring-2 focus-visible:ring-ring">
                                {folded && idx === 1 && (
                                  <div className="relative flex items-center justify-center py-1.5 mb-3.5" role="separator">
                                    <span aria-hidden="true" className="absolute inset-x-2 top-1/2 border-t border-dashed border-input" />
                                    <button
                                      onClick={() => setShowFolded(true)}
                                      className="tp-focus-ring relative inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-card border border-input text-xs font-semibold text-muted-foreground hover:text-blue-700 dark:hover:text-blue-200 hover:border-blue-300 dark:hover:border-blue-500/40 shadow-subtle"
                                    >
                                      <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                                      Show {foldedCount} earlier message{foldedCount === 1 ? '' : 's'}
                                    </button>
                                  </div>
                                )}
                                {item.e.eventType === 'original_email' && !openedOpening.has(item.e.id) && !editingDescription && openingRepeatsDescription(item.e, ticket) ? (
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-border/70 bg-card/70 px-3 py-2 text-sm text-muted-foreground" data-testid="opening-mail-folded">
                                    <Mail className="h-4 w-4 shrink-0 text-muted-foreground/75" aria-hidden="true" />
                                    <span className="min-w-0">
                                      <span className="font-semibold text-foreground">{item.e.actorName || 'The requester'}</span>
                                      {"'s e-mail opened this ticket. It is the Description above."}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setOpenedOpening((prev) => new Set(prev).add(item.e.id))}
                                      className="tp-focus-ring ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold text-primary hover:underline"
                                    >
                                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                      Show the e-mail
                                    </button>
                                  </div>
                                ) : (
                                  <ul>
                                    <ThreadEntry
                                      entry={item.e}
                                      attachments={attachmentsByEntry.get(item.e.id) || []}
                                      ticketId={ticketId}
                                      openingHtml={item.e.eventType === 'original_email' ? openingMessageHtml(item.e, ticket) : null}
                                      openingImages={item.e.eventType === 'original_email' ? descriptionImages : null}
                                      onPreview={previewImage}
                                      onImageRef={previewImageRef}
                                      authorRole={authorRoleFor(item.e)}
                                      /* FreshService tickets: only where Ticket Pulse sends their replies
                                         (FreshService itself can only write to the requester). */
                                      onReplyToSender={canConverse && (isNative || ticket?.replyLane === 'ticketpulse') ? (entry) => startReplyToSender(entry, authorRoleFor(entry)) : null}
                                      photoFor={photoFor}
                                      nameForEmail={nameForEmail}
                                      onCopy={copyText}
                                      canDelete={canDeleteEntry(item.e)}
                                      onDelete={deleteNote}
                                      deleting={deletingNoteId === item.e.id}
                                      canEdit={canEditEntry(item.e)}
                                      onEdit={editNote}
                                      customFields={ticket?.customFields || {}}
                                      onEditField={focusCustomFields}
                                      onCopied={notifyCopied}
                                      onFilterNavigate={navigate}
                                      onSplitFrom={canConverse && meta?.actor?.kind !== 'agent' ? (id) => { setSplitFromId(id); setSplitOpen(true); } : null}
                                      pinned={pinnedEntryIds.has(item.e.id)}
                                      onTogglePin={canPin ? togglePin : null}
                                    />
                                  </ul>
                                )}
                              </li>,
                            ])}
                          </ul>
                        </div>
                      )}
                    </section>

                    {/* AI proposed reply (draft→approve) — staged by a workflow */}
                    {canConverse && (
                      <ProposedReplyCard
                        ticketId={ticketId}
                        refreshToken={ticket?.updatedAt}
                        canWrite={canConverse}
                        onSent={(message) => { lastLocalMutationRef.current = Date.now(); fetchTicket({ silent: true }); showToast('emerald', typeof message === 'string' && message ? message : 'Reply sent'); }}
                        onEditInComposer={(proposal) => {
                          const html = proposal.bodyHtml || String(proposal.bodyText || '').replace(/\n/g, '<br>');
                          switchComposerMode('reply');
                          setComposerBody(html);
                          setComposerText(htmlToText(html));
                          setTimeout(() => composerRef.current?.focus(), 0);
                        }}
                      />
                    )}

                    {/* Composer. Full screen moves it into a portal on <body>, so no
                        transformed ancestor can trap the fixed panel. */}
                    {canConverse ? inComposerPortal(
                      <section
                        ref={composerSectionRef}
                        className={composerDocked
                          ? 'tp-composer-dock fixed inset-y-0 right-0 z-40 flex flex-col overflow-y-auto settings-scrollbar border-l border-border bg-card p-4 shadow-soft print-hide'
                          : composerExpanded
                            ? 'tp-card fixed inset-0 sm:inset-y-4 sm:inset-x-4 z-50 flex flex-col overflow-y-auto settings-scrollbar sm:rounded-xl p-3.5 sm:p-5 shadow-soft print-hide'
                            : 'tp-card rounded-xl p-3.5 print-hide scroll-mb-32'}
                        aria-label="Reply composer"
                        aria-modal={(composerExpanded && !composerDocked) || undefined}
                        role={composerExpanded && !composerDocked ? 'dialog' : undefined}
                        data-composer-layout={composerDocked ? 'docked' : composerExpanded ? 'full' : 'inline'}
                        data-drag-over={composerDragOver ? 'true' : undefined}
                        onDragOver={(e) => {
                          if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
                          e.preventDefault();
                          if (!composerDragOver) setComposerDragOver(true);
                        }}
                        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setComposerDragOver(false); }}
                        onDropCapture={(e) => {
                          const files = e.dataTransfer?.files;
                          setComposerDragOver(false);
                          if (!files || files.length === 0) return;
                          e.preventDefault();
                          e.stopPropagation();
                          addComposerFiles(files);
                        }}
                        onKeyDown={(e) => {
                          if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'F' || e.key === 'f')) {
                            e.preventDefault();
                            setComposerExpanded((v) => !v);
                            setTimeout(() => composerRef.current?.focus(), 0);
                            return;
                          }
                          if (composerExpanded && e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); setComposerExpanded(false); }
                        }}
                      >
                        {composerDocked && (
                          <p className="mb-2 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                            <span>Writing beside the thread. Scroll the ticket on the left while you write.</span>
                            <span className="shrink-0">Esc to go back</span>
                          </p>
                        )}
                        {/* 8 Dec 2026 (Vahid): someone else typing on this ticket should catch the
                            eye — their face with a typing bubble, moving dots and a slow sheen. */}
                        {othersWriting.length > 0 && (
                          <div role="status" className="tp-writing-strip mb-2 flex items-center gap-2.5 rounded-lg border border-amber-200 bg-amber-50/80 px-2.5 py-1.5 dark:border-amber-500/30 dark:bg-amber-500/10" data-testid="others-writing-strip">
                            <span className="flex flex-none items-center">
                              <span className="flex -space-x-2">
                                {othersWriting.slice(0, 3).map((v) => (
                                  <span key={v.email} className="rounded-full ring-2 ring-amber-50 dark:ring-transparent">
                                    <PersonAvatar name={v.name || v.email} photoUrl={v.photoUrl} size="h-6 w-6" textSize="text-[10px]" />
                                  </span>
                                ))}
                              </span>
                            </span>
                            <p data-testid="others-writing" className="min-w-0 text-xs font-medium text-amber-800 dark:text-amber-200">
                              {othersWriting.map((v) => `${(v.name || v.email).split(/\s+/)[0]} is writing ${v.composing === 'reply' ? 'a reply' : 'a note'}`).join(' · ')} on this ticket right now.
                            </p>
                            <TypingDots bubble className="flex-none" />
                          </div>
                        )}
                        {composerDragOver && (
                          <p className="mb-2 rounded-lg border-2 border-dashed border-primary/60 bg-primary/5 px-3 py-2 text-center text-xs font-medium text-primary" aria-hidden="true">
                            Drop to attach (up to {MAX_COMPOSER_FILES} files)
                          </p>
                        )}
                        {/* QA 07-06 #10: wraps + compact labels under sm so nothing
                            (Templates, Quick notes) ever exceeds a phone viewport. */}
                        <div role="group" aria-label="Composer mode" className="flex flex-wrap items-center gap-1.5 mb-2.5">
                          <button
                            onClick={() => switchComposerMode('reply')}
                            aria-pressed={composerMode === 'reply' && !replyTarget}
                            className={`tp-focus-ring inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                              composerMode === 'reply' && !replyTarget ? 'bg-blue-600 text-white border-blue-600' : 'bg-card text-muted-foreground border-border hover:border-blue-300 dark:hover:border-blue-500/40'
                            }`}
                          >
                            {/* One flex item: a separate span after the text node
                                collected both the flex gap AND the nbsp — QA 07-10
                                saw "Reply  to requester" with a double space. */}
                            <Mail className="w-3.5 h-3.5" aria-hidden="true" /> <span>Reply<span className="hidden sm:inline"> to requester</span></span>
                          </button>
                          <button
                            onClick={() => switchComposerMode('note')}
                            aria-pressed={composerMode === 'note'}
                            className={`tp-focus-ring inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                              composerMode === 'note' ? 'bg-amber-500 text-white border-amber-500' : 'bg-card text-muted-foreground border-border hover:border-amber-300 dark:hover:border-amber-500/40'
                            }`}
                          >
                            <StickyNote className="w-3.5 h-3.5" aria-hidden="true" /> <span className="sm:hidden">Note</span><span className="hidden sm:inline">Internal note</span>
                          </button>
                          <button
                            onClick={() => switchComposerMode('forward')}
                            aria-pressed={composerMode === 'forward'}
                            title={forwardAvailable ? 'Forward the description and the last public replies by e-mail' : 'Forwarding needs a send-capable workspace mailbox (Settings → Ticket Mailboxes, mode Send or Both)'}
                            className={`tp-focus-ring inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                              composerMode === 'forward' ? 'bg-violet-600 text-white border-violet-600' : 'bg-card text-muted-foreground border-border hover:border-violet-300 dark:hover:border-violet-500/40'
                            }`}
                          >
                            <Forward className="w-3.5 h-3.5" aria-hidden="true" /> Forward
                          </button>
                          {composerMode === 'reply' && replyTarget && (
                            /* QA 11-24 #8: the fourth mode while it lasts. */
                            <span className="inline-flex items-center rounded-lg border border-violet-600 bg-violet-600 text-xs font-semibold text-white">
                              <span className="inline-flex items-center gap-1.5 py-1.5 pl-3 pr-1.5">
                                <Reply className="w-3.5 h-3.5" aria-hidden="true" /> Reply to {replyTarget.firstName}
                              </span>
                              <button
                                type="button"
                                onClick={() => switchComposerMode('reply')}
                                aria-label={`Stop replying to ${replyTarget.firstName}; reply to the requester instead`}
                                title="Reply to the requester instead"
                                className="tp-focus-ring mr-1 rounded p-0.5 hover:bg-white/20"
                              >
                                <X className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </span>
                          )}

                          {composerMode === 'note' && visibleQuickNotes.length > 0 && (
                            <span ref={quickNotesRef} className="relative ml-auto">
                              <button
                                onClick={() => setQuickNotesOpen((v) => !v)}
                                aria-expanded={quickNotesOpen}
                                className="tp-focus-ring inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-amber-700 dark:text-amber-200 bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 hover:border-amber-400"
                              >
                                <StickyNote className="w-3.5 h-3.5" aria-hidden="true" />
                                <span className="hidden sm:inline">Quick notes&nbsp;</span>({visibleQuickNotes.length})
                              </button>
                              {quickNotesOpen && (
                                <span className="absolute right-0 top-full mt-1 z-30 w-72 max-w-[calc(100vw-2.5rem)] tp-card rounded-lg shadow-soft p-1.5 flex flex-col animate-scaleIn">
                                  <span className="max-h-52 overflow-y-auto settings-scrollbar flex flex-col">
                                    {visibleQuickNotes.map((note) => (
                                      <button
                                        key={note.id}
                                        onClick={() => insertQuickNote(note)}
                                        className="tp-focus-ring text-left px-2 py-1.5 text-sm rounded-md text-foreground/85 hover:bg-amber-50 dark:hover:bg-amber-500/15"
                                        title={note.bodyText.slice(0, 200)}
                                      >
                                        <span className="block truncate">{note.name}</span>
                                        <span className="block text-[10px] text-muted-foreground/75 truncate">{note.bodyText.slice(0, 60)}</span>
                                      </button>
                                    ))}
                                  </span>
                                  <span className="px-2 pt-1.5 mt-1 border-t border-border/60 text-[10px] text-muted-foreground/75">Admins manage these under Settings → Ticket Ops.</span>
                                </span>
                              )}
                            </span>
                          )}

                          {/* Reply templates are requester-facing content — internal
                              notes get Quick notes only (QA 07-07 #2). */}
                          {composerMode !== 'note' && (
                            <span ref={templatesRef} className="relative ml-auto">
                              <button
                                onClick={() => setTemplatesOpen((v) => !v)}
                                aria-expanded={templatesOpen}
                                className="tp-focus-ring inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-muted-foreground bg-card border border-border hover:border-blue-300 dark:hover:border-blue-500/40 hover:text-blue-700 dark:hover:text-blue-200"
                              >
                                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                                <span className="hidden sm:inline">Templates{templates.length > 0 ? ` (${templates.length})` : ''}</span>
                                <span className="sm:hidden">{templates.length > 0 ? `(${templates.length})` : 'Tpl'}</span>
                              </button>
                              {templatesOpen && (
                                <span className="absolute right-0 top-full mt-1 z-30 w-72 max-w-[calc(100vw-2.5rem)] tp-card rounded-lg shadow-soft p-1.5 flex flex-col animate-scaleIn">
                                  {templates.length === 0 && (
                                    <span className="px-2 py-1.5 text-xs text-muted-foreground/75">No templates yet — write a reply below, then save it here.</span>
                                  )}
                                  {templates.length > 5 && (
                                    <input
                                      type="search"
                                      autoFocus
                                      value={templateQuery}
                                      onChange={(e) => setTemplateQuery(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter' && shownTemplates[0]) { e.preventDefault(); insertTemplate(shownTemplates[0]); }
                                        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setTemplatesOpen(false); }
                                      }}
                                      placeholder="Find a template…"
                                      aria-label="Find a template"
                                      className="tp-focus-ring mb-1 w-full text-xs bg-card border border-input rounded-md px-2 py-1.5 placeholder:text-muted-foreground/75"
                                    />
                                  )}
                                  {templates.length > 0 && shownTemplates.length === 0 && (
                                    <span className="px-2 py-1.5 text-xs text-muted-foreground/75">No template matches “{templateQuery}”.</span>
                                  )}
                                  <span className="max-h-52 overflow-y-auto settings-scrollbar flex flex-col">
                                    {shownTemplates.map((template) => (
                                      <span key={template.id} className="flex items-center gap-1 group">
                                        <button
                                          onClick={() => insertTemplate(template)}
                                          className="tp-focus-ring flex-1 min-w-0 text-left px-2 py-1.5 text-sm rounded-md text-foreground/85 hover:bg-blue-50 dark:hover:bg-blue-500/15"
                                          title={template.bodyText.slice(0, 200)}
                                        >
                                          <span className="block truncate">{template.name}</span>
                                          <span className="block text-[10px] text-muted-foreground/75 truncate">{template.bodyText.slice(0, 60)}</span>
                                        </button>
                                        <button
                                          onClick={() => removeTemplate(template)}
                                          aria-label={`Delete template ${template.name}`}
                                          className="tp-focus-ring p-1 rounded text-muted-foreground/50 hover:text-red-600 dark:hover:text-red-300 hover:bg-red-50 dark:hover:bg-red-500/15"
                                        >
                                          <Trash2 className="w-3 h-3" aria-hidden="true" />
                                        </button>
                                      </span>
                                    ))}
                                  </span>
                                  <span className="flex items-center gap-1.5 border-t border-border/60 mt-1 pt-1.5 px-1">
                                    <input
                                      type="text"
                                      value={templateName}
                                      onChange={(e) => setTemplateName(e.target.value)}
                                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveTemplate(); } }}
                                      placeholder="Save current draft as…"
                                      aria-label="New template name"
                                      className="tp-focus-ring flex-1 min-w-0 text-xs bg-card border border-input rounded-md px-2 py-1.5 placeholder:text-muted-foreground/75"
                                    />
                                    <button
                                      onClick={saveTemplate}
                                      disabled={!templateName.trim() || !composerText.trim()}
                                      className="tp-focus-ring px-2 py-1.5 text-xs font-semibold rounded-md bg-primary text-primary-foreground hover:bg-blue-700 disabled:opacity-40"
                                    >
                                Save
                                    </button>
                                  </span>
                                </span>
                              )}
                            </span>
                          )}

                          {composerMode === 'reply' && greetingOn && (
                            <span className="inline-flex items-center gap-1.5" data-testid="greeting-controls">
                              <button
                                type="button"
                                onClick={() => applyGreeting()}
                                title={`Add “${fillGreetingPlaceholders(greetingCfg.greeting, greetingCtx()).split('\n')[0]}” above and the sign-off below your reply`}
                                className="tp-focus-ring inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-muted-foreground bg-card border border-border hover:border-blue-300 dark:hover:border-blue-500/40 hover:text-blue-700 dark:hover:text-blue-200"
                              >
                                <Hand className="w-3.5 h-3.5" aria-hidden="true" />
                                <span className="hidden sm:inline">Greeting</span>
                              </button>
                              <span className="relative inline-flex">
                                <button
                                  type="button"
                                  onClick={() => setGreetingMenuOpen((v) => !v)}
                                  aria-haspopup="menu"
                                  aria-expanded={greetingMenuOpen}
                                  aria-label="Greeting options"
                                  title={greetingPref !== 'manual' ? 'Added automatically when you start a reply — click to change' : 'Added only when you click Greeting — click to change'}
                                  className="tp-focus-ring -ml-1 inline-flex items-center px-1.5 py-1.5 rounded-lg text-xs text-muted-foreground bg-card border border-border hover:border-blue-300 dark:hover:border-blue-500/40 hover:text-blue-700 dark:hover:text-blue-200"
                                >
                                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                                {greetingMenuOpen && (
                                  <div role="menu" aria-label="Greeting options" className="absolute right-0 top-full mt-1 z-20 w-72 tp-card rounded-lg shadow-soft p-1 animate-popIn">
                                    {[
                                      ['auto', 'Add automatically when I start a reply', 'The greeting and sign-off are in every new reply; delete them if a reply does not need them.'],
                                      ['manual', 'Only when I click Greeting', 'Replies start empty.'],
                                    ].map(([value, label, hint]) => {
                                      const on = (greetingPref !== 'manual') === (value === 'auto');
                                      return (
                                        <button
                                          key={value}
                                          type="button"
                                          role="menuitemradio"
                                          aria-checked={on}
                                          onClick={() => { saveGreetingPref(value); setGreetingMenuOpen(false); }}
                                          className="tp-focus-ring flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted"
                                        >
                                          <span className={`mt-0.5 h-3.5 w-3.5 flex-shrink-0 rounded-full border ${on ? 'border-primary bg-primary' : 'border-input'}`} aria-hidden="true" />
                                          <span>
                                            <span className="block text-xs font-semibold text-foreground">{label}</span>
                                            <span className="block text-[11px] text-muted-foreground">{hint}</span>
                                          </span>
                                        </button>
                                      );
                                    })}
                                    <p className="px-2 pt-1 text-[10px] text-muted-foreground/75">Remembered for you, on every ticket.</p>
                                  </div>
                                )}
                              </span>
                            </span>
                          )}
                          {composerMode === 'reply' && !replyTarget && (
                            <span className="text-[11px] text-muted-foreground/75 truncate">
                              {isNative
                                ? (ticket.requester?.email ? `emails ${ticket.requester.email}` : '')
                                : 'sent via FreshService (emails the requester)'}
                            </span>
                          )}
                          {composerMode === 'note' && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-300 truncate" data-testid="note-audience">
                              <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />only your team sees this
                            </span>
                          )}
                        </div>
                        {/* 22 Nov 2026: the requester does not read replies (an
                            automated sender or an unattended mailbox). A hint,
                            asked once per ticket open; never blocks sending. */}
                        <ReplyAudienceWarning
                          ticketId={ticket?.id}
                          unattended={ticket?.requester?.unattended === true}
                          hasRequester={Boolean(ticket?.requester?.email)}
                          hasCc={(ticket?.ccEmails || []).length > 0 || (ticket?.replyCcEmails || []).length > 0}
                          show={composerMode === 'reply' && !replyTarget}
                        />
                        {composerMode === 'reply' && replyTarget && (
                          /* QA 11-24 #8: say plainly who this goes to, so nobody wonders. */
                          <div data-testid="reply-target" className="mb-2 border-l-2 border-violet-500 pl-2.5 text-xs">
                            <p className="flex flex-wrap items-baseline gap-x-1.5">
                              <span className="text-sm font-semibold text-foreground">Reply to {replyTarget.name || replyTarget.email}</span>
                              {replyTarget.name && <span className="text-muted-foreground">&lt;{replyTarget.email}&gt;</span>}
                            </p>
                            <p className="mt-0.5 text-muted-foreground">
                              Only {replyTarget.firstName} gets this{replyTarget.wasForwardedTo ? ', as an answer to their reply to your forward' : ''}.
                              {' '}{ticket?.requester?.name || 'The requester'} is not included, and it stays off the requester&rsquo;s conversation.
                              {' '}
                              <button
                                type="button"
                                onClick={() => switchComposerMode('reply')}
                                className="tp-focus-ring rounded font-medium text-primary hover:underline"
                              >
                                Reply to the requester instead
                              </button>
                            </p>
                          </div>
                        )}
                        {composerMode === 'reply' && heldDraftNotice && !pendingSend && (
                          <div role="alert" data-testid="held-draft-notice" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-l-2 border-amber-500 pl-2.5 text-xs text-amber-800 dark:text-amber-200">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 flex-1"><strong>This reply was not sent.</strong> It was still waiting its 5 seconds when the page was closed.</span>
                            <button type="button" onClick={() => sendComposer({ immediate: true })} className="tp-focus-ring rounded-md bg-primary px-2.5 py-1 font-semibold text-primary-foreground hover:bg-blue-700">Send it now</button>
                            <button type="button" onClick={() => setHeldDraftNotice(false)} className="tp-focus-ring rounded-md px-2 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground">Keep editing</button>
                          </div>
                        )}
                        {composerMode === 'reply' && (noteToReplyNotice || mentionInReplyConfirm) && (
                          <div role="alert" data-testid="note-to-reply-notice" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-l-2 border-amber-500 pl-2.5 text-xs text-amber-800 dark:text-amber-200">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                              {mentionInReplyConfirm
                                ? <>This text has an <strong>@mention</strong>, which only internal notes use. Sending it e-mails it to {replyTarget ? (replyTarget.name || replyTarget.email) : (ticket?.requester?.name || 'the requester')}.</>
                                : <>You wrote this as an internal note. As a reply it is e-mailed to {replyTarget ? (replyTarget.name || replyTarget.email) : (ticket?.requester?.name || 'the requester')}.</>}
                            </span>
                            <button
                              type="button"
                              onClick={() => switchComposerMode('note')}
                              className="tp-focus-ring rounded-md bg-amber-500 px-2.5 py-1 font-semibold text-white hover:bg-amber-600"
                            >
                              Keep it as a note
                            </button>
                            {mentionInReplyConfirm ? (
                              <button
                                type="button"
                                onClick={() => sendComposer({ mentionOk: true, ...(mentionInReplyConfirm.thenStatus ? { thenStatus: mentionInReplyConfirm.thenStatus } : {}) })}
                                className="tp-focus-ring rounded-md px-2 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                              >
                                {replyTarget ? `Send to ${replyTarget.firstName} anyway` : 'Send to the requester anyway'}
                              </button>
                            ) : (
                              <button type="button" onClick={() => setNoteToReplyNotice(false)} className="tp-focus-ring rounded-md px-2 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
                                It is a reply
                              </button>
                            )}
                          </div>
                        )}
                        {composerMode === 'reply' && (
                          <div className="mb-2" data-testid="reply-subject-row">
                            {replyTarget ? (
                              <p className="flex items-center gap-2 px-1 py-0.5 text-xs text-muted-foreground" title="Their subject, so it threads under their message">
                                <span className="shrink-0 font-medium">Subject</span>
                                <span className="min-w-0 truncate" data-testid="reply-target-subject">{participantReplySubject(ticket, { wasForwardedTo: replyTarget.wasForwardedTo })}</span>
                              </p>
                            ) : isNative ? (
                              subjectOpen ? (
                                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                                  <span className="shrink-0 font-medium">Subject</span>
                                  <input
                                    type="text"
                                    value={composerSubject}
                                    onChange={(e) => setComposerSubject(e.target.value)}
                                    onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setSubjectOpen(false); } }}
                                    maxLength={255}
                                    aria-label="Reply subject"
                                    className="tp-focus-ring flex-1 min-w-0 text-sm bg-card border border-input rounded-lg px-2.5 py-1.5 text-foreground/85 placeholder:text-muted-foreground/75"
                                    placeholder={ticket?.replySubjectDefault || 'Re: …'}
                                  />
                                  <button
                                    type="button"
                                    onClick={() => { setComposerSubject(''); setSubjectOpen(false); }}
                                    className="tp-focus-ring shrink-0 rounded px-1.5 py-1 text-[11px] text-muted-foreground/75 hover:text-muted-foreground hover:bg-muted"
                                    title="Use the default subject"
                                  >
                                    Reset
                                  </button>
                                </label>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setComposerSubject((v) => v || ticket?.replySubjectDefault || '');
                                    setSubjectOpen(true);
                                  }}
                                  aria-label="Edit reply subject"
                                  className="tp-focus-ring group flex w-full items-center gap-2 rounded-lg px-1 py-0.5 text-left text-xs text-muted-foreground hover:bg-muted/50"
                                >
                                  <span className="shrink-0 font-medium">Subject</span>
                                  <span className="min-w-0 truncate text-muted-foreground">
                                    {composerSubject.trim() || ticket?.replySubjectDefault || 'Re: …'}
                                  </span>
                                  <Pencil className="ml-auto h-3 w-3 shrink-0 text-muted-foreground/50 group-hover:text-blue-600 dark:group-hover:text-blue-300" aria-hidden="true" />
                                </button>
                              )
                            ) : (
                              <p className="px-1 text-[11px] text-muted-foreground/75">
                                {ticket?.replyLane === 'ticketpulse'
                                  ? `Sent from Ticket Pulse as you — “Re: ${ticket?.subject || 'Your ticket'} [${ticket?.displayRef || ''}]”. The reply comes back to this ticket and is recorded in FreshService.`
                                  : 'FreshService composes the subject for replies on FreshService tickets.'}
                              </p>
                            )}
                          </div>
                        )}
                        {composerMode === 'reply' && (
                          <div className="mb-2">
                            <CcChips value={composerCc} onChange={setComposerCc} collapseAfter={isPhone ? 2 : 0} />
                            {/* QA 09-09 #6: removing an additional requester here
                                drops them from THIS reply only — they stay on the
                                ticket and receive the next one. Say so, and point
                                at the control that actually removes them. */}
                            {removedAdditionalRequesters.length > 0 && (
                              <p className="mt-1 px-1 text-[11px] text-muted-foreground/75">
                                {removedAdditionalRequesters.join(', ')}
                                {removedAdditionalRequesters.length === 1 ? ' is an ' : ' are '}
                                additional requester{removedAdditionalRequesters.length === 1 ? '' : 's'} on this ticket
                                and won&rsquo;t get this reply. To stop future replies too, remove
                                {removedAdditionalRequesters.length === 1 ? ' them' : ' them'} from <strong>Also for</strong>.
                              </p>
                            )}
                          </div>
                        )}
                        {composerMode === 'forward' && (
                          <div className="mb-2">
                            {!forwardAvailable && (
                              <p role="alert" className="mb-2 flex items-start gap-1.5 rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-100">
                                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                                <span>
                                  <strong>Forwarding is not set up in this workspace.</strong> Forwards leave from a connected workspace mailbox, or from the e-mail service when the mailbox is read-only — and {currentWorkspace?.name || 'this workspace'} has neither right now
                                  (Settings → Ticket Mailboxes, or the global e-mail sender). Until then, reply to the requester and Cc the person instead.
                                </span>
                              </p>
                            )}
                            <CcChips value={forwardTo} onChange={setForwardTo} placeholder="Forward to…" label="Forward recipients" />
                            <p className="mt-1 text-[10px] text-muted-foreground/75">
                              Sends your note, any files you attach, the ticket&rsquo;s own files ticked below, the description and the last public replies. The requester is not included; the forward is kept on the ticket for your team.
                            </p>
                            <ForwardAttachmentPicker
                              files={forwardGroups.files}
                              pictures={forwardGroups.pictures}
                              internal={forwardGroups.internal}
                              value={forwardSelection}
                              onChange={setForwardPick}
                              disabled={isSending}
                            />
                          </div>
                        )}
                        <Suspense fallback={<div className="rounded-lg border border-input bg-card" style={{ minHeight: 320 }} aria-busy="true" />}>
                          <ComposerEditor
                            ref={composerRef}
                            // "/" menu (new editor): quick notes in a note, templates in a reply.
                            slashItems={composerSlashItems}
                            slashLabel={composerMode === 'note' ? 'Quick notes' : 'Templates'}
                            completionPhrases={completionPhrases}
                            completionOn={newEditorOn && completionOn && composerMode !== 'forward'}
                            value={composerBody}
                            onChange={({ html, text }) => {
                              setComposerBody(html);
                              setComposerText(text);
                              // A paste's pictures have reached the text with this change.
                              pendingPastedRef.current.clear();
                              if (!text.trim()) { noteOriginRef.current = false; setNoteToReplyNotice(false); setMentionInReplyConfirm(false); }
                              else if (composerMode === 'note') noteOriginRef.current = true;
                            }}
                            onSubmit={(o) => {
                              if (!o?.shift || composerMode === 'forward') { sendComposer(); return; }
                              // Ctrl+Shift+Enter: send and set the status used last; none yet → pick one.
                              if (sendStatusPref && sendStatusChoices.includes(sendStatusPref)) sendComposer({ thenStatus: sendStatusPref });
                              else setSendMenuOpen(true);
                            }}
                            placeholder={composerMode === 'reply'
                              ? `Write a reply to ${replyTarget ? replyTarget.firstName : 'the requester'}… (Ctrl+Enter to send)`
                              : composerMode === 'forward'
                                ? 'Optional note to include above the forwarded thread…'
                                : 'Add context for the team (never emailed) · type @ to tell a colleague…'}
                            // @mentions: internal notes only — a reply goes to the requester word for word.
                            mentionPeople={composerMode === 'note' ? mentionPeople : null}
                            onMention={(person) => setComposerMentions((list) => (list.some((p) => p.id === person.id) ? list : [...list, person]))}
                            ariaLabel={composerMode === 'reply' ? 'Reply body' : composerMode === 'forward' ? 'Forward note' : 'Internal note body'}
                            minHeight={280}
                            className={composerMode === 'note' ? 'bg-amber-50/25 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30' : composerMode === 'forward' ? 'bg-violet-50/30 dark:bg-violet-500/10 border-violet-200 dark:border-violet-500/30' : 'bg-card border-input'}
                            onImagePaste={(file) => {
                              const ext = ((file.type || 'image/png').split('/')[1] || 'png').replace('jpeg', 'jpg');
                              const name = `pasted-image-${pasteCountRef.current + 1}.${ext}`;
                              // A picture the message cannot carry gets no "[Image: …]" in the text
                              // (QA 11-16 #3). Pasted pictures and attached files share the cap.
                              // A picture counts while it is in the text, or pasted and not there yet
                              // (several in one paste reach the text together); one taken out does not.
                              const pasted = composerPastedRef.current;
                              const inText = pastedInBody(pasted, composerBody, composerText).length;
                              if (composerFilesRef.current.length + inText + pendingPastedRef.current.size + 1 > MAX_COMPOSER_FILES) {
                                showToast('red', droppedFilesMessage([{ name: 'The pasted picture' }]), { duration: 6000 });
                                return null;
                              }
                              // QA 12-14 #1: an inline picture only — no chip under the editor.
                              setComposerPasted([...pasted, new File([file], name, { type: file.type || 'image/png' })]);
                              pendingPastedRef.current.add(name);
                              pasteCountRef.current += 1;
                              return name;
                            }}
                            pictureSrc={pastedPictureSrc}
                            pictureVersion={pictureVersion}
                            // Review round 1: "Annotate" on a pasted picture opens the markup editor.
                            onAnnotatePicture={(name) => {
                              if (composerPastedRef.current.some((f) => f.name.toLowerCase() === String(name || '').toLowerCase())) setAnnotateName(name);
                            }}
                            // Phase D: read-only signature — the server appends it
                            // to the outbound email; never seeded into the editable
                            // HTML (draft/double-append safety). QA 10-09 #4: shown
                            // inside the editor frame, right under the message.
                            footer={composerMode === 'reply' && Boolean(meta?.actor?.technicianId)
                              ? <ComposerSignatureStrip workspaceId={currentWorkspace?.id} />
                              : null}
                            expanded={composerExpanded}
                            onToggleExpand={() => {
                              setComposerExpanded((v) => !v);
                              setTimeout(() => composerRef.current?.focus(), 0);
                            }}
                          />
                        </Suspense>
                        {assist.panel}
                        {/* Review round 1: a restored draft names a picture this browser no longer has. */}
                        {lostPictures.length > 0 && (
                          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300" role="status" data-testid="lost-pictures">
                            <AlertTriangle className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
                            {lostPictures.length === 1
                              ? 'A picture in this draft is not available any more. Paste it again, or it goes as the text “[Image: …]”.'
                              : `${lostPictures.length} pictures in this draft are not available any more. Paste them again, or they go as the text “[Image: …]”.`}
                          </p>
                        )}
                        {composerFiles.length > 0 && (
                          <ul className="mt-2 flex flex-wrap gap-2 items-start" aria-label="Files to attach">
                            {composerFiles.map((file) => (
                              <StagedFileChip
                                key={`${file.name}-${file.size}`}
                                file={file}
                                storedOnly={file.size > 3 * 1024 * 1024 && composerMode !== 'note'}
                                onRemove={() => setComposerFiles((prev) => prev.filter((f) => f !== file))}
                                onEdit={() => setEditFile(file)}
                              />
                            ))}
                          </ul>
                        )}
                        <div className="flex items-center justify-between mt-2 gap-2">
                          <span className="flex items-center gap-2 min-w-0">
                            {/* Attach on all three modes (QA 11-16 #2: Forward had none). */}
                            <input
                              ref={composerFileInputRef}
                              type="file"
                              multiple
                              className="hidden"
                              data-testid="composer-file-input"
                              onChange={(e) => { addComposerFiles(e.target.files); e.target.value = ''; }}
                            />
                            <button
                              onClick={() => composerFileInputRef.current?.click()}
                              disabled={composerFiles.length >= MAX_COMPOSER_FILES}
                              className="tp-focus-ring inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-muted-foreground bg-card border border-border rounded-lg hover:border-blue-300 dark:hover:border-blue-500/40 hover:text-blue-700 dark:hover:text-blue-200 disabled:opacity-50"
                              title={`Attach files (up to ${MAX_COMPOSER_FILES} · 100 MB each${composerMode === 'note' ? '' : `; files up to 3 MB are e-mailed with the ${composerMode === 'forward' ? 'forward' : 'reply'}`})`}
                            >
                              <Paperclip className="w-3.5 h-3.5" aria-hidden="true" />
                              Attach
                            </button>
                            {composerMode !== 'forward' && <EmojiPicker onPick={(ch) => composerRef.current?.insertText?.(ch)} />}
                            {assist.menu}
                            <button
                              type="button"
                              onClick={() => setShortcutsOpen(true)}
                              title="Keyboard shortcuts (?)"
                              aria-label="Keyboard shortcuts"
                              className="tp-focus-ring hidden sm:inline-flex items-center rounded-lg p-1.5 text-muted-foreground/75 hover:bg-muted hover:text-foreground"
                            >
                              <Keyboard className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            {/* QA 12-07 #1: pin this note to the top once it is added. */}
                            {composerMode === 'note' && canPin && (
                              <button
                                type="button"
                                onClick={() => setPinNextNote((v) => !v)}
                                aria-pressed={pinNextNote}
                                aria-label="Pin to the top of the ticket"
                                title={pinNextNote ? 'Pinned to the top once added (click to undo)' : 'Pin to the top of the ticket'}
                                data-testid="composer-pin-toggle"
                                className={`tp-focus-ring inline-flex items-center gap-1 rounded-lg p-1.5 text-xs font-semibold transition-colors ${
                                  pinNextNote
                                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200'
                                    : 'text-muted-foreground/75 hover:bg-muted hover:text-foreground'
                                }`}
                              >
                                <Pin className={`w-3.5 h-3.5 ${pinNextNote ? 'fill-current' : ''}`} aria-hidden="true" />
                                {pinNextNote && <span>Pin</span>}
                              </button>
                            )}
                            {composerText.trim() && !pendingSend && (
                              <span className="text-[10px] text-muted-foreground/50 truncate" title="Drafts are kept per ticket until sent">draft saved</span>
                            )}
                          </span>
                          {pendingSend && (
                            <span role="status" data-testid="pending-send" className="ml-auto inline-flex items-center gap-2 text-sm font-semibold text-foreground" title="If you leave this ticket now, the reply is sent">
                              <Loader2 className="h-4 w-4 animate-spin text-primary motion-off:animate-none" aria-hidden="true" />
                              Sending in {pendingLeft} s
                              <button type="button" onClick={() => setPendingSend(null)} className="tp-focus-ring rounded-lg border border-border bg-card px-3 py-1.5 text-sm font-semibold hover:bg-muted">Undo</button>
                            </span>
                          )}
                          {(() => {
                            const sendDisabled = isSending || (composerMode === 'forward' ? (forwardTo.length === 0 || !forwardAvailable) : !composerText.trim());
                            const tone = composerMode === 'reply' ? 'bg-primary text-primary-foreground hover:bg-blue-700'
                              : composerMode === 'forward' ? 'bg-violet-600 text-white hover:bg-violet-700'
                                : 'bg-amber-500 text-white hover:bg-amber-600';
                            const withStatus = composerMode !== 'forward' && sendStatusChoices.length > 0;
                            const verb = composerMode === 'reply' ? 'Send' : 'Add note';
                            return (
                              <span ref={sendMenuRef} className="relative inline-flex shadow-subtle rounded-lg">
                                <button
                                  onClick={sendComposer}
                                  disabled={sendDisabled}
                                  title={`${composerMode === 'reply' ? `E-mails ${replyTarget ? `${replyTarget.name || replyTarget.email} only` : (ticket?.requester?.name || 'the requester')}` : composerMode === 'forward' ? 'Forward the thread' : 'Only your team sees it'} (${MOD}+Enter)`}
                                  className={`tp-focus-ring inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50 ${withStatus ? 'rounded-l-lg' : 'rounded-lg'} ${tone}`}
                                >
                                  {isSending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}
                                  {pendingSend ? 'Send now' : composerMode === 'reply' ? 'Send reply' : composerMode === 'forward' ? 'Forward thread' : 'Add note'}
                                </button>
                                {withStatus && (
                                  <button
                                    type="button"
                                    onClick={() => setSendMenuOpen((v) => !v)}
                                    disabled={sendDisabled}
                                    aria-haspopup="menu"
                                    aria-expanded={sendMenuOpen}
                                    aria-label={`${verb} and set status`}
                                    title={`${verb} and set status (${MOD}+Shift+Enter uses the last one)`}
                                    className={`tp-focus-ring inline-flex items-center rounded-r-lg border-l border-white/30 px-2 py-2 disabled:opacity-50 ${tone}`}
                                  >
                                    <ChevronDown className="w-4 h-4" aria-hidden="true" />
                                  </button>
                                )}
                                {withStatus && sendMenuOpen && (
                                  <div role="menu" aria-label={`${verb} and set status`} data-testid="send-status-menu" className="absolute bottom-full right-0 z-30 mb-1 w-64 tp-card rounded-lg p-1 shadow-soft animate-popIn">
                                    <p className="px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground">{verb} and set status to</p>
                                    {sendStatusChoices.map((st) => (
                                      <button
                                        key={st}
                                        type="button"
                                        role="menuitem"
                                        onClick={() => sendComposer({ thenStatus: st })}
                                        className="tp-focus-ring flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground/85 hover:bg-muted"
                                      >
                                        <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass((statusDefs || []).find((d) => d.name === st))}`} aria-hidden="true" />
                                        <span className="min-w-0 flex-1 truncate">{st}</span>
                                        {st === sendStatusPref && <span className="shrink-0 text-[10px] text-muted-foreground"><Keys keys={[MOD, 'Shift', 'Enter']} /></span>}
                                      </button>
                                    ))}
                                    {!canWrite && <p className="px-2 pb-1 pt-1.5 text-[10px] text-muted-foreground/75">FreshService ticket: the status change asks you to confirm.</p>}
                                    {composerMode === 'reply' && (
                                      <label className="mt-1 flex items-start justify-between gap-3 border-t border-border px-2 pb-1 pt-2">
                                        <span>
                                          <span className="block text-xs font-medium text-foreground">5 seconds to undo a reply</span>
                                          <span className="block text-[10px] text-muted-foreground">Replies wait 5 s with an Undo. Send again to send at once; leaving the ticket sends it too. Remembered for you.</span>
                                        </span>
                                        <Switch checked={undoSendOn} onCheckedChange={(v) => saveUndoSend(Boolean(v))} aria-label="5 seconds to undo a reply" />
                                      </label>
                                    )}
                                  </div>
                                )}
                              </span>
                            );
                          })()}
                        </div>
                      </section>,
                    ) : isNative ? (
                      <div className="tp-surface rounded-xl p-4 text-center text-sm text-muted-foreground">
                    Native ticketing is disabled for this workspace, so the conversation is read-only.
                      </div>
                    ) : null}
                  </>
                )}

                {pageTab === 'approvals' && (
                  <section ref={approvalsSectionRef} className="tp-card rounded-xl p-4 sm:p-5 scroll-mt-20" aria-label="Approvals">
                    <div className="flex flex-wrap items-center gap-2 mb-3">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-300" aria-hidden="true" />
                      <h2 className="text-sm font-bold text-foreground">Approvals</h2>
                      {/* QA 08-11 #4: approvals are TP-only — say so where they live. */}
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-200/80 bg-amber-50/70 dark:bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-200 whitespace-nowrap">
                        <ShieldCheck className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
                        Ticket Pulse feature — not synced to FreshService
                      </span>
                    </div>

                    {approvalQuestionForMe && (
                      <AskedYouBanner waiting={approvalQuestionForMe} onAnswer={answerApprovalQuestion} className="mb-3" />
                    )}

                    {(ticket.approvals?.length || 0) === 0 && requestableApprovalCategories.length > 0 && (
                      <p className="text-sm text-muted-foreground/75">No approvals yet. Use the <span className="font-semibold text-primary">+</span> on the Approvals tab to request one.</p>
                    )}
                    {(ticket.approvals?.length || 0) > 0 && (
                      <ApprovalTimeline
                        approvals={ticket.approvals}
                        meta={meta}
                        savingField={savingField}
                        ticketId={ticketId}
                        requester={ticket.requester ? { name: ticket.requester.name || null, email: ticket.requester.email || null } : null}
                        onDecide={(apId, decision, note = null, extra = {}) => applyChange(`approval-${apId}`, () => ticketsAPI.decideApproval(ticketId, apId, decision, note, extra))}
                        onAsk={(apId, payload) => applyChange(`approval-${apId}`, () => ticketsAPI.askApproval(ticketId, apId, payload))}
                        onAnswer={async (messageId, payload) => {
                          const ok = await applyChange(`approval-answer-${messageId}`, () => ticketsAPI.answerApprovalMessage(ticketId, messageId, payload));
                          // The answered question leaves the banner and the rail badge.
                          refreshQuestionsForMe();
                          return ok;
                        }}
                        focusQuestion={focusApprovalQuestion}
                        onAskRequester={(messageId) => applyChange(`approval-answer-${messageId}`, () => ticketsAPI.askRequesterInstead(ticketId, messageId), { label: `Sent to ${ticket.requester?.name || 'the requester'}` })}
                        onAnswerConditions={async (apId, payload) => {
                          const ok = await applyChange(`approval-${apId}`, () => ticketsAPI.answerApprovalConditions(ticketId, apId, payload), { label: payload.submit ? 'Answers sent to the approver' : 'Answers saved' });
                          if (!ok) throw new Error('Not saved — see the message above.');
                        }}
                        onResubmit={(apId, note) => applyChange(`approval-${apId}`, () => ticketsAPI.resubmitApproval(ticketId, apId, { note }))}
                        onCancel={(apId) => applyChange(`approval-${apId}`, () => ticketsAPI.cancelApproval(ticketId, apId), { label: 'Approval request cancelled' })}
                        onEscalate={(apId, note) => applyChange(`approval-${apId}`, () => ticketsAPI.escalateApproval(ticketId, apId, { note }))}
                        onForward={(apId, toEmail, note) => applyChange(`approval-${apId}`, () => ticketsAPI.forwardApproval(ticketId, apId, { toEmail, note }))}
                        onChangeDecision={(target) => { setChangeNote(''); setChangeApprovalTarget(target); }}
                        onDeleteRequest={(group) => setDeleteApprovalTarget(group)}
                        canChangeHardware={(requestedBy) => isAdmin || (actorEmail && String(requestedBy || '').toLowerCase() === String(actorEmail).toLowerCase())}
                        onChangeHardware={(apId, hardware) => applyChange(`approval-${apId}`, () => ticketsAPI.changeApprovalHardware(ticketId, apId, hardware))}
                      />
                    )}

                    {requestableApprovalCategories.length === 0 && (
                      <p className="text-sm text-muted-foreground/75">
                        No approval categories are set up yet. An admin can add them under <span className="font-medium">Settings → Approval Categories</span>.
                      </p>
                    )}
                  </section>
                )}

                {pageTab === 'ai' && (
                  <>
                    {/* Autofill v2: the intake run that drafted this ticket (renders nothing when there is none). */}
                    <AutofillRunCard ticketId={ticketId} showAdminLink={wsRole === 'admin'} />
                    {/* Auto-help (shadow): the drafted first answer, when a playbook ran (renders nothing otherwise). */}
                    <AutoHelpRunCard ticketId={ticketId} />
                    {/* Knowledge on the ticket: judge the draft in one click, and the articles that fit (renders nothing when neither exists). */}
                    <TicketKnowledgeCard ticketId={ticketId} />
                    <TicketAiTab
                      ticket={ticket}
                      technicians={meta?.technicians || []}
                      canReview={wsRole === 'admin' || wsRole === 'reviewer'}
                      isAdmin={wsRole === 'admin'}
                      aiVisibility={ticket.aiVisibility || meta?.aiVisibility || null}
                    />
                  </>
                )}

                {/* Related tab (30 Sep 2026): parent / child, explicit links and
                    related tickets moved out of the side panel into their own tab. */}
                {pageTab === 'links' && (
                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start" data-testid="ticket-related-tab">
                    <div className="space-y-4 min-w-0">
                      {/* Explicit ticket links (duplicate/related/parent) + merge */}
                      <TicketFamilyCard
                        ticketId={ticketId}
                        canWrite={meta?.actor?.kind !== 'agent'}
                        refreshToken={ticket?.updatedAt}
                        onNavigate={goToTicket}
                      />

                      <TicketLinksCard
                        ticketId={ticketId}
                        canWrite={canConverse}
                        canMerge={ticketingOn}
                        onMerged={() => { lastLocalMutationRef.current = Date.now(); fetchTicket({ silent: true }); showToast('emerald', 'Ticket merged — the conversation continues on the target'); }}
                        onReopened={() => { lastLocalMutationRef.current = Date.now(); fetchTicket({ silent: true }); showToast('emerald', 'Reopened — this ticket is back in the queue'); }}
                        refreshToken={ticket?.updatedAt}
                        onNavigate={goToTicket}
                      />
                    </div>
                    <div className="space-y-4 min-w-0">
                      {/* Related tickets: facts first, suggestions clearly labeled */}
                      {relatedHasAny ? (
                        <div className="tp-card rounded-xl p-4">
                          <div className="flex items-center gap-2 mb-2.5">
                            <History className="w-4 h-4 text-blue-500" aria-hidden="true" />
                            <h2 className="text-sm font-bold text-foreground">Related</h2>
                          </div>
                          {/* A team mailbox or an alert sender (14 Oct 2026): its
                              other tickets are other people's requests. */}
                          {related.requesterVolume && (
                            <p className="mb-2.5 text-xs text-muted-foreground" data-testid="related-bulk-sender">
                              {ticket?.requester?.name || 'This requester'} sends a lot of tickets ({related.requesterVolume.last30Days} in the last 30 days), so they are not listed here.{' '}
                              {ticket?.requesterId && (
                                <Link to={`/tickets?requesterId=${ticket.requesterId}&requesterName=${encodeURIComponent(ticket.requester?.name || '')}&status=any&created=all`} className="tp-focus-ring text-primary hover:underline">
                                  See all {related.sameRequesterCount}
                                </Link>
                              )}
                            </p>
                          )}
                          {related.sameRequester.length > 0 && (
                            <>
                              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-1">
                          Other tickets from this requester
                              </p>
                              <ul className="space-y-1 mb-2.5">
                                {related.sameRequester.map((r) => (
                                  <li key={r.id} className="flex items-center gap-1">
                                    <Link
                                      to={`/tickets/${r.id}`}
                                      className="tp-focus-ring flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-blue-50/60 dark:hover:bg-blue-500/10 border border-transparent hover:border-blue-100 dark:hover:border-blue-500/20"
                                    >
                                      <span className="font-mono text-[10px] font-semibold text-muted-foreground/75 whitespace-nowrap">{r.displayRef}</span>
                                      <span className="min-w-0 flex-1 text-xs text-foreground/85 truncate">{r.subject || '(no subject)'}</span>
                                      <StatusPill status={r.status} className="!text-[9px] !px-1.5" />
                                    </Link>
                                    {mergeableHere(r) && <RelatedMergeButton source={r} target={ticket} canDeleteFs={canReview && fsOn} fsEnabled={fsOn} onMerged={afterRelatedMerge} />}
                                  </li>
                                ))}
                              </ul>
                            </>
                          )}
                          {related.nearDuplicates.length > 0 && !dupeDismissed && (
                            <div className="rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50/60 dark:bg-amber-500/10 p-2">
                              <div className="flex items-center gap-1.5 mb-1">
                                <Sparkles className="w-3 h-3 text-amber-500" aria-hidden="true" />
                                <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-200">
                            Suggestion — same subject within 7 days
                                </span>
                                <button
                                  onClick={dismissDupes}
                                  aria-label="Dismiss duplicate suggestion"
                                  className="tp-focus-ring ml-auto p-0.5 rounded text-amber-400 hover:text-amber-700 dark:hover:text-amber-200"
                                >
                                  <X className="w-3 h-3" aria-hidden="true" />
                                </button>
                              </div>
                              <ul className="space-y-1">
                                {related.nearDuplicates.map((r) => (
                                  <li key={r.id} className="flex items-center gap-1">
                                    <Link
                                      to={`/tickets/${r.id}`}
                                      className="tp-focus-ring flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1 rounded-md hover:bg-amber-100/70 dark:hover:bg-amber-500/15"
                                    >
                                      <span className="font-mono text-[10px] font-semibold text-amber-600 dark:text-amber-300 whitespace-nowrap">{r.displayRef}</span>
                                      <span className="min-w-0 flex-1 text-xs text-foreground/85 truncate">{r.subject || '(no subject)'}</span>
                                      <span className="text-[10px] text-muted-foreground/75 whitespace-nowrap" title={pageTime.title(r.createdAt)}>{pageTime.ago(r.createdAt)}</span>
                                    </Link>
                                    {mergeableHere(r) && <RelatedMergeButton source={r} target={ticket} canDeleteFs={canReview && fsOn} fsEnabled={fsOn} onMerged={afterRelatedMerge} />}
                                  </li>
                                ))}
                              </ul>
                              <p className="mt-1 text-[10px] text-amber-600/80">Might be unrelated — treat as a hint, not a fact.</p>
                            </div>
                          )}
                          {related.similarByContent?.length > 0 && (
                            <div className={`rounded-lg border border-violet-200 dark:border-violet-500/30 bg-violet-50/50 dark:bg-violet-500/10 p-2 ${related.nearDuplicates.length > 0 && !dupeDismissed ? 'mt-2' : ''}`}>
                              <div className="flex items-center gap-1.5 mb-1">
                                <Sparkles className="w-3 h-3 text-violet-500" aria-hidden="true" />
                                <span className="text-[10px] font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-200">
                            AI suggestion — similar by content
                                </span>
                              </div>
                              <ul className="space-y-1">
                                {related.similarByContent.map((r) => (
                                  <li key={r.id} className="flex items-center gap-1">
                                    <Link
                                      to={`/tickets/${r.id}`}
                                      className="tp-focus-ring flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1 rounded-md hover:bg-violet-100/70 dark:hover:bg-violet-500/15"
                                    >
                                      <span className="font-mono text-[10px] font-semibold text-violet-600 dark:text-violet-300 whitespace-nowrap">{r.displayRef}</span>
                                      <span className="min-w-0 flex-1 text-xs text-foreground/85 truncate">{r.subject || '(no subject)'}</span>
                                      <span
                                        className="text-[10px] font-semibold text-violet-500 whitespace-nowrap"
                                        title="Content similarity (cosine over text embeddings)"
                                      >
                                        {Math.round((r.similarity || 0) * 100)}%
                                      </span>
                                    </Link>
                                    {mergeableHere(r) && <RelatedMergeButton source={r} target={ticket} canDeleteFs={canReview && fsOn} fsEnabled={fsOn} onMerged={afterRelatedMerge} />}
                                  </li>
                                ))}
                              </ul>
                              <p className="mt-1 text-[10px] text-violet-600/80">Matched on wording, not history — verify before acting.</p>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="tp-card rounded-xl p-4">
                          <div className="flex items-center gap-2 mb-1.5">
                            <History className="w-4 h-4 text-blue-500" aria-hidden="true" />
                            <h2 className="text-sm font-bold text-foreground">Related</h2>
                          </div>
                          <p className="text-sm italic text-muted-foreground">{related ? 'No other related tickets found. Parent and child tickets are listed on the left.' : 'Looking for related tickets…'}</p>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {pageTab === 'attachments' && (
                  <TicketAttachmentsTab
                    ticketId={ticketId}
                    attachments={listedAttachments}
                    signatureImages={ticketAttachments.filter((a) => a.recurring)}
                    entries={conversationEntries}
                    onPreview={previewImage}
                    onDownload={downloadAttachment}
                    onJumpToEntry={jumpToEntry}
                    canUpload={canWrite}
                    onUpload={uploadAttachments}
                    uploading={savingField === 'attachments'}
                    onMerged={({ fileName, pageCount }) => {
                      fetchTicket({ silent: true });
                      showToast('emerald', `${fileName} attached (${pageCount} page${pageCount === 1 ? '' : 's'})`);
                    }}
                    nameForEmail={nameForEmail}
                    ticketRef={ticket.displayRef || `TP-${ticket.nativeNumber || ticket.id}`}
                    subject={ticket.subject}
                    // 4.4.08: edit / revert a file's name (agents who can work the ticket).
                    canRename={canConverse && !actorReadOnly}
                    // 25 Nov 2026: Remove on the tab too, with the same rule as the side panel's
                    // card (the uploader or an admin, on a ticket you can write to).
                    canRemove={(a) => Boolean(canWrite && !actorReadOnly && (meta?.actor?.email === a.uploadedBy || meta?.actor?.kind === 'admin' || meta?.actor?.workspaceRole === 'admin'))}
                    onRemoved={(a) => {
                      fetchTicket({ silent: true });
                      showToast('emerald', `${attachmentName(a)} removed`);
                    }}
                    onRenamed={attachmentRenamed}
                  />
                )}

                {pageTab === 'tasks' && (
                  <TicketTasksTab
                    ticketId={ticketId}
                    technicians={meta?.technicians || []}
                    canWrite={canConverse}
                    ticketOrigin={ticket.origin}
                    onCountChange={setTaskOpenCount}
                  />
                )}

                {pageTab === 'history' && (
                  <TicketHistoryTimeline
                    items={historyItems}
                    hideMachine={hideMachine}
                    onToggleMachine={toggleHideMachine}
                    hiddenMachineCount={hiddenMachineCount}
                    statusTone={(status) => statusToneFromDefs(statusDefs, status)}
                    photoForName={photoForName}
                    technicians={meta?.technicians || []}
                  />
                )}
              </div>

              {/* Sidebar */}
              {detailsOpen && (
                <button
                  type="button"
                  aria-label="Close ticket details"
                  onClick={() => setDetailsOpen(false)}
                  className="fixed inset-0 z-[58] cursor-default bg-black/45 md:hidden"
                />
              )}
              <aside
                className={`tp-dock-hide space-y-4 lg:col-start-2 lg:row-start-1 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-[59] max-md:max-h-[84dvh] max-md:overflow-y-auto max-md:overscroll-contain max-md:rounded-t-2xl max-md:border-t max-md:border-border max-md:bg-background max-md:px-4 max-md:pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] max-md:shadow-soft ${detailsOpen ? 'motion-on:max-md:animate-in motion-on:max-md:slide-in-from-bottom motion-on:max-md:duration-200' : 'max-md:hidden'}`}
                aria-label="Ticket properties"
                data-testid="ticket-properties"
                data-sheet-open={detailsOpen ? 'true' : 'false'}
              >
                <div className="sticky top-0 z-10 -mx-4 flex items-center gap-2 border-b border-border/60 bg-background px-4 py-2.5 md:hidden">
                  <span aria-hidden="true" className="absolute left-1/2 top-1 h-1 w-9 -translate-x-1/2 rounded-full bg-muted-foreground/30" />
                  <span className="min-w-0 flex-1 truncate pt-1 text-sm font-semibold text-foreground">Details · {ticket.displayRef}</span>
                  <button
                    type="button"
                    onClick={() => setDetailsOpen(false)}
                    className="tp-focus-ring mt-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-primary"
                    data-testid="ticket-details-done"
                  >
                    Done
                  </button>
                </div>
                {/* Status & SLA */}
                <div className="tp-card rounded-xl p-4 space-y-3.5">
                  <SidebarField label="Status" flash={Boolean(liveChanges.status)} onAck={() => ackChange('status')}>
                    <FancySelect
                      value={ticket.status}
                      disabled={(!canWrite && !fsEditable) || savingField === 'status'}
                      onChange={(next) => {
                        const prev = ticket.status;
                        if (canWrite) {
                          changeStatusGated(next, prev, 'status');
                        } else requestFsSync([{ field: 'Status', from: ticket.status, to: next }], { status: next }).catch(() => {});
                      }}
                      aria-label="Ticket status"
                      options={[
                        ...statusOptions.map((st) => ({ value: st, label: st, dot: statusDotClass((statusDefs || []).find((d) => d.name === st)) })),
                        ...(statusOptions.includes(ticket.status) ? [] : [{ value: ticket.status, label: ticket.status }]),
                      ]}
                    />
                    {ticket.readyToCloseAt && !isTerminalStatus(statusDefs, ticket.status) && (
                      <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-4 text-emerald-700 dark:text-emerald-200" data-testid="ready-to-close">
                        <CheckCheck className="mt-px h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                        <span>Every child ticket is done — this one is ready to close.</span>
                      </p>
                    )}
                    <AlertOccurrenceStrip ticket={ticket} />
                    {ticket.resolutionReason && (
                      <p className="mt-1 text-[11px] text-muted-foreground" data-testid="resolution-reason">
                        <span className="font-medium text-foreground/85">{reasonLabel(ticket.resolutionReason)}</span>
                        {ticket.resolutionNote ? <> — {ticket.resolutionNote}</> : null}
                      </p>
                    )}
                    {resolvePrompt && (
                      <ResolveReasonModal
                        ticketRef={ticket.displayRef || `TP-${ticket.nativeNumber || ticket.id}`}
                        targetStatus={resolvePrompt.next}
                        busy={savingField === resolvePrompt.field}
                        onConfirm={confirmResolveReason}
                        onClose={cancelResolveReason}
                      />
                    )}
                  </SidebarField>

                  <SidebarField label="Priority" flash={Boolean(liveChanges.priority)} onAck={() => ackChange('priority')}>
                    <FancySelect
                      value={ticket.priority}
                      disabled={(!canWrite && !fsEditable) || savingField === 'priority'}
                      onChange={(raw) => {
                        const next = Number(raw);
                        const prev = ticket.priority;
                        if (canWrite) {
                          applyChange('priority', () => ticketsAPI.update(ticketId, { priority: next }), {
                            label: `Priority → ${PRIORITY_LABELS[next]}`,
                            undo: () => ticketsAPI.update(ticketId, { priority: prev }),
                          });
                        } else requestFsSync([{ field: 'Priority', from: PRIORITY_LABELS[ticket.priority], to: PRIORITY_LABELS[next] }], { priority: next }).catch(() => {});
                      }}
                      aria-label="Ticket priority"
                      options={[1, 2, 3, 4].map((p) => ({ value: p, label: PRIORITY_LABELS[p], dot: PRIORITY_STRIP_COLORS[p] }))}
                    />
                    {/* QA 11-23 #2: who set this priority, when, and why. */}
                    <PriorityReasonLine reason={ticket.priorityReason} priority={ticket.priority} className="mt-1.5" />
                  </SidebarField>

                  {/* SLA clocks. TP-born (canWrite): pencil-editable — presets
                      or a custom datetime, null clears (QA 08-04 #13). The
                      rows render even without a clock so agents can SET one.
                      FS-born: the resolution due is editable through the
                      FreshService write-back confirmation (29 Sep 2026); it
                      can be moved but not removed. First response stays
                      FreshService's. */}
                  {(ticket.frDueBy || ticket.dueBy || canWrite) && !['Deleted', 'Spam'].includes(ticket.status) && (
                    <div className="pt-1 border-t border-border/60 space-y-2">
                      {(ticket.frDueBy || canWrite) && (
                        <div className="flex items-center gap-2 text-xs">
                          <span className="text-muted-foreground font-medium">First response</span>
                          {ticket.frDueBy ? (
                            <span className="ml-auto text-muted-foreground/75" data-testid="fr-due-time" title={`${pageTime.title(ticket.frDueBy)}${isNative ? '' : ' — FreshService owns this date'}`}>{pageTime.dayTime(ticket.frDueBy)}</span>
                          ) : (
                            <span className="ml-auto text-muted-foreground/50">Not set</span>
                          )}
                          {ticket.frDueBy && <SlaTargetChip target={ticket.frDueBy} metAt={ticket.firstPublicAgentReplyAt} status={ticket.status} terminal={ticketTerminal} paused={ticketSlaPaused} calendarAware={meta?.slaCalendarAware === true} kind="response" />}
                          {canWrite && (
                            <DueDateEditor
                              label="First response"
                              value={ticket.frDueBy}
                              saving={savingField === 'frDueBy'}
                              onSave={(iso) => {
                                const prev = ticket.frDueBy ? new Date(ticket.frDueBy).toISOString() : null;
                                applyChange('frDueBy', () => ticketsAPI.update(ticketId, { frDueBy: iso }), {
                                  label: iso ? `First response due → ${pageTime.dayTime(iso)}` : 'First response due removed',
                                  undo: () => ticketsAPI.update(ticketId, { frDueBy: prev }),
                                });
                              }}
                            />
                          )}
                        </div>
                      )}
                      {(ticket.dueBy || canWrite || fsEditable) && (
                        <div className="flex items-center gap-2 text-xs">
                          <span className="text-muted-foreground font-medium">Resolution</span>
                          {ticket.dueBy ? (
                            <span className="ml-auto text-muted-foreground/75" data-testid="due-time" title={`${pageTime.title(ticket.dueBy)}${isNative ? '' : ' — changes are written to FreshService'}`}>{pageTime.dayTime(ticket.dueBy)}</span>
                          ) : (
                            <span className="ml-auto text-muted-foreground/50">Not set</span>
                          )}
                          {ticket.dueBy && <SlaTargetChip target={ticket.dueBy} metAt={ticket.resolvedAt || ticket.closedAt} status={ticket.status} terminal={ticketTerminal} paused={ticketSlaPaused} calendarAware={meta?.slaCalendarAware === true} kind="resolution" />}
                          {canWrite && (
                            <DueDateEditor
                              label="Resolution"
                              value={ticket.dueBy}
                              saving={savingField === 'dueBy'}
                              onSave={(iso) => {
                                const prev = ticket.dueBy ? new Date(ticket.dueBy).toISOString() : null;
                                applyChange('dueBy', () => ticketsAPI.update(ticketId, { dueBy: iso }), {
                                  label: iso ? `Resolution due → ${pageTime.dayTime(iso)}` : 'Resolution due removed',
                                  undo: () => ticketsAPI.update(ticketId, { dueBy: prev }),
                                });
                              }}
                            />
                          )}
                          {!canWrite && fsEditable && (
                            <DueDateEditor
                              label="Resolution"
                              value={ticket.dueBy}
                              allowRemove={false}
                              onSave={(iso) => {
                                if (!iso) return;
                                requestFsSync(
                                  [{ field: 'Resolution due', from: ticket.dueBy ? pageTime.dayTime(ticket.dueBy) : 'Not set', to: pageTime.dayTime(iso) }],
                                  { dueBy: iso },
                                ).catch(() => { /* cancelled or refused — the dialog showed why */ });
                              }}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <SidebarField label="Assignee" flash={Boolean(liveChanges.assignedTechId)} onAck={() => ackChange('assignedTechId')}>
                    {ticket.handedOverTo ? (
                      <HandedOverAssignee team={ticket.handedOverTo} at={ticket.handedOverAt} by={ticket.handedOverBy} technicians={meta?.technicians || []} />
                    ) : (canWrite || fsEditable) ? (
                      <AssigneePicker
                        ticketId={ticketId}
                        value={ticket.assignedTechId}
                        currentTech={ticket.assignedTech}
                        technicians={meta?.technicians || []}
                        ticketOrigin={ticket.origin}
                        assignFn={fsEditable ? fsAssign : undefined}
                        familyParent={ticket.familyParent || null}
                        showAi={canReview}
                        aiSuggestion={canReview ? aiSuggestionForPicker : null}
                        onAiAssign={canReview ? () => setAiModalOpen(true) : null}
                        categoryLabel={[ticketCategoryLabels(ticket).category, ticketCategoryLabels(ticket).subcategory].filter(Boolean).join(' / ') || null}
                        handOverTeams={forwardAvailable ? pickerHandOverTeams : []}
                        onHandOver={setHandOverTeam}
                        hideOtherTeams={handOverHidesOtherTeams(meta)}
                        onAssigned={() => {
                          lastLocalMutationRef.current = Date.now();
                          fetchTicket({ silent: true });
                          if (!fsEditable) showToast('emerald', 'Saved');
                        }}
                      />
                    ) : (
                      <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-muted/50 border border-border/60">
                        <PersonAvatar name={ticket.assignedTech?.name} photoUrl={ticket.assignedTech?.photoUrl} size="h-7 w-7" />
                        <span className="text-sm text-muted-foreground truncate">{ticket.assignedTech?.name || 'Unassigned'}</span>
                      </div>
                    )}
                    {/* Dec 2026: the header's "Pick up this ticket", as a quiet
                        text button under the empty picker. */}
                    {assignToMeButton}
                    {/* QA 10-16 item 1: an escalation shows under the assignee. */}
                    <EscalationNote activities={ticket.activities} className="mt-1.5 px-1" />
                  </SidebarField>

                  <SidebarField label="Type" flash={Boolean(liveChanges.ticketType)} onAck={() => ackChange('ticketType')}>
                    <FancySelect
                      value={ticket.ticketType || ''}
                      disabled={!canWrite || savingField === 'type'}
                      onChange={(v) => applyChange('type', () => ticketsAPI.update(ticketId, { ticketType: v || null }))}
                      aria-label="Ticket type"
                      options={[
                        { value: '', label: '—' },
                        ...activeTicketTypes.map((t) => ({ value: t.name, label: t.name, hint: t.description || undefined })),
                        ...(ticket.ticketType && !activeTicketTypes.some((t) => t.name === ticket.ticketType) ? [{ value: ticket.ticketType, label: ticket.ticketType }] : []),
                      ]}
                    />
                  </SidebarField>

                  {/* Arrival channel (QA 07-10 #6): editable on TP-born tickets
                      (staff correct how a request actually reached them);
                      FS-born shows FreshService's value read-only. */}
                  <SidebarField label="Source" flash={Boolean(liveChanges.source)} onAck={() => ackChange('source')}>
                    <FancySelect
                      value={ticket.source ?? ''}
                      disabled={!canWrite || savingField === 'source'}
                      onChange={(v) => applyChange('source', () => ticketsAPI.update(ticketId, { source: Number(v) }))}
                      aria-label="Ticket source"
                      title={canWrite ? 'How the request arrived' : 'Arrival channel — synced from FreshService'}
                      options={[
                        ...(ticket.source == null ? [{ value: '', label: '—' }] : []),
                        // QA 12-08 #4: a retired current value (Portal) shows greyed, not pickable.
                        ...sourcePickerOptions(ticket.source),
                      ]}
                    />
                  </SidebarField>

                  <SidebarField
                    label="Category"
                    flash={Boolean(liveChanges.internalCategoryId || liveChanges.internalSubcategoryId)}
                    onAck={() => { ackChange('internalCategoryId'); ackChange('internalSubcategoryId'); }}
                  >
                    {(canWrite || fsEditable) ? (
                      <>
                        <FancySelect
                          value={effectiveCategoryId || ''}
                          disabled={savingField === 'category'}
                          onChange={(raw) => {
                            const nextId = raw ? Number(raw) : null;
                            const prevCat = ticket.internalCategoryId ?? null;
                            const prevSub = ticket.internalSubcategoryId ?? null;
                            if (canWrite) {
                              applyChange('category', () => ticketsAPI.update(ticketId, {
                                internalCategoryId: nextId,
                                internalSubcategoryId: null,
                              }), {
                                label: 'Category updated',
                                undo: () => ticketsAPI.update(ticketId, { internalCategoryId: prevCat, internalSubcategoryId: prevSub }),
                              });
                            } else {
                              const nextName = (meta?.categoryTree || []).find((c) => c.id === nextId)?.name || 'Uncategorized';
                              requestFsSync(
                                [{ field: 'Category', from: ticketCategoryLabels(ticket).category || 'Uncategorized', to: nextName }],
                                { internalCategoryId: nextId, internalSubcategoryId: null },
                              ).catch(() => {});
                            }
                          }}
                          aria-label="Category"
                          options={[{ value: '', label: 'Uncategorized' }, ...scopedCategoryTree.map((c) => ({ value: c.id, label: c.name }))]}
                        />
                        {subcategoryField.show && (
                          <FancySelect
                            value={subcategories.length > 0 ? (effectiveSubcategoryId || '') : ''}
                            disabled={savingField === 'subcategory' || subcategories.length === 0}
                            onChange={(raw) => {
                              const nextId = raw ? Number(raw) : null;
                              if (canWrite) {
                                applyChange('subcategory', () => ticketsAPI.update(ticketId, { internalSubcategoryId: nextId }));
                              } else {
                                const nextName = subcategories.find((s) => s.id === nextId)?.name || 'None';
                                requestFsSync(
                                  [{ field: 'Subcategory', from: ticketCategoryLabels(ticket).subcategory || 'None', to: nextName }],
                                  { internalCategoryId: effectiveCategoryId || null, internalSubcategoryId: nextId },
                                ).catch(() => {});
                              }
                            }}
                            className="mt-1.5"
                            aria-label="Subcategory"
                            title={subcategoryField.emptyLabel || undefined}
                            options={subcategories.length > 0
                              ? [{ value: '', label: 'No subcategory' }, ...subcategories.map((sc) => ({ value: sc.id, label: sc.name }))]
                              : [{ value: '', label: subcategoryField.emptyLabel || 'No subcategories' }]}
                          />
                        )}
                        {fsEditable && (
                          <p className="mt-1 text-[10px] text-muted-foreground/75">Edits sync to FreshService with confirmation.</p>
                        )}
                      </>
                    ) : (
                      (() => {
                        const { category: catLabel, subcategory: subLabel } = ticketCategoryLabels(ticket);
                        return (
                          <div className="px-2.5 py-1.5 rounded-lg bg-muted/50 border border-border/60 text-sm min-w-0">
                            <span className="block text-foreground/85 truncate" title={catLabel || undefined}>{catLabel || 'Uncategorized'}</span>
                            {subLabel && <span className="block text-xs text-muted-foreground/75 truncate" title={subLabel}>{subLabel}</span>}
                          </div>
                        );
                      })()
                    )}
                  </SidebarField>

                  {(meta?.groups?.length || 0) > 0 && (
                    <SidebarField label="Group" flash={Boolean(liveChanges.groupId)} onAck={() => ackChange('groupId')}>
                      {/* Composite fs:/int: values (TicketCreate's scheme, FR 08-07 #2):
                          a ticket sits in EITHER a FreshService group (groupId =
                          FS id) OR an internal TP-native group (internalGroupId).
                          The old select read groupId only, so default internal
                          groups rendered as "No group". FS-born tickets keep FS
                          groups only — internal groups are TP-born-only. */}
                      <FancySelect
                        value={ticket.internalGroupId
                          ? `int:${ticket.internalGroupId}`
                          : (ticket.groupId ? `fs:${ticket.groupId}` : '')}
                        disabled={!canWrite || savingField === 'group'}
                        onChange={(v) => {
                          const payload = v.startsWith('int:')
                            ? { internalGroupId: Number(v.slice(4)), groupId: null }
                            : v.startsWith('fs:')
                              ? { groupId: Number(v.slice(3)), internalGroupId: null }
                              : { groupId: null, internalGroupId: null };
                          applyChange('group', () => ticketsAPI.update(ticketId, payload));
                        }}
                        aria-label="Group"
                        options={[
                          { value: '', label: 'No group' },
                          ...((canWrite || ticket.internalGroupId) ? meta.groups.filter((g) => g.origin === 'local').map((g) => ({ value: `int:${g.id}`, label: g.name, group: 'Internal groups' })) : []),
                          ...meta.groups.filter((g) => g.origin !== 'local').map((g) => ({ value: `fs:${g.freshserviceId}`, label: g.name, group: 'FreshService groups' })),
                        ]}
                      />
                    </SidebarField>
                  )}

                  {/* Requester's department and city, apart (QA 11-24 #1).
                      Department is Entra's job class without its level
                      ("Contracts III" → Contracts); City is Entra's city, or
                      the FreshService "department", which is the office here.
                      Read-only: we have no Entra write access (QA 07-13 #4). */}
                  {(() => {
                    const place = ticketRequesterPlace(ticket);
                    const dept = departmentOf(place, departmentMap);
                    const city = cityOf(place, departmentMap);
                    return (
                      <>
                        <SidebarField label="Department">
                          <div
                            className="px-3 py-2 text-sm text-muted-foreground bg-muted/50 border border-border/60 rounded-lg truncate"
                            title={ticket.requester?.entraDepartment ? `From Entra ID (${ticket.requester.entraDepartment}) — read-only` : 'From Entra ID — read-only'}
                            data-testid="requester-department"
                          >
                            {dept || '—'}
                          </div>
                        </SidebarField>
                        <SidebarField label="City">
                          <div
                            className="px-3 py-2 text-sm text-muted-foreground bg-muted/50 border border-border/60 rounded-lg truncate"
                            title="From Entra ID, or the FreshService office — read-only"
                            data-testid="requester-city"
                          >
                            {city || '—'}
                          </div>
                        </SidebarField>
                      </>
                    );
                  })()}

                  {/* Tags — TP-side layer, editable on BOTH origins */}
                  <TicketTagEditor
                    ticketId={ticketId}
                    tags={ticket.tags || []}
                    allTags={meta?.tags || []}
                    canEdit={canConverse}
                    isAdmin={isAdmin}
                    onChanged={() => { lastLocalMutationRef.current = Date.now(); fetchTicket({ silent: true }); }}
                  />

                  {/* Watchers are per category/group scopes, never per ticket */}
                  {(ticket.internalCategoryId || ticket.groupId) && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {ticket.internalCategoryId && (
                        <button
                          onClick={() => toggleWatch('category')}
                          disabled={savingField === 'watch-category'}
                          title="Email me when tickets are created (or requesters reply) in this category"
                          className={`tp-focus-ring inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-lg border transition-colors ${
                            watchingCategory
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-card text-muted-foreground border-border hover:border-blue-300 dark:hover:border-blue-500/40 hover:text-blue-700 dark:hover:text-blue-200'
                          }`}
                        >
                          {watchingCategory ? <BellRing className="w-3 h-3" aria-hidden="true" /> : <Bell className="w-3 h-3" aria-hidden="true" />}
                          {watchingCategory ? 'Watching category' : 'Watch category'}
                        </button>
                      )}
                      {ticket.groupId && (meta?.groups?.length || 0) > 0 && (
                        <button
                          onClick={() => toggleWatch('group')}
                          disabled={savingField === 'watch-group'}
                          title="Email me when tickets are created (or requesters reply) in this group"
                          className={`tp-focus-ring inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-lg border transition-colors ${
                            watchingGroup
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-card text-muted-foreground border-border hover:border-blue-300 dark:hover:border-blue-500/40 hover:text-blue-700 dark:hover:text-blue-200'
                          }`}
                        >
                          {watchingGroup ? <BellRing className="w-3 h-3" aria-hidden="true" /> : <Bell className="w-3 h-3" aria-hidden="true" />}
                          {watchingGroup ? 'Watching group' : 'Watch group'}
                        </button>
                      )}
                    </div>
                  )}
                </div>

              </aside>
              <aside className="tp-dock-hide space-y-4 lg:col-start-2 lg:row-start-2" aria-label="Ticket context">
                {/* Attachments */}
                <div className="tp-card rounded-xl p-4">
                  <div className="flex items-center gap-2 mb-2.5">
                    <Paperclip className="w-4 h-4 text-blue-500" aria-hidden="true" />
                    <button type="button" onClick={() => setPageTab('attachments')} className="tp-focus-ring rounded text-left hover:text-primary" title="Open the Attachments tab">
                      <h2 className="text-sm font-bold text-foreground hover:text-primary">Attachments</h2>
                    </button>
                    <span className="text-xs text-muted-foreground/75">({listedAttachments.length})</span>
                    {canWrite && (
                      <>
                        <input
                          ref={attachmentInputRef}
                          type="file"
                          multiple
                          onChange={(e) => { uploadAttachments(e.target.files); e.target.value = ''; }}
                          className="sr-only"
                          aria-label="Upload attachments"
                        />
                        <button
                          onClick={() => attachmentInputRef.current?.click()}
                          disabled={savingField === 'attachments'}
                          className="tp-focus-ring ml-auto inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-blue-700 dark:text-blue-200 bg-blue-50 dark:bg-blue-500/15 border border-blue-200 dark:border-blue-500/30 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-500/20 disabled:opacity-50"
                        >
                          {savingField === 'attachments' ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> : <Paperclip className="w-3 h-3" aria-hidden="true" />}
                          {uploadProgress ? `${uploadProgress.pct}%` : 'Add'}
                        </button>
                      </>
                    )}
                  </div>
                  {uploadProgress && (
                    <div className="mb-2 rounded-lg border border-blue-100 dark:border-blue-500/20 bg-blue-50/60 dark:bg-blue-500/10 px-2.5 py-2">
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="text-muted-foreground truncate mr-2">
                          {uploadProgress.pct < 100 ? 'Uploading' : 'Processing'} {uploadProgress.name}
                        </span>
                        <span className="font-semibold text-blue-700 dark:text-blue-200 tabular-nums flex-shrink-0">{uploadProgress.pct}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-blue-100 dark:bg-blue-500/20 overflow-hidden">
                        <div
                          className="h-full bg-blue-600 rounded-full transition-[width] duration-150"
                          style={{ width: `${uploadProgress.pct}%` }}
                        />
                      </div>
                    </div>
                  )}
                  {listedAttachments.length === 0 ? (
                    <p className="text-xs text-muted-foreground/75">No files attached{canWrite ? ' — drop something in with Add.' : '.'}</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {listedAttachments.slice(0, 5).map((a) => (
                        <li key={a.id} className="flex items-center gap-2.5 px-3 py-2.5 rounded-lg border border-border/60 bg-muted/30">
                          {isImageAttachment(a)
                            ? <ImageIcon className="w-[18px] h-[18px] text-muted-foreground/75 flex-shrink-0" aria-hidden="true" />
                            : <Paperclip className="w-[18px] h-[18px] text-muted-foreground/75 flex-shrink-0" aria-hidden="true" />}
                          <button
                            onClick={() => previewImage(a)}
                            title={`Preview ${attachmentName(a)}${originalNameIfRenamed(a) ? `, was ${originalNameIfRenamed(a)}` : ''}`}
                            className="tp-focus-ring min-w-0 flex-1 text-left rounded"
                          >
                            <p className="text-sm font-medium text-foreground/85 truncate hover:text-blue-700 dark:hover:text-blue-200">{attachmentName(a)}</p>
                            {originalNameIfRenamed(a) && <p className="text-[11px] text-muted-foreground truncate">was {originalNameIfRenamed(a)}</p>}
                            <p className="text-[11px] text-muted-foreground/75 truncate">
                              {formatBytes(a.sizeBytes)}
                              {a.source === 'email' ? ' · from email' : a.source === 'freshservice' ? ' · from FreshService' : a.uploadedBy ? ` · ${(nameForEmail(a.uploadedBy) && !String(nameForEmail(a.uploadedBy)).includes('@')) ? nameForEmail(a.uploadedBy) : a.uploadedBy.split('@')[0]}` : ''}
                            </p>
                          </button>
                          <button
                            onClick={() => previewImage(a)}
                            aria-label={`Preview ${attachmentName(a)}`}
                            className="tp-focus-ring p-1 text-muted-foreground/75 hover:text-blue-700 dark:hover:text-blue-200 hover:bg-blue-50 dark:hover:bg-blue-500/15 rounded"
                          >
                            <Eye className="w-4 h-4" aria-hidden="true" />
                          </button>
                          <button
                            onClick={() => downloadAttachment(a)}
                            aria-label={`Download ${attachmentName(a)}`}
                            className="tp-focus-ring p-1 text-muted-foreground/75 hover:text-blue-700 dark:hover:text-blue-200 hover:bg-blue-50 dark:hover:bg-blue-500/15 rounded"
                          >
                            <Download className="w-4 h-4" aria-hidden="true" />
                          </button>
                          {canWrite && (meta?.actor?.email === a.uploadedBy || meta?.actor?.kind === 'admin' || meta?.actor?.workspaceRole === 'admin') && (
                            <button
                              onClick={() => applyChange(`attach-del-${a.id}`, () => ticketsAPI.removeAttachment(ticketId, a.id))}
                              disabled={savingField === `attach-del-${a.id}`}
                              aria-label={`Remove ${attachmentName(a)}`}
                              className="tp-focus-ring p-1 text-muted-foreground/75 hover:text-red-600 dark:hover:text-red-300 hover:bg-red-50 dark:hover:bg-red-500/15 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {listedAttachments.length > 0 && (
                    <button type="button" onClick={() => setPageTab('attachments')} className="tp-focus-ring mt-2 text-xs font-semibold text-primary hover:underline">
                      {listedAttachments.length > 5 ? `View all ${listedAttachments.length} in the Attachments tab →` : 'Open the Attachments tab →'}
                    </button>
                  )}
                </div>

                {/* Per-workspace custom fields (TP annotation layer, both origins).
                    Wrapper ref is the scroll/flash target for field-card pencils. */}
                <div
                  ref={customFieldsCardRef}
                  className={`rounded-xl transition-shadow duration-500 ${cfCardFlash ? 'ring-2 ring-violet-400 shadow-soft' : ''}`}
                  data-testid="custom-fields-card-slot"
                >
                  <CustomFieldsCard
                    ticketId={ticketId}
                    values={ticket?.customFields || {}}
                    canWrite={canConverse}
                    onSaved={() => { lastLocalMutationRef.current = Date.now(); fetchTicket({ silent: true }); showToast('emerald', 'Custom fields saved'); }}
                  />
                </div>

                {/* Verified solutions in this category (QA 09-22 #6) */}
                {solutions?.items?.length > 0 && (
                  <div className="tp-card rounded-xl p-4" data-testid="verified-solutions-card">
                    <div className="flex items-center gap-2 mb-2.5">
                      <Lightbulb className="w-4 h-4 text-emerald-600 dark:text-emerald-300" aria-hidden="true" />
                      <h2 className="text-sm font-bold text-foreground">Verified solutions</h2>
                      <span className="text-[10px] text-muted-foreground/75">{solutions.scope === 'subcategory' ? 'same subcategory' : 'same category'}</span>
                    </div>
                    <ul className="space-y-1">
                      {solutions.items.map((s) => (
                        <li key={s.id}>
                          <Link to={`/tickets/${s.id}`} className="tp-focus-ring block rounded-lg px-2 py-1.5 hover:bg-emerald-50/60 dark:hover:bg-emerald-500/10">
                            <span className="flex items-center gap-2">
                              <span className="font-mono text-[10px] font-semibold text-muted-foreground/75 whitespace-nowrap">{s.displayRef}</span>
                              <span className="min-w-0 flex-1 text-xs font-medium text-foreground/85 truncate">{s.subject || '(no subject)'}</span>
                            </span>
                            {(s.solutionNote || s.resolutionNote) && (
                              <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground line-clamp-2">{s.solutionNote || s.resolutionNote}</span>
                            )}
                            {s.solutionVerifiedBy && <span className="mt-0.5 block text-[10px] text-muted-foreground/70">verified by {s.solutionVerifiedBy}</span>}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

              </aside>
            </div>
            {/* Phone action bar (12 Oct 2026): the three things done most on a
                ticket, one thumb away wherever the page is scrolled. Sits just
                above the tab bar. */}
            <div
              className="fixed inset-x-0 bottom-[calc(49px+env(safe-area-inset-bottom,0px))] z-30 border-t border-border bg-card/95 px-3 py-2 backdrop-blur md:hidden print-hide"
              role="toolbar"
              aria-label="Ticket actions"
              data-testid="ticket-phone-bar"
            >
              <div className="mx-auto flex max-w-lg items-center gap-2">
                {canConverse && (
                  <>
                    <button
                      type="button"
                      onClick={() => jumpToComposer('reply')}
                      className="tp-focus-ring inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground"
                      data-testid="phone-bar-reply"
                    >
                      <Mail className="h-4 w-4" aria-hidden="true" /> Reply
                    </button>
                    <button
                      type="button"
                      onClick={() => jumpToComposer('note')}
                      className="tp-focus-ring inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-sm font-semibold text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200"
                      data-testid="phone-bar-note"
                    >
                      <StickyNote className="h-4 w-4" aria-hidden="true" /> Note
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setDetailsOpen(true)}
                  aria-haspopup="dialog"
                  aria-expanded={detailsOpen}
                  className="tp-focus-ring inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground/85"
                  data-testid="phone-bar-details"
                >
                  <SlidersHorizontal className="h-4 w-4" aria-hidden="true" /> Details
                </button>
              </div>
            </div>
          </>
        )}
      </main>

      <QuoteSelection scope={'[aria-label="Conversation"], [aria-label="Ticket description"]'} onQuote={quoteIntoComposer} enabled={canConverse} />
      <ComposerShortcuts open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} singleKeys={singleKeys} onSingleKeysChange={saveSingleKeys} newEditor={newEditorOn} onNewEditorChange={saveNewEditor} completion={completionOn} onCompletionChange={saveCompletion} ai={aiAssistOn} onAiChange={saveAiAssist} phraseCount={shortcutsOpen ? ownPhrases().length + phraseTick * 0 : 0} onForgetPhrases={() => { forgetPhrases(); setPhraseTick((n) => n + 1); }} />

      {toast && (
        <div
          role="status"
          /* z-[70]: above the z-[60] modals (QA 09-10 #1). A toast raised
             while a modal is open — "you are the only approval manager…" —
             sat UNDER the modal's backdrop-blur, so the message the user
             needed most was the one they could not read. */
          className={`fixed bottom-20 md:bottom-5 right-5 z-[70] flex items-center gap-3 px-4 py-2.5 rounded-lg shadow-soft text-sm font-medium animate-slideInLeft ${
            toast.tone === 'red' ? 'bg-red-600 text-white' : toast.tone === 'sky' ? 'bg-sky-600 text-white' : toast.tone === 'amber' ? 'bg-amber-700 text-white' : 'bg-emerald-600 text-white'
          }`}
        >
          {toast.message}
          {toast.undo && (
            <button
              onClick={() => { const fn = toast.undo; setToast(null); fn(); }}
              className="tp-focus-ring px-2 py-0.5 rounded-md bg-white/20 hover:bg-white/30 text-xs font-bold uppercase tracking-wide"
            >
              Undo
            </button>
          )}
        </div>
      )}

      {fsConfirm && ticket && (
        <FsSyncConfirm
          fsRef={String(ticket.freshserviceTicketId)}
          changes={fsConfirm.changes}
          busy={fsBusy}
          error={fsError}
          onConfirm={runFsSync}
          onCancel={cancelFsSync}
        />
      )}

      {aiModalOpen && ticket && (
        <AiAssignModal
          ticket={ticket}
          onClose={() => setAiModalOpen(false)}
          onDone={() => {
            // No SSE-echo swallow here: the decide endpoint returns before the
            // FS write-back lands, so this refetch is pre-assignment — the
            // write-back's ticket-change SSE is what brings the new assignee,
            // and swallowing it left the page stale until the next sync.
            fetchTicket({ silent: true });
          }}
        />
      )}

      {annotateName && composerPasted.some((f) => f.name.toLowerCase() === annotateName.toLowerCase()) && (
        <ImageMarkupModal
          file={composerPasted.find((f) => f.name.toLowerCase() === annotateName.toLowerCase())}
          // Back to the picture in the editor afterwards, never to the page (review round 2).
          onCancel={() => { const name = annotateName; setAnnotateName(null); setTimeout(() => composerRef.current?.focusPicture?.(name), 0); }}
          onSave={(edited) => {
            const name = annotateName;
            replacePastedPicture(name, edited);
            setAnnotateName(null);
            setTimeout(() => composerRef.current?.focusPicture?.(name), 0);
          }}
        />
      )}

      {editFile && (
        <ImageMarkupModal
          file={editFile}
          onCancel={() => setEditFile(null)}
          onSave={(edited) => {
            setComposerFiles((prev) => prev.map((f) => (f === editFile ? edited : f)));
            setEditFile(null);
          }}
        />
      )}

      {previewAttachment && (
        <AttachmentPreviewModal
          ticketId={ticketId}
          attachment={previewAttachment}
          items={previewList || previewItems}
          onNavigate={setPreviewAttachment}
          onClose={() => { setPreviewAttachment(null); setPreviewList(null); }}
        />
      )}

      {requestApprovalOpen && (
        <RequestApprovalModal
          ticketId={ticketId}
          categories={requestableApprovalCategories}
          technicians={meta?.technicians || []}
          members={meta?.members || []}
          actorEmail={meta?.actor?.email || null}
          requester={ticket?.requester ? { name: ticket.requester.name || null, email: ticket.requester.email || null } : null}
          busy={savingField === 'approval-request'}
          allowFiles={ticketingOn}
          onClose={() => setRequestApprovalOpen(false)}
          onSubmit={({ approvalCategoryId, note, noteHtml, notifyApprover, amount, files, hardware, requestedFor, returnAssetIds }) => {
            applyChange('approval-request', async () => {
              // Approvals v2: pasted / dropped files land on the ticket first so
              // the approver can open them; the note keeps its [Image: …] markers.
              if (files?.length) await ticketsAPI.uploadAttachments(ticketId, files);
              await ticketsAPI.requestApproval(ticketId, { approvalCategoryId, note, noteHtml, notifyApprover, amount, ...(hardware ? { hardware } : {}), ...(requestedFor ? { requestedFor } : {}), ...(returnAssetIds ? { returnAssetIds } : {}) });
              setRequestApprovalOpen(false);
            });
          }}
        />
      )}

      {changeApprovalTarget && (() => {
        const t = changeApprovalTarget;
        const toApprove = t.to === 'approved';
        const busy = savingField === `approval-${t.approvalId}`;
        return (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-fadeIn" role="dialog" aria-modal="true" aria-labelledby="chg-approval-title">
            <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-[2px]" onClick={() => setChangeApprovalTarget(null)} aria-hidden="true" />
            <div className="relative tp-card rounded-2xl shadow-soft w-full max-w-md p-5 animate-scaleIn">
              <div className="flex items-start gap-3">
                <span className={`h-9 w-9 rounded-lg inline-flex items-center justify-center flex-shrink-0 ${toApprove ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' : 'bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-300'}`}>
                  <RefreshCw className="w-4.5 h-4.5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2 id="chg-approval-title" className="text-base font-bold text-foreground">
                    Change this decision to {t.to}?
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground leading-relaxed">
                    {t.categoryName ? <><span className="font-semibold">{t.categoryName}</span> is </> : 'This approval is '}
                    currently <span className={`font-semibold ${t.from === 'approved' ? 'text-emerald-700 dark:text-emerald-200' : 'text-red-700 dark:text-red-200'}`}>{t.from}</span>.
                    {' '}This will flip it to <span className={`font-semibold ${toApprove ? 'text-emerald-700 dark:text-emerald-200' : 'text-red-700 dark:text-red-200'}`}>{t.to}</span> and record the change on the ticket.
                  </p>
                </div>
              </div>
              <label htmlFor="change-note" className="block mt-4 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/75 mb-1.5">
                Why the change? <span className="font-normal normal-case text-muted-foreground/50">— optional, shown in the audit trail</span>
              </label>
              <textarea
                id="change-note"
                rows={3}
                autoFocus
                value={changeNote}
                onChange={(e) => setChangeNote(e.target.value)}
                placeholder={toApprove ? 'e.g. “Budget was approved after all — clearing to proceed.”' : 'e.g. “Reversing — the spend exceeds this quarter’s cap.”'}
                className="tp-focus-ring w-full text-sm bg-card border border-input rounded-xl px-3 py-2.5 placeholder:text-muted-foreground/75 resize-y"
              />
              <div className="flex items-center justify-end gap-2 mt-4">
                <button onClick={() => setChangeApprovalTarget(null)} className="tp-focus-ring px-3.5 py-2 text-sm font-medium rounded-lg text-muted-foreground hover:bg-muted">Cancel</button>
                <button
                  onClick={() => {
                    applyChange(`approval-${t.approvalId}`, async () => {
                      await ticketsAPI.changeApprovalDecision(ticketId, t.approvalId, t.to, changeNote.trim() || null);
                      setChangeApprovalTarget(null);
                    });
                  }}
                  disabled={busy}
                  className={`tp-focus-ring inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg text-white disabled:opacity-50 ${toApprove ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-red-600 hover:bg-red-700'}`}
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-4 h-4" aria-hidden="true" />}
                  Change to {t.to}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {deleteApprovalTarget && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-fadeIn" role="dialog" aria-modal="true" aria-labelledby="del-approval-title">
          <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-[2px]" onClick={() => setDeleteApprovalTarget(null)} aria-hidden="true" />
          <div className="relative tp-card rounded-2xl shadow-soft w-full max-w-md p-5 animate-scaleIn">
            <div className="flex items-start gap-3">
              <span className="h-9 w-9 rounded-lg bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-300 inline-flex items-center justify-center flex-shrink-0">
                <Trash2 className="w-4.5 h-4.5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 id="del-approval-title" className="text-base font-bold text-foreground">Delete this approval request?</h2>
                <p className="mt-1 text-sm text-muted-foreground leading-relaxed">
                  This permanently removes the
                  {deleteApprovalTarget.approvalCategory?.name ? <> <span className="font-semibold">{deleteApprovalTarget.approvalCategory.name}</span></> : null} approval
                  {' '}and its decision history from this ticket. <span className="font-medium text-red-600 dark:text-red-300">Any approved/not approved status will be lost</span> and can&apos;t be recovered.
                  {' '}To keep the record instead, use <span className="font-medium">Cancel</span>.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 mt-4">
              <button onClick={() => setDeleteApprovalTarget(null)} className="tp-focus-ring px-3.5 py-2 text-sm font-medium rounded-lg text-muted-foreground hover:bg-muted">Keep it</button>
              <button
                onClick={() => {
                  const target = deleteApprovalTarget;
                  applyChange(`approval-${target.id}`, async () => {
                    await ticketsAPI.deleteApproval(ticketId, target.id);
                    setDeleteApprovalTarget(null);
                  });
                }}
                disabled={savingField === `approval-${deleteApprovalTarget.id}`}
                className="tp-focus-ring inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
              >
                {savingField === `approval-${deleteApprovalTarget.id}` ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Trash2 className="w-4 h-4" aria-hidden="true" />}
                Delete request
              </button>
            </div>
          </div>
        </div>
      )}

      {laptopPrompt && laptopReturn && (
        <LaptopReturnDialog
          ticketId={ticketId} laptopReturn={laptopReturn} closing={Boolean(laptopPrompt.then)}
          onClose={() => { laptopPrompt.cancel?.(); setLaptopPrompt(null); }}
          onSaved={(data) => {
            const next = laptopPrompt.then;
            setLaptopPrompt(null);
            if (data) setLaptopReturn(data);
            if (next) next(); else { lastLocalMutationRef.current = Date.now(); fetchTicket({ silent: true }); showToast('emerald', 'Recorded in Assetron'); }
          }}
        />
      )}

      {closeConfirm && ticket && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-fadeIn" role="dialog" aria-modal="true" aria-labelledby="close-ticket-title">
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]" onClick={() => setCloseConfirm(false)} aria-hidden="true" />
          <div className="relative tp-card rounded-2xl shadow-soft w-full max-w-md p-5 animate-scaleIn">
            <h2 id="close-ticket-title" className="text-base font-bold text-foreground">Close {ticket.displayRef || 'this ticket'}?</h2>
            <p className="mt-1 text-sm text-muted-foreground leading-relaxed">
              The status moves from <strong>{ticket.status}</strong> to <strong>{closedStatusName}</strong> and you go back to your ticket list.
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCloseConfirm(false)}
                className="tp-focus-ring px-3 py-2 text-sm font-medium text-muted-foreground bg-card border border-border rounded-lg hover:bg-muted/50"
              >
                Cancel
              </button>
              <button
                type="button"
                autoFocus
                onClick={confirmCloseTp}
                className="tp-focus-ring px-4 py-2 text-sm font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
              >
                Close ticket
              </button>
            </div>
          </div>
        </div>
      )}

      {fsDelete && ticket && (
        <FsDeleteDialog
          fsRef={String(ticket.freshserviceTicketId)}
          subject={ticket.subject || ''}
          busy={fsDelete.busy}
          error={fsDelete.error}
          onConfirm={confirmFsDelete}
          onClose={() => { if (!fsDelete.busy) setFsDelete(null); }}
        />
      )}

      {cloneConfirm && ticket && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-fadeIn" role="dialog" aria-modal="true" aria-labelledby="clone-title">
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]" onClick={() => setCloneConfirm(false)} aria-hidden="true" />
          <div className="relative tp-card rounded-2xl shadow-soft w-full max-w-md p-5 animate-scaleIn">
            <div className="flex items-start gap-3">
              <span className="h-9 w-9 rounded-lg bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-300 inline-flex items-center justify-center flex-shrink-0">
                <CopyPlus className="w-4.5 h-4.5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 id="clone-title" className="text-base font-bold text-foreground">Clone this ticket?</h2>
                <p className="mt-1 text-sm text-muted-foreground leading-relaxed">
                  This creates a <strong>new draft ticket</strong> pre-filled from <span className="font-mono">{ticket.displayRef}</span> — same requester, subject, description, priority and category. Handy for logging a recurring or near-identical request.
                </p>
                <ul className="mt-2.5 space-y-1 text-xs text-muted-foreground">
                  <li>• Titled <strong>“Copy of: {(ticket.subject || '').slice(0, 48)}{(ticket.subject || '').length > 48 ? '…' : ''}”</strong> so it’s easy to tell apart.</li>
                  <li>• Starts <strong>unassigned</strong>, and <strong>no AI triage</strong> runs automatically.</li>
                  <li>• The original ticket is untouched.</li>
                </ul>
              </div>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCloneConfirm(false)}
                className="tp-focus-ring px-3 py-2 text-sm font-medium text-muted-foreground bg-card border border-border rounded-lg hover:bg-muted/50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => { setCloneConfirm(false); cloneTicket(); }}
                className="tp-focus-ring inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-primary text-primary-foreground hover:bg-blue-700"
              >
                <CopyPlus className="w-4 h-4" aria-hidden="true" /> Create clone
              </button>
            </div>
          </div>
        </div>
      )}

      {splitOpen && ticket && (
        <SplitTicketModal
          ticket={ticket}
          technicians={meta?.technicians || []}
          hideOtherTeams={handOverHidesOtherTeams(meta)}
          initialFromEntryId={splitFromId}
          selfTechnicianId={meta?.actor?.technicianId ?? null}
          onClose={() => { setSplitOpen(false); setSplitFromId(null); }}
          onSplit={(result) => {
            setSplitOpen(false);
            setSplitFromId(null);
            lastLocalMutationRef.current = Date.now();
            const parentNote = result?.parentStatus?.applied ? ` — this ticket is now ${result.parentStatus.requested}` : result?.parentStatus?.applied === false ? ` — this ticket could not be set to ${result.parentStatus.requested}` : ' — this ticket is unchanged';
            showToast(result?.parentStatus?.applied === false ? 'amber' : 'emerald', `Split into ${result?.child?.ref || 'a new ticket'}${parentNote}`);
            fetchTicket({ silent: true });
          }}
        />
      )}

      {mergeOpen && ticket && (
        <MergeTicketsModal
          ticket={ticket}
          statusDefs={statusDefs}
          fsEnabled={fsOn}
          onClose={() => setMergeOpen(false)}
          onMerged={(result) => {
            setMergeOpen(false);
            lastLocalMutationRef.current = Date.now();
            if (result?.primaryId && result.primaryId !== ticket.id) {
              goToTicket(result.primaryId);
            } else {
              fetchTicket({ silent: true });
            }
            showToast('emerald', `Merged ${result?.merged?.length || 0} ticket${(result?.merged?.length || 0) === 1 ? '' : 's'} into ${result?.primaryRef || 'this ticket'} — ${result?.messagesCopied || 0} messages copied`);
          }}
        />
      )}

      {editOpen && ticket && (
        <EditTicketModal
          ticket={ticket}
          isNative={isNative}
          fsRef={ticket.freshserviceTicketId ? String(ticket.freshserviceTicketId) : null}
          fsEnabled={fsOn}
          onClose={() => setEditOpen(false)}
          onSubmit={submitTicketEdit}
        />
      )}

      <div className="print-hide"><MobileTabBar /></div>
    </div>,
  );
}
