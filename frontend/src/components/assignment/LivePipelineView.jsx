import { useState, useEffect, useRef, useCallback } from 'react';
import { assignmentAPI } from '../../services/api';
import { readSSEStream } from '../../hooks/useStreamingFetch';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Loader2, CheckCircle, XCircle, AlertTriangle, Brain, MessageSquare,
  Users, Search, MapPin, X, ChevronDown, ChevronRight, Star, Sparkles,
  FileText, History, RotateCcw,
} from 'lucide-react';
import {
  CopyBadge, mdComponents, StreamContent, cleanTranscript, processStreamEvent,
} from './StreamingComponents';
import { getRecommendationList } from '../../utils/assignmentRecommendations';
import NonActionableBadge from './NonActionableBadge';
import { familyErrorMessage } from '../tickets/FamilyParentConfirm';

/** Strip obvious script/event-handler vectors before rendering FreshService HTML. Not a full sanitizer. */
function sanitizeBriefingHtml(html) {
  if (!html) return '';
  return html
    .replace(/<\/(?:script|style)[^>]*>[\s\S]*?<\/(?:script|style)>/gi, '')
    .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/on\w+\s*=\s*"[^"]*"/gi, '')
    .replace(/on\w+\s*=\s*'[^']*'/gi, '')
    .replace(/on\w+\s*=\s*[^\s>]+/gi, '')
    .replace(/javascript:\s*/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '');
}

/**
 * Inline preview of the private note that will be (or has been) posted to FreshService.
 * Mirrors AgentBriefingCard in PipelineRunDetail so the user can see the same content
 * without having to navigate to the run detail page.
 */
function AgentBriefingPreview({ recommendation, decision }) {
  if (!recommendation) return null;

  const recommendations = getRecommendationList(recommendation);
  const isNoise = decision === 'noise_dismissed'
    || recommendations.length === 0;
  const briefing = isNoise ? recommendation.closureNoticeHtml : recommendation.agentBriefingHtml;
  const fieldName = isNoise ? 'closureNoticeHtml' : 'agentBriefingHtml';

  if (!briefing) {
    return (
      <div className="mt-4 bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 rounded-xl p-4">
        <div className="flex items-center gap-2 mb-2">
          <div className="w-6 h-6 rounded-full bg-amber-100 dark:bg-amber-500/20 flex items-center justify-center flex-shrink-0">
            <MessageSquare className="w-3.5 h-3.5 text-amber-700 dark:text-amber-200" />
          </div>
          <h4 className="text-xs font-semibold text-amber-800 dark:text-amber-200 uppercase tracking-wide">What the agent will see</h4>
          <span className="ml-auto text-[10px] font-medium text-amber-700/80 uppercase tracking-wider">Public note</span>
        </div>
        <p className="text-xs text-amber-800/90">
          The LLM did not produce a <code className="font-mono bg-amber-100 dark:bg-amber-500/20 px-1 rounded">{fieldName}</code> for this run.
          On sync, the FreshService note will fall back to {isNoise ? 'a generic closure message' : 'the internal reasoning above'} — which may leak routing logic.
        </p>
      </div>
    );
  }

  const safeHtml = sanitizeBriefingHtml(briefing);

  return (
    <div className="mt-4 bg-gradient-to-br from-emerald-50 dark:from-emerald-500/15 via-teal-50 dark:via-teal-500/15 to-muted/50 border border-emerald-100 dark:border-emerald-500/20 rounded-xl p-4">
      <div className="flex items-center gap-2 mb-3">
        <div className="w-6 h-6 rounded-full bg-emerald-100 dark:bg-emerald-500/20 flex items-center justify-center flex-shrink-0">
          <MessageSquare className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-200" />
        </div>
        <h4 className="text-xs font-semibold text-emerald-800 dark:text-emerald-200 uppercase tracking-wide">
          {isNoise ? 'Closure notice (what the agent will see)' : 'What the agent will see'}
        </h4>
        <span className="ml-auto text-[10px] font-medium text-emerald-700/80 uppercase tracking-wider">Public note</span>
      </div>
      <div
        className="text-sm text-foreground/85 leading-relaxed prose prose-sm max-w-none prose-p:my-2 prose-a:text-emerald-700 dark:prose-a:text-emerald-200"
        dangerouslySetInnerHTML={{ __html: safeHtml }}
      />
    </div>
  );
}


function ScoreRing({ pct, selected = false, size = 52 }) {
  if (pct === null || pct === undefined) return null;
  const r = (size - 8) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - pct / 100);
  const fillColor = selected ? '#3b82f6' : pct >= 80 ? '#10b981' : pct >= 60 ? '#6366f1' : pct >= 40 ? '#f59e0b' : '#94a3b8';
  return (
    <div className="relative flex-shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" style={{ stroke: 'hsl(var(--muted-foreground) / 0.25)' }} strokeWidth="5" />
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={fillColor} strokeWidth="5"
          strokeDasharray={`${circ} ${circ}`}
          strokeDashoffset={offset}
          strokeLinecap="round"
          style={{ transition: 'stroke-dashoffset 0.5s ease, stroke 0.3s ease' }}
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">
        <span className={`text-[11px] font-bold tabular-nums leading-none ${selected ? 'text-blue-600 dark:text-blue-300' : 'text-muted-foreground'}`}>{pct}%</span>
      </div>
    </div>
  );
}

