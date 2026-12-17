/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// QA 11-16: Forward carries files (#2) and the note's links (#1b); the
// composer refuses files past the cap out loud instead of dropping them (#3).

const NATIVE = {
  id: 501,
  subject: 'Laptop will not boot',
  description: '<p>Screen stays black</p>',
  descriptionText: 'Screen stays black',
  status: 'Open',
  priority: 2,
  ticketType: 'Incident',
  createdAt: '2026-08-28T10:00:00Z',
  updatedAt: '2026-08-28T10:05:00Z',
  lastActivityAt: '2026-08-28T10:05:00Z',
  requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  assignedTech: null,
  internalCategory: null,
  internalSubcategory: null,
  toEmails: [],
  ccEmails: [],
  replyCcEmails: [],
  fwdEmails: [],
  tags: [],
  activities: [],
  approvals: [],
  attachments: [],
  mergedInto: null,
  stateChip: null,
  thread: [],
  origin: 'ticketpulse',
  freshserviceTicketId: null,
  nativeNumber: 1042,
  displayRef: 'TP-1042',
  replySubjectDefault: 'Re: Laptop will not boot [TP-1042]',
};
const META = {
  nativeTicketingEnabled: true,
  forwardAvailable: true,
  technicians: [],
  categoryTree: [],
  categoryGroupLinks: [],
  groups: [],
  tags: [],
  approvalCategories: [],
  statuses: [],
  actor: { kind: 'admin', email: 'qa@example.com', workspaceRole: 'admin', technicianId: null },
};

const pending = () => new Promise(() => {});
const apiOverrides = {
  get: vi.fn(() => Promise.resolve({ data: NATIVE })),
  meta: vi.fn(() => Promise.resolve({ data: META })),
  reply: vi.fn(() => Promise.resolve({ data: { entry: { id: 1 }, email: { sent: true } } })),
  note: vi.fn(() => Promise.resolve({ data: { entry: { id: 2 } } })),
  forward: vi.fn(() => Promise.resolve({ data: { entry: { id: 3 }, to: ['ops@example.com'] } })),
  listTemplates: vi.fn(() => Promise.resolve({ data: [] })),
};
const prefs = { get: vi.fn(() => Promise.resolve({ data: { value: null } })), set: vi.fn(() => Promise.resolve({ data: {} })) };

vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy({}, { get: (_t, prop) => apiOverrides[prop] || pending }),
  assignmentAPI: new Proxy({}, { get: () => pending }),
  agentAPI: new Proxy({}, { get: () => pending }),
  uiPreferencesAPI: { get: (...a) => prefs.get(...a), set: (...a) => prefs.set(...a) },
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspaceId: 1, currentWorkspace: { id: 1, name: 'IT' }, availableWorkspaces: [] }),
}));
vi.mock('../components/nav/navDestinations', () => ({
  useWorkspaceRole: () => ({ role: 'admin', canManage: true, canReview: true }),
  NAV_DESTINATIONS: [],
}));
vi.mock('../hooks/useSSE', () => ({ useSSE: vi.fn() }));
vi.mock('../hooks/useTicketPresence', () => ({ useTicketPresence: () => ({ viewers: [], onPresence: vi.fn() }) }));
vi.mock('../hooks/useTicketTypes', () => ({ useTicketTypes: () => ({ activeTypes: [], types: [], typeByName: () => null }) }));
vi.mock('../components/AppHeader', () => ({ default: () => <div>AppHeader</div> }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../components/tickets/ThreadSummaryCard', () => ({ default: () => null }));
vi.mock('../components/tickets/ProposedReplyCard', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketFamilyCard', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketAiTab', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketTasksTab', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketTagEditor', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketOpsCards', () => ({ CustomFieldsCard: () => null, MacroMenu: () => null, TicketLinksCard: () => null }));
vi.mock('../components/tickets/AssigneePicker', () => ({ default: () => null }));
vi.mock('../components/tickets/DueDateEditor', () => ({ default: () => null }));
vi.mock('../components/tickets/MobileAssignSheet', () => ({ default: () => null }));
vi.mock('../components/tickets/AiAssignModal', () => ({ default: () => null }));
vi.mock('../components/tickets/FsSyncConfirm', () => ({ default: () => null }));
vi.mock('../components/tickets/RequestApprovalModal', () => ({ default: () => null }));
vi.mock('../components/tickets/MergeTicketsModal', () => ({ default: () => null }));
vi.mock('../components/tickets/AttachmentPreviewModal', () => ({ default: () => null }));
// The markup editor stand-in: "Save markup" hands back an edited picture.
vi.mock('../components/tickets/ImageMarkupModal', () => ({
  default: ({ file, onSave }) => (
    <button type="button" data-testid="markup-save" data-file={file?.name} onClick={() => onSave(new File(['annotated-bytes'], 'whatever.png', { type: 'image/png' }))}>Save markup</button>
  ),
}));
vi.mock('../components/tickets/ApprovalTimeline', () => ({ default: () => null }));
vi.mock('../components/tickets/StagedFileChip', () => ({ default: ({ file }) => <li data-testid="staged-file">{file.name}</li> }));
vi.mock('../components/tickets/ComposerSignatureStrip', () => ({ default: () => null }));
// The forward recipients row: one input that adds what is typed.
vi.mock('../components/tickets/CcChips', () => ({
  default: ({ label, onChange }) => (
    <input aria-label={label || 'Cc'} onChange={(e) => onChange?.(e.target.value ? [e.target.value] : [])} />
  ),
}));
// The editor stand-in: what is typed is the HTML (so a link can be typed), and
// it hands its paste hook to the test.
const editor = { onImagePaste: null, pictureSrc: null, pictureVersion: 0, onAnnotatePicture: null };
vi.mock('../components/tickets/RichTextEditor', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    default: forwardRef(({ ariaLabel, onChange, onImagePaste, pictureSrc, pictureVersion, onAnnotatePicture }, ref) => {
      editor.onImagePaste = onImagePaste;
      editor.pictureSrc = pictureSrc;
      editor.pictureVersion = pictureVersion;
      editor.onAnnotatePicture = onAnnotatePicture;
      useImperativeHandle(ref, () => ({ focus: () => {}, insertHtml: () => {}, insertText: () => {} }));
      return (
        <textarea
          aria-label={ariaLabel || 'editor'}
          onChange={(e) => onChange?.({ html: `<p>${e.target.value}</p>`, text: e.target.value.replace(/<[^>]+>/g, '') })}
        />
      );
    }),
    isRichContent: (html) => /<(a|b|strong|ul|ol|img)\b/i.test(String(html || '')),
    htmlToPlainText: (h) => String(h || '').replace(/<[^>]+>/g, ''),
  };
});

// The server draft: the test can hand the page a draft "from another computer".
const serverDraft = { onAdopt: null };
vi.mock('../hooks/useServerDraft', () => ({
  useServerDraft: (opts) => { serverDraft.onAdopt = opts.onAdopt; },
  forgetServerDraft: () => {},
}));

import TicketDetail from './TicketDetail';
import { _setPictureBackend, memoryBackend } from '../utils/pastedPictures';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/tickets/501']}>
      <Routes>
        <Route path="/tickets/:id" element={<TicketDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}

const ready = () => screen.findByRole('region', { name: 'Ticket description' });
const composer = () => document.querySelector('[aria-label="Reply composer"]');
const dropFiles = (files) => fireEvent.drop(composer(), { dataTransfer: { types: ['Files'], files } });
const png = (name) => new File([name], name, { type: 'image/png' });

describe('Ticket composer — Forward and files (QA 11-16)', () => {
  beforeEach(() => {
    localStorage.clear();
    for (const fn of [apiOverrides.reply, apiOverrides.note, apiOverrides.forward]) fn.mockClear();
  });
  afterEach(cleanup);

  test('Forward has the Attach control, and the files and the note\'s link go with the forward', async () => {
    renderPage();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: /^Forward$/ }));
    expect(screen.getByRole('button', { name: 'Attach' })).toBeInTheDocument();
    expect(screen.getByText(/Sends your note, any files you attach/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Forward recipients'), { target: { value: 'ops@example.com' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Forward note' }), {
      target: { value: 'See <a href="https://forms.example.com/item/7">this form</a>' },
    });
    dropFiles([png('quote.png')]);
    await screen.findByText('quote.png');

    fireEvent.click(screen.getByRole('button', { name: 'Forward thread' }));
    await waitFor(() => expect(apiOverrides.forward).toHaveBeenCalledTimes(1));
    const [id, payload] = apiOverrides.forward.mock.calls[0];
    expect(id).toBe(501);
    expect(payload.to).toEqual(['ops@example.com']);
    expect(payload.noteHtml).toContain('<a href="https://forms.example.com/item/7">this form</a>');
    expect(payload.files.map((f) => f.name)).toEqual(['quote.png']);
    // Sent: the staged files are cleared.
    await waitFor(() => expect(screen.queryByText('quote.png')).not.toBeInTheDocument());
  });

  test('more files than a message can carry: the extra ones are refused out loud, not dropped silently', async () => {
    renderPage();
    await ready();
    dropFiles(Array.from({ length: 22 }, (_, i) => png(`shot-${i + 1}.png`)));
    await waitFor(() => expect(screen.getAllByTestId('staged-file')).toHaveLength(20));
    expect(screen.getByText(/A message can carry up to 20 files\. 2 files were not added\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Attach' })).toBeDisabled();
  });

  test('a pasted picture past the cap gets no "[Image: …]" in the text', async () => {
    renderPage();
    await ready();
    dropFiles(Array.from({ length: 19 }, (_, i) => png(`shot-${i + 1}.png`)));
    await waitFor(() => expect(screen.getAllByTestId('staged-file')).toHaveLength(19));
    // Two screenshots in one paste: the first fits, the second does not.
    let first;
    let second;
    act(() => {
      first = editor.onImagePaste(new Blob(['a'], { type: 'image/png' }));
      second = editor.onImagePaste(new Blob(['b'], { type: 'image/png' }));
    });
    expect(first).toBe('pasted-image-1.png');
    expect(second).toBeNull();
    // QA 12-14 #1: the pasted one is an inline picture, not a chip.
    expect(screen.getAllByTestId('staged-file')).toHaveLength(19);
  });

  test('a file the server could not store is named in a red notice', async () => {
    apiOverrides.note.mockImplementationOnce(() => Promise.resolve({
      data: { entry: { id: 2 }, attachmentsFailed: [{ fileName: 'pasted-image-6.png', reason: 'A ticket can hold at most 20 attachments' }] },
    }));
    renderPage();
    await ready();
    fireEvent.change(screen.getByRole('textbox', { name: 'Internal note body' }), { target: { value: 'Screens attached.' } });
    dropFiles([png('pasted-image-6.png')]);
    await screen.findByText('pasted-image-6.png');
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(apiOverrides.note).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Note added\. One file was not stored: pasted-image-6\.png\./)).toBeInTheDocument();
  });
});

