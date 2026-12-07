import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Archive, CheckCircle2, Clock3, LogOut, Search, ShieldCheck, UserRound,
  XCircle, Loader2, AlertCircle, BriefcaseBusiness, PlusCircle,
  X, Send, Sparkles, Undo2, ChevronLeft, ChevronRight,
  LayoutDashboard,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { agentAPI } from '../services/api';
import ErrorBoundary from '../components/ErrorBoundary';
import { lazyRoute } from '../utils/lazyRoute';

// The archived IT Summit panels draw any lucide icon by name, which bundles the
// whole icon set (~620 KB). Load them with the Summit tab, not with every
// agent's landing page (perf plan Phase 2C).
const ItSummitFeedbackPanel = lazyRoute(() => import('../components/ItSummitFeedbackPanel'));
const ItSummitCategoriesPanel = lazyRoute(() => import('../components/ItSummitCategoriesPanel'));

const LEVELS = [
  { value: '', label: 'No experience', short: '-', rank: 0, className: 'bg-muted text-muted-foreground/75 border-border' },
  { value: 'basic', label: 'Basic', short: '1', rank: 1, className: 'bg-yellow-100 dark:bg-yellow-500/20 text-yellow-800 dark:text-yellow-200 border-yellow-200 dark:border-yellow-500/30' },
  { value: 'intermediate', label: 'Comfortable', short: '2', rank: 2, className: 'bg-blue-100 dark:bg-blue-500/20 text-blue-800 dark:text-blue-200 border-blue-200 dark:border-blue-500/30' },
  { value: 'advanced', label: 'Advanced', short: '3', rank: 3, className: 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-800 dark:text-indigo-200 border-indigo-200 dark:border-indigo-500/30' },
  { value: 'expert', label: 'Expert / SME', short: '4', rank: 4, className: 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-500/30' },
];

const levelByValue = Object.fromEntries(LEVELS.map((level) => [level.value, level]));
const MATRIX_CATEGORY_COL_WIDTH = 240;
const MATRIX_TECH_COL_WIDTH = 82;

function initials(name) {
  return String(name || 'U').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'U';
}

function flattenCategories(tree, fallbackCategories) {
  if (tree?.length) {
    return tree.flatMap((category) => [
      { ...category, depth: 0 },
      ...(category.subcategories || []).map((subcategory) => ({
        ...subcategory,
        depth: 1,
        parentName: category.name,
      })),
    ]);
  }
  return (fallbackCategories || []).map((category) => ({ ...category, depth: category.parentId ? 1 : 0 }));
}

function formatRequest(request) {
  const requested = levelByValue[request.requestedLevel || '']?.label || 'No experience';
  const current = levelByValue[request.currentLevel || '']?.label || 'No experience';
  if (request.status === 'auto_applied') return `${current} to ${requested} auto-applied`;
  return `${current} to ${requested}`;
}

function levelRank(level) {
  return levelByValue[level || '']?.rank || 0;
}

export default function MyCompetencies() {
  const { user, logout } = useAuth();
  const canAccessDashboard = user?.role && user.role !== 'agent';
  const [data, setData] = useState(null);
  const [workspaceId, setWorkspaceId] = useState('');
  const [query, setQuery] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingCell, setSavingCell] = useState(null);
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);
  const [requestModalOpen, setRequestModalOpen] = useState(false);
  const [requestForm, setRequestForm] = useState({
    parentId: '',
    requestedLevel: 'basic',
    note: '',
    selectedCategoryIds: [],
  });
  const [highlightCategoryId, setHighlightCategoryId] = useState(null);
  const [cancellingRequestId, setCancellingRequestId] = useState(null);
  // Mail & alerts is its own page (/mail-alerts); this page shows
  // competencies + the archived IT Summit view.
  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState(() => {
    const t = searchParams.get('tab');
    return ['competencies', 'summit'].includes(t) ? t : 'competencies';
  });
  const [activeSummitTab, setActiveSummitTab] = useState('categories');
  const [matrixScrollLeft, setMatrixScrollLeft] = useState(0);
  const [matrixMaxScrollLeft, setMatrixMaxScrollLeft] = useState(0);
  const matrixScrollRef = useRef(null);

  const fetchData = async (targetWorkspaceId = workspaceId) => {
    try {
      setLoading(true);
      setError(null);
      const res = await agentAPI.getMyCompetencies(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {});
      setData(res.data);
      setWorkspaceId(String(res.data?.technician?.workspaceId || ''));
    } catch (err) {
      setError(err.message || 'Could not load your competency profile');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mappingMap = useMemo(() => {
    const map = {};
    for (const mapping of data?.mappings || []) {
      if (!map[mapping.technicianId]) map[mapping.technicianId] = {};
      map[mapping.technicianId][mapping.competencyCategoryId] = mapping.proficiencyLevel;
    }
    return map;
  }, [data?.mappings]);

  const pendingByCategory = useMemo(() => {
    const map = {};
    for (const request of data?.requests || []) {
      if (request.status === 'pending') map[request.competencyCategoryId] = request;
    }
    return map;
  }, [data?.requests]);

  const categories = useMemo(() => {
    const rows = flattenCategories(data?.categoryTree, data?.categories);
    const needle = query.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((category) => (
      category.name.toLowerCase().includes(needle)
      || String(category.parentName || '').toLowerCase().includes(needle)
      || String(category.description || '').toLowerCase().includes(needle)
    ));
  }, [data?.categories, data?.categoryTree, query]);

  const allCategories = useMemo(() => flattenCategories(data?.categoryTree, data?.categories), [data?.categories, data?.categoryTree]);
  const categoryHasChildren = useMemo(() => {
    const map = {};
    for (const category of allCategories) {
      if (category.parentId) map[category.parentId] = true;
    }
    return map;
  }, [allCategories]);
  const requestableSkills = useMemo(() => allCategories.filter((category) => (
    category.depth === 1 || !categoryHasChildren[category.id]
  )), [allCategories, categoryHasChildren]);
  const categoryById = useMemo(() => {
    const map = {};
    for (const category of allCategories) map[category.id] = category;
    return map;
  }, [allCategories]);
  const requestGroups = useMemo(() => {
    const topCategories = allCategories.filter((category) => category.depth === 0);
    return topCategories.map((category) => ({
      category,
      skills: requestableSkills.filter((skill) => Number(skill.parentId || skill.id) === Number(category.id)),
    })).filter((group) => group.skills.length > 0);
  }, [allCategories, requestableSkills]);
  const activeRequestGroup = useMemo(() => (
    requestGroups.find((group) => String(group.category.id) === String(requestForm.parentId))
    || requestGroups[0]
    || null
  ), [requestForm.parentId, requestGroups]);
  const selectedRequestSkills = useMemo(() => (
    (requestForm.selectedCategoryIds || [])
      .map((id) => categoryById[Number(id)])
      .filter(Boolean)
  ), [categoryById, requestForm.selectedCategoryIds]);

  const myTechId = data?.technician?.id;
  const orderedTechnicians = useMemo(() => {
    const technicians = data?.technicians || [];
    if (!myTechId) return technicians;
    return [...technicians].sort((a, b) => {
      if (a.id === myTechId) return -1;
      if (b.id === myTechId) return 1;
      return 0;
    });
  }, [data?.technicians, myTechId]);
  const teammateCount = Math.max(orderedTechnicians.length - (myTechId ? 1 : 0), 0);
  const myMappedCount = Object.keys(mappingMap[myTechId] || {}).length;
  const pendingCount = (data?.requests || []).filter((request) => request.status === 'pending').length;
  const userProfiles = user?.agentProfiles || (user?.agentProfile ? [user.agentProfile] : []);
  const userHasItWorkspace = Number(user?.workspaceId) === 1
    || Number(user?.workspace?.id) === 1
    || userProfiles.some((profile) => Number(profile?.workspaceId || profile?.workspace?.id) === 1);
  const showSummitTab = userHasItWorkspace || Number(data?.technician?.workspaceId) === 1;
  const canScrollMatrixLeft = matrixScrollLeft > 2;
  const canScrollMatrixRight = matrixScrollLeft < matrixMaxScrollLeft - 2;
  const matrixScrollPercent = matrixMaxScrollLeft > 0 ? (matrixScrollLeft / matrixMaxScrollLeft) * 100 : 0;

  const updateMatrixScrollMetrics = useCallback(() => {
    const node = matrixScrollRef.current;
    if (!node) return;

    const nextMaxScrollLeft = Math.max(0, node.scrollWidth - node.clientWidth);
    setMatrixMaxScrollLeft(nextMaxScrollLeft);

    if (node.scrollLeft > nextMaxScrollLeft) {
      node.scrollLeft = nextMaxScrollLeft;
      setMatrixScrollLeft(nextMaxScrollLeft);
    } else {
      setMatrixScrollLeft(node.scrollLeft);
    }
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(updateMatrixScrollMetrics);
    window.addEventListener('resize', updateMatrixScrollMetrics);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', updateMatrixScrollMetrics);
    };
  }, [activeTab, categories.length, orderedTechnicians.length, query, updateMatrixScrollMetrics]);

  const handleMatrixScroll = (event) => {
    const node = event.currentTarget;
    setMatrixScrollLeft(node.scrollLeft);
    setMatrixMaxScrollLeft(Math.max(0, node.scrollWidth - node.clientWidth));
  };

  const scrollMatrixBy = (direction) => {
    const node = matrixScrollRef.current;
    if (!node) return;
    node.scrollBy({
      left: direction * Math.max(280, Math.round(node.clientWidth * 0.55)),
      behavior: 'smooth',
    });
  };

  useEffect(() => {
    if (!loading && !showSummitTab && activeTab === 'summit') {
      setActiveTab('competencies');
    }
  }, [activeTab, loading, showSummitTab]);

  useEffect(() => {
    if (!message?.autoClose) return undefined;
    const timer = window.setTimeout(() => setMessage(null), message.autoClose);
    return () => window.clearTimeout(timer);
  }, [message]);

  const flashCategory = (categoryId) => {
    setHighlightCategoryId(categoryId);
    window.setTimeout(() => {
      setHighlightCategoryId((current) => (current === categoryId ? null : current));
    }, 2600);
  };

  const openRequestModal = (category = null, requestedLevel = 'basic') => {
    const isRequestable = category && (category.depth === 1 || !categoryHasChildren[category.id]);
    const parentId = isRequestable
      ? (category.parentId || category.id)
      : (category?.id || requestGroups[0]?.category?.id || '');
    setRequestForm({
      parentId: parentId ? String(parentId) : '',
      requestedLevel: requestedLevel || 'basic',
      note,
      selectedCategoryIds: isRequestable ? [Number(category.id)] : [],
    });
    setRequestModalOpen(true);
  };

  const submitRequestForm = async (event) => {
    event?.preventDefault();
    const requestedRank = levelRank(requestForm.requestedLevel);
    const validSelectedIds = (requestForm.selectedCategoryIds || [])
      .map((id) => Number(id))
      .filter((id) => {
        const currentLevel = mappingMap[myTechId]?.[id] || '';
        return !pendingByCategory[id] && requestedRank > levelRank(currentLevel);
      });

    if (!validSelectedIds.length) {
      setMessage({
        type: 'warning',
        title: 'Choose skills',
        text: 'Select at least one skill where the requested level is higher than your current approved or pending level.',
        autoClose: 5000,
      });
      return;
    }

    setSavingCell('bulk');
    setMessage(null);
    try {
      const res = await agentAPI.submitCompetencyChangesBulk({
        workspaceId: data.technician.workspaceId,
        requests: validSelectedIds.map((competencyCategoryId) => ({
          competencyCategoryId,
          requestedLevel: requestForm.requestedLevel || 'basic',
        })),
        note: requestForm.note,
      });
      setData(res.data);
      setRequestModalOpen(false);
      flashCategory(validSelectedIds[0]);
      const requestCount = res.submittedCount || validSelectedIds.length;
      setMessage({
        type: res.autoApplied ? 'success' : 'info',
        title: res.autoApplied ? 'Skills updated' : 'Requests sent',
        text: res.autoApplied
          ? `${validSelectedIds.length} skill update${validSelectedIds.length === 1 ? '' : 's'} saved immediately.`
          : `${requestCount} skill request${requestCount === 1 ? '' : 's'} sent for admin approval with one shared note.`,
        autoClose: 7000,
      });
    } catch (err) {
      setMessage({
        type: 'error',
        title: 'Could not submit request',
        text: err.message || 'Change could not be submitted.',
      });
    } finally {
      setSavingCell(null);
    }
  };

  const cancelRequest = async (request) => {
    setCancellingRequestId(request.id);
    setMessage(null);
    try {
      const res = await agentAPI.cancelCompetencyChange(request.id);
      setData(res.data);
      flashCategory(request.competencyCategoryId);
      setMessage({
        type: 'success',
        title: 'Request cancelled',
        text: `${request.competencyCategory?.name || 'Skill request'} was moved to history and the matrix reverted to the approved level.`,
        autoClose: 6000,
      });
    } catch (err) {
      setMessage({
        type: 'error',
        title: 'Could not cancel request',
        text: err.message || 'The pending request could not be cancelled.',
      });
    } finally {
      setCancellingRequestId(null);
    }
  };

  const handleChange = async (category, nextLevel) => {
    const currentLevel = mappingMap[myTechId]?.[category.id] || '';
    if (nextLevel === currentLevel) return;
    if (currentLevel && !nextLevel) {
      flashCategory(category.id);
      setMessage({
        type: 'warning',
        title: 'Skill cannot be removed',
        text: 'You can downgrade your expertise level down to Basic, but active skills cannot be set back to No experience from this page.',
        autoClose: 7000,
      });
      return;
    }
    if (!currentLevel && nextLevel && !category.parentId) {
      if (!categoryHasChildren[category.id]) {
        openRequestModal(category, nextLevel);
        return;
      }
      flashCategory(category.id);
      setMessage({
        type: 'warning',
        title: 'Pick a subcategory',
        text: `${category.name} has subcategories. Use Request skill and choose the specific subcategory under it.`,
        actionLabel: 'Request skill',
        onAction: () => openRequestModal(category),
      });
      return;
    }

    setSavingCell(category.id);
    setMessage(null);
    try {
      const res = await agentAPI.submitCompetencyChange({
        workspaceId: data.technician.workspaceId,
        competencyCategoryId: category.id,
        requestedLevel: nextLevel || null,
        note,
      });
      setData(res.data);
      flashCategory(category.id);
      setMessage({
        type: res.autoApplied ? 'success' : 'info',
        title: res.autoApplied ? 'Change saved' : 'Request sent',
        text: res.autoApplied
          ? `${category.name} was updated immediately.`
          : `${category.name} is pending admin approval. The cell is highlighted until an admin reviews it.`,
        autoClose: 7000,
      });
    } catch (err) {
      setMessage({ type: 'error', title: 'Could not submit change', text: err.message || 'Change could not be submitted.' });
    } finally {
      setSavingCell(null);
    }
  };

  const handleLogout = async () => {
    await logout();
  };

  return (
    <div className="tp-app-backdrop min-h-screen bg-cover bg-fixed">
      <style>{`
        @keyframes slideIn { from { opacity: 0; transform: translate3d(16px, -8px, 0) scale(.98); } to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); } }
        @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
        @keyframes popIn { from { opacity: 0; transform: translateY(10px) scale(.97); } to { opacity: 1; transform: translateY(0) scale(1); } }
        @keyframes pulseOnce { 0% { box-shadow: inset 0 0 0 0 hsl(var(--primary) / 0); } 35% { box-shadow: inset 0 0 0 9999px hsl(var(--primary) / 0.18); } 100% { box-shadow: inset 0 0 0 0 hsl(var(--primary) / 0); } }
      `}</style>
      {message && (
        <div className="fixed right-4 top-20 z-50 w-[min(420px,calc(100vw-2rem))] animate-[slideIn_.24s_ease-out]">
          <div className={`overflow-hidden rounded-xl border bg-card shadow-2xl shadow-slate-200/70 dark:shadow-black/50 ${
            message.type === 'error' ? 'border-red-200 dark:border-red-500/30'
              : message.type === 'warning' ? 'border-amber-200 dark:border-amber-500/30'
                : message.type === 'success' ? 'border-emerald-200 dark:border-emerald-500/30'
                  : 'border-blue-200 dark:border-blue-500/30'
          }`}>
            <div className={`h-1 ${
              message.type === 'error' ? 'bg-red-500'
                : message.type === 'warning' ? 'bg-amber-500'
                  : message.type === 'success' ? 'bg-emerald-500'
                    : 'bg-blue-500'
            }`} />
            <div className="flex gap-3 p-4">
              <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                message.type === 'error' ? 'bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-300'
                  : message.type === 'warning' ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-600 dark:text-amber-300'
                    : message.type === 'success' ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                      : 'bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-300'
              }`}>
                {message.type === 'success' ? <CheckCircle2 className="h-5 w-5" /> : message.type === 'error' ? <XCircle className="h-5 w-5" /> : <Clock3 className="h-5 w-5" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-foreground">{message.title || 'Update'}</div>
                <div className="mt-1 text-sm leading-5 text-muted-foreground">{message.text}</div>
                {message.actionLabel && (
                  <button
                    type="button"
                    onClick={() => {
                      message.onAction?.();
                      setMessage(null);
                    }}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-slate-950 px-3 py-2 text-xs font-semibold text-white transition hover:-translate-y-0.5 hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600"
                  >
                    <PlusCircle className="h-3.5 w-3.5" />
                    {message.actionLabel}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setMessage(null)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground/75 transition hover:bg-muted hover:text-foreground/85"
                aria-label="Close notification"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {requestModalOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/35 dark:bg-slate-950/60 px-4 backdrop-blur-sm animate-[fadeIn_.18s_ease-out]">
          <form
            onSubmit={submitRequestForm}
            className="max-h-[92vh] w-full max-w-3xl animate-[popIn_.2s_ease-out] overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-border/60 p-5">
              <div>
                <div className="flex items-center gap-2 text-lg font-semibold text-foreground">
                  <Sparkles className="h-5 w-5 text-blue-600 dark:text-blue-300" />
                  Request skill upgrades
                </div>
                <p className="mt-1 text-sm text-muted-foreground">Select multiple subskills and send them as one approval bundle with one optional note.</p>
              </div>
              <button
                type="button"
                onClick={() => setRequestModalOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground/75 transition hover:bg-muted hover:text-foreground/85"
                aria-label="Close request dialog"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid max-h-[calc(92vh-9rem)] gap-4 overflow-y-auto p-5 lg:grid-cols-[minmax(0,1fr)_17rem]">
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
                  <label className="block">
                    <span className="block text-xs font-semibold uppercase text-muted-foreground">Top category</span>
                    <select
                      value={activeRequestGroup?.category?.id ? String(activeRequestGroup.category.id) : ''}
                      onChange={(event) => setRequestForm((current) => ({ ...current, parentId: event.target.value }))}
                      className="mt-1 h-11 w-full rounded-lg border border-border bg-muted/50 px-3 text-sm font-medium text-foreground outline-none transition focus:border-blue-300 dark:focus:border-blue-500/40 focus:bg-card focus:ring-2 focus:ring-blue-100 dark:focus:ring-blue-500/30"
                    >
                      {requestGroups.map((group) => (
                        <option key={group.category.id} value={group.category.id}>{group.category.name}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="block text-xs font-semibold uppercase text-muted-foreground">Requested level</span>
                    <select
                      value={requestForm.requestedLevel}
                      onChange={(event) => {
                        const nextLevel = event.target.value;
                        const nextRank = levelRank(nextLevel);
                        setRequestForm((current) => ({
                          ...current,
                          requestedLevel: nextLevel,
                          selectedCategoryIds: (current.selectedCategoryIds || []).filter((id) => {
                            const currentLevel = mappingMap[myTechId]?.[id] || '';
                            return !pendingByCategory[id] && nextRank > levelRank(currentLevel);
                          }),
                        }));
                      }}
                      className="mt-1 h-11 w-full rounded-lg border border-border bg-muted/50 px-3 text-sm font-medium text-foreground outline-none transition focus:border-blue-300 dark:focus:border-blue-500/40 focus:bg-card focus:ring-2 focus:ring-blue-100 dark:focus:ring-blue-500/30"
                    >
                      {LEVELS.filter((level) => level.value).map((level) => (
                        <option key={level.value} value={level.value}>{level.short} {level.label}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="rounded-xl border border-border">
                  <div className="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/50 px-3 py-2">
                    <div className="text-sm font-semibold text-foreground">{activeRequestGroup?.category?.name || 'Skills'}</div>
                    <div className="text-xs font-medium text-muted-foreground">{selectedRequestSkills.length} selected</div>
                  </div>
                  <div className="max-h-72 overflow-y-auto p-2">
                    {(activeRequestGroup?.skills || []).map((skill) => {
                      const currentLevel = mappingMap[myTechId]?.[skill.id] || '';
                      const pending = pendingByCategory[skill.id];
                      const disabled = Boolean(pending) || levelRank(requestForm.requestedLevel) <= levelRank(currentLevel);
                      const checked = (requestForm.selectedCategoryIds || []).includes(skill.id);
                      return (
                        <label
                          key={skill.id}
                          className={`flex items-start gap-3 rounded-lg border px-3 py-2 transition ${
                            disabled ? 'border-border/60 bg-muted/50 text-muted-foreground/75' : checked ? 'border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/15 text-foreground' : 'border-transparent hover:border-border hover:bg-muted/50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabled}
                            onChange={(event) => {
                              const id = skill.id;
                              setRequestForm((current) => ({
                                ...current,
                                selectedCategoryIds: event.target.checked
                                  ? Array.from(new Set([...(current.selectedCategoryIds || []), id]))
                                  : (current.selectedCategoryIds || []).filter((selectedId) => selectedId !== id),
                              }));
                            }}
                            className="mt-1 h-4 w-4 rounded border-input text-blue-600 dark:text-blue-300 focus:ring-blue-500 disabled:cursor-not-allowed"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-semibold">{skill.name}</span>
                            <span className="block text-xs text-muted-foreground">
                              {pending
                                ? `Pending ${levelByValue[pending.requestedLevel || '']?.label || pending.requestedLevel}`
                                : `Current: ${levelByValue[currentLevel || '']?.label || 'No experience'}`}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                    {!activeRequestGroup?.skills?.length && (
                      <div className="rounded-lg bg-amber-50 dark:bg-amber-500/15 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
                        No active skills are available to request in this category.
                      </div>
                    )}
                  </div>
                </div>

                <label className="block">
                  <span className="block text-xs font-semibold uppercase text-muted-foreground">Shared note</span>
                  <textarea
                    value={requestForm.note}
                    onChange={(event) => setRequestForm((current) => ({ ...current, note: event.target.value }))}
                    placeholder="Optional context for the whole request bundle"
                    className="mt-1 min-h-[82px] w-full rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm outline-none transition focus:border-blue-300 dark:focus:border-blue-500/40 focus:bg-card focus:ring-2 focus:ring-blue-100 dark:focus:ring-blue-500/30"
                  />
                </label>
              </div>

              <aside className="rounded-xl border border-border bg-muted/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-foreground">Request cart</div>
                  {selectedRequestSkills.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setRequestForm((current) => ({ ...current, selectedCategoryIds: [] }))}
                      className="text-xs font-semibold text-muted-foreground hover:text-foreground"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="mt-3 space-y-2">
                  {selectedRequestSkills.map((skill) => (
                    <div key={skill.id} className="flex items-start justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-foreground">{skill.name}</div>
                        <div className="truncate text-xs text-muted-foreground">{skill.parentName || 'Top-level skill'}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setRequestForm((current) => ({
                          ...current,
                          selectedCategoryIds: (current.selectedCategoryIds || []).filter((selectedId) => selectedId !== skill.id),
                        }))}
                        className="rounded-md p-1 text-muted-foreground/75 hover:bg-muted hover:text-foreground/85"
                        aria-label={`Remove ${skill.name}`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                  {selectedRequestSkills.length === 0 && (
                    <div className="rounded-lg border border-dashed border-input bg-card px-3 py-6 text-center text-sm text-muted-foreground">
                      Select one or more skills to build a request.
                    </div>
                  )}
                </div>
              </aside>
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-border/60 bg-card p-5 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setRequestModalOpen(false)}
                className="rounded-lg border border-border px-4 py-2 text-sm font-semibold text-muted-foreground transition hover:bg-muted/50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingCell !== null || selectedRequestSkills.length === 0}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:-translate-y-0.5 hover:bg-blue-700 disabled:cursor-wait disabled:opacity-60"
              >
                {savingCell !== null ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {selectedRequestSkills.length > 0
                  ? `Send ${selectedRequestSkills.length} request${selectedRequestSkills.length === 1 ? '' : 's'}`
                  : 'Send requests'}
              </button>
            </div>
          </form>
        </div>
      )}

      <header className="sticky top-0 z-30 border-b border-border bg-card/95 shadow-sm backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2">
          <div className="flex min-w-0 items-center gap-3">
            {/* The wordmark's navy lettering vanishes on the dark header — swap
                to the colourful square mark in dark mode. */}
            <img src="/brand/logo-wordmark.png" alt="Ticket Pulse" className="h-14 w-auto dark:hidden" />
            <img src="/brand/logo-mark.png" alt="Ticket Pulse" className="hidden h-9 w-9 object-contain dark:block" />
            <div className="hidden h-8 w-px bg-secondary sm:block" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-foreground">My Competencies</div>
              <div className="truncate text-xs text-muted-foreground">Review your skills and request competency updates.</div>
            </div>
          </div>
          <div className="flex flex-none items-center gap-2">
            {showSummitTab && (
              <button
                type="button"
                onClick={() => setActiveTab((t) => (t === 'summit' ? 'competencies' : 'summit'))}
                className={`inline-flex h-10 items-center gap-2 rounded-lg border px-3 text-sm font-semibold transition ${
                  activeTab === 'summit'
                    ? 'border-input bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted/50'
                }`}
              >
                <Archive className="h-4 w-4" />
                <span className="hidden sm:inline">{activeTab === 'summit' ? 'My Skills' : 'IT Summit'}</span>
              </button>
            )}
            {canAccessDashboard && (
              <a
                href="/dashboard"
                aria-label="Back to Dashboard"
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/15 px-3 text-sm font-semibold text-blue-700 dark:text-blue-200 shadow-sm shadow-blue-100/50 dark:shadow-none transition hover:border-blue-300 dark:hover:border-blue-500/40 hover:bg-blue-100 dark:hover:bg-blue-500/20 hover:text-blue-800 dark:hover:text-blue-200"
              >
                <LayoutDashboard className="h-4 w-4" />
                <span className="hidden sm:inline">Back to Dashboard</span>
                <span className="sm:hidden">Dashboard</span>
              </a>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="flex h-10 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground/85 transition hover:border-red-200 dark:hover:border-red-500/30 hover:bg-red-50 dark:hover:bg-red-500/15 hover:text-red-700 dark:hover:text-red-200"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-4">
        {/* The old My-Competencies tab bar is gone (QA 07-21 #6). Notifications
            has its own page now; the archived IT Summit view is reachable via a
            header pill (below) rather than a redundant nav bar. */}
        {activeTab === 'summit' && showSummitTab && (
          <div className="space-y-4">
            <section className="rounded-xl border border-border bg-card p-2 shadow-sm">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveSummitTab('categories')}
                    className={`inline-flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold transition hover:-translate-y-0.5 ${
                      activeSummitTab === 'categories' ? 'bg-cyan-600 text-white shadow-sm shadow-cyan-100 dark:shadow-none' : 'bg-muted/50 text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    <PlusCircle className="h-4 w-4" />
                    Categories & Skills
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveSummitTab('feedback')}
                    className={`inline-flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold transition hover:-translate-y-0.5 ${
                      activeSummitTab === 'feedback' ? 'bg-slate-950 text-white shadow-sm shadow-slate-200 dark:bg-slate-700 dark:shadow-none' : 'bg-muted/50 text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    <Sparkles className="h-4 w-4" />
                    What Works / Needs Attention
                  </button>
                </div>
                <div className="inline-flex w-fit items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs font-semibold text-muted-foreground">
                  <Archive className="h-4 w-4" />
                  Archived read-only
                </div>
              </div>
            </section>
            <section className="rounded-xl border border-border bg-card/95 px-4 py-3 text-sm text-muted-foreground shadow-sm">
              IT Summit 2026 is archived. Results remain available for reference, but voting, comments, and new submissions are closed.
            </section>
            <ErrorBoundary variant="inline" label="IT Summit results">
              <Suspense
                fallback={(
                  <div className="flex min-h-[30vh] items-center justify-center" role="status" aria-label="Loading IT Summit results">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
                  </div>
                )}
              >
                {activeSummitTab === 'categories' ? (
                  <ItSummitCategoriesPanel />
                ) : (
                  <ItSummitFeedbackPanel mode="participant" readOnly />
                )}
              </Suspense>
            </ErrorBoundary>
          </div>
        )}

        {loading && (!showSummitTab || activeTab === 'competencies') && (
          <div className="flex min-h-[50vh] items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-blue-600 dark:text-blue-300" />
          </div>
        )}

        {!loading && error && activeTab === 'competencies' && (
          <div className="mx-auto max-w-xl rounded-xl border border-amber-200 dark:border-amber-500/30 bg-card p-6 text-center shadow-sm">
            <AlertCircle className="mx-auto mb-3 h-10 w-10 text-amber-500" />
            <h1 className="text-lg font-semibold text-foreground">Technician profile not linked</h1>
            <p className="mt-2 text-sm text-muted-foreground">{error}</p>
            <p className="mt-3 text-xs text-muted-foreground">Signed in as {user?.email}. Ask an admin to confirm your SSO email matches your Ticket Pulse technician record.</p>
          </div>
        )}

        {!loading && data && activeTab === 'competencies' && (
          <div className="space-y-4">
            <section className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
              <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-3">
                    {data.technician.photoUrl ? (
                      <img src={data.technician.photoUrl} alt="" className="h-14 w-14 rounded-full object-cover ring-2 ring-blue-100 dark:ring-blue-500/30" />
                    ) : (
                      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-blue-100 dark:bg-blue-500/20 text-lg font-bold text-blue-700 dark:text-blue-200">
                        {initials(data.technician.name)}
                      </span>
                    )}
                    <div>
                      <h1 className="text-xl font-semibold text-foreground">{data.technician.name}</h1>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                        <span className="flex items-center gap-1"><UserRound className="h-3.5 w-3.5" />{data.technician.email}</span>
                        <span className="flex items-center gap-1"><BriefcaseBusiness className="h-3.5 w-3.5" />{data.technician.workspace?.name}</span>
                      </div>
                    </div>
                  </div>
                  {data.profiles.length > 1 && (
                    <select
                      value={workspaceId}
                      onChange={(event) => fetchData(event.target.value)}
                      className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm font-medium text-foreground/85 outline-none focus:border-blue-300 dark:focus:border-blue-500/40 focus:bg-card"
                    >
                      {data.profiles.map((profile) => (
                        <option key={profile.workspaceId} value={profile.workspaceId}>{profile.workspace.name}</option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-xl border border-border bg-card p-3 shadow-sm">
                  <div className="text-xs font-semibold uppercase text-muted-foreground">My skills</div>
                  <div className="mt-2 text-2xl font-bold text-foreground">{myMappedCount}</div>
                </div>
                <div className="rounded-xl border border-border bg-card p-3 shadow-sm">
                  <div className="text-xs font-semibold uppercase text-muted-foreground">Pending</div>
                  <div className="mt-2 text-2xl font-bold text-amber-600 dark:text-amber-300">{pendingCount}</div>
                </div>
                <div className="rounded-xl border border-border bg-card p-3 shadow-sm">
                  <div className="text-xs font-semibold uppercase text-muted-foreground">Team</div>
                  <div className="mt-2 text-2xl font-bold text-foreground">{data.technicians.length}</div>
                </div>
              </div>
            </section>

            <>
              <section className="rounded-xl border border-border bg-card p-3 shadow-sm">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="relative min-w-0 flex-1">
                    <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground/75" />
                    <input
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="Search categories and subcategories"
                      className="h-10 w-full rounded-lg border border-border bg-muted/50 pl-9 pr-3 text-sm outline-none transition focus:border-blue-300 dark:focus:border-blue-500/40 focus:bg-card focus:ring-2 focus:ring-blue-100 dark:focus:ring-blue-500/30"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => openRequestModal()}
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white shadow-sm shadow-blue-100 dark:shadow-none transition hover:-translate-y-0.5 hover:bg-blue-700"
                  >
                    <PlusCircle className="h-4 w-4" />
                  Request skill
                  </button>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {LEVELS.map((level) => (
                      <span key={level.value || 'none'} className={`rounded-md border px-2 py-1 font-semibold ${level.className}`}>
                        {level.short} {level.label}
                      </span>
                    ))}
                  </div>
                </div>
                <textarea
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="Optional note for direct cell changes"
                  className="mt-3 min-h-[48px] w-full rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm outline-none transition focus:border-blue-300 dark:focus:border-blue-500/40 focus:bg-card focus:ring-2 focus:ring-blue-100 dark:focus:ring-blue-500/30"
                />
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-blue-50 dark:bg-blue-500/15 px-3 py-2 text-sm text-blue-800 dark:text-blue-200">
                  <Sparkles className="h-4 w-4" />
                Additions and level increases are sent for admin approval. Decreases save immediately. Active skills cannot be removed here; downgrade to Basic if needed.
                </div>
              </section>

              <section className="rounded-xl border border-border bg-card shadow-sm">
                <div className="flex flex-col gap-3 border-b border-border/60 bg-card/95 px-3 py-3 backdrop-blur sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Skill matrix</div>
                    <div className="mt-1 max-w-xl truncate text-sm font-medium text-foreground">
                      {myTechId ? `You pinned + ${teammateCount} teammate${teammateCount === 1 ? '' : 's'}` : `${orderedTechnicians.length} team columns`}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="hidden h-1.5 w-28 overflow-hidden rounded-full bg-muted sm:block">
                      <div
                        className="h-full rounded-full bg-blue-500 transition-all duration-200"
                        style={{ width: matrixMaxScrollLeft > 0 ? `${Math.max(8, matrixScrollPercent)}%` : '100%' }}
                      />
                    </div>
                    <div className="inline-flex rounded-xl border border-border bg-muted/50 p-1 shadow-sm">
                      <button
                        type="button"
                        onClick={() => scrollMatrixBy(-1)}
                        disabled={!canScrollMatrixLeft}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-card hover:text-blue-700 dark:hover:text-blue-200 hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-35"
                        aria-label="Scroll skills matrix left"
                        title="Scroll left"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => scrollMatrixBy(1)}
                        disabled={!canScrollMatrixRight}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-card hover:text-blue-700 dark:hover:text-blue-200 hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-35"
                        aria-label="Scroll skills matrix right"
                        title="Scroll right"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
                <div
                  ref={matrixScrollRef}
                  onScroll={handleMatrixScroll}
                  className="overflow-x-auto [scrollbar-gutter:stable]"
                >
                  <table className="min-w-full border-collapse text-sm">
                    <thead className="bg-muted/50">
                      <tr>
                        <th
                          className="sticky left-0 z-40 bg-muted/50 px-3 py-3 text-left text-xs font-semibold uppercase text-muted-foreground shadow-[1px_0_0_hsl(var(--border))]"
                          style={{ width: MATRIX_CATEGORY_COL_WIDTH, minWidth: MATRIX_CATEGORY_COL_WIDTH }}
                        >
                          Category / subcategory
                        </th>
                        {orderedTechnicians.map((tech) => {
                          const isMe = tech.id === myTechId;
                          return (
                            <th
                              key={tech.id}
                              className={`px-2 py-2 text-center ${isMe ? 'sticky z-30 border-x border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/15 shadow-[0_0_0_1px_rgba(59,130,246,0.16),0_8px_20px_rgba(37,99,235,0.08)]' : ''}`}
                              style={{
                                width: MATRIX_TECH_COL_WIDTH,
                                minWidth: MATRIX_TECH_COL_WIDTH,
                                ...(isMe ? { left: MATRIX_CATEGORY_COL_WIDTH } : {}),
                              }}
                            >
                              <div className="flex flex-col items-center gap-1">
                                {tech.photoUrl ? (
                                  <img src={tech.photoUrl} alt="" className={`h-8 w-8 rounded-full object-cover ${isMe ? 'ring-2 ring-blue-500 ring-offset-2 ring-offset-blue-50 dark:ring-offset-slate-900' : ''}`} />
                                ) : (
                                  <span className={`flex h-8 w-8 items-center justify-center rounded-full text-[10px] font-bold ${isMe ? 'bg-blue-600 text-white ring-2 ring-blue-200 dark:ring-blue-500/30' : 'bg-secondary text-muted-foreground'}`}>
                                    {initials(tech.name)}
                                  </span>
                                )}
                                <span className={`max-w-[64px] truncate text-[10px] font-semibold ${isMe ? 'text-blue-700 dark:text-blue-200' : 'text-muted-foreground'}`}>
                                  {isMe ? 'You' : tech.name.split(' ')[0]}
                                </span>
                              </div>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {categories.map((category) => {
                        const pending = pendingByCategory[category.id];
                        const isHighlighted = highlightCategoryId === category.id;
                        return (
                          <tr key={category.id} className={`border-t border-border/60 transition-colors duration-300 ${isHighlighted ? 'animate-[pulseOnce_1.8s_ease-out]' : ''} ${category.depth === 0 ? 'bg-muted/35' : 'hover:bg-muted/50'}`}>
                            <td
                              className={`sticky left-0 z-30 px-3 py-2 shadow-[1px_0_0_hsl(var(--border))] transition-colors duration-300 ${isHighlighted ? 'bg-blue-50 dark:bg-blue-500/15' : category.depth === 0 ? 'bg-muted/50' : 'bg-card'} ${category.depth === 0 ? 'font-semibold text-foreground' : 'text-foreground/85'}`}
                              style={{ width: MATRIX_CATEGORY_COL_WIDTH, minWidth: MATRIX_CATEGORY_COL_WIDTH }}
                            >
                              <div className="flex items-center gap-2">
                                {category.depth === 1 && <span className="ml-3 h-px w-4 bg-muted-foreground/40" />}
                                <span>{category.name}</span>
                                {category.depth === 1 && <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">sub</span>}
                                {pending && <span className="rounded bg-amber-100 dark:bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-200">pending</span>}
                              </div>
                            </td>
                            {orderedTechnicians.map((tech) => {
                              const isMe = tech.id === myTechId;
                              const level = mappingMap[tech.id]?.[category.id] || '';
                              const levelInfo = levelByValue[level] || levelByValue[''];
                              const myCellTone = isHighlighted ? 'bg-blue-100/95 dark:bg-blue-500/15' : category.depth === 0 ? 'bg-blue-50/95 dark:bg-blue-500/10' : 'bg-blue-50/75 dark:bg-blue-500/10';
                              return (
                                <td
                                  key={tech.id}
                                  className={`px-1 py-1 text-center transition-colors duration-300 ${isMe ? `sticky z-20 border-x border-blue-100 dark:border-blue-500/20 shadow-[0_0_0_1px_rgba(59,130,246,0.12)] ${myCellTone}` : ''}`}
                                  style={{
                                    width: MATRIX_TECH_COL_WIDTH,
                                    minWidth: MATRIX_TECH_COL_WIDTH,
                                    ...(isMe ? { left: MATRIX_CATEGORY_COL_WIDTH } : {}),
                                  }}
                                >
                                  {isMe ? (
                                    <select
                                      value={pending?.requestedLevel ?? level}
                                      disabled={savingCell === category.id}
                                      onChange={(event) => handleChange(category, event.target.value)}
                                      className={`h-8 w-16 rounded-lg border text-center text-xs font-bold outline-none transition duration-200 hover:-translate-y-0.5 hover:shadow-sm focus:ring-2 focus:ring-blue-100 dark:focus:ring-blue-500/30 ${pending ? 'border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200 ring-1 ring-amber-100 dark:ring-amber-500/30' : levelInfo.className}`}
                                      title={pending ? `Pending: ${formatRequest(pending)}` : `${category.name}: ${levelInfo.label}`}
                                    >
                                      {LEVELS.map((option) => (
                                        <option
                                          key={option.value || 'none'}
                                          value={option.value}
                                          disabled={Boolean(level) && !option.value}
                                        >
                                          {option.short}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <span className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border text-xs font-bold ${levelInfo.className}`}>
                                      {levelInfo.short}
                                    </span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                      {categories.length === 0 && (
                        <tr>
                          <td colSpan={orderedTechnicians.length + 1} className="px-4 py-10 text-center text-sm text-muted-foreground/75">
                          No matching categories.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="grid gap-3 lg:grid-cols-2">
                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground"><Clock3 className="h-4 w-4 text-amber-500" /> Pending Requests</h2>
                  <div className="mt-3 space-y-2">
                    {(data.requests || []).filter((request) => request.status === 'pending').map((request) => (
                      <div key={request.id} className="flex items-start justify-between gap-3 rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 px-3 py-2 text-sm transition hover:border-amber-300 dark:hover:border-amber-500/40 hover:shadow-sm">
                        <div className="min-w-0">
                          <div className="font-semibold text-foreground">{request.competencyCategory?.name}</div>
                          <div className="text-xs text-amber-800 dark:text-amber-200">{formatRequest(request)}</div>
                          {request.note && <div className="mt-1 text-xs text-muted-foreground">{request.note}</div>}
                        </div>
                        <button
                          type="button"
                          onClick={() => cancelRequest(request)}
                          disabled={cancellingRequestId === request.id}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-200 dark:border-amber-500/30 bg-card px-2.5 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-200 transition hover:-translate-y-0.5 hover:border-amber-300 dark:hover:border-amber-500/40 hover:bg-amber-100 dark:hover:bg-amber-500/20 disabled:cursor-wait disabled:opacity-60"
                          title="Cancel this pending request"
                        >
                          {cancellingRequestId === request.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
                        Cancel
                        </button>
                      </div>
                    ))}
                    {pendingCount === 0 && <p className="text-sm text-muted-foreground">No pending changes.</p>}
                  </div>
                </div>

                <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground"><ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-300" /> Recent History</h2>
                  <div className="mt-3 space-y-2">
                    {(data.requests || []).filter((request) => request.status !== 'pending').slice(0, 8).map((request) => (
                      <div key={request.id} className="flex items-start gap-2 rounded-lg border border-border px-3 py-2 text-sm">
                        {request.status === 'rejected'
                          ? <XCircle className="mt-0.5 h-4 w-4 text-red-500" />
                          : request.status === 'cancelled'
                            ? <Undo2 className="mt-0.5 h-4 w-4 text-amber-500" />
                            : <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-600 dark:text-emerald-300" />}
                        <div>
                          <div className="font-semibold text-foreground">{request.competencyCategory?.name}</div>
                          <div className="text-xs text-muted-foreground">{request.status.replace('_', ' ')} - {formatRequest(request)}</div>
                        </div>
                      </div>
                    ))}
                    {!(data.requests || []).some((request) => request.status !== 'pending') && <p className="text-sm text-muted-foreground">No history yet.</p>}
                  </div>
                </div>
              </section>
            </>
          </div>
        )}
      </main>
    </div>
  );
}