export function RecommendationCards({
  data,
  onDecide,
  deciding,
  hideReasoning = false,
  hideAgentBriefing = false,
  decision = null,
  currentAssignedTechId = null,
  originalAssignedTechId = null,
  // Name of the person the ticket is ALREADY assigned to (e.g. set in FreshService).
  // When present and the chosen tech isn't them, approving is a *reassignment* —
  // the primary button reflects that (amber "Reassign — X") instead of green Approve.
  reassignWarnName = null,
  // QA 12-08 #5: the read-only run view (non-admins) skips the admin-only
  // technician directory read (photos and locations).
  loadDirectory = true,
}) {
  const [selectedTechId, setSelectedTechId] = useState(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [showTechPicker, setShowTechPicker] = useState(false);
  const [allTechs, setAllTechs] = useState([]);
  const [techSearch, setTechSearch] = useState('');
  const [selectedOverrideTech, setSelectedOverrideTech] = useState(null);
  const [showReasoning, setShowReasoning] = useState(false);

  useEffect(() => {
    if (!loadDirectory) return;
    assignmentAPI.getCompetencyTechnicians().then(res => setAllTechs(res?.data || [])).catch(() => {});
  }, [loadDirectory]);

  const techMap = {};
  for (const t of allTechs) techMap[t.id] = t;

  const recommendations = getRecommendationList(data);
  const ticketType = data?.ticketType || data?.assessedTicketType || null;

  if (!recommendations.length) {
    return (
      <div className="mt-4 border-t pt-4 space-y-3">
        <div className="bg-yellow-50 dark:bg-yellow-500/15 border border-yellow-200 dark:border-yellow-500/30 rounded-lg p-4">
          <h4 className="text-sm font-semibold text-yellow-800 dark:text-yellow-200 mb-1 text-center">No Assignment Needed</h4>
          {data?.overallReasoning ? (
            <div className="text-sm text-yellow-800 dark:text-yellow-200 prose prose-sm max-w-none prose-p:my-1.5 prose-headings:text-yellow-900 dark:prose-headings:text-yellow-200 prose-strong:text-yellow-900 dark:prose-strong:text-yellow-200">
              <Markdown remarkPlugins={[remarkGfm]} components={mdComponents}>{data.overallReasoning}</Markdown>
            </div>
          ) : (
            <p className="text-sm text-yellow-700 dark:text-yellow-200 text-center">This ticket was classified as noise or non-actionable.</p>
          )}
          {data?.ticketClassification && (
            <p className="text-xs text-yellow-600 dark:text-yellow-300 mt-2 text-center">Classification: {data.ticketClassification}</p>
          )}
          {ticketType && (
            <p className="text-xs text-yellow-700 dark:text-yellow-200 mt-2 text-center" title={data?.ticketTypeRationale || undefined}>
              Type: {ticketType}{data?.ticketTypeConfidence ? ` (${data.ticketTypeConfidence})` : ''}
            </p>
          )}
          {(data?.categoryFit || data?.subcategoryFit || data?.taxonomyReviewNeeded) && (
            <p className={`text-xs mt-1 text-center ${data?.taxonomyReviewNeeded ? 'text-amber-700 dark:text-amber-200' : 'text-muted-foreground'}`}>
              {[data?.categoryFit ? `Category ${data.categoryFit}` : null, data?.subcategoryFit ? `Subcategory ${data.subcategoryFit}` : null].filter(Boolean).join(' · ')}
              {data?.taxonomyReviewNeeded ? ' · category review suggested' : ''}
            </p>
          )}
          <p className="text-xs text-muted-foreground/75 mt-2 text-center">No technician recommendations were produced for this run.</p>
        </div>
        <NonActionableBadge recommendation={data} className="mt-4" />
        {!hideAgentBriefing && <AgentBriefingPreview recommendation={data} decision={decision || 'noise_dismissed'} />}
      </div>
    );
  }

  const topRec = recommendations[0];
  const recTechIds = new Set(recommendations.map((r) => r.techId));
  const isOverride = selectedOverrideTech != null;
  const effectiveTechId = isOverride ? selectedTechId : (selectedTechId || topRec?.techId);
  const effectiveTechName = isOverride ? selectedOverrideTech.name : (recommendations.find((r) => r.techId === effectiveTechId)?.techName || topRec?.techName);
  const displayAssignedTechId = currentAssignedTechId || effectiveTechId;
  const assignmentWasCorrected = currentAssignedTechId && originalAssignedTechId && Number(currentAssignedTechId) !== Number(originalAssignedTechId);

  const loadTechs = async () => {
    if (allTechs.length === 0) {
      try { const res = await assignmentAPI.getCompetencyTechnicians(); setAllTechs(res?.data || []); } catch { /* ignore */ }
    }
  };

  const scorePercent = (score) => typeof score === 'number' ? Math.round(score * 100) : null;

  return (
    <div className="mt-3 sm:mt-4 border-t pt-3 sm:pt-4">
      {ticketType && (
        <div
          className="mb-3 inline-flex max-w-full items-center gap-1.5 rounded-full border border-indigo-100 dark:border-indigo-500/20 bg-indigo-50 dark:bg-indigo-500/15 px-2.5 py-1 text-xs font-medium text-indigo-700 dark:text-indigo-200"
          title={data?.ticketTypeRationale || undefined}
        >
          <FileText className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="truncate">Type: {ticketType}</span>
          {data?.ticketTypeConfidence && <span className="text-indigo-500">({data.ticketTypeConfidence})</span>}
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-3 sm:gap-4">
        {/* LEFT: Candidates (3/5 width) */}
        <div className="lg:col-span-3 space-y-2 sm:space-y-2.5">
          <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Recommendations</h4>
          {recommendations.map((rec, i) => {
            const isSelected = (onDecide ? effectiveTechId : displayAssignedTechId) === rec.techId && !isOverride;
            const isTopPick = i === 0;
            const isCurrentAssignee = currentAssignedTechId && Number(currentAssignedTechId) === Number(rec.techId);
            const isOriginalAssignment = originalAssignedTechId && Number(originalAssignedTechId) === Number(rec.techId);
            const isSuperseded = assignmentWasCorrected && isOriginalAssignment && !isCurrentAssignee;
            const tech = techMap[rec.techId];
            const initials = rec.techName?.split(' ').map((n) => n[0]).join('').slice(0, 2) || '?';
            const pct = scorePercent(rec.score);
            const rankColors = ['bg-amber-400', 'bg-muted-foreground/60', 'bg-muted-foreground/40'];
            return (
              <div
                key={rec.techId || i}
                onClick={onDecide ? () => { setSelectedTechId(rec.techId); setSelectedOverrideTech(null); setShowTechPicker(false); } : undefined}
                className={`relative rounded-xl transition-all touch-manipulation overflow-hidden ${
                  isSelected
                    ? 'border-2 border-blue-500 bg-blue-50/60 dark:bg-blue-500/10 shadow-md'
                    : isSuperseded
                      ? 'border border-border bg-muted/50 opacity-80'
                      : isTopPick
                        ? 'border border-amber-200 dark:border-amber-500/30 bg-gradient-to-br from-amber-50/40 to-card hover:border-amber-300 dark:hover:border-amber-500/40 hover:shadow-sm'
                        : 'border border-border hover:border-input hover:shadow-sm bg-card'
                } ${onDecide ? 'cursor-pointer' : 'cursor-default'}`}
              >
                {/* Selected indicator stripe */}
                {isSelected && (
                  <div className="absolute top-0 left-0 right-0 h-0.5 bg-gradient-to-r from-blue-400 to-blue-600" />
                )}

                <div className="p-3 sm:p-4 flex items-center gap-3">
                  {/* Avatar with rank badge */}
                  <div className="relative flex-shrink-0">
                    {tech?.photoUrl ? (
                      <img src={tech.photoUrl} alt="" className={`w-12 h-12 rounded-full object-cover ${isSelected ? 'ring-2 ring-blue-400' : isTopPick ? 'ring-2 ring-amber-300' : 'ring-1 ring-border'}`} />
                    ) : (
                      <span className={`w-12 h-12 rounded-full text-sm font-bold flex items-center justify-center ${isSelected ? 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-200' : isTopPick ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-200' : 'bg-muted text-muted-foreground'}`}>{initials}</span>
                    )}
                    <span className={`absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full text-[9px] font-bold flex items-center justify-center ring-2 ring-card ${rankColors[i] || 'bg-secondary text-muted-foreground'} text-white`}>
                      {i + 1}
                    </span>
                  </div>

                  {/* Info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 mb-0.5 flex-wrap">
                      <span className={`font-semibold text-sm truncate ${isSelected ? 'text-blue-900 dark:text-blue-200' : 'text-foreground'}`}>{rec.techName}</span>
                      {isCurrentAssignee && (
                        <span className="inline-flex items-center gap-0.5 text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full flex-shrink-0 bg-green-100 dark:bg-green-500/20 text-green-700 dark:text-green-200">
                          <CheckCircle className="w-2.5 h-2.5" /> Current Assignee
                        </span>
                      )}
                      {isTopPick && (
                        <span className={`inline-flex items-center gap-0.5 text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full flex-shrink-0 ${isSelected ? 'bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-200' : 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-200'}`}>
                          <Star className="w-2.5 h-2.5" /> Top Pick
                        </span>
                      )}
                      {isSuperseded && (
                        <span className="inline-flex items-center text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full flex-shrink-0 bg-secondary text-muted-foreground">
                          Superseded
                        </span>
                      )}
                    </div>
                    {tech?.location && (
                      <p className="text-[11px] text-muted-foreground/75 flex items-center gap-1 mb-1">
                        <MapPin className="w-3 h-3 flex-shrink-0" /> {tech.location}
                      </p>
                    )}
                    {rec.reasoning && (
                      <p className="text-xs text-muted-foreground leading-relaxed">{rec.reasoning}</p>
                    )}
                  </div>

                  {/* Score ring */}
                  {pct !== null && <ScoreRing pct={pct} selected={isSelected} />}
                </div>
              </div>
            );
          })}
        </div>

        {/* RIGHT: Decision Panel (2/5 width) */}
        {onDecide && (
          <div className="lg:col-span-2">
            <div className="bg-card border border-border rounded-xl shadow-sm p-3 sm:p-4 space-y-2.5 sm:space-y-3 lg:sticky lg:top-4">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Decision</h4>
                <button
                  onClick={async () => { await loadTechs(); setShowTechPicker(!showTechPicker); }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors flex items-center gap-1 ${
                    showTechPicker ? 'bg-secondary text-foreground/85' : 'text-blue-600 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-500/15'
                  }`}
                >
                  <Users className="w-3 h-3" />
                  {showTechPicker ? 'Close' : 'Other tech'}
                </button>
              </div>

              {/* Tech picker */}
              {showTechPicker && (
                <div className="border border-border rounded-lg bg-card overflow-hidden shadow-sm">
                  <div className="px-3 py-2 bg-muted/50 border-b">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/75" />
                      <input
                        type="text"
                        value={techSearch}
                        onChange={(e) => setTechSearch(e.target.value)}
                        placeholder="Search by name or location..."
                        className="w-full pl-8 pr-3 py-1.5 border border-border rounded-md text-sm bg-card focus:ring-2 focus:ring-blue-200 dark:focus:ring-blue-500/30 focus:border-blue-300 dark:focus:border-blue-500/40"
                        autoFocus
                      />
                    </div>
                  </div>
                  <div className="max-h-48 overflow-y-auto">
                    {allTechs
                      .filter((t) => !techSearch || t.name.toLowerCase().includes(techSearch.toLowerCase()) || t.location?.toLowerCase().includes(techSearch.toLowerCase()))
                      .map((t) => {
                        const isRecommended = recTechIds.has(t.id);
                        const isActive = selectedTechId === t.id;
                        return (
                          <button
                            key={t.id}
                            onClick={() => { setSelectedTechId(t.id); setSelectedOverrideTech(t); setShowTechPicker(false); setTechSearch(''); }}
                            className={`w-full text-left px-3 py-2 flex items-center gap-2.5 transition-colors border-b border-border/60 last:border-0 ${
                              isActive ? 'bg-blue-50 dark:bg-blue-500/15' : 'hover:bg-muted/50'
                            }`}
                          >
                            {t.photoUrl ? (
                              <img src={t.photoUrl} alt="" className="w-7 h-7 rounded-full object-cover flex-shrink-0" />
                            ) : (
                              <span className="w-7 h-7 rounded-full bg-muted text-muted-foreground text-[10px] font-bold flex items-center justify-center flex-shrink-0">
                                {t.name.split(' ').map((n) => n[0]).join('').slice(0, 2)}
                              </span>
                            )}
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-medium text-foreground truncate">{t.name}</p>
                              {t.location && <p className="text-[10px] text-muted-foreground/75">{t.location}</p>}
                            </div>
                            {isRecommended && <span className="text-[9px] font-medium bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-200 px-1 py-0.5 rounded flex-shrink-0">rec</span>}
                          </button>
                        );
                      })}
                    {allTechs.length === 0 && (
                      <div className="px-3 py-4 text-center text-xs text-muted-foreground/75">
                        <Loader2 className="w-3 h-3 animate-spin mx-auto mb-1" /> Loading...
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Selected tech banner (override) */}
              {isOverride && !showTechPicker && (
                <div className="flex items-center gap-2.5 bg-blue-50 dark:bg-blue-500/15 border border-blue-200 dark:border-blue-500/30 rounded-lg px-3 py-2">
                  {selectedOverrideTech.photoUrl ? (
                    <img src={selectedOverrideTech.photoUrl} alt="" className="w-8 h-8 rounded-full object-cover ring-2 ring-blue-400" />
                  ) : (
                    <span className="w-8 h-8 rounded-full bg-blue-200 dark:bg-blue-500/30 text-blue-700 dark:text-blue-200 text-xs font-bold flex items-center justify-center ring-2 ring-blue-400">
                      {selectedOverrideTech.name.split(' ').map((n) => n[0]).join('').slice(0, 2)}
                    </span>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-blue-900 dark:text-blue-200">{selectedOverrideTech.name}</p>
                    {selectedOverrideTech.location && <p className="text-xs text-blue-600 dark:text-blue-300 flex items-center gap-0.5"><MapPin className="w-3 h-3" />{selectedOverrideTech.location}</p>}
                  </div>
                  <button onClick={() => { setSelectedTechId(null); setSelectedOverrideTech(null); }} className="p-1 hover:bg-blue-100 dark:hover:bg-blue-500/20 rounded-full"><X className="w-3.5 h-3.5 text-blue-400" /></button>
                </div>
              )}

              {/* Triage note */}
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">Triage Note <span className="text-muted-foreground/75">(optional — helps future AI decisions)</span></label>
                <textarea
                  value={decisionNote}
                  onChange={(e) => setDecisionNote(e.target.value)}
                  className="w-full border border-border rounded-lg p-2 sm:p-2.5 text-sm resize-none h-12 sm:h-16 focus:ring-2 focus:ring-blue-200 dark:focus:ring-blue-500/30 focus:border-blue-300 dark:focus:border-blue-500/40 transition-all bg-card"
                  placeholder={isOverride ? 'Why this technician?' : 'Add triage context...'}
                />
              </div>

              {/* Action buttons */}
              <div className="space-y-2 pt-1">
                {!isOverride ? (
                  (() => {
                    // Approving when someone else already owns the ticket = reassignment.
                    const isReassign = reassignWarnName && currentAssignedTechId
                      && Number(effectiveTechId) !== Number(currentAssignedTechId);
                    return (
                      <button
                        onClick={() => onDecide({ decision: 'approved', assignedTechId: effectiveTechId, decisionNote })}
                        disabled={deciding}
                        title={isReassign ? `This ticket is already assigned to ${reassignWarnName} — this will reassign it to ${effectiveTechName}.` : undefined}
                        className={`w-full px-4 py-2.5 rounded-lg text-sm font-semibold text-white disabled:opacity-50 transition-colors shadow-sm touch-manipulation min-h-[44px] ${
                          isReassign ? 'bg-amber-500 hover:bg-amber-600' : 'bg-green-600 hover:bg-green-700'
                        }`}
                      >
                        {deciding ? 'Processing...' : `${isReassign ? 'Reassign' : 'Approve'} — ${effectiveTechName}`}
                      </button>
                    );
                  })()
                ) : (
                  <button
                    onClick={() => onDecide({ decision: 'modified', assignedTechId: selectedTechId, overrideReason: decisionNote || null, decisionNote })}
                    disabled={deciding}
                    className="w-full px-4 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 transition-colors shadow-sm touch-manipulation min-h-[44px]"
                  >
                    {deciding ? 'Processing...' : `Assign to ${selectedOverrideTech.name.split(' ')[0]}`}
                  </button>
                )}
                <button
                  onClick={() => onDecide({ decision: 'rejected', decisionNote })}
                  disabled={deciding}
                  className="w-full px-4 py-2 bg-card text-red-600 dark:text-red-300 border border-red-200 dark:border-red-500/30 rounded-lg text-sm font-medium hover:bg-red-50 dark:hover:bg-red-500/15 disabled:opacity-50 transition-colors touch-manipulation min-h-[44px]"
                >
                  Reject
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* AI Reasoning — shown here only when not displayed elsewhere (e.g. LivePipelineView) */}
      {!hideReasoning && data.overallReasoning && (
        <div className="mt-4">
          <button
            onClick={() => setShowReasoning(!showReasoning)}
            className="w-full flex items-center justify-between px-4 py-2.5 bg-muted/50 border border-border rounded-lg hover:bg-muted transition-colors text-left"
          >
            <span className="flex items-center gap-2 text-sm font-semibold text-foreground/85">
              <Sparkles className="w-4 h-4 text-blue-500" />
              AI Reasoning
            </span>
            {showReasoning ? <ChevronDown className="w-4 h-4 text-muted-foreground/75" /> : <ChevronRight className="w-4 h-4 text-muted-foreground/75" />}
          </button>
          {showReasoning && (
            <div className="border border-t-0 border-border rounded-b-lg px-4 py-3 bg-card">
              <div className="text-sm text-foreground/85 leading-relaxed prose prose-sm max-w-none prose-p:my-2 prose-headings:text-foreground prose-strong:text-foreground">
                <Markdown remarkPlugins={[remarkGfm]} components={mdComponents}>{data.overallReasoning}</Markdown>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Public note preview — what gets posted to FreshService for the assignee. */}
      {!hideAgentBriefing && <AgentBriefingPreview recommendation={data} decision={decision} />}
    </div>
  );
}

/**
 * @param {object}   props
 * @param {number}   props.ticketId             Ticket to analyze (drives the default trigger stream URL)
 * @param {Function} [props.onComplete]         Called after the user makes a decision via the embedded RecommendationCards
 * @param {Function} [props.onBack]             Renders a "Back to queue" link in the header when provided
 * @param {string}   [props.streamPath]         Override the SSE endpoint. Use for run-now (an already-claimed
 *                                              queued run) — pass `/assignment/runs/{runId}/run-now?stream=true`.
 *                                              When omitted, defaults to `/assignment/trigger/{ticketId}?stream=true`.
 * @param {boolean}  [props.skipExistingCheck]  Skip the "do we already have a recent run for this ticket?" probe
 *                                              and start streaming immediately. Used for run-now where the run
 *                                              has already been claimed server-side and we always want the live feed.
 * @param {number}   [props.initialRunId]       Seed the runId state so the "Run #N" badge renders before the
 *                                              first run_started event arrives. Used for run-now.
 */
/**
 * Formatted "Overall Reasoning" card (mirrors PipelineRunDetail) — renders the
 * LLM's clean structured reasoning as markdown instead of the raw tool/JSON log.
 */
function ReasoningCard({ reasoning }) {
  if (!reasoning) return null;
  return (
    <div className="bg-gradient-to-br from-indigo-50 dark:from-indigo-500/15 via-blue-50 dark:via-blue-500/15 to-muted/50 border border-indigo-100 dark:border-indigo-500/20 rounded-xl p-4">
      <div className="flex items-center gap-2 mb-3">
        <div className="w-6 h-6 rounded-full bg-indigo-100 dark:bg-indigo-500/20 flex items-center justify-center flex-shrink-0">
          <Sparkles className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-300" />
        </div>
        <h4 className="text-xs font-semibold text-indigo-700 dark:text-indigo-200 uppercase tracking-wide">Overall Reasoning</h4>
        <span className="ml-auto text-[10px] font-medium text-indigo-500/80 uppercase tracking-wider">Internal</span>
      </div>
      <div className="text-sm text-foreground/85 leading-relaxed prose prose-sm max-w-none prose-p:my-2 prose-headings:text-foreground prose-strong:text-foreground prose-ul:my-2 prose-li:my-0.5">
        <Markdown remarkPlugins={[remarkGfm]} components={mdComponents}>{reasoning}</Markdown>
      </div>
    </div>
  );
}

export default function LivePipelineView({ ticketId, onComplete, onBack, streamPath, skipExistingCheck = false, initialRunId = null }) {
  const [status, setStatus] = useState('loading');
  const [events, setEvents] = useState([]);
  const [toolCalls, setToolCalls] = useState([]);
  const [recommendation, setRecommendation] = useState(null);
  const [runId, setRunId] = useState(initialRunId);
  const [deciding, setDeciding] = useState(false);
  const [error, setError] = useState(null);
  const [existingRun, setExistingRun] = useState(null);
  const [streaming, setStreaming] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [thinkingKb, setThinkingKb] = useState(null);
  const scrollRef = useRef(null);
  const abortRef = useRef(null);

  const scrollToBottom = useCallback(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, []);

  useEffect(() => {
    if (!ticketId) return;
    let cancelled = false;

    // Run-now path: the queued run was already claimed server-side. Skip the
    // "is there a recent run?" probe (it would race the just-claimed run and
    // possibly short-circuit into a stale completed view) and stream immediately.
    if (skipExistingCheck) {
      startStream();
      return () => { cancelled = true; };
    }

    async function checkExisting() {
      try {
        const res = await assignmentAPI.getLatestRunForTicket(ticketId);
        if (cancelled) return;
        const run = res?.data;
        if (run && (run.status === 'completed' || run.status === 'failed' || run.status === 'queued')) {
          setExistingRun(run);
          setRunId(run.id);
          setStatus(run.status === 'queued' ? 'queued' : run.status === 'failed' ? 'error' : 'completed');
          if (run.recommendation) setRecommendation(run.recommendation);
          if (run.errorMessage) setError(run.errorMessage);
        } else if (run && run.status === 'running') {
          setExistingRun(run);
          setRunId(run.id);
          setStatus('running_elsewhere');
        } else {
          startStream();
        }
      } catch {
        if (!cancelled) startStream();
      }
    }

    checkExisting();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId]);

  // A run owned by another process can't stream here — but it can be watched.
  // Poll while it's running so the view flows into the result (or the
  // watchdog's "interrupted" failure) instead of asking the user to refresh.
  useEffect(() => {
    if (status !== 'running_elsewhere') return undefined;
    const timer = setInterval(async () => {
      try {
        const res = await assignmentAPI.getLatestRunForTicket(ticketId);
        const run = res?.data;
        if (!run) return;
        if (run.status === 'completed' || run.status === 'failed') {
          setExistingRun(run);
          setRunId(run.id);
          if (run.recommendation) setRecommendation(run.recommendation);
          if (run.errorMessage) setError(run.errorMessage);
          setStatus(run.status === 'failed' ? 'error' : 'completed');
        }
      } catch { /* transient — keep polling */ }
    }, 5000);
    return () => clearInterval(timer);
  }, [status, ticketId]);

  function startStream() {
    if (streaming) return;
    setStreaming(true);
    setExistingRun(null);
    setStatus('connecting');
    setEvents([]);
    setThinkingKb(null);
    setToolCalls([]);
    setRecommendation(null);
    setError(null);
    setRunId(null);

    const abortController = new AbortController();
    abortRef.current = abortController;

    let currentStatus = 'connecting';
    let currentRecommendation = null;
    let currentRunId = initialRunId;

    function handleEvent(event) {
      processStreamEvent(event, {
        setEvents,
        setToolCalls,
        setThinkingKb,
        scrollToBottom,
        onRunStarted: (e) => { currentRunId = e.runId; setRunId(e.runId); },
        onQueued: (e) => { setRunId(e.runId); currentStatus = 'queued'; setStatus('queued'); setError(null); },
        onResult: (e) => { currentRecommendation = e.data; setRecommendation(e.data); currentStatus = 'completed'; setStatus('completed'); setTimeout(scrollToBottom, 50); },
        onError: (e) => { setError(e.message); if (!currentRecommendation) { currentStatus = 'error'; setStatus('error'); } },
        onComplete: () => { if (currentStatus !== 'error' && currentStatus !== 'queued') { currentStatus = 'completed'; setStatus('completed'); } },
      });
    }

    (async () => {
      try {
        currentStatus = 'running';
        setStatus('running');

        await readSSEStream(streamPath || `/assignment/trigger/${ticketId}?stream=true`, {
          signal: abortController.signal,
          onEvent: handleEvent,
        });
      } catch (err) {
        if (err.name !== 'AbortError') {
          setStatus('error');
          setError(err.message);
        }
      } finally {
        setStreaming(false);
        setThinkingKb(null);

        if (currentStatus === 'completed' && currentRunId) {
          try {
            const res = await assignmentAPI.getLatestRunForTicket(ticketId);
            if (res?.data) {
              setExistingRun(res.data);
              if (res.data.recommendation && !currentRecommendation) {
                setRecommendation(res.data.recommendation);
              }
            }
          } catch { /* non-critical */ }
        }
      }
    })();
  }

  useEffect(() => {
    return () => { abortRef.current?.abort(); };
  }, []);

  const handleDecide = async (decisionData) => {
    if (!runId) return;
    try {
      setDeciding(true);
      await assignmentAPI.decide(runId, decisionData);
      onComplete?.();
    } catch (err) {
      // QA 12-18 #4: a family parent says so plainly (it is approved from the run or the ticket).
      setError(familyErrorMessage(err, err.message));
    } finally {
      setDeciding(false);
    }
  };

  const activeProvider = [...events].reverse().find((event) => event.provider)?.provider || null;
  const runningText = activeProvider === 'openai'
    ? 'GPT is analyzing...'
    : activeProvider === 'anthropic'
      ? 'Claude is analyzing...'
      : 'AI is analyzing...';

  const STATUS_INDICATORS = {
    loading: { icon: Loader2, text: 'Loading...', color: 'text-muted-foreground', spin: true },
    connecting: { icon: Loader2, text: 'Connecting...', color: 'text-muted-foreground', spin: true },
    running: { icon: Brain, text: runningText, color: 'text-blue-600 dark:text-blue-300', spin: true },
    completed: { icon: CheckCircle, text: 'Analysis complete', color: 'text-green-600 dark:text-green-300', spin: false },
    error: { icon: XCircle, text: 'Pipeline failed', color: 'text-red-600 dark:text-red-300', spin: false },
    queued: { icon: AlertTriangle, text: 'Queued for business hours', color: 'text-orange-600 dark:text-orange-300', spin: false },
    running_elsewhere: { icon: Brain, text: 'Analysis running...', color: 'text-blue-600 dark:text-blue-300', spin: true },
  };

  const statusInfo = STATUS_INDICATORS[status] || STATUS_INDICATORS.loading;
  const StatusIcon = statusInfo.icon;
  const showExistingRun = existingRun && !streaming;
  const reasoningText = recommendation?.overallReasoning || existingRun?.recommendation?.overallReasoning || null;
  // NT-7: this view landed on an already-completed run and is REPLAYING saved
  // results (no events means nothing streamed in this session). Make that
  // explicit — QA once believed this replay was a fresh pipeline run.
  const viewingSavedRun = showExistingRun && events.length === 0 && existingRun?.status === 'completed';
  const savedRunDate = viewingSavedRun && existingRun?.createdAt
    ? new Date(existingRun.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <StatusIcon className={`w-5 h-5 ${statusInfo.color} ${statusInfo.spin ? 'animate-spin' : ''}`} />
          <span className={`text-sm font-medium ${statusInfo.color}`}>
            {viewingSavedRun && status === 'completed' ? 'Viewing completed run' : statusInfo.text}
          </span>
          {runId && <CopyBadge label="Run" value={runId} />}
        </div>
        <div className="flex items-center gap-2">
          {showExistingRun && existingRun?.status !== 'queued' && (
            <button
              onClick={startStream}
              title="Starts a fresh pipeline run using the current published prompt. The existing run is kept for history."
              className="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-medium hover:bg-blue-700 transition-colors flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Re-run with current prompt
            </button>
          )}
          {onBack && (
            <button onClick={onBack} className="text-sm text-blue-600 dark:text-blue-300 hover:underline">
              Back to queue
            </button>
          )}
        </div>
      </div>

      {/* NT-7: explicit saved-run notice — landing here does NOT re-run the
          pipeline; it replays the stored result of an earlier run. */}
      {viewingSavedRun && (
        <div className="mb-3 bg-muted/50 border border-border rounded-lg p-3 flex items-start gap-2.5">
          <History className="w-4 h-4 text-muted-foreground flex-shrink-0 mt-0.5" aria-hidden="true" />
          <p className="text-xs text-muted-foreground leading-relaxed">
            <span className="font-semibold text-foreground/85">
              This is a completed run{savedRunDate ? ` from ${savedRunDate}` : ''}.
            </span>{' '}
            You are viewing its saved results — the pipeline has not run again. Use{' '}
            <span className="font-medium text-foreground/85">Re-run with current prompt</span> to start a fresh
            analysis with the latest published prompt.
          </p>
        </div>
      )}

      {status === 'completed' && !streaming && reasoningText ? (
        // Finished run: lead with the clean formatted reasoning; raw log on demand.
        <div className="space-y-3">
          <ReasoningCard reasoning={reasoningText} />
          {(existingRun?.fullTranscript || events.length > 0) && (
            <div>
              <button
                onClick={() => setShowLog((v) => !v)}
                className="text-xs font-medium text-muted-foreground hover:text-foreground/85 inline-flex items-center gap-1"
              >
                <FileText className="w-3.5 h-3.5" /> {showLog ? 'Hide' : 'View'} full analysis log
              </button>
              {showLog && (
                <div className="mt-2 overflow-y-auto border rounded-lg bg-card p-3 max-h-[420px] text-sm text-foreground/85 prose prose-sm max-w-none">
                  {events.length > 0 ? (
                    <StreamContent events={events} toolCalls={toolCalls} thinkingKb={thinkingKb} status={status} accentColor="blue" />
                  ) : (
                    <Markdown remarkPlugins={[remarkGfm]} components={mdComponents}>{cleanTranscript(existingRun.fullTranscript)}</Markdown>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto border rounded-lg bg-card p-2.5 sm:p-4 min-h-[200px] sm:min-h-[300px] max-h-[60vh] sm:max-h-[600px]"
        >
          {status === 'loading' && (
            <div className="flex items-center justify-center h-full text-muted-foreground/75">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
          )}
          {events.length === 0 && status === 'connecting' && (
            <div className="flex items-center justify-center h-full text-muted-foreground/75">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
          )}
          {status === 'running_elsewhere' && (
            <div className="bg-blue-50 dark:bg-blue-500/15 border border-blue-200 dark:border-blue-500/30 rounded-lg p-4 text-center">
              <Brain className="w-8 h-8 text-blue-500 mx-auto mb-2" />
              <h4 className="text-sm font-semibold text-blue-800 dark:text-blue-200 mb-1">Analysis in progress</h4>
              <p className="text-sm text-blue-700 dark:text-blue-200">The pipeline is analyzing this ticket in the background — results appear here the moment it finishes.</p>
              <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-blue-500">
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> watching for the result…
              </p>
            </div>
          )}
          {status === 'queued' && !streaming && existingRun && (
            <div className="bg-orange-50 dark:bg-orange-500/15 border border-orange-200 dark:border-orange-500/30 rounded-lg p-4 text-center">
              <AlertTriangle className="w-8 h-8 text-orange-500 mx-auto mb-2" />
              <h4 className="text-sm font-semibold text-orange-800 dark:text-orange-200 mb-1">Queued Until Next Business Window</h4>
              <p className="text-sm text-orange-700 dark:text-orange-200">{existingRun.queuedReason || 'Currently outside business hours.'}</p>
              <p className="text-xs text-muted-foreground mt-2">This ticket will be processed automatically when business hours resume.</p>
            </div>
          )}
          {status === 'queued' && streaming && (
            <div className="bg-orange-50 dark:bg-orange-500/15 border border-orange-200 dark:border-orange-500/30 rounded-lg p-4 text-center">
              <AlertTriangle className="w-8 h-8 text-orange-500 mx-auto mb-2" />
              <h4 className="text-sm font-semibold text-orange-800 dark:text-orange-200 mb-1">Queued Until Next Business Window</h4>
              <p className="text-sm text-orange-700 dark:text-orange-200">
                {events.find((e) => e.type === 'queued')?.reason || 'Currently outside business hours.'}
              </p>
              <p className="text-xs text-muted-foreground mt-2">This ticket will be processed automatically when business hours resume.</p>
            </div>
          )}
          {events.length > 0 && (
            <StreamContent events={events} toolCalls={toolCalls} thinkingKb={thinkingKb} status={status} accentColor="blue" />
          )}
          {events.length === 0 && showExistingRun && existingRun.fullTranscript && (
            <div className="text-sm text-foreground leading-relaxed prose prose-sm max-w-none">
              <Markdown remarkPlugins={[remarkGfm]} components={mdComponents}>
                {cleanTranscript(existingRun.fullTranscript)}
              </Markdown>
            </div>
          )}
          {events.length === 0 && showExistingRun && !existingRun.fullTranscript && existingRun.status === 'completed' && (
            <div className="text-sm text-muted-foreground italic py-4 text-center">
              Analysis completed — transcript not available. Click &quot;Re-run Analysis&quot; to run again.
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="mt-3 bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 rounded-lg p-3 text-sm text-red-700 dark:text-red-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          {error}
        </div>
      )}

      {recommendation && (
        <RecommendationCards
          data={recommendation}
          onDecide={status === 'completed' ? handleDecide : null}
          deciding={deciding}
          hideReasoning={!!reasoningText}
        />
      )}
    </div>
  );
}