// QA 12-14 #1: a pasted screenshot became an attachment that stayed even after
// the picture was deleted from the message.
describe('Ticket composer — pasted pictures are inline only (QA 12-14 #1)', () => {
  let pictureDb;
  beforeEach(() => {
    pictureDb = memoryBackend();
    _setPictureBackend(pictureDb);
    localStorage.clear();
    sessionStorage.setItem('tp_draft_session', 's1');
    for (const fn of [apiOverrides.reply, apiOverrides.note, apiOverrides.forward]) fn.mockClear();
  });
  afterEach(cleanup);

  const paste = () => {
    let name;
    act(() => { name = editor.onImagePaste(new Blob(['shot'], { type: 'image/png' })); });
    return name;
  };
  const write = (label, value) => fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } });

  test('no chip; the picture goes with the note while it is in the text', async () => {
    renderPage();
    await ready();
    expect(paste()).toBe('pasted-image-1.png');
    write('Internal note body', 'See the error: <i>[Image: pasted-image-1.png]</i>');
    expect(screen.queryByTestId('staged-file')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Files to attach' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(apiOverrides.note).toHaveBeenCalledTimes(1));
    expect(apiOverrides.note.mock.calls[0][1].files.map((f) => f.name)).toEqual(['pasted-image-1.png']);
  });

  test('a picture taken out of the text is not sent; attached files still are', async () => {
    renderPage();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: /reply\s?to requester/i }));
    paste();
    paste();
    write('Reply body', 'Only the second one matters <i>[Image: pasted-image-2.png]</i>');
    dropFiles([png('event-log.png')]);
    await screen.findByText('event-log.png');
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(apiOverrides.reply).toHaveBeenCalledTimes(1));
    expect(apiOverrides.reply.mock.calls[0][1].files.map((f) => f.name)).toEqual(['event-log.png', 'pasted-image-2.png']);
  });

  // Review round 1: the draft's pictures live in IndexedDB (an in-memory stand-in here).
  test('a stashed draft keeps its pasted pictures: they come back and are sent', async () => {
    renderPage();
    await ready();
    paste();
    write('Internal note body', 'Draft with a shot <i>[Image: pasted-image-1.png]</i>');
    await waitFor(() => expect([...pictureDb.records.keys()]).toEqual(['501::s1::pasted-image-1.png']), { timeout: 3000 });
    // Never in localStorage any more.
    expect(Object.keys(localStorage).some((k) => k.includes('pictures'))).toBe(false);
    cleanup();

    renderPage();
    await ready();
    // The picture comes back (async) and the editor is told to refresh its previews.
    await waitFor(() => expect(editor.pictureVersion).toBeGreaterThan(0));
    expect(typeof editor.pictureSrc).toBe('function');
    expect(screen.queryByTestId('lost-pictures')).not.toBeInTheDocument();
    // The next paste does not reuse the restored picture's name.
    expect(paste()).toBe('pasted-image-2.png');
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(apiOverrides.note).toHaveBeenCalledTimes(1));
    const files = apiOverrides.note.mock.calls[0][1].files;
    expect(files.map((f) => f.name)).toEqual(['pasted-image-1.png']);
    expect(files[0].type).toBe('image/png');
    // Sent: the kept pictures are gone with the draft.
    await waitFor(() => expect(pictureDb.records.size).toBe(0));
  });

  test('a restored draft whose picture is gone says so, and the lost name is not reused', async () => {
    localStorage.setItem('tp_ticket_draft_501', JSON.stringify({ body: '<p>Broken screen <i>[Image: pasted-image-4.png]</i></p>', cc: [], mode: 'note', savedAt: Date.now() }));
    renderPage();
    await ready();
    expect(await screen.findByTestId('lost-pictures')).toHaveTextContent(/A picture in this draft is not available any more\. Paste it again/);
    expect(paste()).toBe('pasted-image-5.png');
  });

  // Review round 2.
  test('"[Image: …]" typed into a fresh message is not a lost picture: no hint', async () => {
    renderPage();
    await ready();
    write('Internal note body', 'The log said [Image: pasted-image-3.png] literally');
    await new Promise((r) => { setTimeout(r, 100); });
    expect(screen.queryByTestId('lost-pictures')).not.toBeInTheDocument();
  });

  test('a draft picked up from another computer: its names are not reused, pictures it does not name go', async () => {
    renderPage();
    await ready();
    paste(); // pasted-image-1 here
    act(() => { serverDraft.onAdopt({ body: '<p>From the laptop <i>[Image: pasted-image-6.png]</i></p>', cc: [], mode: 'note' }); });
    // Its picture was pasted on the other computer: this browser does not have it.
    expect(await screen.findByTestId('lost-pictures')).toBeInTheDocument();
    expect(paste()).toBe('pasted-image-7.png');
    write('Internal note body', 'From the laptop <i>[Image: pasted-image-6.png]</i> and <i>[Image: pasted-image-1.png]</i>');
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(apiOverrides.note).toHaveBeenCalledTimes(1));
    // pasted-image-1 (held before the adopt) was dropped: the adopted draft does not name it.
    expect(apiOverrides.note.mock.calls[0][1].files.map((f) => f.name)).toEqual([]);
  });

  test('storage full: the text draft says so once, quietly; the pictures are still kept', async () => {
    const realSetItem = Storage.prototype.setItem;
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function blocked(key, value) {
      if (String(key).startsWith('tp_ticket_draft_')) {
        const err = new Error('The quota has been exceeded.');
        err.name = 'QuotaExceededError';
        throw err;
      }
      return realSetItem.call(this, key, value);
    });
    try {
      renderPage();
      await ready();
      paste();
      write('Internal note body', 'One <i>[Image: pasted-image-1.png]</i>');
      expect(await screen.findByText(/could not keep a copy of your draft \(its storage is full\)/, {}, { timeout: 3000 })).toBeInTheDocument();
      write('Internal note body', 'One more word <i>[Image: pasted-image-1.png]</i>');
      await new Promise((r) => { setTimeout(r, 600); });
      expect(screen.getAllByText(/could not keep a copy of your draft/)).toHaveLength(1);
      await waitFor(() => expect([...pictureDb.records.keys()]).toEqual(['501::s1::pasted-image-1.png']));
    } finally {
      setItem.mockRestore();
    }
  });

  test('Annotate replaces the pasted picture under the same name, and the editor is told', async () => {
    renderPage();
    await ready();
    paste();
    write('Internal note body', 'Here <i>[Image: pasted-image-1.png]</i>');
    const before = editor.pictureVersion;
    act(() => { editor.onAnnotatePicture('pasted-image-1.png'); });
    const save = await screen.findByTestId('markup-save');
    expect(save).toHaveAttribute('data-file', 'pasted-image-1.png');
    fireEvent.click(save);
    await waitFor(() => expect(editor.pictureVersion).toBeGreaterThan(before));
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(apiOverrides.note).toHaveBeenCalledTimes(1));
    const [sent] = apiOverrides.note.mock.calls[0][1].files;
    expect(sent.name).toBe('pasted-image-1.png');
    expect(await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsText(sent); })).toBe('annotated-bytes');
  });
});
