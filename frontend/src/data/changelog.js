export const APP_VERSION = '4.5.05-preview';

export const changelog = [
  {
    version: '4.5.05-preview',
    date: 'December 29, 2026',
    entries: [
      { type: 'new', html: '<strong>Make FreshService members local</strong> &mdash; once FreshService is off for a team, Settings &rarr; Members offers to turn its members into Ticket Pulse&rsquo;s own. Tickets, sign-in and access stay as they are, and names, locations and time zones can then be edited there.' },
      { type: 'fixed', html: '<strong>Assigning old FreshService tickets</strong> &mdash; when a whole team is local, everyone can be picked on its imported tickets again, and the &ldquo;Local&rdquo; tag no longer sits beside every name.' },
    ],
  },
  {
    version: '4.5.04-preview',
    date: 'December 28, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Holidays that fall on a weekend</strong> &mdash; the next working day is now a holiday too, for every team: tickets wait for the next working day, after-hours messages go out and business-hours due dates skip it. The days appear as &ldquo;(observed)&rdquo; in Settings &rarr; Business Hours &amp; Holidays.' },
      { type: 'improved', html: '<strong>Turn a holiday off</strong> &mdash; if your company works on a Canadian holiday, turn it off in the same list. It stays off; a deleted one used to come back.' },
    ],
  },
  {
    version: '4.5.03-preview',
    date: 'December 26, 2026',
    entries: [
      { type: 'improved', html: '<strong>Newer OpenAI model</strong> &mdash; GPT-6.2 Sol takes over from GPT-6.1 Sol wherever that one was used, at the same price. Which AI handles which job has not changed.' },
    ],
  },
  {
    version: '4.5.02-preview',
    date: 'December 26, 2026',
    entries: [
      { type: 'improved', html: '<strong>Newer AI models</strong> &mdash; Claude Sonnet 5.6 and Opus 5.6 are now the default Claude models for assignment, e-mail drafts, Auto-help, reviews and attachment names. The earlier ones stay available in the AI settings.' },
      { type: 'fixed', html: '<strong>AI cost report</strong> &mdash; Opus was priced far above its real rate, and cached text on Sonnet 5.5 at twice its rate. Past costs now show lower.' },
    ],
  },
  {
    version: '4.5.01-preview',
    date: 'December 24, 2026',
    entries: [
      { type: 'improved', html: '<strong>Urgent tickets no longer go in circles</strong> &mdash; the Urgent rule never gives a ticket back to someone who handed it back. When a person passes an urgent ticket on, it stays with the agent they chose: the team is reminded, but the ticket is not moved.' },
      { type: 'fixed', html: '<strong>The Urgent rule respects your choice</strong> &mdash; giving a ticket by hand to the agent the AI had picked earlier now counts as your assignment, so the rule tells the team instead of moving it.' },
    ],
  },
  {
    version: '4.5.00-preview',
    date: 'December 23, 2026',
    entries: [
      { type: 'new', html: '<strong>Santa drops in on your tickets</strong> &mdash; every few minutes, with something to say. Click him and see. He stays away while you type or have a window open, and &ldquo;Shoo&rdquo; sends him home for the rest of the day.' },
      { type: 'improved', html: '<strong>Brighter holiday colours</strong> &mdash; the side menu, top bar and ticket header are now red and green for Christmas, with new colours for each of the days that follow.' },
    ],
  },
  {
    version: '4.4.99-preview',
    date: 'December 23, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The dashboard opens on the current day, week or month</strong> &mdash; it used to remember the last one you looked at for good, so it could open on a week from last month. It still remembers during the same day.' },
      { type: 'improved', html: '<strong>Holiday look, tidied</strong> &mdash; wide mountain scenes across the dashboard, proper snow on the edges, and solid agent rows so names and numbers are easy to read.' },
    ],
  },
  {
    version: '4.4.98-preview',
    date: 'December 23, 2026',
    entries: [
      { type: 'new', html: '<strong>Ticket Pulse is dressed for the holidays</strong> &mdash; Christmas now, then Boxing Day, the days in between, New Year&rsquo;s Eve and New Year&rsquo;s Day, each with its own look. Close a ticket and see what happens. Everyone gets light cards in a dark frame until 5 January; your own light or dark choice is kept and comes back then. Status, priority and overdue colours have not changed. From 28 December you can turn it off in the menu under your name.' },
      { type: 'improved', html: '<strong>Open tabs keep up with new versions</strong> &mdash; a tab left in the background or untouched for a while now refreshes itself when a new version is out. It never does so while you are typing, while a window is open, or on pages you fill in.' },
    ],
  },
  {
    version: '4.4.97-preview',
    date: 'December 23, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approvers hear when a request is cancelled</strong> &mdash; everyone who was e-mailed about it and had not decided yet gets one short message, so nobody opens the old e-mail to approve something that is gone.' },
    ],
  },
  {
    version: '4.4.96-preview',
    date: 'December 22, 2026',
    entries: [
      { type: 'improved', html: '<strong>A tidier Hardware step when you request an approval</strong> &mdash; the request, the person and their old laptop sit together in one short panel. Reserve from Assetron is the highlighted choice; Manual entry warns that it is only for hardware Assetron does not have.' },
    ],
  },
  {
    version: '4.4.95-preview',
    date: 'December 22, 2026',
    entries: [
      { type: 'improved', html: '<strong>Cancelling an approval request asks first</strong> &mdash; a popup says who the request was waiting on and which laptop is released, with &ldquo;Keep it&rdquo; preselected. After you confirm, a message says the request was cancelled. Cancelling also works again on a request that was forwarded or moved up a tier.' },
    ],
  },
  {
    version: '4.4.94-preview',
    date: 'December 22, 2026',
    entries: [
      { type: 'improved', html: '<strong>Old laptop, always asked</strong> &mdash; a request for a new laptop now always shows the old one: which laptop comes back, that none was found, or that Assetron is not sharing it. When laptops are found, tick one or choose &ldquo;Nothing comes back&rdquo; to go on. The last step repeats the answer before you send.' },
    ],
  },
  {
    version: '4.4.93-preview',
    date: 'December 22, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Laptop returns that start by themselves</strong> &mdash; when Ticket Pulse starts an offboarding return without an agent, it now signs the request with its own address, which Assetron requires. Returns are still hidden until Assetron switches them on.' },
      { type: 'fixed', html: '<strong>Wrong person on a laptop return</strong> &mdash; after every laptop on the return is cancelled, the ticket can still be moved to the right person, and an upgrade return can take a cancelled laptop back.' },
      { type: 'changed', html: '<strong>API: a category you send is kept</strong> &mdash; a ticket created through the API with a category keeps it; the AI only picks who gets it. Leave the category out and the AI chooses one, as before.' },
    ],
  },
  {
    version: '4.4.92-preview',
    date: 'December 22, 2026',
    entries: [
      { type: 'new', html: '<strong>Ready for laptop returns with Assetron</strong> &mdash; nothing changes on your tickets until Assetron switches returns on. From then, a new-laptop approval can say which old laptop comes back, and once it is approved a &ldquo;Return old laptop&rdquo; ticket opens, due in 14 days. A departure&rsquo;s laptop ticket lists what to collect. Closing either one asks what happened to each laptop (spare, retired or not coming back) and records it in Assetron.' },
    ],
  },
  {
    version: '4.4.91-preview',
    date: 'December 22, 2026',
    entries: [
      { type: 'improved', html: '<strong>A new hire&rsquo;s laptop starts with the new hire&rsquo;s name</strong> &mdash; when HR&rsquo;s notice opened the ticket, the approval form reads the person off the ticket, finds them in the company directory and fills them in as the owner, saying where the name came from. You can still change it.' },
      { type: 'new', html: '<strong>It asks when it isn&rsquo;t sure</strong> &mdash; two people with the same name, no account yet, or a ticket from HR or a shared mailbox turns the owner line amber, shows the name it read and any likely people, and opens the search. A laptop can&rsquo;t be reserved for an HR address, a shared mailbox or an automated sender.' },
      { type: 'fixed', html: '<strong>Approvals name the person the hardware is for</strong> &mdash; the Teams card, the approval e-mail, the approval page and the Approvals list show the laptop&rsquo;s owner instead of the HR address that opened the ticket. The card, e-mail and page also say who it was requested through. Hand-entered hardware records its owner too.' },
    ],
  },
  {
    version: '4.4.90-preview',
    date: 'December 22, 2026',
    entries: [
      { type: 'improved', html: '<strong>&ldquo;I&rsquo;m on it&rdquo; no longer takes a row of its own</strong> &mdash; on an Urgent ticket that is yours, one red button at the end of the badges, beside Urgent and Open, shows the minutes left in a ring that empties. Press it and the Urgent badge reads &ldquo;You&rsquo;re on it&rdquo;. Everyone else sees &ldquo;moves in 12 min&rdquo; inside the Urgent badge; hover over it for the details.' },
    ],
  },
  {
    version: '4.4.89-preview',
    date: 'December 21, 2026',
    entries: [
      { type: 'improved', html: '<strong>One urgent notice per ticket, not one every 15 minutes</strong> &mdash; the people the Urgent rule tells hear about an untouched ticket once, counted from when its clock first started. When the ticket moves to someone else, its new owner gets their own alert and the team is not told again. The coordinator still hears when a ticket has moved as many times as allowed.' },
      { type: 'improved', html: '<strong>&ldquo;Move after&rdquo; can now come before &ldquo;Tell after&rdquo;</strong> &mdash; for example, move an untouched Urgent ticket after 15 minutes, and tell the team only if it is still untouched 30 minutes after it started.' },
      { type: 'new', html: '<strong>&ldquo;I&rsquo;m on it&rdquo;</strong> &mdash; the person an Urgent ticket is with can press &ldquo;I&rsquo;m on it&rdquo; on the ticket page, in the alert e-mail, on the Teams card, or from the link in the text. The clock stops, the Log says they are on it, and nobody else is told. Links in e-mail and Teams ask that person to sign in first; the link in a text works without signing in but expires within the hour. Anyone else sees &ldquo;Only the person it&rsquo;s assigned to can mark this&rdquo;.' },
      { type: 'changed', html: '<strong>Half days off count only while they last</strong> &mdash; for automatic assigning, someone whose morning off is over can be given tickets in the afternoon; time off still ahead later today keeps them out, and a site visitor&rsquo;s travel counts only while they are on the road.' },
      { type: 'new', html: '<strong>Optional: owner viewing counts</strong> &mdash; Settings &rarr; Urgent response &rarr; Rules has a switch (off unless you turn it on): when the person the ticket is with has it open and in front of them for a minute, the clock waits 30 minutes. It never counts for anyone else.' },
      { type: 'new', html: '<strong>After hours, an Urgent ticket pages on-call by itself</strong> &mdash; when the after-hours check rates a ticket Urgent, the after-hours contacts are paged once (as the requester&rsquo;s button does) and the ticket goes to the on-call person. If the requester presses the button later, the page says it was already sent. Not for automatic senders or noise. On for IT; a switch in Rules for everyone else.' },
      { type: 'fixed', html: '<strong>The Urgent rule no longer fights someone who takes a ticket</strong> &mdash; when the person at work takes an urgent ticket themselves, that counts as touching it and the clock stops, so the rule no longer moves it back and forth. When someone else assigns it, the clock keeps running as before.' },
      { type: 'fixed', html: '<strong>&ldquo;On leave until Thu 24 Dec&rdquo;</strong> &mdash; the Urgent rule says how long someone is on leave instead of &ldquo;starts at 09:00&rdquo;, and a start time in another office says both clocks (&ldquo;09:00 Toronto time (07:00 Vancouver time)&rdquo;). Hand-assigning an Urgent or High ticket to someone on leave asks once; if you say yes, it stays with them and the people at work are told.' },
      { type: 'fixed', html: '<strong>Raising urgency where FreshService is off no longer reports a write-back error</strong>, and resolved tickets FreshService has deleted are no longer retried when they are closed.' },
      { type: 'improved', html: '<strong>Search: one click opens the ticket</strong> &mdash; on the search results page a click (or Enter) opens the full ticket straight away. To preview it instead, use the eye button on the row, or press Space or Shift+Enter.' },
      { type: 'improved', html: '<strong>The Urgent response page, simpler</strong> &mdash; Settings &rarr; Urgent response &rarr; Rules is now a Basics card (which tickets: Urgent always, and High when assigning only, always or never; what &ldquo;at work&rdquo; means; who is notified, with Change), then &ldquo;What happens to an urgent ticket&rdquo; as four numbered steps, each one sentence with its own switch, and an Impact estimate beside them with the replay of the last 30 days as big numbers. Off / Shadow / Live sits at the top right with what it means. Same settings, same Save.' },
      { type: 'new', html: '<strong>Scheduled tickets can repeat on &ldquo;the 3rd Thursday&rdquo;</strong> &mdash; next to Repeat monthly, a scheduled ticket can now repeat monthly on the 1st, 2nd, 3rd, 4th or last weekday of the month. It starts as the picked date&rsquo;s own place (pick Thu 17 Dec and it offers the 3rd Thursday), and keeps the same local time in the workspace&rsquo;s time zone.' },
      { type: 'fixed', html: '<strong>Vacation Pulse shows only this workspace&rsquo;s shared calendar import</strong> &mdash; Settings &rarr; Import listed the Accounting Team&rsquo;s calendar import in every workspace. Each workspace now sees, and can switch, only its own.' },
      { type: 'new', html: '<strong>Travel time on a site visit</strong> &mdash; when you book a site visit, switch on Travel time and say when you leave and how long the trip takes, there and back. No tickets are assigned to you while you travel; on site you stay available. A small timeline shows your day, the trip length starts from a suggestion (30 minutes to your own office, 1.5 hours elsewhere), and for a range, getting there is on the first day and coming back on the last.' },
    ],
  },
  {
    version: '4.4.88-preview',
    date: 'December 18, 2026',
    entries: [
      { type: 'improved', html: '<strong>Urgent response rules read as plain questions</strong> &mdash; Settings &rarr; Urgent response &rarr; Rules now goes top to bottom: which tickets count, who can be given one, what if nobody is at work, what if the owner is away, what if nobody touches it, what if it keeps moving, and who is told. Each step&rsquo;s On/Off sits in its heading and folds the step to one line when off; numbers have &minus; and + with the unit beside them; and an &ldquo;In plain words&rdquo; panel reads your settings back as you change them. Same settings, same Save.' },
      { type: 'improved', html: '<strong>Knowledge &rarr; Gaps starts from your own categories</strong> &mdash; every category and subcategory of the workspace, with its tickets from the last 90 days against the published articles filed there, most tickets with the fewest articles first. The questions Knowledge could not answer are still listed below it.' },
      { type: 'improved', html: '<strong>To and Cc show names</strong> &mdash; on the ticket page, the people a mail went to read as names (&ldquo;To: IT Helpdesk &middot; Cc: Jean Example&rdquo;); hover or tab to a name for their photo, job title, department, office and e-mail, and whether it is an agent or a mailbox. Addresses we don&rsquo;t know stay as addresses.' },
      { type: 'improved', html: '<strong>The board shows the statuses you picked, and Parked has its own column</strong> &mdash; tick only Pending and the board shows one Pending column, with no Closed column beside it. Parked tickets now sit in a Parked column instead of in Pending. With no status picked, the board shows Open, Pending, Parked and Closed. Drag a card onto Parked to park it (you pick the date); drag a parked card back onto Pending to unpark it.' },
      { type: 'new', html: '<strong>Choose how firmly Ticket Pulse asks why a ticket is handed back</strong> &mdash; in Settings &rarr; AI &amp; Routing &rarr; Hand-back reason, each workspace picks: always ask, ask but anyone can skip, ask but chosen people can skip, or don&rsquo;t ask. A switch decides whether &ldquo;Escalate to an advanced team&rdquo; is offered. A skipped or unasked question counts as no reason: the assignment AI and the reviews don&rsquo;t read it as one.' },
      { type: 'fixed', html: '<strong>Onboarding and offboarding family tickets stay with the Comings &amp; Goings owner</strong> &mdash; organising a family now gives the parent ticket to that owner, also when it already had someone. Automatic assignment never moves a family parent away, and moving one to someone else by hand asks first (&ldquo;Family tickets stay with &hellip; Assign anyway?&rdquo;) and is noted in the activity.' },
      { type: 'new', html: '<strong>&ldquo;Open in Ticket Pulse&rdquo; on the public status page</strong> &mdash; when you open a ticket&rsquo;s status link while signed in, and you can see that ticket, the page offers a link straight to it. Requesters see the page as before.' },
    ],
  },
  {
    version: '4.4.87-preview',
    date: 'December 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>A new e-mail from the same sender is a new request</strong> &mdash; in Accounting, Health &amp; Safety and Field Equipment, an e-mail with no ticket number used to join whatever ticket its sender had open. A system like Coreshack sent every new HASP and every overdue reminder into one ticket. It now joins only when it looks like a reply (RE:/FW:, reply headers, a ticket mention) or has that ticket&rsquo;s own subject; anything else becomes its own ticket.' },
      { type: 'fixed', html: '<strong>The nightly mailbox check starts where a mailbox was connected</strong> &mdash; it no longer brings in mail that arrived before the mailbox was added to Ticket Pulse.' },
    ],
  },
  {
    version: '4.4.86-preview',
    date: 'December 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>A ticket whose requester FreshService refuses keeps its explanation</strong> &mdash; when FreshService won&rsquo;t take a requester address (for example one with a /), no FreshService copy is made; later updates now stop at once instead of waiting forever, and the ticket keeps saying why there is no copy.' },
    ],
  },
  {
    version: '4.4.85-preview',
    date: 'December 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>Escape closes the menu under your photo and puts you back on your photo</strong>, so keyboard users don&rsquo;t lose their place.' },
    ],
  },
  {
    version: '4.4.84-preview',
    date: 'December 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>Time zone has its own section under your photo</strong> &mdash; it reads, for example, &ldquo;Pacific (UTC&minus;7) &middot; automatic&rdquo;, with Change beside it. In the picker, Automatic says what it follows now, for example &ldquo;Automatic &mdash; Halifax (from your Vacation Pulse trip to Halifax)&rdquo;, and BC reads &ldquo;Pacific (UTC&minus;7)&rdquo;.' },
      { type: 'improved', html: '<strong>Mail workflow link switches show &ldquo;on for some paths&rdquo;</strong> &mdash; when a link is on for only some paths into a Send step, its switch sits half-way with a dash. One click turns it on for every path, and an Undo beside it puts everything back for ten seconds.' },
    ],
  },
  {
    version: '4.4.83-preview',
    date: 'December 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>Ticket times follow you when you travel</strong> &mdash; pick a time zone under your photo (top right), or leave it on Automatic: during an approved Vacation Pulse trip to one of our offices or a named city, times show in that place&rsquo;s zone, then your profile&rsquo;s, then this computer&rsquo;s. The tooltip still gives the workspace&rsquo;s time.' },
      { type: 'fixed', html: '<strong>Mail workflow link switches work in one place</strong> &mdash; &ldquo;Check status&rdquo;, &ldquo;Raise urgency&rdquo;, after-hours and feedback links are switched on and off on the Send email step only; a hidden copy on the Template step no longer keeps a link in the e-mail after you switch it off.' },
      { type: 'fixed', html: '<strong>E-mail addresses with / or &rsquo; are accepted</strong> &mdash; mail from addresses like <code>name/team@&hellip;</code>, <code>o&rsquo;brien@&hellip;</code> or with &amp; or = is no longer held as &ldquo;Invalid email&rdquo;, and those addresses can be requesters and Cc&rsquo;d. The API takes them too.' },
      { type: 'improved', html: '<strong>Urgent tickets go to someone with time left on their shift.</strong> The Urgent rule only picks a person with at least 30 minutes of their shift left (Settings &rarr; Urgent response &rarr; When assigning; 0 turns it off); when nobody has that long, the on-call person gets it and the log says who was about to go home. Level match and the other load rules can no longer hand such a ticket to someone who is leaving. In IT, a security problem reported by someone who asks to be contacted right away (&ldquo;virus, please call me immediately&rdquo;) is now rated Urgent; automated alerts are not.' },
      { type: 'improved', html: '<strong>Level match can prefer the lowest qualified level.</strong> With the new switch on, a request that needs intermediate goes to the intermediate person rather than the expert, with the lightest day deciding within a level; a higher level gets it when nobody lower qualifies or the lower-level people are much busier. The score window is now a setting too, and each run lists who was not considered and why.' },
    ],
  },
  {
    version: '4.4.82-preview',
    date: 'December 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The 72-hour Pending Response reminder runs again.</strong> Since the &lsquo;who owes the next step&rsquo; check went live on 10 Dec it had stopped; reminders are back, and tickets the team owes are held and shown as held.' },
    ],
  },
  {
    version: '4.4.81-preview',
    date: 'December 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Text from Ticket Pulse in the API, webhooks and Teams is always plain text</strong>, even when a note was saved with formatting.' },
      { type: 'fixed', html: '<strong>API: no HTML tags in plain-text fields</strong> &mdash; a ticket&rsquo;s <code>description</code>, a conversation&rsquo;s <code>body</code>, search <code>snippet</code>s and a webhook&rsquo;s <code>extra.bodyText</code> never carry tags like <code>&lt;p&gt;</code>; a note sent with HTML in <code>body</code> is kept as formatted HTML with its text worked out from it. Plain text and <code>[Image: name]</code> markers are unchanged.' },
    ],
  },
  {
    version: '4.4.80-preview',
    date: 'December 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Pasted pictures stay in the message</strong> &mdash; a screenshot pasted into a reply or an internal note shows where you pasted it and is no longer added as an attachment; one you delete from the text is not sent or kept, and the requester&rsquo;s e-mail shows the picture without listing it again as an attachment. A saved draft keeps its pictures.' },
      { type: 'improved', html: '<strong>Ticket times in your own time zone</strong> &mdash; the created, resolved and last-activity times at the top of a ticket follow your time zone, with the zone shown (&ldquo;10:36 AM MT&rdquo;) and the workspace&rsquo;s time in the tooltip when they differ.' },
      { type: 'improved', html: '<strong>BambooHR link on new-hire tickets</strong> &mdash; the User Creation and other new-hire tickets have an &ldquo;Employee record: Open in BambooHR&rdquo; line.' },
      { type: 'improved', html: '<strong>AD name on new-hire tickets</strong> &mdash; the AD name from the HR notice when it has one; otherwise the expected AD name from the BGC naming rule, marked to confirm in BambooHR before the account is made.' },
    ],
  },
  {
    version: '4.4.79-preview',
    date: 'December 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Quotes and other symbols no longer show as codes</strong> like &amp;quot; in ticket descriptions, approval pages, conversations and e-mails.' },
      { type: 'improved', html: '<strong>API: plain text is plain text</strong> &mdash; a ticket&rsquo;s <code>description</code>, a conversation&rsquo;s <code>body</code> and search <code>snippet</code>s now carry the characters themselves (<code>&quot;</code>, <code>&amp;</code>, <code>&lt;</code>), never codes like <code>&amp;quot;</code>. Escape them before putting them in HTML.' },
      { type: 'fixed', html: '<strong>Safer mail and exports</strong> &mdash; a workflow e-mail shows ticket text exactly as written, never as markup; text-only replies do the same; and CSV exports write a cell that starts like a spreadsheet formula (<code>=</code>, <code>+</code>, <code>-</code>, <code>@</code>) as text.' },
    ],
  },
  {
    version: '4.4.78-preview',
    date: 'December 15, 2026',
    entries: [
      { type: 'improved', html: '<strong>Copy button beside each ISP support number</strong> on the On-call page; the cross-training progress table says what its week cells count.' },
    ],
  },
  {
    version: '4.4.77-preview',
    date: 'December 15, 2026',
    entries: [
      { type: 'feature', html: '<strong>Emergency ISP information on the On-call page</strong> &mdash; a new tab with every office&rsquo;s internet providers, circuits, support numbers (tap to call), failover and equipment details, so whoever is on call can act fast in an outage. Passwords, PINs and keys are never stored &mdash; the page names the vault entry instead. Visible to the after-hours roster and admins; admins edit it, with history.' },
      { type: 'feature', html: '<strong>Cross-training</strong> (Assignment Review &rarr; Cross-training) &mdash; give easy tickets in a category to people who are learning it, including someone with no experience yet, while tickets that need advanced skill still go to someone who has it. Urgent tickets, escalations, leave and shifts are untouched. Starts in Shadow with a report of who would have received each ticket and why, plus a progress view per learner. Off unless a workspace switches it on.' },
      { type: 'improved', html: '<strong>Keyboard language filter when reserving a laptop</strong> &mdash; Reserve from Assetron has a Keyboard language filter (French, English). It fills in once Assetron sends the keyboard language for each device.' },
    ],
  },
  {
    version: '4.4.76-preview',
    date: 'December 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Pictures in reply e-mails are the right size again</strong> &mdash; when a reply quotes an earlier message, a signature logo now appears at the size the sender&rsquo;s e-mail gave it instead of filling the screen. Ticket Pulse now remembers that size for every picture in incoming mail.' },
      { type: 'improved', html: '<strong>Big screenshots make it into reply e-mails</strong> &mdash; a large pasted screenshot is shrunk to fit the e-mail instead of being left out. When a picture still can&rsquo;t be included, the e-mail says so in plain words instead of showing an internal file name.' },
    ],
  },
  {
    version: '4.4.75-preview',
    date: 'December 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>FreshService archive no longer stalls on deleted tickets</strong> &mdash; a deleted FreshService ticket still opens, but FreshService has no history for it, and the archive kept retrying the same ticket. It now keeps the deleted ticket, notes that its history was not available, and moves on.' },
    ],
  },
  {
    version: '4.4.74-preview',
    date: 'December 13, 2026',
    entries: [
      { type: 'improved', html: '<strong>FreshService archive: about twice as fast</strong> &mdash; the night-time archive of FreshService now works on three tickets at a time instead of one, still giving way to people using FreshService, so it finishes well before FreshService ends.' },
    ],
  },
  {
    version: '4.4.73-preview',
    date: 'December 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>Mail review: &ldquo;Discard N as junk&rdquo;</strong> &mdash; held e-mails that were found in the Junk folder can be cleared in one go, with a confirm that names the count and Undo afterwards. Other held e-mails are never touched by it.' },
      { type: 'improved', html: '<strong>Mail review: e-mails being filed finish on their own</strong> &mdash; a row showing &ldquo;Being filed&hellip;&rdquo; now refreshes itself every few seconds instead of waiting for a click.' },
    ],
  },
  {
    version: '4.4.72-preview',
    date: 'December 12, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Replies no longer get stranded when a thread started by copying the mailbox</strong> &mdash; Ticket Pulse now follows Outlook&rsquo;s own conversation: a reply-all from Outlook on the web with no threading headers, or a vendor reply whose subject was rewritten (&ldquo;[ext] *** Re: &hellip;&rdquo;), joins its ticket when exactly one ticket holds that conversation and someone outside the team is on both. Mail between agents only, conversations on several tickets, and long-closed tickets still wait for a person.' },
      { type: 'improved', html: '<strong>Filing one held e-mail brings its replies along</strong> &mdash; when a held e-mail is added to a ticket, the held replies to it follow onto the same ticket in order, with your &ldquo;add without reopening&rdquo; choice applied to all of them and a single &ldquo;requester replied&rdquo;. Undo takes them back too.' },
      { type: 'improved', html: '<strong>Mail review suggests the right ticket</strong> &mdash; held e-mail is matched to tickets by subject (ignoring tags like &ldquo;[ext]&rdquo; and &ldquo;[External]&rdquo;) and by the people on it, and a conversation&rsquo;s held e-mails are grouped with &ldquo;Attach all to TP-&hellip;&rdquo;.' },
    ],
  },
  {
    version: '4.4.71-preview',
    date: 'December 10, 2026',
    entries: [
      { type: 'improved', html: '<strong>Replies that say &ldquo;it&rsquo;s done&rdquo; are understood better</strong> &mdash; when a requester answers a waiting ticket with something like &ldquo;all sorted, you can close this&rdquo;, Ticket Pulse now reads it together with what we last asked them and what the owner&rsquo;s own notes say, using a stronger AI model, and resolves the ticket instead of reopening it. Anything less clear still reopens it as before.' },
      { type: 'feature', html: '<strong>Reminders check who owes the next step</strong> &mdash; the &ldquo;remind the requester&rdquo; workflow can now check first whether we are really waiting on the requester. When our last message promised them an update (or the owner&rsquo;s note says the work is done), it nudges the owner with a private note and a ready-to-send reply instead of chasing the requester, and a close-after-silence workflow never closes such a ticket. Off, Shadow or Live per workflow (on the trigger).' },
      { type: 'feature', html: '<strong>&ldquo;Work finished but the requester wasn&rsquo;t told&rdquo;</strong> &mdash; when an owner&rsquo;s internal note says the work is finished but the requester hasn&rsquo;t heard anything for a working day, the owner gets one nudge with a drafted reply to send. Respects quiet hours. Switch in Ticket Ops &rarr; When a requester replies.' },
    ],
  },
  {
    version: '4.4.70-preview',
    date: 'December 9, 2026',
    entries: [
      { type: 'feature', html: '<strong>Search results page</strong> &mdash; press Enter in the search box to see everything search found on one page: tickets, words inside conversations, similar-meaning matches, Knowledge articles, requesters, agents, tasks, departments and quick links to pages and settings. Each area shows its count and best matches, &ldquo;See all&rdquo; opens the full list with &ldquo;Show 25 more&rdquo;, and a &ldquo;Go to&rdquo; band points at the most likely destination. Keyboard: / to search, &uarr;&darr; to move, Enter to open, [ ] to switch area.' },
      { type: 'improved', html: '<strong>Ticket text search matches every word</strong> &mdash; searching &ldquo;email not working&rdquo; now finds &ldquo;Email stopped working on my phone&rdquo; too: each word must appear in the subject, in any order. Applies to the header search, the results page, the Tickets list filter, CSV export and bulk actions; the public API is unchanged.' },
      { type: 'feature', html: '<strong>Settings &rarr; Search</strong> &mdash; workspace admins choose which areas the header search and the results page look through (conversations, similar meaning, Knowledge, pages and settings, requesters, agents, tasks, departments) and whether the results page starts on recent tickets or all history.' },
    ],
  },
  {
    version: '4.4.69-preview',
    date: 'December 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>Offboarding: one account task when the departure is planned</strong> &mdash; when HR tells us before the last day, the account work is one task (disable on the last day, decommission a week later) with a reminder note on the last day; closing it early adds a dated Phase II so the decommission can&rsquo;t be forgotten. When HR tells us after the exit, only Phase II (decommission) is created, its subject says so, and it waits for HR to confirm the timing, with a weekly reminder.' },
      { type: 'improved', html: '<strong>Offboarding keeps its owners when the date moves</strong> &mdash; when the contract end date changes, each ticket stays with the same person unless they&rsquo;re away on the new date in Vacation Pulse, or the new date is more than two weeks out. A note on each ticket says which happened.' },
      { type: 'changed', html: '<strong>&ldquo;Portal&rdquo; is retired as a ticket source</strong> &mdash; it can no longer be picked when creating or editing a ticket. Older tickets still show it, and filters and Analytics still count them.' },
      { type: 'feature', html: '<strong>Choose how much of the AI&rsquo;s assignment thinking members see</strong> &mdash; Settings &rarr; AI &amp; Routing has a new choice per workspace: hidden, the top 3 suggestions, plus the AI&rsquo;s reasoning, or plus a read-only view of the full run. Members never see match scores; reviewers and admins see everything. Existing workspaces start at &ldquo;top 3 suggestions&rdquo;.' },
    ],
  },
  {
    version: '4.4.68-preview',
    date: 'December 8, 2026',
    entries: [
      { type: 'feature', html: '<strong>Search finds tickets by meaning, not just words</strong> &mdash; under the usual results, header search now shows a &ldquo;Similar meaning&rdquo; section: tickets about the same thing even when they use different words (&ldquo;Outlook keeps crashing&rdquo; finds &ldquo;outlook app not working&rdquo;). Every ticket in history is covered, and new tickets join within about 10 minutes.' },
    ],
  },
  {
    version: '4.4.67-preview',
    date: 'December 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>Tickets that come back from another team go to a person</strong> &mdash; when a requester writes to IT again on a ticket that was handed over (for example to Digital Solutions), the ticket goes back to whoever handed it over (if they&rsquo;re in and not away) with a Teams or e-mail alert, including &ldquo;looks like a new request&rdquo; when it is one. The header shows &ldquo;Back from &lt;team&gt; &middot; &lt;person&gt; wrote to IT&rdquo;. If they can&rsquo;t take it, the AI assignment picks someone, or the coordinators are told.' },
      { type: 'fix', html: '<strong>Reopened tickets no longer sit unassigned</strong> &mdash; when a requester&rsquo;s reply reopens a ticket that has no owner, it now goes through assignment instead of waiting quietly in the queue. These runs only pick an owner: they never change the category, priority or type someone already set.' },
    ],
  },
  {
    version: '4.4.66-preview',
    date: 'December 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Signature logos are kept</strong> &mdash; the small picture in an e-mail signature (the BGC logo, for example) was thrown away with tracking pixels, leaving a gap in the signature on the ticket, in the preview and in forwards. It now stays where the sender put it, at their size, inside the message; only invisible tracking pixels are dropped. It travels with the message when you forward or reply.' },
    ],
  },
  {
    version: '4.4.65-preview',
    date: 'December 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>FreshService archive: each ticket&rsquo;s full history, read once</strong> &mdash; the archive asked FreshService for a ticket&rsquo;s activity history page by page, but FreshService moves through it with a token, so the first page was read again and again (up to 30 times) and longer histories stopped after the first page. It now follows FreshService&rsquo;s token, reads each page once, and keeps the whole history (up to 1,000 entries, marked when longer). The tickets archived on the first night are archived again.' },
    ],
  },
  {
    version: '4.4.64-preview',
    date: 'December 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>See who is typing</strong> &mdash; when a colleague is writing on the ticket you have open, the header&rsquo;s eye (redrawn: a glossy iris with the count, fine lashes, a soft halo) shows a small chat bubble with moving dots, and &ldquo;Kim is writing a reply&rdquo; gets moving dots too. Above the reply box, a soft amber strip with their picture, a typing bubble and a slow sheen says the same, so you notice before you both answer. The &ldquo;who is here&rdquo; list shows pictures. The dots stand still when motion is turned off in your settings.' },
    ],
  },
  {
    version: '4.4.63-preview',
    date: 'December 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>Searching all history is now instant</strong> &mdash; ticket descriptions get their own ready-made search index, like messages did yesterday, so the Conversations part of search no longer re-reads long descriptions. Searching a common word across all history went from about 1.8 seconds to about 0.1 seconds, with the same results.' },
    ],
  },
  {
    version: '4.4.62-preview',
    date: 'December 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>A slimmer requester card</strong> &mdash; the card beside the ticket header now matches the shorter header: a smaller picture, job title and place on one line (a long title shortens with &ldquo;&hellip;&rdquo;, the place never does; the full text is in the tooltip), and the e-mail and phones share a line when they fit. Work and mobile are told apart by their icons (hover for the word); the copy buttons appear on hover, and clicking the e-mail or a number copies it too.' },
    ],
  },
  {
    version: '4.4.61-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>A tidier ticket header on smaller screens</strong> &mdash; instead of wrapping onto extra rows, buttons that don&rsquo;t fit move into More (under &ldquo;Moved here at this width&rdquo;), and the ticket type and mirror details become quiet text on the created line. Edit and Close always stay; on a closed ticket that spot is Reopen.' },
      { type: 'changed', html: '<strong>&ldquo;Pick up this ticket&rdquo; is now &ldquo;Assign to me&rdquo;</strong> &mdash; it moved from the header into the Assignee card (and the top of the phone assignee sheet), and it only shows on open, unassigned tickets that weren&rsquo;t handed over to another team.' },
      { type: 'fix', html: '<strong>No more taking closed or handed-over tickets</strong> &mdash; Assign to me (in the preview and the phone swipe too) is no longer offered on closed, resolved, deleted or handed-over tickets, and the hand-over line shows the person&rsquo;s name instead of their e-mail address.' },
    ],
  },
  {
    version: '4.4.60-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'new', html: '<strong>FreshService exit: a full archive of everything FreshService holds</strong> &mdash; FreshService will not export our account, so before it ends Ticket Pulse keeps its own copy in private storage: every FreshService ticket exactly as FreshService has it (every field and custom field, the full conversation, the complete activity history, time logged and survey answers), and the account&rsquo;s lists once (people, groups, departments, locations, form fields, SLA policies, business hours, the service catalog, the knowledge base with its files, software, vendors and more). It runs at night after the conversation copy, changes nothing in Ticket Pulse, and admins can follow it at <code>/api/sync/fs-raw-archive</code>.' },
    ],
  },
  {
    version: '4.4.59-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>FreshService exit: tickets marked as noise get their full copy too</strong> &mdash; the final copy of conversations, files and pictures from FreshService skipped tickets marked as noise. The mark is not always right, so before FreshService ends a second pass now copies those tickets as well (about 5,000 in IT and 260 in Accounting).' },
    ],
  },
  {
    version: '4.4.58-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>Operational logs are kept for one year</strong> &mdash; a quiet nightly clean-up removes finished AI assignment, workflow, e-mail delivery and AI provider log entries older than a year, in small batches. Anything still in use or referenced by a ticket&rsquo;s history is never removed; long-kept records only lose their bulky AI transcript. Nothing is old enough yet: the first removals come in spring 2027.' },
    ],
  },
  {
    version: '4.4.57-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'feature', html: '<strong>Pin an internal note to the top of a ticket</strong> &mdash; a Pin button in the internal-note editor (and &ldquo;Pin to top&rdquo; on existing notes) keeps important context right under the description, with who pinned it and when. Only your team sees pinned notes. Turn it on per workspace in Settings &rarr; Ticket Ops &rarr; Pinned notes.' },
      { type: 'improved', html: '<strong>A shorter ticket header</strong> &mdash; Back and the previous/next arrows now live inside the header, the created time sits beside the title, the ticket type and mirror details share the action row, and the requester card is tighter, so the conversation starts higher on the page.' },
    ],
  },
  {
    version: '4.4.56-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'feature', html: '<strong>Vacation Pulse: book for someone, with a one-time exception</strong> &mdash; admins can now pick a person under &ldquo;Booking for&rdquo; and book time for them. Tick &ldquo;One-time exception&rdquo; (with a reason) to skip the rules: it is approved straight away in your name and doesn&rsquo;t count toward office limits, so everyone else keeps their usual slots. It shows as &ldquo;Exception&rdquo; with the reason in its history.' },
    ],
  },
  {
    version: '4.4.55-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The survey check no longer makes old tickets look changed</strong> &mdash; checking a FreshService ticket for a satisfaction survey stamped the ticket as changed, and a ticket that looked recently changed was checked again the next day. After the history imports that kept about 127,000 old IT and Accounting tickets &ldquo;changed&rdquo; every day, for integrations asking what changed (API <code>updatedFrom</code>), and spent about 8,600 FreshService calls a day for nothing. The check now records itself without touching the ticket&rsquo;s last-changed time and only looks at tickets closed or changed in FreshService recently. Putting back the last-changed time already moved is a separate step.' },
    ],
  },
  {
    version: '4.4.54-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>Message search gets its own index</strong> &mdash; searching the text of conversations will read a dedicated, ready-made search index instead of re-reading message bodies, so the Conversations section of search comes back much faster once it is switched on.' },
      { type: 'changed', html: '<strong>Message search covers open tickets and the last 12 months</strong> &mdash; like the rest of search, the Conversations section now looks at messages from the last 12 months plus any message on a ticket that is still open. Choose all history to search everything.' },
    ],
  },
  {
    version: '4.4.53-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>Handed-over tickets show their team as the assignee</strong> &mdash; once a ticket is handed over to another team (Digital Solutions, for example), the Assignee field shows that team with a lock, who handed it over and when, instead of an empty &ldquo;Assign&rdquo;. It can&rsquo;t be given to anyone here until it is reopened, which hands it back. The same lock shows in the preview, the list and on phones.' },
    ],
  },
  {
    version: '4.4.52-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>Mail triage does less repeat work</strong> &mdash; for e-mail waiting in Mail review, triage still checks every few minutes for a matching ticket (same reference, same people, the e-mail already on a ticket, invoice match), but runs the heavier look-alike search at most every 6 hours unless something changed. Its look-alike search now covers tickets created in the last 12 months.' },
      { type: 'improved', html: '<strong>The AI&rsquo;s ticket search is faster</strong> &mdash; when the assignment and review AI searches tickets, it looks at the last 12 months unless it asks for older ones, matches descriptions through the search index, and stops counting at 500. Auto-help&rsquo;s look-alike lookup covers the last 12 months too.' },
    ],
  },
  {
    version: '4.4.51-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>&ldquo;Similar tickets&rdquo; is much lighter on the database</strong> &mdash; the keyword part of the similar-ticket search now ranks only the newest matches instead of every ticket that shares a word, so a search that could take over 15 seconds takes a fraction of a second. Mail review&rsquo;s triage looks for look-alikes in the last 12 months.' },
    ],
  },
  {
    version: '4.4.50-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>Ticket Pulse opens much faster</strong> &mdash; the app used to download one 10 MB file before showing anything; now the first download is about 0.8 MB and each page loads its own part when you open it (with the usual spinner for a moment the first time). Pages start loading when you hover them in the side rail, and heavy tools (charts, spreadsheets export, maps, the editor) load only where they&rsquo;re used.' },
      { type: 'improved', html: '<strong>Updates never cost you work</strong> &mdash; if Ticket Pulse is updated while you have it open, it reloads quietly only when nothing is unsaved; with a draft, an open dialog or an unsaved form it shows &ldquo;Ticket Pulse was updated &mdash; reload when ready&rdquo; instead.' },
      { type: 'improved', html: '<strong>Photos load once</strong> &mdash; the dashboard, timeline and maps share one cached set of photos instead of carrying them inside every response; Team Balance and Capacity now show photos or initials beside names.' },
    ],
  },
  {
    version: '4.4.49-preview',
    date: 'December 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>Ticket pages open faster</strong> &mdash; a ticket loads its newest 50 messages (plus the opening request) with &ldquo;Load earlier messages&rdquo; above them, so very long threads open quickly and always show the latest replies. The page no longer downloads the raw e-mail data behind every message; the full original e-mail loads when you ask for it. Related tickets, family, links and tasks load when you open their tab, and their counts still show on the tabs.' },
      { type: 'improved', html: '<strong>Stat cards are cheaper to keep fresh</strong> &mdash; open-work counts read only open tickets; history counts (all, resolved, noise, created this week/month/year) refresh within 3 minutes of background sync changes and at once after your own changes.' },
      { type: 'fixed', html: '<strong>Forward and hand-over list files correctly on long tickets</strong> &mdash; every file now says whether it came from a public message or an internal note, so files from older messages are never mislabelled.' },
    ],
  },
  {
    version: '4.4.48-preview',
    date: 'December 6, 2026',
    entries: [
      { type: 'improved', html: '<strong>Search is fast again</strong> &mdash; the header search looks in open tickets and the last 12 months first, with &ldquo;Search all history&rdquo; one click away (the panel always says which). Message text is searched from 3 letters, snippets are made only for the results shown, counts stop at &ldquo;200+&rdquo;, and every keystroke cancels the search before it.' },
      { type: 'improved', html: '<strong>Ticket list and filters respond faster</strong> &mdash; filter counts are worked out together and only when filters change, a typed search keeps your date window unless you pick All time, and the page no longer carries everyone&rsquo;s photo inside every row. Stat cards and counts still update right after your own changes.' },
      { type: 'improved', html: '<strong>Lighter on the network</strong> &mdash; responses are compressed, the browser keeps the app&rsquo;s files instead of re-checking them every 30 seconds, and repeated permission and session checks are cached briefly.' },
      { type: 'improved', html: '<strong>Quieter background work</strong> &mdash; background sync jobs no longer read every ticket on each run, and old sync logs are cleared after 30 days (the last successful sync is always kept).' },
    ],
  },
  {
    version: '4.4.47-preview',
    date: 'December 6, 2026',
    entries: [
      { type: 'improved', html: '<strong>Analytics no longer slows down the rest of the site</strong> &mdash; the page loads only the tab you open (switching back is instant), cancels its work when you leave or change a filter, and no longer computes other date ranges in the background. Its heavy reads use their own small set of database connections with a time limit, at most two at a time, so Tickets and the Dashboard never queue behind it. Responses are smaller (no photos in team rows, compact drilldowns) and date grouping is about 8&times; faster.' },
      { type: 'improved', html: '<strong>Export still covers every tab</strong> &mdash; Export fetches any tab you haven&rsquo;t opened for the filters you have now, so the workbook always matches one set of filters.' },
      { type: 'fixed', html: '<strong>No false &ldquo;Admin access required&rdquo;</strong> &mdash; when the database is busy, admin pages now say &ldquo;Busy, try again&rdquo; instead of a permission error.' },
    ],
  },
  {
    version: '4.4.46-preview',
    date: 'December 6, 2026',
    entries: [
      { type: 'improved', html: '<strong>Hand-over forwards copy the IT observers</strong> &mdash; the forward to a partner team now Bccs the workspace&rsquo;s workflow-mail observers, as workflow e-mails already did, so whoever keeps an eye on IT&rsquo;s mail sees every hand-over too. The partner team&rsquo;s own people are never added.' },
      { type: 'improved', html: '<strong>Faster, safer releases</strong> &mdash; every change now runs the full automatic test suites on GitHub before it is merged, and the tests use the 2026 time-zone rules (British Columbia on UTC&minus;7 all year).' },
    ],
  },
  {
    version: '4.4.45-preview',
    date: 'December 6, 2026',
    entries: [
      { type: 'improved', html: '<strong>Hand-overs send the whole conversation</strong> &mdash; when a ticket is handed over to a partner team (Digital Solutions in IT), the forward now carries every public message, newest first, each under its own From / Sent / To / Cc header like an Outlook forward, with the original request last. Before, only the last five replies went. It opens with a short note to the team (who was told and where to reply); a very long thread also rides as an attached file.' },
      { type: 'new', html: '<strong>Team members on hand-over teams</strong> &mdash; Settings &rarr; Team forwards takes the team members&rsquo; own addresses. On a ticket handed over to their team, their replies count as the team&rsquo;s (filed as a note, no reopen) and they are not sent the requester notice. The hand-over screen says when one of them is already on the conversation.' },
      { type: 'new', html: '<strong>&ldquo;Everyone on the conversation&rdquo; for workflow e-mails</strong> &mdash; a new recipient option reaches the requester and everyone who was on any message of the thread, including people added later on a reply-all, leaving out our own mailboxes, active IT staff, the hand-over team and automatic senders. A new greeting, <code>{{ conversation.greetingNames }}</code>, names everyone who wrote (&ldquo;Hi Sam and Lee,&rdquo;).' },
      { type: 'fixed', html: '<strong>Reply-all after a hand-over no longer reopens the ticket</strong> &mdash; a reply that still copies IT and also went to the partner team is saved on the closed ticket as a note. A message to IT alone reopens it as before; when the requester replies-all, the agent who handed it over is told.' },
      { type: 'improved', html: '<strong>Job titles stay current</strong> &mdash; a nightly job refreshes people&rsquo;s Entra profiles (titles, departments, offices), oldest first, so titles no longer go months out of date.' },
      { type: 'improved', html: '<strong>Workflow e-mails can support dark mode</strong> &mdash; a template can mark its coloured boxes so phones in dark mode drop the fills and switch to light text. Templates that don&rsquo;t use it look exactly as before.' },
    ],
  },
  {
    version: '4.4.44-preview',
    date: 'December 4, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The ticket list no longer comes up blank</strong> &mdash; since 4.4.43 the mobile filter panel was drawn as a second filter rail on every screen, which could leave the list empty until the view was switched.' },
    ],
  },
  {
    version: '4.4.43-preview',
    date: 'December 3, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Hidden AI suggestions stay hidden for Standard members</strong> &mdash; when a workspace hides AI suggestions, only reviewers and admins see them: in the list, the preview, the ticket page and the &ldquo;awaiting AI approval&rdquo; count, including under View as. Before, the switch only covered Basic access and the preview did not check it.' },
      { type: 'improved', html: '<strong>Assignment settings say why the AI is idle</strong> &mdash; Configuration now warns when the pipeline is off while Auto-Assign or Auto-Categorize are on (with a Turn it on button), when Shadow keeps it from assigning, and when nobody in the workspace has competencies to match.' },
    ],
  },
  {
    version: '4.4.42-preview',
    date: 'December 2, 2026',
    entries: [
      { type: 'new', html: '<strong>FreshService exit: pictures inside descriptions and replies are copied home</strong> &mdash; pictures pasted into FreshService tickets (screenshots, signature logos) still loaded from freshservice.com and would have gone blank on 30 December. A night-time job now copies each one into Ticket Pulse and keeps it with the ticket or the reply it sits in. It shows exactly where and how big the writer put it, as it did in FreshService, from Ticket Pulse and for signed-in people only; a click opens it in the preview. It follows the conversation and file import, ticket by ticket, IT first, then Accounting. The original text of every changed description and reply is kept, so any ticket can be put back. A picture FreshService no longer has stays as it was.' },
      { type: 'improved', html: '<strong>API: pictures in the text, and private-note files stay private</strong> &mdash; in the plain text of a description or a conversation, a picture copied from FreshService now reads <code>[Image: picture-N.png]</code> where it was; the file is in the ticket&rsquo;s attachment list under that name and downloads from it, subject to the private-note filter. A key that may not read private notes no longer lists or downloads the files of private notes either.' },
    ],
  },
  {
    version: '4.4.41-preview',
    date: 'December 2, 2026',
    entries: [
      { type: 'fixed', html: '<strong>E-mails attached to e-mails are kept</strong> &mdash; when someone attaches an Outlook e-mail to their message (a forwarded agreement, an invoice thread), it now lands on the ticket as a .eml file you can download and open in Outlook. Before, it was dropped; 21 were missed in the last 30 days, most of them in Accounts Payable and Receivable, and all 21 have been put back.' },
      { type: 'fixed', html: '<strong>Mail that fails to file is kept in every mailbox</strong> &mdash; when filing an e-mail fails (a database hiccup, a timeout), it now goes to Mail review in Accounting too, as it already did in IT. Before, Accounting&rsquo;s intake moved past it for good; that is how some invoices from 12 November never became tickets.' },
      { type: 'fixed', html: '<strong>Files on mail read the moment it arrives</strong> &mdash; an e-mail read a second after it landed could still say it had no attachments while Outlook finished the file, so its invoice was never saved (TP-11478). Ticket Pulse now always checks for files.' },
      { type: 'new', html: '<strong>Nightly mailbox safety net</strong> &mdash; every night at 2:40 AM, Ticket Pulse re-reads the last two days of each ticket mailbox and files anything intake missed. E-mail that Outlook put in <em>Junk</em> goes to Mail review as &ldquo;Found in Junk&rdquo; for a person to check; it is never filed on its own.' },
      { type: 'improved', html: '<strong>&ldquo;Attachments not saved&rdquo; note</strong> &mdash; when a file can&rsquo;t be saved (over 25 MB, a cloud link, an unreadable attached e-mail), the ticket gets a private note naming each file and the mailbox that still has the original. Before, the warning was hidden in the plain-text copy.' },
      { type: 'improved', html: '<strong>Skipped mail is recorded in every mailbox</strong> &mdash; Mail review &rarr; Skipped now lists what Accounting&rsquo;s intake left alone and why, as IT&rsquo;s does. Settings &rarr; Ticket Mailboxes &rarr; Re-check can now read a closed window (from and to) and the Junk folder.' },
    ],
  },
  {
    version: '4.4.40-preview',
    date: 'December 2, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Separate invoices are no longer held as a flood</strong> &mdash; when a billing platform sends one e-mail per invoice with the same subject, each mail with an invoice number not seen earlier in the run now becomes its own ticket instead of waiting in Mail review (at most 10 extra per subject at a time; automatic replies and acknowledgements are still held).' },
      { type: 'improved', html: '<strong>Repeat invoice reminders: a careful look first</strong> &mdash; a reminder from the same sender, with the same invoice number, on the same e-mail thread as one ticket can be added to that ticket automatically. It starts in Shadow: the mail is still held, and Mail review records what would have happened.' },
    ],
  },
  {
    version: '4.4.39-preview',
    date: 'December 1, 2026',
    entries: [
      { type: 'fixed', html: '<strong>&ldquo;No longer needed&rdquo; approval lines name who decided</strong> &mdash; the Activity line read &ldquo;Ticket Pulse approved, so &hellip;&rdquo;; it now names the approver who decided.' },
    ],
  },
  {
    version: '4.4.38-preview',
    date: 'December 1, 2026',
    entries: [
      { type: 'fixed', html: '<strong>&ldquo;Close after 96 h of silence&rdquo; leaves plain Pending alone</strong> &mdash; the Pending Response templates now act only on tickets in &ldquo;Pending Response&rdquo;, and the silence clock never starts before the ticket entered its current status, so moving a ticket back to Pending can&rsquo;t close it hours later. IT&rsquo;s own workflow was corrected the same evening.' },
      { type: 'new', html: '<strong>Approval questions reach the person asked</strong> &mdash; when an approver asks a question, the person asked gets a Teams message as well as the e-mail, a reminder the next working morning if it is still unanswered (then daily, at most three), a &ldquo;Waiting for your answer&rdquo; banner on the ticket, and a list at the top of Approvals.' },
      { type: 'improved', html: '<strong>Every approval step is in Activity</strong> &mdash; who asked whom to approve what, each decision and how it was made, approvals no longer needed because someone else decided, hand-ons, questions and answers, reminders, and approvals cancelled when the ticket closed. Each line reads on its own.' },
      { type: 'improved', html: '<strong>Subcategory is always there</strong> &mdash; in workspaces with subcategories the field shows on the ticket and the New ticket form, reading &ldquo;Pick a category first&rdquo; until a category is chosen.' },
      { type: 'new', html: '<strong>Category system per workspace</strong> &mdash; admins choose Multi-level or Legacy at the top of the Categories tab. New workspaces start on Multi-level.' },
      { type: 'improved', html: '<strong>API v1 <code>/tickets/{id}/activities</code></strong> &mdash; approval rows no longer carry <code>details.excerpt</code>; they gain <code>details.summary</code> and people as <code>{name, email}</code>. A key that may not read private notes gets no approval notes.' },
    ],
  },
  {
    version: '4.4.37-preview',
    date: 'December 1, 2026',
    entries: [
      { type: 'new', html: '<strong>FreshService exit: the final import of conversations and files</strong> &mdash; before FreshService ends on 30 December, a night-time job reads every FreshService-born ticket once more, newest first, and copies in what Ticket Pulse does not hold yet: the replies and notes, and every attached file (on the ticket and on its replies), stored in Ticket Pulse so it opens without FreshService. It only reads FreshService, also for a workspace already switched off, and it changes nothing there. History it copies in sends no e-mail and starts no workflow, webhook or reopen. It runs in quiet hours only and makes way the moment people or the regular syncs need FreshService. Deleted, spam and noise tickets are left out. IT first, then Accounting. Pictures pasted inside descriptions and replies follow in a later release.' },
    ],
  },
  {
    version: '4.4.36-preview',
    date: 'December 1, 2026',
    entries: [
      { type: 'fixed', html: '<strong>First-Party Feedback lists every response</strong> &mdash; in Analytics &rarr; Quality, one low score (1 or 2) used to hide every other response in the range. The panel now shows the low scores first, then everything else newest first, and says how many there are, e.g. &ldquo;47 responses &middot; 1 low (1&ndash;2)&rdquo;. The CSAT drilldown beside it works the same way.' },
      { type: 'improved', html: '<strong>Feedback tickets open from the list</strong> &mdash; the Ticket column in both panels shows the TP number and opens the ticket in a new tab.' },
    ],
  },
  {
    version: '4.4.35-preview',
    date: 'November 30, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Dashboard key: colour dots sit in their column</strong> &mdash; rows with three or four colour dots (CSAT colour, card tint, away badges) no longer run into their label.' },
    ],
  },
  {
    version: '4.4.34-preview',
    date: 'November 30, 2026',
    entries: [
      { type: 'fixed', html: '<strong>&ldquo;Requester silent&rdquo; now works when we only wrote notes</strong> &mdash; a ticket set to Pending with no public reply from us counts its silence from when it was set to Pending, so the reminder and the auto-close run. It applies to tickets set to Pending from today on; tickets already waiting are left alone.' },
      { type: 'fixed', html: '<strong>A handed-over ticket stops its other workflows</strong> &mdash; once a ticket is handed over to another team, waiting workflow steps are cancelled and no new ones start, except the hand-over notice itself and a reply from the requester (which can reopen it). If the close fails, the hand-over mark comes off so the ticket keeps its normal automation.' },
      { type: 'fixed', html: '<strong>Created and resolved dates are whole Pacific days</strong> &mdash; &ldquo;Last week&rdquo; now runs Monday to Sunday in Pacific time; it started on Sunday at 4 PM before. The 7, 30 and 90 day chips say what they do: they hide finished tickets older than that, while open and pending tickets always show. Each preset shows its exact dates on hover.' },
      { type: 'new', html: '<strong>Hand-offs from Digital Solutions file for the right person</strong> &mdash; when the Digital Solutions team routes a request to IT with its &ldquo;Requester / Original subject / Original message&rdquo; layout, the ticket is filed for the person in the Requester row, with the original subject and message. The team is recorded as the forwarder, and their reference is kept in a note. Nothing is mailed back to the team.' },
      { type: 'new', html: '<strong>Dashboard key</strong> &mdash; a Key button explains every badge, number and colour on the cards. CSAT now always shows how many responses it rests on, e.g. &ldquo;4.6 (12)&rdquo;. Agents no longer see the top-3 badges.' },
      { type: 'improved', html: '<strong>Hand-over teams leave the assignee lists</strong> &mdash; when &ldquo;Hand over to &lt;team&gt;&rdquo; is in the assignee list, that team&rsquo;s people no longer show under &ldquo;Other teams&rdquo;. Tickets they already own keep them as assignee.' },
      { type: 'new', html: '<strong>{{ requester.greetingName }} in Mail Workflows</strong> &mdash; the requester&rsquo;s real first name, or &ldquo;there&rdquo; when we don&rsquo;t know it, so a greeting never reads &ldquo;Hi jdoe,&rdquo;.' },
    ],
  },
  {
    version: '4.4.33-preview',
    date: 'November 30, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Level match no longer skips people with a helpful routing note</strong> &mdash; a note that gives someone <em>more</em> work (&ldquo;phone tickets go to &hellip;&rdquo;) stopped Level match from ever giving them a ticket on a light day. Only notes that limit work (&ldquo;only when nobody else&rdquo;, &ldquo;don&rsquo;t assign &hellip;&rdquo;) do that now. Time-zone fit follows the same rule.' },
      { type: 'improved', html: '<strong>Fairer reading of hand-backs</strong> &mdash; the AI now counts a hand-back against someone only when it was about skill or fit. &ldquo;I&rsquo;m at home today&rdquo; doesn&rsquo;t count on days they&rsquo;re in the office, &ldquo;too busy&rdquo; only counts that day, and &ldquo;share the load&rdquo; doesn&rsquo;t count. After 11 am, someone on shift with no tickets yet is preferred when candidates are equally suited (not for people with a limiting note or a heavy queue).' },
    ],
  },
  {
    version: '4.4.32-preview',
    date: 'November 29, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The Categories list stays on screen</strong> &mdash; on the Dashboard (and Analytics), when the toolbar wraps and Categories sits at the start of a line, its list opened off the left edge of the page. It now opens on whichever side keeps it fully visible.' },
      { type: 'improved', html: '<strong>Hand-over forwards use your subject style</strong> &mdash; the e-mail sent to the other team reads <em>FW: [TP-1042] &hellip;</em> in workspaces that put the ticket number first, like every other ticket e-mail.' },
      { type: 'new', html: '<strong>Hear when the other team replies</strong> &mdash; when the team a ticket was handed over to replies on it (for example &ldquo;this one is yours&rdquo;), the reply is still added as an internal note without reopening the ticket, and now the person who handed it over gets a short e-mail with a link. Their help desk&rsquo;s automatic &ldquo;we received it&rdquo; replies don&rsquo;t send that e-mail.' },
      { type: 'improved', html: '<strong>Work the other team sends back</strong> &mdash; when that team forwards a request to your mailbox as a new e-mail, the new ticket is made for the person who originally wrote it (as when one of your agents forwards something), not for the team.' },
    ],
  },
  {
    version: '4.4.31-preview',
    date: 'November 28, 2026',
    entries: [
      { type: 'new', html: '<strong>Replies sent from the team mailbox in Outlook reach the ticket</strong> &mdash; a reply someone sends as the team mailbox (for example it@) from Outlook, with the mailbox on Cc, is now added to the ticket it answers, as the team&rsquo;s reply (&ldquo;Sent from it@ in Outlook&rdquo;). It only joins a ticket when it clearly replies to one of that ticket&rsquo;s messages or carries its TP number; nothing is e-mailed again and the ticket is not reopened. Mail Ticket Pulse sent itself is still recognised and left out.' },
      { type: 'new', html: '<strong>Skipped mail in Mail review</strong> &mdash; a new Skipped tab lists the last 14 days of mail Ticket Pulse deliberately left out (auto-replies, its own mail, invites) and why. A skipped mail can be added to a ticket with &ldquo;Add to ticket&hellip;&rdquo;, with a suggestion when it clearly belongs to one; mail Ticket Pulse sent itself can&rsquo;t be. Admins can switch Outlook-reply filing off per workspace there.' },
      { type: 'improved', html: '<strong>No copies to our own mailboxes</strong> &mdash; replies and notices no longer copy one of our own team mailboxes, so the mailbox never receives a duplicate of what it just sent; threading for everyone else stays as it was.' },
    ],
  },
  {
    version: '4.4.30-preview',
    date: 'November 28, 2026',
    entries: [
      { type: 'new', html: '<strong>Hand over to another team</strong> &mdash; a team in Settings &rarr; Ticket Ops &rarr; Team forwards can now be set to <em>Hand over</em>. &ldquo;Hand over to {team}&rdquo; (in the ticket&rsquo;s More menu, and in the assignee list when that switch is on) forwards the request with its attachments and the original sender&rsquo;s details from the team mailbox, tells the requester it&rsquo;s now with that team, clears the assignee and closes the ticket, after one confirmation. The ticket shows a &ldquo;Handed over to {team}&rdquo; marker and the conversation records who did it.' },
      { type: 'improved', html: '<strong>No &ldquo;resolved&rdquo; mail for handed-over tickets</strong> &mdash; the requester gets the hand-over notice instead of the resolved e-mail and survey. Mail from the other team never gets an automatic &ldquo;Ticket received&rdquo; reply, and their reply on a handed-over ticket is filed as a note instead of reopening it. Reopening a handed-over ticket clears the marker.' },
      { type: 'improved', html: '<strong>API</strong> &mdash; <code>resolvedByKind</code> gains <code>handover</code> (on GET /tickets/{id} and in the ticket.status_changed webhook) for tickets handed over to another team. <code>ticket.handed_over</code> is a Mail Workflows trigger only, not a webhook event.' },
      { type: 'fixed', html: '<strong>Assignment history on old tickets</strong> &mdash; a ticket whose history has two hand-offs in the same second now keeps all of its assignment history instead of stopping at the clash.' },
    ],
  },
  {
    version: '4.4.29-preview',
    date: 'November 26, 2026',
    entries: [
      { type: 'new', html: '<strong>Workspace contacts</strong> &mdash; Settings &rarr; Workspace contacts lets a workspace&rsquo;s admins add people who aren&rsquo;t in the directory (name and e-mail), so they can be picked as requesters or recipients in that workspace. Removing one takes them off the list; their tickets stay as they are.' },
      { type: 'new', html: '<strong>Shares by category, with groups</strong> &mdash; Shares now hold one rule per set of categories, each with its own Off / Shadow / Live switch. A rule can give an internal group a share (for example Juniors take 50% of Vendor Invoices) and split the rest evenly among the others. The preview and &ldquo;How the split worked out&rdquo; show the group&rsquo;s total with each member underneath. Existing shares keep working exactly as before.' },
      { type: 'improved', html: '<strong>My time is roomier</strong> &mdash; the calendar now spans the booking card, the four tiles are Working from home, Appointment, Vacation and Sick (the rest are under More types), and the &ldquo;days left&rdquo; boxes are gone from My time (balances stay on the Overview, now with their year).' },
      { type: 'improved', html: '<strong>Clearing a search is easier</strong> &mdash; on the tickets list the search term shows first, in amber, with its own Clear button, and an old search no longer comes back by itself when you return to the list later.' },
    ],
  },
  {
    version: '4.4.28-preview',
    date: 'November 26, 2026',
    entries: [
      { type: 'improved', html: '<strong>The FreshService switch is easier to find</strong> &mdash; in Settings &rarr; Workspaces each workspace now has a &ldquo;FreshService: Connected / Shadow / Off&rdquo; button beside Native ticketing; it opens the switch.' },
    ],
  },
  {
    version: '4.4.27-preview',
    date: 'November 26, 2026',
    entries: [
      { type: 'new', html: '<strong>Leave types per workspace</strong> &mdash; each team&rsquo;s admin can switch a type off for their own team without hiding it for everyone. Vacation Pulse settings changes are now recorded with who and when.' },
    ],
  },
  {
    version: '4.4.26-preview',
    date: 'November 26, 2026',
    entries: [
      { type: 'new', html: '<strong>Retire Vacation Tracker</strong> &mdash; one switch moves upcoming bookings made there into Vacation Pulse and stops all syncing, so the subscription can end safely. It is in Vacation Pulse &rarr; Settings &rarr; Vacation Tracker (super admins). Bookings made in Vacation Tracker then read &ldquo;Booked in Vacation Tracker&rdquo; and can be changed or cancelled here like any other; past leave stays as it is.' },
      { type: 'fixed', html: '<strong>An empty answer from Vacation Tracker no longer wipes leave</strong> &mdash; if Vacation Tracker ever lists no leave at all, the hourly sync now keeps the leave days it already has instead of removing them.' },
    ],
  },
  {
    version: '4.4.25-preview',
    date: 'November 26, 2026',
    entries: [
      { type: 'fixed', html: '<strong>My time fits mid-size screens</strong> &mdash; on tablets and small laptops the type tiles no longer break &ldquo;Working from home&rdquo; one word per line, the Full day / Morning / Afternoon switch stays on one line, and the summary beside the calendar wraps cleanly.' },
    ],
  },
  {
    version: '4.4.24-preview',
    date: 'November 26, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The API key guide gives the right address</strong> &mdash; the guide you hand to your AI assistant now gives it the API address (api.ticketpulse&hellip;), not the web address, which doesn&rsquo;t answer API calls. Its &ldquo;Full reference&rdquo; link works too. If you saved the guide before, download it again.' },
    ],
  },
  {
    version: '4.4.23-preview',
    date: 'November 26, 2026',
    entries: [
      { type: 'improved', html: '<strong>A new address: ticketpulse.bgcsi.com</strong> &mdash; Ticket Pulse&rsquo;s address is now ticketpulse.bgcsi.com; old links still work and forward you there. You&rsquo;ll be asked to sign in once. Settings saved in your browser (theme, filters) start fresh on the new address.' },
      { type: 'improved', html: '<strong>A normal-sized calendar on My time</strong> &mdash; on computers and tablets the booking calendar is a compact month with the morning/afternoon choice and the summary beside it, and the four common types sit in one row, so the rest of the page stays in view. Phones keep the larger tap-friendly days.' },
    ],
  },
  {
    version: '4.4.22-preview',
    date: 'November 26, 2026',
    entries: [
      { type: 'improved', html: '<strong>My time reads more clearly</strong> &mdash; weekends and holidays are now visibly shaded on the booking calendar in light mode, a site visit&rsquo;s office is its own numbered step (&ldquo;2. Where&rdquo;), Coming up says the day you are back with its date (&ldquo;back Mon 4 Jan&rdquo;), names and dates no longer break across lines, and the &times; says &ldquo;Cancel this request&rdquo;. The &ldquo;Book time away&rdquo; button no longer repeats the form on My time.' },
      { type: 'improved', html: '<strong>Attachments on phones</strong> &mdash; file names and who added them wrap to two lines instead of being cut short, and the date and size stay whole.' },
      { type: 'new', html: '<strong>A warning for a blank ticket number in workflow e-mails</strong> &mdash; when a workflow e-mail uses the FreshService ticket number, which is blank on Ticket Pulse tickets, the editor says so and offers <em>Use ticket number</em>, which swaps in the ticket number in one click.' },
    ],
  },
  {
    version: '4.4.21-preview',
    date: 'November 25, 2026',
    entries: [
      { type: 'improved', html: '<strong>My time, redesigned</strong> &mdash; booking time away is three steps: pick what (your usual types first, the rest under More types), tap a day or two days on the calendar, add a note if needed. One line shows the working days and who approves before you send. A short Coming up list shows what is booked or waiting, each with its details; past and cancelled requests are in History.' },
      { type: 'fixed', html: '<strong>Cancelled requests left Upcoming</strong> &mdash; a cancelled or denied request no longer shows among your upcoming time away.' },
    ],
  },
  {
    version: '4.4.20-preview',
    date: 'November 25, 2026',
    entries: [
      { type: 'new', html: '<strong>FreshService switch, one workspace at a time</strong> &mdash; super admins can set each workspace to Connected, Shadow or Off under Settings &rarr; Workspaces. Shadow counts every FreshService call that Off would stop, so hidden dependencies show up first. Off stops all sync and copies for that workspace, makes its open FreshService tickets Ticket Pulse tickets (all history kept, the old number kept as a reference) and shows closed ones as imported history. Every workspace stays Connected until someone switches it.' },
      { type: 'new', html: '<strong>Remove a file from the Attachments tab</strong> &mdash; the person who added a file, or an admin, can remove it from the Attachments tab after confirming; the ticket&rsquo;s history records who removed what.' },
      { type: 'fixed', html: '<strong>Reminder subjects are never a vendor</strong> &mdash; attachments on a collection reminder (&ldquo;Reminder: 71 Days Outstanding Invoice &hellip;&rdquo;) are named after the company on the invoice, not the reminder&rsquo;s wording.' },
    ],
  },
  {
    version: '4.4.19-preview',
    date: 'November 25, 2026',
    entries: [
      { type: 'fix', html: '<strong>Site visits read right in Vacation Pulse</strong> &mdash; the overview now says &ldquo;1 at home &middot; 1 on a site visit&rdquo; instead of counting a visit to another office as working remotely, and a short bar on the team calendar shows where the person is (&ldquo;Toronto&rdquo;) instead of a cut-off &ldquo;Site visit &middot;&rdquo;.' },
    ],
  },
  {
    version: '4.4.18-preview',
    date: 'November 25, 2026',
    entries: [
      { type: 'new', html: '<strong>Site visits say where</strong> &mdash; booking a site visit in Vacation Pulse now asks &ldquo;Which office?&rdquo; (or another site), and the wallchart, overview and approvals show it as &ldquo;Site visit &middot; Toronto&rdquo;.' },
      { type: 'improved', html: '<strong>Assignment knows where you are</strong> &mdash; on a site-visit day, ticket assignment treats the person as working at the office they are visiting, in that office&rsquo;s time zone, so on-site work there can go to them.' },
      { type: 'fixed', html: '<strong>One booking, counted once</strong> &mdash; the same leave booked in both Vacation Tracker and Vacation Pulse no longer shows or counts twice.' },
    ],
  },
  {
    version: '4.4.17-preview',
    date: 'November 25, 2026',
    entries: [
      { type: 'fixed', html: '<strong>A site visit is work, not time off</strong> &mdash; people booked on a site visit in Vacation Pulse were treated as off by assignment, shares, urgent response and Teams notifications. They now count as working and can be assigned tickets; physio, training and leaving early still count as away.' },
    ],
  },
  {
    version: '4.4.16-preview',
    date: 'November 24, 2026',
    entries: [
      { type: 'improved', html: '<strong>Department and City shown apart</strong> &mdash; a ticket now shows the requester&rsquo;s department (from their Microsoft profile, without the level, so &ldquo;Software III&rdquo; reads Software) and their city as two separate lines, instead of the two run together.' },
      { type: 'new', html: '<strong>Tickets by department</strong> &mdash; a new card on Analytics &rarr; Demand shows how many tickets each department raised in the chosen period, with each department&rsquo;s share, and can switch to cities.' },
      { type: 'new', html: '<strong>Create a workspace</strong> &mdash; super admins can create a new Ticket Pulse workspace from Settings &rarr; Workspaces. It starts with the standard statuses, a General group and your access, and never syncs with FreshService.' },
      { type: 'new', html: '<strong>Forward with the original attachments</strong> &mdash; forwarding a ticket can now include its files, ticked by default, with a box for each so you can leave some out. Files from internal notes stay out unless you add them.' },
      { type: 'new', html: '<strong>Reply to the person you forwarded to</strong> &mdash; when someone answers a forward, their message is labelled as a reply to your forward (not the requester), and a &ldquo;Reply to&rdquo; button writes back to them alone.' },
      { type: 'improved', html: '<strong>Priority alerts explain themselves</strong> &mdash; the alert e-mail sent when a ticket becomes Urgent now has a proper layout with the TP number and a button, every alert sent is listed in the ticket&rsquo;s history with the reason, and workflows that check the priority read the ticket&rsquo;s own priority.' },
      { type: 'fixed', html: '<strong>Source on the FreshService copy</strong> &mdash; a Ticket Pulse ticket&rsquo;s source (phone, walk-up, Teams and so on) is now carried to its FreshService copy instead of always showing Email.' },
      { type: 'new', html: '<strong>Workflow condition: intake mailbox</strong> &mdash; workflows can check which mailbox an e-mail came in through, for example to skip notices for one team mailbox but not another.' },
      { type: 'fixed', html: '<strong>Pictures open at the one you clicked</strong> &mdash; when a message has several pictures with the same file name, clicking one now opens that picture instead of the first.' },
      { type: 'fixed', html: '<strong>Same-day repeats raise priority only for people</strong> &mdash; a second e-mail from a vendor, an automated notice or a monitoring alert no longer raises a ticket&rsquo;s priority; a colleague reporting the same problem again still does.' },
    ],
  },
  {
    version: '4.4.15-preview',
    date: 'November 24, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Dates written day-first</strong> &mdash; when a document says &ldquo;12/11/2026&rdquo; and means 12 November, the attachment&rsquo;s new name now uses 12 November instead of 11 December. A date well after the e-mail arrived is read the other way round when that gives a recent date.' },
      { type: 'improved', html: '<strong>Our own mailboxes are never a ticket&rsquo;s requester</strong> &mdash; creating a ticket from held mail now asks who the ticket is for when it would otherwise be filed under one of our team mailboxes, and every intake path follows the same rule.' },
    ],
  },
  {
    version: '4.4.14-preview',
    date: 'November 24, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Workflow e-mails never go to our own mailboxes</strong> &mdash; a workflow e-mail is no longer sent to any of Ticket Pulse&rsquo;s connected team mailboxes, and an e-mail sent by one of our mailboxes never becomes a new ticket in another. Workflow e-mails are now marked as automatic, so other systems don&rsquo;t answer them either. This stops acknowledgements bouncing between two team mailboxes.' },
      { type: 'improved', html: '<strong>Small fixes</strong> &mdash; invoice numbers printed with spaces (&ldquo;328 9392&rdquo;) appear without them in attachment names; the invoice-matching Shadow report no longer counts a reply that was already filed on its ticket as a disagreement.' },
    ],
  },
  {
    version: '4.4.13-preview',
    date: 'November 24, 2026',
    entries: [
      { type: 'new', html: '<strong>Matching mail by invoice number (Shadow)</strong> &mdash; when an e-mail arrives in Accounting, Ticket Pulse reads its vendor and invoice number and checks whether an open ticket already holds a document with the same vendor and number. For now it only records what it would have matched, so the results can be checked before it is switched on.' },
      { type: 'improved', html: '<strong>Tidier vendor names on attachments</strong> &mdash; vendors written in all capitals read in normal capitals, and a vendor&rsquo;s name written in two languages keeps one.' },
    ],
  },
  {
    version: '4.4.12-preview',
    date: 'November 24, 2026',
    entries: [
      { type: 'new', html: '<strong>Thumbnails on the Attachments tab</strong> &mdash; PDFs show their first page, Word files their opening lines, spreadsheets and CSV files their first rows, and text files and attached e-mails their first lines, instead of just an icon. Thumbnails load as you scroll, a couple at a time, and files over 4 MB (or any file when the device saves data) keep the icon.' },
    ],
  },
  {
    version: '4.4.11-preview',
    date: 'November 24, 2026',
    entries: [
      { type: 'improved', html: '<strong>Attachment names read better</strong> &mdash; the grey line under a renamed file now starts with &ldquo;Named automatically&rdquo; and wraps instead of cutting off; PDFs whose file name or type got mangled in transit (like &ldquo;report.pdf_&rdquo;) are now recognised and named.' },
      { type: 'improved', html: '<strong>Small fixes</strong> &mdash; a long &ldquo;Why this priority&rdquo; note shows two lines with More; the Raised by requester tab and its heading use one name; on a phone, a personal key&rsquo;s &ldquo;from&rdquo; address stays together; red text and red buttons are easier to read in dark mode.' },
    ],
  },
  {
    version: '4.4.10-preview',
    date: 'November 24, 2026',
    entries: [
      { type: 'improved', html: '<strong>&ldquo;Everyone on the original e-mail&rdquo;</strong> &mdash; the workflow recipient once called &ldquo;Original Cc&rsquo;s&rdquo; now reaches the people on the original e-mail&rsquo;s To line as well as Cc (and anyone added to Cc since), leaving out our own mailboxes, our agents, the requester, automated addresses and anything on our own domains that isn&rsquo;t a person. The To line is used only when the e-mail came straight to us with 10 people or fewer. Someone an agent takes off the Cc stops getting workflow mail. &ldquo;Ticket arrived&rdquo; now sees the e-mail&rsquo;s Cc on new tickets.' },
    ],
  },
  {
    version: '4.4.09-preview',
    date: 'November 24, 2026',
    entries: [
      { type: 'improved', html: '<strong>Payment remittances named by the invoice paid</strong> &mdash; when a customer&rsquo;s remittance advice arrives in Accounting, its new name uses the invoice number being paid (the first one when several are paid), not the payment document number.' },
    ],
  },
  {
    version: '4.4.08-preview',
    date: 'November 24, 2026',
    entries: [
      { type: 'new', html: '<strong>Accounting attachments name themselves</strong> &mdash; every document that arrives by e-mail in Accounting is renamed to the vendor, invoice number and date, e.g. &ldquo;Acme Supplies_INV-100234_2026_11_23.pdf&rdquo;, with the original name shown underneath. <strong>Revert</strong> puts the original back for good; <strong>Edit name</strong> fixes a name and teaches the vendor for that sender. Downloads, Download all, the preview and Merge into one PDF use the new name; the stored file and FreshService keep the original.' },
    ],
  },
  {
    version: '4.4.07-preview',
    date: 'November 23, 2026',
    entries: [
      { type: 'fix', html: '<strong>Urgent texts open Ticket Pulse</strong> &mdash; priority and assignment alerts (text, e-mail, WhatsApp, phone call) name the ticket as TP-&hellip; and open it in Ticket Pulse, instead of linking to FreshService.' },
      { type: 'new', html: '<strong>Who changed the priority, and why</strong> &mdash; every priority change writes a History line saying who changed it, from what, to what and how (the requester&rsquo;s status link, an agent, the AI, a workflow or the API), and the ticket shows a quiet &ldquo;Why this priority&rdquo; line. In Assignment Review the AI&rsquo;s earlier signals are labelled once a person has changed the priority, and a new Raised by requester tab lists tickets the AI rated Medium or Low that the requester then raised.' },
      { type: 'fix', html: '<strong>Held e-mail digest switch for every workspace admin</strong> &mdash; Mail &amp; alerts now shows the switch to workspace admins, not only super admins.' },
      { type: 'new', html: '<strong>Merge attachments into one PDF</strong> &mdash; tick files on the Attachments tab, set the order and name, and save one PDF (PDFs and pictures). The originals stay.' },
      { type: 'improved', html: '<strong>&ldquo;Can&rsquo;t work at all&rdquo; is High</strong> &mdash; the AI rates one person who can&rsquo;t sign in or is locked out as High, even with no outage. The same problem reported again by the same person on the same day goes up one level (never to Urgent after hours), and a person&rsquo;s own change always wins.' },
      { type: 'improved', html: '<strong>Fairer level matching</strong> &mdash; Level match no longer moves a ticket to someone with 5 or more extra open tickets for a one-ticket difference today, says the real reason for each move, and counts &ldquo;today&rdquo; the same way everywhere. Same-day follow-ups from one person show who would get them (Shadow).' },
    ],
  },
  {
    version: '4.4.06-preview',
    date: 'November 23, 2026',
    entries: [
      { type: 'fix', html: '<strong>Personal API keys read cleanly</strong> &mdash; the admin list of everyone&rsquo;s keys no longer cuts off key names or breaks dates and addresses mid-phrase; ended keys are no longer faded and say their status once; the expiry choice is its own width, and long links in the AI guide wrap on a phone.' },
    ],
  },
  {
    version: '4.4.05-preview',
    date: 'November 23, 2026',
    entries: [
      { type: 'new', html: '<strong>Personal API keys</strong> &mdash; people an admin gives API access can make one key of their own on their Profile page. The key acts as them: replies go out under their name, with their signature and the app&rsquo;s template, and the thread notes &ldquo;Sent with API key&rdquo;. It can only do what they can do in the app, and stops working if their access changes. A guide on the same page tells their AI assistant how to write replies the app can format, with no signature of its own.' },
      { type: 'new', html: '<strong>API access, per person</strong> &mdash; admins choose who may have a personal key under Settings &rarr; API Keys, and see everyone&rsquo;s keys there, with when each was last used and from where; they can switch a key off or revoke it. Removing someone from API access, or offboarding them, revokes their key. Every change is in Access history.' },
    ],
  },
  {
    version: '4.4.04-preview',
    date: 'November 22, 2026',
    entries: [
      { type: 'improved', html: '<strong>Mail triage files more on its own</strong> &mdash; a held follow-up e-mail now becomes a new ticket when the AI is &ldquo;likely&rdquo; (other held mail still needs &ldquo;sure&rdquo;), and a follow-up the AI can&rsquo;t place, or that points at a finished ticket, becomes a new ticket linked to that ticket with a short note, instead of waiting for a person. Adding to an open ticket at &ldquo;likely&rdquo; still waits for a person, every protective rule still applies, and everything can be undone for 14 days. A seven-digit project number no longer counts as a matching reference; dashed invoice numbers do.' },
      { type: 'fix', html: '<strong>Accounting&rsquo;s workflow e-mails leave from the right team mailbox</strong> &mdash; a workflow e-mail about a ticket now comes from that ticket&rsquo;s team mailbox (AR tickets from the AR address), like agent replies, and replies come back to it. The workflow Preview shows the From address. Workspaces with one mailbox are unchanged.' },
      { type: 'new', html: '<strong>A warning before replying to an automated sender</strong> &mdash; when the requester is a no-reply address or an integration that doesn&rsquo;t read replies, a line above the reply box says so and suggests a private note.' },
      { type: 'improved', html: '<strong>Inline answers in the quoted history</strong> &mdash; when an agent replies, the quoted earlier message now includes the requester&rsquo;s answers typed inline.' },
      { type: 'fix', html: '<strong>Company-wide settings for super admins only</strong> &mdash; the FreshService key, mail and text-message providers, sync and dashboard refresh can only be changed by a super admin; other admins can see them but not change them. Secret values are masked for everyone.' },
      { type: 'fix', html: '<strong>No-reply addresses off Bcc too</strong> &mdash; automated addresses are taken off a workflow&rsquo;s own Bcc; the &ldquo;copy me&rdquo; Bcc is never affected.' },
    ],
  },
  {
    version: '4.4.03-preview',
    date: 'November 20, 2026',
    entries: [
      { type: 'new', html: '<strong>Answers typed inline are kept</strong> &mdash; when a requester answers under each of your questions in the quoted part of their e-mail (often highlighted), the answers now appear under the reply as &ldquo;Answered inline&rdquo;, each under the question it answers, and go to the FreshService copy too. Before, only the short top line was kept. The full e-mail is saved and opens from the message&rsquo;s &ldquo;&hellip;&rdquo; menu &rarr; View the original e-mail.' },
      { type: 'fix', html: '<strong>Approvals end when the ticket closes</strong> &mdash; an approval still waiting when its ticket is closed now ends as &ldquo;No longer needed: the ticket was closed&rdquo;, quietly: no e-mails, and its Teams card and page say nothing is needed. A decision made at the same moment is refused instead of overriding it.' },
    ],
  },
  {
    version: '4.4.02-preview',
    date: 'November 20, 2026',
    entries: [
      { type: 'fix', html: '<strong>E-mail buttons work in the Outlook desktop app</strong> &mdash; the &ldquo;Check status&rdquo;, &ldquo;Raise urgency&rdquo;, &ldquo;Request support&rdquo; and &ldquo;Rate your support&rdquo; buttons in Ticket Pulse e-mails could not be clicked in Outlook on Windows: each button was one link wrapped around a whole block, which that Outlook ignores. Each part of a button (picture, words and arrow) now carries its own link, so the whole button clicks everywhere. The buttons look the same.' },
    ],
  },
  {
    version: '4.4.01-preview',
    date: 'November 20, 2026',
    entries: [
      { type: 'added', html: '<strong>Access history.</strong> Settings &rarr; Members now ends with a history of who changed whose role, changes to the super admin list, and every API key and OAuth client created, changed, switched off, revoked or deleted. It is newest first and searchable by person or key name. Until now the only record was a server log that disappears after a few days.' },
      { type: 'added', html: '<strong>Alerts for new API keys.</strong> When someone creates an API key or OAuth client, gives one a new secret, or switches one back on, the workspace&rsquo;s admins and the super admins get an e-mail: who did it, what it can do, whether it&rsquo;s locked to an IP address, and when it expires.' },
    ],
  },
  {
    version: '4.3.99-preview',
    date: 'November 19, 2026',
    entries: [
      { type: 'new', html: '<strong>&ldquo;All done, thanks&rdquo; on a waiting ticket can resolve it</strong> &mdash; when a requester replies to a ticket in Pending Response and clearly confirms it&rsquo;s done, the reopen workflow can set it to Resolved with a private note quoting the reply, instead of reopening it. Replies with a next step, a question or anything unclear still reopen. Off / Shadow / Live on the reopen workflow&rsquo;s condition step; IT runs it in Shadow first. Only Ticket Pulse-born tickets are resolved.' },
      { type: 'improved', html: '<strong>One survey row in Teams, and everyone&rsquo;s results for admins only</strong> &mdash; &ldquo;The requester rates my ticket in the survey&rdquo; is folded into &ldquo;A survey result comes in&rdquo; (your earlier choice carries over, Teams by default), and only workspace admins can choose everyone&rsquo;s results. (QA 11-19 #1)' },
      { type: 'new', html: '<strong>Let chosen agents see the Dashboard</strong> &mdash; Settings &rarr; Members has a &ldquo;Can see the Dashboard&rdquo; switch per agent. They get the Dashboard and the technician pages, read only; nothing else about their access changes. (QA 11-19 #2)' },
      { type: 'fix', html: '<strong>Workspace settings stay with their workspace</strong> &mdash; an admin of one workspace can no longer change another workspace&rsquo;s settings through the general settings screen.' },
    ],
  },
  {
    version: '4.3.98-preview',
    date: 'November 18, 2026',
    entries: [
      { type: 'new', html: '<strong>Custom e-mail addresses in Cc and Bcc</strong> &mdash; a workflow&rsquo;s Recipients step now has its own custom-address box under To, Cc and Bcc, so a fixed address can be copied or blind-copied, not only sent to. Existing workflows send exactly as before; up to 25 custom addresses in all, with a running total, and &ldquo;Name &lt;address&gt;&rdquo; pastes are cleaned. (QA 11-18 #1)' },
      { type: 'new', html: '<strong>Paste a list into Tasks</strong> &mdash; pasting several lines into the task box offers to add one task per line, with a preview. Bullets and numbering are stripped, and headings like &ldquo;Floor 6:&rdquo; are kept in front of the lines under them. The assignee, due date and reminder apply to every task; up to 50 at a time, and a run can be stopped. (QA 11-18 #3)' },
      { type: 'fix', html: '<strong>The header search no longer collides with the Live status on laptops</strong> &mdash; on narrower screens the search folds into an icon (or press /) that opens a full-width search over the header, the Live status keeps its place and drops the clock, and nothing overlaps or scrolls sideways. (QA 11-18 #4)' },
      { type: 'improved', html: '<strong>One look for Shadow switches</strong> &mdash; on Assignment Review &rarr; Level match, Level match and Time zone fit now use the same Off / Shadow / Live switch, the same one-line status under it and the same &ldquo;would have moved&rdquo; list.' },
    ],
  },
  {
    version: '4.3.97-preview',
    date: 'November 18, 2026',
    entries: [
      { type: 'fix', html: '<strong>Alert and integration senders are never e-mailed</strong> &mdash; approval questions, answers and verdict copies skip a requester marked unattended (BST, Simorgh, Sentinel and other monitoring senders), and a FreshService-lane reply to one is refused with a hint to add a private note instead. The old auto-response skips them too.' },
    ],
  },
  {
    version: '4.3.96-preview',
    date: 'November 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Job titles come from Entra everywhere.</strong> Search results, Teams ticket cards, approvals and the requester picker showed the old FreshService title after a promotion, while the requester page showed the new one. Entra&rsquo;s title now wins wherever a title is shown, and a department that only repeats the title is shown once.' },
    ],
  },
  {
    version: '4.3.95-preview',
    date: 'November 17, 2026',
    entries: [
      { type: 'new', html: '<strong>Closer time zones break near-ties in assignment</strong> &mdash; when the AI&rsquo;s pick is 3 or more hours from the requester and someone with nearly the same skill and score is at least 2 hours closer, that person can be put first. The requester&rsquo;s time zone comes from their office city (not FreshService&rsquo;s default &ldquo;Pacific&rdquo;). Off / Shadow / Live per workspace in Assignment Review &rarr; Level match; it never moves a pick made by an escalation, urgent-response or share rule, and never on site work. (QA 11-17 #1)' },
      { type: 'new', html: '<strong>More than one digest a day</strong> &mdash; Settings &rarr; Teams can now hold up to four digest times (for example 9:00 AM and 3:00 PM PT). Each person turns on the extra times they want in their own Teams notifications; a later digest lists only what&rsquo;s new since the earlier one, and nothing is sent when nothing is new. (QA 11-17 #2)' },
      { type: 'new', html: '<strong>&ldquo;You&rsquo;re on call this week&rdquo;</strong> &mdash; with the new switch in Settings &rarr; Teams on, the person on call gets one Teams message when their on-call week starts, with the dates and times. Someone covering part of a week is told about their stretch. Each person can turn it off. (QA 11-17 #3)' },
      { type: 'new', html: '<strong>Survey results in Teams</strong> &mdash; a new row, &ldquo;A survey result comes in&rdquo; (Teams / Digest / Off), shows the rating, the comment, the ticket and who handled it. Everyone gets results for their own tickets; admins and reviewers can choose everyone&rsquo;s. Ticket Pulse surveys and FreshService CSAT both count. Offered once the workspace switch in Settings &rarr; Teams is on. (QA 11-17 #4)' },
    ],
  },
  {
    version: '4.3.94-preview',
    date: 'November 17, 2026',
    entries: [
      { type: 'fix', html: '<strong>Escalations only go to someone with the skill</strong> &mdash; when nobody more advanced is at work, an escalated ticket now goes only to a person with at least a recorded skill in the ticket&rsquo;s area (basic or better) &mdash; on the ticket&rsquo;s own subcategory when it has one, since a rating on the broad area alone isn&rsquo;t enough. If nobody at work has one, it waits for a coordinator as before. 4.3.93 could hand an escalation to someone with no skill there.' },
    ],
  },
  {
    version: '4.3.93-preview',
    date: 'November 17, 2026',
    entries: [
      { type: 'fix', html: '<strong>Escalated tickets no longer wait for nobody</strong> &mdash; when an agent hands a ticket back with &ldquo;Escalate to Advanced Troubleshooting Team&rdquo; and nobody more advanced in that area is at work, the ticket now goes to the most suitable person who is at work (the AI&rsquo;s best pick among people who didn&rsquo;t hand it back) instead of waiting in Assignment Review as a suggestion. The run and the review card say so. It still waits for a coordinator only when nobody suitable is at work at all.' },
    ],
  },
  {
    version: '4.3.92-preview',
    date: 'November 17, 2026',
    entries: [
      { type: 'new', html: '<strong>Accounting&rsquo;s shared calendar now fills Vacation Pulse</strong> &mdash; time away on a team&rsquo;s shared calendar (the one Settings &rarr; Shared Calendar already reads every hour) becomes approved Vacation Pulse entries, marked &ldquo;From the shared calendar&rdquo;: vacation, appointments, working from home, with part-day hours kept. Nothing is e-mailed or sent for approval; tentative and private entries are skipped; anything booked in Vacation Pulse itself is never touched, and a cancel made there sticks. Vacation Pulse &rarr; Admin &rarr; Import has an Off / Shadow / Live switch per workspace, the last run&rsquo;s counts and the names on the calendar that don&rsquo;t match anyone. (QA 11-16 #4)' },
    ],
  },
  {
    version: '4.3.91-preview',
    date: 'November 16, 2026',
    entries: [
      { type: 'fix', html: '<strong>Forwards look like forwards</strong> &mdash; a forwarded ticket appears in the conversation as &ldquo;Forwarded to &hellip;&rdquo; (still hidden from the requester), not as an internal note. Links in the forward, and in the earlier messages it carries, now survive into the e-mail and the ticket. (QA 11-16 #1)' },
      { type: 'new', html: '<strong>Attach files when forwarding</strong> &mdash; Forward has the same Attach button, drag-and-drop and paste as Reply; the files go with the forwarded e-mail and stay on the ticket. (QA 11-16 #2)' },
      { type: 'fix', html: '<strong>All your pasted screenshots are kept</strong> &mdash; a message can now carry up to 20 files (was 5, and the rest were silently dropped), a ticket up to 100, and anything that can&rsquo;t be added is shown in red before you send instead of disappearing. (QA 11-16 #3)' },
      { type: 'fix', html: '<strong>Replies leave from the team&rsquo;s own mailbox</strong> &mdash; in a workspace with one mailbox per team (Accounting: AP and AR), a reply goes out from the mailbox of the ticket&rsquo;s group, so an AR ticket is answered from the AR address. (QA 11-16 #6)' },
      { type: 'improved', html: '<strong>A friendlier after-hours page</strong> &mdash; the page behind &ldquo;Raise urgency&rdquo; after hours is redesigned: &ldquo;We&rsquo;re out of the office until 5 AM&rdquo;, one question (&ldquo;Is this high priority?&rdquo;) with a clear red &ldquo;Contact after-hours support&rdquo; button and an &ldquo;It can wait until morning&rdquo; choice, and the hours as a plain table with the current row marked. It shows the ticket&rsquo;s own number (TP-&hellip;), says PT instead of PDT, and no longer names any staff.' },
    ],
  },
  {
    version: '4.3.90-preview',
    date: 'November 16, 2026',
    entries: [
      { type: 'fix', html: '<strong>After-hours alerts open the ticket in Ticket Pulse</strong> &mdash; the text (and e-mail, WhatsApp and voice message) that pages the after-hours contacts named the ticket by its FreshService copy&rsquo;s number and linked to FreshService. It now gives the ticket&rsquo;s own reference (TP-12591) and opens it in Ticket Pulse, where the team works it.' },
    ],
  },
  {
    version: '4.3.89-preview',
    date: 'November 16, 2026',
    entries: [
      { type: 'new', html: '<strong>Machine senders: addresses workflows never e-mail</strong> &mdash; Settings &rarr; Mail Workflows has a list of senders that are machines, not people (an HR system&rsquo;s new-hire notices, a security tool&rsquo;s alerts, no-reply addresses). Their tickets still open and get assigned as usual, but no acknowledgement, &ldquo;resolved&rdquo; or reminder e-mail goes to them. An entry is one address, a whole domain, or a word in the address&rsquo;s name (like <em>noreply</em>); a box tests any address against the list. Until a workspace saves its own list, the usual no-reply and mail-daemon names apply.' },
    ],
  },
  {
    version: '4.3.88-preview',
    date: 'November 16, 2026',
    entries: [
      { type: 'fix', html: '<strong>No &ldquo;we received your ticket&rdquo; e-mail for a ticket that is already closed</strong> &mdash; when an agent opens a ticket for someone and closes it within a few minutes (a call handled on the spot), the &ldquo;Ticket ready&rdquo; workflows no longer run, so the requester is not told it was received and assigned after it was already done.' },
    ],
  },
  {
    version: '4.3.87-preview',
    date: 'November 16, 2026',
    entries: [
      { type: 'fix', html: '<strong>E-mailed files are no longer dropped when the e-mail also has pictures in it</strong> &mdash; on the helpdesk mailboxes, an e-mail with a picture in its body (often just a signature logo) could lose a real attachment such as an invoice PDF: Outlook marks every attachment in a way Ticket Pulse took for &ldquo;unused inline picture&rdquo;. Every real attachment is kept now; only pictures that sit in the body and are not shown are left out, as before.' },
    ],
  },
  {
    version: '4.3.86-preview',
    date: 'November 16, 2026',
    entries: [
      { type: 'fix', html: '<strong>&ldquo;Request after-hours support&rdquo; now pages the person on call</strong> &mdash; the after-hours e-mail shows the on-call person&rsquo;s number, but pressing the button only alerted the fixed list in Urgent escalation. Whoever is on call at that moment (covers included) is now paged as well. Someone on leave with nobody covering is not.' },
      { type: 'improved', html: '<strong>After-hours alerts always text</strong> &mdash; the people paged for after-hours support get the text message even if their own SMS switch is off, as long as their phone is verified. Business-hours urgency still follows each person&rsquo;s settings.' },
      { type: 'fix', html: '<strong>One urgent incident pages once</strong> &mdash; an automatic after-hours page for a ticket that already paged in the last hour (the same window as the requester&rsquo;s button) is skipped, so a re-run or a flapping alert does not text the on-call person again and again.' },
    ],
  },
  {
    version: '4.3.85-preview',
    date: 'November 16, 2026',
    entries: [
      { type: 'new', html: '<strong>Copy someone on workflow e-mails (Bcc)</strong> &mdash; Settings &rarr; Mail Workflows has a new line at the top: pick a person, how long (1 day to 30 days) and every workflow or chosen ones, and they get a Bcc of every e-mail those workflows actually send in this workspace. No workflow is edited, Shadow e-mails are not copied, and it stops by itself on the date. Each e-mail&rsquo;s record shows who was copied.' },
      { type: 'fix', html: '<strong>Bcc stays Bcc on the mailbox lane</strong> &mdash; when a workspace sends from its own mailbox, a Bcc on a workflow e-mail used to be sent as a Cc, so everyone on the mail saw it. It is now a real Bcc.' },
    ],
  },
  {
    version: '4.3.84-preview',
    date: 'November 16, 2026',
    entries: [
      { type: 'fix', html: '<strong>A second reply to an old closed ticket no longer starts a second new ticket</strong> &mdash; when someone replies again to the same old ticket within 7 days, and the ticket their first reply started is still open, the new reply is added to that ticket instead of starting another one. The old ticket stays closed and says where the reply went.' },
      { type: 'new', html: '<strong>New workflow condition: Closed as a duplicate or merged</strong> &mdash; true when the ticket was closed as a duplicate of, or merged into, another ticket (by grouping or by a person). Use it to keep the &ldquo;your ticket is resolved&rdquo; e-mail from going to someone whose request continues on another ticket.' },
    ],
  },
  {
    version: '4.3.83-preview',
    date: 'November 16, 2026',
    entries: [
      { type: 'fix', html: '<strong>Phone: the More menu on a ticket stays on screen</strong> &mdash; on a phone the <strong>&middot;&middot;&middot;</strong> button can wrap to the start of its own row, and its menu then opened off the left edge of the screen. The menu now opens toward whichever side has room.' },
      { type: 'improvement', html: '<strong>Teams daily digest reads on a phone</strong> &mdash; each ticket in the &ldquo;Your tickets today&rdquo; card used three narrow columns, so on a phone a subject showed only a dozen letters (&ldquo;Customiz&hellip;&rdquo;). Each ticket is now two full-width lines: the subject (up to two lines), then its priority, reference and due date, with overdue ones in red. The count labels (Open, Overdue, Due today) are no longer cut off. Tapping a ticket still opens it.' },
    ],
  },
  {
    version: '4.3.82-preview',
    date: 'November 16, 2026',
    entries: [
      { type: 'fix', html: '<strong>A ticket whose FreshService copy was marked Spam is no longer pushed to FreshService again and again</strong> &mdash; FreshService refuses any change to a copy in Spam, and Ticket Pulse kept re-sending its own status and agent every hour, each attempt failing. It now leaves such a copy alone, and a refused update stops at the first try.' },
    ],
  },
  {
    version: '4.3.81-preview',
    date: 'November 15, 2026',
    entries: [
      { type: 'feature', html: '<strong>Vacation Pulse: a new Overview page</strong> &mdash; the page now ranks people by how much they affect the team. <strong>Away</strong> (off all day) comes first with the day the person is back, then <strong>out for part of the day</strong> (appointments and half days, with the hours). Working from home or on site is a small count at the bottom of each day, because those people are still reachable. Days already past are no longer listed.' },
      { type: 'feature', html: '<strong>The week as columns</strong> &mdash; one column per day with how many of the team are in. A vacation of several days is one bar across the top instead of a row per day. Arrows move to the week before or after. On a phone the days stack.' },
      { type: 'feature', html: '<strong>Your time and the team pulse</strong> &mdash; the top of the page shows your next time away, your balances in words (&ldquo;16 over&rdquo;, &ldquo;5 left&rdquo;, never a negative number), and one-click buttons that open the booking form on that leave type. Beside it, a bar per working day for the next four weeks shows how many people are away, with the busiest day named.' },
      { type: 'improvement', html: '<strong>Waiting for you, and what is coming up</strong> &mdash; approvers see the requests waiting for them on the Overview, each with the reason it needs a person. <em>Away after this week</em> lists the next absences. Vacation Pulse also has its own emblem and pictograms.' },
    ],
  },
  {
    version: '4.3.79-preview',
    date: 'November 15, 2026',
    entries: [
      { type: 'improved', html: '<strong>One place decides what a reply does to a closed ticket: the workflow</strong> &mdash; the built-in rule that kept a ticket closed when someone answered a workflow e-mail is gone, and so are the reopen switches in Settings &rarr; Ticket Ops &rarr; <em>When a requester replies</em> (the owner-away and new-request switches stay). Each workspace&rsquo;s <strong>Reopen on requester reply</strong> workflow now decides. Mail review&rsquo;s <em>Add without reopening</em> still keeps a ticket closed.' },
      { type: 'new', html: '<strong>New reply conditions</strong> &mdash; <em>Reply sent by</em> (Requester, Someone Cc&rsquo;d, Someone a workflow e-mailed, Someone else; the requester is also recognised under another of their addresses), <em>Time since the ticket closed</em>, <em>Reopened by replies in the last 24 hours</em>, and <em>Reply reads as</em> (Thanks, Out-of-office, Still not fixed, New request, Question, Other reply). The reading runs only when a workflow asks for it; if it fails, the reply counts as a real reply and the ticket reopens.' },
      { type: 'new', html: '<strong>Two switches on the reopen step</strong> &mdash; <em>Don&rsquo;t reopen on a thank-you or out-of-office reply</em> (for every close, Auto-help&rsquo;s included; an out-of-office is caught at any status) and <em>Stop after 3 reopens by replies in a day</em>. Both are on in the ready-made workflow.' },
      { type: 'new', html: '<strong>New step: New ticket from this reply</strong> &mdash; instead of reopening, start a new ticket from the reply, linked to the old one, which stays closed and says where the reply went. For example: closed more than 14 days ago &rarr; new ticket, otherwise reopen.' },
      { type: 'new', html: '<strong>&ldquo;Why didn&rsquo;t this reopen?&rdquo;</strong> &mdash; a reply that leaves a closed ticket closed now writes one private line saying why: a thank-you, an out-of-office, a condition (in its own words, with the workflow&rsquo;s name), the loop guard, or no reopen workflow. Never mirrored, no e-mail.' },
      { type: 'improved', html: '<strong>The workflow editor shows only the conditions that fit the trigger</strong>, offers a one-click update for older reopen workflows (saved as a draft, never published by itself), warns when two workflows both reopen on a reply or none does, and lets you <strong>try a reply workflow on a past reply</strong>: pick a ticket and one of its replies and see whether it would reopen, stay closed or start a new ticket. Durations are entered as a number and a unit.' },
      { type: 'new', html: '<strong>Who else is on the ticket, impossible to miss</strong> &mdash; a larger eye with the number of people, then &ldquo;Sam Ortiz is here&rdquo; or &ldquo;Sam and 2 others are here&rdquo;, and who is writing a reply. When someone arrives the eye opens once; when someone leaves it closes and says &ldquo;Sam left&rdquo; for a few seconds. Click it for the list. It follows the app&rsquo;s motion setting and is read out to screen readers.' },
      { type: 'new', html: '<strong>&ldquo;Mentions me&rdquo; filter on the Tickets page</strong> &mdash; combine it with any other filter or search; choose <em>Not opened yet</em> or <em>All</em>, and 30 days, 90 days or any time. Rows that mention you show an @; hover it to see who and when.' },
      { type: 'improved', html: '<strong>The AI review queue clears itself</strong> &mdash; a suggestion waiting for review is settled when its ticket gets an owner some other way, is resolved or closed, deleted, or marked spam or noise. Nothing is assigned and nobody is told. Admins get a one-time <em>Clear settled items</em> button in Assignment Review for the backlog.' },
      { type: 'improved', html: '<strong>Teams: see who can&rsquo;t get cards</strong> &mdash; Settings &rarr; Teams shows each person as Connected, Disconnected or Blocked by Teams policy, with a count at the top; each person sees the same on their own Teams page, with what to ask their Teams admin. After 3 blocked sends in a row, Teams sending pauses for a day.' },
      { type: 'new', html: '<strong>A morning reminder of time-away requests waiting for you</strong> &mdash; approvers get one Teams card each working day at 9:00 AM (their own time zone) listing the requests still waiting, the urgent ones first. It stops by itself once each is decided; when Teams can&rsquo;t reach you, it comes by e-mail.' },
      { type: 'improved', html: '<strong>Availability is now called Vacation Pulse</strong> &mdash; the same section, the same links (<em>/availability</em> still works, <em>/vacation-pulse</em> too). Inside, time away is still &ldquo;time away&rdquo;, so a sick day is never called a vacation.' },
    ],
  },
  {
    version: '4.3.78-preview',
    date: 'November 13, 2026',
    entries: [
      { type: 'fix', html: '<strong>Onboarding: a new hire is no longer left with no tickets when the office&rsquo;s person has left</strong> &mdash; a Toronto new hire on 13 Nov got a family with no children: the only person on the Toronto list had left the company, so both tickets were refused and never created. Now someone who has been deactivated is skipped. If nobody on an office&rsquo;s list is active, the tickets go to the &ldquo;any other office&rdquo; people in turn, and the Activity line says so. If an owner is still refused for any reason, the ticket is created with no owner and AI routing picks one, instead of not being created.' },
      { type: 'fix', html: '<strong>Onboarding: a family that ended up empty can be organised again</strong> &mdash; a new-hire or departure notice whose tickets all failed now shows under <strong>People &rarr; Not organised yet</strong>, and <strong>Organise now</strong> creates the missing tickets.' },
    ],
  },
  {
    version: '4.3.77-preview',
    date: 'November 12, 2026',
    entries: [
      { type: 'new', html: '<strong>Switch off the held e-mail digest for yourself</strong> &mdash; the 8:00 AM e-mail listing a workspace&rsquo;s held e-mail goes to its admins. Each admin can now switch it off for themselves, per workspace, in Mail &amp; alerts &rarr; <em>Held e-mail digest</em>; the others keep getting it. The digest itself now says where to switch it off.' },
      { type: 'new', html: '<strong>Workflows can tell a reply to a workflow e-mail</strong> &mdash; the &ldquo;Requester replied&rdquo; trigger has two new conditions: <em>Reply answers a workflow e-mail</em> (true when an e-mail a workflow sent is anywhere in the reply&rsquo;s thread, also in a reply-all chain) and <em>Workflow whose e-mail was answered</em>. For example, a reopen workflow can leave a ticket closed when the requester only answered a completion e-mail.' },
      { type: 'improved', html: '<strong>Tags on the new-ticket form and in macros</strong> &mdash; picked tags show in the field, the rest are behind a search box with Browse all, so a workspace with 200 tags no longer fills the screen. The Tags filter on the Tickets page scrolls inside its own section.' },
    ],
  },
  {
    version: '4.3.76-preview',
    date: 'November 12, 2026',
    entries: [
      { type: 'feature', html: '<strong>Writing help in the composer (AI)</strong> &mdash; a new <strong>AI</strong> button under the reply and note editor. Select part of what you wrote, or leave nothing selected to take the whole draft, and pick one: <em>Fix spelling and grammar</em>, <em>Make it shorter</em>, <em>Friendlier</em>, <em>More formal</em>, <em>Translate to English</em>, <em>Translate to French</em>, or, in a reply, <em>Turn my notes into a reply</em>. The suggestion appears under the editor and nothing changes until you choose <strong>Replace</strong> or <strong>Add below</strong>; after a replace, <strong>Put my text back</strong> restores what you had. It never sends anything. It works in the classic and the new editor.' },
      { type: 'feature', html: '<strong>What the AI sees, and how to switch it off</strong> &mdash; only the text you picked, the ticket subject, and the requester&rsquo;s first name for a greeting. E-mail addresses and long numbers in your text are held back and put back in place afterwards. The rest of the conversation is not sent. Each person can hide the button: the keyboard icon under the editor (or <strong>?</strong>) &rarr; <strong>Writing help (AI)</strong>. It runs on the economy model with its own cost line (<em>Composer Writing Help</em>) and a limit of 12 rewrites a minute and 200 a day per person.' },
      { type: 'feature', html: '<strong>Your draft follows you to another computer</strong> &mdash; an unsent reply or note is now also kept on the server, a moment after you stop typing. Open the same ticket on another computer and it is there (&ldquo;Picked up the draft you started on another computer&rdquo;). Sending or clearing it removes it everywhere. If both computers hold different unsent text, the one in front of you wins. Only you can read your drafts. Attached files and drafts with very large pasted pictures still stay on the computer where you added them.' },
    ],
  },
  {
    version: '4.3.75-preview',
    date: 'November 12, 2026',
    entries: [
      { type: 'fix', html: '<strong>The composer switches are now remembered</strong> &mdash; the personal switches added this week (single-letter keys, <em>5 seconds to undo a reply</em>, <em>New editor</em>, <em>Complete as I type</em>, and the status used last by Send and set status) worked until the page was reloaded and then went back to their defaults. The server was not saving them. It does now, per person and per workspace, so a switch you set stays set.' },
    ],
  },
  {
    version: '4.3.74-preview',
    date: 'November 12, 2026',
    entries: [
      { type: 'new', html: '<strong>Complete as I type, if you want it</strong> &mdash; a second switch under <em>New editor</em> (press <strong>?</strong> on a ticket). With it on, the editor offers the rest of a sentence in grey as you type. The offers come from the workspace templates and quick notes and from what you yourself have sent before; there is no AI in it. <strong>Tab</strong> takes the offer (so does the right arrow), <strong>Ctrl+Right</strong> takes one word, <strong>Esc</strong> waves it away, and typing on ignores it. Your own phrases are kept in your browser only, the requester&rsquo;s first name is swapped for whoever the ticket is for, and <em>Forget them</em> clears the list. It is off unless you switch it on.' },
      { type: 'improved', html: '<strong>The new editor now works for replies too</strong> &mdash; if you switched on <em>New editor</em>, replies to requesters use it as well as internal notes, and typing <strong>/</strong> in a reply searches the reply templates (with the requester&rsquo;s name filled in). People who have not switched it on keep the classic editor everywhere.' },
    ],
  },
  {
    version: '4.3.73-preview',
    date: 'November 11, 2026',
    entries: [
      { type: 'fix', html: '<strong>Undo send: leaving the ticket no longer leaves the reply unsent</strong> &mdash; with <em>5 seconds to undo a reply</em> switched on, going to another ticket or page during the wait left the reply behind as a draft. It is now sent as you leave, and a message says so. If the browser tab is closed during the wait, the reply cannot be sent; when you next open the ticket, a line above the editor says <em>This reply was not sent</em>, with a <em>Send it now</em> button. The countdown also sits beside the Send button now, where it is easier to see.' },
    ],
  },
  {
    version: '4.3.72-preview',
    date: 'November 11, 2026',
    entries: [
      { type: 'fix', html: '<strong>A link to a ticket&rsquo;s preview opens the preview</strong> &mdash; a Tickets link ending in <em>?peek=</em> and a ticket number, opened in a new tab or from a bookmark, showed the list without the preview. The page was putting your last filters back and dropping the preview from the address while doing so. The filters still come back, and the preview now opens on top of them.' },
    ],
  },
  {
    version: '4.3.71-preview',
    date: 'November 11, 2026',
    entries: [
      { type: 'improved', html: '<strong>Mail review: the Waiting list is a table, like Approvals</strong> &mdash; each held e-mail is one row in four columns: who it is <em>From</em>, the <em>E-mail</em> (subject over the first lines), the <em>AI suggestion</em> with its reason and the buttons right under it, and when it was <em>Received</em>. Before, everything was stacked in one block and was hard to scan. On a phone the same cells stack.' },
      { type: 'fix', html: '<strong>Mail review: the ticket number opens the ticket</strong> &mdash; the link on a suggestion (for example <em>Add to #244230</em>) opened a preview address that did not load in a new tab. It now opens the ticket page itself, in a new tab, so the review list stays where it was.' },
    ],
  },
  {
    version: '4.3.70-preview',
    date: 'November 11, 2026',
    entries: [
      { type: 'new', html: '<strong>A new editor to try, for internal notes</strong> &mdash; press <strong>?</strong> on a ticket (or the keyboard button under the editor) and switch on <em>New editor</em>. Internal notes then use it; replies to requesters stay on the classic editor for now. Type <strong>/</strong> to search and insert a quick note. Markdown works as you type: <strong>**bold**</strong>, <strong>-</strong> for a list, <strong>&gt;</strong> for a quote, three backticks for a code block. Undo and redo have buttons and work properly, links can be edited or removed, and there is strikethrough. Pasting from Excel, Outlook and code editors, @mentions and pasted pictures behave as before. It is off unless you switch it on, and the same switch puts the classic editor back.' },
    ],
  },
  {
    version: '4.3.69-preview',
    date: 'November 11, 2026',
    entries: [
      { type: 'improved', html: '<strong>Mail review: the AI&rsquo;s suggestions are closer to what a person would do</strong> &mdash; after its first day in Shadow we compared every suggestion with a hand-made answer and tuned it. An e-mail a colleague copied to the team mailbox is now treated as something to track (added to the matching ticket, or a new ticket for the person it was written to) instead of &ldquo;No ticket needed&rdquo;. When several tickets are about the same invoice it picks the newest one with the same subject. It now says <em>sure</em> when the link is one you can see for yourself, such as the same invoice number or the same e-mail thread; before, it never did, so nothing would have been applied once switched On. Still in Shadow: nothing is applied until an admin switches it On.' },
      { type: 'fix', html: '<strong>Mail review: a ticket from the HR mailbox is no longer hidden from the suggestions</strong> &mdash; outside the workspace that runs onboarding and offboarding, a ticket whose requester is the HR mailbox was left out of the list the AI chooses from, so a follow-up to it was suggested as a new ticket. Onboarding and offboarding tickets themselves are still never offered.' },
      { type: 'improved', html: '<strong>Mail review: reasons name tickets the way you do</strong> &mdash; a reason now says <em>TP-11819</em> or <em>#249102</em>, never an internal number.' },
    ],
  },
  {
    version: '4.3.68-preview',
    date: 'November 11, 2026',
    entries: [
      { type: 'new', html: '<strong>See when someone else is writing on the ticket</strong> &mdash; if a colleague has started a reply or a note on the ticket you have open, a line above the editor says so (&ldquo;Sam is writing a reply on this ticket right now&rdquo;), so two people do not answer the same requester. Nothing is stored; it shows only while they are typing.' },
      { type: 'new', html: '<strong>Undo send, if you want it</strong> &mdash; in the arrow menu beside Send reply there is a switch, <em>5 seconds to undo a reply</em>. With it on, a reply waits five seconds with an Undo button; press Send again (or Ctrl+Enter) to send at once. It is off unless you turn it on, it is remembered for you, and internal notes never wait.' },
      { type: 'new', html: '<strong>Quote part of a message in your reply</strong> &mdash; select some text in the description or the conversation and a <em>Quote in reply</em> button appears; it drops the text into the editor as a quote.' },
      { type: 'new', html: '<strong>Drag files onto the editor, and an emoji button</strong> &mdash; drop files anywhere on the reply box to attach them (the same limits as Attach). The smiley button beside Attach opens a small set of emoji.' },
      { type: 'improved', html: '<strong>Templates: search, and they land where your cursor is</strong> &mdash; with more than five templates the list gets a search box (Enter picks the first match). A template added to a draft now goes in at the cursor instead of at the end.' },
    ],
  },
  {
    version: '4.3.67-preview',
    date: 'November 11, 2026',
    entries: [
      { type: 'new', html: '<strong>A bigger editor that keeps the ticket beside it</strong> &mdash; press <strong>Ctrl+Shift+F</strong> (or the arrows button on the editor) and the reply box moves to the right half of the screen, full height, while the ticket and its conversation stay readable and scrollable on the left. Esc puts it back. On a small screen it opens as a full sheet, as before.' },
      { type: 'new', html: '<strong>Keys for replying</strong> &mdash; on a ticket, <strong>R</strong> starts a reply and <strong>N</strong> an internal note; <strong>?</strong> shows the list of keys. They only work when you are not typing in a box, and the list has a switch to turn the single-letter keys off for yourself.' },
      { type: 'new', html: '<strong>Send and set the status in one go</strong> &mdash; the arrow beside Send reply (and Add note) sends and then moves the ticket to the status you pick: Pending, Resolved, Closed and so on. <strong>Ctrl+Shift+Enter</strong> does it with the status you used last. FreshService tickets still ask you to confirm the status change.' },
      { type: 'improved', html: '<strong>Harder to send a note to the requester by mistake</strong> &mdash; an internal note now says &ldquo;only your team sees this&rdquo; beside the buttons. If you write as a note and then switch to Reply, a line says the text will be e-mailed to the requester, with a button to keep it as a note. A reply that contains an @mention (those only exist in notes) is held until you confirm it.' },
    ],
  },
  {
    version: '4.3.66-preview',
    date: 'November 11, 2026',
    entries: [
      { type: 'fix', html: '<strong>&ldquo;A new unassigned ticket arrives in my groups&rdquo; reaches Ticket Pulse groups</strong> &mdash; the Teams notice only looked for the ticket&rsquo;s FreshService group, so tickets that start in Ticket Pulse (all of Project Accounting&rsquo;s) found nobody to tell. It now goes to the active agents in the ticket&rsquo;s FreshService or Ticket Pulse group, and phone notifications follow the same list. Settings &rarr; Teams also gets a Priority for this notice for the whole workspace (it was High and above unless each person changed it).' },
      { type: 'fix', html: '<strong>Mail &amp; alerts shows the workspace you are in</strong> &mdash; the Teams section always showed your first workspace without saying so, which is why it could read &ldquo;Workspace default: Off&rdquo; after an admin turned a notice on elsewhere. It now says &ldquo;Settings for &hellip;&rdquo;, and when you are not an active agent in the workspace on screen it says so and what to do.' },
      { type: 'new', html: '<strong>Sorting and filters on On/Offboarding</strong> &mdash; every column on People sorts: Person A&ndash;Z then Z&ndash;A, Date earliest then furthest, and Type, Children, With and Status the same way; a third click goes back to the usual order. Above the table, search a name or location and pick an agent or location; &ldquo;Showing N of M&rdquo; and Clear appear while a filter is on. Your browser remembers both.' },
    ],
  },
  {
    version: '4.3.65-preview',
    date: 'November 11, 2026',
    entries: [
      { type: 'new', html: '<strong>Mail review, with an AI that suggests where each held e-mail belongs</strong> &mdash; Tickets &rarr; <em>Mail review</em> replaces the held e-mail pop-up. Each e-mail Ticket Pulse could not file is one row, with a suggestion in plain words: <em>Add to #249132 (Closed 27 Oct) &rarr; reopens it</em>, <em>New ticket for &hellip;</em>, or <em>No ticket needed</em>, how sure the AI is (sure, likely, unsure) and a one-line reason. Accept it, pick another ticket, or decide yourself; every action can be undone from the <em>Done</em> tab. The <em>Log</em> tab shows every judgement, what people did with it, and how often they agree. It starts in <strong>Shadow</strong>: suggestions are shown and nothing is applied until an admin switches it On in Settings &rarr; Ticket Mailboxes. Even then it only acts when it is sure, only adds to a ticket or makes a new one, never discards mail, and never acts on automated senders.' },
      { type: 'new', html: '<strong>A mailbox can have other addresses</strong> &mdash; Settings &rarr; Ticket Mailboxes &rarr; <em>Also known as</em>. When people write to a public address that delivers into a connected mailbox, list it there. Before, an agent who copied that address on an Outlook e-mail had the e-mail held, because Ticket Pulse did not recognise the address as the mailbox.' },
      { type: 'improved', html: '<strong>Follow-ups go to the ticket they belong to</strong> &mdash; when an agent&rsquo;s e-mail, or a requester&rsquo;s reply, matches an existing ticket by subject or by an invoice or reference number, even a closed one, it is held as <em>Looks like a follow-up to an existing ticket</em> with the candidates listed, instead of quietly becoming a new ticket. A held e-mail written by an agent is added as the agent&rsquo;s own reply; it no longer reopens the ticket as if the requester had written.' },
      { type: 'fix', html: '<strong>Separate invoices are no longer held as look-alikes</strong> &mdash; several e-mails from one sender whose subjects differ only by an invoice or reference number each become their own ticket. Real alert storms are still held: the same subject from the 4th, and the same wording with different numbers from the 11th.' },
      { type: 'improved', html: '<strong>The held e-mail digest reads like it should</strong> &mdash; people are listed as people (it used to call them &ldquo;devices&rdquo;), each with the reason their mail was held, times are 12-hour, and an <em>Open Mail review</em> button goes straight to the page.' },
      { type: 'fix', html: '<strong>Automated senders are never e-mailed by workflows</strong> &mdash; a requester marked as an unattended mailbox (an alert or integration sender) was meant to be skipped by workflow e-mails, but the mark was lost on the way. Nothing was sent, because the workflows concerned were still in mock mode; it is now skipped for real.' },
    ],
  },
  {
    version: '4.3.64-preview',
    date: 'November 10, 2026',
    entries: [
      { type: 'fix', html: '<strong>Someone switched off in FreshService is switched off here too</strong> &mdash; when an agent was deactivated in FreshService, Ticket Pulse kept them active, so the assignment AI could still suggest them and they still showed in pickers and load counts. The agent sync now switches them off as well, and names each one in the log. It only ever switches people off: turning someone back on in FreshService never re-enables them here.' },
      { type: 'fix', html: '<strong>An emoji no longer sends a new e-mail to an old ticket</strong> &mdash; Outlook writes a smiley as a number code (&ldquo;&amp;#128522;&rdquo;), and Ticket Pulse read that as FreshService ticket #128522, so a new request for a monitor landed on a 2022 ticket and reopened it. Emoji codes are now read as emoji. And a new e-mail that only mentions a ticket closed long ago becomes a new ticket linked to the old one, also when the number is in the body and also for tickets brought in by the history import.' },
    ],
  },
  {
    version: '4.3.63-preview',
    date: 'November 9, 2026',
    entries: [
      { type: 'fix', html: '<strong>Vacation Tracker changes reach Availability within 15 minutes</strong> &mdash; the copy from Vacation Tracker into Availability ran only after the hourly leave sync, and was skipped whenever that sync was busy, so a work-from-home day or a cancellation could wait until someone pressed Import. It now runs on its own every 15 minutes, one run at a time, and Settings &rarr; Import shows when it last ran.' },
      { type: 'new', html: '<strong>Cancel a Vacation Tracker leave from Availability</strong> &mdash; an approved, upcoming leave that came from Vacation Tracker now has Cancel too. Ticket Pulse cancels it in Vacation Tracker as well where it can, and says so plainly when it can&rsquo;t; a leave cancelled here is never brought back by the next import.' },
      { type: 'fix', html: '<strong>Replies to workflow e-mails land on their ticket, and a closed ticket stays closed</strong> &mdash; a project manager answering a BST completion e-mail was held as &ldquo;answers mail Ticket Pulse never saw&rdquo;. Ticket Pulse now recognises answers to the e-mails its workflows send, records them in the conversation, and leaves a closed ticket closed (its FreshService copy gets the answer as a note, so it doesn&rsquo;t reopen either).' },
      { type: 'improved', html: '<strong>&ldquo;Recently resolved&rdquo; is now &ldquo;Recently closed&rdquo;</strong> &mdash; the view always counted closed tickets too; the name now says so, in every workspace. Old links still work.' },
      { type: 'fix', html: '<strong>Combined tickets stay findable and keep their files</strong> &mdash; when Ticket Pulse combines a duplicate into another ticket, the duplicate&rsquo;s files are now copied onto the ticket that stays open, and typing its number (TP-11639, say) always finds it, with &ldquo;Combined into TP-11638&rdquo; and a link. A manual merge and a reply redirected from a closed copy bring their files along the same way.' },
      { type: 'improved', html: '<strong>Search includes conversations by default</strong> &mdash; the &ldquo;Include conversations&rdquo; box is now ticked unless you turned it off yourself.' },
      { type: 'new', html: '<strong>An &ldquo;All unresolved&rdquo; view</strong> &mdash; every ticket that is not resolved or closed, for everyone and for no one, right under All tickets.' },
      { type: 'new', html: '<strong>Meeting invites don&rsquo;t become tickets</strong> &mdash; a plain meeting invitation or reply sent to a Ticket Pulse mailbox is set aside in Held e-mail instead of becoming a ticket, where a person can still turn it into one. A forwarded invite with a question in it still becomes a ticket, without the invite&rsquo;s attendee list on Cc; any new ticket carries at most 10 Cc addresses. (Health &amp; Safety&rsquo;s mail still arrives through FreshService, so this covers it once that mailbox moves to Ticket Pulse.)' },
      { type: 'new', html: '<strong>Macros from the bulk-select bar</strong> &mdash; select several tickets, pick a macro, see what it will do on each, and apply it to all of them. Every ticket gets its own reply and its own history line.' },
      { type: 'fix', html: '<strong>A burst of different e-mails from one sender is no longer held</strong> &mdash; Ticket Pulse held the fourth new e-mail from one sender in a few minutes, which stopped nine Corporate Traveller invoices on 9 Nov. It now holds only look-alike mail (the same subject over and over, like a looping alert), with a high safety limit for anything else.' },
      { type: 'improved', html: '<strong>&ldquo;Unmatched replies&rdquo; is now &ldquo;Held e-mail&rdquo;</strong> &mdash; the list holds more than replies (bursts, meeting invites, mail that could not be filed), so the button and its window now say &ldquo;Held e-mail&rdquo;.' },
      { type: 'fix', html: '<strong>An HR leave change moves the existing leave ticket</strong> &mdash; when HR changed a return date, Ticket Pulse treated the notice as a new leave and dated it to the leave&rsquo;s start, months in the past, so nothing was parked and the original leave ticket kept the old return date. A change notice now re-parks the person&rsquo;s leave ticket to the new return date, notes it on both, and closes the notice into it.' },
    ],
  },
  {
    version: '4.3.62-preview',
    date: 'November 9, 2026',
    entries: [
      { type: 'new', html: '<strong>Change a time-away request while it waits</strong> &mdash; a request that is still waiting for approval now has a Change button on My time. Asked for Thursday and Friday and now only need Friday? Change it there, without cancelling and booking again. It stays the same request: the rules check it again (a change can now be approved on the spot, still wait, or be refused, in which case nothing changes), and your approvers get an e-mail with what it was and what it is now. Approved requests still need a cancel and a new booking.' },
      { type: 'improved', html: '<strong>A clearer booking form</strong> &mdash; the leave types are a short list to tick instead of a dropdown; <em>Today</em>, <em>Tomorrow</em> and <em>Next week</em> fill in the dates; full day, morning or afternoon is one switch; and a strip of the days shows which ones count, with weekends and holidays struck through. A waiting request now says who it is waiting for.' },
      { type: 'new', html: '<strong>A number on Availability when time away waits for you</strong> &mdash; like Approvals, the Availability entry in the side rail shows a red count of the time-away requests waiting for your decision. It updates when you decide one, when you come back to the tab, and every few minutes.' },
    ],
  },
  {
    version: '4.3.61-preview',
    date: 'November 9, 2026',
    entries: [
      { type: 'fix', html: '<strong>A parked ticket keeps a due date someone set</strong> &mdash; when a parked Ticket Pulse ticket woke up, its due date was moved later by the time it had been parked. That is right for a due date the SLA works out, but it also moved dates a person or an HR notice had set: a transfer due on 2 Nov showed as due on 9 Nov, and nothing in the history said so. A date someone set now stays put, and when an SLA date does move, the ticket&rsquo;s activity says by how much.' },
    ],
  },
  {
    version: '4.3.60-preview',
    date: 'November 9, 2026',
    entries: [
      { type: 'fix', html: '<strong>Macros keep the reply subject you typed</strong> &mdash; a reply subject of exactly <em>[{{ticket.ref}}] {{ticket.subject}}</em> was emptied every time the macro was saved or opened, because it means the usual reply subject. It now stays in the field with a line saying so; the mail it sends is the same.' },
      { type: 'fix', html: '<strong>Files from FreshService tickets show up, closed ones included</strong> &mdash; files on a FreshService ticket&rsquo;s first e-mail (an invoice PDF, say) were only fetched for open tickets, so closed ones showed no attachments. Opening any FreshService ticket now brings its files and conversation, at most once every six hours per ticket.' },
      { type: 'new', html: '<strong>A proper preview for PDFs and e-mails</strong> &mdash; PDFs open in a viewer with a page rail down the side, page numbers, zoom, fit to width and full screen, whatever the file was labelled as. E-mail files (.eml and Outlook .msg) open as e-mails with their header, message and attached files. Old Word (.doc), PowerPoint and zip files say plainly that they need a download.' },
      { type: 'new', html: '<strong>Shares shows who was or will be away</strong> &mdash; Assignment &rarr; Shares has an Away column: working days away in the period you picked and in the next 14 days. A long absence is flagged, and a sentence under the table says how much of the gap it explains.' },
      { type: 'new', html: '<strong>Download all attachments as one zip</strong> &mdash; the Attachments tab has a Download all button when a ticket has two or more files. It zips what the tab is showing, shows its progress, can be cancelled, and lists any file it could not fetch in missing-files.txt.' },
    ],
  },
  {
    version: '4.3.59-preview',
    date: 'November 9, 2026',
    entries: [
      { type: 'fix', html: '<strong>Vendor mail sent through a mailing service becomes a ticket again</strong> &mdash; when a mail is sent by one person on behalf of another, Ticket Pulse treats the actual writer as the requester. It also did that when a company sends its mail through a mailing service, which stamps its own relay address on the message, so the relay address became the requester and the ticket could not be created (the mail waited in the hold queue instead). The writer is now only credited when both addresses belong to the same organisation; otherwise the address the mail is from stays the requester.' },
    ],
  },
  {
    version: '4.3.58-preview',
    date: 'November 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>Old IT tickets get their conversations faster</strong> &mdash; IT&rsquo;s FreshService history now goes back to November 2014 (about 52,000 more tickets). Their replies, notes and attachments are fetched in the background; on Saturdays and Sundays, while FreshService is quiet, that now runs twice as fast. It still slows down by itself whenever FreshService gets busy.' },
    ],
  },
  {
    version: '4.3.57-preview',
    date: 'November 7, 2026',
    entries: [
      { type: 'fix', html: '<strong>FreshService copies no longer stall when FreshService is busy</strong> &mdash; when Ticket Pulse had to wait its turn to talk to FreshService and the wait ran out, the request was never sent, but the copy counted it as a real failure: it used up one of its tries and waited longer and longer before trying again. On Saturday morning a new Accounting ticket waited an hour and a half for its FreshService copy this way. A wait that runs out now just tries again on the next round, as it was meant to.' },
    ],
  },
  {
    version: '4.3.56-preview',
    date: 'November 6, 2026',
    entries: [
      { type: 'improved', html: '<strong>FreshService copies reply from the right support address</strong> &mdash; when Ticket Pulse makes the FreshService copy of a ticket, it now tells FreshService which support address the copy belongs to, by its group (Accounts Payable &rarr; APTickets@, Accounts Receivable &rarr; ARTickets@). Without it FreshService used its default address, so a reply on an Accounts Receivable copy would have gone out as Accounts Payable. Set per workspace; nothing changes where it is not set.' },
    ],
  },
  {
    version: '4.3.55-preview',
    date: 'November 6, 2026',
    entries: [
      { type: 'improved', html: '<strong>Replies to Accounting&rsquo;s FreshService mails find their ticket</strong> &mdash; Accounting&rsquo;s FreshService numbers its tickets <em>[CASE-251037]</em>. Ticket Pulse can now read that number in a reply&rsquo;s subject the way it already reads IT&rsquo;s <em>[INC-&hellip;]</em> and <em>[#SR-&hellip;]</em>, so a reply lands on its ticket instead of opening a new one. It is read only in a workspace that says it uses that prefix, so a vendor&rsquo;s own &ldquo;Case #CASE-249123&rdquo; sent to IT never lands on an IT ticket. This prepares the AP Tickets mailbox to move to Ticket Pulse; nothing changes for Accounting until that switch.' },
    ],
  },
  {
    version: '4.3.54-preview',
    date: 'November 6, 2026',
    entries: [
      { type: 'fix', html: '<strong>Macros can close Security tickets</strong> &mdash; a macro that files a ticket under Security and then closes it (the phishing-report kind) failed at its last step, because closing a Security ticket needs a resolution reason. A <em>Set status</em> step that closes a ticket now has a <em>Resolution reason</em> picker (False positive, Benign / expected and the rest), and the macro passes it on. Without one, the preview says up front that the close will be skipped on Security tickets, instead of the step failing.' },
    ],
  },
  {
    version: '4.3.53-preview',
    date: 'November 5, 2026',
    entries: [
      { type: 'fix', html: '<strong>The Overdue card no longer counts answered FreshService tickets</strong> &mdash; a FreshService ticket whose first-response time had passed stayed &ldquo;Overdue&rdquo; for months even after someone answered it in FreshService, because a reply sent there never told Ticket Pulse. Now only Ticket Pulse tickets count as late on their first response; a FreshService ticket is overdue when its due date passes, whether or not it has been answered (Ticket Pulse cannot tell). In IT the card goes from 21 to 14: the 7 that drop off were only late on a first reply, so this is a change in how the card counts, not work getting done. Hover the card to see how it counts. The Due today card, the Overdue list and the row&rsquo;s Overdue / Response due marker follow the same rule.' },
      { type: 'new', html: '<strong>Filter by when a ticket was resolved</strong> &mdash; a link can now open &ldquo;resolved in the last 7 days&rdquo;: <code>?resolvedFrom=2026-10-29</code> (and <code>resolvedTo</code>). It shows as a <em>Resolved since 29 Oct</em> chip you can remove, and it works with the Resolved card and with a person. The daily brief&rsquo;s &ldquo;out in the last 7 days&rdquo; link uses it, so its number and its list agree.' },
    ],
  },
  {
    version: '4.3.52-preview',
    date: 'November 5, 2026',
    entries: [
      { type: 'fixed', html: '<strong>API contacts lookup</strong> works again. <code>GET /contacts</code> and <code>GET /contacts/{id}</code> answered with an error on every call, and so did the new requester-e-mail filter on ticket lists and search. They filtered people by workspace, but people are shared by every workspace.' },
    ],
  },
  {
    version: '4.3.51-preview',
    date: 'November 5, 2026',
    entries: [
      { type: 'added', html: '<strong>API read limits.</strong> Each OAuth client in Settings &rarr; API now has <em>Read limits</em>. Pick the categories it must never see, and those tickets don&rsquo;t exist for it: lists, search and ticket reads answer as if they were missing. You can also switch off private notes. Ticket Pulse enforces both; the integration can&rsquo;t widen them.' },
      { type: 'added', html: '<strong>API search</strong> by keyword now takes the same filters as the ticket list (type, status, dates, requester or agent e-mail) and pages through results. Each hit says where it matched and shows a short preview of the description. Every ticket the API returns now carries its link in Ticket Pulse.' },
    ],
  },
  {
    version: '4.3.50-preview',
    date: 'November 5, 2026',
    entries: [
      { type: 'new', html: '<strong>Ask Ticket Pulse in Teams, in plain words (Shadow in IT)</strong> &mdash; write to the Ticket Pulse bot the way you would ask a colleague: <em>&ldquo;what approvals are waiting for me?&rdquo;</em>, <em>&ldquo;any time-off requests I need to look at?&rdquo;</em>, <em>&ldquo;what&rsquo;s overdue on my plate?&rdquo;</em>, <em>&ldquo;where is TP-1560?&rdquo;</em>, <em>&ldquo;who is away today?&rdquo;</em>. It only reads, and only what you can already see in Ticket Pulse; approving stays on the card buttons, one at a time, with a confirm. IT starts in <em>Shadow</em>: you get the ready-made answer cards, and the AI&rsquo;s answer is only logged so we can check it before anyone sees it. Every other workspace is off. Settings &rarr; Teams has the mode (Off, Shadow, Pilot, On), the pilot people and the monthly cap ($25 by default).' },
      { type: 'improved', html: '<strong>A question to the bot no longer becomes a ticket</strong> &mdash; any message of 60 characters or more used to be offered as a new ticket, so a long question got <em>&ldquo;Create a ticket?&rdquo;</em>. Questions now get an answer, clear requests still get the ticket offer, and when it is not clear the bot asks: <em>&ldquo;Is this a request for IT, or a question for me?&rdquo;</em>' },
      { type: 'new', html: '<strong>Your own switch, and your own history</strong> &mdash; on the Teams connect page, <em>Ask Ticket Pulse in Teams (advanced)</em> is on for everyone and anyone can switch it off for themselves. <em>My Teams questions</em> on the same page lists what you asked and what came back, for the last 180 days; you and super admins can see it.' },
    ],
  },
  {
    version: '4.3.49-preview',
    date: 'November 5, 2026',
    entries: [
      { type: 'improved', html: '<strong>Offboarding: the main ticket is due 3 business days after the last day</strong> &mdash; instead of a week of calendar days, so it never lands on a weekend or holiday. When HR tells IT after the person has already left, it is 3 business days after the notice. The laptop, phone and iPad tickets keep 5 business days from the notice. Comings &amp; Goings &rarr; Settings has the number.' },
      { type: 'improved', html: '<strong>The main onboarding or offboarding ticket gets its category</strong> &mdash; the ticket that holds the laptop, phone and account tickets is now <em>Onboarding &amp; Offboarding &rsaquo; Onboarding</em> or <em>&rsaquo; Offboarding</em>, set from the family it belongs to. A category a person chose is never changed.' },
      { type: 'improved', html: '<strong>An Outlook reply counts as &ldquo;Agent replied to requester&rdquo;</strong> &mdash; when an agent answers from Outlook, workflows on that trigger now run, a parked ticket wakes up, and the ticket&rsquo;s owner gets the usual Teams update, just as for a reply written in Ticket Pulse. The reply is never sent twice: a workflow step that would e-mail the requester the same reply again is skipped, and the agent is not told about their own reply.' },
      { type: 'improved', html: '<strong>Macros run in the order you set</strong> &mdash; a status change no longer jumps to the end. If a reply comes after a Close step, the preview says so: the reply is still sent, and the ticket stays closed.' },
      { type: 'new', html: '<strong>See your workflow drafts</strong> &mdash; Settings &rarr; Mail Workflows marks each workflow with changes that are not live yet (<em>Unpublished changes &middot; saved Thu 5 Nov, 3:12 PM by &hellip;</em>, or <em>Never published</em>), and a new <em>Drafts</em> tab shows only those. Changes kept only in your browser show as <em>Unsaved on this computer</em>, with Open and Discard. Opening a workflow with unpublished changes says so at the top, with a Publish button.' },
      { type: 'improved', html: '<strong>Board cards show when a ticket was opened</strong> &mdash; a small <em>Opened Tue 20 Oct</em> (or <em>2 h ago</em>) on the requester line.' },
      { type: 'improved', html: '<strong>Activity: the AI&rsquo;s confidence, and no test runs</strong> &mdash; open the AI&rsquo;s assignment line to see how sure it was (<em>Confidence 82 % &middot; 3 people considered</em>). Workflow test runs from the editor no longer appear in a ticket&rsquo;s Activity; they stay in the editor&rsquo;s own run list.' },
    ],
  },
  {
    version: '4.3.48-preview',
    date: 'November 5, 2026',
    entries: [
      { type: 'improved', html: '<strong>One switch everywhere in Settings</strong> &mdash; the on/off switches came in three sizes and six colours (blue, orange, red&hellip;), which meant nothing. Every switch is now the same: blue when on, a clear grey when off, in light and dark. Clicking a setting&rsquo;s name toggles it too. Where a colour used to hint at something, the words now say it: <em>Writes to FreshService</em> on the four write-back settings, and <em>Shadow</em> or <em>Live</em> next to dry-run modes (&ldquo;Dry-Run Mode&rdquo; is now &ldquo;Shadow mode&rdquo;). The Mail Workflows editor and Availability use the same switch.' },
      { type: 'new', html: '<strong>Macros have their own Settings tab, and do much more</strong> &mdash; Settings &rarr; Macros. A macro is now a list of steps that run in order: reply to the requester, add an internal note, set the status, priority, category and subcategory, group, assignee (including &ldquo;the person applying it&rdquo;), type, add tags, set a due date, or fill a custom field. The reply and note editors take pictures (paste a screenshot or upload) and variables such as the requester&rsquo;s first name, the ticket number, the subject and your own first name. On a ticket, the Macros button shows exactly what will happen before anything runs. Every step goes the normal way, so the history, the FreshService copy and the requester&rsquo;s e-mail behave as if you did it by hand. A reply left without a subject uses the workspace&rsquo;s usual reply subject, so the thread stays together. On a FreshService ticket only what Ticket Pulse can already change there is applied, and the preview says what is skipped. A reply to an alert sender (BST, Sentinel and the like) is never sent.' },
      { type: 'new', html: '<strong>The workflow editor protects your work</strong> &mdash; with unsaved changes, leaving the editor (All workflows, the side rail, the browser&rsquo;s Back) asks first: <em>Keep editing</em>, <em>Save draft and leave</em> or <em>Discard</em>. Closing or reloading the tab gets the browser&rsquo;s own warning. Your changes are also kept on this computer every few seconds; open the workflow again and a line offers <em>Unsaved changes from 3:12 PM &middot; Restore &middot; Discard</em>. If someone saved the workflow since, it says so and never restores on its own.' },
      { type: 'fix', html: '<strong>Availability shows only enabled members</strong> &mdash; a disabled member, super admin or not, saw themselves in their workspace&rsquo;s Overview, wallchart, calendar, balances and history, and counted in &ldquo;of N people&rdquo;. They no longer do. Their own bookings are kept, and their requests still waiting for a decision still show in Approvals.' },
      { type: 'fix', html: '<strong>An Outlook reply counts as the first response</strong> &mdash; when an agent answers a ticket&rsquo;s e-mail from Outlook (reply-all to the requester and the team mailbox), the reply already landed on the ticket, but the ticket still looked unanswered: first-response times and SLAs ignored it. It now counts, at the time Outlook delivered it, exactly like a reply written in Ticket Pulse. Nothing is sent twice.' },
      { type: 'improved', html: '<strong>&ldquo;Find a filter&rdquo; finds the options</strong> &mdash; typing in the Tickets filter search used to match only section names, so <em>Overdue</em> found nothing. It now looks inside every section: <em>overdue</em> opens Due and shows Overdue, <em>high</em> finds the priority, <em>noise</em> finds the Noise &amp; spam view, and a person&rsquo;s or category&rsquo;s name opens that list with the search filled in. Escape puts the rail back the way it was.' },
      { type: 'fix', html: '<strong>Sorting no longer blanks the list</strong> &mdash; clicking a column heading, a filter, the page size or 7/30/90 days swapped the whole list for a spinner, so the page jumped and you lost your place. The rows now stay where they are (dimmed for a moment, still clickable) and the new order slides in. A quick second sort always wins. The Board view keeps its cards the same way.' },
      { type: 'fix', html: '<strong>Close takes you back to your filtered list</strong> &mdash; opening a ticket from a filtered list (for example your Open, overdue tickets), switching to another tab on the ticket and then closing it landed on the plain ticket list with every filter gone. Close, Delete and Back now return to the list you came from, also after a reload or the next/previous arrows.' },
      { type: 'fix', html: '<strong>Onboarding and offboarding tickets get their category</strong> &mdash; tickets made by Comings &amp; Goings (laptop, phone and iPad returns, account disabling, user creation and workstation setup) and the HR notices themselves came in <em>Uncategorized</em>. Each now gets the category the team already uses, set in Comings &amp; Goings &rarr; Settings, and the AI leaves it alone.' },
      { type: 'fix', html: '<strong>Offboarding tickets are no longer overdue on arrival</strong> &mdash; an offboarding HR announced after the person had already left (TP-11340) was due at 5 PM the same afternoon. The main offboarding ticket is now due a week after the last day (after the fact: a week after the notice), and the laptop, phone and iPad tickets get 5 business days from the notice, skipping weekends and holidays. Both are set in Comings &amp; Goings &rarr; Settings.' },
      { type: 'improved', html: '<strong>The ticket&rsquo;s date stands out, the number steps back</strong> &mdash; the ticket page now says <em>Created Tue 20 Oct, 9:14 AM &middot; 16 days ago by &hellip;</em> in normal-size text, in Pacific time (hover for the year). The TP number is smaller and quieter, and still copies with a click. Last activity shows once instead of twice.' },
      { type: 'improved', html: '<strong>A thinner ticket header</strong> &mdash; <em>Also for</em> moved out of its own row into the requester&rsquo;s name row, as a small button with the number of people, so the header is shorter. On narrower screens <em>Mark as solution</em> moves into <em>More</em>.' },
      { type: 'improved', html: '<strong>The Activity tab, one line per event</strong> &mdash; each event is one line: the time, a picture of who did it, what changed with an arrow from before to after, and the reason. Click a line for the details. Who did it is now right: a ticket Ticket Pulse AI assigned to you says <em>Ticket Pulse AI &middot; assigned &rarr; you</em>, not that you took it. Workflow runs now show up, including Shadow runs (&ldquo;nothing sent&rdquo;) and skipped ones, and so do applied macros. With machine activity shown, every action is its own line. On a phone each event takes two short lines so nothing is cut off.' },
      { type: 'improved', html: '<strong>Pick an assignee with the keyboard</strong> &mdash; in the assignee list, type a few letters and press Enter to assign the first match, or use the arrow keys, Home and End. Escape closes the list. The away warning and the &ldquo;why are you moving it?&rdquo; question still come up. The requester picker works the same way.' },
    ],
  },
  {
    version: '4.3.47-preview',
    date: 'November 4, 2026',
    entries: [
      { type: 'fix', html: '<strong>FreshService tags no longer flood your tag list</strong> &mdash; in Field Equipment, every tag on a FreshService ticket used to become a new Ticket Pulse tag, so the list grew by 255, most used once or twice. Now a FreshService tag is copied onto a ticket only when your workspace already has a tag of that name. To bring a FreshService tag across, create a tag with the same name in Settings &rarr; Tags and the tickets pick it up as they sync. Nothing changes in FreshService.' },
    ],
  },
  {
    version: '4.3.46-preview',
    date: 'November 4, 2026',
    entries: [
      { type: 'improved', html: '<strong>Retire Resolved covers workflows too</strong> &mdash; in a workspace that retired Resolved, a workflow step that sets Resolved now closes the ticket straight away, as a person, the API or FreshService already did. Before, the ticket sat in Resolved for a few minutes until the clean-up closed it, so its status changed twice. Tools that send Resolved through the API (Simorgh, the BST watchdog, ContinuIT) need no change: their tickets are stored as Closed.' },
    ],
  },
  {
    version: '4.3.45-preview',
    date: 'November 3, 2026',
    entries: [
      { type: 'new', html: '<strong>Ticket number first in e-mail subjects</strong> &mdash; Settings &rarr; Ticket Ops &rarr; <em>Ticket number in e-mail subjects</em> chooses where the number goes: <em>Re: [TP-1560] Adding Aissa to Rental Vehicle Queries</em> or, as before, at the end. Outlook groups a conversation by its subject, so with the number first every mail about one ticket can sit together, and a long subject no longer hides the number. Replies and approval e-mails follow the setting; replies still find their ticket either way. IT uses <em>Before</em>.' },
      { type: 'new', html: '<strong>One subject for workflow e-mails</strong> &mdash; a new workflow variable, <code>{{ ticket.mailSubject }}</code>, gives the same subject the replies use (<em>[TP-1560] Adding Aissa&hellip;</em>). Used as a workflow e-mail&rsquo;s subject, it is kept even when the AI writes the e-mail, so the mail groups with the replies. IT&rsquo;s e-mail workflows now use it.' },
    ],
  },
  {
    version: '4.3.44-preview',
    date: 'November 2, 2026',
    entries: [
      { type: 'improved', html: '<strong>The Closed card is grey</strong> &mdash; it was green, the same family as <em>Open</em>, so the two ends of a ticket&rsquo;s life looked alike side by side. It is now the quiet grey of the other finished-ticket cards.' },
    ],
  },
  {
    version: '4.3.43-preview',
    date: 'November 2, 2026',
    entries: [
      { type: 'new', html: '<strong>A Closed quick filter card</strong> &mdash; Settings &rarr; Ticket Ops &rarr; Quick filter cards now offers <em>Closed</em>, which shows closed tickets only. The <em>Resolved</em> card counts Resolved and Closed together, which reads oddly in a workspace that retired Resolved; swap it for Closed there.' },
      { type: 'improved', html: '<strong>Readable times in workflow e-mails</strong> &mdash; <code>{{ ticket.createdAt }}</code> and every other time in a workflow e-mail, Teams message or note used to print as <em>2026-10-28T19:34:41.799Z</em>. It now prints <em>Wed 28 Oct 2026, 12:34 PM PT</em>, on the workspace&rsquo;s own clock. For another zone write <code>{{ ticket.createdAt | local_time: &quot;America/Edmonton&quot; }}</code> (MT); <code>| raw</code> keeps the old form. Only a value that is a time and nothing else changes: a subject or alert title with a time inside it prints as it is. Custom-field values, conditions and webhook payloads are unchanged; a workflow note read back through the API shows the readable time too.' },
    ],
  },
  {
    version: '4.3.42-preview',
    date: 'October 31, 2026',
    entries: [
      { type: 'fix', html: '<strong>Book time away pulses four times, then stops</strong> &mdash; the glow around the button kept going and made the page grow, so a scroll bar flickered. It now pulses four times when the page opens and stays still after that, and the page no longer moves.' },
    ],
  },
  {
    version: '4.3.41-preview',
    date: 'October 31, 2026',
    entries: [
      { type: 'new', html: '<strong>See who is away before you assign</strong> &mdash; in every assignee list, someone with a full day off shows <em>Away &middot; back Mon 16 Nov</em> beside their name. Picking them asks first: <em>&ldquo;Sam is away from Mon 2 Nov to Fri 13 Nov (9 working days) and back Mon 16 Nov. Assign this ticket anyway?&rdquo;</em> It looks at the next working moment: during business hours that is today, in the evening or at the weekend it is the next working day, so on a Sunday you are only asked about someone who is off on Monday. The same goes for the phone assign sheet and for assigning several tickets at once. Working from home, site visits and half days do not count as away.' },
      { type: 'improved', html: '<strong>@mentions show who is away</strong> &mdash; when you type <code>@</code> in a note, a colleague who is off shows <em>Away &middot; back &hellip;</em> next to their name. You can still mention them and they still get the e-mail; you just know they may not read it until they are back.' },
      { type: 'new', html: '<strong>@mentions in approvals</strong> &mdash; type <code>@</code> in the note of an approval (approve, approve with conditions, not approved, close, or ask and reply) and pick a colleague. They get an e-mail with your note and a link to the ticket, and the ticket shows in their Mentions. The requester never sees it. Works on the Approvals page and on the ticket&rsquo;s Approvals tab.' },
      { type: 'fix', html: '<strong>Mail sent on someone&rsquo;s behalf</strong> &mdash; when a person sends from a colleague&rsquo;s mailbox as their delegate (&ldquo;Alex Delegate on behalf of Pat Manager&rdquo;), Ticket Pulse made the mailbox owner the requester, of a mail they never wrote. The person who actually sent it is now the requester, the person it was sent for is copied, and a reply sent that way is still recognised as the requester&rsquo;s.' },
      { type: 'new', html: '<strong>Retire Resolved</strong> &mdash; Settings &rarr; Ticket Ops &rarr; When a ticket is resolved has a new switch for teams that only use Closed. With it on, Resolved is no longer offered, anything set to Resolved (by a person, a workflow, or in FreshService) is closed instead, and the tickets still Resolved close within a few minutes, FreshService ones included. Off until an admin turns it on.' },
      { type: 'improved', html: '<strong>Book time away stands out</strong> &mdash; Availability now has a solid <em>Book time away</em> button at the top right of every tab (its own full-width row on a phone). It takes you straight to the booking form.' },
    ],
  },
  {
    version: '4.3.40-preview',
    date: 'October 31, 2026',
    entries: [
      { type: 'improved', html: '<strong>Noise and repeats counted apart</strong> &mdash; in Analytics, the same alert arriving again (a copy grouped into the first ticket) was counted as noise. It is now its own count: under the Created vs Closed chart in Demand &amp; Flow you see <em>Noise</em> and <em>Repeats</em> side by side, both out of the tickets created in the range. The <em>Noise &amp; spam</em> report leaves repeats out and gives their number on its own line.' },
    ],
  },
  {
    version: '4.3.39-preview',
    date: 'October 31, 2026',
    entries: [
      { type: 'fix', html: '<strong>E-mails look right in the new Outlook</strong> &mdash; in the reading pane of the new Outlook (and Outlook on the web), the paragraphs of a reply ran together, and a signature logo was missing so the signature looked shifted to the right. The same e-mail opened in its own window was fine. Every e-mail Ticket Pulse sends now carries its paragraph spacing itself, and pictures pasted into a signature travel inside the e-mail, so the reading pane shows both.' },
      { type: 'fix', html: '<strong>Your signature in the quoted conversation</strong> &mdash; when an earlier reply of yours was quoted under a later e-mail, its signature logo could show as a broken picture and the rest of the signature went missing. It now shows whole.' },
    ],
  },
  {
    version: '4.3.38-preview',
    date: 'October 29, 2026',
    entries: [
      { type: 'fix', html: '<strong>One full stop after the mention time</strong> &mdash; the &ldquo;mentioned you in a note&rdquo; line on a ticket ended in &ldquo;p.m..&rdquo;. It now ends in one full stop.' },
    ],
  },
  {
    version: '4.3.37-preview',
    date: 'October 29, 2026',
    entries: [
      { type: 'improved', html: '<strong>&ldquo;Pending&rdquo; on the public status page</strong> &mdash; a ticket that is waiting on something now reads <em>Pending</em> instead of <em>On hold</em>, in the headline and on the progress bar. <em>Waiting on you</em> is unchanged.' },
      { type: 'improved', html: '<strong>Plainer feedback line in e-mails</strong> &mdash; the rating card now says <em>Click below to give us your feedback!</em> above the rocks.' },
      { type: 'improved', html: '<strong>After-hours card</strong> &mdash; <em>Request immediate support</em> now says it pages the on-call <em>team</em>, not the on-call engineer. Its two rows are now the same width and height as the other link rows in the e-mail, and the phone number is a little smaller.' },
      { type: 'fix', html: '<strong>@mentions: only the name is bold</strong> &mdash; after you picked a colleague, the words you typed next (and a new line) could come out bold too, so they looked like mentions. Now only the picked <em>@Name</em> is bold. The list of names shows each person&rsquo;s picture and scrolls to everyone who matches, not just the first six.' },
    ],
  },
  {
    version: '4.3.36-preview',
    date: 'October 29, 2026',
    entries: [
      { type: 'new', html: '<strong>@mention a colleague in an internal note</strong> &mdash; type <code>@</code> in a note and pick a name from the agents of this workspace. They get an e-mail with your note and a link to the ticket (and a Teams message if they use the Ticket Pulse app in Teams). When they open the ticket, a line at the top says who mentioned them, with <em>Show the note</em>. <em>Mentions</em> in the filter rail lists the tickets where you were mentioned in the last 30 days, with how many you have not opened yet. Mentions work in internal notes only, never in replies, because the requester reads a reply word for word.' },
    ],
  },
  {
    version: '4.3.35-preview',
    date: 'October 28, 2026',
    entries: [
      { type: 'new', html: '<strong>Approvals in the ticket list</strong> &mdash; a ticket with an approval shows a small mark beside its subject: an hourglass while it waits for the approver, a question bubble while it is on hold for an answer, a green badge when approved, a red one when not approved, and a sky-blue circle when it was closed without a decision. Hover it to see who it is with or who decided. To list only those tickets, use <em>Approvals</em> in the filter rail (Has an approval, Waiting for approval, Approved, Not approved, Approval closed, No approval).' },
      { type: 'fixed', html: '<strong>Grouped tickets are no longer shown as noise</strong> &mdash; when two tickets are the same request (for example the same Darktrace alert sent twice seconds apart), the copy is closed into the first one and kept out of the totals. It was also listed under <em>Noise &amp; spam</em> and labelled Noise. It now shows <em>Grouped</em>, says which ticket it was closed into, and stays out of Noise &amp; spam and its count. Undo stays under Tickets &rarr; Grouped.' },
      { type: 'fixed', html: '<strong>Phone check: Save waits for the code</strong> &mdash; after <em>Send code</em>, Save waits until you confirm the code or cancel the check, so a half-finished check never reads as saved. Sending a code for a number that is already verified no longer switches SMS off, and a new number that is not verified yet saves with SMS and phone call off instead of failing.' },
      { type: 'improved', html: '<strong>Columns in Focus view</strong> &mdash; Focus keeps its five columns, but the Columns button is back there: it names the five, and keeps Column map, Scroll arrows, Keep Subject in place and Reset widths.' },
    ],
  },
  {
    version: '4.3.34-preview',
    date: 'October 28, 2026',
    entries: [
      { type: 'new', html: '<strong>Close an approval without a decision</strong> &mdash; when a request is neither a yes nor a no (the requester says they no longer need it, or it is handled another way), the approver picks <em>Close the approval</em> with a reason: No longer needed, Handled another way, Duplicate request or Other, and a note. The approval ends as <em>Closed</em>, never as a refusal. The ticket stays open, and the agent who asked is e-mailed to carry on with the requester. The requester is told only if the box is ticked. Closed approvals have their own status and filter on the Approvals page and in the ticket filters.' },
      { type: 'improved', html: '<strong>Reply without waiting for an answer</strong> &mdash; the <em>Ask a question</em> tab is now <em>Ask or reply</em>. Untick <em>Wait for an answer</em> to send a plain reply, such as thanks or an update; the request is not put on hold.' },
    ],
  },
  {
    version: '4.3.33-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Verifying your phone again</strong> &mdash; after Send code, the box for the code from the text message now appears even when the phone was already verified, and the page no longer flashes while the code is sent.' },
      { type: 'improved', html: '<strong>Quiet hours never mute the person on call</strong> &mdash; while you hold on-call, your alerts, Teams messages and phone notifications come through at any hour. Quiet hours pick up again when your week ends.' },
      { type: 'fixed', html: '<strong>Mail Workflows: the &hellip; menu</strong> opens in full, upward near the bottom of the screen and inside the right edge, and acts on its own row. Rows with nothing to offer have no &hellip; button.' },
      { type: 'fixed', html: '<strong>Board view and the status filter</strong> &mdash; each column now loads its own tickets, so a ticked status always shows its tickets and its real count, with Load more per column. Before, the board split only the newest 50 tickets into columns, so a status with few tickets could look empty. Columns follow the ticked statuses.' },
      { type: 'new', html: '<strong>Requester filter</strong> &mdash; the Tickets filter rail has a Requester section under Members: type a name, tick one or more people. It shows as a chip, clears with Clear all and is kept in saved views.' },
      { type: 'new', html: '<strong>HR corrections are caught</strong> &mdash; when HR sends a new-hire or departure notice again with a different start date, status, office or manager, Ticket Pulse treats it as a correction: every open ticket of the person moves to the new date, the details on the tickets are refreshed, the repeat notice is closed with a pointer to the family, and the family owner and everybody holding one of its tickets get a Teams message and an e-mail saying exactly what changed. The very same notice sent twice is closed too, so it never sits in someone&rsquo;s queue.' },
    ],
  },
  {
    version: '4.3.32-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'improved', html: '<strong>The first approval e-mail is the card again</strong> &mdash; an approver&rsquo;s first e-mail for a request is the formal card once more: the category as the title, who it is for and who asks with their photos, priority, due date, type and category, what the requester wrote, and Approve, Not approved and Ask buttons. It comes from Ticket Pulse Approval. Everything after it (answers to the approver&rsquo;s questions, answers to conditions, decisions) still reads like e-mail in the conversation.' },
    ],
  },
  {
    version: '4.3.31-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'improved', html: '<strong>New hires: User Creation, then Laptop and Workstation Setup</strong> &mdash; a new hire&rsquo;s two tickets are now User Creation, due a week before the start date, and Laptop and Workstation Setup, due on the start date. Both still go to the same person from the hire&rsquo;s office. User Creation lists what HR sent, one line each: name, employee #, position, employee status, department, division, office, reports to and start date, so the account can be made without opening the HR notice. The open onboarding tickets were renamed the same way and kept their owner.' },
      { type: 'fixed', html: '<strong>NH automation tickets go with the setup ticket</strong> &mdash; the account script&rsquo;s NH Laptop and NH Workstation tickets are now matched with Laptop and Workstation Setup. Before, an NH Laptop ticket was matched with the first onboarding ticket, which is now User Creation.' },
    ],
  },
  {
    version: '4.3.30-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'improved', html: '<strong>The ticket&rsquo;s Approvals tab is a list now</strong> &mdash; the same look as the Approvals page. Each request is one row: its status, category and who it waits on. Open requests start open; decided ones fold to two lines and open into the whole conversation, the questions and answers included, then the decision note.' },
      { type: 'improved', html: '<strong>Answer in full screen</strong> &mdash; answering an approver&rsquo;s question on the ticket opens the same large editor as the decision note, for answers that read like an e-mail.' },
      { type: 'fixed', html: 'On a phone, the formatting buttons of the editor wrap to a second line instead of running off the edge.' },
    ],
  },
  {
    version: '4.3.29-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Level match</strong> no longer moves a ticket off the AI&rsquo;s choice when that person already has the skill the request needs. It only hands the ticket to someone qualified who has had a lighter day.' },
    ],
  },
  {
    version: '4.3.28-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'improved', html: '<strong>Real faces in approval conversations</strong> &mdash; everyone in an approval conversation shows their directory photo, on the Approvals page and on the ticket&rsquo;s Approvals tab. People without one keep their initials.' },
      { type: 'fixed', html: '<strong>One e-mail, one answer, for good</strong> &mdash; the mailbox reader now knows an approval answer it has already saved, so a later check never reads that e-mail again, and two readers holding the same message at once only read it once. Before, an answer could be saved twice with its ticket note and its e-mails.' },
    ],
  },
  {
    version: '4.3.27-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approvals is a list now</strong> &mdash; For you is one table: to decide, waiting on an answer, and your own requests an approver asked about. Each row is two lines with the requester, the agent, what happened last (&ldquo;Phillip answered &middot; 7:09 AM&rdquo;) and how long it has been open. All approvals is the same kind of table with when it was asked, decided and how long it took.' },
      { type: 'improved', html: '<strong>The whole conversation when you open a request</strong> &mdash; the agent&rsquo;s request, every question and answer and each hand-off, newest last and marked, beside your decision. Before, an opened request showed only the ticket, so a back-and-forth with the requester was invisible there.' },
      { type: 'new', html: '<strong>Full-screen decision note</strong> &mdash; the note box is mail-sized and has a full-screen button, with the same rich editor as a ticket reply. The decision buttons and recipients come with it; Esc brings it back. Works on the ticket&rsquo;s Approvals tab too.' },
      { type: 'fixed', html: '<strong>Answers by e-mail arrived cut off and twice</strong> &mdash; a requester&rsquo;s reply to an approval question was saved from the e-mail&rsquo;s 255-character preview, so it stopped mid-word, and a later mailbox check saved the same e-mail again. The whole message is kept now, and one e-mail is one answer.' },
    ],
  },
  {
    version: '4.3.26-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Level match</strong> no longer moves a ticket to someone whose only skill is the broad parent category. A rating like "Security: expert" says nothing about a firewall firmware patch, so only a skill in the ticket&rsquo;s own subcategory can earn a move. When nobody has that skill at the needed level, the AI&rsquo;s choice stays.' },
    ],
  },
  {
    version: '4.3.25-preview',
    date: 'October 26, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approvals read like a conversation</strong> &mdash; the Approvals tab on a ticket now says at the top who the request is waiting on, shows each message once in order with the newest marked, and has one place to answer or decide at the bottom. A question sent on to the requester shows as one question with a line saying who it went to, instead of three copies and a reply nobody wrote.' },
      { type: 'improved', html: '<strong>Approval e-mails read like e-mail</strong> &mdash; the request to an approver, decisions, conditions, hand-offs, internal questions and answers, and watcher e-mails are now plain messages from the person, with their signature, one link (such as <em>Decide on this request</em>) and the earlier conversation below, instead of branded cards.' },
      { type: 'fixed', html: '<strong>The right sender on e-mailed replies</strong> &mdash; a reply e-mailed in on a FreshService ticket by someone other than the requester (a colleague on Cc) showed as the requester after the next FreshService sync. It now keeps its real sender, and the replies it had already relabelled were corrected.' },
      { type: 'improved', html: '<strong>Parked tickets wake at 8 am the agent&rsquo;s time</strong> &mdash; a park until a day now wakes at 8:00 in the assigned agent&rsquo;s time zone (the requester&rsquo;s office when unassigned, else the workspace&rsquo;s), and the park dialog and parked line say which, e.g. &ldquo;wakes 8:00 AM Toronto time&rdquo;.' },
      { type: 'improved', html: '<strong>Alert bursts grouped per device</strong> &mdash; held e-mails from the same device (such as a NAS sending dozens of drive notices) are grouped by device and kind in the review list and the digest, with failures on top, and can be attached or discarded in one go. Counting repeats on the existing ticket ships in Shadow.' },
      { type: 'improved', html: '<strong>Urgent Response: who gets alerted, in plain words</strong> &mdash; only this workspace&rsquo;s people are listed, once each and with their names spelled right; each says how they can be reached or why not and how to fix it (no more &ldquo;No ready channel&rdquo;), with simple tick boxes for roster, extra and supervisor.' },
      { type: 'fixed', html: '<strong>Coordinators save on their own</strong> &mdash; the coordinators list saves even when another rule on the page is refused, says when it is not saved yet and who saved it last, and the page warns before you leave with unsaved changes.' },
      { type: 'fixed', html: '<strong>Analytics tables keep a solid header</strong> &mdash; rows no longer show through the header row of Recent tickets and the other scrolling Analytics tables.' },
      { type: 'improved', html: '<strong>Tidier workflow menus</strong> &mdash; the &hellip; menu on Mail Workflows rows only appears where it has something to offer; the reopen-on-reply workflow and archived ones no longer show a lone &ldquo;New variant&rdquo;.' },
      { type: 'improved', html: '<strong>FreshService article import removed</strong> &mdash; Knowledge no longer offers importing FreshService solution articles; it was never used.' },
    ],
  },
  {
    version: '4.3.24-preview',
    date: 'October 26, 2026',
    entries: [
      { type: 'added', html: '<strong>Level match</strong> — the assignment AI now judges the skill level each request actually needs (basic, intermediate, advanced or expert). Everyone it suggests who has the skill at that level or above qualifies, and the one with the fewest tickets today gets it: experts stay free for the hard requests and routine ones are shared. Assignment Review → Level match shows every decision and switches it Off, Shadow or Live.' },
    ],
  },
  {
    version: '4.3.23-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'improved', html: '<strong>Who an approval question went to</strong> &mdash; the To line now names each person&rsquo;s part (agent, Tier 1 approver, requester), and an internal question says plainly when the requester was not asked. An escalation shows once in the conversation instead of once per tier.' },
      { type: 'new', html: '<strong>Ask the requester instead</strong> &mdash; an open internal question has an &ldquo;Ask Sam instead&rdquo; button. The requester gets the question in the asker&rsquo;s own words, as a reply on the ticket, with everyone it was addressed to on Cc. Their answer comes back to the conversation and reaches the asker with a link to decide, like any question to the requester.' },
    ],
  },
  {
    version: '4.3.22-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'improved', html: '<strong>Requests you asked about stay on your list</strong> &mdash; asking a question or setting conditions no longer makes a request vanish from <em>For you</em>. It sits under <em>Waiting on an answer</em> with what it is waiting for, you can still decide it there, and it moves back up to Pending when the answer arrives.' },
      { type: 'improved', html: '<strong>A link to decide, with the answer</strong> &mdash; when the answer to your question reaches you as an e-mail from Ticket Pulse, your copy ends with <em>Decide on this request</em>. Only the approver who still has to decide gets that line; the requester and the others get the answer without it.' },
    ],
  },
  {
    version: '4.3.21-preview',
    date: 'October 27, 2026',
    entries: [
      { type: 'improved', html: '<strong>Asking the requester reads like an e-mail</strong> &mdash; a question to the requester on an approval now goes out as one e-mail in the ticket&rsquo;s own conversation, like a reply: your words and signature, the agent and approvers on Cc (you too), and the earlier messages quoted below. It was a separate notification card for each person. They answer with a normal reply; with Reply all everyone sees it, and anyone who was left off gets the answer as the next e-mail in the conversation. The separate &ldquo;Answer on&rdquo; e-mail is gone.' },
      { type: 'improved', html: '<strong>Requester replies reach the agent as e-mail</strong> &mdash; the copy an agent gets when a requester replies now shows the reply itself, a one-line note on where to answer, and the conversation so far with photos, instead of a &ldquo;Requester replied&rdquo; card with a button.' },
    ],
  },
  {
    version: '4.3.20-preview',
    date: 'October 26, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The confirmation fits a long list of conditions</strong> &mdash; with long conditions and a long note, the confirmation pushed its Yes button off the bottom of the screen and could not be scrolled. It is now wider, its text scrolls, and the buttons stay in view.' },
      { type: 'improved', html: '<strong>Earlier conditions are filled in</strong> &mdash; when a request comes back to the approver after an earlier &ldquo;approved with condition&rdquo; (undone, escalated or asked again), Approve with conditions now starts from those conditions, one per line, instead of an empty list. Remove or change any that no longer apply. A request that already has its own conditions is never changed.' },
      { type: 'improved', html: '<strong>Your conditions and the answers, side by side</strong> &mdash; once the technician has answered, the approver sees each condition with its answer on every choice, including while changing the conditions. Approve reads <em>Accept the answers</em> and <em>Accept and approve</em> at that point, so it is clear what approving means.' },
    ],
  },
  {
    version: '4.3.19-preview',
    date: 'October 26, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approve with conditions is now a conversation</strong> &mdash; approving with conditions used to close the request, even when a condition could not be met, and someone had to start a new request to get the answers back in front of the approver. Now the conditions are a list, one item each. The request stays open and goes to the technician who asked, who answers every condition: <em>Can be met</em> (and how) or <em>Can&rsquo;t be met as asked</em> (and why). The answers go straight back to the approver with a fresh link. The approver then approves (accepting the answers), changes the conditions, asks the technician or the requester, or chooses Not approved. Only then is it approved, and the agreed conditions travel with the approval on the ticket and in every e-mail.' },
      { type: 'new', html: '<strong>Answer the conditions on the ticket</strong> &mdash; the Approvals tab shows the technician each condition with Can be met / Can&rsquo;t be met as asked and a box for the how or why, a Save for later, and Send answers to the approver. When only the requester knows, &ldquo;Need the requester to answer something first?&rdquo; asks them by e-mail; their answer lands on the request and the approver is not asked to decide until the technician sends the answers. The Approvals page lists these under Needs your info with an Answer the conditions link.' },
      { type: 'improved', html: '<strong>&ldquo;Not approved&rdquo; instead of &ldquo;Reject&rdquo;</strong> &mdash; the approver&rsquo;s button, the e-mail button (it read Decline), the confirmation and the ticket note now say Not approved.' },
    ],
  },
  {
    version: '4.3.18-preview',
    date: 'October 25, 2026',
    entries: [
      { type: 'new', html: '<strong>Code blocks, inline code and quotes in replies and notes</strong> &mdash; a script pasted into a note lost its block and every line break, so a PowerShell fix turned into one long paragraph. The composer now keeps code: a pasted code block (from a web page, a chat answer or VS Code) stays a code block with its indentation, and the toolbar adds Quote, Inline code and Code block. In a code block, Tab indents and Enter twice on an empty last line leaves it.' },
      { type: 'new', html: '<strong>Full-screen composer</strong> &mdash; the new button at the right of the formatting bar opens the reply and note composer full screen, with its tabs, attachments and Send button, for a long write-up such as a verified solution. Esc or the same button brings it back; sending closes it.' },
      { type: 'fixed', html: '<strong>Pasted text keeps the theme&rsquo;s colour</strong> &mdash; text pasted in light mode was stamped near-black and became hard to read in dark mode (and the other way round). The editor no longer copies its own text colour into what is pasted.' },
    ],
  },
  {
    version: '4.3.17-preview',
    date: 'October 23, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The status page sticks to the facts</strong> &mdash; a request past its usual time no longer reads &ldquo;This one is taking longer than usual&rdquo;; it says it is being worked on. The &ldquo;Add information&rdquo; row is gone, and &ldquo;Get after-hours help&rdquo; appears only on a request that came in outside business hours or on a holiday.' },
      { type: 'fixed', html: '<strong>The after-hours number is whoever is on call</strong> &mdash; the &ldquo;Can&rsquo;t wait until morning?&rdquo; card printed the same person&rsquo;s number every week. It now shows the on-call person from Urgent response &rarr; On-call, following the handover time and any cover, and only a verified number. The number is centred under &ldquo;Request immediate support&rdquo;. Requester escalation keeps one switch, &ldquo;Show the on-call number&rdquo;, and shows who is on call now; the old manual contact and weekly rotation are gone.' },
      { type: 'fixed', html: '<strong>Field Equipment and Health &amp; Safety category maps</strong> &mdash; Analytics showed every ticket in these workspaces as &ldquo;Uncategorized&rdquo; because it read the empty FreshService category. It now reads the Ticket Pulse categories the tickets carry. Field Equipment moves fully to the Ticket Pulse category system.' },
      { type: 'new', html: '<strong>Confluence in Knowledge</strong> &mdash; Knowledge &rarr; Settings &rarr; Confluence connects a read-only Confluence account, shows each space as a tree with page and word counts (and an optional AI suggestion of what to bring in or skip), and imports the ticked sections once into the library as Not checked yet articles. A nightly check, off by default, turns changed, new and deleted pages into Inbox suggestions that wait for approval. Every run is listed with what it did. Off until a Confluence token is added.' },
    ],
  },
  {
    version: '4.3.16-preview',
    date: 'October 23, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Pictures show in reply e-mails</strong> &mdash; a screenshot pasted into a reply, and a logo in a quoted signature, reached the requester as &ldquo;[Image: pasted-image-1.png]&rdquo;. They now show in place, carried inside the e-mail so Outlook displays them without asking. A pasted picture is no longer attached a second time.' },
      { type: 'improved', html: '<strong>The conversation under a reply reads like Outlook</strong> &mdash; one &ldquo;Earlier in this conversation&rdquo; heading for the whole history instead of one per message, then for each message the person&rsquo;s photo and From, Sent and Cc lines, with a short date (&ldquo;Thu 22 Oct 2026, 4:33 PM&rdquo;).' },
      { type: 'fixed', html: '<strong>Our quoted replies keep their signature</strong> &mdash; a technician&rsquo;s earlier reply quoted under a new one lost its signature. It now shows the signature it was sent with.' },
      { type: 'fixed', html: '<strong>No more repeated history from Outlook on the web</strong> &mdash; a reply written in Outlook on the web brought its own copy of the earlier messages, so they appeared twice under the next reply. That copy is now trimmed.' },
    ],
  },
  {
    version: '4.3.15-preview',
    date: 'October 23, 2026',
    entries: [
      { type: 'improved', html: '<strong>Self and Logged share one column</strong> &mdash; the dashboard no longer has a separate Logged column. The Self tile splits in two when a technician logged any tickets: the purple hand half is what they picked up from the queue, the teal pen half is what they wrote themselves and took. The plain-number style reads &ldquo;3 + &#9998;11&rdquo;. Sorting by Self counts both.' },
      { type: 'new', html: '<strong>Logged tickets on the technician page</strong> &mdash; the Self-picked number now carries a teal &ldquo;+&#9998;2&rdquo; for logged tickets, the Handled line splits self, logged and routed, and every ticket in the list reads &ldquo;Logged&rdquo; or &ldquo;Self&rdquo; when they took it themselves.' },
    ],
  },
  {
    version: '4.3.14-preview',
    date: 'October 22, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Field Equipment tickets get a category</strong> &mdash; tickets that arrive already closed (most Field Equipment tickets) were never categorized, because only open tickets were. They now are, from the category descriptions, in Ticket Pulse only. The 737 Field Equipment tickets that had none were categorized tonight; 2 could not be placed.' },
      { type: 'new', html: '<strong>FreshService tags on Field Equipment tickets</strong> &mdash; the tags the team sets in FreshService now show on the Ticket Pulse copy and can be filtered on. Existing tickets were brought over tonight. A tag removed in FreshService goes away here too; a tag added in Ticket Pulse stays.' },
      { type: 'improved', html: '<strong>Drop-down menus and fields stand out</strong> &mdash; fields and drop-down menus have a clearer border, and the filters on Availability, Onboarding and Urgent response sit on white, so they no longer blend into the page.' },
      { type: 'improved', html: '<strong>Board view asks before closing</strong> &mdash; dragging a card into Closed asks &ldquo;Close TP-10477?&rdquo; first. Cancel or Esc leaves it where it was.' },
      { type: 'new', html: '<strong>When onboarding wakes</strong> &mdash; Onboarding &rarr; Settings sets how long before the start date a new hire&rsquo;s tickets wake (21 days, as before), can add the holidays in between so a January start wakes before the Christmas closure, and can wake some children earlier by job title (for example a CAD hire&rsquo;s laptop).' },
      { type: 'fixed', html: '<strong>Workflows that run in addition stand on their own</strong> &mdash; in Mail Workflows, a workflow that runs alongside the default (such as Phone Ticket Closed) is no longer drawn as one of its variants, and reads &ldquo;Runs in addition&rdquo;. Variant rows are no longer greyed.' },
    ],
  },
  {
    version: '4.3.13-preview',
    date: 'October 22, 2026',
    entries: [
      { type: 'improved', html: '<strong>Clearer category errors for integrations</strong> — when an integration sends a category and subcategory by name, the error now says which one didn’t match (<code>unknown_category</code>, <code>unknown_subcategory</code>), so it can retry with just the category instead of losing both.' },
    ],
  },
  {
    version: '4.3.12-preview',
    date: 'October 22, 2026',
    entries: [
      { type: 'new', html: '<strong>Logged is its own kind of assignment</strong> &mdash; a ticket a technician writes in + New ticket and takes (assigned to themselves at creation, or a moment later) is now <em>Logged</em>, not <em>Self</em>. It is usually work written up after the fact, so it never reached the queue. The dashboard has a Logged column with a pen icon, each ticket row reads &ldquo;Logged&rdquo; or &ldquo;Self&rdquo;, and Self now means picked up from the queue. Earlier Ticket Pulse tickets are sorted the same way from their history.' },
      { type: 'fixed', html: '<strong>The AI-assigned gauge leaves logged tickets out</strong> &mdash; the AI never had a chance to assign them, so they no longer count against it. Hover the gauge for the counts.' },
      { type: 'new', html: '<strong>Logged in Analytics</strong> &mdash; Team Balance has a Logged column and a Logged series in Assignment Source by Agent, and AI share leaves logged tickets out. Tickets written in FreshService are not told apart yet and still count as Self.' },
    ],
  },
  {
    version: '4.3.11-preview',
    date: 'October 21, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The AI-assigned gauge counts what the AI could have picked</strong> &mdash; tickets that a rule or an integration routes (alert bundling, onboarding, ContinuIT) were counted against the AI, and ContinuIT&rsquo;s were even counted as assigned by a person. They are now left out of the gauge, so this week in IT reads 72&nbsp;%, not 62&nbsp;%. Hover the gauge for the counts. On each technician&rsquo;s row, App now means &ldquo;not assigned by a person&rdquo;, and its hover splits the AI from rules and integrations.' },
      { type: 'fixed', html: '<strong>Self-picks made in FreshService count as self-picks</strong> &mdash; a ticket a technician took in FreshService (&ldquo;Sam Rivera (in FreshService)&rdquo;) was counted as assigned to them by someone else.' },
      { type: 'new', html: '<strong>AI share per person in Analytics</strong> &mdash; Team Balance has a new AI share column: of each person&rsquo;s tickets that needed an owner picked, the share the AI picked. It shows how work reached each person, not how well they work, and is hidden below 5 tickets. Rules and integrations now count under Workflow, not Coordinator.' },
      { type: 'fixed', html: '<strong>Team Balance table lines up again</strong> &mdash; on wide screens three columns (Parked Now, Workflow, Unattrib.) had headers but no values, so every number from Parked Now on sat under the wrong heading.' },
    ],
  },
  {
    version: '4.3.10-preview',
    date: 'October 21, 2026',
    entries: [
      { type: 'new', html: '<strong>Availability &rarr; History</strong> &mdash; admins can look up anyone&rsquo;s time-away requests in their team, past and present, in any status, by person, status, type and dates. Each request says how it reached Vacation Tracker, or why not (for example &ldquo;it has no Banked time leave type&rdquo;), and opens to its whole trail: who booked it, who approved it and every Vacation Tracker attempt.' },
      { type: 'fixed', html: '<strong>Time away reaches Vacation Tracker once it can</strong> &mdash; a request whose type Vacation Tracker did not have (Banked time, Appointment) was skipped once and never tried again. It is now tried again every hour, so once that type exists in Vacation Tracker the upcoming days go over by themselves.' },
      { type: 'new', html: '<strong>Survey answers in Teams</strong> &mdash; when a requester answers &ldquo;How did we do?&rdquo;, the agent on the ticket gets a Teams card with the rating and the comment (and a phone notice where that is set up). It is a new row in Teams &rarr; &ldquo;What am I told about&rdquo;, on unless you turn it off.' },
      { type: 'improved', html: '<strong>Hide the quick filter cards</strong> &mdash; the arrow on the cards above the Tickets list folds them into one line of counts, and &ldquo;Show the cards&rdquo; brings them back, with the same motion both ways. Your choice is remembered. Phones start with the line, so the list is on the first screen.' },
      { type: 'new', html: '<strong>{{ requester.firstName }} in Mail Workflows</strong> &mdash; &ldquo;Requester first name&rdquo; is in the variable list, for a greeting like &ldquo;Hi Sam,&rdquo;. It is the first name from the requester&rsquo;s display name, and blank when there is none.' },
      { type: 'improved', html: '<strong>Field Equipment categories</strong> &mdash; the subcategory descriptions now use the Field Equipment team&rsquo;s own wording, which also guides how new tickets are categorized.' },
      { type: 'improved', html: '<strong>Request status page: three steps</strong> &mdash; the progress bar is Received, In progress, Closed. The Assigned step is gone; who has the request still shows under &ldquo;Who is helping you&rdquo;.' },
      { type: 'fixed', html: '<strong>Survey page: no confusing line under the faces</strong> &mdash; &ldquo;We carried over your pick from the email&rdquo; is gone. The pick from the e-mail is still selected.' },
      { type: 'improved', html: '<strong>Request status page: &ldquo;Where it stands&rdquo;</strong> &mdash; the card was called &ldquo;What happens next&rdquo; even on a closed request. It now has a heading that fits every stage, says how long a finished request took in words (&ldquo;Closed in 22 minutes&rdquo;) and that nothing more is needed.' },
      { type: 'fixed', html: '<strong>Workflow Preview: the tabs work</strong> &mdash; while a preview was open, Email branding, LLM context and Audit did nothing. They now open over the preview, and Workflows brings the preview back.' },
      { type: 'fixed', html: '<strong>Preview and the inbox use the same font</strong> &mdash; text a template leaves without a font showed in Times in Preview and in the mail program&rsquo;s own font in the inbox. Every workflow e-mail now falls back to Arial, so they match; a template&rsquo;s own font still wins.' },
      { type: 'new', html: '<strong>A misspelt variable is pointed out</strong> &mdash; a template that prints a name Ticket Pulse does not have, such as {{ agent.name }}, comes out blank. Preview and the Workflows list now say so and suggest the right one ({{ assignedAgent.name }}).' },
    ],
  },
  {
    version: '4.3.09-preview',
    date: 'October 21, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Zooming a picture no longer scrolls the ticket behind it</strong> &mdash; in the picture preview the mouse wheel zoomed the picture and scrolled the ticket underneath at the same time. The wheel now only zooms, and a trackpad zooms smoothly instead of in big jumps. In a text, Word or spreadsheet preview the wheel scrolls the file and stops at its end.' },
      { type: 'improved', html: '<strong>Maximize the file preview</strong> &mdash; a new button next to Download (or the F key) makes the preview fill the window, so a screenshot of a terminal or a wide spreadsheet is readable without zooming. The preview remembers your choice. The normal size is also larger than before.' },
    ],
  },
  {
    version: '4.3.08-preview',
    date: 'October 20, 2026',
    entries: [
      { type: 'fixed', html: '<strong>&ldquo;View all N in the list&rdquo; shows all N</strong> &mdash; the link under the search results re-applied whatever filters the list already had (Open only, your own tickets), so for some people it did nothing. It now opens the list with just the search, every status included, so the count it promised is what you see. Pressing Enter in the search box still keeps your filters.' },
      { type: 'improved', html: '<strong>Grouping says which ticket went where</strong> &mdash; when Ticket Pulse closes a ticket as a duplicate, its Activity row now reads &ldquo;Reason: Duplicate &mdash; Combined into TP-&hellip;&rdquo; with the reason, for FreshService tickets as well as Ticket Pulse ones. The ticket that was kept gets a row too: &ldquo;combined in a duplicate #&hellip;&rdquo; with the other ticket&rsquo;s subject.' },
      { type: 'improved', html: '<strong>Mail Workflows: sections stand apart</strong> &mdash; the list sits on a light grey background so each &ldquo;When &hellip;&rdquo; card stands out, each card has a shaded header, each stage heading is bold with a rule across the page, and variants are a shade darker than their default.' },
      { type: 'fixed', html: '<strong>Business hours and after-hours are separate blocks</strong> &mdash; &ldquo;Ticket arrived during business hours&rdquo; was listed as a variant of the after-hours workflow, on the Workflows list and in the Audit picker. A trigger with two defaults now shows two labelled blocks, Business hours and After hours and holidays, each with its own variants.' },
      { type: 'improved', html: '<strong>Workflow Preview uses the whole width</strong> &mdash; the ticket table gave all spare room to the subject and squeezed requester, owner and category on the right. The columns now share the width, and on a wide screen the checks panel beside a run is wider too.' },
      { type: 'fixed', html: '<strong>Preview respects the routing rule</strong> &mdash; previewing a variant on a ticket its routing rule does not match ran it anyway. The preview now stops at routing, the way a live ticket would: it shows the rule, the value this ticket has (for example its requester region) and which workflow runs instead. &ldquo;Preview it anyway&rdquo; still shows the e-mail.' },
      { type: 'improved', html: '<strong>Ticket shares follow working hours</strong> &mdash; the share rule no longer picks someone whose working day has not started, or has ended, while a teammate on the list is working. That person still earns their share of the ticket, so they catch up when they start and the week evens out. Hours are each person&rsquo;s own (09:00 to 17:00 in their time zone unless set). The Shares report also says how many tickets people took themselves from the queue, which no rule steers.' },
    ],
  },
  {
    version: '4.3.07-preview',
    date: 'October 19, 2026',
    entries: [
      { type: 'improved', html: '<strong>Request status page on phones</strong> &mdash; phones get a portrait version of the river-valley backdrop (smaller to download, and the mountains stay in frame). In the header the team name wraps onto two lines instead of being cut off, Refresh becomes a 40px icon button, and the logo is a little smaller so everything fits on one row.' },
    ],
  },
  {
    version: '4.3.06-preview',
    date: 'October 19, 2026',
    entries: [
      { type: 'improved', html: '<strong>Request status page: a backdrop and a proper header</strong> &mdash; the whole page now sits on an illustration of a BC glacial river valley drawn over a contour map, instead of a plain off-white. The header is a frosted band with the team&rsquo;s accent colour along the top, and the logo is shown at full size: white or transparent margins around an uploaded logo are trimmed, so the BGC mark no longer looks like a speck.' },
    ],
  },
  {
    version: '4.3.05-preview',
    date: 'October 19, 2026',
    entries: [
      { type: 'new', html: '<strong>Mail Workflows, reorganised</strong> &mdash; the Workflows page now has a <em>Ticket lifecycle</em> menu on the left (Intake, Ownership, Changes, Requester, Closure) that jumps to each stage. Workflows are grouped by stage and by what triggers them (&ldquo;When Ticket arrived&rdquo;), with variants tucked under their default, and each row shows its mode, routing, version and last run. Tabs at the top count All, Enabled, Shadow, Failing, Off and Archived.' },
      { type: 'improved', html: '<strong>Open a workflow in a new tab</strong> &mdash; every workflow in the list is a real link, so right-click &rarr; Open in new tab, Ctrl-click and middle-click all work.' },
      { type: 'improved', html: '<strong>Audit: workflows grouped</strong> &mdash; the workflow picker on the Audit tab is grouped by stage and trigger, with variants under their default, so two workflows with the same name are easy to tell apart.' },
      { type: 'improved', html: '<strong>Quieter workflow list</strong> &mdash; the &ldquo;Skip noise tickets&rdquo; warning no longer shows on the list. It now appears at the top of the workflow itself, with a button that opens the step.' },
      { type: 'fixed', html: '<strong>One &ldquo;Raise urgency URL&rdquo; in the variable list</strong> &mdash; the list showed each requester link twice (a long and a short form of the same link). Each now appears once; templates that use the short form keep working.' },
      { type: 'improved', html: '<strong>Request status page, refreshed</strong> &mdash; the page requesters see has warmer colours: a sky-blue summary card, a different colour for each step of the progress bar, coloured icons for the actions, and a soft illustration behind the summary.' },
      { type: 'fixed', html: '<strong>Request status page: no more stuck at &ldquo;Received&rdquo;</strong> &mdash; a request closed without ever being assigned showed as Received. The page now goes by the ticket&rsquo;s status first: closed or resolved always reads as done, with steps that never happened marked as skipped. Also covered: parked tickets (On hold, back by a date), reopened tickets, tickets merged into another (&ldquo;This request continues on &hellip;&rdquo;), deleted or spam tickets (shown as Closed), and expired links (the next e-mail carries a fresh one).' },
      { type: 'fixed', html: '<strong>Replies on a closed duplicate go to the original</strong> &mdash; when a requester replies on a ticket that was closed as a duplicate of (or merged into) another, the reply is copied to the surviving ticket as a note and counts as a reply there. The duplicate stays closed instead of reopening unassigned.' },
      { type: 'improved', html: '<strong>Faster status changes</strong> &mdash; changing a ticket&rsquo;s status no longer waits for the &ldquo;resolved or closed&rdquo; workflows to draft their e-mails; they run straight after in the background.' },
    ],
  },
  {
    version: '4.3.04-preview',
    date: 'October 19, 2026',
    entries: [
      { type: 'improved', html: '<strong>Clearer sender names on Ticket Pulse e-mails</strong> &mdash; approval e-mails now come from &ldquo;Ticket Pulse Approval&rdquo;, and their subject leads with what is being approved instead of &ldquo;Approval needed:&rdquo;. The daily and weekly reports (noise closed, urgent response, unmatched replies, Knowledge review, Auto-help overnight) come from &ldquo;Ticket Pulse Reports&rdquo;, alerts from &ldquo;Ticket Pulse Alerts&rdquo;, and task, park and hand-over notices from &ldquo;Ticket Pulse Notifications&rdquo;. E-mails to requesters keep the name each team set in Email branding.' },
      { type: 'improved', html: '<strong>Super admins get the reports too</strong> &mdash; the noise-close digest, the urgent-response week, the unmatched-replies digest and the Auto-help morning summary now go to the workspace&rsquo;s admins and to every super admin.' },
    ],
  },
  {
    version: '4.3.03-preview',
    date: 'October 19, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Vendor auto-replies no longer pile up unassigned</strong> &mdash; when the AI marks a ticket as noise, a subject starting with &ldquo;Re:&rdquo; or &ldquo;FW:&rdquo; now holds the close only if the sender is one of our own people. An outside company&rsquo;s automatic reply, such as &ldquo;Re: 1Password Support Request&rdquo;, closes as noise and shows in the morning noise digest with Reopen &amp; route. Forwards from staff are still held for a person.' },
    ],
  },
  {
    version: '4.3.02-preview',
    date: 'October 19, 2026',
    entries: [
      { type: 'fixed', html: '<strong>New tickets accept pasted pictures</strong> &mdash; a screenshot pasted into a new ticket&rsquo;s description no longer stops the ticket being created with &ldquo;description must contain at most 100000 characters&rdquo;. The picture is saved as an attachment on the new ticket and a short line in the description says where it went, the same way replies and notes already work.' },
    ],
  },
  {
    version: '4.3.01-preview',
    date: 'October 19, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Pictures in approval requests reach the approver</strong> &mdash; a picture pasted into &ldquo;Why are you asking&rdquo; showed only as &ldquo;[Image: pasted-image-1.png]&rdquo;. It now appears in place in the approval e-mail, on the approval page the e-mail links to, and on the Teams card, where a click opens it full size.' },
      { type: 'improved', html: '<strong>Signature logos are no longer counted as attachments</strong> &mdash; the company logo in an e-mail signature made almost every e-mailed ticket show one attachment. A picture that arrives by e-mail on many different tickets is now treated as a signature logo: it still shows inside the message, but it is left out of the Attachments count and the strip under the message. The Attachments tab lists it at the bottom, so nothing is hidden.' },
      { type: 'fixed', html: '<strong>A merged opening e-mail names the person who wrote it</strong> &mdash; FreshService files an agent&rsquo;s reply under the person it answers. When that reply is merged in, the message is now shown from the agent whose signature and address are above the quoted e-mail, not from the requester.' },
    ],
  },
  {
    version: '4.2.99-preview',
    date: 'October 18, 2026',
    entries: [
      { type: 'new', html: '<strong>Workflow Preview is a full page</strong> &mdash; Preview opens as its own page with a Back button to the workflow, and your unsaved edits are kept. Tickets are listed in a dense table with a Run button on every row, 25 or 50 to a page. One row of filters covers priority, status, where the ticket was born, owner, how recent it is, and noise. Search finds TP and FreshService numbers, people, categories and departments. Every action block always shows in a preview, so the separate switch is gone.' },
      { type: 'new', html: '<strong>Watch a preview run</strong> &mdash; the steps fill in across the top as the workflow runs, each with a tick, a warning, or a mark for steps it never reached. The e-mail is shown full width, as it will look on a desktop or a phone. Under it is the LLM&rsquo;s output: model, time, tokens, guard result, prompt source, what it wrote, its tool calls, and the evidence it saw. Issues, the step checklist, action blocks, branding and routing are listed down the right.' },
      { type: 'improved', html: '<strong>Workflow Audit, redesigned</strong> &mdash; filters sit on one row, with the less-used ones under More. Runs are listed compactly, and the open run uses the same view as Preview: pipeline, e-mail, LLM output and checks on one screen, with no tabs.' },
      { type: 'fixed', html: '<strong>Merged tickets bring their full e-mail</strong> &mdash; merging a ticket now copies its opening e-mail into the conversation as a full message, with its formatting, sender and time, instead of a cut-off quote in the merge note. Every copied message is marked &ldquo;Merged from&rdquo; with a link back. The merge note says briefly what came over, and the Activity tab shows which ticket was merged and what was copied.' },
    ],
  },
  {
    version: '4.2.98-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'new', html: '<strong>Merge from the Related card</strong> &mdash; every ticket listed under Related on a ticket page now has a small merge icon. It asks first and says exactly what happens: the other ticket&rsquo;s conversation is copied into the one you have open, tags are combined, and the other ticket is closed (or, if it came from FreshService, noted). For a FreshService ticket &mdash; such as an agent&rsquo;s reply FreshService turned into a new ticket &mdash; you can also delete it in FreshService in the same step; it goes to FreshService&rsquo;s trash and can be restored there. Available to reviewers and admins, on Ticket Pulse tickets that are Open or Pending.' },
      { type: 'improved', html: '<strong>Unassigned stands out in Focus</strong> &mdash; in the Focus view a ticket with no owner reads &ldquo;Unassigned&rdquo; in amber, so gaps show at a glance. Compact and Dense keep the quiet &ldquo;Assign&rdquo;.' },
    ],
  },
  {
    version: '4.2.97-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'new', html: '<strong>Focus view</strong> &mdash; a third list view beside Dense and Compact, at the same row height as Compact. It shows only what you act on &mdash; subject, status, assignee, due and last update &mdash; and gives the subject about three times the room, so long titles read in full. The requester, office and category sit on the line under the title, &ldquo;who acts next&rdquo; (such as Requester replied) sits beside the status, and High and Urgent keep their coloured strip. It ignores your Columns choices and never scrolls sideways; switching back to Compact brings your own columns back.' },
    ],
  },
  {
    version: '4.2.96-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>Roomy view removed for good</strong> &mdash; the code behind the retired Roomy view is gone. Nothing changes on screen: Compact, Dense and Board work as before, and column widths you set carry over.' },
    ],
  },
  {
    version: '4.2.95-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>Unmatched replies, reviewed in a popup</strong> &mdash; the &ldquo;unmatched replies&rdquo; button now sits in the toolbar row instead of taking a row of its own, and opens a popup: the waiting emails on the left; on the right, why each one is waiting in plain words, the ticket it probably belongs to with a one-click &ldquo;Add to TP-&hellip; as a reply&rdquo;, the other choices (another ticket, a new ticket, discard) and the email itself. After each decision the next email opens.' },
      { type: 'fixed', html: '<strong>Every hold reason has words</strong> &mdash; held emails showed raw codes such as &ldquo;sender_burst&rdquo;; they now read &ldquo;Burst from one sender&rdquo;, &ldquo;Two tickets match&rdquo; and &ldquo;Could not file&rdquo;, here and in Settings &rarr; Ticket Mailboxes.' },
    ],
  },
  {
    version: '4.2.94-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>A tidier Tickets toolbar</strong> &mdash; every control in the row above the list is now the same height; Columns sits at the end of the row, so switching to the board no longer moves the other buttons; the refresh button is gone (the list updates live); and the Roomy view was retired (if you used it, you now see Compact).' },
      { type: 'new', html: '<strong>Tickets per page</strong> &mdash; choose 25, 50, 100 or 200 at the bottom of the list. Your choice is remembered on every device.' },
      { type: 'improved', html: '<strong>One row for the pager</strong> &mdash; the keyboard tips (j/k, Enter, x, Ctrl K) now sit in the pager row instead of a line of their own.' },
      { type: 'fixed', html: '<strong>Filter counts agree</strong> &mdash; the Filters panel said 1 while &ldquo;Reset filters&rdquo; said 2 for Open + Pending. Both now count each status you picked.' },
    ],
  },
  {
    version: '4.2.93-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The server now has the latest time-zone rules</strong> &mdash; the Node 22 build on our host shipped time-zone data from before the BC change, so Ticket Pulse now loads the current official rules (2026e) itself at start. Vancouver stays on UTC-7 after 1 November, and Alberta and Manitoba are right too.' },
    ],
  },
  {
    version: '4.2.92-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>BC keeps its clocks from 1 November</strong> &mdash; British Columbia stays on UTC-7 all year from 1 November 2026. Ticket Pulse now uses Vancouver time everywhere it used Los Angeles time (business hours, SLA clocks, the overnight queue, digests, on-call handovers, dashboards), so nothing moves an hour when California falls back.' },
      { type: 'improved', html: '<strong>Newer server runtime</strong> &mdash; the server moves to Node 22, which knows the new BC rule. It checks its own time-zone data at every start and logs an error if it is ever out of date.' },
      { type: 'improved', html: '<strong>Canadian time zones in the pickers</strong> &mdash; the workspace time zone offers Vancouver, Edmonton, Toronto and Halifax, and the member time-zone list puts the Canadian zones first. The assignment AI now knows Toronto is 3 hours ahead of Vancouver in summer and 2 in winter.' },
    ],
  },
  {
    version: '4.2.91-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The Columns menu fits your window</strong> &mdash; on a shorter screen the menu ran off the bottom, so its switches and Reset buttons were out of reach. It now fits the room under the button: the column list scrolls on its own and the switches stay in view.' },
      { type: 'new', html: '<strong>Keep Subject in place</strong> &mdash; a new switch in the Columns menu. On (as before), the Subject column stays put while the other columns scroll sideways; off, the whole row scrolls together. Your choice follows you to any device.' },
    ],
  },
  {
    version: '4.2.90-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>Tucked filters stay tucked at the top</strong> &mdash; with the Filters panel unpinned, scrolling back up to the top of the list no longer brings it back on its own. Keep scrolling up once you are at the top (a short pull) and it slides back; the slim strip shows a small bar that fills as you pull. Resting the mouse on the strip still shows the filters over the list.' },
    ],
  },
  {
    version: '4.2.89-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Alert bursts bundle for real</strong> &mdash; the first burst after 4.2.88 could not open its incident (the team the alerts belong to was passed in a form ticket creation refused). Bursts now open their incident as intended.' },
    ],
  },
  {
    version: '4.2.88-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'new', html: '<strong>Bursts from connected monitors become one incident</strong> &mdash; when the same check from a connected monitor (such as Sentinel&rsquo;s &ldquo;Storage / RAID hardware fault&rdquo;) fires on several servers in a short time, Ticket Pulse opens one incident with each server&rsquo;s ticket under it, so one person works the burst: the servers&rsquo; tickets take the incident&rsquo;s owner. The monitor still resolves each server&rsquo;s ticket, and the incident is resolved when they all are; later alerts of the same check join it. Settings &rarr; Alert correlation &rarr; <em>Bursts from connected monitors</em> (3 alerts within 1 hour by default). On for IT.' },
    ],
  },
  {
    version: '4.2.87-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Down / up alert pairs close again after a repeat</strong> &mdash; when the same alert arrived twice, Ticket Pulse&rsquo;s own &ldquo;this alert has now arrived 2 times&rdquo; note made alert pairing think a person was working the ticket, so the &ldquo;down&rdquo; ticket stayed open after its &ldquo;up&rdquo; arrived. Ticket Pulse&rsquo;s own notes no longer count as a person.' },
    ],
  },
  {
    version: '4.2.86-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'new', html: '<strong>Close resolved tickets automatically</strong> &mdash; Settings &rarr; Ticket Ops &rarr; <em>When a ticket is resolved</em>. Ticket Pulse closes its own tickets once they have stayed Resolved for the time you choose (1 hour to 1 week), and closes the FreshService copy with them. A requester reply before then reopens the ticket as usual; FreshService tickets keep following FreshService. Before you save, the page tells you how many tickets are already past that time and will close straight away. On for IT, after 1 day.' },
    ],
  },
  {
    version: '4.2.85-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Resolved tickets close sooner</strong> &mdash; when FreshService closes its copy of a resolved Ticket Pulse ticket, the ticket now turns Closed within a few minutes. It could take up to an hour, so resolved tickets lingered in the queue after they were closed.' },
    ],
  },
  {
    version: '4.2.84-preview',
    date: 'October 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Formatted notes from connected systems</strong> &mdash; when a connected system (such as the infrastructure monitor) sent a note with bold text or paragraphs in its plain-text field, the note showed the raw codes, like &ldquo;&lt;p&gt;&lt;b&gt;&rdquo;. Ticket Pulse now reads that formatting and shows the note as intended.' },
    ],
  },
  {
    version: '4.2.83-preview',
    date: 'October 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>Workflow e-mails are drafted by Claude Sonnet 5.5</strong> &mdash; GPT-6.1 Sol stalled on about half of the drafts, so Sonnet 5.5 now writes them, with GPT-6.1 Sol as the backup. In a check on ten real IT drafts, Sonnet finished each in 7&ndash;12 seconds.' },
      { type: 'improved', html: '<strong>Small checks on Claude Haiku 5.5</strong> &mdash; reading the mood of a reply, spotting a thank-you, grouping tickets, leave and re-categorizing now use Haiku 5.5. It gave the same answers as Haiku 4.5 at about a tenth of the price.' },
    ],
  },
  {
    version: '4.2.82-preview',
    date: 'October 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>GPT-6.1 Sol replaces GPT-6 Sol</strong> &mdash; every AI step that used GPT-6 Sol, mostly as the backup when Claude is unavailable, now uses GPT-6.1 Sol: the same price with cheaper repeated prompts and fewer factual errors. GPT-6 Sol is no longer offered.' },
      { type: 'added', html: '<strong>Claude Haiku 5.5</strong> &mdash; the new low-cost Claude model can be chosen for any AI step in Settings &rarr; AI &amp; Routing.' },
    ],
  },
  {
    version: '4.2.81-preview',
    date: 'October 16, 2026',
    entries: [
      { type: 'new', html: '<strong>Filters that tuck themselves away</strong> &mdash; the Filters panel on Tickets has a pin next to &ldquo;Clear all&rdquo;. Pinned (the default) it works exactly as before. Unpinned, it stays open while you set your filters, slides aside to a slim strip once you scroll the list (with the number cards), and comes back when you return to the top. Rest the mouse on the strip to slide the filters out over the list without moving it; they tuck away again when the mouse leaves. Your choice is remembered.' },
      { type: 'improved', html: '<strong>A one-time tip</strong> &mdash; if you collapse the filters by hand a few times, Ticket Pulse offers to tuck them away for you. It asks once.' },
    ],
  },
  {
    version: '4.2.80-preview',
    date: 'October 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>One question for every change of agent</strong> &mdash; moving a ticket to someone else, or handing it back, asks the same thing on every page: why, with room for a note. New reasons: <em>Access / permission limited</em>, and <em>Escalate to Advanced Troubleshooting Team</em> when a ticket goes back to the queue.' },
      { type: 'added', html: '<strong>Escalate</strong> &mdash; an escalated ticket goes to someone at a higher skill level in its category. If nobody more advanced is at work, it waits for a coordinator instead of being assigned. The ticket and the review card say who escalated it and why.' },
      { type: 'fixed', html: '<strong>Long e-mail threads in a reply</strong> &mdash; a requester&rsquo;s reply that carries the whole earlier thread now shows only what they wrote. The full e-mail is one click away.' },
      { type: 'added', html: '<strong>Field Equipment categories</strong> &mdash; the Field Equipment team has its own 7 categories and 16 subcategories, and new tickets there are categorized by the AI. Tags are unchanged.' },
      { type: 'added', html: '<strong>Shares (trial)</strong> &mdash; Assignment Review &rarr; Shares gives people a share of the tickets in categories you pick. In Shadow it only records who it would pick and shows how the split works out. Off everywhere.' },
      { type: 'fixed', html: '<strong>My open and My tickets</strong> &mdash; My open shows only Open tickets. The new My tickets view shows everything you are working on: Open, Pending, Pending Response and parked.' },
      { type: 'fixed', html: '<strong>Awaiting AI approval</strong> &mdash; the list now shows only tickets whose suggestion is still waiting, so it matches the count. Closed tickets no longer appear.' },
      { type: 'added', html: '<strong>Date window on Tickets</strong> &mdash; 7d &middot; 30d &middot; 90d &middot; All on the toolbar, 90 days by default and remembered for you. Finished tickets older than the window are hidden; work in progress always shows, and a search looks at every date.' },
      { type: 'fixed', html: '<strong>The quick cards</strong> &mdash; clicking a card such as Awaiting reply now shows exactly that card&rsquo;s tickets. It replaces the other filters instead of adding to them.' },
      { type: 'fixed', html: '<strong>Back to Tickets from a ticket</strong> &mdash; on a ticket page, the Tickets icon in the side rail takes you back to the list you came from, with its filters.' },
      { type: 'fixed', html: '<strong>Collapsed filter panel</strong> &mdash; once collapsed on a desktop, the Tickets filter panel can be opened again.' },
      { type: 'improved', html: '<strong>Off, Shadow or Live</strong> &mdash; a mail workflow is now one of three choices instead of two switches, and the header says what will happen. Shadow runs and records but sends nothing. The word &ldquo;mock&rdquo; is gone from Mail Workflows.' },
      { type: 'fixed', html: '<strong>E-mail branding preview</strong> &mdash; the header and footer preview now looks like the real e-mail. The AUS footer&rsquo;s logo is no longer squeezed.' },
    ],
  },
  {
    version: '4.2.79-preview',
    date: 'October 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>More room for the ticket list</strong> &mdash; once you scroll the Tickets list, the &ldquo;Tickets&rdquo; title row folds away along with the number cards, and New ticket becomes a plus beside &ldquo;Tickets&rdquo; in the top bar. The list gains about 110 pixels. Back at the top, everything returns.' },
      { type: 'improved', html: '<strong>Smooth folding</strong> &mdash; the cards and the title row now shrink and fade away, and grow back, in about half a second instead of jumping.' },
      { type: 'improved', html: '<strong>Export removed from Tickets</strong> &mdash; the old Export button above the list is gone.' },
    ],
  },
  {
    version: '4.2.78-preview',
    date: 'October 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>Tickets is a fixed working area</strong> &mdash; on a computer screen the Tickets page no longer scrolls as a whole. The filters and the list are two panes that always fit the window: the list keeps its toolbar, column headings and page buttons in view and only the tickets scroll, and the filters keep their title in view and scroll on their own. Your mouse wheel scrolls whichever pane it is over. Once you scroll the list, the six number cards fold into one line (click a number there just like a card) and come back when you return to the top. Phones and small windows keep the normal page scroll.' },
      { type: 'added', html: '<strong>Find a filter</strong> &mdash; a box at the top of the filters: type part of a name (&ldquo;pri&rdquo;, &ldquo;due&rdquo;, &ldquo;group&rdquo;) and only those sections stay, opened. Esc clears it.' },
      { type: 'fixed', html: '<strong>The filters panel is never cut off</strong> &mdash; when the page scrolled, the panel&rsquo;s &ldquo;Filters&rdquo; title slid under the top bar and its last lines hung below the screen. It now always sits fully between the top bar and the bottom of the window.' },
    ],
  },
  {
    version: '4.2.77-preview',
    date: 'October 15, 2026',
    entries: [
      { type: 'improved', html: '<strong>My alerts, simpler</strong> &mdash; Mail &amp; alerts &rarr; My alerts is rebuilt. Pick any number of categories from a tree: tick a top category to cover all of it, or tick single subcategories. Priority is one of three choices, and when to alert is three plain switches. Each alert reads as one sentence with a switch to pause it.' },
      { type: 'added', html: '<strong>Alerts in Teams</strong> &mdash; an alert can now arrive as a Teams message from Ticket Pulse, alone or with e-mail, SMS, WhatsApp or a call. A burst of tickets still arrives as one message.' },
      { type: 'fixed', html: '<strong>The closed-e-mail figure in 4.2.76</strong> &mdash; the note said 84 of 153 closes; measured exactly, 67 FreshService tickets closed from Ticket Pulse had no closed e-mail run, all 69 closed in FreshService had one, and 17 closed another way are being traced.' },
    ],
  },
  {
    version: '4.2.76-preview',
    date: 'October 15, 2026',
    entries: [
      { type: 'added', html: '<strong>Chat with your agent in Teams from the urgency page</strong> &mdash; when someone raises the urgency of a ticket, the page can offer &ldquo;Chat with Sam in Teams&rdquo;, which opens Teams with a message to the person working on it. Each agent turns it on for themselves under Mail &amp; alerts &rarr; Microsoft Teams; it is off for everyone until they do. It is only offered to people inside the company, and the ticket history notes the chat.' },
      { type: 'improved', html: '<strong>A simpler ticket status page</strong> &mdash; the page a requester opens from their e-mail now shows the status in one word with a short progress line, the ticket number once (TP-10018 for a Ticket Pulse ticket, no longer the FreshService copy&rsquo;s number twice), who is helping, what happens next and what they can do. The estimate&rsquo;s numbers sit behind &ldquo;How we estimate this&rdquo;.' },
      { type: 'added', html: '<strong>Up to three coordinators per workspace</strong> &mdash; Urgent response &rarr; Rules names one to three coordinators in order, with a choice: give the ticket to the first one who is working, or alert all of them at once and let the first one working own it. Group coordinators become optional; most workspaces only need the workspace list.' },
      { type: 'fixed', html: '<strong>Closed e-mails for FreshService tickets closed in Ticket Pulse</strong> &mdash; closing (or reopening, or reassigning) a FreshService ticket from Ticket Pulse never told the workflows, so the closed e-mail never ran: 84 of 153 such closes in IT last week. They now fire like a Ticket Pulse ticket&rsquo;s do. Workflows that set a status themselves still do not set each other off.' },
      { type: 'improved', html: '<strong>&ldquo;What was done&rdquo; reads the conversation</strong> &mdash; the summary in the ticket-closed e-mail now reads the replies between the agent and the requester first, instead of the newest lines of the history, which on a FreshService ticket were mostly &ldquo;status changed&rdquo;. Our own copied notes and the Auto-help signature are left out, and e-mails print the ticket&rsquo;s own number (TP-10018), not its FreshService copy&rsquo;s.' },
      { type: 'fixed', html: '<strong>Workflow Audit: search, speed and small screens</strong> &mdash; searching 10029, TP-10029 or the FreshService number now finds the ticket&rsquo;s runs. The list loads only what it shows and the details when a run is opened. On a laptop at 125% the filters sit in two rows (the rarer ones behind &ldquo;More filters&rdquo;) and the list stays next to the details. An after-hours variant is labelled after-hours, and a run that sent nothing because it had no recipient says so in amber.' },
      { type: 'fixed', html: '<strong>The Urgent filter in the preview picker</strong> &mdash; choosing Urgent when picking a ticket to preview a workflow showed Medium and High tickets, because it also matched FreshService&rsquo;s own priority while the card shows the assessed one. It now matches what the card shows.' },
      { type: 'improved', html: '<strong>&ldquo;Has no value&rdquo; in workflow conditions</strong> &mdash; the condition step&rsquo;s &ldquo;is empty&rdquo; now reads &ldquo;has no value&rdquo;, so &ldquo;if Project Accountant has no value, end this path&rdquo; reads as it works.' },
      { type: 'improved', html: '<strong>&ldquo;Do I need to turn this on?&rdquo;</strong> &mdash; Settings &rarr; Ticket Ops &rarr; When a requester replies now says first that the reopen switch is not needed while the mail workflow reopens tickets, and what turning it on changes.' },
      { type: 'fixed', html: '<strong>The profile menu scrolls on a short screen</strong> &mdash; the last items could not be reached on a small laptop screen.' },
      { type: 'fixed', html: '<strong>Book time away: From and To no longer overlap</strong> &mdash; for an hours booking the date and the two times each get their own row.' },
      { type: 'fixed', html: '<strong>A reopened grouped ticket stays in the queue</strong> &mdash; a repeat that someone reopened was marked as grouped again every ten minutes, so it kept disappearing from the open list.' },
      { type: 'fixed', html: '<strong>Clearing a department no longer fails in FreshService</strong> &mdash; FreshService refuses an empty department, so it is left as it is there.' },
    ],
  },
  {
    version: '4.2.75-preview',
    date: 'October 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Links in tickets open in a new tab</strong> &mdash; a link inside an e-mail, a note or a description (a SharePoint file, a form, a shop page) opened in the same tab and took you out of Ticket Pulse. Every web link in a ticket now opens in a new tab, so the ticket stays where it was. Web addresses typed as plain text are now clickable too, and links in Knowledge articles behave the same way. E-mail addresses and phone numbers still open your mail or phone app.' },
    ],
  },
  {
    version: '4.2.74-preview',
    date: 'October 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Your Tickets filters stay put</strong> &mdash; coming back to Tickets sometimes landed on the plain list, so the filters had to be set again. Back from a ticket only kept them when the ticket had been opened straight from the list; stepping to the next ticket, opening a related one or clicking Tickets in the side bar came back empty. Tickets now remembers your last view in each workspace (filters, sort and page) and returns to it however you come back. &ldquo;Clear all&rdquo; is remembered too, and a view you have not used for a week is not brought back.' },
      { type: 'fixed', html: '<strong>Related shows what is really related</strong> &mdash; a departure notice with five child tickets said Related 10 and listed another person&rsquo;s departure tasks. The number counted each child twice (as a child and again as a &ldquo;parent of&rdquo; link); it now counts each ticket once, and Linked tickets no longer repeats the parent and children shown above it. Other tickets from a sender that files many tickets, such as the Human Resources mailbox, are no longer listed one by one (a line says how many there are, with a link to all of them), and that sender&rsquo;s other mail is no longer offered as &ldquo;similar&rdquo;. Another ticket&rsquo;s child tickets are never offered, and a wording match under 70% is left out.' },
    ],
  },
  {
    version: '4.2.73-preview',
    date: 'October 14, 2026',
    entries: [
      { type: 'added', html: '<strong>Short ticket links</strong> &mdash; type <code>ticketpulse.bgcsaas.com/it/TP-10000</code>, <code>/TP-10000</code> or a FreshService number such as <code>/it/246762</code> and the ticket opens, in its own workspace. When a plain number belongs to both a Ticket Pulse and a FreshService ticket, you choose which one. <em>Copy link</em> on a ticket now copies the short form, and the ticket links in e-mails, approval mails and Teams cards use it too. Older links keep working.' },
      { type: 'added', html: '<strong>Link names for workspaces</strong> &mdash; each workspace has a short name for its ticket links (IT is <code>it</code>), set in Settings &rarr; Workspaces. Changing it never affects FreshService.' },
      { type: 'improved', html: '<strong>Ticket numbers now have five digits</strong> &mdash; new tickets continue from TP-10000. Earlier numbers keep working everywhere.' },
      { type: 'improved', html: '<strong>Workflow conditions without code</strong> &mdash; in Mail Workflows every condition step now says in one sentence what it checks, and values such as statuses, categories and tags are ticked from a list instead of typed. The hidden &ldquo;Advanced JSONLogic Rule&rdquo; box is gone: a rule written as code now opens as ordinary rows, and the few that cannot are shown plainly as code. &ldquo;Ignore a thank-you or out-of-office reply after an Auto-help close&rdquo; is now a switch on the step.' },
      { type: 'fixed', html: '<strong>A reply on a Pending Response ticket reopens it</strong> &mdash; since IT&rsquo;s mail moved to Ticket Pulse, a requester&rsquo;s answer left the ticket in Pending Response, because FreshService had been doing this and no longer sees the reply. IT&rsquo;s &ldquo;Reopen on requester reply&rdquo; workflow was changed on 14 October; new workspaces now get Pending Response in that workflow too.' },
      { type: 'added', html: '<strong>When a requester replies: one page</strong> &mdash; Settings &rarr; Ticket Ops &rarr; When a requester replies now holds everything that happens to a ticket when its requester writes back. Tick which statuses reopen (Resolved, Closed and Pending Response are suggested), and switch on &ldquo;a thank-you or out-of-office reply does not reopen&rdquo; for every closed ticket, not only after Auto-help. When a reply stays closed, the conversation gets one quiet line and nobody is notified. Saving the reopen archives the &ldquo;Reopen on requester reply&rdquo; workflow it replaces, so there is one place to look. Off in every workspace until an admin saves it; anything unclear always reopens.' },
      { type: 'added', html: '<strong>A coordinator for each group</strong> &mdash; Settings &rarr; Groups lets each group name a coordinator and a backup. An urgent ticket nobody touches goes to its group&rsquo;s coordinator if they are at work, else the backup, else the workspace coordinator in Urgent response &rarr; Rules, and the log says who got it and why.' },
      { type: 'added', html: '<strong>Hide ticket views a workspace does not use</strong> &mdash; Settings &rarr; Ticket Ops &rarr; Ticket views lets an admin untick Verified solutions, Scheduled, Grouped, Parked and Auto-help waiting for one workspace. Everyone in that workspace sees the shorter list; the views still work from a link.' },
      { type: 'fixed', html: '<strong>The opening e-mail shows once</strong> &mdash; on a ticket that arrived by e-mail, the first message in the conversation repeated the Description word for word. It now folds to one line (&ldquo;Robin Lee&rsquo;s e-mail opened this ticket. It is the Description above.&rdquo;) with <em>Show the e-mail</em> to open it. Nothing was deleted, so every ticket is fixed at once. If someone rewrites the Description, the e-mail shows in full again.' },
      { type: 'fixed', html: '<strong>No more &ldquo;&amp;nbsp;&rdquo; in notes</strong> &mdash; a short note with no formatting and a space at the end was saved with the code &ldquo;&amp;nbsp;&rdquo; instead of the space, and showed it. Notes are saved as written now, and the 66 notes that had it (63 in IT, 3 in Project Accounting) were corrected.' },
      { type: 'fixed', html: '<strong>The &ldquo;Why the override?&rdquo; question stays until you answer it</strong> &mdash; on Tickets, handing a ticket from yourself to someone else slid the question in and it vanished at once, because the ticket left your view after the reassignment.' },
      { type: 'improved', html: '<strong>Reinstall the Teams app for one agent</strong> &mdash; Settings &rarr; Teams has <em>Reinstall</em> next to each connected agent. It asks Teams whether the app is still there and puts it back if the agent removed it. Before, Connect trusted the chat on file and did nothing.' },
    ],
  },
  {
    version: '4.2.72-preview',
    date: 'October 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Each message shows once in the conversation</strong> &mdash; on tickets that live in Ticket Pulse, every reply and note appeared a second time, signed &ldquo;Ticket Pulse&rdquo; and starting &ldquo;&hellip; &middot; TP-1888 [Ticket Pulse mirror]&rdquo;. That second card was Ticket Pulse&rsquo;s own note on the ticket&rsquo;s FreshService copy, read back every evening by the daily assignment review. The 694 copies stored since July have been removed from 361 tickets. The review no longer reads the FreshService copy of a Ticket Pulse ticket at all, and the conversation hides any such copy that turns up another way. Replies an agent types directly in the FreshService copy are kept and still show.' },
    ],
  },
  {
    version: '4.2.71-preview',
    date: 'October 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The evening review no longer reopens closed tickets</strong> &mdash; at 6:08 p.m. on 13 October three closed IT tickets went back to Open with no new mail. The daily assignment review reads each ticket&rsquo;s FreshService record to have the full conversation. For a ticket that lives in Ticket Pulse, that record is only a copy, and what is written on it is Ticket Pulse&rsquo;s own notes. The review stored those notes as new messages, and the note that says &ldquo;reply received by e-mail in Ticket Pulse&rdquo; was read as a fresh reply from the requester, which set off the reopen rule. Notes read back from a copy are no longer stored, and can never count as a requester&rsquo;s reply. This had been adding duplicate notes quietly since late September; it only became harmful when IT&rsquo;s mail moved to Ticket Pulse.' },
    ],
  },
  {
    version: '4.2.70-preview',
    date: 'October 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Pictures in an e-mail are shown where they were</strong> &mdash; a signature logo or a pasted screenshot appeared in the description as the text &ldquo;[Image: file name]&rdquo;, with the file only under Attachments. The picture was stored correctly; the description simply never drew it. It now shows in place, in the description and the conversation, on existing tickets too. A pasted screenshot shows small; click it to see it full size, and the full picture stays in Attachments. The reply editor shows a small preview of a picture you paste. The FreshService copy cannot show a private picture inside its description, so it keeps the file name there and receives the mail&rsquo;s pictures and files in a note.' },
      { type: 'fixed', html: '<strong>The first message of an e-mail ticket is whole and formatted</strong> &mdash; the first entry in the conversation was a plain-text preview cut at 255 characters, which is why a long signature stopped mid-sentence. It was never the unusual letters. New mail stores the full formatted message; older tickets show the description&rsquo;s text in its place.' },
      { type: 'fixed', html: '<strong>An agent&rsquo;s reply shows the signature that was sent</strong> &mdash; the signature was always added to the e-mail, but the conversation kept only the words the agent typed, so it looked as if the reply had gone out unsigned. Replies sent from now on show the signature as it was mailed.' },
      { type: 'fixed', html: '<strong>A FreshService survey response no longer reopens a ticket</strong> &mdash; &ldquo;&hellip; has submitted the survey response&rdquo; was stored as a message from the requester, so the reopen rule put a closed ticket back to Open. It is now a system line on the ticket&rsquo;s History: not a reply, never a reopen, never a wake-up for a parked ticket.' },
      { type: 'fixed', html: '<strong>Auto-help no longer mistakes a project number for another ticket</strong> &mdash; an answer was rejected because it repeated &ldquo;#2791&rdquo;, a project number the requester had written. A bare number is now treated as another ticket only when it really is one in the workspace and the requester did not write it. An explicit reference such as TP-1234 is still blocked.' },
      { type: 'added', html: '<strong>Spread: no more bursts to one person</strong> &mdash; Assignment Review has a new Spread tab. Automation gives one person no more than 3 tickets in 10 minutes and the next one goes to the next-best person; tickets just assigned count as load for the next decision; a new hire&rsquo;s workstation and laptop stay with one person and count once; and the overnight queue is released a few at a time, one decision after another. Every number is a setting on that page, with its change history, and the page shows how the rules have worked. On for IT, off elsewhere.' },
      { type: 'added', html: '<strong>Mail Workflows can record an e-mail on the ticket</strong> &mdash; a Send e-mail step has a new option, &ldquo;Record this e-mail in the ticket&rsquo;s conversation&rdquo;. When it is on, the ticket shows the subject, who it went to and the text as sent: as a reply when it went to the requester, as an internal note otherwise. Off by default; nothing is recorded in Shadow.' },
      { type: 'added', html: '<strong>Analytics, Automation Ops: how often the AI&rsquo;s pick stands</strong> &mdash; the tab now opens with the AI&rsquo;s suggested assignee against the person who did the ticket, by category and by week, with the recent tickets where a person chose differently and a CSV. It reads correctly for a workspace where the AI assigns and for one where it only suggests, counts each ticket once, and shows no percentage for fewer than 20 tickets. It replaces the old &ldquo;Routing accuracy&rdquo; card, which counted runs and missed hand-backs.' },
      { type: 'added', html: '<strong>A requester&rsquo;s reply does not wait for someone who is away</strong> &mdash; when a requester replies to a ticket whose owner is away for two working days or more, the ticket goes back for assignment with a note saying why. Working from home, site visits and half days do not count. Settings &rarr; Ticket Ops &rarr; When a requester replies (on for IT).' },
      { type: 'added', html: '<strong>A reply that is really a new request</strong> &mdash; when a reply reopens a ticket that was resolved more than a day ago and asks for something else, Ticket Pulse suggests splitting it into its own ticket: one line above the conversation, and under Tickets &rarr; Grouped. A person decides; nothing is split automatically. Same settings section (on for IT).' },
    ],
  },
  {
    version: '4.2.69-preview',
    date: 'October 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Availability: a request for more days than you have left is never approved automatically</strong> &mdash; an 8-week vacation and three weeks of sick days were approved on the spot, because the approval group was set to skip approval for every type and nothing looked at the balance. A request that needs more days than are left of a balance-tracked type (Vacation, Sick) now always goes to an approver, whatever the group or an auto-approve rule says. An admin who wants a different limit writes a Balance rule for the type, and that rule decides.' },
      { type: 'fixed', html: '<strong>Availability settings: typing in an editor keeps the cursor</strong> &mdash; in every Availability settings drawer (approval groups, leave types, rules, offices) the cursor left the field after each letter. Fixed; the drawer opens with the cursor in the first field.' },
      { type: 'improved', html: '<strong>Approval group editor rebuilt</strong> &mdash; three plain questions: who is in the group, who decides, and what is approved without asking. People are picked by name from a searchable list (arrow keys and Enter work), the whole workspace can be added in one click, and a warning shows when Vacation would skip approval. The &ldquo;every approver must approve&rdquo; switch is gone: it was never enforced, the first approver to answer has always settled a request.' },
      { type: 'fixed', html: '<strong>Availability: &ldquo;View as&rdquo; a role in another workspace shows that workspace&rsquo;s people</strong> &mdash; a super admin viewing as a Reviewer in Project Accounting saw the IT team under the Project Accounting name. The view now decides which team is shown, and a role view no longer keeps super admin rights inside Availability.' },
      { type: 'improved', html: '<strong>Approvals say whose they are</strong> &mdash; approvals follow the approver, not the workspace on screen, so a request from another team can appear there. The list now shows each person&rsquo;s team, and is split in two: <em>Waiting for your decision</em> (you are a named approver; this is what the tab counts) and, for super admins, <em>Waiting on other approvers</em> with the approvers named.' },
      { type: 'fixed', html: '<strong>Availability: a workspace admin acts only on their own workspace&rsquo;s people</strong> &mdash; an admin of any workspace could open or cancel anyone&rsquo;s request, book time for anyone, adjust anyone&rsquo;s balance, and see waiting and private entries of another team. Each of these is now limited to the people of a workspace that admin administers; super admins are unchanged.' },
      { type: 'added', html: '<strong>Teams messages for time away</strong> &mdash; in workspaces with Teams on, the Ticket Pulse bot tells you when your request is booked or sent for approval, when someone approves, denies or cancels it, the working day before your time away starts, and when a request is waiting for your approval. Each is a row under <em>Time away</em> in Mail &amp; alerts &rarr; Teams and can be switched to Digest or Off; all four are on by default. E-mail notices are unchanged.' },
    ],
  },
  {
    version: '4.2.68-preview',
    date: 'October 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Knowledge: the first edit of an older article keeps the text it replaced</strong> &mdash; articles written before versions were kept had no saved copy of their first text, so after the first edit History showed one row and there was nothing to go back to. The text an article is on is now saved before an edit replaces it.' },
      { type: 'improved', html: '<strong>Knowledge: History has Read and Restore</strong> &mdash; every earlier version has &ldquo;Read&rdquo;, which shows its text in place, and &ldquo;Restore&rdquo; (it was &ldquo;Put back&rdquo;), which brings it back as a new version. A line on top says what the list is, and an article with one version says where the earlier text will appear.' },
      { type: 'improved', html: '<strong>Knowledge: an admin is told why they can edit</strong> &mdash; admins may write in every category. When your own skill in an article&rsquo;s category would not allow it, the article says &ldquo;You can edit this as an admin&rdquo;.' },
    ],
  },
  {
    version: '4.2.67-preview',
    date: 'October 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Availability: the same leave entered in Ticket Pulse and in Vacation Tracker is one request, not two</strong> &mdash; when a person booked a day in Availability and also put it in Vacation Tracker, the hourly import made a second request of the Vacation Tracker copy, and the day was counted twice on the dashboard. The request made in Availability now takes over the Vacation Tracker leave and the imported copy is retired. Requests already doubled this way are merged at the next hourly sync.' },
    ],
  },
  {
    version: '4.2.66-preview',
    date: 'October 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Grouping no longer touches onboarding and offboarding</strong> &mdash; on 13 October, fifteen minutes after two departure notices were organised, ticket grouping read their ten child tickets (Laptop, Phone, iPad, Disable Account, Decommissioning Account) as &ldquo;follow-ups&rdquo; to the notice and closed them into it. Grouping was meant to skip any ticket that is a child in a family, but that check missed children created by Ticket Pulse itself. It now holds, and grouping also leaves alone everything in the process: HR&rsquo;s notices, their children, the account script&rsquo;s NH tickets, and any ticket listed in a family. None of them is judged, and none is offered as the ticket to combine another one into. The ten tickets were put back.' },
      { type: 'fixed', html: '<strong>Work that is asleep stays unowned until it wakes</strong> &mdash; onboarding and offboarding tickets sleep with no owner until the lead time before the date, and the owner is chosen then. A safety net for tickets that never got an AI run saw &ldquo;unassigned, no run, fifteen minutes old&rdquo; and gave nine sleeping children an owner early. Automatic AI runs now skip a ticket the onboarding process has parked; a person can still run one by hand.' },
    ],
  },
  {
    version: '4.2.65-preview',
    date: 'October 13, 2026',
    entries: [
      { type: 'new', html: '<strong>Availability: approved requests are copied to Vacation Tracker</strong> &mdash; until now Ticket Pulse only read leave from Vacation Tracker, so a request approved in Availability never appeared there. An approved request is now added to Vacation Tracker as approved leave for that person, and cancelling it here cancels it there. Half days go across as 08:00&ndash;12:00 or 13:00&ndash;17:00. If the same leave is already in Vacation Tracker it is linked, not added twice. The request shows &ldquo;also in Vacation Tracker&rdquo; once it is there.' },
      { type: 'new', html: '<strong>Availability: what is not copied</strong> &mdash; people who are not Vacation Tracker users, and leave types with no match there (Appointment, for one), stay in Ticket Pulse only. If Vacation Tracker cannot be reached the approval still goes through, and the copy is tried again every hour. The switch is Availability &rarr; Settings &rarr; General &rarr; Vacation Tracker, on by default.' },
      { type: 'improved', html: '<strong>Availability: a copied leave is cancelled here when it is cancelled in Vacation Tracker</strong> &mdash; the hourly import follows it, and it no longer brings the copied leave back as a second request.' },
    ],
  },
  {
    version: '4.2.64-preview',
    date: 'October 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The check for changes made in FreshService no longer piles up</strong> &mdash; every three minutes Ticket Pulse looks at the FreshService copies of its own tickets for replies and changes made there. It started a new round on the clock even when the last one was still running. On a busy morning a round takes longer than three minutes, so the rounds stacked up and each one got less done. A new round now waits for the one before it. Found on the first business morning after IT&rsquo;s mail moved to Ticket Pulse; nothing was lost.' },
    ],
  },
  {
    version: '4.2.63-preview',
    date: 'October 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Availability: a request with no approval group goes to the super admins only</strong> &mdash; when the person asking is in no approval group, the request used to be mailed to every administrator of every workspace, eleven people for one vacation day, and any of them could decide it. It now goes to the super admins. Once a person is in an approval group, only the approvers named there are mailed. Set groups up under Availability &rarr; Settings &rarr; Approval groups.' },
      { type: 'fixed', html: '<strong>Availability: each approver gets their own copy of the request</strong> &mdash; the notice put every approver on one To line, so they saw each other and a Reply All reached all of them. Each approver now receives a separate message.' },
      { type: 'improved', html: '<strong>Availability: who can approve</strong> &mdash; a request is decided by the approvers of the person&rsquo;s group, or by a super admin. Being an administrator of a workspace no longer lets someone approve leave for people they are not an approver for.' },
    ],
  },
  {
    version: '4.2.61-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'fixed', html: '<strong>On-call page: one clock from the first moment</strong> &mdash; the page counts down on the server&rsquo;s clock so everyone sees the same time left, but for the instant in which the schedule arrived it still used the clock of the device. On a device whose clock ran ahead of the hand-over, that made the page read the schedule twice. Nothing looked wrong on screen; it now uses the server&rsquo;s clock throughout.' },
    ],
  },
  {
    version: '4.2.60-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>Assignment is less boxed in</strong> &mdash; the large card that wrapped every Assignment section is gone, so the queue, history and the other sections sit on the page the way Knowledge and On/Offboarding do.' },
      { type: 'improved', html: '<strong>Ticket Queue views and filters are plain</strong> &mdash; Awaiting Decision, Decided, Dismissed, Deleted and All are text buttons with their counts, and the Priority, Trigger and other filters have square corners in place of the rounded pills.' },
      { type: 'fixed', html: '<strong>Competencies and Prompts fit a phone</strong> &mdash; the Competencies sections row, the skill legend and the prompt version list ran off the side of a phone screen. The row now scrolls sideways and the other two wrap.' },
    ],
  },
  {
    version: '4.2.59-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'fixed', html: '<strong>People who work in FreshService only are still told when a requester replies</strong> &mdash; a few people are assigned IT tickets but work them in FreshService and do not use Ticket Pulse. While FreshService received IT&rsquo;s mail it told them itself when a requester answered. Now that the reply arrives in Ticket Pulse, it is written onto the FreshService ticket with a request that FreshService notify the assignee, so they get the same e-mail as before. People who use Ticket Pulse keep getting Ticket Pulse&rsquo;s own &ldquo;requester replied&rdquo; message.' },
    ],
  },
  {
    version: '4.2.58-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'fixed', html: '<strong>A plain-text e-mail keeps its text</strong> &mdash; a ticket created from an e-mail that has no formatted (HTML) part was stored with an empty description: only the subject survived, so triage called it not actionable and nobody could read the request on the ticket. The text is now the description. Machine notices are often plain text, so this mattered most for alerts. Found on the first test ticket (TP-1870) minutes after IT&rsquo;s mail started arriving in Ticket Pulse; no real ticket was affected.' },
      { type: 'changed', html: '<strong>IT&rsquo;s mail now arrives in Ticket Pulse</strong> &mdash; since 7:00 p.m. on October 12, mail to the IT helpdesk address is read by Ticket Pulse, which creates the ticket (TP-&lt;number&gt;) and a tagged copy in FreshService. FreshService still sends the &ldquo;Received&rdquo; message and runs its workflows on the copy. Replies from Ticket Pulse leave from the helpdesk address with the agent&rsquo;s name.' },
    ],
  },
  {
    version: '4.2.57-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Noise rules close machine notices that arrive in Ticket Pulse</strong> &mdash; where a workspace closes noise automatically, a notification caught by a noise rule was only closed when FreshService had created the ticket. A ticket created by Ticket Pulse from the same kind of mail was marked as noise and then left open for good. On a helpdesk mailbox these are now closed the same way, with the same check that the sender is a machine and not a person, and they appear in the morning &ldquo;closed as noise&rdquo; e-mail. Found while preparing IT&rsquo;s mail to arrive in Ticket Pulse; no mailbox is marked as a helpdesk mailbox yet.' },
    ],
  },
  {
    version: '4.2.56-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'added', html: '<strong>You are told when an e-mail did not arrive</strong> &mdash; until now Ticket Pulse only knew that the mail service had accepted a message. When a reply or another e-mail from a ticket bounces, is blocked by the receiving server or is dropped, the ticket now gets an internal note saying which address it was for and what the mail service said.' },
      { type: 'added', html: '<strong>Pictures pasted into an e-mail show on the ticket</strong> &mdash; on a helpdesk mailbox, a screenshot pasted into the body of a message is kept as an attachment and shown where it was in the text. Before, it appeared as a broken image, and a message whose only attachments were pasted pictures could lose them. Small signature logos are left out.' },
      { type: 'added', html: '<strong>Replies appear in the team mailbox&rsquo;s Sent Items</strong> &mdash; on a helpdesk mailbox, a reply sent from Ticket Pulse is also saved in that mailbox&rsquo;s Sent Items, so the mailbox keeps a record of what went out in its name. The copy shows the mailbox&rsquo;s own name as the sender; the requester still sees the agent&rsquo;s name.' },
      { type: 'improved', html: '<strong>One line an hour per mailbox in the log</strong> &mdash; how many messages were read, and how many became tickets, replies, held or skipped. No mailbox is marked as a helpdesk mailbox yet.' },
    ],
  },
  {
    version: '4.2.55-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'fixed', html: '<strong>A FreshService copy can no longer come back as a second ticket</strong> &mdash; when Ticket Pulse creates the FreshService copy of one of its own tickets, FreshService calls back about it within a second or two. If that call arrived before the copy&rsquo;s number was saved, Ticket Pulse took the copy for a new FreshService ticket and created a duplicate (it happened once in production, on 8 September). Ticket Pulse now knows which copies it is creating and ignores the call-back for them, on every path FreshService tickets arrive by.' },
      { type: 'improved', html: '<strong>FreshService copies are marked</strong> &mdash; every copy carries the tags <code>tp-copy</code> and <code>tp-&lt;number&gt;</code>, so a person or a FreshService rule can tell a copy from a ticket that was born there.' },
      { type: 'improved', html: '<strong>A requester&rsquo;s e-mailed answer shows as their message on the copy</strong> &mdash; it used to be written as a note from Ticket Pulse that looked like a reply we had sent. It is now written as an incoming message, with the requester&rsquo;s name leading the line.' },
      { type: 'improved', html: '<strong>Changes made on a FreshService copy reach Ticket Pulse sooner</strong> &mdash; only the 30 most recently active open copies were checked for replies and changes made in FreshService; older ones waited until somebody opened the ticket. A rotating share of the rest is now checked on every pass, and a FreshService webhook about a copy pulls that ticket&rsquo;s changes at once.' },
      { type: 'added', html: '<strong>More groundwork for IT mail arriving in Ticket Pulse</strong> &mdash; a ticket that arrives on a helpdesk mailbox is copied to FreshService as an e-mail ticket and straight away, so FreshService&rsquo;s own &ldquo;Received&rdquo; message and its workflow run for it as they do today. No mailbox is marked as a helpdesk mailbox yet.' },
    ],
  },
  {
    version: '4.2.54-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'added', html: '<strong>Groundwork for IT mail arriving in Ticket Pulse</strong> &mdash; a mailbox can now be marked as a team&rsquo;s front door (a &ldquo;helpdesk&rdquo; mailbox). Nothing changes today: no mailbox is marked yet, and the three connected mailboxes behave exactly as before. This release only makes the rules ready for the day IT&rsquo;s it@ address is read by Ticket Pulse.' },
      { type: 'added', html: '<strong>On a helpdesk mailbox, no mail is lost silently</strong> &mdash; a notice from a no-reply address (Azure, a domain registrar) becomes a ticket; a sender that is a shared mailbox or a device still gets a ticket; a very long message is trimmed and attached whole; a burst from one sender, or a message that fails, waits for a person; and every mail that is deliberately ignored (a bounce, an automatic reply) is recorded with the reason.' },
      { type: 'added', html: '<strong>On a helpdesk mailbox, a reply finds its ticket by the FreshService number</strong> &mdash; in every form FreshService writes it (<code>[INC-243414]</code>, <code>[#SR-246489]</code>, <code>[#246332]</code>), whether the ticket was born in FreshService or in Ticket Pulse. A reply to a merged ticket goes to the one that survived; a number of a deleted ticket waits for a person; a new message that only mentions a ticket closed more than two weeks ago becomes a new ticket linked to it.' },
      { type: 'changed', html: '<strong>On a helpdesk mailbox, a new message is a new ticket</strong> &mdash; it is no longer added to the sender&rsquo;s most recent open ticket. Ticket grouping then decides whether it is the same request. Side mailboxes keep the old behaviour.' },
      { type: 'fixed', html: '<strong>A backlog of more than 25 messages is read in full</strong> &mdash; a mailbox that had more than 25 new messages between two checks read only the newest 25 and never came back for the rest. It now reads them all, oldest first. This applies to every mailbox.' },
    ],
  },
  {
    version: '4.2.53-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>Notes copied to FreshService say who wrote them</strong> &mdash; FreshService shows every note Ticket Pulse writes as posted by &ldquo;Ticket Pulse&rdquo;, and the first line of the note used to open with a bold &ldquo;[Ticket Pulse mirror]&rdquo;, which read as the author. The first line now leads with the person&rsquo;s name in bold, then what it is (&#128274; internal note, or &#9993;&#65039; a reply the requester has already been e-mailed), then the ticket, with a link to it in Ticket Pulse on internal notes. The &ldquo;[Ticket Pulse mirror]&rdquo; words are still there, small and grey at the end of the line, so FreshService rules that look for them keep working. The same change applies to notes and replies written from Ticket Pulse on FreshService tickets.' },
    ],
  },
  {
    version: '4.2.52-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>Assignment has the same tabs as the rest of the app</strong> &mdash; the blue and purple banner is gone. Ticket Queue, Ticket History, Hand-backs and the other sections are now the light tabs that Knowledge, On/Offboarding and Availability use, with Today / 7d / 30d / All at the right end. On a phone the tabs show their names and scroll sideways, where they used to be bare icons.' },
    ],
  },
  {
    version: '4.2.51-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Grouped copies say why they were closed</strong> &mdash; a repeat alert that was closed into its open ticket showed the name of a noise rule (&ldquo;Veeam / Hyper-V Backup Errors&rdquo;) as its reason, where it should say &ldquo;Grouped: repeat of #246525&rdquo;. The sync from FreshService was writing the rule&rsquo;s name over it whenever a noise rule matched the same subject. The reason now stays until someone presses Undo. Copies that already lost it, and one copy that was back in the totals, are put right within five minutes of this release.' },
    ],
  },
  {
    version: '4.2.50-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>Knowledge &rarr; Activity: one bar where there were four rows</strong> &mdash; Answers, By playbook, Waiting on requesters and Waiting for an agent are now one row of views, with the search and a single &ldquo;Filters&rdquo; button at its right end. The button opens the six filters and shows how many are in use; the ones in use read as words on the counts line, each with its own &times;, next to &ldquo;Clear all&rdquo; and &ldquo;N to review&rdquo;.' },
    ],
  },
  {
    version: '4.2.49-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>Knowledge &rarr; Activity shows every run, a page at a time</strong> &mdash; the list used to stop at the newest 50. It now has pages (25, 50 or 100 a page) with the count, and the page and every filter are kept in the address, so Back from a run, a refresh and a shared link land on the same list.' },
      { type: 'added', html: '<strong>Find a run</strong> &mdash; search by ticket number or words in the subject, and filter by category, by how sure the answer was, by whether it has been reviewed, and by live tickets or tests. Each row now says who asked, the category, how sure the answer was and whether it still needs a review. &ldquo;N to review&rdquo; at the top jumps to the answers nobody has judged yet.' },
      { type: 'improved', html: '<strong>A run opens on its own page</strong> &mdash; like a ticket, in place of the narrow side panel. It reads top to bottom: what was asked, what the requester would get, what the team actually replied; on a wide screen the answer and the team&rsquo;s reply can sit side by side. The right side holds your review, why the answer was rated the way it was, the facts about the run and the articles it used.' },
      { type: 'added', html: '<strong>Review one after another</strong> &mdash; Previous and Next (or K and J) walk the list you came from, the page says where you are (&ldquo;12 of 425&rdquo;), and &ldquo;Save and next&rdquo; records your verdict and opens the next run. &ldquo;Copy link&rdquo; gives a link to the run.' },
      { type: 'added', html: '<strong>A designed e-mail signature for Auto-help</strong> &mdash; Knowledge &rarr; Settings &rarr; E-mail signature has &ldquo;Edit the HTML&rdquo; for a signature built as a table with a logo, and a fourth spacing choice, &ldquo;As pasted&rdquo;, that leaves its own spacing alone. The preview shows it exactly as requesters get it.' },
      { type: 'fixed', html: '<strong>A logo in the Auto-help signature stays in the signature</strong> &mdash; a picture embedded in the signature would have been taken out and attached as &ldquo;pasted-image-1.png&rdquo; when an answer was sent. Pictures pasted into the answer itself still become attachments.' },
    ],
  },
  {
    version: '4.2.48-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'added', html: '<strong>Notifications on your phone or browser</strong> — turn on “Notifications on this phone” in More (or “This device” on the Mail &amp; alerts page) and Ticket Pulse notifies that device when a ticket is assigned to you, the requester replies, someone adds a note, a ticket is reopened or its SLA is close, and when an approval waits for you. A tap opens the ticket or Approvals.' },
      { type: 'improved', html: '<strong>One set of choices</strong> — device notifications follow what you already chose under Microsoft Teams: an event set to Off or Digest is not sent, you are never told about your own action, muted tickets stay quiet, and leave, work hours and quiet hours are respected (urgent still comes through).' },
      { type: 'improved', html: '<strong>iPhone</strong> — Apple only allows notifications from an installed app: use More → Install as an app first, open Ticket Pulse from the home screen, then turn notifications on.' },
    ],
  },
  {
    version: '4.2.47-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>The ticket itself is on the first screen of a phone</strong> — a long subject shows two lines (tap it for the rest) and the requester is one line with name and place. The arrow beside it opens their e-mail, phone, other tickets and Also for.' },
      { type: 'improved', html: '<strong>Cc in the phone reply box folds</strong> — it shows the first two addresses and a “+7 more” button, so the text box is no longer a screen further down on a ticket with many people in Cc.' },
      { type: 'added', html: '<strong>Pull down to refresh</strong> — on a phone, pull the Tickets or Approvals page down from the top to reload the list. It replaces the browser’s own pull, which reloaded the whole site.' },
      { type: 'added', html: '<strong>Install Ticket Pulse as an app</strong> — on a phone, More → “Install as an app” puts Ticket Pulse on the home screen and opens it full screen without the browser bars. On an iPhone the row shows the two taps Safari needs (Share, then Add to Home Screen).' },
    ],
  },
  {
    version: '4.2.46-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'added', html: '<strong>Quick actions on the phone ticket list</strong> — slide a ticket to the left for Mine (assign it to yourself), Resolve and Select. FreshService tickets ask for the usual confirmation first; Ticket Pulse tickets save at once with an Undo.' },
      { type: 'added', html: '<strong>Change a status from the phone list</strong> — tap the status on a ticket card to change it, the same as the desktop list.' },
      { type: 'added', html: '<strong>Select several tickets on a phone</strong> — the new Select button beside Refresh puts a tick box on every card. The same bar as on the desktop rises above the tab bar: Assign, Status, Tags, Category, Merge, Park and Delete.' },
      { type: 'added', html: '<strong>Mine</strong> — a one-tap tile in the count row on a phone that shows only your tickets.' },
      { type: 'improved', html: '<strong>Phone ticket cards show more</strong> — the due time, parked date, External, verified solution, repeat count and a waiting draft reply now show on the card. A tap opens the ticket at once; it no longer waits a moment for a possible double-click.' },
      { type: 'added', html: '<strong>Reply, Note and Details bar on the phone ticket page</strong> — three buttons stay at the bottom of the screen wherever you have scrolled. Reply and Note take you to the composer in that mode with the cursor in it.' },
      { type: 'improved', html: '<strong>Ticket details as a sheet on a phone</strong> — status, priority, due dates, assignee, type, category, group and tags open from the Details button (or a tap on the status) instead of sitting under the whole conversation.' },
    ],
  },
  {
    version: '4.2.45-preview',
    date: 'October 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>Ticket page on a phone</strong> — priority and status sit on one line above the subject, so the subject reads across the full width instead of one word a line. The action row is one line (Edit, Macros, Close, More); Mark as noise, Mark as solution and Delete moved into More.' },
      { type: 'improved', html: '<strong>Tickets list on a phone</strong> — the six count cards are one line you swipe sideways, search comes first, and the page controls moved under the list, so tickets start near the top of the screen.' },
      { type: 'fixed', html: '<strong>Dashboard on a phone</strong> — Expand all / Collapse all now opens and closes every card. The controls shrank to one line (Noise, Expand all) with search and Categories on the next.' },
      { type: 'improved', html: '<strong>Approvals on a phone</strong> — the banner is gone, the status counts are a swipe row with their names, and the filters fold behind one Filters button. Rows give more width to the request.' },
      { type: 'improved', html: '<strong>Availability on a phone</strong> — the tabs show their names (also in Knowledge and Comings &amp; Goings), “Out this week” rows no longer break mid-line, and the settings tables no longer make the whole page scroll sideways.' },
      { type: 'fixed', html: '<strong>Warnings on a phone</strong> — the sync and e-mail warnings now sit above the bottom tab bar instead of covering it.' },
    ],
  },
  {
    version: '4.2.44-preview',
    date: 'October 11, 2026',
    entries: [
      { type: 'added', html: '<strong>A nightly review of the Library (off until switched on)</strong> &mdash; Knowledge &rarr; Settings &rarr; &ldquo;Who writes knowledge&rdquo; has a new switch. Each night the review looks for articles that say the same thing, articles nobody has used in 180 days, articles past their review date that are still used in answers, articles that break the house rules (no numbered steps, a price, a server address), questions that keep coming with nothing written, and places where agents now tell people something the article does not. Everything it finds goes to the Inbox of people with the skill, with the tickets behind it. It never changes an article by itself. &ldquo;Review now&rdquo; runs it on the spot.' },
      { type: 'added', html: '<strong>Where writing something down would help most</strong> &mdash; the Gaps tab now opens with a table by category for the last 30 days: tickets, how many needed a person, how many were answered, how many had nothing to be answered from, how many articles there are and how many people could write there. The biggest gap is at the top, with one sentence on what stands out.' },
      { type: 'improved', html: '<strong>Gaps you can act on from the Inbox</strong> &mdash; a &ldquo;Not written down&rdquo; item has a &ldquo;Draft from these tickets&rdquo; button that writes a draft from how those tickets were answered and opens it. Two articles that say the same thing show side by side: open the one to keep in the editor, or archive the other when the kept one already covers it. Nothing is archived on a guess.' },
      { type: 'improved', html: '<strong>Drafting from tickets is by skill</strong> &mdash; anyone who may write knowledge in a category can draft an article from solved tickets, not only workspace admins.' },
      { type: 'added', html: '<strong>&ldquo;Sure&rdquo; has to stay sure</strong> &mdash; for each category the Answering page now says how often answers rated Sure were judged right (for example &ldquo;sure answers were right 9 of 11 times&rdquo;). If that falls under 80 % once at least ten have been judged, sure answers in that category are treated one level down until the numbers recover, and the row says so.' },
      { type: 'improved', html: '<strong>Settings say which switches still apply</strong> &mdash; in a workspace that answers from Knowledge first, Settings notes that the approve-mode and after-hours switches are replaced by the per-category levels in Answering.' },
    ],
  },
  {
    version: '4.2.43-preview',
    date: 'October 11, 2026',
    entries: [
      { type: 'added', html: '<strong>Knowledge &rarr; Inbox</strong> &mdash; everything in Knowledge that needs a person is now in one place and in one shape: what it is, why it was raised, the tickets behind it and the proposed change, with the same few buttons: accept, open in the editor, &ldquo;Not now&rdquo; (back in a week) or dismiss. A proposed change is shown next to today&rsquo;s text. Items are sorted by how many tickets they would touch, sent to at most two people who have the skill for the category, and close by themselves after four weeks. J and K move through the list, A accepts, D dismisses.' },
      { type: 'added', html: '<strong>Knowledge &rarr; Home</strong> &mdash; Knowledge now opens on Home: what is waiting for you, and the categories you have a skill in with how many articles each has, how many are not checked yet or need attention, and how many tickets were answered there in 30 days. A person sees their own items and categories; there is no ranking of people.' },
      { type: 'added', html: '<strong>Add from rough notes</strong> &mdash; paste what you know the way you would tell a colleague and press Tidy. It is rewritten into a short article (a title, numbered steps, when it does not apply) using only what your notes say, shown next to the notes, with a list of what is still missing. Names, phone numbers and addresses are removed. Nothing is saved until you continue: people who may write in that category get a draft in the editor; people who may only propose send it to someone with the skill.' },
      { type: 'added', html: '<strong>Save your answer when you close a ticket (off until switched on)</strong> &mdash; Knowledge &rarr; Settings &rarr; &ldquo;Who writes knowledge&rdquo; has a switch that asks the agent who resolves a ticket to save their answer as knowledge. It asks only when it is worth it: nothing in the Library covers the ticket, the same kind of request came in at least three times in 90 days, the agent wrote a real answer and has the skill for the category. Once a day per person at most, never twice for one ticket, and &ldquo;Not now&rdquo; is remembered for a month. &ldquo;Save it&rdquo; is one click: a draft is written from the replies and waits in the inbox for a quick check.' },
      { type: 'added', html: '<strong>Using an answer checks its articles</strong> &mdash; when an agent sends a suggested answer as it is, or judges a draft Good, that counts for every article the answer quoted. An article marked &ldquo;Not checked yet&rdquo; becomes Checked once two different people have done so and nobody has flagged it since its text last changed.' },
      { type: 'improved', html: '<strong>&ldquo;Something is wrong&rdquo; reaches someone</strong> &mdash; flagging an article now puts one item in the inbox of people with the skill for its category (never the person who flagged it), with the sentence that was written.' },
      { type: 'added', html: '<strong>Who writes knowledge is a setting</strong> &mdash; Knowledge &rarr; Settings: the skill level that can write and fix articles (Intermediate and up by default) and the level that can confirm an article as Checked (Advanced and up by default).' },
      { type: 'improved', html: '<strong>Fewer tabs for agents</strong> &mdash; people who do not run Auto-help see Home, Library, Inbox and Gaps. Answering, Activity and Settings show for admins and reviewers. The Inbox tab shows how many items wait for you.' },
    ],
  },
  {
    version: '4.2.42-preview',
    date: 'October 11, 2026',
    entries: [
      { type: 'added', html: '<strong>Knowledge &rarr; Library</strong> &mdash; articles are now found by category or by searching, not in one long list. A category tree on the left shows how many articles each category and subcategory has and where something needs attention; the right side lists the articles of the place you picked. Search on top looks through every article and shows the section that matched. &ldquo;Mine&rdquo; and &ldquo;Needs attention&rdquo; are one click. The place you are in is part of the link, so a link lands where you were.' },
      { type: 'added', html: '<strong>An article page made for reading</strong> &mdash; opening an article shows it as a page, not a form: the text in a readable column, &ldquo;On this page&rdquo; links to its sections, and on top, in words, how far it can be trusted (Checked, Not checked yet, Needs a look, Out of date), who checked it and when, and how it did in use, always with the counts. Edit is one button away for people who may edit it.' },
      { type: 'added', html: '<strong>Who may write is decided by skill</strong> &mdash; writing knowledge is no longer for workspace admins only. Someone at Intermediate or above in a category can write and fix articles there; what they publish is marked &ldquo;Not checked yet&rdquo;. Someone at Advanced or Expert can also confirm an article as Checked. A skill in a category covers its subcategories. In a category that is always checked by a person (Knowledge &rarr; Answering), a second person confirms. Admins can still do everything.' },
      { type: 'added', html: '<strong>&ldquo;Something is wrong&rdquo; on every article</strong> &mdash; anyone can flag an article with one sentence. When two different people or tickets say an article is wrong or unclear, it is marked &ldquo;Needs a look&rdquo; and taken out of answers that send by themselves until someone with the skill checks it again.' },
      { type: 'added', html: '<strong>History and &ldquo;Put back&rdquo;</strong> &mdash; every change to an article is kept as a version, with who changed it and why. An older version can be put back in one click; that makes a new version, so nothing is ever lost.' },
      { type: 'added', html: '<strong>Knowledge on the ticket</strong> &mdash; the AI &amp; Routing tab of a ticket now has a Knowledge card: the articles that fit this ticket, each with how far it can be trusted, and, when Auto-help drafted an answer, three buttons to judge it: Good, Partly, Wrong. The ticket&rsquo;s assignee and people with the skill for its category can judge, not only reviewers. The verdict also lands on every article the draft quoted.' },
      { type: 'improved', html: '<strong>Five tabs instead of seven</strong> &mdash; Library, Gaps, Answering, Activity, Settings. Playbooks are now &ldquo;Special handling&rdquo; at the bottom of Answering; Waiting and Approvals are views inside Activity. Old links keep working.' },
    ],
  },
  {
    version: '4.2.41-preview',
    date: 'October 11, 2026',
    entries: [
      { type: 'added', html: '<strong>Grouping: one ticket per problem</strong> &mdash; when the same alert arrives again while its ticket is still open (a backup that fails every hour), the new copy is closed into the open ticket and counted there: &ldquo;seen 53 times&rdquo;. The first ticket is never touched and stays open until somebody resolves it. A different server is a different problem and keeps its own ticket. Switched on per workspace; on in IT.' },
      { type: 'added', html: '<strong>Grouping: the same request twice</strong> &mdash; when a person&rsquo;s second ticket is the same request as one they already have open (a second channel such as a Teams message, or a follow-up sent as a new e-mail), Ticket Pulse combines it into the first before anybody is assigned, and tells the first ticket what the second one said, including &ldquo;the requester says this is no longer needed&rdquo;. It does this on its own only when it is sure, it is the same person and the first ticket is still open. Anything less is a suggestion for a person.' },
      { type: 'added', html: '<strong>Tickets &rarr; Grouped</strong> &mdash; a new view in the Tickets rail for coordinators and admins: what waits for your decision (Combine, Link or Not related), every alert that repeated with its copies, what was combined on its own, each with <strong>Undo</strong>, and the senders Ticket Pulse has learned. An admin can turn grouping off, switch people&rsquo;s tickets to suggest-only, or correct what a sender is (&ldquo;Repeats itself&rdquo; or &ldquo;Every mail is its own item&rdquo;).' },
      { type: 'added', html: '<strong>Grouping in the morning e-mail</strong> &mdash; the weekday &ldquo;closed as noise&rdquo; e-mail to admins now also says how many repeats were closed into which tickets, what was combined, and what waits for you, with a link to the Grouped view.' },
      { type: 'improved', html: '<strong>Grouped copies do not inflate the numbers</strong> &mdash; a repeat or a combined copy is left out of the ticket totals, like noise, and takes the category of the ticket it joined. Undo puts it back as its own ticket and counts it again.' },
      { type: 'changed', html: '<strong>Alert storms retired where grouping is on</strong> &mdash; the older rule that folded a burst of alerts under a parent (three alerts in two hours) kept missing slow, steady repeats: one weekend-long backup failure became 11 parent tickets. Where grouping is on it no longer runs. The &ldquo;Fired&rdquo; / &ldquo;Resolved&rdquo; pairing in Settings &rarr; Alert correlation is unchanged.' },
    ],
  },
  {
    version: '4.2.40-preview',
    date: 'October 11, 2026',
    entries: [
      { type: 'added', html: '<strong>Knowledge: answer from the articles first</strong> &mdash; a new order for Auto-help, switched on per workspace in Knowledge &rarr; Answering. Every new ticket that passes the safety rules is checked against the articles; a playbook is no longer needed for a ticket to get an answer, so publishing an article is enough to make it usable. One short check runs first: can written instructions help this requester, or does a person have to do something? Tickets that need a person are left alone and are not counted as gaps.' },
      { type: 'added', html: '<strong>Knowledge &rarr; Answering: one dial per category</strong> &mdash; for each category, during business hours and after hours, choose what Auto-help may do with an answer: Off, Draft only, Suggest to agent, or Send when sure. A subcategory follows its category unless you set it, and a category follows &ldquo;Everything else&rdquo;. Each category can also carry notes on how to answer, its own stay-quiet rules, and &ldquo;Always checked by a person&rdquo; for passwords, access and security. Every category starts at Draft only.' },
      { type: 'added', html: '<strong>&ldquo;Send when sure&rdquo; is earned, per category</strong> &mdash; it stays locked until that category has enough reviewed answers of its own (30 reviewed, 85 % good, none marked wrong recently, 20 sent by agents), and never opens for a category that is always checked by a person. The Answering page shows how far each category is.' },
      { type: 'added', html: '<strong>How sure each answer is</strong> &mdash; every drafted answer is now rated Sure, Fairly sure or Doubtful from things that can be observed: whether the knowledge fully covers the request, how well the best article matched, whether that article was checked by a person and is in date, and the answer&rsquo;s own confidence against the category&rsquo;s bar. A sure answer gets the level set for its category; a less sure one drops a level; a doubtful one is only recorded. An answer never moves up a level.' },
      { type: 'improved', html: '<strong>Gaps by category</strong> &mdash; in a workspace that answers from Knowledge first, the Gaps tab groups unanswered questions by category, so a category with no playbook shows its gaps too.' },
      { type: 'improved', html: '<strong>Activity says &ldquo;Needs a person&rdquo;</strong> &mdash; a ticket the new check left for a person shows that, with the reason, where it used to say &ldquo;No match&rdquo;. Drafts show how sure they were and why they stayed a draft.' },
    ],
  },
  {
    version: '4.2.39-preview',
    date: 'October 10, 2026',
    entries: [
      { type: 'fixed', html: '<strong>On-call: &ldquo;Needs cover&rdquo; only for days that can still be covered</strong> &mdash; a week kept saying &ldquo;Needs cover&rdquo; when the only uncovered time was a day already over, for example when a cover was set on the evening of the first day away. A day that has passed no longer counts, on the On-call page, in Settings and in the daily reminder to the coordinator.' },
    ],
  },
  {
    version: '4.2.38-preview',
    date: 'October 10, 2026',
    entries: [
      { type: 'improved', html: '<strong>On-call page, redrawn</strong> &mdash; the page now opens on who has the phone right now: their photo, until when, how long is left, how far through their turn they are, and buttons to reach them by Teams or e-mail. Beside it: who takes over next and when, and your own next turn.' },
      { type: 'added', html: '<strong>The next seven nights</strong> &mdash; under the person on call, one face per night for the coming week, with holidays marked.' },
      { type: 'added', html: '<strong>Twelve weeks at a glance</strong> &mdash; a strip with one block per week in its person&rsquo;s colour, split where a cover takes over, with a line where today is. Pick a block to find that week in the list. The list now shows faces, &ldquo;This week / Next week / In 3 weeks&rdquo;, the holidays inside each week and the days the scheduled person is away.' },
      { type: 'added', html: '<strong>Calendar view</strong> &mdash; switch from Weeks to Calendar to see three months as grids. Each day takes the colour of whoever has the phone that night; a handover day is split in two colours; holidays and days that need cover are marked. Pick a day and the page says it in words. Your choice of view is remembered.' },
      { type: 'added', html: '<strong>The rotation, as people</strong> &mdash; the order shown as faces, with who has this week and the date each person&rsquo;s next week starts.' },
      { type: 'added', html: '<strong>Add on-call to your calendar</strong> &mdash; &ldquo;Add my turns to my calendar&rdquo; downloads your own turns as a calendar file for Outlook; &ldquo;Calendar file&rdquo; downloads the whole schedule. The file is a copy: download it again after a cover changes.' },
      { type: 'improved', html: '<strong>On-call page for admins</strong> &mdash; a &ldquo;Change the rotation&rdquo; link goes straight to Settings &rarr; Urgent Response.' },
    ],
  },
  {
    version: '4.2.37-preview',
    date: 'October 10, 2026',
    entries: [
      { type: 'added', html: '<strong>Urgent response</strong> &mdash; a new set of fixed rules so an urgent ticket always has an owner who is at work, and somebody touches it within a set time. Three steps, each with its own switch: when assigning, the AI never gives an Urgent or High ticket to someone who is not at work; when a ticket becomes Urgent and its owner is away, it moves to someone at work straight away; and if nobody touches an Urgent ticket, the people at work are told after 15 minutes and it moves after 30. No AI is involved in these decisions. Off in every workspace; IT starts in Shadow, where everything is worked out and recorded but no ticket moves and nobody is told.' },
      { type: 'added', html: '<strong>Settings &rarr; Urgent Response</strong> &mdash; one page per workspace, for admins. <em>Rules</em> shows the three steps left to right with their priorities and minutes, who is told (Teams, e-mail or both), what happens when nobody is at work, and a line estimating what the last 30 days would have looked like with the settings on screen. <em>Log</em> lists every action with the reason in one sentence, 30-day counts, and an Undo on each move. Every settings change is recorded with who made it. The old Urgent Escalation settings are the fourth tab, <em>Requester escalation</em>.' },
      { type: 'added', html: '<strong>How the next owner is picked</strong> &mdash; always in the same order: at work now and not on leave, has the skill for the ticket&rsquo;s category, fewest open tickets, least recently given a ticket. The same sentence that explains a move appears on the ticket&rsquo;s Activity, in the Log and in the notices.' },
      { type: 'added', html: '<strong>On-call rotation with cover</strong> &mdash; Settings &rarr; Urgent Response &rarr; On-call holds the weekly order, the handover day and time (Monday 5:00 p.m. by default) and the next eight weeks. When the on-call person is on leave the week says &ldquo;Needs cover&rdquo; and is never skipped automatically: an admin sets a cover for the week or part of it, or asks the others in the rotation, and the first to accept takes it. The long-term order does not change.' },
      { type: 'added', html: '<strong>On-call page</strong> &mdash; everyone, agents included, has a new On-call page with who is on call now, the next eight weeks, their own weeks and any cover request sent to them, with <em>Take it</em> and <em>Not this time</em>. A cover request also shows as a small prompt in the corner of the app and arrives by Teams and e-mail.' },
      { type: 'added', html: '<strong>Urgent clock on the ticket</strong> &mdash; while the clock is running in a Live workspace, the ticket shows one line under its title, such as &ldquo;Urgent: untouched for about 12 min. The team is told at 15 min; it moves at 30 min.&rdquo; Any reply, note or change by an agent stops it; nothing the requester does counts.' },
      { type: 'added', html: '<strong>Weekly summary and analytics</strong> &mdash; workspace admins get a short Monday e-mail with what Urgent response did the week before (or would have done, in Shadow), and Analytics &rarr; Automation Ops has an Urgent response panel with the counts per step. No per-person numbers.' },
      { type: 'improved', html: '<strong>Requester&rsquo;s after-hours contact follows the on-call rotation</strong> &mdash; when the weekly rotation is set up on the new On-call tab, the after-hours contact shown to requesters uses it, including the handover time and any cover.' },
    ],
  },
  {
    version: '4.2.36-preview',
    date: 'October 9, 2026',
    entries: [
      { type: 'added', html: '<strong>On/Offboarding: change who has a ticket, in place</strong> &mdash; on the People page, each open child ticket now has the assignee picker. Pick a person and the ticket is theirs; a ticket that lives in FreshService is written there first. A sleeping ticket with no owner can be given one, and it keeps that owner when it wakes.' },
      { type: 'improved', html: '<strong>On/Offboarding: &ldquo;Switch to after the fact&rdquo; only when it would do something</strong> &mdash; the action now appears only on a departure that still has an open ticket the switch would close, sits under the list of tickets instead of the top corner, and the confirmation names the tickets it will close.' },
      { type: 'fixed', html: '<strong>Approvals</strong> &mdash; the coloured bar on the selected tab no longer sticks out past the tab&rsquo;s rounded corners.' },
      { type: 'improved', html: '<strong>One place to request an approval</strong> &mdash; &ldquo;Request approval&hellip;&rdquo; is gone from the ticket&rsquo;s More menu. Use the + on the Approvals tab.' },
      { type: 'improved', html: '<strong>Your signature shows inside the reply</strong> &mdash; the signature is no longer in a separate box under the editor. It now sits directly under your text, as the requester will receive it. It is still added automatically, so do not type it; &ldquo;Change&rdquo; and &ldquo;Hide&rdquo; are in the small line under it.' },
      { type: 'added', html: '<strong>Delete your own notes</strong> &mdash; anyone who can write on a ticket can now delete an internal note they wrote themselves on a Ticket Pulse ticket. Admins can still delete any note. Replies that were sent, and other people&rsquo;s notes, cannot be deleted.' },
      { type: 'improved', html: '<strong>Phone numbers</strong> &mdash; North American numbers show in one form without the +1, such as (778) 644-0541, and the copy button copies just the ten digits. Numbers are no longer links. Extensions and international numbers are unchanged.' },
      { type: 'improved', html: '<strong>Ticket header</strong> &mdash; the green Close switch is now a plain &ldquo;Close ticket&rdquo; button at the end of the row, after Macros, so it no longer reads as the ticket&rsquo;s status. The ticket number is larger and leads the title.' },
      { type: 'changed', html: '<strong>Park is for dates only</strong> &mdash; &ldquo;Waiting on someone&rdquo; is removed from the Park dialog. To wait on the requester or another person, set the ticket to Pending Response. Tickets already parked that way are not affected.' },
      { type: 'changed', html: '<strong>Skills are learned from closed tickets, not from assignments</strong> &mdash; a skill used to be added the moment a ticket was assigned, even when the AI chose wrongly. Now the person holding a ticket when it is closed earns the skill: basic at the first closed ticket in a category, intermediate at 10, advanced at 25. Expert is only ever set by a person. Noise, duplicates and tickets closed by automation do not count, and a level a person has set is never changed.' },
      { type: 'changed', html: '<strong>Assignment scoring</strong> &mdash; someone with no skill in a ticket&rsquo;s category now scores 0.1 on the skill factor instead of 0.25, so people who have the skill are preferred more strongly.' },
      { type: 'added', html: '<strong>Learned skills review</strong> &mdash; Assignment Review &rarr; Competencies has a new tab for admins, &ldquo;Learned skills&rdquo;: every skill the system added, grouped by person, with how many tickets that person has closed in the category. Keep it, change its level or remove it, one at a time or several together.' },
    ],
  },
  {
    version: '4.2.35-preview',
    date: 'October 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>On/Offboarding: no second ticket for the same new-hire work</strong> &mdash; the account script still files its own &ldquo;NH Laptop&rdquo; and &ldquo;NH Workstation&rdquo; tickets when it creates a new user. When the onboarding family already has that Laptop or Workstation ticket, the script ticket is now closed as a duplicate the moment it arrives, before it is routed to a second person, with a note on each ticket pointing at the other. The account details stay on the script ticket. A script ticket that somebody already holds is linked and left alone. This is a stop-gap until the script stops filing tickets.' },
      { type: 'fixed', html: '<strong>Other-teams assignees now reach the FreshService copy of a Ticket Pulse ticket</strong> &mdash; assigning a ticket created in Ticket Pulse to someone outside the IT groups (the Coreshack people) left the FreshService copy with its previous assignee, because FreshService refuses an assignee who is not in the ticket&rsquo;s group. The copy is now moved to that person&rsquo;s own FreshService group, as already happened for tickets that started in FreshService. The ticket&rsquo;s group in Ticket Pulse is unchanged, and IT assignments never change a group.' },
    ],
  },
  {
    version: '4.2.34-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'added', html: '<strong>View as</strong> &mdash; super admins have a new entry in the profile menu: &ldquo;View as&hellip;&rdquo;. Try on a role in the current workspace (Read-only, Standard, Reviewer, Workspace admin, Agent) or look at Ticket Pulse as a named person. The server applies the view, so what you see is exactly what they get. As a role you stay yourself and can act; as a person the view is read-only, so nothing is ever done in their name. A bar at the bottom of every page takes you back.' },
      { type: 'improved', html: '<strong>Admins are now called Super admins</strong> &mdash; the Settings section is renamed and says plainly what it is: the people who see every workspace and every setting whatever their role under Members. Members now marks those people (&ldquo;Super admin &middot; role not applied&rdquo;) and says so when you change their role.' },
      { type: 'fixed', html: '<strong>Removing a super admin takes effect at once</strong> &mdash; someone taken off the list used to stay an admin in their open session for up to seven days. Their next page load now uses their workspace role.' },
      { type: 'added', html: '<strong>Mail Workflows: Send Teams message</strong> &mdash; a new step that has the Ticket Pulse bot message people in Teams: named people, members of an internal group, the members of the ticket&rsquo;s group or the assignee. A ready-made workflow, &ldquo;Nobody picked this up: tell the team in Teams&rdquo;, uses it with the &ldquo;unassigned for N hours&rdquo; trigger. Only active team members of the workspace are messaged, and Teams must be switched on for the workspace.' },
      { type: 'improved', html: '<strong>Spell-check in every editor</strong> &mdash; the reply, note, description, signature, Knowledge and workflow e-mail editors now ask the browser for spell-check explicitly, in Canadian English. Text you type is underlined as in any other web page; if nothing is ever underlined, spell-check is switched off in the browser itself.' },
      { type: 'improved', html: '<strong>On/Offboarding</strong> &mdash; &ldquo;Reassign by office&rdquo; is no longer offered on a family whose tickets are all asleep with no owner (they are assigned when they wake).' },
    ],
  },
  {
    version: '4.2.33-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>On/Offboarding: nobody is assigned until the work is due</strong> &mdash; child tickets for a start or a last day that is still weeks away now sleep with <em>no owner</em>. On the day they wake, Ticket Pulse picks the owner from who is here then: the people listed for that ticket (in turn), the office team for a new hire (one person for the hire), or the normal AI routing. A start-date change in the meantime moves everything quietly; nobody has to be told.' },
      { type: 'improved', html: '<strong>Earlier wake-up</strong> &mdash; new-hire tickets wake 21 days before the start (was 14); departure tickets wake 14 days before the last day (was the Monday of that week). Work that is already inside that window is created awake and assigned at once, as before.' },
      { type: 'improved', html: '<strong>No gaps</strong> &mdash; a ticket that wakes gets its due date back on the start or last day, a start more than six months away is parked again when its park runs out, and a ticket that is awake with no owner is picked up within minutes. &ldquo;Park until needed&rdquo; on a family puts existing tickets on the same footing.' },
    ],
  },
  {
    version: '4.2.32-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'added', html: '<strong>On/Offboarding: tickets sleep until they are needed</strong> &mdash; the child tickets of a new hire or a departure are parked as soon as they are created and wake at the lead time before the date (new hire: 14 days before the start; departure: the Monday of the last week). A family under People has a &ldquo;Park until needed&rdquo; button for tickets created before this release.' },
      { type: 'improved', html: '<strong>Date changes from HR move everything</strong> &mdash; when HR changes a start date, a last day or a contract end, the due dates <em>and</em> the parks of the notice and every open child move together, with a note on each. If the new date is close, parked tickets wake at once.' },
      { type: 'fixed', html: '<strong>HR notices read correctly</strong> &mdash; checked against 14 months of notices: a start date more than six months ahead (interns) is now read, as are notices whose text arrives without spaces, &ldquo;New Hire (Feb 01 - FDR): &hellip;&rdquo; subjects, a name followed by a bracketed note, and the one-line transfer notice.' },
    ],
  },
  {
    version: '4.2.31-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>On/Offboarding: faces and a switch</strong> &mdash; People now shows each person&rsquo;s photo where the directory has one, and a &ldquo;With&rdquo; column with the faces of whoever holds their tickets. A switch above the list shows everyone, only onboarding or only offboarding.' },
      { type: 'improved', html: '<strong>New hires by office</strong> &mdash; Edmonton goes to the Calgary team, Kingston to Toronto, and Halifax has its own team. When everyone on an office&rsquo;s team is off that day, anyone else takes the new hire.' },
      { type: 'fixed', html: '<strong>Reassign by office</strong> now hands a new hire to whoever holds the fewest open new-hire tickets, so one person no longer collects several in a row.' },
    ],
  },
  {
    version: '4.2.30-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'added', html: '<strong>On/Offboarding: new hires go to the IT people of their office</strong> &mdash; Settings has a new list, &ldquo;New hires by office&rdquo;: which people look after the new hires of which office (Vancouver and vicinity, Toronto, Calgary, Ottawa and Montreal), and who takes turns for every other office. A new hire&rsquo;s Laptop and Workstation both go to one person from that list, in turn; anyone off that day is skipped.' },
      { type: 'added', html: '<strong>Reassign by office</strong> &mdash; an open new-hire family under People has a &ldquo;Reassign by office&rdquo; button: tickets held by somebody outside the office&rsquo;s list move to one person on it, with a note on each.' },
    ],
  },
  {
    version: '4.2.29-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'added', html: '<strong>On/Offboarding: several people on one child ticket</strong> &mdash; a child such as Phone can now list more than one person under Settings. Each new ticket still goes to one of them: they take turns, and anyone who is off that day is skipped.' },
      { type: 'added', html: '<strong>On/Offboarding: organise people who were announced before Live</strong> &mdash; once the section is Live, People shows &ldquo;Not organised yet&rdquo;: departures and new hires whose notice arrived earlier. Organise takes in the tickets that already exist (FreshService child tickets, NH Laptop and NH Workstation) and creates only the missing ones, so later date changes and cancellations reach every ticket.' },
    ],
  },
  {
    version: '4.2.28-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'added', html: '<strong>Site stats</strong> &mdash; super admins have a new page under Settings &rarr; Site stats: how many people use Ticket Pulse each day, who was last seen when, which pages and actions are used most and where the time goes, and at which hours. Counts always say how many people they are out of.' },
      { type: 'added', html: '<strong>What is recorded</strong> &mdash; page names, time with a page open and actions such as reply or assign. Ticket content, search text and network addresses are not recorded. Detailed records are kept for 90 days and daily summaries for one year. Your Profile page says the same.' },
    ],
  },
  {
    version: '4.2.27-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>ContinuIT avatar</strong> — tickets and notes from ContinuIT now show its own mark (a calendar with a follow-up loop) instead of plain initials.' },
      { type: 'added', html: '<strong>Integrations can create tags</strong> — an integration granted “Create new tags” can add a tag that doesn’t exist yet while tagging a ticket. ContinuIT uses it to tag tickets with the meeting series they came from.' },
    ],
  },
  {
    version: '4.2.26-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Assetron device finder</strong> — a filter (for example Make: Dell) could still show devices from the previous filter when Assetron listed the same device twice. Each device now shows once and the table always matches the filters.' },
    ],
  },
  {
    version: '4.2.25-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>Office photos</strong> — ContinuIT office requesters now show their own office photo as the avatar (Brisbane, Calgary, Vancouver and the rest); an office without a photo keeps the building mark.' },
    ],
  },
  {
    version: '4.2.24-preview',
    date: 'October 8, 2026',
    entries: [
      { type: 'added', html: '<strong>Offices as requesters</strong> — ContinuIT office check-in tickets can now have the office itself as requester (“Brisbane Office”, with a building avatar and the office under the name) instead of the office manager.' },
      { type: 'improved', html: '<strong>Replies on automation tickets</strong> — when the requester is an automation mailbox that is never e-mailed, replies now go to the people Cc’d on the ticket (the office contact) instead of to nobody.' },
    ],
  },
  {
    version: '4.2.23-preview',
    date: 'October 7, 2026',
    entries: [
      { type: 'fix', html: '<strong>Tickets list on a laptop shows its columns</strong> &mdash; on a window narrower than 1280 pixels, a Dense list (or one with many columns) scrolled sideways over the four-column tablet layout: the subject stretched across empty space and there was nothing to scroll to. The list now uses the full column layout whenever its card is wide enough, with the checkbox and subject pinned while the other columns slide. On a narrow card it keeps the short layout and does not scroll.' },
      { type: 'improvement', html: '<strong>Scroll arrows are a personal switch</strong> &mdash; the round arrows over a list that scrolls sideways covered row content. They are off by default; turn them on under Columns &rarr; Scroll arrows. Dragging the list, Shift + wheel, the arrow keys and the scrollbar work as before.' },
      { type: 'fix', html: '<strong>A category FreshService does not know no longer blocks the assignment</strong> &mdash; when the AI picked a Ticket Pulse subcategory with no matching FreshService lookup record, the whole write-back failed and the ticket stayed unassigned. The category is now written without the subcategory, the run says so, and the assignment goes ahead.' },
      { type: 'fix', html: '<strong>A ticket unassigned in Ticket Pulse is always re-routed</strong> &mdash; re-routing a FreshService ticket after an agent handed it back waited for the sync to notice the change in FreshService; when the sync missed it, the ticket stayed with nobody. Ticket Pulse now re-routes from its own record ten minutes after the hand-back if nothing else has.' },
      { type: 'fix', html: '<strong>After-hours e-mail: the phone row has no image</strong> &mdash; new Outlook kept cutting the phone badge. The row now shows a telephone symbol as text in a tinted circle, which a mail client cannot crop.' },
      { type: 'improvement', html: '<strong>Workflows: custom fields are read again after a Wait step</strong> &mdash; a workflow that waits now continues with the ticket&rsquo;s current custom fields, so a field another system fills in a few seconds after the trigger reaches the conditions and the e-mail.' },
    ],
  },
  {
    version: '4.2.22-preview',
    date: 'October 7, 2026',
    entries: [
      { type: 'fix', html: '<strong>Dropdowns in the Availability settings panels open again</strong> &mdash; in the edit panels (leave types, offices, groups, rules) the lists for Colour, Booked in, Shows as and Colleagues see opened behind the panel, so nothing seemed to happen. Dropdown lists now always open on top of any panel or dialog.' },
      { type: 'improvement', html: '<strong>Different vacation days per person</strong> &mdash; the leave type&rsquo;s &ldquo;Days per year&rdquo; is the default; the edit panel now says where to give someone their own number (15, 20, 25&hellip;): <em>Availability &rarr; Settings &rarr; People</em>, in that type&rsquo;s &ldquo;days/yr&rdquo; column.' },
    ],
  },
  {
    version: '4.2.21-preview',
    date: 'October 7, 2026',
    entries: [
      { type: 'fix', html: '<strong>Teams daily digest counts only open tickets</strong> &mdash; the digest counted every ticket without a resolved or closed date as open, which included closed and deleted tickets that never got one, and it stopped counting at 200. It now counts tickets in an open or pending status, the same as the Tickets page, with no cap; the list shows the ten most urgent and &ldquo;and N more&rdquo; follows the real total.' },
    ],
  },
  {
    version: '4.2.20-preview',
    date: 'October 7, 2026',
    entries: [
      { type: 'fix', html: '<strong>Approval notes keep their formatting on the ticket</strong> &mdash; a question, comment or answer written with tables, bold text or lists arrived formatted in the e-mail but showed as one flat paragraph on the ticket. The ticket now shows it as written, quoted under who asked whom. The approval request and decision cards keep the formatting of the request, the decision note and the condition too. Earlier approvals were updated.' },
    ],
  },
  {
    version: '4.2.19-preview',
    date: 'October 7, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Approvals: the category stands out</strong> &mdash; the approval category (for example &ldquo;Exceptional Phone Purchase&rdquo;) is now its own highlighted line above each request, on For you, All approvals and Needs your info, and stays visible when the request is open.' },
      { type: 'improvement', html: '<strong>Approvals open and close smoothly</strong> &mdash; opening a request glides open instead of snapping (off when Motion is set to Off in your preferences).' },
      { type: 'improvement', html: '<strong>One row per request in All approvals</strong> &mdash; a request sent to several approvers is one row that names them all (&ldquo;approvers Reza Zaim or Vahid Haeri&rdquo;). Once one of them decides, the others&rsquo; &ldquo;Superseded&rdquo; cancellations no longer show &mdash; just the decision (&ldquo;approved by Reza Zaim&rdquo;).' },
    ],
  },
  {
    version: '4.2.18-preview',
    date: 'October 7, 2026',
    entries: [
      { type: 'fix', html: '<strong>FreshService copies without a department sync again</strong> &mdash; FreshService now requires a department, so updating a copy that had none was refused on every try. The background sync now fills it in from the ticket or the requester&rsquo;s office (as saving from the ticket page already did) and sends the update again.' },
    ],
  },
  {
    version: '4.2.17-preview',
    date: 'October 7, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Approvals: clearer rows</strong> &mdash; the status now has its own column beside each request (a plain icon with the word under it) instead of sitting in the title line, with new, simpler status icons across Approvals and the ticket page. Title, people and request each have room to breathe.' },
      { type: 'improvement', html: '<strong>Click anywhere on an approval to open it</strong> &mdash; the whole card opens the request, the ticket summary and your decision. <strong>Quick approve</strong> on the row approves without a note, after the usual confirmation.' },
      { type: 'improvement', html: '<strong>Assetron devices in the approval</strong> &mdash; when a laptop is on hold in Assetron for the request, the opened approval shows it (model, serial, specs, who it is for and its Assetron state), as the ticket page does.' },
    ],
  },
  {
    version: '4.2.16-preview',
    date: 'October 7, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Approvals: decide with the ticket in view</strong> &mdash; on <em>For you</em>, each request now reads at full size, and who asked and for whom is one quiet line instead of a column of names. <strong>Decide</strong> opens the request in two halves: on the left, what is being asked (with its pictures) and a summary of the ticket &mdash; description, type, category, priority, agent and requester; on the right, your decision as four clear choices with Forward and Escalate underneath. No more opening the ticket to get context.' },
      { type: 'improvement', html: '<strong>All approvals in the same style</strong> &mdash; the full-size request, the one-line people and the ticket number as a link; <strong>Details</strong> opens the request, the ticket summary and what was decided, by whom and when.' },
    ],
  },
  {
    version: '4.2.15-preview',
    date: 'October 7, 2026',
    entries: [
      { type: 'fix', html: '<strong>API: an unknown <code>assigneeEmail</code> no longer fails the update</strong> &mdash; when the address is not an active agent in the workspace, the rest of the update (status, fields, note) still goes through and <code>assigneeEmail</code> is listed in <code>meta.ignoredFields</code>.' },
    ],
  },
  {
    version: '4.2.14-preview',
    date: 'October 7, 2026',
    entries: [
      { type: 'fix', html: '<strong>After-hours e-mail: phone icon no longer cut off in new Outlook</strong> &mdash; the round icons in e-mail action rows now sit in their own cell with a normal line height, the way Outlook expects, instead of a 1&nbsp;px text trick that Outlook clipped.' },
      { type: 'improvement', html: '<strong>Mail Workflows: &ldquo;Skip noise tickets&rdquo; is its own switch</strong> &mdash; every condition step now has a clear on/off switch for noise and spam (checked before the conditions), so adding conditions can never drop the noise check without you seeing it. New steps are called &ldquo;Conditions&rdquo;, and you can rename any step by clicking its name at the top of the side panel.' },
      { type: 'improvement', html: '<strong>Clearer Assignment icon</strong> &mdash; the left rail uses the new, taller ticket-to-person drawing, so it reads at laptop size.' },
      { type: 'feature', html: '<strong>Copy buttons beside the requester&rsquo;s e-mail and phone numbers</strong> &mdash; one click copies the address or number; a check mark confirms it.' },
      { type: 'fix', html: '<strong>API updates no longer drop fields silently</strong> &mdash; a ticket update that sends custom fields such as <code>bst_number</code> or <code>cc_recipients</code> next to <code>status</code> (instead of inside <code>customFields</code>) now stores them, <code>assigneeEmail</code> is accepted as the assignee, and anything still not understood is listed back in <code>meta.ignoredFields</code>. Custom fields and the assignee are written before the status, so a &ldquo;resolved or closed&rdquo; workflow sees them.' },
      { type: 'fix', html: '<strong>New custom fields appear in workflow conditions straight away</strong> &mdash; the condition field list refreshes when a custom field is saved in Ticket Ops, when the page is opened, and when you come back to the tab. It is also kept per workspace now.' },
      { type: 'feature', html: '<strong>Links in descriptions and messages are clickable</strong> &mdash; a pasted web address becomes a link that opens in a new tab; long ones show a short version, with the full address on hover.' },
    ],
  },
  {
    version: '4.2.13-preview',
    date: 'October 6, 2026',
    entries: [
      { type: 'fix', html: '<strong>Background checks no longer crowd FreshService</strong> &mdash; every three minutes Ticket Pulse compared its own tickets with their FreshService copies by reading about 50 conversations in a few seconds. When that met the 15-minute deleted-ticket check, FreshService paused all requests for up to 24 seconds and an open ticket page could time out. The comparison now reads one ticket a second on the same shared pace, stops whenever a person is waiting, and continues where it stopped on the next pass.' },
    ],
  },
  {
    version: '4.2.12-preview',
    date: 'October 5, 2026',
    entries: [
      { type: 'fix', html: '<strong>Workflow Preview sees the whole ticket</strong> &mdash; Preview built its own, shorter copy of the ticket, without its source, tags, custom fields, type, group, impact, urgency or due dates. A condition on any of those (for example &ldquo;Ticket source is Email&rdquo;) was false in every preview and the run stopped, while the same workflow passed on real tickets. Preview now uses the same ticket a live run does.' },
    ],
  },
  {
    version: '4.2.11-preview',
    date: 'October 5, 2026',
    entries: [
      { type: 'fix', html: '<strong>Workflow runs say why they stopped</strong> &mdash; a run that stopped at a condition always read &ldquo;Noise ticket skipped&rdquo;, because that is the fixed note on the Stop step, whatever the real reason. The run report now names the condition and what the ticket had, for example &ldquo;Skip noise tickets did not pass: Priority is Urgent (this ticket: Medium)&rdquo;.' },
      { type: 'fix', html: '<strong>Adding conditions no longer drops the noise check</strong> &mdash; conditions added to a &ldquo;Skip noise tickets&rdquo; step replaced its built-in noise rule without saying so. New conditions now start with &ldquo;Is noise/spam is not true&rdquo;; a step that lost its noise check shows a warning with a one-click fix; and the advanced rule is marked &ldquo;not used&rdquo; while conditions are set.' },
      { type: 'feature', html: '<strong>Workflow watch</strong> &mdash; the Mail Workflows list now flags a workflow whose noise check was replaced, or that keeps running but has sent nothing in 24 hours after sending regularly the week before. The same check is written to the server log every hour.' },
      { type: 'improvement', html: '<strong>On/Offboarding</strong> &mdash; &ldquo;Comings &amp; Goings&rdquo; is now &ldquo;On/Offboarding&rdquo;, and Assignment and Mail Workflows have new side-rail icons.' },
      { type: 'fix', html: '<strong>Availability settings show your workspace</strong> &mdash; Settings &rarr; People and Balances listed everyone from every workspace. They now list the people of the workspace you are in.' },
      { type: 'improvement', html: '<strong>Recipients: custom fields fold away</strong> &mdash; the &ldquo;From custom fields&rdquo; list in a workflow&rsquo;s Recipients step is collapsed until a field is picked, with a count of how many are selected.' },
      { type: 'fix', html: '<strong>Template HTML keeps its line breaks</strong> &mdash; editing a template in the rich editor rewrote its HTML as one long line. It now keeps one block per line, and HTML stored as one line opens in the code editor with a line per block. HTML that already has line breaks is left as written.' },
      { type: 'fix', html: '<strong>On-call phone icon in Outlook</strong> &mdash; the phone icon in the after-hours e-mail could be cut in half in Outlook&rsquo;s reading pane. The icon no longer sits inside the phone link and its cell has a fixed height; the same change is applied to every action row.' },
    ],
  },
  {
    version: '4.2.10-preview',
    date: 'October 5, 2026',
    entries: [
      { type: 'fix', html: '<strong>Today stands out on the wallchart</strong> &mdash; today&rsquo;s column had a faint tint that looked like a weekend. It is now a clear blue column with blue edges, from the date down to the last row, in light and dark.' },
    ],
  },
  {
    version: '4.2.09-preview',
    date: 'October 5, 2026',
    entries: [
      { type: 'feature', html: '<strong>Availability Overview</strong> &mdash; Availability now opens on an Overview: who is out this week with their photo, what kind of time away and when they are back; your balance (left, taken, booked, waiting) and your next time away; the holidays coming up (&ldquo;in 7 days&rdquo;); and how many of the team are away on each of the next ten working days, in the workload colours.' },
      { type: 'feature', html: '<strong>Wallchart</strong> &mdash; the team calendar is now a wallchart: faces next to names in a narrow column, rows grouped by office (or by approval group where a workspace uses them), one bar per leave split around weekends and holidays, a strip under the dates showing how many are away, today marked, weekends grey and holidays named. Choose the month or the next four weeks; the view is kept in the address so it can be shared.' },
      { type: 'feature', html: '<strong>Calendar</strong> &mdash; a new month view with each leave as a bar carrying the person&rsquo;s name, holidays named on their day and weekends grey. On a phone, the wallchart and the calendar show the same time away as a list by day.' },
      { type: 'feature', html: '<strong>Waiting requests for approvers only</strong> &mdash; requests still waiting for approval show (as a dashed outline) only to the people who decide them, the person who asked, and admins. Everyone else sees approved time away.' },
      { type: 'fix', html: '<strong>Service accounts left off the team</strong> &mdash; the &ldquo;Ticket Pulse&rdquo; automation agent and admin twins of real people no longer appear on the team views.' },
    ],
  },
  {
    version: '4.2.08-preview',
    date: 'October 5, 2026',
    entries: [
      { type: 'fix', html: '<strong>Team calendar shows your own team</strong> &mdash; Availability&rsquo;s team calendar and &ldquo;Out today&rdquo; listed every Ticket Pulse user from every workspace. They now show the active agents of the workspace you are in (people kept under &ldquo;Other teams&rdquo; are left out), plus you.' },
    ],
  },
  {
    version: '4.2.07-preview',
    date: 'October 5, 2026',
    entries: [
      { type: 'feature', html: '<strong>Teams cards stay in step with Ticket Pulse</strong> &mdash; an approval card in Teams now changes by itself when the approval is decided, cancelled, handed on or withdrawn anywhere else (Ticket Pulse, the e-mail link, another approver), so nobody acts on a stale card. An Autofill card turns into &ldquo;Created TP-&hellip;&rdquo; when you finish the ticket in Ticket Pulse instead.' },
      { type: 'fix', html: '<strong>Teams Autofill: Open in Ticket Pulse keeps your choices</strong> &mdash; the subject, requester, priority and Assign to you picked on the card were lost when you opened the draft in Ticket Pulse (a link cannot read the card). The button now saves them first and then shows the link, so the New Ticket page opens with the same choices, Let AI decide included.' },
      { type: 'fix', html: '<strong>Teams Autofill knows one person with two addresses</strong> &mdash; when a requester has a second address that is an alias on the same mailbox (for example an old company domain), Ticket Pulse kept one requester per address, so the card asked you to pick between two copies of the same person. It now asks the directory who owns each address and picks the person straight away, on their main address. Two different people with the same name are still offered as a choice.' },
    ],
  },
  {
    version: '4.2.06-preview',
    date: 'October 4, 2026',
    entries: [
      { type: 'fix', html: '<strong>Vacation Tracker sync catches up after a missed hour</strong> &mdash; the hourly sync occasionally skipped its slot. A check every few minutes now runs it whenever the last sync is more than 70 minutes old, so leave in Ticket Pulse is never more than a little over an hour behind.' },
    ],
  },
  {
    version: '4.2.05-preview',
    date: 'October 3, 2026',
    entries: [
      { type: 'fix', html: '<strong>Vacation Tracker works with an API v2 key</strong> &mdash; the Vacation Tracker connection now accepts either key type in its main field and talks to the matching API, so a v2 key keeps the hourly sync (and Availability&rsquo;s copy) running. No old key is needed.' },
    ],
  },
  {
    version: '4.2.04-preview',
    date: 'October 3, 2026',
    entries: [
      { type: 'feature', html: '<strong>Vacation Tracker API v2 key</strong> &mdash; Settings &rarr; Vacation Tracker has a separate &ldquo;API v2 key&rdquo; field with its own Test, for two-way sync with Availability. The existing key keeps running the hourly sync, and pasting a v2 key into it is now refused instead of breaking the sync.' },
    ],
  },
  {
    version: '4.2.03-preview',
    date: 'October 3, 2026',
    entries: [
      { type: 'feature', html: '<strong>More Availability rules</strong> &mdash; &ldquo;Booked too far ahead&rdquo; (for example WFH only this week and next), &ldquo;Too many days per person&rdquo; (for example one WFH day a week), and office limits with a different number per office (for example Vancouver 3 a day, every other office 1). People&rsquo;s offices come from their location.' },
      { type: 'feature', html: '<strong>Vacation days per person</strong> &mdash; admins can set each person&rsquo;s yearly allowance under Availability &rarr; Settings &rarr; People (vacation is set by seniority). Empty means the leave type&rsquo;s default.' },
      { type: 'feature', html: '<strong>Vacation Tracker keeps Availability up to date</strong> &mdash; while people still use Vacation Tracker, Ticket Pulse copies its leave every hour: new leave appears, changed dates follow, and cancelled or deleted leave is removed. Leave that came from Vacation Tracker is marked as such and is changed there.' },
    ],
  },
  {
    version: '4.2.02-preview',
    date: 'October 3, 2026',
    entries: [
      { type: 'fix', html: '<strong>Availability lists everyone from the start</strong> &mdash; the team calendar now includes every Ticket Pulse user as soon as Availability is opened (and refreshes every few hours), instead of only the people who had visited it.' },
    ],
  },
  {
    version: '4.2.01-preview',
    date: 'October 3, 2026',
    entries: [
      { type: 'feature', html: '<strong>Availability</strong> &mdash; Ticket Pulse now has its own time-away tracker (side rail &rarr; Availability). Book vacation, sick days, WFH, site visits, training and appointments in days, half days or hours; see your balances; and follow each request with the reason it was auto-approved or sent for approval.' },
      { type: 'feature', html: '<strong>Rules you can set per office, group or person</strong> &mdash; for example &ldquo;WFH no more than 4 weeks ahead&rdquo; or &ldquo;Vancouver: more than 3 people WFH in a week needs approval&rdquo;, plus blackout dates, minimum notice, maximum length and balance checks. Each rule can approve, send for approval, refuse or just warn, and the request shows which rule decided.' },
      { type: 'feature', html: '<strong>Approval groups</strong> &mdash; admins build groups of people with their own approvers (and delegates for when they are away). Groups can auto-approve some leave types. Approvers decide in the Approvals tab and get an e-mail when a request needs them.' },
      { type: 'feature', html: '<strong>Team calendar</strong> &mdash; a month view of who is away, working from home or on site, with &ldquo;out today&rdquo; at the top. Sick days and other private types show to colleagues only as &ldquo;Away&rdquo;.' },
      { type: 'feature', html: '<strong>Moving off Vacation Tracker</strong> &mdash; admins can import past and upcoming leave from Vacation Tracker and paste its balance report to set opening balances. Approved time away feeds the dashboard and AI assignment exactly as Vacation Tracker leave does today.' },
    ],
  },
  {
    version: '4.1.51-preview',
    date: 'October 3, 2026',
    entries: [
      { type: 'fix', html: '<strong>Background checks never crowd out your clicks</strong> &mdash; the 15-minute check for tickets deleted in FreshService now runs at an even pace and pauses whenever FreshService is busy or someone is waiting, so assigning or updating a FreshService ticket stays quick.' },
    ],
  },
  {
    version: '4.1.50-preview',
    date: 'October 3, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Deleted FreshService tickets leave sooner</strong> &mdash; open FreshService tickets are now re-checked every 15 minutes (was hourly), so a ticket deleted or marked spam in FreshService leaves Ticket Pulse lists within about 15 minutes.' },
    ],
  },
  {
    version: '4.1.49-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'fix', html: '<strong>Teams Autofill: no false &ldquo;picture could not be read&rdquo;</strong> &mdash; Teams sends a pasted picture twice (as an attachment and inside the message). The second copy was counted as another picture that failed to download. It is now recognised as the same picture.' },
    ],
  },
  {
    version: '4.1.48-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Teams Autofill: assign to anyone</strong> &mdash; the card&rsquo;s Assign to list now starts with Let AI decide, Me and Leave unassigned, followed by every agent in the workspace A&ndash;Z. Type in the box to find someone quickly.' },
    ],
  },
  {
    version: '4.1.47-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Dashboard goal is now AI-assigned, 90%</strong> &mdash; the band&rsquo;s Self-Pick gauge (goal 70%) dated from before AI assignment. It now shows the share of tickets the AI assigned (the App count over Total), with a 90% goal marker. Hover it for the counts.' },
      { type: 'fix', html: '<strong>Self tag on closed tickets</strong> &mdash; when you expand an agent on the Dashboard, tickets they picked up themselves now show the Self tag in the Closed / Resolved list too, not just in the open ones.' },
    ],
  },
  {
    version: '4.1.46-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Onboarding is now &ldquo;Comings &amp; Goings&rdquo;</strong> &mdash; the section covers new hires and people leaving, so the side rail, page title and icon now say so. Hover the icon for &ldquo;Onboarding &amp; offboarding&rdquo;. Same place, same address.' },
    ],
  },
  {
    version: '4.1.45-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'feature', html: '<strong>Assigning people from other teams</strong> &mdash; picking someone listed under &ldquo;Other teams&rdquo; for a FreshService ticket now moves the ticket to their own group (for example Coreshack) in the same step, instead of FreshService refusing because they are not in &ldquo;Everyone IT&rdquo;. The FreshService confirmation shows the group change before anything is written. IT team assignments are unchanged.' },
    ],
  },
  {
    version: '4.1.44-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'feature', html: '<strong>Close a ticket from the header</strong> &mdash; a green Close button now leads the action row on any ticket that is not closed yet. Ticket Pulse tickets ask you to confirm; FreshService tickets show the usual &ldquo;Sync change to FreshService&rdquo; check and close once FreshService confirms. Either way you go back to the list you came from, filters kept.' },
    ],
  },
  {
    version: '4.1.43-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'fix', html: '<strong>Deleting a ticket keeps your filters</strong> &mdash; after deleting a ticket you opened from a filtered list, you go back to that same list with its filters instead of the plain Tickets page.' },
    ],
  },
  {
    version: '4.1.42-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'fix', html: '<strong>Tickets deleted in FreshService leave Ticket Pulse sooner</strong> &mdash; opening a FreshService ticket that was already deleted (or marked spam) in FreshService now marks it straight away, instead of waiting for the hourly check.' },
    ],
  },
  {
    version: '4.1.41-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'feature', html: '<strong>Delete FreshService tickets from Ticket Pulse</strong> &mdash; a FreshService ticket&rsquo;s More menu has &ldquo;Delete in FreshService&hellip;&rdquo;: it moves the ticket to FreshService&rsquo;s trash (restorable there) and it leaves Ticket Pulse lists. Admins and reviewers only.' },
      { type: 'feature', html: '<strong>Bulk delete</strong> &mdash; select tickets on the Tickets page and press Delete&hellip; (up to 25 at a time). Ticket Pulse and FreshService tickets can be mixed; FreshService ones go one at a time and a failure never stops the rest. More than 5 tickets shows a report of each one; 5 or fewer, a short summary. Tickets that failed stay selected so you can try again.' },
    ],
  },
  {
    version: '4.1.40-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'fix', html: '<strong>No more stale &ldquo;ready to close&rdquo; e-mails for FreshService tickets</strong> &mdash; opening an older FreshService parent ticket could send a &ldquo;ready to close&rdquo; e-mail for children that closed long ago. It is still marked ready to close, but the e-mail only goes out when a child actually finished in the last day. Ticket Pulse tickets are unchanged.' },
    ],
  },
  {
    version: '4.1.39-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Fewer slow moments after an update</strong> &mdash; after Ticket Pulse restarts, open pages now refresh over a few seconds instead of all at once, and the sync-health check behind the admin banner is shared for 30 seconds instead of recomputed for every page.' },
    ],
  },
  {
    version: '4.1.38-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Scrolling the Tickets list sideways</strong> &mdash; when the list is wider than the screen, soft edge fades show there is more, and round arrows glide in on the edges to page one screen of columns (hold to keep going). The checkbox and Subject stay pinned while the rest slides, and the left arrow starts after them. You can also drag the list with the mouse, or press &larr; / &rarr; (Shift for a page).' },
      { type: 'feature', html: '<strong>Column map (optional)</strong> &mdash; turn it on under <em>Columns &rarr; Column map</em> for jump-to-column links and a mini-map above a wide list. Off by default, and only for you.' },
    ],
  },
  {
    version: '4.1.37-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'improvement', html: '<strong>New side-rail icons</strong> &mdash; a new icon for every page in the left rail (Dashboard, Tickets, Timeline, Analytics, Knowledge, Onboarding, Assignment, Mail Workflows, Agent Maps, Approvals), shown a little larger (24 px) with more room between them, and slightly larger labels when the rail is open. They take the page colour when active and work in dark mode.' },
    ],
  },
  {
    version: '4.1.36-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'improved', html: '<strong>Pictures in messages show as pictures</strong> &mdash; images in a reply or note appear as thumbnails instead of a row of file names; the file name shows when you hover. Where the text marks a picture that sits right below, it now just says &ldquo;🖼 picture&rdquo; instead of repeating the name.' },
      { type: 'new', html: '<strong>Step through attachments</strong> &mdash; the preview window has ‹ › buttons (or use the arrow keys) and shows &ldquo;2 of 5&rdquo;; from a message it steps through the ticket&rsquo;s files in conversation order, from the Attachments tab through the files in the filter you picked.' },
      { type: 'fixed', html: '<strong>Pictures shown twice</strong> &mdash; a picture pasted into a note or reply in Ticket Pulse also came back from FreshService as a second copy on the same message. New copies are no longer stored, and existing ones are hidden.' },
      { type: 'fixed', html: '<strong>Clearer Activity for reassignments</strong> &mdash; a reassignment made in Ticket Pulse now reads as one line, &ldquo;Jo Chen reassigned Jo Chen → Marcus Blackstock&rdquo;, instead of &ldquo;fs write back&rdquo;, &ldquo;reconciled the assignee&rdquo; and &ldquo;ownership ended → Unassigned&rdquo;. Status and priority changes made the same way read the same.' },
    ],
  },
  {
    version: '4.1.35-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Onboarding: Shadow families show under People</strong> &mdash; in Shadow, each person a departure or new-hire notice was recorded for is listed under People with an amber &ldquo;Shadow&rdquo; status; open a row to see the child tickets Live would create (title, due date, assignee) and the NH tickets it would link. Nothing is created.' },
    ],
  },
  {
    version: '4.1.34-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'improvement', html: '<strong>Tickets page counts load fast at the busiest times</strong> &mdash; they are shared for a few seconds between everyone in the workspace and refresh the moment a ticket changes, so no more 3&ndash;8 second waits in the morning.' },
      { type: 'fix', html: '<strong>Teams Autofill reads pictures pasted into the chat</strong> &mdash; a screenshot pasted straight into the Ticket Pulse chat was skipped (only attached files were read). It is read and attached now.' },
      { type: 'fix', html: '<strong>A missing attachment file shows as &ldquo;not found&rdquo;</strong> instead of raising an alarm in the server log.' },
    ],
  },
  {
    version: '4.1.33-preview',
    date: 'October 2, 2026',
    entries: [
      { type: 'improvement', html: '<strong>&ldquo;Shadow&rdquo; everywhere</strong> &mdash; the dry-run mode (runs, records what it would do, sends and changes nothing) is called Shadow in Mail Workflows and Onboarding, the same word as Auto-help. It was &ldquo;Observe-only&rdquo; in Mail Workflows and &ldquo;Observe&rdquo; in Onboarding; nothing else changed.' },
      { type: 'fix', html: '<strong>Onboarding in Shadow follows the whole family</strong> &mdash; a follow-up notice (Sam&rsquo;s NH Laptop/Workstation tickets, a date change, a cancellation, a re-sent notice) now shows what Live would do to the family Shadow recorded for that person, instead of &ldquo;no open family&rdquo;.' },
    ],
  },
  {
    version: '4.1.32-preview',
    date: 'October 1, 2026',
    entries: [
      { type: 'feature', html: '<strong>Onboarding / Offboarding</strong> &mdash; a new section (IT) that turns HR and BambooHR notices into ticket families: a departure gets Laptop, Phone, iPad, Disable Account and Decommissioning Account child tickets (Laptop, Phone and iPad when the account was already disabled), a new hire gets Laptop and Workstation. Date changes move every due date with a note; a cancellation closes the family. Every list, due offset and default assignee is editable, and every change is recorded. <em>Ships switched off</em> &mdash; FreshService stays the organiser until it is turned on; Observe mode shows what it would do first.' },
      { type: 'feature', html: '<strong>Autofill in Teams</strong> &mdash; paste a screenshot or a chat into the Ticket Pulse bot and it fills in the ticket: requester, category, priority and description, with Create ticket, Open in Ticket Pulse (pre-filled) and Discard on the card.' },
      { type: 'feature', html: '<strong>Disconnect an agent from the Teams bot</strong> &mdash; Settings &rarr; Teams has a Disconnect next to each connected agent. It removes the app from their Teams and nothing is sent to them until someone connects them again; &ldquo;Connect all agents&rdquo; leaves them alone.' },
      { type: 'feature', html: '<strong>&ldquo;Priority changed&rdquo; workflow trigger</strong> &mdash; fires when a ticket&rsquo;s priority moves in Ticket Pulse, FreshService or the API, with the old and new priority and whether it went up.' },
      { type: 'feature', html: '<strong>Workflow recipients from custom fields</strong> &mdash; To, Cc and Bcc can read addresses from any ticket custom field (to_recipients, cc_recipients, bcc_recipients, or one added later), comma-separated, at send time.' },
      { type: 'improvement', html: '<strong>Variables in the Call webhook step</strong> &mdash; the variables list sits under the body; a click inserts one. New <code>{{ ticket.url }}</code>: the link to the ticket in Ticket Pulse.' },
      { type: 'improvement', html: '<strong>Publish or delete a draft article</strong> &mdash; drafts have Publish and Delete on the Knowledge list and in the article header.' },
      { type: 'improvement', html: '<strong>Asking a question on an approval</strong> starts on &ldquo;Ask the approvers / agent only&rdquo;; the requester is a deliberate choice.' },
      { type: 'improvement', html: '<strong>Parking: one choice for a date or an ETA</strong> &mdash; &ldquo;Waiting until a date&rdquo; and &ldquo;In progress, with an ETA&rdquo; are one option now.' },
      { type: 'improvement', html: '<strong>Workflow list group headers</strong> read as titles with a thin rule, no longer like a highlighted row; the workflows under them are indented.' },
      { type: 'fix', html: '<strong>Templates panel</strong> opens toward the side with room, so it is no longer cut off on the right.' },
    ],
  },
  {
    version: '4.1.31-preview',
    date: 'October 1, 2026',
    entries: [
      { type: 'fix', html: '<strong>Ticket descriptions show &amp;nbsp; and other codes as normal text</strong> &mdash; a description sent as plain text with codes in it (TP-1742 showed &ldquo;TEst&amp;nbsp;&rdquo; on the approval page) now reads as written, on the approval page and the ticket page.' },
      { type: 'improvement', html: '<strong>Tickets page counts load in one pass</strong> &mdash; the cards above the queue used twelve separate counts; they are one now, so the page is faster at the morning peak.' },
      { type: 'fix', html: '<strong>Updating a FreshService ticket with a blank subject no longer fails</strong> &mdash; FreshService refuses an empty subject or description; Ticket Pulse fills a placeholder and tries once more.' },
      { type: 'improvement', html: '<strong>Moving holidays are added once for the whole company</strong> &mdash; Family Day, Good Friday, Victoria Day, Civic Holiday, Labour Day and Thanksgiving are added each year as one company-wide entry instead of one per workspace.' },
    ],
  },
  {
    version: '4.1.30-preview',
    date: 'October 1, 2026',
    entries: [
      { type: 'new', html: '<strong>Counts in the ticket filters</strong> &mdash; every status and every priority in the filter panel now shows how many tickets it has <em>in the view you are looking at</em> (your other filters applied), e.g. Open 45 · Pending 7 when you filter to your own tickets. Options with nothing in the current view are greyed out.' },
      { type: 'new', html: '<strong>Parked is its own status option</strong> &mdash; Parked sits in the Status filter with its own count. Parked tickets no longer hide inside Pending: ticking Pending shows pending tickets that are not parked, ticking Parked shows the parked ones. A workspace default that includes Pending keeps parked tickets in view.' },
      { type: 'improved', html: '<strong>&ldquo;only&rdquo; shortcut</strong> &mdash; hover any status or priority in the filters and click <em>only</em> to show just that one.' },
    ],
  },
  {
    version: '4.1.29-preview',
    date: 'October 1, 2026',
    entries: [
      { type: 'improved', html: '<strong>Autofill knows who is pasting</strong> &mdash; the agent creating the ticket is treated as the person who will work it. When you told the requester &ldquo;I&rsquo;ll ask someone on the team&rdquo;, the next step is now the work itself (&ldquo;Troubleshoot the printer&rsquo;s network access&hellip;&rdquo;), not &ldquo;Vahid to ask someone&rdquo;. Someone the requester suggests (&ldquo;Can Syd fix this?&rdquo;) is noted as a suggestion, not made the assignee.' },
      { type: 'improved', html: '<strong>Richer Autofill details</strong> &mdash; the bullets now pick up device and app names, what works and what fails, error text, location, how urgent it is and the requester&rsquo;s own diagnosis; the request, the details and the next step are separated by a blank line.' },
      { type: 'fixed', html: '<strong>Autofill finds the requester more often</strong> &mdash; names written &ldquo;Last, First&rdquo;, with a middle name or initial, or as a short form (Randy / Randall, Mike / Michael) now match the right person; the directory is also searched by last name, agents can be requesters, and when the AI lists the requester only among the people in the conversation it is still used.' },
    ],
  },
  {
    version: '4.1.28-preview',
    date: 'October 1, 2026',
    entries: [
      { type: 'improved', html: '<strong>Links can name their workspace</strong> &mdash; a link ending in <code>ws=&lt;id&gt;</code> (for example <code>/tickets?assignee=12&amp;status=Open&amp;ws=1</code>) opens in that workspace, even if you were last working in another one. E-mailed filter links (briefs, follow-ups) used to open in your last workspace and show the wrong queue. Ticket links already switched on their own; this covers list and filter links. The <code>ws</code> part is removed from the address once it has done its job.' },
    ],
  },
  {
    version: '4.1.27-preview',
    date: 'October 1, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Teams bell notifications</strong> &mdash; the Teams activity-feed alert for SLA breaches, urgent tickets and approvals was refused by Microsoft every time (it pointed at the Ticket Pulse website, and Teams only accepts its own links there). It now points at the Ticket Pulse app in Teams; clicking it opens your Ticket Pulse chat with the ticket card. The chat messages themselves were never affected.' },
    ],
  },
  {
    version: '4.1.26-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'new', html: '<strong>Attachments tab on tickets</strong> &mdash; every file on the ticket in one place, right after Conversation. Filter by where it came from: from the requester, agent replies, internal notes or uploaded to the ticket. Grid with picture previews or a compact list; click to preview, download in one click, and &ldquo;Go to message&rdquo; jumps to the message the file came with.' },
      { type: 'improved', html: '<strong>Tidier side panel</strong> &mdash; Attachments moved above Custom fields (newest five, with a link to the tab), uploads show who added them by name, and the AI runs card is gone &mdash; everything it showed is on the AI &amp; Routing tab.' },
    ],
  },
  {
    version: '4.1.25-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'fix', html: '<strong>GPT-6.1 Sol works for every AI task</strong> &mdash; it refuses the &ldquo;temperature&rdquo; setting some tasks send, so those calls failed on it. It is left out for GPT-6.1 now. Tested on 20 recent IT workflow e-mails: GPT-6.1 wrote drafts as good as GPT-6 Sol&rsquo;s but is about twice as slow, so the e-mails stay on GPT-6 Sol for now.' },
    ],
  },
  {
    version: '4.1.24-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'improved', html: '<strong>Related tab on tickets</strong> &mdash; Parent / child, Linked tickets and Related tickets moved out of the side panel into their own tab, between AI &amp; Routing and Tasks. The tab shows how many parent, child and linked tickets there are; the side panel now starts straight with the ticket fields.' },
      { type: 'improved', html: '<strong>Ticket tabs stand out more</strong> &mdash; the tabs are a little taller, and the numbers that ask for action (open tasks, related tickets) sit in a solid blue badge. The open-task count now shows before you open the Tasks tab.' },
    ],
  },
  {
    version: '4.1.23-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'new', html: '<strong>GPT-6.1 Sol is available</strong> &mdash; OpenAI&rsquo;s newest model can be picked under Settings &rarr; AI &amp; Routing for any AI task. It costs the same as GPT-6 Sol with cheaper repeated input, and OpenAI reports fewer factual errors. Nothing switches to it automatically: each task moves only after it has been compared on real tickets. Auto-help stays on Claude Sonnet 5.5.' },
    ],
  },
  {
    version: '4.1.22-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'improved', html: '<strong>&ldquo;Ticket arrived&rdquo; e-mails can wait for the category</strong> &mdash; the &ldquo;Ticket ready&rdquo; trigger now behaves exactly like &ldquo;Ticket arrived&rdquo;, just later: it fires only for tickets whose arrival would have sent the e-mail, keeps the day / after-hours / holiday split, never acknowledges a requester an agent already answered, and never runs for a ticket created with &ldquo;notify the requester&rdquo; off. So the arrival e-mail can name the category the AI chose instead of &ldquo;Being triaged&rdquo;.' },
    ],
  },
  {
    version: '4.1.21-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'improved', html: '<strong>Mail Workflows: a list first, then a page per workflow</strong> &mdash; the page now opens on a full-width list of every workflow, grouped by trigger, with search, filters (enabled, observe-only, failing, off, archived), state, kind, version and last run. Click one and it opens on a page of its own, with the whole width for the canvas; &ldquo;All workflows&rdquo; takes you back, and the browser&rsquo;s Back button works too. Each workflow has its own link.' },
      { type: 'fix', html: '<strong>The Templates menu scrolls</strong> &mdash; the last templates in the list were cut off at the bottom of the page. The list now scrolls inside the menu.' },
      { type: 'fix', html: '<strong>Ticket Pulse tickets are no longer marked Deleted by a FreshService check</strong> &mdash; ten seconds after a Power Apps ticket was created, a check on its FreshService copy got &ldquo;not found&rdquo; and marked the ticket Deleted (TP-1649). Tickets that belong to Ticket Pulse no longer take their status from that check.' },
      { type: 'improved', html: '<strong>&ldquo;Preview answer&rdquo; shows the real draft</strong> &mdash; when a playbook&rsquo;s last test was judged &ldquo;Not answerable&rdquo;, the preview used to fall back to a sample built from an article. It now shows the draft the test actually wrote, with a note saying it would not have been suggested, so you can see what was missing.' },
    ],
  },
  {
    version: '4.1.20-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'improved', html: '<strong>New look for Teams messages</strong> &mdash; every Teams message now opens with a coloured banner: the ticket subject (click it to open the ticket), the ticket number and requester, and a big icon with one word for what happened (🎫 Assigned, 💬 Reply, 📝 Update, ⏳ Due soon, 🔥 Overdue, ✅ Approval…). Under it: Category › Subcategory, a coloured priority and the due date in one framed panel, then the reply or note that just arrived and the ticket description with its formatting kept (lists, bold, links; long ones fold behind &ldquo;Show more&rdquo;). Approvals, the daily digest and the confirmations after a button press use the same style, and everything reads well in dark mode.' },
    ],
  },
  {
    version: '4.1.19-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'new', html: '<strong>Approve by day, auto by night</strong> &mdash; a new switch in Knowledge &rarr; Settings: outside business hours and on holidays (your Business Hours &amp; Holidays calendar), a proven playbook sends its answer without waiting for an agent. Only playbooks in approve mode that met their readiness checklist and aren&rsquo;t sensitive, and only clean answers at the confidence bar &mdash; partial answers still wait for the morning. Off everywhere until you switch it on; the settings card says which playbooks would qualify.' },
      { type: 'new', html: '<strong>Answered overnight, summarised in the morning</strong> &mdash; each answer Auto-help sends by itself after hours is marked &ldquo;Answered by Auto-help overnight&rdquo; in the ticket history, and the first business-hours morning brings one summary e-mail (to the people you name, or the workspace admins) listing them and what happened since.' },
      { type: 'new', html: '<strong>&ldquo;Ticket ready&rdquo; workflow trigger</strong> &mdash; fires once a new ticket is sorted and Auto-help has answered or decided not to, at most 3 minutes after it arrives and never overnight. Put requester mail on it so it doesn&rsquo;t race Auto-help; with &ldquo;merge into Auto-help&rdquo; on, the acknowledgement rides on top of an answer Auto-help sends by itself &mdash; one e-mail. New conditions: &ldquo;Ticket ready because&rdquo; and &ldquo;Auto-help answered the requester&rdquo;.' },
      { type: 'new', html: '<strong>Skip the &ldquo;assigned&rdquo; e-mail when Auto-help answered</strong> &mdash; a new option on &ldquo;Ticket assigned&rdquo; workflows: for a new ticket whose requester already has an Auto-help answer, that e-mail isn&rsquo;t sent. A later reassignment still sends. Off by default.' },
    ],
  },
  {
    version: '4.1.18-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'new', html: '<strong>Ticket Pulse in Microsoft Teams</strong> &mdash; Ticket Pulse can now message agents in Teams: a ticket assigned to you, the requester replying, someone else adding a note, a reopened ticket, a parked ticket waking up, an SLA about to breach or breached, and an approval waiting for your decision. From the message you can take the ticket, add a note, reply, snooze it for 4 hours or mute it.' },
      { type: 'new', html: '<strong>Choose what you hear about</strong> &mdash; Mail &amp; alerts has a Microsoft Teams section: each event is Teams, Digest or Off, plus a weekday daily digest of your open tickets. You never get a message about your own change; nothing comes while you are on leave or outside your work hours (urgent tickets and SLA breaches still do); quiet hours apply; several updates on one ticket arrive as one message.' },
      { type: 'new', html: '<strong>Approve from Teams</strong> &mdash; approvers get the request as a Teams message with Approve and Decline. Each asks you to confirm (with a note; a reason is required to decline) before anything is decided.' },
      { type: 'new', html: '<strong>Settings &rarr; Teams</strong> &mdash; admins switch Teams on per workspace, see which agents are connected, connect everyone in one click, set the defaults agents start with, and can post new unassigned tickets to a Teams channel.' },
    ],
  },
  {
    version: '4.1.17-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'improved', html: '<strong>More people can approve Auto-help answers</strong> &mdash; in approve mode, a suggested answer can now be sent or dismissed by the ticket&rsquo;s assignee, or by any reviewer or admin in the workspace. Everyone else sees who it is waiting for.' },
      { type: 'new', html: '<strong>Knowledge &rarr; Approvals</strong> &mdash; reviewers and admins get one list of every Auto-help answer waiting to be sent, with its ticket, requester and assignee. Read, edit and send, or dismiss, without opening each ticket. Whoever acts first wins.' },
      { type: 'new', html: '<strong>The assignee is told</strong> &mdash; when an Auto-help answer is waiting on a ticket assigned to you, you get one e-mail with a link to it (and the ticket history says so). Tickets assigned later are covered too.' },
      { type: 'improved', html: '<strong>A workflow&rsquo;s AI draft no longer blocks Auto-help</strong> &mdash; when a workflow has already drafted an acknowledgement, the Auto-help answer takes its place and the acknowledgement goes out on top of the answer, in one e-mail. Dismiss the answer and the workflow draft comes back.' },
      { type: 'improved', html: '<strong>Answered in FreshService? The suggestion steps aside</strong> &mdash; if an agent replies to the requester in FreshService while an Auto-help answer is waiting, the answer is set aside so nobody sends a second reply.' },
    ],
  },
  {
    version: '4.1.16-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'improved', html: '<strong>Bigger reply box</strong> &mdash; the reply, internal note and forward box on a ticket starts taller, so there is more room to write.' },
      { type: 'fixed', html: '<strong>Reply box border</strong> &mdash; the blue focus border now lines up with the formatting toolbar instead of sticking out past it.' },
    ],
  },
  {
    version: '4.1.15-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Updated sort shows real activity again</strong> &mdash; FreshService automations (&ldquo;Ticket Workflow executed &hellip;&rdquo;, the Supervisor rule that closes resolved tickets) and FreshService&rsquo;s echo of changes made in Ticket Pulse no longer count as an update, so old tickets stop jumping to the top of the Tickets page. Replies, notes and status changes by people still count. About 20,000 tickets had their Updated time corrected.' },
    ],
  },
  {
    version: '4.1.14-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'new', html: '<strong>Knowledge &rarr; Articles at a glance</strong> &mdash; the Articles page opens with how much knowledge there is (published, drafts, due for review), how often Auto-help quoted it in the last 30 days, and a coverage list: tickets per category next to published articles, so the gaps stand out. Click a category to see its articles.' },
      { type: 'improved', html: '<strong>Filters you can type in</strong> &mdash; filter articles by category, topic, owner or source by typing, sort by most quoted or longest since checked, and clear everything in one click. Each article now shows its owner, how often it was quoted and which playbooks prefer it.' },
      { type: 'new', html: '<strong>Auto-help prompts in Settings</strong> &mdash; Knowledge &rarr; Settings &rarr; Prompts shows what Auto-help is told for writing the answer, choosing the playbook and checking the answer. Edit the guidance (tone, how picky, how strict), save drafts, publish, compare any two versions side by side, restore an old one or go back to the default. The safety rules around it stay fixed, and the full prompt is shown so you see exactly what the AI gets.' },
      { type: 'new', html: '<strong>A signature for Auto-help answers</strong> &mdash; paste a signature in Knowledge &rarr; Settings &rarr; E-mail signature (formatting and logos are kept) and choose the line spacing. When an agent sends a suggested answer, it goes out with this signature instead of theirs, or with theirs added after it.' },
      { type: 'new', html: '<strong>Send to me</strong> &mdash; on any drafted run in Knowledge &rarr; Activity, &ldquo;Send to me&rdquo; e-mails you exactly what the requester would get (automated-answer line, answer, follow-up line and signature) under a &ldquo;Preview only&rdquo; band. Nothing goes to the requester.' },
    ],
  },
  {
    version: '4.1.13-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'new', html: '<strong>Auto-help picks the playbook by what the ticket asks</strong> &mdash; the AI now reads every switched-on playbook&rsquo;s &ldquo;When to help&rdquo; and chooses the one that fits (or none). The ticket&rsquo;s category is only a hint, so a ticket filed under the wrong category can still get the right help. Activity shows which playbook it chose and why.' },
      { type: 'improved', html: '<strong>Auto-help researches when the first search finds nothing</strong> &mdash; if the playbook may search, the AI now looks further (articles and solved tickets) instead of giving up. Every step must still name what it read.' },
      { type: 'improved', html: '<strong>Partial answers are suggested, clearly marked</strong> &mdash; in approve mode, an answer that left out steps the knowledge doesn&rsquo;t cover is now suggested to the agent with a &ldquo;Partial answer&rdquo; note listing what&rsquo;s missing. It is never sent on its own.' },
      { type: 'improved', html: '<strong>Articles in the ticket&rsquo;s category come first</strong> &mdash; search still reads every published article, but those in the ticket&rsquo;s category now clearly rank higher, and topics match whatever their capitals (&ldquo;VPN&rdquo; and &ldquo;vpn&rdquo;). The playbook summary now says so: &ldquo;Prefers N articles in its category&rdquo;.' },
      { type: 'fixed', html: '<strong>Auto-help follow-ups always have an owner</strong> &mdash; when an answer goes out before the ticket is assigned, the agent who sent it owns the follow-up.' },
    ],
  },
  {
    version: '4.1.12-preview',
    date: 'September 30, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Pasting pictures into a reply or note</strong> &mdash; screenshots pasted into the text (for example copied from Outlook or Word) no longer make the message &ldquo;too long to send&rdquo;. Each picture is attached as a file automatically, with a short &ldquo;[Pasted image attached]&rdquo; line where it was. Text-only messages can now be twice as long.' },
      { type: 'fixed', html: '<strong>Urgent escalation settings</strong> &mdash; opening them for the first time in a workspace could fail with a server error; it now opens every time.' },
    ],
  },
  {
    version: '4.1.11-preview',
    date: 'September 29, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Knowledge &rarr; Activity</strong> &mdash; the count line and the runs list now use the same word, &ldquo;No match&rdquo;, for tickets no playbook covers.' },
    ],
  },
  {
    version: '4.1.10-preview',
    date: 'September 29, 2026',
    entries: [
      { type: 'improved', html: '<strong>Every approval e-mail matches the new request e-mail</strong> &mdash; approved, approved with condition, not approved, escalated, forwarded, questions and answers, and the decision thread now share one layout: the state as a coloured word (&ldquo;&#9679; Approved&rdquo;), the approval category as the title, the ticket number linked underneath, notes set off by a thin line, and the action as a full-width button at the end. Dark mode reads properly in Outlook on phones.' },
    ],
  },
  {
    version: '4.1.09-preview',
    date: 'September 29, 2026',
    entries: [
      { type: 'improved', html: '<strong>Microsoft Sentinel</strong> — tickets from Sentinel show a shield-and-eye mark instead of “MS” initials, in the queue, search, the ticket page and approvals.' },
    ],
  },
  {
    version: '4.1.08-preview',
    date: 'September 29, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Auto-help drafts again</strong> &mdash; one step the knowledge didn&rsquo;t cover used to throw the whole answer away, so almost nothing was ever drafted. Auto-help now leaves out just the steps it can&rsquo;t back up and drafts the rest (marked partial, never sent without a person). It only stays silent when none of the answer is covered.' },
      { type: 'fixed', html: '<strong>&ldquo;Step 6 not supported&rdquo; now points at a real step</strong> &mdash; the run panel shows the numbered answer Auto-help tried to give, with the steps the knowledge doesn&rsquo;t cover crossed out, so the step number matches what you see. A partial draft lists what it left out.' },
      { type: 'improved', html: '<strong>Knowledge &rarr; Activity is simpler</strong> &mdash; two views: <em>Runs</em> (the default), with one line of counts at the top (drafted, not answerable, no playbook, skipped&hellip;) that also filters the list, and <em>By playbook</em>, one compact row per playbook instead of seven boxes each. A row opens the rest: approve-mode progress, cost, CSAT and the auto-mode checklist.' },
      { type: 'improved', html: '<strong>A clearer run panel</strong> &mdash; ticket and result first, then what Auto-help would have said (or why it didn&rsquo;t answer), what the team did and your review. Sources, raw steps and cost sit under &ldquo;Details&rdquo;.' },
    ],
  },
  {
    version: '4.1.07-preview',
    date: 'September 29, 2026',
    entries: [
      { type: 'improved', html: '<strong>Up to 5 hardware items on one approval</strong> — add or remove items with + and −. Each item is a device reserved from Assetron or a manual entry with the full editor (paste a list or an Excel range). The approver sees every device in the e-mail and on the approval page.' },
      { type: 'improved', html: '<strong>Request approval</strong> — a bold + on the Approvals tab starts a request from any tab.' },
      { type: 'improved', html: '<strong>Device filters</strong> — sections fold and unfold smoothly, one-value sections start folded and show their value, and the filter list keeps its header while it scrolls.' },
    ],
  },
  {
    version: '4.1.06-preview',
    date: 'September 29, 2026',
    entries: [
      { type: 'new', html: '<strong>Change the resolution due date on FreshService tickets</strong> &mdash; the pencil next to &ldquo;Resolution&rdquo; now works on FreshService tickets too. Pick a new date, confirm, and Ticket Pulse writes it to FreshService and checks FreshService kept it before showing it. FreshService tickets always keep a due date, so it can be moved but not removed.' },
      { type: 'new', html: '<strong>FreshService child tickets show in Ticket Pulse</strong> &mdash; a FreshService parent ticket now lists its child tickets under Parent / child, with each child&rsquo;s status and agent, and a child shows its parent. FreshService owns these links, so they are marked &ldquo;FreshService&rdquo; and change only in FreshService; Ticket Pulse follows within a few minutes. Children that are not in Ticket Pulse are listed by their FreshService number.' },
      { type: 'improved', html: '<strong>Closing a parent with open child tickets</strong> &mdash; FreshService will not resolve or close a parent while its child tickets are open. Ticket Pulse now checks with FreshService first and names the open children (for example &ldquo;#241814 (Open), #241815 (Pending)&rdquo;) instead of a vague refusal.' },
      { type: 'fixed', html: '<strong>Fewer AI assignment retries</strong> &mdash; when the AI left out the category label, the run had to resubmit its whole recommendation; the label is now filled in from the category it chose.' },
      { type: 'fixed', html: '<strong>AI assignment runs no longer stop after the first step</strong> &mdash; a run could end right after looking up the ticket, with nothing recommended, and be retried from scratch. It now carries on to a recommendation, and a run that ends without one is recorded as such instead of as a database error.' },
    ],
  },
  {
    version: '4.1.05-preview',
    date: 'September 29, 2026',
    entries: [
      { type: 'improved', html: '<strong>Request approval</strong> — “+ New request” now sits beside the Approvals heading (and in the ticket’s More menu). The request opens in a wider dialog with steps: pick what needs approval from compact cards, choose the hardware if it is a hardware category, then add the context.' },
      { type: 'improved', html: '<strong>Hardware step</strong> — choose “Reserve from Assetron” or “Manual entry” for hardware Assetron does not track (what and how many go at the top of the request).' },
      { type: 'added', html: '<strong>Device finder</strong> — every new device in Assetron at once, with filters down the side that show how many devices each choice leaves, a search box, and a sortable table with 25/50/100 per page.' },
    ],
  },
  {
    version: '4.1.04-preview',
    date: 'September 29, 2026',
    entries: [
      { type: 'improved', html: '<strong>New approval request e-mail</strong> &mdash; the approval category is the title, the ticket number links to the ticket, and the decision sits at the end as one row: Approve, Decline and Ask. Each button opens the approval page with that choice already picked; nothing is decided until you confirm there. Built for phones, and dark mode now reads properly in Outlook on Android and iPhone.' },
      { type: 'improved', html: '<strong>Approval page remembers the button you pressed</strong> &mdash; arriving from Decline or Ask opens that tab with the text box ready; Approve opens the Approve tab.' },
    ],
  },
  {
    version: '4.1.03-preview',
    date: 'September 29, 2026',
    entries: [
      { type: 'improved', html: '<strong>Laptop step on hardware approvals</strong> — a New Computer Upgrade request now asks plainly: “Reserve a laptop from Assetron” or “No laptop”, instead of a small checkbox.' },
      { type: 'fixed', html: '<strong>Assetron filters</strong> — Touch screen is one choice (Any / Yes / No); picking both answers used to fail with “Validation failed”. When Assetron has no new laptops, the picker says so instead of showing a lone filter, and Assetron errors now name the field.' },
    ],
  },
  {
    version: '4.1.02-preview',
    date: 'September 29, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Faster classification of already-assigned tickets</strong> &mdash; the AI now sees the current assignee&rsquo;s internal id with the ticket, so on already-assigned tickets Sonnet 5.5 no longer submits an invalid assignee and has to look up the team list to correct it.' },
    ],
  },
  {
    version: '4.1.01-preview',
    date: 'September 28, 2026',
    entries: [
      { type: 'new', html: '<strong>Claude Sonnet 5.5 is the default AI model</strong> &mdash; released today at the same price as Sonnet 5 and faster. Assignment runs, Auto-help, daily review and e-mail drafting now use it wherever Sonnet 5 was the default. In a side-by-side run on 16 recent IT and Accounting tickets it picked the same category every time and cost 17&ndash;25% less per ticket.' },
      { type: 'improved', html: '<strong>Sonnet 5 stays selectable</strong> &mdash; Settings &rarr; AI &amp; Routing still lists Claude Sonnet 5, so a workspace can switch back at any time.' },
      { type: 'fixed', html: '<strong>AI cost estimates for Sonnet 5</strong> &mdash; token-cost figures priced Sonnet 5 at the older Sonnet rate and overstated it by half; they now use $2 / $10 per million tokens.' },
    ],
  },
  {
    version: '4.1.00-preview',
    date: 'September 28, 2026',
    entries: [
      { type: 'new', html: '<strong>Knowledge: the AI decides which tickets a playbook takes</strong> &mdash; a playbook now covers its subcategories and says in plain words &ldquo;When to help&rdquo;. Auto-help&rsquo;s AI reads that with each ticket and decides whether it fits, so typos, other wording and other languages no longer keep a ticket out. Tickets it turns away show as &ldquo;Not this playbook&rdquo; with the reason. Word lists are still there under Advanced, with spelling variants (licence/license, set up/setup), plurals and small typos matched automatically.' },
      { type: 'new', html: '<strong>See the effect before saving</strong> &mdash; saving a playbook first shows how many of last month&rsquo;s tickets it would take, compared with the saved version, with examples gained and lost.' },
      { type: 'improved', html: '<strong>Playbooks and articles say how they connect</strong> &mdash; each playbook shows a one-line summary with the articles it can quote; each article shows which playbooks quote it (or warns that none do) and how often it was quoted.' },
      { type: 'improved', html: '<strong>Topics, not tags, on articles</strong> &mdash; article tags are now Topics, with suggestions and usage counts as you type; where an article came from (for example &ldquo;Drafted from tickets&rdquo;) is its own Source line. Research always uses every published article, verified solution and similar resolved ticket.' },
      { type: 'fixed', html: '<strong>Articles filter bar</strong> &mdash; a shorter search box and a wider category list; long option names are no longer cut off in any dropdown.' },
      { type: 'fixed', html: '<strong>&ldquo;Open Ticket Pulse&rdquo; buttons in classic Outlook</strong> &mdash; e-mail buttons no longer look like highlighted text in the Outlook desktop app.' },
      { type: 'fixed', html: '<strong>Re-opened view</strong> &mdash; shows only tickets still waiting after a reopen (no agent reply since), so every row matches the Re-opened state.' },
      { type: 'fixed', html: '<strong>Settings</strong> &mdash; no more empty space below long sections such as Ticket Ops.' },
      { type: 'fixed', html: '<strong>Mail Workflows templates</strong> &mdash; the Templates list opens fully on screen instead of being cut off on the left.' },
    ],
  },
  {
    version: '4.0.02-preview',
    date: 'September 28, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Notes backfill skips tickets deleted in FreshService</strong> &mdash; a ticket that no longer exists in FreshService is marked checked instead of being retried six times, so the overnight notes backfill keeps its pace.' },
      { type: 'fixed', html: '<strong>Error logging never hides the real error</strong> &mdash; logging a FreshService error could itself fail and replace the real message (&ldquo;Converting circular structure to JSON&rdquo;). The log now always records what FreshService actually said.' },
    ],
  },
  {
    version: '4.0.01-preview',
    date: 'September 27, 2026',
    entries: [
      { type: 'new', html: '<strong>Ticket Pulse 4 &mdash; now with Knowledge</strong> &mdash; the pulse of the queue meets what the team knows. Knowledge brings articles the team stands behind, playbooks per category, and Auto-help that drafts the first answer from them (an agent sends it). Version 4 is where Ticket Pulse builds on this.' },
      { type: 'new', html: '<strong>A new mark</strong> &mdash; the ticket and its heartbeat, now flowing into an open book. New app icon, a Knowledge icon in the rail, and fresh pictograms on the Knowledge tabs.' },
      { type: 'new', html: '<strong>Welcome to version 4</strong> &mdash; workspace admins see a one-time introduction to Knowledge; reopen it any time from the account menu (&ldquo;Ticket Pulse 4&rdquo;).' },
    ],
  },
  {
    version: '3.9.97-preview',
    date: 'September 27, 2026',
    entries: [
      { type: 'fixed', html: '<strong>FreshService notes for tickets never opened in Ticket Pulse</strong> &mdash; about 15,000 older FreshService tickets (mostly IT, 2025&ndash;2026) had never had their notes and replies fetched, and the notes backfill could not see them. They are now fetched once each, overnight and at weekends, faster while FreshService is quiet.' },
    ],
  },
  {
    version: '3.9.96-preview',
    date: 'September 27, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The AI no longer closes mail from our own people as noise</strong> &mdash; a ticket from a colleague, a forwarded or replied-to mail, or one an agent already owns is held for a person instead, with the AI&rsquo;s &ldquo;looks like noise&rdquo; kept as a label. Vendor newsletters and automated alerts still close as before.' },
      { type: 'fixed', html: '<strong>Overnight priority checks never close a ticket</strong> &mdash; the after-hours pass used to be able to close a ticket as noise and skip the morning run that would have routed it (an HR notice and a licence request were closed this way). It now only labels; the morning run decides.' },
      { type: 'fixed', html: '<strong>HR notices are parked, not closed</strong> &mdash; an &ldquo;On Leave&rdquo;, departure, transfer or new-hire notice that the AI thinks is noise is parked until its date instead.' },
      { type: 'fixed', html: '<strong>A noise close never touches an assigned ticket</strong> &mdash; checked again at the moment of closing, for rules and the AI alike.' },
      { type: 'new', html: '<strong>Daily &ldquo;closed as noise&rdquo; digest</strong> &mdash; weekday mornings, workspace admins get what the AI closed since the last digest (Monday covers the weekend), what was held back and why, and a count per noise rule. Each ticket links to its run, where <strong>Reopen &amp; route</strong> reopens it, clears the noise flag so it can&rsquo;t be closed again, and routes it like a new ticket.' },
      { type: 'fixed', html: '<strong>Auto-help catch-up</strong> &mdash; tickets closed by a noise rule are no longer re-queued (and logged) by the catch-up sweep.' },
    ],
  },
  {
    version: '3.9.95-preview',
    date: 'September 27, 2026',
    entries: [
      { type: 'added', html: '<strong>Most occurrences</strong> — the queue can sort alert and rule-tuning tickets by how often they fired, and a repeated alert shows a quiet “14×” beside its subject. An optional Occurrences column shows the count and when it last fired.' },
      { type: 'added', html: '<strong>Why it fired</strong> — an alert ticket can carry a one-line reason for its latest occurrence (sent by Simorgh), shown under the count on the ticket.' },
      { type: 'improved', html: '<strong>Task descriptions</strong> — keep their line breaks, make links clickable and fold long ones behind “Show all”; up to 4,000 characters.' },
      { type: 'added', html: '<strong>“Detection tuned”</strong> — a new resolution reason for security tickets closed because the detection rule was changed.' },
    ],
  },
  {
    version: '3.9.94-preview',
    date: 'September 26, 2026',
    entries: [
      { type: 'new', html: '<strong>Knowledge has a new look, and playbooks became a step-by-step builder</strong> &mdash; light tabs; each playbook has a header with its state (on/off, mode, version, last updated) and six numbered steps: ticket matching (keyword chips to include or exclude), answer instructions, the tools the AI may use, the knowledge it may quote, confidence and priority, and follow-up. A panel on the right tests the playbook on any ticket, previews the answer, and backtests it on past tickets.' },
      { type: 'new', html: '<strong>&ldquo;Stay quiet when&rdquo; rules</strong> &mdash; list the situations where Auto-help must not answer (for example a possibly compromised account, or an app that needs a licence), per playbook and for the whole workspace (Knowledge &rarr; Settings). Runs that hit one show as &ldquo;Stayed quiet&rdquo; in Activity.' },
      { type: 'new', html: '<strong>Approve mode for Auto-help (off until a workspace switches it on)</strong> &mdash; a playbook in approve mode puts &ldquo;Auto-help suggests&hellip;&rdquo; on the ticket; an agent sends it with one click, edits it first, or dismisses it with a reason. A sent answer checks in after two business days of silence and closes the ticket two days later; any reply that isn\'t a clear &ldquo;that worked&rdquo; goes straight back to a person. Nothing is ever sent without an agent in this version.' },
      { type: 'new', html: '<strong>Knowledge grows from real tickets</strong> &mdash; a Gaps tab groups the questions Auto-help couldn\'t answer; draft an article from how the team solved them (names and personal details removed, never published automatically), turn a ticket\'s verified solution into an article, import FreshService solution articles, and see which articles are due for review.' },
      { type: 'improved', html: '<strong>Auto-help waits for the full picture</strong> &mdash; it now starts only after a new ticket\'s category, noise check and assignment decision are all saved, redoes a night-time draft if the morning run changes the category, and never competes with a person\'s reply. Workflows can see Auto-help\'s state, and Auto-help\'s closes don\'t count against an agent\'s close rate.' },
      { type: 'fixed', html: '<strong>Workflows that wait now check the ticket as it is</strong> &mdash; a workflow with a wait step (or a coalesced &ldquo;Ticket updated&rdquo;) used to read the ticket as it was when it started, so a &ldquo;still open?&rdquo; check after a 24-hour wait could e-mail about a ticket already resolved. It now re-reads status, priority, assignee, noise, parking and dates before it continues.' },
    ],
  },
  {
    version: '3.9.93-preview',
    date: 'September 26, 2026',
    entries: [
      { type: 'improved', html: '<strong>Assetron sign-in</strong> — Ticket Pulse can also sign in to Assetron with an API key, as a fallback to the Microsoft Entra app-to-app sign-in. No change for agents.' },
    ],
  },
  {
    version: '3.9.92-preview',
    date: 'September 26, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Assetron: the same laptop for a different person</strong> — changing only who a held laptop is for now really moves the hold to the new person in Assetron (it used to keep the old person there).' },
      { type: 'fixed', html: '<strong>Assetron: late approvals</strong> — an approval that lands after the request expired, or a rejection changed to an approval, now takes the laptop back and assigns it. An approval changed to a rejection after the laptop was assigned leaves a note to return it in Assetron.' },
      { type: 'improved', html: '<strong>Laptop picker</strong> — results read on one line per laptop, with the warranty as month and year.' },
    ],
  },
  {
    version: '3.9.91-preview',
    date: 'September 26, 2026',
    entries: [
      { type: 'improved', html: '<strong>Knowledge has the same tab bar as Assignment, and its own Settings tab</strong> &mdash; the Articles, Playbooks, Waiting and Activity tabs now sit in the blue-to-purple bar used on the Assignment page, the page title row is gone (the header already says Knowledge), and the Auto-help switch and the automated-answer line moved to a new <em>Settings</em> tab, with the wording and a live preview of what requesters read.' },
    ],
  },
  {
    version: '3.9.90-preview',
    date: 'September 25, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Tickets FreshService won\'t assign stop retrying all night</strong> &mdash; when FreshService refuses a Ticket Pulse assignee for the group on its copy, the other changes still go through and the ticket says why. Ticket Pulse now stops asking FreshService for that same assignee on every update and tries again every six hours, so adding the person to the group fixes it by itself.' },
      { type: 'improved', html: '<strong>Ticket count cards load faster when several tabs are open</strong> &mdash; tabs asking for the Tickets page counts at the same moment now share one calculation instead of each running seventeen counts.' },
    ],
  },
  {
    version: '3.9.89-preview',
    date: 'September 25, 2026',
    entries: [
      { type: 'new', html: '<strong>Knowledge</strong> &mdash; a new section in the side rail. Write short how-to articles (with headings and numbered steps), and set up <em>playbooks</em>: for a category and the subcategories you tick, Auto-help drafts a first answer from those articles. In this first phase it only drafts and records (&ldquo;shadow&rdquo;): nothing is sent to anyone. Try a playbook on any ticket with <em>Test on a ticket</em>, and rate each draft in <em>Activity</em> next to what the team actually replied. Off in every workspace until an admin switches it on.' },
      { type: 'new', html: '<strong>Why a ticket was handed back</strong> &mdash; when someone takes themselves off a ticket (ticket page, queue, preview, mobile, or bulk release) Ticket Pulse asks why: location, capacity, skills, or another reason. The AI sees the reason when it picks the next person, and <em>Assignment Review &rarr; Hand-backs</em> lists them by reason and category.' },
      { type: 'new', html: '<strong>Re-opened tickets</strong> &mdash; a ticket that was resolved or closed and came back now shows &ldquo;Re-opened&rdquo; in the State column, and there\'s an optional <em>Reopened</em> column (how many times, how recently) and a <em>Re-opened</em> view. Quick automatic close-and-reopen flips from FreshService don\'t count.' },
      { type: 'new', html: '<strong>Straight-Talk List and a real tone setting</strong> &mdash; <em>Settings &rarr; Tone of Voice</em>: people on the Straight-Talk List always get a plain, professional AI e-mail, with wording you can edit, and so can requesters who seem frustrated. The Voice setting on AI e-mail steps now actually tells the AI how to write (it used to only filter emoji afterwards), and the mood check happens in time for the first e-mail.' },
      { type: 'new', html: '<strong>People from other teams can own tickets</strong> &mdash; mark someone <em>Assignable only</em> in Members: they appear under &ldquo;Other teams&rdquo; in the assignee pickers without counting in the team\'s dashboard, analytics or AI suggestions. Plus <em>Forward to &lt;team&gt;</em> on the ticket page once a team address is set in Ticket Ops.' },
      { type: 'improved', html: '<strong>Technician pages load in a second or two</strong> &mdash; the page used to read every ticket the person ever had; it now reads only the period it shows, draws each part as it arrives, and shows a loading bar with progress. Slow requests are now logged so we can find the next one.' },
      { type: 'fixed', html: '<strong>Office and department for people added in bulk</strong> &mdash; people who arrived through the history import or a sync were never looked up in the company directory. They are now, every half hour.' },
    ],
  },
  {
    version: '3.9.88-preview',
    date: 'September 25, 2026',
    entries: [
      { type: 'improved', html: '<strong>Ticket Pulse uses more of your FreshService allowance</strong> &mdash; the Enterprise plan allows 500 FreshService requests a minute; Ticket Pulse held itself to 110. It now starts at 200 and tunes itself up towards 300, backing off by itself if FreshService ever says slow down, and keeps each type of request under FreshService\'s own limit for it. Background work waits less, and the busy-hour queue timeouts should mostly disappear.' },
      { type: 'improved', html: '<strong>Open tickets are re-checked once an hour</strong> &mdash; the background check that catches tickets deleted or quietly reassigned in FreshService re-read every open ticket every few minutes. It now checks each at most once an hour, which frees most of what it used; normal changes still arrive within five minutes.' },
      { type: 'improved', html: '<strong>Missing FreshService notes fill in newest first, and faster at night</strong> &mdash; the background pass that fetches notes and replies written in FreshService now starts with the most recent tickets and keeps a faster pace in the evenings and at weekends.' },
    ],
  },
  {
    version: '3.9.87-preview',
    date: 'September 25, 2026',
    entries: [
      { type: 'improved', html: '<strong>HR notices come back with time to prepare</strong> &mdash; a parked HR notice now wakes ahead of its date instead of on it: a new hire 14 days before the start, a departure or a return from leave on the Monday of that week, and a transfer 2 business days before it takes effect. Weekends and holidays move the wake to the business day before. The ticket still shows the real date in its reason.' },
    ],
  },
  {
    version: '3.9.86-preview',
    date: 'September 25, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The notes backfill keeps moving</strong> &mdash; the background pass that fills in notes and replies from FreshService stopped whenever FreshService had more than a few requests waiting, which was most of the time, so it stalled for hours. It now carries on one ticket at a time when FreshService is busy and only pauses when it is very busy.' },
    ],
  },
  {
    version: '3.9.85-preview',
    date: 'September 25, 2026',
    entries: [
      { type: 'added', html: '<strong>Reserve a new laptop with the approval</strong> — when an approval is requested in a laptop category (New Computer Upgrade), the agent can pick a new laptop from Assetron and who it is for. The laptop is held while the approval is open, assigned to that person the moment an approver says yes, and released if the request is rejected, cancelled, deleted or expires. The approver sees the exact laptop in the e-mail and on the decision page.' },
      { type: 'added', html: '<strong>Laptop categories</strong> — approval categories have a new “This category approves laptops” setting (Settings → Approvals).' },
      { type: 'fixed', html: '<strong>Assetron laptop check reads only laptop approvals</strong> — an approved request of another kind on the same ticket (a licence, a permission) no longer counts as a laptop approval.' },
    ],
  },
  {
    version: '3.9.84-preview',
    date: 'September 24, 2026',
    entries: [
      { type: 'improved', html: '<strong>Parked tickets sort after Pending</strong> &mdash; sorting the Tickets list by status now puts parked tickets in their own group straight after the Pending ones, instead of mixed in among them.' },
      { type: 'improved', html: '<strong>Three years of IT history</strong> &mdash; IT\'s FreshService tickets from September 2023 to December 2024 (about 14,000) are being brought into Ticket Pulse, one month at a time, in the evenings and at weekends so daytime syncing is not slowed. Notes and replies follow for each ticket. Analytics and requester histories fill out as it goes.' },
      { type: 'improved', html: '<strong>Missing FreshService notes fill in faster overnight</strong> &mdash; the background pass that fetches notes and replies written in FreshService runs at twice the pace in the evenings and at weekends.' },
    ],
  },
  {
    version: '3.9.83-preview',
    date: 'September 24, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Notes and replies written in FreshService now reach Ticket Pulse on their own</strong> &mdash; for tickets born in FreshService, Ticket Pulse used to store the line &ldquo;X added a private note&rdquo; but often not the note itself, unless someone opened the ticket here. About 11,000 tickets were affected, which made every note-based number (closing notes, &ldquo;no update in 30 days&rdquo;, awaiting-reply clocks) undercount real work. Now a new note, reply or forward in FreshService is fetched within a few minutes, a ticket closed in FreshService has its whole conversation read, and a background pass is filling in the history at a gentle pace (IT\'s last 90 days first).' },
    ],
  },
  {
    version: '3.9.82-preview',
    date: 'September 24, 2026',
    entries: [
      { type: 'fixed', html: '<strong>A failed sync start no longer pauses a workspace for 20 minutes</strong> &mdash; when the database was briefly too busy to record the start of a scheduled FreshService sync (Field Equipment, 24 September 15:14 PT), the workspace stayed marked as syncing and every sync after it was skipped until a 20-minute safety net cleared it. The mark is now cleared at once, so the next five-minute sync runs as normal. The same applies to historical backfills.' },
    ],
  },
  {
    version: '3.9.81-preview',
    date: 'September 24, 2026',
    entries: [
      { type: 'improved', html: '<strong>Pending Response on FreshService tickets</strong> &mdash; tickets that came from FreshService can now be set to <em>Pending Response</em> from the ticket page, the preview and the queue, as Ticket Pulse tickets already could. FreshService gets its own <em>Pending response</em> status, so its reminders and auto-close run as if it had been set there. The same goes for any other status your workspace has linked to a FreshService status (Settings &rarr; Ticket statuses). Statuses that exist only in Ticket Pulse stay off FreshService tickets, because FreshService would undo them on the next sync.' },
      { type: 'fixed', html: '<strong>No false &ldquo;edited in FreshService&rdquo; notes</strong> &mdash; a ticket changed in Ticket Pulse while the FreshService check was waiting its turn (TP-1621, closed from Power Apps), or while its change was still on its way to FreshService (TP-1547), could get an Activity line saying its FreshService copy had been edited out of band. The check now compares against the ticket as it is at that moment, and waits for Ticket Pulse\'s own changes to arrive.' },
    ],
  },
  {
    version: '3.9.80-preview',
    date: 'September 23, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Live updates explain the tab limit</strong> &mdash; live updates are limited to 8 tabs per person. A tab over the limit used to retry, give up and say &ldquo;Live stream unavailable on this network&rdquo;, and its retries kept the limit engaged. It now switches to auto-refresh straight away, says the tab limit is the reason, and tries the live stream again once the limit clears. Closing unused Ticket Pulse tabs brings live updates back.' },
    ],
  },
  {
    version: '3.9.79-preview',
    date: 'September 24, 2026',
    entries: [
      { type: 'added', html: '<strong>Monitoring alerts from Microsoft Sentinel</strong> — server, FTP, certificate and up/down alerts arrive as one ticket per problem. A repeat adds to the open ticket instead of making a new one, a problem that comes back soon after it was fixed reopens its ticket, and the ticket shows how often the alert fired and links every Sentinel incident it came from.' },
    ],
  },
  {
    version: '3.9.78-preview',
    date: 'September 23, 2026',
    entries: [
      { type: 'new', html: '<strong>Parked tickets</strong> &mdash; a ticket that is waiting on purpose (a transfer on Oct 5, someone back from leave on Nov 16, a colleague to answer, a project with an ETA) can now be <em>parked</em> until a date, with a one-line reason. It reads <em>Parked</em> in Ticket Pulse (FreshService just sees Pending), leaves the open, overdue and workload counts, and comes back to its assignee on the date &mdash; with an e-mail to them. A reply from the requester, or any status change, brings it back early. Park from the ticket&rsquo;s More menu, several at once from the selection bar, or through a workflow or the API. Up to six months; Standard members and up.' },
      { type: 'new', html: '<strong>Parked everywhere it counts</strong> &mdash; a <em>Parked</em> stat card, a Parked filter and saved view (soonest wake first), the wake date in the Due column, a muted &ldquo;+N parked&rdquo; on the dashboard, a Parked band in Team Balance and park numbers in Automation Ops. Parked tickets never get requester reminders, aging or SLA nags, and the follow-up lists and briefs leave them out until their date.' },
      { type: 'new', html: '<strong>HR notices park themselves</strong> &mdash; in IT, a transfer, departure, new-hire or leave notice with a clear date is parked until that date as it arrives (e.g. &ldquo;Transfer effective Oct 5 (from the HR notice)&rdquo;); when the date is not clear the ticket offers it as a one-click suggestion. Nothing is guessed.' },
      { type: 'new', html: '<strong>Workflows: &ldquo;Ticket categorized&rdquo; and &ldquo;Stop other workflows for this ticket change&rdquo;</strong> &mdash; a new trigger fires when the AI (or a person) sets the category, so a mail can name it; and a workflow can now stop the others for the same ticket change &mdash; a Power Apps resubmission that reopens and updates a ticket sends one e-mail instead of three. Two field edits a moment apart now always merge into one &ldquo;Ticket updated&rdquo; mail.' },
      { type: 'improved', html: '<strong>Default statuses per workspace</strong> &mdash; Settings &rarr; Ticket Ops &rarr; Default statuses picks which statuses the Tickets list opens on (Project Accounting: Open and Pending); none ticked means every status. &ldquo;Clear filters&rdquo; always shows everything.' },
      { type: 'fixed', html: '<strong>Requester pages show their tickets again</strong> &mdash; the Tickets tab on a person&rsquo;s page asked for a status that does not exist and always showed none. It now lists every ticket from them, says &ldquo;No open tickets&rdquo; only when you filtered to open ones, and the blue tab marker stays inside its rounded corners.' },
      { type: 'fixed', html: '<strong>Notes written in FreshService can be edited</strong> &mdash; the author (or an admin) can now edit an internal note written in FreshService, not only notes written in Ticket Pulse. If FreshService refuses the edit, Ticket Pulse says to make it there.' },
      { type: 'fixed', html: '<strong>Every requester profile gets its directory details</strong> &mdash; opening a person&rsquo;s page looks them up in the directory when their job title and office were never filled in (the lookup used to run only on new tickets, so people without a recent one &mdash; many Cambio Earth colleagues among them &mdash; stayed blank).' },
      { type: 'improved', html: '<strong>A clearer verified-solution mark</strong> &mdash; the small green tick is now a proper pictogram (a document under an award seal), a little larger in the list and larger again on the ticket.' },
      { type: 'improved', html: '<strong>Your e-mail signature lives on your profile</strong> &mdash; it moved from Mail &amp; alerts to Profile, photo &amp; signature.' },
      { type: 'fixed', html: '<strong>Every recently closed Ticket Pulse ticket is checked against FreshService</strong> &mdash; the check that follows a close or reopen on a ticket&rsquo;s FreshService copy only looked at the ten most recently changed closed tickets, so some were never reached. It now works through all of them in turn.' },
    ],
  },
  {
    version: '3.9.77-preview',
    date: 'September 24, 2026',
    entries: [
      { type: 'improved', html: '<strong>Public API: far fewer wrong "already a ticket" matches</strong> — the likeness score was recalibrated on the tickets it actually searches. A ticket about a different office is no longer offered as a match, and a ticket that is only loosely similar can no longer score as "likely the same work".' },
    ],
  },
  {
    version: '3.9.76-preview',
    date: 'September 23, 2026',
    entries: [
      { type: 'added', html: '<strong>Public API: status changes on FreshService tickets</strong> — an integration given the new "may change status on FreshService tickets" permission can resolve or reopen a FreshService-born ticket. The change goes to FreshService first and is kept only if FreshService accepts it; child-ticket and resolution-reason rules apply as for Ticket Pulse tickets. Set it per client in Settings → API keys & webhooks.' },
    ],
  },
  {
    version: '3.9.75-preview',
    date: 'September 23, 2026',
    entries: [
      { type: 'improved', html: '<strong>Public API: office-aware matching</strong> — "already a ticket" matches now compare offices using a ticket’s main office (its subject, office field or requester), not every office its description happens to mention.' },
    ],
  },
  {
    version: '3.9.74-preview',
    date: 'September 23, 2026',
    entries: [
      { type: 'improved', html: '<strong>Public API: fewer false "already a ticket" matches</strong> — being in the same office no longer lifts an unrelated ticket over the "likely" line on its own, and batch searches answer faster.' },
    ],
  },
  {
    version: '3.9.73-preview',
    date: 'September 23, 2026',
    entries: [
      { type: 'added', html: '<strong>Public API: "is there already a ticket for this?"</strong> — integrations such as ContinuIT can send a sentence and get back the open tickets that describe the same work, best first, with a calibrated likeness score. It understands rephrasings, exact names like BGC1, and TP- or # ticket numbers, and it covers FreshService tickets too. A batch form handles a whole meeting in one call.' },
      { type: 'added', html: '<strong>Public API: search descriptions and conversations</strong> — the ticket search can now look beyond the subject, into the description and the conversation, with subject matches first.' },
      { type: 'added', html: '<strong>Webhooks: tickets carrying a tag</strong> — a webhook limited to one integration’s tickets can also include tickets carrying a chosen tag, so tickets it linked to (rather than created) report their changes too. Set it when creating the webhook in Settings → API keys & webhooks.' },
      { type: 'fixed', html: '<strong>Approvals: picking two statuses emptied the list</strong> — choosing more than one status in the Approvals status menu now shows approvals in any of them.' },
    ],
  },
  {
    version: '3.9.72-preview',
    date: 'September 23, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Pending Response is FreshService&rsquo;s Pending response</strong> &mdash; choosing Pending Response in Ticket Pulse now sets FreshService&rsquo;s own <em>Pending response</em> status, so FreshService&rsquo;s reminder and auto-close process runs as it does for tickets set there. It used to send plain Pending, which started nothing, and the next sync then renamed the ticket back to Pending. FreshService tickets in Pending response now read <em>Pending Response</em> in Ticket Pulse instead of <em>Waiting on Customer</em>, and count as open work everywhere again (they had dropped out of queue, dashboard and workload counts).' },
      { type: 'improved', html: '<strong>The latest change wins between a Ticket Pulse ticket and its FreshService copy</strong> &mdash; when someone closes, reopens, re-statuses or reassigns the FreshService copy of a Ticket Pulse ticket after the last change in Ticket Pulse, Ticket Pulse now follows it, and Activity says who (e.g. &ldquo;Closed in FreshService by Sam Rivera&rdquo;). These changes used to be ignored, so tickets closed in FreshService stayed open here. Deleting the FreshService copy deletes the Ticket Pulse ticket too (it stays under Deleted, with its history), just as deleting in Ticket Pulse already removes the copy.' },
      { type: 'improved', html: '<strong>Every FreshService status is known</strong> &mdash; Ticket Pulse reads each workspace&rsquo;s FreshService statuses and links them to its own (Settings &rarr; Ticket statuses shows the link). A status Ticket Pulse did not know used to arrive as Open.' },
      { type: 'improved', html: '<strong>No double reminders</strong> &mdash; switching on a Ticket Pulse workflow that emails requesters about silence, in a workspace where FreshService already sends pending-response reminders, now warns that requesters would get both.' },
      { type: 'fixed', html: '<strong>Workspace syncs really are staggered now</strong> &mdash; the five workspaces&rsquo; five-minute syncs were meant to run on different minutes from 3.9.67, but the scheduler read the new timing as &ldquo;every fifth minute&rdquo; and all five kept starting in the same second. They now start a minute apart, as intended.' },
    ],
  },
  {
    version: '3.9.71-preview',
    date: 'September 23, 2026',
    entries: [
      { type: 'improved', html: '<strong>GPT-6 Sol and GPT-6 Luna</strong> \u2014 OpenAI\u2019s new models are available under Settings \u2192 AI &amp; Routing. GPT-6 Sol is the default OpenAI model and replaces GPT-5.6 Sol (and the older GPT-5.5 choice) everywhere it was selected, at well under half the price; GPT-6 Luna is the new economy option for drafting. Assignment still runs on Claude Sonnet 5 \u2014 moving it is a separate, tested decision.' },
    ],
  },
  {
    version: '3.9.70-preview',
    date: 'September 23, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Opening a ticket from Approvals lands on the approval</strong> \u2014 the ticket link on the Approvals page now brings the approval card to the top of the view. The Forward people picker no longer opens itself (it was taking focus on load, which dropped its list open and scrolled the page to the bottom).' },
      { type: 'fixed', html: '<strong>Shared approvals say what is true</strong> \u2014 on a request with several approvers, another approver\u2019s row reads \u201cAlso with \u2026 whichever of you decides first closes the request\u201d when you are one of them, instead of \u201conly they can decide\u201d plus a second Forward box. For admins who are not on the request, Forward sits behind a \u201cForward to someone else\u201d link. \u201cRequested by\u201d shows the person\u2019s name, and the request note no longer shows stray \u201c&amp;nbsp;\u201d.' },
    ],
  },
  {
    version: '3.9.69-preview',
    date: 'September 23, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Approval requests read cleanly</strong> \u2014 the request card on a ticket now shows who asked, for what and of whom (by name), with the note as its own block, instead of one run-on sentence. Stray \u201c&amp;nbsp;\u201d and other HTML leftovers are gone from request, decision and condition notes on the ticket, on the Approvals page and in new approval e-mails.' },
    ],
  },
  {
    version: '3.9.68-preview',
    date: 'September 22, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Replies to approval e-mails on FreshService tickets no longer vanish</strong> \u2014 a reply carrying a FreshService ticket number was assumed to reach FreshService on its own and was dropped. Ticket Pulse now checks whether FreshService\u2019s own helpdesk address was actually a recipient; when it was not, the reply lands on the ticket and is written into FreshService as a note. Every skip is counted on the Mailboxes card.' },
      { type: 'improved', html: '<strong>Every approval e-mail can be replied to</strong> \u2014 requests, decisions, hand-offs and clarifications carry the ticket\u2019s reply address and threading headers, so a reply threads back even when the subject is rewritten.' },
      { type: 'improved', html: '<strong>A last resort for FreshService tickets</strong> \u2014 a reply from the requester or a participant with the same subject on an open ticket threads onto it; when two tickets fit, it is held for a person with both candidates instead of guessed. The look-back for recent tickets grew from three days to thirty.' },
      { type: 'new', html: '<strong>Re-check inbox</strong> \u2014 Settings \u2192 Mailboxes can run a window of an inbox through the matching again: a dry run says what each message would do, Apply brings in what was missed and leaves everything already on a ticket alone.' },
    ],
  },
  {
    version: '3.9.67-preview',
    date: 'September 22, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Reply spacing, for real this time</strong> — one blank line in the editor is one blank line in the e-mail. The composer’s plain text came from the browser, which counts a paragraph boundary as two line breaks, so a single empty line arrived as five; the mail lane also caps runs of blank lines now.' },
      { type: 'fixed', html: '<strong>Forwarded subject keeps what you typed</strong> — a ticket created from an agent’s forward takes the subject line of the forward (FW: stripped), not the quoted header inside it. “A Code Setup Request (THIS IS A TEST)” stays whole.' },
      { type: 'fixed', html: '<strong>E-mail buttons render in classic Outlook</strong> — a button written as a padded link becomes a proper table-cell button at send time, for every workflow template. Desktop Outlook ignored the padding and rounded corners, which is the colour artifact one user saw around “Open Ticket Pulse”.' },
      { type: 'improved', html: '<strong>Tickets page opens on every status</strong> — no status is pre-selected any more; tick statuses to narrow. “My open” still means open and pending.' },
      { type: 'improved', html: '<strong>Requester page reads like the queue</strong> — each ticket shows its category and subcategory, the assignee with their photo, status and date, and the list filters by status, category and agent.' },
      { type: 'new', html: '<strong>Verified solutions</strong> — mark any ticket (closed and FreshService ones too) as a solution worth finding again, with a line on what fixed it. Marked tickets carry a check in the queue and on the ticket, the “Verified solutions” view lists them, and a ticket in the same category shows “Verified solutions” in its side column. The resolve dialog has the checkbox too.' },
      { type: 'new', html: '<strong>Your profile photo</strong> — open your name in the account menu to see your profile and upload a photo (it replaces the directory picture everywhere in Ticket Pulse; the directory sync leaves it alone). Admins can set a photo for anyone under Settings → Members.' },
      { type: 'improved', html: '<strong>“Mail &amp; alerts”</strong> — the account-menu entry formerly called Notifications now says what it holds: notifications, your alert rules and your e-mail signature. The profile page links to it.' },
      { type: 'improved', html: '<strong>Mail Workflows opens faster</strong> — the workflow list paints as soon as it arrives instead of after seven calls, the selected workflow loads alongside the catalogs, and the default-variant seeding that ran on every visit now runs at most every ten minutes.' },
      { type: 'improved', html: '<strong>No more accidental switches in the workflow sidebar</strong> — the on/off toggle left the rows (a quiet On / Off / Draft state stays); enabling lives in the workflow’s own header.' },
      { type: 'improved', html: '<strong>Scheduled syncs no longer all fire in the same minute</strong> \u2014 each workspace\u2019s full FreshService sync takes its own minute inside its cadence (still every five minutes per workspace), so the five workspaces stop hitting FreshService at once and the mirror and thread fetches stop timing out behind them at :00, :05, :10 \u2026' },
      { type: 'fixed', html: '<strong>Integration reads no longer stall the app</strong> \u2014 a ticket read through the public API answers from Ticket Pulse\u2019s copy instead of re-asking FreshService for the ticket and its thread on every call. An integration paging through a few hundred tickets used to queue three FreshService calls each on the lane the app itself uses, and people opening tickets meanwhile saw the thread fail to load.' },
    ],
  },
  {
    version: '3.9.66-preview',
    date: 'September 22, 2026',
    entries: [
      { type: 'improved', html: '<strong>Mail Workflows: the inspector waits for you</strong> — nothing is selected when a workflow opens, so the graph sits centred in the full width; click a step and the inspector slides in (and slides out on Esc, the ✕, a click on empty canvas, or the new notch on its edge, which also reopens it). Drag its edge to resize.' },
      { type: 'improved', html: '<strong>Mail Workflows: a tidier list</strong> — trigger groups open folded (except the one you are in) in the order a ticket lives: arrived, assigned, updated, replies, ageing, closed, approvals. <em>Collapse all / Expand all</em> sits in the filter row; an open group is a bounded block with lines between its workflows; variants are no longer indented — the line under the name says “Variant” or “Routed”.' },
      { type: 'improved', html: '<strong>Mail Workflows: small things</strong> — “Mock” is now called what it is, <em>Observe-only</em>; the workflow name card no longer sits on the first step; the minimap is off until you press its button; a proper line under the action row.' },
    ],
  },
  {
    version: '3.9.65-preview',
    date: 'September 22, 2026',
    entries: [
      { type: 'improved', html: '<strong>Mail Workflows: the editor gets the room</strong> — the gradient band and its four tabs are gone; <em>Workflows · LLM context · Email branding · Audit</em> sit beside the page title, and one action row replaces the toolbar and the routing strip. Five bands above the canvas became two.' },
      { type: 'improved', html: '<strong>Mail Workflows: a calmer workflow list</strong> — one line per workflow (state dot · name · “Default · v17 · ran 6h ago”), collapsible trigger groups with plain counts, an enable switch and a row menu on hover, text filters, and <kbd>Ctrl</kbd>+<kbd>B</kbd> folds the whole list to a rail of trigger icons. No more chips.' },
      { type: 'improved', html: '<strong>Mail Workflows: the inspector only appears when a step is selected</strong> — it docks on the right, resizes by dragging the divider (the width is remembered), and folds to a thin rail when nothing is selected. Esc, the ✕ or a click on empty canvas closes it.' },
      { type: 'improved', html: '<strong>Mail Workflows: cleaner steps</strong> — each step is an icon tile with its name and type in sentence case; the workflow’s identity floats on the canvas, the step toolbar sits at the bottom, and a minimap shows where you are.' },
      { type: 'improved', html: '<strong>Mail Workflows: state as words, health in the sidebar</strong> — “Enabled · Mock · Observe-only” with dots replaces the two toggles and the amber banner (click it to change any of them), and SendGrid / enabled / audit / failures moved from the header into a small card at the bottom of the workflow list.' },
    ],
  },
  {
    version: '3.9.64-preview',
    date: 'September 21, 2026',
    entries: [
      { type: 'added', html: '<strong>Time triggers can count business time</strong> \u2014 \u201cTicket unassigned / unresolved for N hours\u201d and \u201cRequester silent for N hours\u201d have a <em>Count</em> choice: all hours, business hours only, or business days only (weekends and holidays skipped, from Settings \u2192 Business Hours & Holidays). Twenty hours that start on a Friday evening now fire on Monday, not on Saturday.' },
      { type: 'improved', html: '<strong>Merge dialog</strong> \u2014 every ticket already chosen (from the bulk bar or a ticked suggestion) sits in one \u201cIn this merge\u201d list with its own remove button; suggestions only show tickets not yet in; \u201cWhich ticket stays open?\u201d replaces \u201csurvives\u201d.' },
      { type: 'fixed', html: '<strong>Merged ticket\u2019s description</strong> \u2014 the note on the surviving ticket now quotes the description of the ticket that was folded in.' },
      { type: 'improved', html: '<strong>Greeting</strong> \u2014 the small \u201cauto\u201d tick box is gone; the arrow next to Greeting opens the remembered choice: add automatically when a reply starts, or only when you click Greeting.' },
      { type: 'fixed', html: '<strong>Reply e-mail spacing</strong> \u2014 a plain reply kept its blank lines exactly as typed; two blank lines before \u201cKind regards\u201d used to arrive as six.' },
      { type: 'fixed', html: '<strong>Editing a ticket FreshService already has as spam</strong> \u2014 the refusal now brings the Spam status across immediately, so the ticket leaves the queue instead of waiting for the next open.' },
      { type: 'fixed', html: '<strong>iPad</strong> \u2014 the Columns menu toggles columns by touch (rows move with arrows instead of drag), and a queue with custom column widths scrolls sideways on tablets, not only on wide monitors.' },
      { type: 'improved', html: '<strong>Approvals on tablets and phones</strong> \u2014 rows stack until 1024 px so the people column no longer squeezes the subject; Approvals is a primary tab in the phone bar.' },
      { type: 'fixed', html: '<strong>Page width control</strong> \u2014 \u201cComfort\u201d instead of \u201cComfortable\u201d, which overlapped \u201cClassic\u201d.' },
      { type: 'fixed', html: '<strong>Alert correlation, from QA\u2019s live test</strong> \u2014 a burst of alerts is never filed under a ticket that is already closed (the parent is always the earliest open one, and with nothing open the alert simply stays a normal ticket); a clear notice that two triggers reach in the same second is handled once, not twice; and an assignment a person makes on an FS-born alert now counts as \u201csomeone is on it\u201d, so the alert is left with them when the clear arrives.' },
    ],
  },
  {
    version: '3.9.63-preview',
    date: 'September 21, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Quieter, truer server log</strong> \u2014 a browser tab closing mid-request is recorded as a cancelled request, not as a crash; and a failed FreshService activity fetch now logs the real FreshService reason instead of a serialisation error.' },
    ],
  },
  {
    version: '3.9.62-preview',
    date: 'September 21, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Public API: unknown routes answer properly</strong> \u2014 a call to a path that does not exist under /api/v1 (for example deleting a ticket) now returns a 404 problem document that names the path and points to the docs, instead of a bare \u201cAuthentication required\u201d from the app\u2019s sign-in layer.' },
      { type: 'fixed', html: '<strong>Editing a ticket FreshService has already marked spam</strong> \u2014 the change is now refused with a clear reason (\u201cFreshService no longer accepts changes to this ticket\u201d) instead of a generic error, and the next sync brings the spam status across.' },
    ],
  },
  {
    version: '3.9.61-preview',
    date: 'September 20, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Alert correlation: “What the rules did” was always empty</strong> — the list now shows every pair, storm child, orphan and follow-up from the last 30 days.' },
    ],
  },
  {
    version: '3.9.60-preview',
    date: 'September 20, 2026',
    entries: [
      { type: 'added', html: '<strong>Alert correlation</strong> — machine alerts that come in pairs (“Fired” then “Resolved”, “is Down” then “is Up”, “ON” then “OFF”) are matched the moment the second one arrives: both are resolved with a note and linked, at any hour, with no AI run. A burst of the same alert across many hosts is folded under one parent ticket. A ticket a person has touched or already closed is never changed. Rules live in Settings → Alert correlation, with a dry run over history, an “apply to open tickets” button, suggestions for senders with no rule yet, and four starter rules for IT (Azure Monitor, Site24x7, Cambio Earth, Rapid Recovery).' },
    ],
  },
  {
    version: '3.9.59-preview',
    date: 'September 20, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approvals → For you: one button</strong> — Decide is the only action on a row; asking a question, escalating and forwarding live inside it. The ticket is an icon after the title (click to open), and who asked / who it is for sit in their own column with the time and the button on the right.' },
      { type: 'added', html: '<strong>Approvals → All approvals: a Status menu</strong> — pick several at once (Approved and Not approved together); the count strip toggles the same way. Counts sit beside each status.' },
      { type: 'added', html: '<strong>Approvals: one When control</strong> — Today, Last 7 / 30 / 90 days, This month, Last month, This quarter, This year, or pick a range on the calendar, all in one popover. The two date boxes and “More filters” are gone; the choice sits in the address bar like the other filters.' },
    ],
  },
  {
    version: '3.9.57-preview',
    date: 'September 20, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Approvals: the requester is no longer on the verdict e-mail by default</strong> — an approver’s note is written for the agents. Approve, approve with condition and reject now carry a large “Also e-mail the requester” box, off unless you tick it; the ticket’s assignee and anyone who escalated or forwarded the request hear the verdict alongside the other approvers. The ticket story says who was e-mailed.' },
      { type: 'fixed', html: '<strong>Tickets: the Source counts follow your view</strong> — the rail used to count every ticket in the workspace (all statuses, all time) beside a list showing Open and Pending, so “Email 341” sat next to six rows. Counts now match what clicking them shows, and the rail says so.' },
      { type: 'added', html: '<strong>Analytics → Demand: Intake method</strong> — how tickets actually arrived: e-mailed in by the requester, logged by an agent (and the source they picked), portal, API &amp; integrations. Read from FreshService’s creation record where it is synced, otherwise from the mail headers. Field Equipment: 260 of 327 “Email” tickets were logged by an agent.' },
      { type: 'improved', html: '<strong>Tickets: a new bulk bar</strong> — Assign, Status, Tags and Category are proper pickers with search, tags and category work on a hand-picked selection (not only “everything matching”), <em>Merge</em> folds the selection into the oldest Ticket Pulse ticket (the reason it cannot is spelled out), and <em>Details</em> opens a side panel listing the selection with one-click removal.' },
      { type: 'added', html: '<strong>Replies open with a greeting and close with a sign-off</strong> — Settings → Ticket Ops → Reply greeting turns it on per workspace and sets the wording (“Hi {{requester.firstName}},” … “Thank you, {{agent.firstName}}”). Each agent chooses whether it is added the moment a reply starts or only from the new Greeting button; the choice is remembered. Reply templates fill the same placeholders.' },
      { type: 'added', html: '<strong>Workflows: “Requester silent for N hours”</strong> — a time trigger that fires when the last public message on a ticket is an agent’s and it is N hours old (once per agent reply; a reply from the requester stops it). Two installable templates rebuild FreshService’s Pending Response supervisor rule: remind after 72 h, close after 96 h. Conditions gain “time since the requester last wrote” and “time since an agent last replied”.' },
      { type: 'improved', html: '<strong>Split from a message onward</strong> — click the message where the new ask starts (or use “Split from here” on any message) and it plus everything after it become the new ticket, FreshService-style. The new ticket can take the message’s author as requester, be assigned to you in one click, and the original can be left as is, set to Pending or resolved. The “include the original description” box now actually works.' },
    ],
  },
  {
    version: '3.9.56-preview',
    date: 'September 20, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approvals: every tab has its own address</strong> — <em>For you</em>, <em>All approvals</em> and <em>Categories</em> live at their own URLs and the All-approvals filters sit in the address bar, so a refresh or a shared link lands where you were.' },
      { type: 'improved', html: '<strong>Approvals: two lines per request</strong> — status, category, ticket and subject on the first line, the note with amount and tier on the second, and the people (requested by, for, approver) with photos on the right. When someone asks for themself that shows once. <em>For you</em> and <em>All approvals</em> now share one look; the status counters are one slim strip.' },
      { type: 'added', html: '<strong>Approvals: filter by approver or requester with suggestions</strong> — type a name and pick the person from a list with photos; the pick shows as the person, one click to clear. Free text still works.' },
      { type: 'improved', html: '<strong>Approval categories</strong> — a compact list: name and description on one line, the tier chain with plain names and photos beneath, the explainer folded under “How approvals work”.' },
    ],
  },
  {
    version: '3.9.55-preview',
    date: 'September 19, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Public API: due date read-back</strong> — a ticket read, the create response and every webhook now echo the due date and who set it (a person/integration or the SLA clock), plus the arrival channel and the assignee e-mail. ContinuIT found the stored date was never returned.' },
    ],
  },
  {
    version: '3.9.54-preview',
    date: 'September 19, 2026',
    entries: [
      { type: 'added', html: '<strong>Public API: ContinuIT go-live</strong> — a new arrival channel <em>Office Check-in</em> (source 105), the ticket owner can be named by e-mail on create and update, agents list their origin and groups, contacts carry department and job title, categories carry description and active flag, and a batch read by ticket ids.' },
      { type: 'added', html: '<strong>Webhooks: only my tickets</strong> — a subscription can be limited to tickets whose external reference starts with a prefix, so an integration is never sent the rest of the workspace. Set it when creating the webhook in Settings → API keys & webhooks.' },
    ],
  },
  {
    version: '3.9.53-preview',
    date: 'September 19, 2026',
    entries: [
      { type: 'added', html: '<strong>Public API: due dates and owners on create</strong> — trusted systems such as ContinuIT can send the due date they agreed with the requester (kept as a manual date, never overwritten by the SLA clock) and the agent who owns the ticket. Agent and contact lookups now include the FreshService id, office and an office filter.' },
    ],
  },
  {
    version: '3.9.52-preview',
    date: 'September 19, 2026',
    entries: [
      { type: 'added', html: '<strong>Webhooks for links, parents, merges, splits and tasks</strong> — connected systems can now be told when a ticket is linked or re-parented, merged or split, and when a task is created, updated or completed. Task updates are grouped so a burst of edits is one delivery.' },
      { type: 'improved', html: '<strong>Tasks ticked off in FreshService come back sooner</strong> — the mirror check now picks them up, instead of waiting for someone to open the task list.' },
      { type: 'improved', html: '<strong>Workflows respect the parent/child rule</strong> — a workflow that would resolve a parent while a child is still open now leaves it open and says so in the run detail; its other changes still apply.' },
    ],
  },
  {
    version: '3.9.51-preview',
    date: 'September 19, 2026',
    entries: [
      { type: 'added', html: '<strong>A parent ticket can’t be closed while a child is still open</strong> — you’ll be told which children are open. Nothing closes on its own: when the last child is done, the parent shows “ready to close” under its status and the owner gets an e-mail.' },
      { type: 'added', html: '<strong>Tasks with nobody named belong to the ticket owner</strong> — the owner is told when one is added, gets the due reminder, and a new owner hears about open tasks when a ticket changes hands.' },
      { type: 'added', html: '<strong>API clients can be limited to their own tickets</strong> — a new option in Settings → API clients refuses merge, split, parent/child and link changes on tickets the client did not create. On for Simorgh.' },
      { type: 'added', html: '<strong>Public API: links, children and merge-many</strong> — plus an <code>externalRef</code> on tasks so a retried request returns the existing task instead of a duplicate.' },
    ],
  },
  {
    version: '3.9.50-preview',
    date: 'September 19, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Closing the FreshService copy now counts as a close</strong> — when someone closed the FreshService fallback copy of a Ticket Pulse ticket, the close was mirrored back silently: no workflow ran and connected systems such as Simorgh were never told. It now behaves like any other close, and the ticket records that it was resolved in FreshService.' },
      { type: 'improved', html: '<strong>History shows parent, child and link changes</strong> — setting or removing a parent, and linking or unlinking tickets, now appears in the History tab of both tickets, with who did it.' },
      { type: 'added', html: '<strong>Public API: relations</strong> — a ticket now reports where it was merged, its parent and how many children it has; merge and parent calls accept a ticket reference such as <code>TP-1504</code> as well as an id.' },
    ],
  },
  {
    version: '3.9.49-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Approvals page: “Requested by” shows the person’s full name</strong> — it was showing the first part of their e-mail address (“Snasiri”) instead of “Soheil Nasiri”.' },
    ],
  },
  {
    version: '3.9.48-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>A ticket that fails to save is no longer lost</strong> — if Ticket Pulse cannot save a FreshService ticket, it now remembers it and tries again on every sync until it succeeds. Before, the ticket quietly dropped out of the sync window and never appeared. Two Accounting tickets affected today have been brought in.' },
    ],
  },
  {
    version: '3.9.47-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'improved', html: '<strong>Quoted messages show who was Cc’d</strong> — in reply e-mails, the original request and each earlier message now carry a Cc line with the people who were copied, by name where we know it. System addresses are left out.' },
    ],
  },
  {
    version: '3.9.46-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'improved', html: '<strong>The BGC company signature</strong> — Settings → Signatures now offers the same signature Outlook gives everyone: navy name, title, company, then T / M / E and the website. Each person’s direct line and mobile come from the company directory, so every office gets its own numbers.' },
      { type: 'improved', html: '<strong>You can see your signature while you write</strong> — the reply box shows the signature that will be added under your message, and tells you when it has no sign-off so you can end with your own “Thanks,”.' },
      { type: 'fixed', html: '<strong>Less empty space above the signature</strong> — one blank line between your message and your signature, instead of three or four.' },
    ],
  },
  {
    version: '3.9.45-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'improved', html: '<strong>Quoted messages in reply e-mails are easier to read</strong> — each one now opens like a mail client’s reply header: a label (Original request, or Earlier in this conversation), the sender’s name and address, and the full date on its own line, with more room around it.' },
    ],
  },
  {
    version: '3.9.44-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Reply e-mails always include the ticket description</strong> — it now closes every reply e-mail as the original request. Before, a single earlier reply on the ticket was enough to leave it out.' },
      { type: 'fixed', html: '<strong>The same message is no longer quoted twice</strong> — when someone sends the same text again (for example once from FreshService and once from Ticket Pulse), the earlier copy is left out of the quoted conversation.' },
      { type: 'fixed', html: '<strong>Quoted dates use your workspace’s time zone</strong> — “On Sep 17, 7:38 a.m., Anton wrote” instead of the server’s clock.' },
    ],
  },
  {
    version: '3.9.43-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Tickets with an invisible broken character now arrive</strong> — two Accounting tickets carried a hidden character the database refuses, so they never appeared in Ticket Pulse even though FreshService had them. The character is removed on the way in.' },
    ],
  },
  {
    version: '3.9.42-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Read-only members can see Dashboard and Analytics</strong> — the read-only role is meant to watch these pages, and the app opened them, but the server refused every panel. They load now. Read-only still cannot change anything, and Agent Maps stay admin-only.' },
      { type: 'fixed', html: '<strong>No more sign-in hiccup on the Tickets page for viewers</strong> — a background request answered “not signed in” when it meant “not permitted”, which made the app re-check the session every time a viewer opened Tickets.' },
    ],
  },
  {
    version: '3.9.41-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Finishes the 3.9.40 release</strong> — the server half of 3.9.40 did not deploy because a leftover, unused piece of code failed an automated check. It is removed; the “Not approved” wording and the tidier approval e-mails are now live on the server as well as in the app.' },
    ],
  },
  {
    version: '3.9.40-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'improved', html: '<strong>“Not approved” instead of “Rejected”</strong> — when a request is turned down, the requester now reads <em>Not approved</em> in the e-mail, on the ticket, on the Approvals page and on the public approval page. It means the same thing and lands more gently. Approvers still press <em>Reject</em> and still have to give a reason; filters and reports are unchanged.' },
      { type: 'improved', html: '<strong>Approval e-mails stop repeating themselves</strong> — the request e-mail named the approval category twice, once in the blue line above the subject and again in the strip below it; the top line now just says <em>Your decision is needed</em>. The amount and tier are plain text rather than badges, and the verdict e-mail no longer repeats the verdict in capitals.' },
    ],
  },
  {
    version: '3.9.39-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Pasting from an e-mail no longer breaks a note</strong> — copying text out of an Outlook message or a Word document brings its pictures along hidden inside the text. Those made a short note enormous, and saving it failed with a technical error; one agent tried twice this morning and gave up. Pictures that arrive this way now become attachments automatically, the same as a pasted screenshot, with a marker left where each one was.' },
      { type: 'improved', html: '<strong>Clearer message when something is too big to send</strong> — an oversized note or file now says so in plain words and suggests attaching pictures as files, instead of showing a server error.' },
    ],
  },
  {
    version: '3.9.38-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'improved', html: '<strong>New approval icons</strong> — the hand-with-a-stamp pictures are gone. Approvals now use one matched set in a layered-glass style: the same document and ring every time, with only the symbol changing for pending, approved, approved with a condition, rejected, needs info, escalated and forwarded. They appear small on the Approvals page, on a ticket’s Approvals tab, and in approval e-mails.' },
    ],
  },
  {
    version: '3.9.37-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>E-mail links can no longer point at a developer machine</strong> — one approval e-mail this morning carried a Reply button that opened “localhost” on the approver’s own PC. It had been sent by a maintenance script run from a development machine against the live database, where the site address was not configured. Every service that builds a link for an e-mail now shares one resolver, and that resolver refuses to produce a localhost link when it is working with live data. Mail sent by the app itself was never affected.' },
    ],
  },
  {
    version: '3.9.36-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approval decisions read properly in the conversation</strong> — a verdict used to be one tinted block with the decision, the condition and the original ask run together in bold. It is now a calm card: the approver’s photo, the verdict in colour, and the condition, the decision note and what was asked as separate labelled paragraphs. Older tickets get the new layout too.' },
      { type: 'fixed', html: '<strong>Approver photos on the Approvals tab</strong> — a decided approval showed initials for approvers who were added by e-mail only, even though their photo was available. Fixed, with larger type, more spacing, and the condition no longer boxed in a full tint.' },
      { type: 'improved', html: '<strong>All approvals, easier to scan</strong> — each row now puts what was asked on the left and the people on the right: who it is for, who decides, and who asked, each with a photo and a name. “Requested by” no longer shows a raw e-mail address, and status, category, amount and tier are plain text instead of badges.' },
    ],
  },
  {
    version: '3.9.35-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Error reasons readable in the server log</strong> — thirteen places logged a failure as “something failed:” followed by the reason, and the logging library printed that reason one character per line instead of as a sentence. The logger now folds such text into the message itself, so the next incident can be read at a glance. No change to how the app behaves.' },
    ],
  },
  {
    version: '3.9.34-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>A backlog of queued AI runs no longer starves the database</strong> — the assignment queue-drain worker processed ten queued tickets at once, one more than the whole database connection pool holds. When Accounting built up a 25-ticket backlog this morning, draining it briefly took every connection: a ticket update failed, a sync write was dropped and one request errored, all inside two seconds. The drain now runs four at a time. It gets through the same amount of work per cycle, without crowding out everything else.' },
    ],
  },
  {
    version: '3.9.33-preview',
    date: 'September 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Ticket mailboxes say what each mode costs</strong> — the note added yesterday told admins to switch a receive-only mailbox to “Ingest + send”, naming only the upside. It left out the price: a mailbox that sends its own mail has Microsoft 365 replace the From name with the mailbox’s own name, so requesters stop seeing which agent replied. Both modes now state the trade, the mode list names which way each one goes, and nothing nudges you toward losing agent names. IT, Project Accounting and Field Equipment are all on the mode that keeps them.' },
    ],
  },
  {
    version: '3.9.32-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>SLA clocks can skip whole weekends</strong> — “calendar-aware SLAs” used to mean one thing only: count business hours, so a one-day target taken Friday afternoon landed on Wednesday. Calendar-aware workspaces now choose between <strong>Business hours</strong> and <strong>Business days</strong>, where business days run a 24-hour clock that pauses over weekends and holidays — a ticket that arrives 2pm Friday is due 2pm Monday. Project Accounting asked for exactly this.' },
      { type: 'improved', html: '<strong>SLA rows say which clock they use</strong> — the per-priority 24/7 badge is now a clock picker (Workspace default · Business hours · Business days · 24/7) that names what the workspace default resolves to, and the card warns when every row is set to 24/7 while the calendar toggle is on. A row set to 24/7 silently beat the workspace calendar before, which is how Project Accounting ran a month of weekend due dates.' },
      { type: 'new', html: '<strong>Workflow trigger: ticket unassigned for N hours</strong> — fires once when an open ticket has had nobody assigned for the hours you set, and again if it is assigned and then released back to the queue. A ready-made “Nobody picked this up” workflow ships with it: an internal note plus a note to the requester that threads into their “Ticket received” e-mail chain.' },
      { type: 'improved', html: '<strong>Columns drag by the whole row</strong> — in the Columns menu, drag anywhere on a row instead of hitting the six dots. The grip keeps its Alt+↑/↓ keyboard handle.' },
      { type: 'improved', html: '<strong>Sender identity is where you set up mail</strong> — the card that sets the workspace From-name now also sits in Settings → Ticket Mailboxes, not only three levels inside Notification Workflows.' },
      { type: 'improved', html: '<strong>Receive-only mailboxes say what that costs</strong> — a mailbox connected in Ingest-only mode now explains that replies still go out from its address but through SendGrid, so nothing lands in its Sent Items.' },
    ],
  },
  {
    version: '3.9.31-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approval e-mails, quieter cards</strong> — the category sits in a slim strip between two hairlines instead of a tinted box, and the two people share one framed panel divided by a rule, so the cards line up and the page breathes. Same content, less chrome.' },
      { type: 'fixed', html: '<strong>Deploy-time database wedge</strong> — when a new backend booted on a sync tick while the old one was still syncing, the connection pool jammed for six minutes this afternoon. Schedulers now wait 45 seconds after boot for the reconnect storm to pass, and a watchdog restarts the service if the pool stays jammed for a minute.' },
    ],
  },
  {
    version: '3.9.30-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'new', html: '<strong>Agents get a copy of requester replies</strong> — a new workspace switch (Settings → Email Branding → Sender identity). When a requester answers a reply, the assigned agent (or, if unassigned, the agent who replied last) receives the answer in their inbox with a link to the ticket, and optional team addresses can be copied too. This restores what the it@ group mailbox used to show everyone, now that replies come back to the Ticket Pulse mailbox. Off by default.' },
    ],
  },
  {
    version: '3.9.29-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Notes and replies never blocked by FreshService attribution</strong> — with “FreshService attributes our replies and notes to the agent” on, FreshService refused every note and reply that carried the agent’s identity (an agent could not post a note for an hour this afternoon). Ticket Pulse now retries once as the API key’s owner when FreshService refuses the attribution, and says so in the log. The switch is off again for IT until FreshService accepts it.' },
    ],
  },
  {
    version: '3.9.28-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'new', html: '<strong>Replies on FreshService tickets can leave from Ticket Pulse</strong> — a new workspace switch (Settings → Email Branding → Sender identity). On, a reply on a FreshService-born ticket is e-mailed by Ticket Pulse from the workspace mailbox as the replying agent, with a reply key the mailbox understands, and recorded on the FreshService ticket as a note. The requester’s answer comes back to the ticket here and is written into FreshService as their reply, so both systems keep the whole conversation. Until now FreshService sent those replies from its helpdesk address with no name, and answers to them never reached Ticket Pulse.' },
      { type: 'improved', html: '<strong>FreshService attribution switch in Settings</strong> — “FreshService attributes our replies and notes to the agent” now sits on the same card, instead of an API-only setting.' },
    ],
  },
  {
    version: '3.9.27-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Replies on FreshService tickets carry the replier’s name</strong> — with “post FreshService replies as the acting agent” on for a workspace, a reply from Ticket Pulse is now attributed to the person who wrote it even when they were added to the workspace by e-mail only (an app-only approver such as the CIO): Ticket Pulse looks the person up as a FreshService agent by e-mail. Until today such a reply left FreshService as the helpdesk address with no name and was recorded under “Ticket Pulse”.' },
    ],
  },
  {
    version: '3.9.26-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>Quieter sessions for viewers and approvers</strong> — a browser that last signed in as a viewer, reviewer or agent no longer fires the dashboard warm-up requests on a cold load (they were refused anyway), and the reply composer asks for a signature only when the signed-in person has a technician profile. Fewer wasted calls, fewer warning lines in the server log.' },
    ],
  },
  {
    version: '3.9.25-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>FreshService approvals: read at lookup time</strong> — FreshService only reports a ticket’s approval status on the single-ticket view, never in the list the sync reads, so this morning’s change could only see approvals that were backfilled. The approval verdict and the laptop hand-out check now read the FreshService view for the tickets they judge (one call each, cached five minutes, an Approved status is final) and store the answer.' },
    ],
  },
  {
    version: '3.9.24-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approval e-mails, redesigned</strong> — every approval message (decision needed, approved, approved with condition, rejected, question, answer, escalated, forwarded) opens with a pictogram that says what it is, the approval category sits in its own highlighted card with the amount and tier, and the person the request is for and the agent who asked now sit side by side at the same size, the recipient in the wider card with title and location. The “TP” box and the status tag in the header are gone; the Ticket Pulse mark takes their place. Pictures travel inside the message, so they show with images turned off.' },
    ],
  },
  {
    version: '3.9.23-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>FreshService approvals now count</strong> — most IT approvals were raised in FreshService, and Ticket Pulse never read them: 95 of 625 hardware tickets in the last 180 days were approved there while the API answered “needs no approval”. Every synced ticket now carries its FreshService approval status, and the approval verdict (<code>GET /api/v1/tickets/{id}/approval</code>) and the laptop hand-out check count it. Responses gain <code>approval.source</code> (<em>ticketpulse</em> or <em>freshservice</em>).' },
    ],
  },
  {
    version: '3.9.22-preview',
    date: 'September 17, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Only the named approver decides</strong> — an admin who is not the person a request was sent to no longer sees Approve, Reject or Ask a question on that row (the requester who is also Tier 1 saw an Approve button on the Tier-2 row). The row now says who holds it; admins can still hand it to someone else with <em>Forward</em>. The server enforces the same rule.' },
      { type: 'fixed', html: '<strong>Approvers show as people</strong> — an approver who was added to the workspace by e-mail only (no FreshService agent record) appears with their directory name and photo on the ticket, in the Approvals inbox and in the e-mails, instead of a bare address and an initial. New rows store the name at creation.' },
    ],
  },
  {
    version: '3.9.21-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approvals: the Cancelled tile has a face</strong> — the status tile that showed an empty grey circle now carries a cancel mark, so it reads as a filter like its neighbours instead of a missing picture.' },
    ],
  },
  {
    version: '3.9.20-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'new', html: '<strong>Approvals page, redesigned</strong> — an illustrated inbox that matches the rest of the app. Reviewers get a real filter bar on <em>All approvals</em>: search by subject, note or ticket number; one-click status tiles; category; approver; requested-by; date range; sort; and <em>Export CSV</em> of exactly what is on screen. Rows show the approver with their photo, the amount and tier, and the decision note.' },
      { type: 'new', html: '<strong>One call for a resubmitted record (API)</strong> — <code>addNote</code> on <code>PATCH /api/v1/tickets/{id}</code> writes a private note in the same request, after the changes. And the resubmission upsert (<code>POST /api/v1/tickets</code> with the same <code>externalRef</code>) already reopens, updates fields and writes one diff note in one call; it now appends the caller’s <code>addNote</code> text to that note. Power Apps flows no longer need a second call.' },
      { type: 'improved', html: '<strong>“Noise verdict · kept”</strong> — on the Assignment page a run the AI judged noise but whose ticket stayed a ticket (protected sender, such as HR) says so, instead of printing “Noise” over a ticket that was never flagged.' },
      { type: 'new', html: '<strong>Workflow template: HR leave notice — keep and file</strong> — for “On Leave Notification” e-mails from HR: priority Low, a <em>leave-notice</em> tag and a note that says why the ticket stays open. Installed disabled; set the category, then enable.' },
      { type: 'changed', html: '<strong>Click opens the ticket, double-click previews</strong> — the reverse of before. A single click on a row (or its subject) opens the full ticket page; a double-click docks the preview drawer on the right. Ctrl-click still opens a new tab; <kbd>↵</kbd> still opens the highlighted row.' },
      { type: 'improved', html: '<strong>Column reordering you can see</strong> — dragging a column in the Columns menu shows a blue insertion line exactly where it will land, rows part to make room, the dragged row lifts, and Alt+↑/↓ moves the focused row with the keyboard.' },
    ],
  },
  {
    version: '3.9.19-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Filter sections stay put</strong> — collapsing a tall section such as Members used to shorten the rail and yank the heading you had just clicked hundreds of pixels away. The rail now scrolls inside its own frame and reserves the room a closing section frees, so the title stays under your cursor: click to close, click again to open.' },
      { type: 'fixed', html: '<strong>Filtered-view bar no longer ghosts</strong> — it was translucent, so the refresh and sort buttons showed through it as you scrolled. It is solid now.' },
    ],
  },
  {
    version: '3.9.18-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>Ticket header, round two</strong> — the subject is the very first thing on the page. Priority and status are big illustrated badges on the right (High and Urgent breathe gently), and the ticket type — Service Request or Incident — is a large illustrated badge that leads the identity row. The three mirror chips collapsed into one (click it to open the FreshService copy, or to mirror now when it is pending), and “Self-assigned” is an icon.' },
      { type: 'changed', html: '<strong>Actions</strong> — Edit, <em>Close</em> (was Resolve), Delete and Mark as noise are back in the row; Print, Copy link, Clone, Merge and Split moved into <em>More</em>. <em>Pick up this ticket</em> is its own call-to-action under the badges and appears only while the ticket is unassigned.' },
      { type: 'changed', html: '<strong>Also for is a popover</strong> — one button with a count opens the additional-requesters editor instead of a permanent input under the requester card.' },
      { type: 'improved', html: '<strong>Your photo in the top bar</strong> — the account button shows your directory photo instead of initials when one exists.' },
      { type: 'improved', html: '<strong>Borders you can see</strong> — table lines, dividers and card edges are a notch darker in both themes.' },
    ],
  },
  {
    version: '3.9.17-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Motion is back on</strong> — Windows machines with “Animation effects” switched off tell the browser to reduce motion, and Ticket Pulse obeyed: every transition and menu animation vanished and looked like a bug. The app now decides for itself. A new <em>Motion</em> segment in the account menu offers <em>On</em> (default — rails, panels and menus ease open regardless of the system flag), <em>System</em> (the old behaviour) and <em>Off</em>.' },
      { type: 'fixed', html: '<strong>Softer easing actually applied</strong> — the rail, notch, filter sections and their chevrons asked for a custom easing curve that never reached the stylesheet; it is a real utility now.' },
    ],
  },
  {
    version: '3.9.16-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'new', html: '<strong>Ticket page header, redesigned</strong> — the action row is one line: Pick up, Edit and Resolve with words, the rest as compact icon buttons (labels return on wide screens), and Delete + Mark as noise behind one <em>More</em> menu. Every action wears a new hand-drawn-style pictogram set generated for Ticket Pulse, and the header sits on a soft glass-ribbon backdrop with light and dark variants.' },
      { type: 'improved', html: '<strong>FreshService ownership, one quiet line</strong> — the long grey banner is now a slim strip: “FreshService owns this ticket”, an info tip with the full explanation, and the Open in FreshService link.' },
      { type: 'improved', html: '<strong>Requester card, tidied</strong> — name, role and “N other tickets” together; e-mail, office and phones as a quiet icon list instead of pills; phone numbers formatted “(604) 706-4989”; the Also-for helper text moved into an info tip.' },
      { type: 'improved', html: '<strong>Every dropdown eases open</strong> — Status, Priority, Type, Source, Category and Group on the ticket page are proper menus now (with status and priority colour dots, keyboard navigation and type-ahead) instead of browser selects that snapped; the sort menu, the header menus, address suggestions and filter flyouts share the same soft 180 ms pop.' },
    ],
  },
  {
    version: '3.9.15-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>One scrollbar, not two</strong> — the tickets list showed its own horizontal bar under the sticky one. The list now scrolls silently and the slim rounded bar under the rows is the only one; it stays in view while you scroll the page and turns blue under the cursor.' },
      { type: 'changed', html: '<strong>Navigation rail</strong> — the border notch is a single circle again (expand / collapse the labels). On the tickets pages the thin-edge collapse is back at the foot of the rail, above Settings. Expanding and collapsing now eases over 300 ms and the labels slide in instead of popping.' },
      { type: 'improved', html: '<strong>Filter sections glide</strong> — Views, Status, Members, Priority and the rest open and close with a smooth height transition and a turning chevron instead of snapping.' },
    ],
  },
  {
    version: '3.9.14-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>Navigation notch</strong> — the expand control is now a round button sitting on the rail’s right border (FreshService-style), with a blue hover. On the tickets pages the same spot also offers the thin-edge collapse, and the old “Collapse rail” button at the foot of the rail is gone — one place for both.' },
      { type: 'fixed', html: '<strong>Columns menu no longer cut off</strong> — it opened to the left of its button and fell off the screen when the navigation rail was collapsed; it now opens to the right.' },
    ],
  },
  {
    version: '3.9.13-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>Filter rail you can read</strong> — bigger type for views and facets, counts that are darker and larger, section titles a notch up, and the rail is a little wider so the numbers stop being clipped at 100 % zoom. <em>My open</em> now shows your open count too.' },
      { type: 'new', html: '<strong>Requester photos in the list</strong> — the Requester column shows the directory photo (Entra) next to the name and office, loaded once per person and remembered for the session.' },
      { type: 'new', html: '<strong>Put the columns in any order</strong> — Subject can now be dragged like the rest in the <em>Columns</em> menu, so Requester first (or anything else) is one drag away. Subject and Requester stay mandatory; the order applies on large screens.' },
      { type: 'fixed', html: '<strong>Ticket page: no more gap in the right column</strong> — on tickets with a long conversation the parent/child, links and related cards sat far below the fields; they now follow the fields directly.' },
      { type: 'improved', html: '<strong>Wider search in the top bar</strong> — the search box grows with the window (about half the width on a large screen).' },
      { type: 'improved', html: '<strong>Dense is one line per ticket</strong> — the ticket number sits right after the subject (FreshService-style), nothing wraps, and when the columns outgrow the screen the list scrolls sideways with a scrollbar that stays at the bottom of the window, so you never have to scroll to the last row to reach it.' },
    ],
  },
  {
    version: '3.9.12-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>Search from any page</strong> — the all-in-one search box (tickets, people, tasks, conversations, recents) now sits in the top bar on every page. Press <kbd>/</kbd> anywhere to jump into it; Enter takes you to the tickets list with the text as the filter, and on the list itself it keeps your other filters. Phones keep the box above the queue.' },
      { type: 'improved', html: '<strong>Tickets page breathes again</strong> — with the search box gone from the toolbar, the columns, density, refresh and sort controls share one row with the page count and Prev/Next, so the list starts higher. The blue dot on <em>Columns</em> is gone (the button already tints when your columns are customised).' },
      { type: 'changed', html: '<strong>Ticket page: two columns everywhere</strong> — the ultra-wide three-column layout from 3.9.09 is withdrawn; parent/child, linked tickets, custom fields and related tickets are back on the right under the fields, and the extra width goes to the description and the conversation.' },
      { type: 'changed', html: '<strong>Navigation rail opens on click, not hover</strong> — brushing the left edge no longer flares the rail open. A chevron tab at its top expands it (FreshService-style); Escape, a click elsewhere or navigating closes it. On the tickets pages the thin edge tab likewise opens on click only.' },
    ],
  },
  {
    version: '3.9.11-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The approval request is back in the ticket story</strong> — what the agent wrote when asking for approval used to vanish once the verdict landed; the page only said “Approved by …”. The request now appears in the conversation as its own “Requested” card (who asked, which category, the approvers and the note), the verdict card repeats the request note, and the approvals panel keeps the note on decided requests too. Earlier decisions show their note in the panel; the story card exists for requests made from now on.' },
      { type: 'new', html: '<strong>Find tickets by approval</strong> — a new <em>Approvals</em> section in the filter rail: <em>Has an approval</em>, <em>Waiting for approval</em>, <em>Approved</em>, <em>Rejected</em> or <em>No approval</em>, optionally narrowed to one or more approval categories. Works with every other filter, shows as chips, and can be saved in a view. (Approvals you personally have to decide also live under <em>Approvals</em> in the sidebar.)' },
    ],
  },
  {
    version: '3.9.10-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'new', html: '<strong>Search inside conversations</strong> — tick <em>Include conversations</em> under the search box and the results gain an “In conversations” group: replies, notes and descriptions that contain your words, ranked, each with a snippet that highlights the match. Full-text search with English stemming (“printers” finds “printer”), on new indexes.' },
      { type: 'new', html: '<strong>Fuzzy people names</strong> — when an exact match finds nobody, requesters and agents are matched by similarity, so “Nevil” finds Neville and a mistyped surname still lands. Fuzzy hits are ranked by closeness.' },
      { type: 'new', html: '<strong>All my workspaces</strong> — a second tick under the search box searches every workspace you can see; each hit shows its workspace, and opening one switches you there and lands on the ticket.' },
      { type: 'improved', html: '<strong>Ctrl-K knows your recents too</strong> — the command palette opens with your recent searches and recently viewed tickets above the commands.' },
      { type: 'database', html: 'Migration <code>20260916230000_search_v3_fuzzy_fulltext</code>: enables <code>pg_trgm</code>, trigram indexes on requester and technician names, full-text indexes on tickets and conversation bodies. Applied by hand after the merge; the <code>azure.extensions</code> server parameter now lists PG_TRGM.' },
    ],
  },
  {
    version: '3.9.09-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'new', html: '<strong>Ticket Pulse now uses the whole screen</strong> — the tickets list, the ticket page, the dashboard, analytics, assignments, the timeline, visuals, approvals and requester pages fill the viewport instead of stopping at a fixed width. Pick <em>Page width</em> in the account menu (also on the phone “More” sheet): <em>Full</em> (default), <em>Comfortable</em> (up to 1600 px) or <em>Classic</em> (the old 1280 px look). The choice follows you across devices.' },
      { type: 'new', html: '<strong>Three columns on ultra-wide screens</strong> — on a screen 1800 px or wider in Full width, the ticket page puts links, custom fields and related tickets in a left column, the conversation in the centre and the fields on the right. The fields rail also grows with the screen at every width, and long e-mail bodies keep a readable line length.' },
      { type: 'new', html: '<strong>Dense list density</strong> — next to Compact and Roomy: the tightest rows and smaller type, for people who used to zoom the browser to 50 % to fit more tickets on one screen.' },
      { type: 'improved', html: '<strong>Resizable ticket preview</strong> — the peek panel now scales with the screen (440–760 px) and can be dragged wider from its left edge; double-click the edge to reset. The filter rail also widens a little on big screens.' },
    ],
  },
  {
    version: '3.9.08-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Search box: one clear button, not two</strong> — the browser added its own × next to ours; the box is a plain text field now.' },
      { type: 'fixed', html: '<strong>Requester photos in search results and on the requester page</strong> — both showed initials only; they now load the directory photo by e-mail address (cached per person for the session), the same way the ticket peek does.' },
      { type: 'fixed', html: '<strong>Requester page listed no tickets</strong> — the Tickets tab asked the list for a status called “any”, which matched nothing. It now asks for every status.' },
    ],
  },
  {
    version: '3.9.07-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'new', html: '<strong>Search, front and centre</strong> — the search box is now first on the tickets toolbar (then Columns, then the view switch), and <kbd>/</kbd> focuses it from anywhere on the page. Click into it and you get your <em>recent searches</em> (kept per person, across devices, with clear-all) and the tickets you <em>recently viewed</em>. Type, and after a short pause the box searches on its own: tickets (with “View all N in the list”), requesters, agents, departments and tasks, grouped, with the matched text highlighted. Arrow keys move, Enter opens, Esc closes; a ticket opens in the peek panel (Ctrl-click for the full page). Typing <code>#242054</code>, <code>242054</code> or <code>TP-1042</code> shows an “Open …” row straight away.' },
      { type: 'new', html: '<strong>Requester pages</strong> — every requester now has a page (<code>/requesters/:id</code>): who they are from the directory (title, department, office, phones, time zone), their service history in this workspace (open, resolved, total, last ticket, median resolution, what they usually ask about), their tickets, and New ticket / E-mail / FreshService actions. Reach it from search results, the Ctrl-K palette, and the requester’s name on the ticket page and in the peek.' },
      { type: 'improved', html: '<strong>Search results know more</strong> — requesters whose name starts with what you typed come first, each shows how many tickets they have here, and ticket results carry status, assignee and date.' },
    ],
  },
  {
    version: '3.9.06-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>The due countdown reads better</strong> — “42d left” with a coloured dot becomes a proper chip: a glyph that says what the colour says (check on track, clock due soon, warning overdue), a hairline ring in the same hue, aligned digits, and plain words in the roomy layout (“42 days left”, “6 hr left”, “Overdue 3 hr”). Hover shows the exact deadline (“Due Oct 28, 2:23 PM”), plus the business-hours note where that clock applies.' },
      { type: 'new', html: '<strong>“Due date” column</strong> — under <em>Columns</em>, an opt-in column that shows the absolute deadline with the countdown beneath it, sortable by clicking its header (soonest first), for people who work the queue by date rather than by time left.' },
      { type: 'changed', html: 'Version numbers now carry a two-digit patch (3.9.06, 3.9.07 …).' },
    ],
  },
  {
    version: '3.9.5-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Request approval sees every tier again</strong> — the ticket page loaded approval categories without their tier chain, so a two-tier category such as Cybersecurity &amp; Risk showed only Tier 1 and told its Tier 1 approver “you are the only approver on every tier”. The chain, the amount flag and the currency now travel with the category, so the modal lists Tier 2 and lets a Tier 1 approver send the request straight to it.' },
    ],
  },
  {
    version: '3.9.4-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Live-update cap: a looping client is now held off for ten minutes</strong> — 3.9.3 refused the churning newcomer only inside a rolling minute, so the looping client still evicted six healthy tabs every minute in short bursts. Once an account trips the guard, newcomers are refused for ten minutes and the open tabs keep their streams; a refused connection no longer logs a phantom “disconnected” line.' },
    ],
  },
  {
    version: '3.9.3-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Live-update cap no longer evicts your healthy tabs in a loop</strong> — one account had a client that ignored the “too many connections” notice and reconnected every couple of seconds; each reconnect closed one of that person’s other tabs (about 3,400 evictions in two hours, and a log line for each). Once an account has had six cap evictions inside a minute, the newcomer is refused instead and the open tabs keep their streams; the warning is logged at most once a minute per account.' },
    ],
  },
  {
    version: '3.9.2-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The Approvals v3 server side is live</strong> — the 3.9.0 server deploy was stopped by two lint errors; fixed, and the conversation tables are in place, so questions with an audience, answers by e-mail or link, approve-with-condition and the decision e-mails to everyone now work end to end.' },
      { type: 'improved', html: '<strong>API v1: approval rows carry the condition and the tier</strong> — <code>GET /api/v1/tickets/{id}/approvals</code> now returns <code>condition</code> (null when approved outright), <code>tier</code> and <code>approverName</code>, and the OpenAPI document describes the row.' },
    ],
  },
  {
    version: '3.9.1-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Ask a question keeps working while the v3 backend rolls out</strong> — the new composer asks through the conversation endpoints; when the server does not have them yet, a question to the requester goes out the previous way (the approver’s question e-mail and the “question sent” state), so nobody is stuck between the two releases.' },
    ],
  },
  {
    version: '3.9.0-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'new', html: '<strong>Approvals v3 — the conversation loop</strong> — an approver can now talk to the people on a request instead of only deciding. From the e-mail link page, the ticket’s Approvals tab or the Approvals inbox, the composer (sized like a mail client) offers <em>Approve · Approve with condition · Ask a question · Reject · Escalate · Forward</em>. A question has an audience: <em>Ask the requester</em> (To the requester, Cc the agent and the approver chain) or <em>Ask the approvers / agent only</em> (the requester is never copied), and every recipient is a chip the approver can untick.' },
      { type: 'new', html: '<strong>Answer by e-mail or by link — no sign-in</strong> — each question goes out with a personal reply address and an <em>Answer</em> button. Replying to the e-mail (the workspace mailbox reads the <code>+ap…</code> address) or writing on the new reply page both land the answer on the request, add a note on the ticket, un-park it and send every open approver a fresh link with the question and the answer on it. The approvals conversation shows every exchange in order; internal ones carry a lock badge, and while an internal question is open the agent and requester see <em>Waiting on approver</em>.' },
      { type: 'new', html: '<strong>Approve with condition, decision e-mail to everyone</strong> — a condition travels with the approval: in the decision e-mail, on the ticket note, on the approvals timeline and in the API. On approve, approve-with-condition or reject, the requester, the agent and every approver on the chain get a reply-style e-mail with the verdict, the condition, the note, the approver’s signature (their saved Ticket Pulse signature, else a card generated from the directory) and the history each of them is allowed to see — the requester’s copy never includes internal exchanges.' },
      { type: 'improved', html: '<strong>An approver can request approval on their own category</strong> — a Tier 1 approver asking for Security sign-off used to be refused (“self-approval is prohibited”). The request now starts at the first tier that has someone else on it — straight to Tier 2 — with a clear warning in the request modal, a note on the ticket and an explanation in the approver’s e-mail. The modal also lists every tier with the people on it, not only Tier 1.' },
      { type: 'fixed', html: '<strong>The approver e-mail keeps the ticket description’s formatting</strong> — bullets, bold, headings, code and tables were flattened into a 480-character run of text with “the full description is on the approval page”. The description now renders as it does on the ticket, up to a generous length, cut on a paragraph boundary when it is very long.' },
      { type: 'database', html: 'Migration <code>20260916120000_approvals_v3_conversation</code>: <code>ticket_approvals.condition_note / condition_note_html / signature_html</code>, new tables <code>approval_messages</code> and <code>approval_reply_tokens</code>. Additive; applied by hand after the merge.' },
    ],
  },
  {
    version: '3.8.99-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>A database outage no longer looks like “you do not have access”</strong> — for 17 minutes this morning the app could not reach its database, and because the membership lookup swallowed the error, twelve people were told they had no access to their workspace. The lookup now reports the failure, and every request that hits an unreachable database answers <em>503 — Ticket Pulse can’t reach its database right now, please retry in a minute</em>, which the app retries on its own. The log gets one warning per request instead of a stack trace and a “consider restarting” line.' },
    ],
  },
  {
    version: '3.8.98-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Forward works in every workspace, not only those with a sending mailbox</strong> — a forward used to insist on a Microsoft Graph mailbox in Send mode, so Project Accounting (whose patickets@ mailbox only reads mail) was refused every time while replies from the same screen went out normally. Forwards now leave exactly like replies: from the connected mailbox when it can send, otherwise from the e-mail service using the workspace’s own address. The 3.8.96 “forwarding is not set up” notice now appears only when neither route exists.' },
    ],
  },
  {
    version: '3.8.97-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Hardware hand-out check: a ticket an IT agent filed for someone else no longer clears the agent</strong> — Assetron asked whether Soheil could receive a laptop and was told yes on the strength of #219171, “Request for Cristian Orellana : Laptop”, which Soheil had filed for Cristian. The check now recognises “for &lt;Name&gt;” subjects: such a ticket clears the person named (looked up by display name), never the agent who filed it, and is listed under <em>excluded</em> with the reason so a NO_TICKET is explainable.' },
    ],
  },
  {
    version: '3.8.96-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'improved', html: '<strong>Forward says up front when it cannot send</strong> — forwarding a ticket goes out from the workspace mailbox, and a workspace whose mailbox is ingest-only (Project Accounting today) refused the request only after the message was written: eight failed attempts on TP-1518 this morning. The Forward composer now shows what is missing and disables Send until a workspace admin switches the mailbox to Send or Both.' },
      { type: 'fixed', html: '<strong>Quieter logs for closed browser tabs</strong> — a live-update connection dropped by the browser was logged as an error about a dozen times an hour; it is ordinary churn and is now a debug line.' },
    ],
  },
  {
    version: '3.8.95-preview',
    date: 'September 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Quieter mirror-conflict logging</strong> — a Ticket Pulse ticket whose FreshService copy has drifted was logged as a warning every three minutes (four tickets produced about fifty identical lines an hour). The warning now repeats once an hour per ticket unless the drift changes; the conflict record on the ticket is unchanged.' },
    ],
  },
  {
    version: '3.8.94-preview',
    date: 'September 15, 2026',
    entries: [
      { type: 'improved', html: '<strong>Members: one roster for everyone</strong> — the separate “App-only people” box is gone. App-only people (read-only observers, execs, admin accounts) now sit in the same table as FreshService and Local members, with their directory name and photo, an <em>App-only</em> type chip, the same App access dropdown, and a Remove-access action. They are never in an assignment pool, never in stats, and invisible to the AI — Read-only means exactly that.' },
      { type: 'improved', html: '<strong>Members: one “Add a person” box</strong> — search the directory once and choose what you are adding: a Local member (can be assigned Ticket Pulse tickets) or App-only access with a role (Read-only, Standard, Reviewer, Admin). A fully typed e-mail address works for app-only access even when the directory has no match.' },
    ],
  },
  {
    version: '3.8.93-preview',
    date: 'September 15, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Read-only people can be found by name</strong> — an app-only member (a read-only observer such as Neville) had no display name, so the approval-manager picker only matched the raw address and “Neville” found nothing. Names now come from the directory; the Members page shows them too.' },
      { type: 'improved', html: '<strong>Request approval: one scrollbar, clearer dark borders</strong> — the category list now sits inside the dialog instead of floating over it (no nested scrollbar), and each row has an explicit border so the list reads in dark mode.' },
    ],
  },
  {
    version: '3.8.92-preview',
    date: 'September 15, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Approval hand-offs read as names on the ticket</strong> — the Approvals tab said “moved on to Tier 2 (nhowell@…)”; it now names the person, as the e-mail and the approval page already did.' },
    ],
  },
  {
    version: '3.8.91-preview',
    date: 'September 15, 2026',
    entries: [
      { type: 'new', html: '<strong>Tiered approvals</strong> — an approval category can now have up to three tiers (for example Vahid → Neville). Every request starts at Tier 1; a Tier-1 approver can decide it or <strong>Escalate</strong> it to the next tier with a note. Escalating hands the request off — the next tier decides, the requester is told it moved (without the note). One-tier categories work exactly as before.' },
      { type: 'new', html: '<strong>Amounts and automatic escalation</strong> — a category can be marked as having an amount (in its currency). Every request then states a total, and each tier can carry a limit it may approve up to. Approving an amount above your tier’s limit records your approval and sends the request on to the next tier automatically; rejecting ends it at any tier.' },
      { type: 'new', html: '<strong>Forward to anyone as the final approver</strong> — from the e-mailed link, the ticket or the Approvals inbox an approver can forward an open request to any member of the workspace with a note. That person’s decision is final, whatever the amount.' },
      { type: 'improved', html: '<strong>Request approval, redesigned</strong> — a searchable category picker with the description, the tier chain, approver avatars and an amount badge; an amount field that tells you who will be able to finalise that total; and the same rich composer as a ticket note — paste or drag-and-drop screenshots and attach files, which land on the ticket for the approver.' },
      { type: 'improved', html: '<strong>Approval page: confirm before you act</strong> — Approve, Reject, Escalate and Forward each open a confirmation sheet naming the ticket, the requester and the amount, so a stray click (or an “A” typed into the wrong window) cannot decide a request. The page also shows the tier, the amount and its limit, how the request reached you, and the files on the ticket.' },
      { type: 'improved', html: '<strong>Approval categories: tiers and amounts</strong> — the category editor gains tier rows (“+ Add a tier”, each with its own approvers and limit) and an “This approval has an amount” switch with the currency. Tier chains show on the category list.' },
      { type: 'improved', html: '<strong>Per-workspace fast-sync cadence</strong> — Settings → Workspaces lets an admin set how often each workspace runs its assignment fast sync (1–30 minutes; every minute stays the default) alongside the full-sync interval. Saving restarts that workspace’s schedules at once.' },
    ],
  },
  {
    version: '3.8.90-preview',
    date: 'September 15, 2026',
    entries: [
      { type: 'fixed', html: '<strong>3.8.89 hotfix: assignment sync restored</strong> — the 3.8.89 migration named the wrong table, so the new per-workspace AI-visibility column never reached production and every assignment fast sync failed for about eight minutes after the deploy. The column was added by hand at 6:03 PM PT and the migration file is corrected here.' },
    ],
  },
  {
    version: '3.8.89-preview',
    date: 'September 15, 2026',
    entries: [
      { type: 'improved', html: '<strong>Per-workspace switch: who sees AI assignment suggestions</strong> — Assignment Review → Configuration gains “Show AI suggestions to basic-access and read-only members” (on by default). Turned off, technicians without a workspace grant and read-only observers see a ticket as plainly Unassigned; the suggestion never leaves the server. Reviewers and admins always see it.' },
      { type: 'improved', html: '<strong>Split carries the original request</strong> — a split ticket used to open with “Split out of TP-n” and nothing else, and files that came with the request (attachments with no message) stayed behind. The new ticket now quotes the original description under the agent’s own text and gets copies of those files; the original keeps everything. Option on the split dialog, on by default.' },
      { type: 'fixed', html: '<strong>Basic-access members can Split and Merge</strong> — the two buttons were hidden for technicians without a workspace grant although the API never restricted them.' },
      { type: 'fixed', html: '<strong>A ticket picked up before its after-hours run still gets categorised</strong> — when an agent assigned a ticket before its queued AI run could start, the run was thrown away and the ticket stayed Uncategorized (TP-1516). Where auto-categorise is on, that run now proceeds in classification-only mode: category, priority and type are assessed; the assignee is left alone.' },
      { type: 'fixed', html: '<strong>A reopen is no longer undone by a stale FreshService copy</strong> — when Power Apps reopened TP-1526 while its mirror update was still queued, opening the ticket pulled FreshService’s old “Closed” back over it. FreshService’s closure is now only mirrored back when FreshService is the newer side and no mirror update is in flight.' },
      { type: 'fixed', html: '<strong>Forwarded e-mails no longer arrive tagged “Requester replied”</strong> — the ticket’s own opening message counted as a reply. New tickets now read New (unassigned) or blank (assigned) until the requester actually writes back.' },
      { type: 'fixed', html: '<strong>Replies to Power Apps and form-created tickets quote the request</strong> — a reply e-mail quotes the last inbound message; a ticket with no inbound e-mail sent the agent’s line alone (TP-1506). The ticket description is now quoted as the original request instead.' },
      { type: 'improved', html: '<strong>Approval managers can be any member</strong> — the manager picker offers read-only and reviewer members alongside technicians, so an observer like Neville can be made an approver without typing an address. Tiered (escalating) approvals are designed in <code>plans/TIERED_APPROVALS_PLAN.md</code> for a later release.' },
    ],
  },
  {
    version: '3.8.88-preview',
    date: 'September 15, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Mirror reconciliation never waits more than fifteen minutes</strong> — this morning’s change let the three-minute reconcile sweep step aside when the FreshService queue was deep. On a busy afternoon the queue stayed deep for a whole hour and the sweep stepped aside 65 times in a row, so replies and status changes made on the FreshService copies of TP-born tickets sat unread. Each workspace now runs a pass at least every fifteen minutes regardless, with the usual 90-second cap on how long it will queue.' },
    ],
  },
  {
    version: '3.8.87-preview',
    date: 'September 15, 2026',
    entries: [
      { type: 'improved', html: '<strong>Fewer FreshService calls per category write-back</strong> — the lookup tables that turn a Ticket Pulse category into the id FreshService stores were re-read on every write-back and every mirror job, three calls a time on the same shared budget the scheduled syncs already fill. They now stay in memory for five minutes per FreshService workspace, and a workspace with no lookup objects configured is remembered too instead of being asked again on every job.' },
    ],
  },
  {
    version: '3.8.86-preview',
    date: 'September 15, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Attachment-only e-mails can be updated in FreshService again</strong> — FreshService accepts an e-mail with an empty body as a ticket, then refuses every later change to it because the description is “mandatory”. Sixteen Accounting remittance advices (Rio Tinto, Pembina) hit this today: the category Ticket Pulse chose could not be written back, and an assignment or status change would have failed the same way. When FreshService answers with that exact complaint, Ticket Pulse now retries once with a short placeholder description, “(This e-mail arrived with no message body — see the attachments.)”, and the change goes through.' },
      { type: 'improved', html: '<strong>Quieter log for a known race</strong> — when the priority-raised event and the unassigned-ticket poll both try to start an assignment run for the same ticket, the loser used to log a full database error before being skipped. It is now one information line.' },
    ],
  },
  {
    version: '3.8.85-preview',
    date: 'September 15, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Mirror reconciliation waits its turn</strong> — every three minutes Ticket Pulse re-reads the FreshService copies of open TP-born tickets. At the top and bottom of each hour the scheduled syncs already have about ninety requests waiting in the FreshService queue, so that sweep queued behind them, hit its 90-second limit and failed every ticket, then tried again three minutes later. When the queue is that deep the sweep now sits the tick out and runs on the next one. Opening a ticket still reconciles it immediately.' },
    ],
  },
  {
    version: '3.8.84-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔗 Sign-in returns you to the link you opened</strong> — a ticket link such as <code>/tickets/44797</code> opened while signed out sent you through SSO and then dropped you on the Dashboard. The page you were heading to is now remembered for the sign-in round trip (and for the workspace picker, if one is needed) and you land there, query string and all.' },
    ],
  },
  {
    version: '3.8.83-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Thread preheat stops re-reading the same tickets</strong> — the background job that warms today’s conversation threads for Daily Review judged a ticket with no replies yet, or whose only reply predates its resolution, as stale on every pass, so on a busy Accounting day it re-read the same 60 tickets every five minutes for hours. That steady load pushed the FreshService queue into throttling and made mirror reconciliation wait 90 seconds and give up. A ticket whose cursor has caught up with FreshService’s updated_at is now left alone until FreshService changes it again.' },
    ],
  },
  {
    version: '3.8.82-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approval page: the state is the first thing you see</strong> — a cancelled request used to announce itself with a small grey pill and a grey box. The status now sits top right as a large badge with an icon and a real colour (orange for cancelled, amber for awaiting you, green approved, red rejected, violet question sent), the card carries a matching stripe along its top, and the banner gets the same tint with a bigger title. On a phone the badge leads the card.' },
    ],
  },
  {
    version: '3.8.81-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>🕘 Activity tab is now a rail</strong> — one vertical timeline; each run of actions by the same person shows their photo and name once, then every action hangs off it with its own coloured icon node (lock = closed, check = resolved/accepted, arrow-back = reopened, person = assigned, bolt = priority, speech bubble = note, plus = created) and from → to chips. Closes, reopens, assignments, urgent and created sit on a tinted plate. Lone automation events are one quiet line; bursts still fold. Anton’s six actions on one ticket went from six repeated name-and-photo rows to one block.' },
      { type: 'improved', html: '<strong>Quieter server log</strong> — a missing route or a ticket that lives in another workspace was logged as an error with a stack trace, the same as a crash. 404s now log as information and other client errors as warnings, so the error log only holds real failures.' },
    ],
  },
  {
    version: '3.8.80-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>🕘 Activity tab rebuilt as one readable story</strong> — the ticket history used to show the FreshService feed, our audit rows and the assignment episodes side by side, so one close read as three lines and a real ticket ran to 31 near-identical entries. The tab now merges the three sources into a single timeline: every row is <em>who</em> (avatar, bold name) did <em>what</em> (verb + icon) to <em>where</em> (from → to chips, status and priority in their own colours, assignee as a mini-avatar), grouped by day. Duplicates are told once, with the FreshService line attributed to the person who acted, and consecutive same-actor edits fold to “×N, 10:14–10:19”.' },
      { type: 'improved', html: '<strong>Automation chatter folds away</strong> — workflow executions, Ticket Pulse’s own write-back echoes and reconcile flaps collapse into an expandable “N automation events · span · actors” row; a lone machine event stays a plain row. “Hide machine activity” still hides them entirely with a count. Ticket Pulse workflow runs, Simorgh (Rostam) resolutions with their reason, reopens and API actions each get their own icon and accent.' },
      { type: 'fixed', html: '<strong>📱 Activity on a phone</strong> — the tab rendered an empty panel at phone widths. Rows now stack (time under the text), chips wrap, and new events since you opened the ticket glow briefly (respects reduced motion).' },
    ],
  },
  {
    version: '3.8.79-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>📋 Custom fields card shows only what is set</strong> — a workspace’s field definitions are workspace-wide, so the 17 Simorgh fields that arrived with the first security-agent ticket were showing as empty inputs on every IT ticket (and Project Accounting’s nine intake fields on every one of theirs). The card now lists only fields with a value, with a count in the header; the empty ones sit behind “Show N more fields”, and a ticket with nothing set folds to a single line.' },
    ],
  },
  {
    version: '3.8.78-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Ticket links from another workspace now actually switch</strong> — 3.8.77 told the page which workspace the ticket lives in, but the page’s API client dropped everything except the message on the way through, so it showed “Ticket 44797 is in the IT workspace” and stopped. The full error body now reaches the page and the switch happens.' },
    ],
  },
  {
    version: '3.8.77-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔗 Ticket links open from any workspace</strong> — a link such as <code>/tickets/44797</code> opened while your session sat on another workspace answered “not found in this workspace”, and switching workspace from that page bounced you to the queue. The page now learns which workspace the ticket lives in (only if you have access to it), switches, and stays on the ticket. Links from Simorgh, e-mail and chat just work.' },
    ],
  },
  {
    version: '3.8.76-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>📖 API error codes are documented</strong> — every <code>code</code> the integration API can return now sits in one catalogue, in the OpenAPI document (<code>info.x-problem-codes</code>) and as an “Error codes” table on the docs page, with its HTTP status and meaning. Thirteen of them were thrown but written down nowhere.' },
      { type: 'improved', html: '<strong>Directory lookups: one question, not two</strong> — a new requester was looked up in Entra twice, by two clients reading the same directory; the second attempt only added an error line for every vendor no-reply address. One lookup now, and “no such user” is logged as an answer, not an error.' },
    ],
  },
  {
    version: '3.8.75-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>Assignment AI asks the directory only about our own people</strong> — the requester-context tool looked every requester up in Entra, including vendor no-reply mailboxes and Microsoft quarantine digests, which can never be there. Requesters outside the workspace’s internal domains are skipped now (a workspace with no domains configured behaves as before).' },
    ],
  },
  {
    version: '3.8.74-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>🦅 The Simorgh phoenix, everywhere the security agent appears</strong> — the requester card in the ticket header and the preview panel show the Simorgh application’s own blue-and-gold phoenix instead of “S·” initials, and the thread now uses the same mark (light and dark renderings). Rostam keeps his avatar.' },
    ],
  },
  {
    version: '3.8.73-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔄 Status changes reach the FreshService copy again</strong> — FreshService refuses a due date on any status without an SLA timer (Pending, Resolved, Closed), and the mirror sent one with every field sync, so the whole update was rejected and a Ticket Pulse-born ticket moved to Pending stayed Open in FreshService (TP-1504 and four Project Accounting closures). The due date is now sent only while the ticket is Open, and a rejection is retried without it.' },
      { type: 'fixed', html: '<strong>Assignment AI no longer guesses e-mail addresses</strong> — the technician-profile tool was being called with invented first.last addresses, 120 failed directory lookups an hour. Only an address on the technician roster reaches the directory now; anything else is answered locally with the closest roster match.' },
      { type: 'improved', html: '<strong>Sync log hygiene, every tick</strong> — a run cut off by a deploy is closed as abandoned at the next scheduled tick, not only at boot.' },
    ],
  },
  {
    version: '3.8.72-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>🐦 Simorgh and Rostam have faces in the thread</strong> — notes from the security agent now show the Simorgh bird or the Rostam avatar from the Simorgh application instead of “S·” initials, and are named the way the security team names them: <em>Simorgh</em> for the application, <em>Rostam</em> for its tier-2, with the stage as a small badge. The stored author text (“Simorgh · Tier 2 (Rostam)”) is unchanged for the audit trail and the API.' },
    ],
  },
  {
    version: '3.8.71-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📝 Notes edited in FreshService now reach the Ticket Pulse ticket</strong> — on a Ticket Pulse-born ticket, a note an agent wrote on the FreshService copy was imported once and never looked at again, so later edits (more text, more pictures) stayed in FreshService only. TP-1504: three pictures in FreshService, one in Ticket Pulse. Reconciliation now re-imports an edited note in place and keeps the previous version in its history. FreshService-born tickets were already right.' },
      { type: 'fixed', html: '<strong>Changelog correction (3.8.70)</strong> — the sandbox copies that leaked into FreshService did <em>not</em> come back into IT or Accounting as duplicates; the three FreshService-born tickets in that id range are genuine. All 202 copies have since been deleted from FreshService.' },
    ],
  },
  {
    version: '3.8.70-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🚫 Sandbox workspaces no longer mirror into FreshService</strong> — an inactive workspace has no FreshService of its own, but the per-workspace configuration fell back to the global credentials, so the Simorgh sandbox’s acceptance tickets were copied into the real FreshService and three of them came back into IT and Accounting as FreshService-born duplicates. The mirror now refuses inactive workspaces at enqueue, at execution and at reconciliation.' },
      { type: 'improved', html: '<strong>FreshService validation errors say which field</strong> — every write path now reports <em>Validation failed (status: …)</em> instead of a bare “Validation failed”, so a stuck mirror job can be read off the health card. Two Project Accounting closures were sitting on the bare message for five attempts.' },
      { type: 'improved', html: '<strong>Sync log hygiene</strong> — runs a crash or deploy left at “started” (50 of them, the oldest from 1 August) are closed as abandoned when the scheduler boots.' },
    ],
  },
  {
    version: '3.8.69-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🛡️ Start-up survives a database that is still restarting</strong> — at 07:20 UTC Azure PostgreSQL restarted for maintenance; the app came back a minute before the database did, its initialisation failed once, and the sync scheduler, mirror, mailbox ingest and watchdogs never started while <code>/health</code> went green as soon as the database returned. Four workspaces served seven-hour-old data (IT stayed fresh only because the FreshService webhook feeds it). Initialisation now retries with backoff for up to ten minutes when the failure is a database connectivity error.' },
    ],
  },
  {
    version: '3.8.68-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🚨 Hotfix: IP allowlists refused every allowlisted caller</strong> — Azure forwards the client address with its source port (<code>130.107.159.116:1282</code>) and the allowlist compared that whole string, so the Simorgh go-live smoke test was answered <code>403 ip_not_allowed</code> from an address that was on the list. The port (and the IPv4-in-IPv6 prefix) is now stripped before the check and before the per-IP rate-limit keys.' },
    ],
  },
  {
    version: '3.8.67-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🧾 API errors keep their own code</strong> — a validation error that names a specific machine code (<code>resolution_reason_required</code>, <code>invalid_resolution_reason</code>, …) now reaches the caller as that code instead of the generic <code>invalid_request</code>. Found by the Simorgh team’s acceptance run.' },
      { type: 'fixed', html: '<strong><code>GET /tickets?limit=</code> is honoured</strong> — the reply always said <code>limit</code> but only <code>pageSize</code> was read, so every reconcile ran at 25 a page. Both spellings work; the cap stays 100.' },
      { type: 'improved', html: '<strong>Simorgh is live in IT</strong> — the IT credential (trusted intake, 32-address allowlist, default source “Security Agent”), the IT webhook subscription and the “resolve on benign verdict” workflow are provisioned and enabled.' },
    ],
  },
  {
    version: '3.8.66-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🎯 “Resolve on benign verdict” now actually evaluates its verdict</strong> — the template addressed the security agent’s fields as <code>ticket.customFields.…</code>; the condition engine knows them as <code>custom:&lt;key&gt;</code>, so every run ended in <em>Unknown condition field</em> and quietly skipped. Corrected, covered by a test that compiles and decides the rule both ways, and the installed copies in the sandbox and IT were re-published.' },
      { type: 'improved', html: '<strong>Trusted-intake credentials may add custom fields on PATCH</strong> — an integration whose tier-2 fields exist only once the hunt report lands no longer has to pre-declare them at create. Unknown keys from anyone else are still refused (<code>422 unknown_custom_fields</code>). The reply carries <code>X-Provisioned-Custom-Fields</code>.' },
      { type: 'improved', html: '<strong>Provisioning re-publishes on any template drift</strong> — <code>simorgh-provision.mjs --policy</code> compares the installed workflow to the current template (positions ignored) and publishes the next version with the same enabled state.' },
    ],
  },
  {
    version: '3.8.65-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔌 API: PATCH accepts the same custom-field keys as create</strong> — <code>customFields</code> on a PATCH are now normalised camelCase → snake_case the way they are on POST, so <code>simorghVerdict</code> updates <code>simorgh_verdict</code> instead of being refused as unknown. Found by the Simorgh sandbox acceptance run.' },
      { type: 'fixed', html: '<strong>Webhooks name the ticket the way you do</strong> — <code>data.ticket.ref</code> on every outbound event is now the display reference (<code>TP-1298</code>), not the internal row id; FS-born tickets keep <code>#&lt;number&gt;</code>.' },
      { type: 'improved', html: '<strong>“Resolve on benign verdict” acts at once</strong> — the template’s trigger no longer sits in the 3-minute coalescing window meant for change e-mails. Installed copies in the sandbox and IT were upgraded in place.' },
    ],
  },
  {
    version: '3.8.64-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🧪 Integration sandboxes accept tickets</strong> — a sandbox workspace is deliberately inactive (no scheduler, no FreshService sync, not in the picker), but a credential bound to it must still be able to file tickets there. The native ticket service’s workspace gate only knew “active” and answered <em>Workspace not found</em> on the first Simorgh acceptance run. A native workspace with no FreshService binding now passes while inactive; a decommissioned FreshService workspace stays closed.' },
      { type: 'improved', html: '<strong>Provisioning: the Simorgh policy pair in one command</strong> — <code>--policy</code> installs the sender-keyed never-noise veto (<code>^simorgh@</code>) and the “resolve on benign verdict” workflow, disabled until <code>--enable</code>. Installed live in the sandbox; installed disabled in IT.' },
    ],
  },
  {
    version: '3.8.63-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📨 FreshService webhook: answered in milliseconds, not seconds</strong> — the receiver used to fetch the ticket, sync it and start the assignment poll <em>before</em> replying, so the first firing on a brand-new ticket often overran FreshService’s short webhook budget. FreshService logged <em>Result – Failed</em>, retried minutes later, and the retry succeeded (8,393 received / 8,112 accepted said the work was fine; only the timing was wrong). The request is now validated and acknowledged at once, and the ingest runs behind it.' },
      { type: 'improved', html: '<strong>A ticket FreshService has not finished indexing is retried by us</strong> — a 404 on a just-created ticket, or a busy rate-limit queue, is retried three times over about thirty seconds inside Ticket Pulse instead of being bounced back as a failed delivery. A ticket that never appears is still recorded on the webhook health card.' },
    ],
  },
  {
    version: '3.8.62-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'added', html: '<strong>🎭 One credential, two voices</strong> — an integration may say which stage of itself wrote a note (<code>stage: tier2</code>, <code>agent: Rostam</code>) and the thread shows the author as <em>Simorgh · Tier 2 (Rostam)</em>. Attribution without a second licence or a second key — FreshService made authorship a paid seat, which is why the security agent shared one for months.' },
      { type: 'added', html: '<strong>Webhooks now carry private notes</strong> — a new <code>ticket.note_added</code> event with the author, stage and the note text, so a system that needs an analyst’s conclusion no longer polls the thread for it. Pick it under Settings › API Keys › Outbound webhooks.' },
      { type: 'added', html: '<strong>Reconciliation filters on the ticket list</strong> — <code>externalRef</code> (exact), <code>externalRefPrefix</code> (“everything of mine”), <code>updatedFrom</code> / <code>updatedTo</code> (a watermark), and <code>tag</code> by name. And a read-only audit endpoint, <code>GET /tickets/{id}/activities</code>: who changed what and when, the same rows as the History tab.' },
      { type: 'added', html: '<strong>Unattended requesters</strong> — a requester record can be marked as a mailbox nobody reads. It then receives no requester-facing email at all: no acknowledgement, no status change, no survey, no reply copy. Built for the security agent’s own address; useful for any automation that files tickets.' },
      { type: 'improved', html: '<strong>A &ldquo;Security Agent&rdquo; arrival channel</strong> (source 104), and <code>GET /meta</code> now lists the resolution reasons and the sources a caller may set, so an integrator reads them instead of hard-coding.' },
    ],
  },
  {
    version: '3.8.61-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'added', html: '<strong>✅ Security tickets ask why when you resolve them</strong> — moving a ticket in the Security category to Resolved or Closed now opens a short picker: confirmed threat (contained), false positive, benign / expected, duplicate, needs detection tuning, no action required, or other (with a note). One click, and it is the single thing the security agent asked for most: it reads your reason back, reconciles it against its own verdict, and stops raising the alerts you keep calling benign. Every other category resolves exactly as before.' },
      { type: 'added', html: '<strong>The reason travels with the ticket</strong> — shown under the status, mirrored to the FreshService copy as its resolution note, returned by the public API (<code>resolutionReason</code>, <code>resolutionNote</code>, <code>resolvedByKind</code>, plus <code>closedAt</code>, <code>firstAssignedAt</code> and <code>resolutionTimeSeconds</code>), and carried on the <code>ticket.status_changed</code> webhook with who resolved it. Reopening clears it.' },
      { type: 'improved', html: '<strong>Webhooks say who</strong> — status events now name the actor (person, API client, workflow or automation) and the assigned event carries the agent’s email and id, not just a name. Every event also carries the caller’s own reference and the FreshService id, so an integration can correlate without a lookup.' },
      { type: 'improved', html: '<strong>Workflows that resolve say why too</strong> — an update-ticket step can set a resolution reason; the “Simorgh — resolve on benign verdict” template records <em>benign / expected</em>.' },
    ],
  },
  {
    version: '3.8.60-preview',
    date: 'September 14, 2026',
    entries: [
      { type: 'added', html: '<strong>🛡️ Trusted intake for systems that have already investigated what they file</strong> — a new switch on an API credential (Settings › API Keys › OAuth clients). Tickets from a trusted client keep the category, priority and type the client sent: the AI may still pick an assignee, but it never re-classifies, re-prioritises, re-types or closes them as noise — on creation, on a priority change, on a re-run, ever. Built for Simorgh, the cybersecurity agent, whose tickets we had been auto-closing 39 times on a guess while its own verdict sat in a note.' },
      { type: 'added', html: '<strong>&ldquo;Never noise&rdquo; rules can now be keyed on the sender</strong> — a protection rule may carry a sender pattern, and then both must match. A text pattern of <code>.</code> plus a sender of <code>^simorgh@</code> protects everything that address sends, whatever the subject says.' },
      { type: 'added', html: '<strong>A workflow template: &ldquo;Simorgh — resolve on benign verdict&rdquo;</strong> — the only way a security-agent ticket resolves itself: the agent’s tier-2 verdict is benign or a false positive, nothing was contained, and it explicitly recommends closing. All three, or a person decides. Installable from Mail Workflows › Templates.' },
      { type: 'improved', html: '<strong>OAuth clients gain an IP allowlist and a default source</strong> — the allowlist API keys already had, now on client-credentials too; and a client may declare the arrival channel its tickets should carry.' },
      { type: 'improved', html: '<strong>Low-confidence tickets from a trusted client are left for a person</strong> — when the client flags a ticket for review, no assignee is picked automatically; it sits in the queue, unassigned, for the security review view.' },
    ],
  },
  {
    version: '3.8.59-preview',
    date: 'September 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔍 A second look at yesterday’s fixes found three holes</strong> — we reviewed the 09-11 train as if it were someone else’s work. It mostly held; where it did not, here is what changed.' },
      { type: 'fixed', html: '<strong>The &ldquo;Ticket reopened&rdquo; trigger now fires when a workflow does the reopening</strong> — the &ldquo;Reopen on requester reply&rdquo; workflow writes status directly and skipped the events the new trigger listens for, so the one reopen path QA asked about was the one it could not see. It fires from that path now, guarded so a workflow cannot set itself off.' },
      { type: 'fixed', html: '<strong>Project Accounting mail leaves from patickets@ again</strong> — moving it off the mailbox route fixed the display name and quietly sent everything from the global ticketpulse@ address instead. With the domain authenticated in SendGrid, a workspace’s mail now goes out from its own mailbox address, for replies and automated messages alike. The sender-identity card shows that address too.' },
      { type: 'fixed', html: '<strong>Quoted email history is no longer double-spaced either</strong> — the spacing fix for forwarded mail covered the conversation on screen but not the history we quote at the bottom of outgoing replies. Same cause, same fix, now in both places.' },
    ],
  },
  {
    version: '3.8.58-preview',
    date: 'September 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The new &ldquo;Ticket reopened&rdquo; trigger is now named properly in Mail Workflows</strong> — it was grouped under the raw code <code>TICKET.REOPENED</code>, because the workflow page keeps its own list of trigger names and the new one had only been added to the server&rsquo;s. It now reads &ldquo;Ticket reopened&rdquo;, can be picked when you build a new workflow, and has its own icon like every other trigger.' },
    ],
  },
  {
    version: '3.8.57-preview',
    date: 'September 13, 2026',
    entries: [
      { type: 'fixed', html: '<strong>💬 A reply from someone who is also an agent now counts as a reply</strong> — if the person who raised a ticket happens to work on the helpdesk too, their answer was filed as an <em>agent</em> reply (FR: QA). The ticket never showed &ldquo;requester replied&rdquo;, and nothing reopened. On your own ticket you are the customer, whatever your job title — which is exactly why QA could not reproduce it on anyone else&rsquo;s ticket.' },
      { type: 'fixed', html: '<strong>Forwarded emails no longer arrive double-spaced</strong> — a blank line between every single line, including one-word lines like &ldquo;Planning&rdquo; (FR: QA). Mail forwarded into a ticket often arrives as plain text with a blank line after every line, and we were honouring each one literally. Blank lines now start a new paragraph instead, which is what a mail client does. The example QA sent got 154 pixels shorter and reads as the list it always was.' },
      { type: 'added', html: '<strong>A &ldquo;ticket reopened&rdquo; trigger for email workflows</strong> — tells the assigned agent when a ticket lands back on their plate, whether a requester&rsquo;s reply reopened it, an agent did, or the API did (FR: QA). It was technically possible before by combining two other settings, which meant nobody found it. Seeded switched off in every workspace — turn it on when you want the emails.' },
      { type: 'fixed', html: '<strong>The sender-name setting now tells you when it cannot work</strong> — a workspace that sends through a connected mailbox has its display name replaced by Exchange on delivery, so Project Accounting kept showing &ldquo;PA Tickets&rdquo; however the setting was configured. The settings page said nothing about this. It now says so plainly, names the mailbox responsible, and tells you what to change.' },
    ],
  },
  {
    version: '3.8.56-preview',
    date: 'September 12, 2026',
    entries: [
      { type: 'added', html: '<strong>💻 Asset systems can ask whether a person is due a laptop</strong> — one call, answered about a <em>person</em> rather than a ticket number, because a person is what an asset system is holding when someone is standing at the desk. It replies <strong>Allow</strong>, <strong>Hold</strong> or <strong>No ticket</strong>, names the ticket it used, and explains itself in a sentence you can show whoever is waiting.' },
      { type: 'fixed', html: '<strong>The old laptop gate would have blocked almost every handover</strong> — it opened only when a ticket carried a granted approval. Measured against the last six months that is <strong>13 people out of 397</strong>: approvals are how IT handles the exceptions (a Mac instead of a Dell, an early replacement), not the everyday path. The gate now opens when a hardware ticket exists and nothing is holding it, and stops only when an approval really was asked for and has not been granted yet.' },
      { type: 'fixed', html: '<strong>New starters are recognised</strong> — their laptop ticket is filed by the onboarding automation rather than by them, and someone who joined yesterday has no helpdesk history at all, so looking them up by requester found nobody. Their name is read from the ticket title instead, in all four title formats the automation has used since May 2025.' },
      { type: 'improved', html: '<strong>You decide which categories hand over a computer</strong> — a new tick-box on a ticket category, under Assignment › Categories. Until now the outside system had to name the category it cared about, so renaming one here would have quietly started turning people away. Five are ticked to begin with; peripherals, phones and hardware returns are not.' },
      { type: 'improved', html: '<strong>Less for an integrator to get right</strong> — the approval endpoint no longer insists you name a category. Leave it out and it answers about hardware. There is no test workspace to set up and no category name to agree in advance.' },
    ],
  },
  {
    version: '3.8.55-preview',
    date: 'September 11, 2026',
    entries: [
      { type: 'fixed', html: '<strong>\u26A1 Changes reach FreshService in about a minute instead of up to an hour</strong> \u2014 assigning a ticket in Ticket Pulse could take 15\u201320 minutes to show up on the FreshService copy (FR: Vahid). Measured across a week, updates had a five-minute median and a <strong>45-minute</strong> tail. The cause was not load: the sync pushed one ticket at a time, so a single slow call to FreshService held up every other ticket behind it \u2014 one assignment waited ten minutes without a single attempt while an unrelated ticket sat on the phone to FreshService.' },
      { type: 'improved', html: '<strong>Several tickets now sync at once</strong> \u2014 four in parallel by default. Changes to the <em>same</em> ticket still go over in the order you made them, so a ticket can never arrive before the thing that created it; only separate tickets overlap.' },
      { type: 'improved', html: '<strong>A busy FreshService no longer stalls the queue</strong> \u2014 background syncs waited indefinitely for a slot behind bigger jobs. They now give up after 90 seconds and try again on the next pass, which costs a minute instead of an hour. Work you are waiting on in the app still jumps the queue exactly as before.' },
      { type: 'fixed', html: '<strong>Due dates now reach FreshService too</strong> \u2014 the sync carried the subject, status, priority and assignee but never the due date, so a date set in Ticket Pulse left FreshService showing its own SLA clock. Two systems, two different dates on the same ticket. They now match.' },
    ],
  },
  {
    version: '3.8.54-preview',
    date: 'September 10, 2026',
    entries: [
      { type: 'improved', html: '<strong>📧 Replies now carry the conversation, not just your last line</strong> \u2014 a reply arrived in the requester\u2019s inbox with none of the ticket behind it, so they had no idea what it was about (FR: Alvina/David). Every reply now quotes the whole public conversation underneath, in ordinary email-thread style: newest first, each message dated and attributed. Internal notes are <strong>never</strong> included \u2014 only what the requester could already see.' },
      { type: 'fixed', html: '<strong>The warning you could not read is now on top</strong> \u2014 asking for approval in a category where you are the only approver raised a warning behind the pop-up\u2019s blur, so the one message you needed was the one you could not read (FR: Kirsten). Warnings now sit above any dialog.' },
      { type: 'improved', html: '<strong>Switching workspace lands you somewhere that exists</strong> \u2014 switching while looking at a ticket tried to open that same ticket number in the new workspace and showed \u201cnot found\u201d. It now takes you to that workspace\u2019s tickets list. The same applies to technician and AI-run pages; anything not tied to one record leaves you exactly where you were.' },
      { type: 'improved', html: '<strong>\u201cCreate &amp; resolve\u201d asks what you did</strong> \u2014 the walk-up log is for work already finished at the desk, so the thing missing afterwards was any record of it. It now offers a short internal note first. Entirely optional \u2014 <em>Skip &amp; resolve</em> behaves exactly as before \u2014 and the note is written before the ticket resolves, so it is never left blank.' },
      { type: 'fixed', html: '<strong>Notes written in FreshService show who wrote them</strong> \u2014 a note added on the FreshService side came back to Ticket Pulse as \u201cFreshService user\u201d instead of the person (FR: Vahid). FreshService was telling us the author\u2019s id all along and we were reading a field it does not send; Jo Chen\u2019s note now reads as Jo Chen.' },
      { type: 'fixed', html: '<strong>No more stray &lt;p&gt; tags in FreshService notes</strong> \u2014 the AI\u2019s assignment summary occasionally arrived with its formatting already escaped, so the tags showed as text in the note (FR: Vahid). Affected about one note in thirty; they now read as written.' },
    ],
  },
  {
    version: '3.8.53-preview',
    date: 'September 10, 2026',
    entries: [
      { type: 'improved', html: '<strong>🗂\uFE0F Category \u2194 group mapping is now readable</strong> \u2014 the panel used to draw every category against every group, 187 buttons in all, whether or not anything was mapped. So the ordinary state \u2014 <em>this category is not restricted</em> \u2014 was a wall of grey chips, and the only fact that mattered was tiny italic text at the end of a wrapped line (FR: Vahid). It is now a category list on the left and a group picker on the right, the pattern <strong>Settings \u2192 Members</strong> already uses.' },
      { type: 'improved', html: '<strong>It tells you what a mapping will actually do</strong> \u2014 in a sentence, as you build it: <em>\u201cAn agent will see Cloud &amp; Servers in the category picker <strong>only</strong> when the ticket is in Servers or Azure &amp; M365.\u201d</em> Scoping narrows what a category applies to, which the old grid of equal-looking choices never conveyed \u2014 and getting it backwards is easy to do and hard to notice.' },
      { type: 'improved', html: '<strong>Scope at a glance, and a way to find a group</strong> \u2014 each category in the list shows a count when it is scoped or a globe when it shows everywhere, a line at the top says how many of your categories are scoped at all, and the picker has a search box plus a one-click <strong>Show everywhere</strong> to undo scoping. The panel is about a third shorter, and reaching <strong>Save</strong> by keyboard now takes 12 stops instead of 188.' },
    ],
  },
  {
    version: '3.8.52-preview',
    date: 'September 10, 2026',
    entries: [
      { type: 'fixed', html: '<strong>\u26A0\uFE0F Overnight priority checks were closing real tickets as noise</strong> \u2014 the after-hours pass looks at a new ticket\u2019s urgency and deliberately leaves the assignment ranking for the morning run. Because it hands back an empty ranking every time, the pipeline mistook that for a verdict of \u201cnoise\u201d and closed the ticket \u2014 in IT, where auto-close is on, that closed it in FreshService too. Two were caught this morning, including a Darktrace score-92 security alert and a licence fault whose own AI notes read <em>\u201cthis ticket is actionable \u2014 not noise\u201d</em>.' },
      { type: 'fixed', html: '<strong>It had been happening since July, about one real ticket a week</strong> \u2014 an audit of every overnight dismissal found <strong>seven</strong> where the requester wrote back to say the ticket was not resolved, including a field worker at Red Chris Mine locked out by 2FA, plus a run of genuine infrastructure alerts left closed. All seven had already been rescued by hand; nothing needs reopening.' },
      { type: 'improved', html: '<strong>An overnight pass now has to say \u201cnoise\u201d out loud</strong> \u2014 it can still dismiss obvious noise, but only when it explicitly marks the ticket non-actionable rather than by staying silent. Anything else waits for the business-hours run, so noise is closed a few hours later instead of a real request being closed at four in the morning. Nothing about daytime triage changed.' },
    ],
  },
  {
    version: '3.8.51-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔗 Notes added on the FreshService side now reach Ticket Pulse</strong> \u2014 merging two tickets in FreshService writes private notes onto the surviving ticket, and those notes were nowhere to be seen in Ticket Pulse (FR: Kirsten). Two separate gaps: a ticket whose only change was a new note never qualified for a thread re-read, and if the merge target was an older ticket it was never even considered. Both now follow FreshService\u2019s own <em>last updated</em> stamp, which it does move when a note is added. Kirsten\u2019s ticket has been backfilled.' },
      { type: 'improved', html: '<strong>A merge note that fails to save now says so</strong> \u2014 one of the two notes Ticket Pulse writes during its own merge was swallowed silently if it failed, which looks identical to the bug above. It stays non-fatal \u2014 the merge has already happened \u2014 but it is now logged instead of vanishing.' },
    ],
  },
  {
    version: '3.8.50-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'improved', html: '<strong>\u2702\uFE0F Assign the new ticket while you split it</strong> \u2014 splitting always left the child unassigned, so every split meant opening the new ticket afterwards just to give it an owner (FR: Kirsten). There is now an <strong>Assign to</strong> picker beside Cancel, with search and a plain <em>Unassigned</em> option, and the choice is applied as the ticket is created.' },
      { type: 'fixed', html: '<strong>Long email addresses stay inside their box</strong> \u2014 an address such as <code>bgcengineeringcait@efusion.freshservice.com</code> ran straight through the right-hand border of the <strong>Also for</strong> panel (FR: Kirsten). Address chips now shrink and trim to fit, with the full address on hover. The same fix covers the Cc row in the reply composer.' },
      { type: 'improved', html: '<strong>\u201cNo access\u201d is now called \u201cBasic access\u201d</strong> \u2014 the old label was misleading (FR: Kirsten): a technician with no app grant can still sign in and work their own queue, which is not \u201cno access\u201d. Same behaviour, honest name.' },
    ],
  },
  {
    version: '3.8.49-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🧾 Invoices are no longer dismissed as duplicates of each other</strong> \u2014 Accounting reported real invoices being written off as duplicates, and five Instacart ones in a row (FR: Kirsten). The duplicate guard only compared the <em>subject</em>, which works for a burst of identical tickets but not for a vendor whose every invoice is titled the same thing. It now reads the body as well, and when the body is empty \u2014 the invoice-as-attachment case \u2014 it compares the attachments, right down to file size. Replayed against the last 60 days, this correctly separates <strong>63</strong> invoices that had been collapsed together, while still catching the genuine repeats.' },
      { type: 'fixed', html: '<strong>\u201cNever noise\u201d now means never, through every door</strong> \u2014 Accounting had already written never-noise rules for Instacart, Starlink and FedEx, and all of them sat at zero hits while those very invoices were being dismissed. The rules only guarded one path; the duplicate guard ran before they were ever consulted. A ticket protected by a never-noise rule can no longer be set aside automatically by any route.' },
      { type: 'improved', html: '<strong>\u201cNot a duplicate\u201d puts a ticket straight back in the queue</strong> \u2014 removing the duplicate link used to leave the ticket resolved and out of sight, so a wrong call stayed invisible. One click now undoes the whole thing: the link goes, the dismissal is reverted, and a resolved copy is reopened.' },
      { type: 'improved', html: '<strong>Accounting\u2019s financial-document protection covers the real vocabulary</strong> \u2014 statements of account, payment confirmations, payment authorizations, remittance advice and past-due notices are now protected from automatic dismissal alongside invoices and receipts. Over the last 30 days that is another 43 documents that would have been set aside.' },
    ],
  },
  {
    version: '3.8.48-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🛡\uFE0F Removing someone from a reply\u2019s Cc now actually removes them</strong> \u2014 Marcus took an address off a reply and the mail went to them anyway (FR: Marcus). Ticket Pulse adds the ticket\u2019s <strong>Also for</strong> list onto every reply as a safety net, so that nobody who was added to the ticket after you started typing gets left out \u2014 but it could not tell \u201cnever in the draft\u201d from \u201cthe agent deliberately took this off\u201d, and put the address straight back. The composer now says what you removed, and a deliberate removal wins.' },
      { type: 'improved', html: '<strong>The composer explains what removing a Cc actually does</strong> \u2014 taking an additional requester off the Cc row drops them from <em>that reply only</em>; they stay on the ticket and get the next one. Rather than let that surprise you later, the composer now says so under the Cc row and points at <strong>Also for</strong>, which is the control that removes them for good.' },
      { type: 'fixed', html: '<strong>\u2709\uFE0F IT replies finally come back</strong> \u2014 a reply to a Ticket Pulse ticket in the IT workspace was delivered to a mailbox nothing was reading, so it never reached the conversation thread (FR: Susan). The mailbox is now connected: replies land on the ticket as they should, and the ones already sitting there have been recovered.' },
      { type: 'improved', html: '<strong>FreshService\u2019s own status mail can no longer open a Ticket Pulse ticket</strong> \u2014 with IT\u2019s mailbox connected, FreshService notifications addressed to it would have read as brand-new requests and filed tickets about tickets. They are now recognised and filed as noise. A person forwarding the same notification because they genuinely need something is <em>not</em> caught \u2014 the rule checks who sent it, not just the subject.' },
    ],
  },
  {
    version: '3.8.47-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔍 Settings section filter, fixed and fuzzier</strong> — the filter box now sits inside the section tree as a sticky header, so items scroll cleanly under it and the last sections (Workspace group) are reachable again; collapsing the sidebar keeps a same-size search button (tap it to expand and start typing) so icons no longer shift; and matching is now fuzzy — “wsacc” finds the Workspace items, “snc” finds Sync — with results ranked so Enter always jumps to the best match.' },
    ],
  },
  {
    version: '3.8.46-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'improved', html: '<strong>\u2728 Refreshed tickets now sweep instead of flashing a cut-off blue box</strong> \u2014 the old highlight was painted on the subject <em>text</em>, and because long subjects are trimmed with an ellipsis the blue box stopped dead mid-word (FR: Vahid). Worse, 83 of them at once was a wall of blue. A refreshed row now gets a single band of light passing across the <strong>whole row</strong>, staggered a fraction of a second apart so a big refresh reads as a wave rolling down the list rather than everything flashing at once. Nothing hugs the text, so nothing can be cut off.' },
      { type: 'improved', html: '<strong>It covers every change, not just the subject</strong> \u2014 a ticket that changed status, assignee, priority or activity gets the same sweep in a cooler blue, so you can see what moved even when the title did not. This applies to the automatic background refresh as well as the refresh button.' },
      { type: 'improved', html: '<strong>The \u201chidden by your filter\u201d message reads as one line</strong> \u2014 the boxed panel inside the empty state looked lopsided, so it is now a single centred sentence: <em>\u201c1 ticket hidden by your Status filter \u2014 Include Closed (1)\u201d</em>. Same behaviour, less furniture.' },
      { type: 'fixed', html: '<strong>Reduced-motion users get a proper cue</strong> \u2014 with animations turned off, a refreshed row shows a steady tint for the few seconds it stays flagged instead of a moving sweep. Previously the same setting would have left the highlight parked across the row with nothing to carry it away.' },
    ],
  },
  {
    version: '3.8.45-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'added', html: '<strong>\u2728 \u201cNo tickets match these filters\u201d now tells you which filter is in the way</strong> \u2014 searching for a ticket number and getting nothing was a dead end: the Status filter starts with Resolved and Closed unchecked, so a ticket that plainly exists is invisible, and <em>Reset filters</em> only clears the text you typed (FR: Vahid). The empty state now says <em>\u201c1 ticket is hidden by your Status filter\u201d</em> and offers a single click \u2014 <em>Include Closed (1)</em> \u2014 that names the exact status rather than making you guess. Your search text is always kept.' },
      { type: 'added', html: '<strong>It also tells you when there is more to see</strong> \u2014 if a search returns results but a filter is hiding others, a line above the list reads <em>\u201c12 more matches hidden by your Status filter\u201d</em> with the same one-click widening. This appears only while you are searching, so ordinary browsing is never nagged about the thousands of closed tickets it is deliberately not showing.' },
      { type: 'improved', html: '<strong>It works for every filter, not just Status</strong> \u2014 assignee, priority, category, group, source, tags, type, dates and the canned views are all checked, and whichever is hiding the most is offered first. When several are in the way there is also a <em>\u201cSearch all tickets for \u2026\u201d</em> escape hatch that drops every filter and keeps your text. Clicking any of these updates the filter rail for real, so what you see always matches what the rail says, and <em>Reset filters</em> still puts it back.' },
    ],
  },
  {
    version: '3.8.44-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>\u2705 A made-up email address can no longer become a person</strong> \u2014 searching the requester list for \u201csusan\u201d showed <em>two</em> Susan Xus: her real account and <code>susan.xu@bgcengineering.ca</code>, which is not a mailbox at all (QA: Vahid). A test run of the Project Accounting Power App integration filed a ticket through the API with a guessed address; Ticket Pulse asked Entra about it, was told it does not exist, ignored that, and created the person anyway. On a domain your workspace calls its own, an address now has to actually exist before a requester is created for it \u2014 and the error names the person you probably meant.' },
      { type: 'improved', html: '<strong>Aliases still work, and an Entra outage never blocks a ticket</strong> \u2014 the check looks for the address as a login <em>and</em> as an alias on someone\u2019s mailbox, because several real BGC addresses are aliases on another account (mail to them reaches a real person). If Entra cannot be reached at all, the ticket is still created \u2014 an outage must not stop the helpdesk taking work.' },
      { type: 'fixed', html: '<strong>Directory lookups no longer claim success when they found nothing</strong> \u2014 a failed Entra lookup used to be recorded with a fresh \u201clast synced\u201d timestamp, so an address that cannot be resolved looked freshly verified. Misses are now recorded as misses, which is what let us find these records in the first place.' },
      { type: 'improved', html: '<strong>Five bogus requesters are out of the pickers</strong> \u2014 two invented by that test run and three left over from QA. They are hidden rather than deleted, so their tickets keep their history, and hiding them is deliberately separate from the active/inactive flag that FreshService overwrites on every sync. <strong>Nothing else was touched:</strong> 27 other addresses missing from Entra are real \u2014 device and backup senders like the Synology units, and shared mailboxes such as accountspayable@ \u2014 and one of them alone has 628 tickets.' },
    ],
  },
  {
    version: '3.8.43-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'added', html: '<strong>\u2728 You can now split a ticket</strong> \u2014 when one ticket turns out to be two problems, open it and click <em>Split</em>. Tick the messages that are really a separate issue, give the new ticket a subject, and it is created with the same requester, category and priority, linked as a child of the original. The messages are <strong>copied</strong>, so the original conversation is never edited, and nothing is closed \u2014 the ticket you split from keeps its status exactly as it was. Attachments on the messages you picked come across with them (you can turn that off).' },
      { type: 'added', html: '<strong>Split works on FreshService tickets too</strong> \u2014 unlike merge, which needs a Ticket Pulse ticket to merge into, split works on any ticket. That matters: of the 482 tickets long enough to be worth splitting, 473 came from FreshService. The new child ticket is Ticket-Pulse-owned so you can fully edit it, and the FreshService original is left untouched apart from an internal note recording what happened.' },
      { type: 'fixed', html: '<strong>Clone now links back to the ticket it came from</strong> \u2014 \u201cCopy of\u2026\u201d used to create a ticket related to nothing, so the connection lived only in whoever-remembered\u2019s head. All three clones in the system were orphans. New clones are linked to their source and recorded in its history.' },
      { type: 'added', html: '<strong>Split is on the public API</strong> \u2014 <code>POST /api/v1/tickets/&#123;ref&#125;/split</code>, documented in the OpenAPI spec alongside merge.' },
    ],
  },
  {
    version: '3.8.42-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'improved', html: '<strong>\u2728 A \u201cnot actionable\u201d call no longer costs you the routing</strong> \u2014 until now the AI said \u201cthis is noise\u201d by recommending nobody, so the verdict and the routing were the same answer and it could not tell you both. In workspaces where nothing is auto-closed (Accounting, AR and Power Apps), it now recommends who should handle the ticket <em>and</em> separately labels it \u201cneeds no follow-up\u201d. If it is wrong you disagree with a label instead of finding an unrouted ticket \u2014 Accounting had 1,535 of those in six months, 844 of which a person picked up by hand.' },
      { type: 'added', html: '<strong>The label is visible where you review</strong> \u2014 runs the AI thinks need no follow-up now carry a note on the recommendation saying so, with its one-line reason, plus a reminder that the ticket was still routed and nothing was closed or dismissed.' },
      { type: 'improved', html: '<strong>IT is deliberately unchanged</strong> \u2014 where auto-close is switched on, a noise verdict still works exactly as before: an empty recommendation, the same dismissal, the same never-noise protections. The new label can never close a ticket on its own. <em>Was the AI right?</em> counts both kinds of verdict, so the numbers stay comparable across this change instead of looking like the AI stopped judging.' },
    ],
  },
  {
    version: '3.8.41-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'added', html: '<strong>\u2728 You can now see whether the AI\u2019s \u201cnot actionable\u201d calls were right</strong> \u2014 Settings \u2192 Noise Rules has a new <em>Was the AI right?</em> panel showing, for the last 180 days, how many tickets it called noise and how many a person went on to work anyway. Accounting has been living with this quietly: <strong>1,535 verdicts, 844 of them worked by a person regardless</strong>. The panel lists recent examples so you can spot-check them, and it is honest that these are signals rather than confirmed mistakes.' },
      { type: 'added', html: '<strong>Each team can say what \u201cnoise\u201d means in their own mailbox</strong> \u2014 a new guidance box in Settings \u2192 Noise Rules is added to the AI\u2019s instructions and <em>overrides</em> the general rules. This matters most in Accounts Payable, where the built-in assumption is backwards: in IT an automated no-reply sender usually is noise, but in AP the vendor robots are the customers. One click fills in wording that marks invoices, statements, remittances and past-due notices as real work while keeping marketing, webinars and giveaways as noise \u2014 and tells the AI to judge the message, not the sender, when one address sends both.' },
      { type: 'improved', html: '<strong>Accounting\u2019s guidance is switched on</strong> \u2014 the Accounts Payable wording above is now live for the Accounting workspace, so vendor invoices should stop being labelled non-actionable. Nothing was being auto-closed there, so no ticket was ever lost \u2014 the cost was a wrong label and a coordinator\u2019s time. IT is unchanged.' },
    ],
  },
  {
    version: '3.8.40-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>\u2705 Email signatures are no longer spaced out</strong> \u2014 a signature pasted from Outlook went out looking far looser than the same signature sent from FreshService (QA: Marcus Blackstock). Outlook writes each line as a paragraph with its margin set to zero; our paste filter kept the colours but dropped the margin, leaving bare paragraphs that every mail client then pads with its own line of space. Signatures now carry their spacing explicitly when the email is sent \u2014 the reported signature goes from 176&nbsp;px tall to 108&nbsp;px, matching the FreshService version line for line.' },
      { type: 'added', html: '<strong>Choose your signature\u2019s line spacing</strong> \u2014 Notifications \u2192 Email signature has a new <em>Tight / Normal / Relaxed</em> control, and the preview beside it shows exactly what recipients will see. Tight is the default and matches Outlook. Nothing about your saved signature changes \u2014 the spacing is applied as the email goes out, so you can switch between the three at any time and see the result immediately.' },
      { type: 'improved', html: '<strong>Pasted formatting keeps its spacing</strong> \u2014 the composer and signature editor now preserve <code>margin</code> and <code>line-height</code> when you paste from Outlook or Word, so a carefully laid-out block arrives looking the way it did in the source. Negative margins are still stripped.' },
    ],
  },
  {
    version: '3.8.39-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>👥 App-only people list, polished</strong> — rows no longer print the email twice when a grant has no display name, and a person with a <em>disabled</em> technician record and an app grant now appears only in the App-only section (their disabled roster row stays under the Disabled filter as history) — no more double listings.' },
    ],
  },
  {
    version: '3.8.38-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'new', html: '<strong>👁️ Read-only access — the observer role</strong> — grant someone <b>Read-only</b> and they can watch the operation (Dashboard, Analytics, Timeline, tickets in view mode) without being able to change anything: the server refuses every write for the role. The one deliberate exception: approvals addressed to them are always actionable — their decisions are theirs. Built for executives and supervisors who need visibility, not a queue.' },
      { type: 'improved', html: '<strong>👥 One people page</strong> — Workspace Access has merged into <b>Members</b>: app-only people (observers, execs, admin accounts — anyone with sign-in access but no technician role) now appear in their own section there, with grant/change/revoke and an add-by-email form. Old #workspace-access links land on Members. The role formerly called “Viewer” is now <b>Standard</b> — it was never read-only, and now the name says so.' },
      { type: 'new', html: '<strong>🔍 Settings sections filter</strong> — type in the box above the Settings section tree to filter it (“mem” → Members); Enter jumps to the first match.' },
      { type: 'fixed', html: '<strong>🚫 Self-approval is now prohibited</strong> — the person who files an approval request can never be the one to decide it, even if they are one of the category’s approval managers and even from the email link. Requests no longer send an approval row to the requester at all; if they are the only manager on a category, the request is refused with a clear message instead of creating an approval nobody may decide.' },
    ],
  },
  {
    version: '3.8.37-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'improved', html: '<strong>📚 The ticket record completes itself at resolution</strong> — when a FreshService-born ticket resolves, Ticket Pulse now pulls its full conversation thread automatically (on the low-priority lane). Previously the thread only mirrored when someone opened the ticket in Ticket Pulse, so work done entirely FreshService-side was invisible here — the root cause of the resolution-notes review mismeasurement. From now on, resolved tickets are analysis-grade by default.' },
      { type: 'improved', html: '<strong>✍️ Mirrored internal notes carry their author’s email</strong> — notes written in Ticket Pulse land in FreshService under the service account, so the note body now includes the author’s name and (for private notes only) email, keeping attribution machine-readable on both sides. Public replies stay name-only.' },
    ],
  },
  {
    version: '3.8.36-preview',
    date: 'September 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🛡️ Auto-assign can no longer pick people who can’t hold the ticket</strong> — app-only (local) people are excluded from AI candidate pools for FreshService-born tickets, and if a write-back ever finds the chosen person has no FreshService identity, the run now downgrades to <b>Awaiting Decision</b> instead of silently reporting success while the ticket sits unowned. The competency learner also stopped crediting assignments that never actually applied — the loop that quietly taught the AI to keep picking the same unassignable person is closed end-to-end.' },
      { type: 'fixed', html: '<strong>⏰ 8 AM queue drain hardened</strong> — pipeline bookkeeping writes now retry transient database errors with backoff, and runs that still fail on a database error are automatically re-queued (3-attempt cap) instead of relying on luck. The morning batch that used to produce an occasional stuck, unanalyzed ticket now heals itself.' },
      { type: 'fixed', html: '<strong>👀 Observe-only groups are respected at apply time</strong> — if a workflow moved a ticket into an observe-only group after the AI analyzed it, the assignment write-back now re-checks the live group and holds the run for review instead of acting on stale routing.' },
    ],
  },
  {
    version: '3.8.35-preview',
    date: 'September 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Approval lookups accept the number an agent actually types</strong> \u2014 the new approval endpoint treated a plain number as an internal database id rather than as a ticket number, so a caller sending a FreshService number (which is what their people type today) would have been told the ticket does not exist. A bare number is now resolved the way a person means it: FreshService number first, then Ticket Pulse number, then internal id \u2014 the same rule the app\u2019s own ticket search uses.' },
    ],
  },
  {
    version: '3.8.34-preview',
    date: 'September 8, 2026',
    entries: [
      { type: 'added', html: '<strong>\u2728 Other systems can now ask Ticket Pulse whether a request was approved</strong> \u2014 a new read-only API endpoint answers, in one call, whether one ticket carries an approval: <code>GET /api/v1/tickets/{ref}/approval</code>. Built for Assetron, which refuses to hand a new laptop to an employee unless a ticketing system confirms the request was approved. It accepts whichever number the agent has (TP-1042, #231164, or a bare number), and because Ticket Pulse tickets are mirrored into FreshService, the answer names the ticket in both systems.' },
      { type: 'added', html: '<strong>The approval answer is scoped to one approval category</strong> \u2014 a ticket can carry approvals from several categories at once, so \u201cis this ticket approved?\u201d is the wrong question: an approved <em>AI Premium License Request</em> must never open a <em>New Computer Upgrade</em> gate. The endpoint requires the caller to name the category, and refuses a vague question rather than guessing.' },
      { type: 'improved', html: '<strong>Approval states are published as a fixed list</strong> \u2014 the seven values the API can return (approved, pending, awaiting an answer from the requester, link expired, rejected, cancelled, never requested) are documented and frozen, with <em>approved</em> the only one that opens a gate. Anything the API cannot determine is reported as an error rather than as \u201cnot approved\u201d, so a caller can tell \u201cgenuinely not approved\u201d from \u201cwe could not reach it\u201d and block a handout for the right reason.' },
      { type: 'improved', html: '<strong>API tickets now carry their FreshService number</strong> \u2014 every ticket the public API returns lists its counterparts in other systems, so an integrator holding one number can address both systems without a second lookup.' },
    ],
  },
  {
    version: '3.8.33-preview',
    date: 'September 5, 2026',
    entries: [
      { type: 'fixed', html: '<strong>The “N new” pill is its proper size</strong> — it was rendering about half as tall as designed. The pill floats in a zero-height strip so it never pushes the list down, and being a flex item in that strip stretched it to zero height, which ate its own padding. It now sits at its intended 41&nbsp;px.' },
    ],
  },
  {
    version: '3.8.32-preview',
    date: 'September 5, 2026',
    entries: [
      { type: 'fixed', html: '<strong>✅ Noise rules can no longer close a ticket a person sent</strong> — a rule matched the <em>subject only</em>, so a colleague forwarding their own “Your archive mailbox is almost full” warning looked identical to the machine’s original notice and was auto-closed unread (QA: Rod Kostaschuk). Before a rule may close anything, the sender now has to look automated: a forwarded or replied subject, or a requester who also files ordinary tickets, keeps the ticket in the queue where the AI and the team can read it. Automated alerts — Synology, Veeam, Azure Backup, Site24x7 — are untouched.' },
      { type: 'improved', html: '<strong>Rules can require the sender’s address</strong> — a rule can now match on who sent it as well as what it says. The mailbox-capacity rule now fires only for Exchange itself; 12 of the 13 tickets it had ever caught were employees asking for help.' },
      { type: 'improved', html: '<strong>Settings → Noise Rules shows what the rules did</strong> — a new panel lists the last 30 days in two halves: tickets held back for review (with who sent them and why) and tickets auto-closed. Campaign rules that are supposed to swallow forwards, like a phishing simulation, opt in with one switch.' },
    ],
  },
  {
    version: '3.8.31-preview',
    date: 'September 4, 2026',
    entries: [
      { type: 'improved', html: '<strong>Tickets page header is a single slim row</strong> — the illustrated band that spent about 90&nbsp;px repeating the page name is gone. The title, the workspace and both actions (Export, New ticket) now sit on one 33&nbsp;px line, so the queue starts a full ticket row higher.' },
      { type: 'fixed', html: '<strong>The “new updates” pill</strong> — it now reads <em>↻ 12 new</em> instead of a long sentence, is taller and easier to hit, and the count is part of the text rather than a badge stuck on an icon. At three digits (“99+”) that badge used to break out of the pill and float outside it; nothing can overflow now at any count. Clicking still confirms with “Refreshing…” then “Up to date”.' },
    ],
  },
  {
    version: '3.8.30-preview',
    date: 'September 3, 2026',
    entries: [
      { type: 'fixed', html: '<strong>✅ “Ticket updated” workflows now reach their recipients</strong> — a workflow set to notify the assigned agent sent nothing (QA: TP-1221). The trigger groups edits made within a few minutes into one email, which parks the run and finishes it later; on resume the engine reloaded the copy of the event saved on the run, and that copy has names and addresses stripped out for privacy. Recipients chosen as people (assigned agent, requester, previous agent) therefore resolved to nobody and the email was skipped with “No recipient email address resolved”. The resume now reads those identities back from the ticket instead, so nothing sensitive is stored twice. This also restores the rule that keeps the person who made the edit off their own change email. Any workflow with a delay node was affected the same way.' },
    ],
  },
  {
    version: '3.8.29-preview',
    date: 'September 3, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approval page — “View ticket” opens the real ticket</strong> — the button used to prefer the public status page, which shows far less than the approval page itself. It now always opens the full ticket in Ticket Pulse (approvers have accounts and can act on it there). No public status token is minted for an approval any more.' },
      { type: 'fixed', html: '<strong>Approval page dark mode</strong> — the ticket description and the agent’s note stayed on a light panel when the page was switched to dark. The page has its own light/dark choice (approvers arrive with no session), and the e-mail-body renderer was reading the app’s theme instead of the page’s. It now follows the page, and on this surface pasted tables are re-themed dark rather than kept on a mail-client paper panel.' },
      { type: 'improved', html: '<strong>Approval page layout</strong> — the reading column is wider (the card grows 1040 → 1240 px, all of it going to the note and description), and the description preview shows more before “Show full description”, so a pasted quote table is not squeezed into a thin scrolling strip.' },
    ],
  },
  {
    version: '3.8.28-preview',
    date: 'September 2, 2026',
    entries: [
      { type: 'improved', html: '<strong>✅ Autofill reads your notes, not just the screenshot</strong> — the modal has a new “Your notes for the AI” box for anything the material doesn’t say (“make it urgent”, “he also needs a new laptop”, “Soheil will handle it”). Notes are applied on top of the paste in the same single AI call: a priority you state wins outright, requirements become description bullets, a named handler becomes the assignee. Rows the notes changed carry a “from your notes” chip and are ticked whatever the model’s confidence. If you type a short note straight into the paste box next to a screenshot, it is detected and treated as your instruction (the result panel says so) instead of being read as untrusted material — which is why “make it urgent” was ignored before.' },
      { type: 'improved', html: '<strong>Autofill priority rubric</strong> — the model now has explicit rules for Urgent / High / Medium / Low instead of guessing Medium; AI Usage shows the notes with each run.' },
    ],
  },
  {
    version: '3.8.27-preview',
    date: 'September 2, 2026',
    entries: [
      { type: 'improved', html: '<strong>Approval e-mail photos</strong> — the “requested for” and “asked by” people now show their directory photos in the e-mail. The pictures are embedded in the message itself (inline attachments), not linked, so they render with images-off policies and never depend on a public URL; people without a photo keep their initials.' },
    ],
  },
  {
    version: '3.8.26-preview',
    date: 'September 2, 2026',
    entries: [
      { type: 'improved', html: '<strong>✅ Approval e-mails redesigned</strong> — the “your decision is needed” e-mail is now a proper branded card that matches the approval page: who it is for (name, title, office) and who asked, ticket ref/subject/dates, priority/type/category/status, the agent’s note with pasted spreadsheet tables cleaned up (fixed widths and empty columns removed, borders added), a preview of the ticket description, the other approvers, one clear <em>Review and decide</em> button, and the expiry date in the footer. Subject reads “Approval needed: &lt;category&gt; for &lt;person&gt; — &lt;ticket&gt; [ref]”. The decision, changed-decision and “question from the approver” e-mails to the agent use the same layout. Built for Outlook (tables, inline styles, no images).' },
    ],
  },
  {
    version: '3.8.25-preview',
    date: 'September 2, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Approval page photos</strong> — the API now lets the public page paint the people photos across hosts (the browser was silently refusing the image because of a same-origin resource policy); the 3.8.24 URL fix alone was not enough.' },
    ],
  },
  {
    version: '3.8.24-preview',
    date: 'September 2, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Approval page</strong> — people photos now load on the public page (the photo links were app-relative and never reached the API from the public host), and the requester’s office is no longer printed twice when the directory repeats it as both department and location.' },
    ],
  },
  {
    version: '3.8.23-preview',
    date: 'September 2, 2026',
    entries: [
      { type: 'improved', html: '<strong>✅ Approval page redesigned</strong> — the page approvers land on from the email is rebuilt: a wide two-column layout with the approval category and a clear status, the ticket ref/subject/dates, <em>who</em> it is for (name, title, location, photo) and <em>who</em> asked (the agent by name and photo, not a raw address), the agent’s note with pasted tables rendered properly (borders, horizontal scroll — no more crushed columns), the full ticket description, ticket facts (priority, type, category, status), the other approvers and their state, the question-and-answer thread, and “what happens next”. Decision box: Approve, Reject (a reason is now required), Ask a question, with keyboard shortcuts; decided, cancelled, superseded and expired states are spelled out with who and when. Follows your system’s light/dark setting with a sun/moon toggle. “View ticket” opens the ticket (public status view where enabled, otherwise the app for signed-in agents).' },
      { type: 'improved', html: '<strong>Approval emails</strong> — “Note from …” now names the agent instead of showing their email address, and the public approval routes are rate-limited.' },
    ],
  },
  {
    version: '3.8.22-preview',
    date: 'September 2, 2026',
    entries: [
      { type: 'improved', html: '<strong>✨ Autofill v2 — a ticket, not a story</strong> — the extracted description is now structured like a ticket: a one-line <em>Request</em> (who needs what), factual <em>Details</em> bullets, the agreed <em>Next step</em>, and who it was discussed with — no more turn-by-turn narration. <strong>Requester auto-pick:</strong> when the named person is a known requester or a unique directory match, they are selected outright (no click), with a “matched from directory” chip; several matches open the search pre-filtered. <strong>Assignee from the conversation:</strong> if the material names who will handle it (“let me ask Soheil”), Autofill proposes that technician and Apply sets the assignment. <strong>Subcategory:</strong> the model must now pick the most specific “Top > Sub” whenever a category has subcategories (a bare category is flagged “pick a subcategory”); retired top-level categories are no longer offered. <strong>Run visibility:</strong> every Autofill run is recorded and shown on the ticket’s AI &amp; Routing tab (what was proposed, what was kept, model, duration, tokens) and under Settings → AI Usage → Autofill runs.' },
    ],
  },
  {
    version: '3.8.21-preview',
    date: 'September 2, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📨 Replies can no longer become new tickets</strong> — mail-in now decides deliberately: anything that references a ticket we know threads onto it; a reply we cannot place (a stripped ticket tag, a reply to mail we never sent) is <em>held</em> in a new “Unmatched replies” queue (Settings → Ticket Mailboxes, and a pill on the Tickets page) where you Attach it to a ticket, Create a ticket, or Discard it — instead of a duplicate silently appearing. Per-mailbox policy: hold unmatched (default), replies only, or create. Note: the duplicates QA saw on Sep 1 were created by FreshService, which also reads patickets@ — IT is removing that; Ticket Pulse had matched both replies correctly. (QA 09-01 #2, #3)' },
      { type: 'added', html: '<strong>📤 Turn a direct email into a ticket — two supported ways</strong> — (1) <em>Forward</em> a requester’s email to the workspace mailbox: the ticket is filed under the <em>original</em> sender, with their message as the description, your forwarding note as a private note and a “Forwarded by you” chip; (2) <em>Reply-all</em> to the requester with the mailbox in <em>Cc</em> (“I’m on it”): the ticket is created for the requester, your reply becomes the first agent reply (not re-sent), you are assigned, and the requester’s reply-all lands on the same ticket. Do not Bcc the mailbox — that can only be held for review. (QA 09-01 #4)' },
      { type: 'improved', html: '<strong>Mailbox send lane</strong> — sending as the workspace mailbox no longer needs the Mail.ReadWrite permission for plain sends; a missing permission is reported as exactly that (with the grant to request) on the Ticket Mailboxes page, the Test button checks read, send and threading separately, acknowledgement emails carry a proper Message-ID so replies to them thread back, and replies sent through the SendGrid fallback now quote the message being answered. “Ticket arrived” workflows can condition on how a ticket was created (app, email, API, FreshService sync, forwarded, agent Cc), “internal group members” is a recipient option, and Project Accounting’s “Ticket arrived” no longer acknowledges FreshService-born tickets.' },
      { type: 'fixed', html: '<strong>🔍 Who really changed the status</strong> — status and assignment changes that Ticket Pulse learns about from FreshService used to show as “System”. They are now attributed to the person who made them (“Closed by Dominic Bautista in FreshService”) and FreshService’s own status/assignment lines appear in the History tab. This is what was behind Accounting’s “why was #237051 closed again?” — a person closed it in FreshService. (QA 09-01 #5)' },
      { type: 'added', html: '<strong>🔁 Reopen on requester reply now works for FreshService tickets</strong> — requester replies that arrive through the FreshService sync raise the “Requester replied” event, and the “Reopen on requester reply” workflow can write the reopen back to FreshService (with retries and a visible failure if FreshService refuses); the sync will not undo a reopen while the write-back is in flight. Accounting’s reopen workflow is switched on in mock mode first. (QA 09-01 #5)' },
      { type: 'improved', html: '<strong>🧹 Activity tab: machine noise hidden by default</strong> — every activity row now says who did it (Human / API / FreshService / AI / System / Workflow); a “Hide machine activity” switch (on by default, remembered) hides sync echoes, identical repeats collapse into one line (“×86, 10:51–10:54”), and the tab loads up to 200 rows instead of 50. Three noisy writers fixed: the Open↔Spam flapping loop, mirror-conflict rows re-logged every sweep, and no-op syncs stamping “updated” on thousands of unchanged tickets. API resubmission notes are marked as system notes so they no longer trigger “Internal note added” workflows. (QA 09-01 #7, part 1)' },
      { type: 'added', html: '<strong>🔔 New workflow trigger: “Ticket updated (fields)”</strong> — fires when a ticket <em>field</em> changes (priority, category, due date, custom fields…) by a person or the API — for example a Power Apps resubmission — and never for sync, reconciliation, AI write-backs, status changes or notes. Conditions on which fields changed and who changed them (human / API / workflow / FreshService), a before→after table variable for the email, several edits within a few minutes coalesce into one message, the person who made the edit is not emailed, and “changes made in FreshService” is an explicit opt-in. Also available as a webhook event. (QA 09-01 #7, part 2)' },
    ],
  },
  {
    version: '3.8.20-preview',
    date: 'September 2, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📱 Dashboard on iPad: the first agent is no longer hidden</strong> — in Compact view on tablet-width screens the sticky column header sat on top of the first row (Andrew Fong looked like Alexey was first). Below 1100px the table is a horizontal scroller, and a sticky offset meant for the desktop header was pushing the columns bar down over the first agent. The header now sits flush inside the scroller on tablets and docks under the app header on desktop, with the 4px see-through strip closed too. (QA 09-01 #1)' },
      { type: 'improved', html: '<strong>🌙 Dark mode: FreshService ticket bodies join the theme</strong> — most FreshService emails still landed on the light panel because a single harmless colour survived (the grey “Privacy Policy” footer Outlook adds, link blues, white table backgrounds). Grey text at any lightness, white backgrounds, link colours and Office defaults are now treated as non-authorial; dark brand colours in signatures are lightened to stay readable instead of forcing a light panel. Only messages with genuinely coloured backgrounds (an AP aging table, a highlighted banner) keep the dimmed slate panel — measured on real tickets, that drops from 44% of messages to about one in ten. Light mode is unchanged. (QA 09-01 #6)' },
    ],
  },
  {
    version: '3.8.12-preview',
    date: 'September 1, 2026',
    entries: [
      { type: 'added', html: '<strong>📨 Requester replies come back into the ticket</strong> — for workspaces that connect a Microsoft 365 mailbox (Settings → Ticket Mailboxes, mode <em>Both</em>), Ticket Pulse now sends <em>every</em> requester-facing email from that mailbox — agent replies <em>and</em> the automatic workflow emails (“we received your request”, assigned, resolved) that used to leave from ticketpulse@ via SendGrid and could not be answered. Replies thread back into the ticket automatically (real Outlook/Gmail conversation threading, a per-ticket reply address, the [TP-n] subject tag, and sender matching as fallbacks), people Cc’d on a reply are added to the ticket, and “Reopen on requester reply” fires. Project Accounting: connect <em>patickets@bgcengineering.ca</em> to switch it on. (QA 08-31 #3)' },
      { type: 'added', html: '<strong>⚡ Instant mail-in</strong> — Microsoft now pushes new mail to Ticket Pulse the moment it lands (typically 2–15 seconds) instead of waiting for the next poll; polling stays on as a catch-up net. The Ticket Mailboxes page shows which lane each mailbox is on (“Instant (webhook)” or “Polling every 15s”) and when the last notification arrived. Workspaces with several mailboxes can star one as the Primary sender.' },
      { type: 'added', html: '<strong>✨ Autofill a new ticket from anything you paste</strong> — New ticket → <em>Autofill</em>: paste a Teams chat, a forwarded email, a form, or drop screenshots, and the AI proposes the subject, description, requester, category, priority and type — each with a confidence chip and a checkbox, so you accept only what you agree with. Nothing is created until you press Create ticket; fields you already typed are never overwritten; screenshots can be blurred/cropped before they are sent. The pasted material is kept under the description as “Source material” and screenshots become attachments. (QA 08-31 #2)' },
      { type: 'added', html: '<strong>🔁 Power Apps resubmissions update the existing ticket</strong> — the public API (<code>POST /api/v1/tickets</code>) accepts an <code>externalRef</code>: submit the same record again and the existing ticket is updated in place (fields replaced, the new description appended as a dated revision, custom fields merged, a before/after note added to the timeline; a Resolved ticket reopens, a Closed one gets a new linked ticket) instead of a duplicate being created. Project Accounting works without any Power App change: the workspace is keyed on the <code>power_app_record_id</code> it already sends, and 96 existing tickets were back-filled. Settings → Ticket Ops → API resubmissions holds the switch. (QA 08-31 #4)' },
      { type: 'improved', html: '<strong>Legacy inbox polling retired</strong> — the old “Email Monitoring” poller in Assignment settings (never enabled in production) is switched off; Ticket Mailboxes is the single mail-in path. AI Providers settings now list every AI operation, including the new Autofill Intake.' },
    ],
  },
  {
    version: '3.8.11-preview',
    date: 'September 1, 2026',
    entries: [
      { type: 'improved', html: '<strong>🌙 Dark mode: email bodies no longer glare</strong> — ticket descriptions and conversation entries used to sit in a pure-white “paper” well in dark mode. Now plain and lightly-formatted email (the large majority) renders directly on the dark card in light text, including Outlook-style quoted history. Only messages whose HTML carries its own colours — branded signatures, coloured tables, newsletters — keep a light panel, and it is a dimmed slate rather than white, the same convention Outlook and Gmail use in their dark themes. Also fixed: the reply composer’s body text was tinted blue in dark mode (a link-colour rule had leaked onto the whole editor). Word/Excel attachment previews intentionally stay on a white page. (QA 08-31 #5)' },
    ],
  },
  {
    version: '3.8.10-preview',
    date: 'September 1, 2026',
    entries: [
      { type: 'added', html: '<strong>🛡️ “Never noise” rules</strong> — Settings → Noise Rules gains a rule mode. A <em>Never noise</em> rule is a hard veto: any ticket matching it (subject, description or category) can never be auto-dismissed as noise, no matter what the AI decides — the run is held for manual review with a visible “Noise veto” step. IT ships with one for physical packages, the shipping room and couriers (FedEx/UPS/Purolator/DHL). (QA 08-31 #1)' },
      { type: 'fixed', html: '<strong>🔁 Re-run any finished run</strong> — the Re-run button now appears on every completed run, including <em>Noise Dismissed</em> ones (it used to exist only on pending-review runs, so a dismissed run could not be re-run at all). The confirm dialog states plainly that a <em>new</em> run is created with the <em>current</em> published prompt and the old run is kept. The live pipeline view now says “Viewing completed run … the pipeline has not run again” instead of looking like a fresh analysis, and the run page shows a banner when the run used an older prompt version than the one now published. (QA 08-31 #1)' },
      { type: 'fixed', html: '<strong>🧠 The AI no longer treats its own past dismissals as admin precedent</strong> — the decision-history lookup used to hand the model every earlier run on a similar subject as “admin decision notes”, including runs the pipeline itself had auto-dismissed. That fed each dismissal into the next one. History is now split into human <em>admin decisions</em> (binding precedent) and <em>automated outcomes</em> (non-binding, never sufficient on their own to call a ticket noise).' },
      { type: 'fixed', html: '<strong>Prompt and noise-flag safety</strong> — the automatic prompt-template upgrader can no longer replace a customised workspace prompt with the stock default (it now only refreshes untouched scaffolding and records an audit version). FreshService sync no longer flips a ticket’s noise verdict once a pipeline run has decided it.' },
    ],
  },
  {
    version: '3.8.04-preview',
    date: 'August 31, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔧 Assignment Review run pages crashed</strong> — opening a full run (“Something went wrong” on /assignments/history/…) hit a one-line regression from the dark-mode sweep: a DOM call that styles links in the ticket description was handed two classes in one string, which the browser rejects. Fixed; the run view loads again.' },
    ],
  },
  {
    version: '3.8.03-preview',
    date: 'August 31, 2026',
    entries: [
      { type: 'improved', html: '<strong>🌙 Dark mode, the rest of the app</strong> — Tickets (queue, board, peek, ticket page, composer, create form), Dashboard, Settings, Notifications, Approvals, Analytics charts, the Agent Map (dark tiles), and modals now follow your theme. Email bodies in ticket threads stay in a white reading well on purpose — the mail-client convention — so senders’ own colours never invert. Login and public ticket pages remain light by design. (QA 08-27 #5)' },
    ],
  },
  {
    version: '3.8.02-preview',
    date: 'August 30, 2026',
    entries: [
      { type: 'new', html: '<strong>🌙 Dark mode — Early access</strong> — choose Light, Dark or System from your account menu (desktop) or the More sheet (phone); System follows your OS live. Your choice is remembered on this device (no flash on reload) and seeds your other devices. Converted this release: the app frame — top bar, navigation rail, phone tab bar, command palette, health banners, loading screens — plus page backgrounds and panels. Tickets, Dashboard content, Settings content, Analytics charts, maps and modals keep their light styling for now (still readable) and convert next release. Login and public ticket pages stay light by design. (QA 08-27 #5)' },
    ],
  },
  {
    version: '3.8.01-preview',
    date: 'August 30, 2026',
    entries: [
      { type: 'new', html: '<strong>✏️ Edit ticket — requester, subject, description</strong> — an Edit button in the ticket header (like FreshService’s) opens a dialog to change the requester (typeahead), subject, and rich-text description. Works on Ticket-Pulse-born tickets directly and on FreshService-born tickets through the usual “FreshService owns this” confirm + write-back. The inline pencils stay; the description editor now keeps formatting. (QA 08-27 #1)' },
      { type: 'improved', html: '<strong>🔗 Merge is always visible — and says why when it can’t</strong> — the button no longer vanishes: on FreshService-born or closed tickets it’s disabled with the reason (FreshService owns that ticket’s conversation / reopen first). The merge dialog now lists resolved/closed duplicates too, so they can be folded in. (QA 08-27 #7)' },
      { type: 'fixed', html: '<strong>📋 Board: dragging Closed → Pending works</strong> — the reopen always worked on the server; the board was silently swallowing failures and, on success, refetching with your “closed” filter so the reopened card vanished. Failures now show a red toast with the real reason, a reopened card stays visible (the filter widens), and FreshService-born reopens correctly clear the resolved timestamps. (QA 08-27 #6)' },
    ],
  },
  {
    version: '3.8.00-preview',
    date: 'August 30, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔍 The “duplicate reply” on FreshService tickets, solved</strong> — the requester only ever received ONE email; the ticket thread was showing the same FreshService conversation twice because our live write and the later sync stamped it under two different ids, and the sync copy carried the FreshService API user’s name (“Ticket Pulse”). Ids are unified, your name stays on the entry when the sync catches up, and replies are idempotent (a network retry can never post twice). Existing duplicates in prod are being cleaned up. (QA 08-28 #1)' },
      { type: 'improved', html: '<strong>👤 Replies now come from YOU</strong> — emails Ticket Pulse sends on your behalf show your name as the sender (“Susan Xu <ticketpulse@…>”), matching FreshService, with the reply address unchanged. Per-workspace switch on the Sender identity card, on by default. (QA 08-28 #2)' },
      { type: 'new', html: '<strong>✏️ Edit the reply subject</strong> — a collapsible Subject row in the reply composer, prefilled with the default; the ticket reference is kept automatically so threading never breaks. On FreshService-born tickets the subject is composed by FreshService (their reply API has no subject field) — the composer says so. (QA 08-27 #8)' },
      { type: 'new', html: '<strong>🗂️ Priority and State columns</strong> — Columns → Priority (dot + label, inline-editable on Ticket-Pulse-born tickets, sorts Urgent-first) and Columns → State (FreshService-style “who acts next”: Requester replied › Response due › New; resolved/paused show “—”, as do older FreshService tickets whose first-response history is incomplete — the tooltip explains). CSV export: the old “State” is now “SLA State” and a new “State” column is appended. (QA 08-27 #2, #3)' },
      { type: 'improved', html: '<strong>📏 Queue rows easier to tell apart</strong> — row dividers now use the design token (measured 1.10 → 1.34 : 1 against white) with a firmer hover tint; no zebra striping — it tested invisible and fought the selection highlight. (QA 08-27 #4)' },
    ],
  },
  {
    version: '3.7.03-preview',
    date: 'August 27, 2026',
    entries: [
      { type: 'new', html: '<strong>👥 Additional requesters (“Also for”)</strong> — a ticket can now be for more than one person: add them in the new “Also for (additional requesters)” block when creating a ticket, or on the ticket page’s requester card any time later. Every reply to the requester reaches them too (the composer pre-fills them and the server guarantees it), and they’re mirrored to FreshService as CCs. (QA 08-26 #3)' },
      { type: 'new', html: '<strong>🔔 “Also notify additional requesters” switch</strong> — Settings → Ticket Ops: when on, created/status-change/resolved emails copy the additional requesters as well (off by default; satisfaction surveys stay requester-only). Public API v1 accepts <code>ccEmails</code> on PATCH and returns it on tickets.' },
    ],
  },
  {
    version: '3.7.02-preview',
    date: 'August 27, 2026',
    entries: [
      { type: 'improved', html: '<strong>🛡️ Roles now mean what the names say</strong> — Viewers and Reviewers see <strong>Tickets and Approvals only</strong> (plus their personal pages). Viewers still <em>see</em> AI assignment suggestions but cannot approve them; Reviewers approve or dismiss AI suggestions and manage approval categories from a new <strong>Approvals → Categories</strong> tab. Everything else — Dashboard, Technician detail, Timeline, Analytics, Agent Maps, Assignment Review, Mail Workflows, Settings — is admin-only, enforced on the server as well as in the UI. Old bookmarks land on Tickets with a one-time notice; sign-in lands viewers/reviewers on Tickets and admins on the Dashboard. Technicians without app access are unchanged; live updates keep flowing for everyone. (QA 08-24 #3)' },
      { type: 'improved', html: '<strong>📍 Where approval categories moved</strong> — reviewers manage them at Approvals → Categories; admins also keep Settings → Approval Categories. Members → App access descriptions now spell out exactly what each role can do.' },
    ],
  },
  {
    version: '3.7.01-preview',
    date: 'August 27, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔍 “Compare this version with live” no longer freezes</strong> — the prompt diff now runs on the same editor engine as the workflow editor: side-by-side or inline, unchanged regions collapsed, the compare side editable, Apply-to-editor kept. A rewritten draft that used to lock the page now diffs in well under a second; truly huge pairs show a raw side-by-side with a “Compute anyway” option, and a version that fails to load says so instead of painting everything red. (QA 08-25 #1)' },
      { type: 'improved', html: '<strong>📝 Create-form templates you can edit</strong> — a pencil on every template opens it prefilled; the form has a labeled Subject plus Type, Category and Subcategory pickers, and rows show the subject with type/category/priority chips so a mis-saved template is obvious. Duplicate names get a clear error. Note: with “Classify & assess with AI” on, Type/Category/Priority are advisory — AI sets them at create. (QA 08-26 #2)' },
    ],
  },
  {
    version: '3.7.00-preview',
    date: 'August 27, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📧 Reply CCs (and attachments) actually send now</strong> — on Ticket-Pulse-born tickets the Cc list reached every step except the final email call, so the thread showed “Cc: you” while nothing went out. Cc recipients and reply attachments now ride the outbound email (and are recorded in the delivery audit), with the requester never duplicated across To/Cc. (QA 08-26 #1)' },
      { type: 'fixed', html: '<strong>📅 Holidays: right dates, and 2026 exists</strong> — the Holidays list rendered every date one day early for anyone west of UTC (that’s the “Labour Day 8/31”), and only 2025 had ever been loaded. “Load Canadian” now loads this year + next with correct floating dates (Labour Day Sept 7, 2026; Good Friday Apr 3; Thanksgiving Oct 12…), reports what it added, and a yearly auto-load keeps future years filled — which matters because calendar-aware SLAs read this table. The dashboard now trusts the holiday feed over its old built-in list. (QA 08-25 #3)' },
      { type: 'fixed', html: '<strong>🗺️ Agent Maps: no more phantom Saskatchewan</strong> — unknown or unset locations used to be pinned at the map’s Canada-centre default (that’s where Victor landed). The office table now includes Santiago and other non-Canadian offices, “Santiago, Chile”-style entries resolve, exact <code>lat,lng</code> pins are accepted, and anyone still unplaced goes to a clearly labeled sidebar tray with an Edit-location button and a save-time warning. (QA 08-24 #1)' },
      { type: 'improved', html: '<strong>🕒 Created column shows the time</strong> — “Aug 17, 9:14 AM” with a relative age that keeps counting (“1w ago”) instead of repeating the date after a week. (QA 08-24 #2)' },
      { type: 'improved', html: '<strong>📊 “Source unavailable” explained — and split</strong> — the grey band in Assignment Source by Agent now has an ℹ️, a tooltip note, and glossary entry: these are tickets that have an owner but no recorded assigner. It’s now two bands: “Assigned at creation / workflow” (FreshService set the owner when the ticket was created — nothing to attribute) vs a true “Source unavailable” (history never synced). Unattributed volume, never a person metric. (QA 08-25 #2)' },
    ],
  },
  {
    version: '3.6.03-preview',
    date: 'August 24, 2026',
    entries: [
      { type: 'new', html: '<strong>🎯 Pick your six quick-filter cards</strong> — admins choose which six cards top the Tickets page per workspace, from a pool including new <em>Tickets this week / this month / this year</em> (cut on your workspace’s clock) plus Unassigned, Deleted, and Noise. Configure in Settings → Ticket Ops (or hover the card row for a shortcut gear); the filter rail gains a matching “This year” preset. (QA 08-21 #4)' },
      { type: 'new', html: '<strong>📝 Admin-editable new-ticket form</strong> — shape the Ticket Pulse composer per workspace like FreshService’s field editor: hide, require, and reorder built-in fields; set default priority, type, <em>email source</em>, and <em>group</em> (visibly preselected); make custom fields required-on-create (binds the API too) with prefilled defaults. Settings → Ticket Ops → New-ticket form, right above Custom fields. FreshService’s own forms are untouched. (QA 08-21 #3)' },
    ],
  },
  {
    version: '3.6.02-preview',
    date: 'August 23, 2026',
    entries: [
      { type: 'new', html: '<strong>↔️ Resizable queue columns</strong> — drag the divider on any column header to give Subject (or anything else) more room, just like a spreadsheet. Widths are per layout, per user, and sync across browsers; arrow keys nudge for accessibility, double-click resets one column, and “Reset widths” in the Columns menu clears them all. If your pinned widths outgrow the card, the list scrolls horizontally instead of crushing columns. (QA 08-21: resizable columns)' },
      { type: 'new', html: '<strong>🔀 “Collapse duplicate bursts” is now a per-workspace switch</strong> — Settings → AI & Routing → Assignment Behavior. When off, same-subject tickets from the same requester are no longer auto-linked and auto-resolved as duplicates — built for Project Accounting, whose legitimate Power App requests share subjects and differ only in the body. Default stays on everywhere else. (QA 08-21 #6)' },
    ],
  },
  {
    version: '3.6.01-preview',
    date: 'August 23, 2026',
    entries: [
      { type: 'new', html: '<strong>🗂️ Choose your own queue columns</strong> — a new “Columns” button on the tickets list lets you show, hide, and drag-reorder columns — including new <em>Created date</em>, <em>Source</em>, <em>Department</em>, and <em>Group</em> columns (Source and Department sort too). Subject and Requester always stay. Your layout is saved per user per workspace, so it follows you across browsers and devices. Tablet/mobile keep their tuned compact layouts; Board view is unaffected. (QA 08-21: pick columns like FreshService)' },
    ],
  },
  {
    version: '3.6.00-preview',
    date: 'August 23, 2026',
    entries: [
      { type: 'new', html: '<strong>🔑 Grant app access right from Members</strong> — the Members panel now shows an “App access” column: pick No access / Viewer / Reviewer / Admin per person and it applies on their next page load — no re-login needed. Workspace admins can grant up to Reviewer (Admin stays global-admin-only), so Marcus can get the same access as Adrian in two clicks. Under the hood the access routes were security-hardened: target-workspace binding, role validation, admin ceiling, and audit logging. (QA 08-19 #1)' },
      { type: 'improved', html: '<strong>🤖 AI suggestions visible to everyone</strong> — the “Suggested · NN%” chip now shows for all workspace members (queue rows, peek drawer, mobile) — read-only with a “waiting on a reviewer’s approval” hint. Approving or dismissing stays with reviewers and admins, exactly as before. Alvina sees what Susan sees now. (QA 08-19 #2)' },
      { type: 'fixed', html: '<strong>🟢 The pill stopped lying on Approvals</strong> — the Live/Auto-refresh/Offline pill now reports the tab’s real shared connection on every page. The Approvals page showed “Offline” while its live feed was working fine — it was reading a deliberately-idle per-page subscription. Reconnect now works from any page too. (QA 08-19 #3)' },
    ],
  },
  {
    version: '3.5.06-preview',
    date: 'August 19, 2026',
    entries: [
      { type: 'fixed', html: '<strong>⚡ Applying an AI suggestion updates the queue instantly</strong> — approving or picking a technician in the AI recommendation popup now shows your choice on the ticket row the moment you hit Apply, instead of the row sitting on “Assign” for a minute or two until the next sync. Behind the scenes the FreshService write-back also announces itself live to every open page, so the ticket detail and peek panel converge within seconds — and if FreshService rejects the assignment, the row snaps back to the truth. (QA 08-19, #238146)' },
    ],
  },
  {
    version: '3.5.05-preview',
    date: 'August 19, 2026',
    entries: [
      { type: 'added', html: '<strong>🧠 Competency learning is now visible and controllable</strong> — competencies the system auto-creates from assignment feedback are marked with an <b>amber dot</b> in the competency matrix (tooltip explains no human set them), and a new toggle under Assignment → Settings → Assignment Behavior (“Learn Competencies From Assignments”) lets a workspace turn the learner off entirely — built for setups where non-team members temporarily handle tickets, so a single reassignment can’t quietly add them to the auto-assign pool.' },
    ],
  },
  {
    version: '3.5.04-preview',
    date: 'August 19, 2026',
    entries: [
      { type: 'new', html: '<strong>📅 SLA clocks that respect weekends & holidays</strong> — turn on “Calendar-aware SLAs” in Settings → Ticket Ops and due dates count business hours only: a ticket created Friday afternoon is due Monday, not Sunday. It uses your Settings → Business Hours & Holidays calendar per workspace, each priority can be pinned to 24/7 (keep Urgent always-on), and SLA chips show a “business-hours clock” hint. The clock already paused on Pending — now weekends and holidays pause it too. Off by default; flip it per workspace when ready. (QA 08-17 #9)' },
      { type: 'improved', html: '<strong>🧰 Safe rollout for existing tickets</strong> — an admin backfill recomputes open SLA-stamped due dates under the new calendar (manual due dates and closed tickets untouched) and pre-arms breach-notification bookkeeping so the switch never triggers an alert burst.' },
    ],
  },
  {
    version: '3.5.03-preview',
    date: 'August 19, 2026',
    entries: [
      { type: 'new', html: '<strong>🏗️ Project Accounting joins the modern category system</strong> — the workspace’s existing Project Setup / Proposal Setup taxonomy (with Quebec/Chile region subcategories) is now fully visible in Analytics: the “legacy category values” banner is gone, the category map is populated, and it turns out all 69 tickets were already categorized — the old mode was simply hiding it. A “General / Other” catch-all was added. (QA 08-17 #6)' },
      { type: 'new', html: '<strong>🤖 AI auto-categorization for Project Accounting</strong> — new tickets are now categorized automatically by AI using a purpose-written Project Accounting prompt (Project Setup vs Proposal Setup selection guidance, conservative when unsure). Full self-serve setup guide for the QA team at docs/PA_AUTO_CATEGORIZE_SETUP.md — including where the toggle lives and how to review AI picks. FreshService write-back stays off for this workspace by design. (QA 08-18 #2)' },
      { type: 'improved', html: '<strong>🔧 Category system feature flags untangled</strong> — “canonical analytics categories” and “FreshService taxonomy sync” are now separate per-workspace switches, so a workspace can get modern categories without inheriting FreshService write-back machinery. Project Accounting keeps the Reclassify tools without the FS sync toolbar.' },
    ],
  },
  {
    version: '3.5.02-preview',
    date: 'August 19, 2026',
    entries: [
      { type: 'new', html: '<strong>✉️ Emails that say who they’re from</strong> — outbound Ticket Pulse emails now carry a proper display name: “Ticket Pulse” by default, with per-workspace overrides like “Ticket Pulse IT” or “Ticket Pulse Accounting”. Set the global name in Settings → Notifications and the per-workspace one in Mail Workflows → Email Branding → Sender identity — with a live inbox-style preview of exactly how it lands.' },
      { type: 'new', html: '<strong>💡 Every analytics number explains itself</strong> — hover (or keyboard-focus) any stat across all Analytics tabs and a tooltip tells you exactly what the number means, how it’s computed, and its caveats — 61 metric definitions written from the actual calculations. Survey-based metrics always disclose their sample size; team metrics stay framed as balance signals. Works in every workspace. (QA 08-17 #5)' },
    ],
  },
  {
    version: '3.5.01-preview',
    date: 'August 19, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📧 Decision emails now ALWAYS arrive</strong> — the requester gets an email on every approval decision, including when you decide your own request (the body says “you approved your own request” — that self-decision case was why QA’s test saw nothing). Admin-decided-on-your-behalf cases email correctly too, and “Change to rejected” sends the update. (QA 08-17 #2)' },
      { type: 'fixed', html: '<strong>📋 Pasted Excel tables keep their borders — everywhere</strong> — real Excel pastes carry their borders in hidden style classes that were being stripped; the composer now folds those styles in, tags pasted tables, and the sent/rendered note shows proper cell borders (the previous fix only looked right inside the editor). Word/Outlook table pastes benefit too. (QA 08-17 #1)' },
      { type: 'improved', html: '<strong>🔐 Approval Categories fully works for reviewers</strong> — the member picker and directory search now run at reviewer tier (no more red “Admin access required” wall with an empty “No one matches” list); if access is genuinely limited you get a clear amber note with a lock icon instead of a dead end, and you can always add an approval manager by typing their email directly. (QA 08-17 #7)' },
      { type: 'improved', html: '<strong>🏷️ Custom emails accept lists now</strong> — the workflow “Custom emails” recipient field is a chips input: type commas or semicolons, paste a whole list, remove with backspace or × — up to 25 addresses. (QA 08-18 #1)' },
    ],
  },
  {
    version: '3.5.00-preview',
    date: 'August 19, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🚨 The “sync is stale” email storm, ended</strong> — those all-day alert emails were false alarms: your FreshService data was syncing fine the whole time. The health monitor was clocking “time since the last COMPLETED sync” while long (healthy) sync cycles were still running. It now counts an in-flight sync as alive, tracks true data freshness from ticket ingest timestamps, requires 15 minutes of confirmed staleness before emailing (once per incident), and the sync watchdog no longer interrupts long-but-healthy cycles. Alerts re-enabled with the new logic.' },
      { type: 'fixed', html: '<strong>📊 Accounting’s Team Balance charts, un-garbled</strong> — the washed-out bars, phantom 0–400 color legend, and name-pile-up were a chart-engine instance-reuse bug (the Categories treemap was being morphed into the Team bar charts on tab switch). Tabs now remount cleanly, big rosters scroll instead of squishing, and the charts default to alphabetical order — team-safe, no leaderboard framing. (QA 08-17 #4)' },
      { type: 'improved', html: '<strong>🩺 Sync freshness that answers back</strong> — the Settings card now shows a live “Syncing now · started Xm ago” chip, a “Data fresh Xm ago” column, a “Checked at” stamp that visibly updates on refresh, and auto-refreshes every minute. The stale banner knows when a sync is already running (and stops advising a “Sync now” that’s disabled), and banner links into Settings now navigate correctly even when you’re already on the Settings page. (QA 08-17 #3)' },
    ],
  },
  {
    version: '3.4.06-preview',
    date: 'August 15, 2026',
    entries: [
      { type: 'improved', html: '<strong>🌐 First-party API domain</strong> — the app now talks to <code>api.ticketpulse.bgcsaas.com</code> instead of a cross-site Azure host. Because the API and the app share the same parent domain, session cookies are first-party: browsers with third-party-cookie blocking (strict Edge/Chrome policies, some privacy extensions) can no longer break sign-in or new-tab sessions. The old host stays valid indefinitely — FreshService webhooks and Power Automate flows need no changes.' },
      { type: 'improved', html: '<strong>🍪 Tighter cookie policy</strong> — with cookies now first-party, the session cookie is being moved from SameSite=None to Lax (ops-flippable, no redeploy), reducing CSRF surface and playing nicer with corporate browser policies.' },
    ],
  },
  {
    version: '3.4.05-preview',
    date: 'August 15, 2026',
    entries: [
      { type: 'new', html: '<strong>🩺 Sync health monitoring</strong> — the app now watches its own sync scheduler: a new Settings → Notifications “Sync freshness” card shows per-workspace last-sync age vs its expected cadence, admins get a dismissible banner the moment any workspace goes stale (3× its interval), and one alert email goes out per incident — the “silently frozen dashboard” class can never hide again. (QA 08-11 insurance)' },
      { type: 'improved', html: '<strong>🛡️ Hardened live connections</strong> — the server now caps streams at 8 per user (a 9th tab is told politely instead of silently degrading everyone), reaps half-dead connections, and re-checks credentials on long-lived streams every 15 minutes (sign out actually disconnects your streams now — the client refreshes its token and reconnects seamlessly).' },
      { type: 'new', html: '<strong>📈 Realtime health telemetry + support playbook</strong> — sampled client reports of transport downgrades and offline events roll up into a “Realtime health” admin card (who’s affected, framed for support triage), and docs/REALTIME_SUPPORT_PLAYBOOK.md gives IT the full pill/diagnostics triage guide including the corporate-proxy (Zscaler) bypass request template.' },
    ],
  },
  {
    version: '3.4.04-preview',
    date: 'August 15, 2026',
    entries: [
      { type: 'new', html: '<strong>✍️ Per-user email signatures</strong> — set your signature once (paste it straight from Outlook — tables, colors, and logos survive) and every reply email you send gets it appended automatically, on both FreshService-born and Ticket-Pulse-born tickets. The ticket thread itself stays clean — the signature lives only in the outbound email. Find yours under the account menu → Notifications → My signature, with an enable/disable toggle and live preview. (QA 08-14 #1)' },
      { type: 'new', html: '<strong>👥 Admin signature management</strong> — Settings → Signatures lists every workspace member with their signature status: edit anyone’s inline, toggle per person, or mass-apply a branded template to selected members with {{name}}, {{title}}, and {{email}} filled from their directory profile — with a mandatory preview before anything is written.' },
      { type: 'improved', html: '<strong>📝 Composer signature strip</strong> — when you have a signature enabled, the reply composer shows a collapsed “signature will be appended” strip with an expandable preview — it never pollutes the editing area or your drafts, so no double-signatures ever.' },
    ],
  },
  {
    version: '3.4.03-preview',
    date: 'August 15, 2026',
    entries: [
      { type: 'new', html: '<strong>📋 Paste Excel tables straight into replies</strong> — copy a range from Excel and paste it into the reply/note composer: it arrives as a real table with borders, header shading, merged cells, and cell colors — and it sends, stores, and renders that way in the conversation thread. Works in replies, notes, forwards, approval descriptions, and new-ticket descriptions. (QA 08-14 #2)' },
      { type: 'improved', html: '<strong>✍️ Outlook signatures paste clean</strong> — pasting your Outlook/Word signature no longer collapses to mangled plain text: Microsoft Office’s hidden markup is scrubbed automatically while the layout, colors, and logo cell structure survive. (QA 08-14 #1 stop-gap — full per-user signatures land next release)' },
      { type: 'fixed', html: '<strong>🔒 Server-side reply sanitizing</strong> — reply, note, and note-edit bodies are now sanitized on the server with the same battle-tested email allowlist (scripts and event handlers stripped, tables kept), closing a gap where raw API posts bypassed the composer’s cleaning.' },
    ],
  },
  {
    version: '3.4.02-preview',
    date: 'August 15, 2026',
    entries: [
      { type: 'new', html: '<strong>📧 Approval decision emails</strong> — the agent who requested an approval now gets an email the moment it’s approved or rejected (verdict, approver’s note, and a link back to the ticket). Never emails you about your own decision, and workflows gain a new “Approval requester” recipient option for custom copy on approval events. (QA 08-11 #5)' },
      { type: 'improved', html: '<strong>🛡️ Approvals clearly marked Ticket-Pulse-only</strong> — the Approvals tab, the Approvals inbox, and the request dialog now all state up front that approvals live inside Ticket Pulse and are never synced to FreshService — no more guessing where that workflow lives. (QA 08-11 #4)' },
      { type: 'improved', html: '<strong>🕒 Exact timestamps everywhere it matters</strong> — activity history, approval timelines, the approvals inbox, AI triage, scheduled tickets, backups, and evidence tables now show “Aug 15, 1:56 PM · 2h ago” instead of a bare “2 hours ago”. Dense queue rows stay compact with the exact time in the hover tooltip. (QA 08-14 #3)' },
    ],
  },
  {
    version: '3.4.01-preview',
    date: 'August 15, 2026',
    entries: [
      { type: 'new', html: '<strong>🛜 Realtime transport ladder</strong> — the live feed now climbs down gracefully instead of dying: full live stream first, and if a corporate proxy or firewall blocks streaming, the app automatically falls back to long-polling (data keeps flowing, pill turns amber “Auto-refresh”), then short-polling, then an honest red “Offline — Reconnect”. It quietly re-probes and promotes itself back to “Live” when the network allows. One shared connection per tab replaces the old 2–4 parallel streams. (QA 08-11: Zscaler-class networks)' },
      { type: 'improved', html: '<strong>🔗 Smarter, resumable stream</strong> — the connection now authenticates with a proper header (no more token in the URL), requires a server “hello” within 5 seconds (a silently-buffered stream is detected instantly instead of looking “connected”), and resumes from where it left off after a blip — missed events replay from a server-side buffer instead of forcing a full reload. Laptop wake-from-sleep is detected and triggers a fresh token + resync automatically.' },
      { type: 'improved', html: '<strong>🩺 Self-diagnosing status pill</strong> — the header pill now speaks three states (Live / Auto-refresh / Offline) and its popover shows transport, last-event age, reconnect count, and the exact workspace channel — a support screenshot now tells the whole story.' },
    ],
  },
  {
    version: '3.4.00-preview',
    date: 'August 15, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔐 The sign-out epidemic, solved at the root</strong> — the recurring “signed out 3-5×/day”, eternal “Connecting”, and mid-drag “page refreshes” traced to one bug: no-access responses were mislabeled as login failures, driving the app to sign users out with valid credentials. Access denials are now proper 403s that never trigger sign-out, new tabs bootstrap credentials from the session automatically, and agents (like Adrian & Marcus) get the live-feed and lookup access the queue needs. (QA 08-11/08-12)' },
      { type: 'fixed', html: '<strong>📡 Realtime that tells the truth</strong> — heartbeats are workspace-scoped and self-verifying (the “Live but frozen for hours” zombie is impossible now: a wrong-channel stream detects itself and reconnects), the connection state machine can no longer loop in “Connecting” through flaky proxies (honest “Offline — Reconnect” with a working retry), switching workspaces re-keys the stream deterministically, and “Sync now” gives real feedback (started / already running / admins-only) instead of silence. “Last updated” is now “Data refreshed” and means it. (QA 08-11)' },
      { type: 'improved', html: '<strong>⚙️ Settings that fit your role</strong> — reviewers land on a section they can actually use (no more blank page), users without settings see a friendly note instead of nothing, and the Settings entry hides for roles the router would bounce anyway. Adrian’s approval-categories access is granted and working. (QA 08-11)' },
    ],
  },
  {
    version: '3.3.03-preview',
    date: 'August 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>📱 Mobile dashboard, rebalanced</strong> — agent cards on phones now use the Simple-mode language: the oversized stat tiles are replaced by a calm “N open now · N new today” band and a compact one-row stat strip (small icons, muted zeros, CSAT shows its response count inline), with proper tap targets and the rejection count tappable for drill-down. Four design iterations, verified at real phone sizes in both Simple and Detailed styles; the desktop Cards view is pixel-identical.' },
    ],
  },
  {
    version: '3.3.02-preview',
    date: 'August 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📝 Your HTML templates stay exactly as written</strong> — “Apply to workflow” no longer resets formatting: advanced HTML (tables, colors, styles) is protected from the rich editor’s round-trip and survives byte-identical; the Rich tab shows a clear “edit in code editor” notice for such templates. (QA 08-07)' },
      { type: 'fixed', html: '<strong>👥 Internal groups show up on tickets</strong> — the ticket panel’s Group dropdown now displays and selects internal groups (your Project Accounting default was applying all along — it just couldn’t be seen); the peek shows it too, and the API returns internalGroup with full docs including a worked “assign to Project Accounting” example. (QA 08-07)' },
      { type: 'new', html: '<strong>🌎 Location → subcategory automation</strong> — workflows can now set a subcategory on its own (using the ticket’s current category), and a new installable “Location → subcategory router” template maps client_location to Quebec / Chile / Other automatically. The AI triage can also see custom fields as classification evidence now. (QA 08-07)' },
      { type: 'improved', html: '<strong>✅ Reviewers can manage approval categories</strong> — no longer admin-only. (QA 08-07)' },
      { type: 'new', html: '<strong>🔋 Analytics → Capacity</strong> — a new team-safe tab: assigned tickets over time (weekly/monthly), distribution with balance score, completion rates, and leave-adjusted capacity (assigned per available day) — alphabetical by design, with coaching detail behind an opt-in toggle. (QA 08-07)' },
    ],
  },
  {
    version: '3.3.01-preview',
    date: 'August 8, 2026',
    entries: [
      { type: 'new', html: '<strong>👤 Requesters everywhere in the queue</strong> — a sortable Requester column in Compact & Roomy (desktop widths; tablets keep it in the meta line), and board cards now show the requester. (QA 08-07)' },
      { type: 'new', html: '<strong>🖱️ Right-click & new-tab everywhere</strong> — subjects, ticket refs, and board cards are real links now: right-click → open in new tab, Ctrl/Cmd-click, middle-click all work natively while plain clicks keep the peek/preview behavior. (QA 08-07)' },
      { type: 'improved', html: '<strong>📋 Bigger board</strong> — 50 tickets per page (up from 25) and taller columns that use the full screen, so second-page tickets stop hiding. Also fixed: opening/closing the peek no longer blanks the queue rows — refreshes are now visually silent. (QA 08-07)' },
      { type: 'new', html: '<strong>✏️ Edit internal notes</strong> — authors and admins can edit internal notes inline (rich text, Ctrl+Enter to save); notes show an “edited” chip with who/when, prior versions are kept in history, and edits sync to the FreshService copy. (QA 08-07)' },
      { type: 'fixed', html: '<strong>🔕 Quieter FreshService notes</strong> — notes we post to FreshService now carry a clear “[Ticket Pulse note]” marker and an empty notify list, and the docs include the one-line FreshService rule to stop Service-bot emailing on every internal note. (QA 08-07)' },
    ],
  },
  {
    version: '3.3.00-preview',
    date: 'August 8, 2026',
    entries: [
      { type: 'new', html: '<strong>⚡ Instant FreshService sync + live queue</strong> — status changes now flow in seconds, not an hour: the FreshService webhook lane fully syncs tickets on update events, every sync broadcasts live so queue rows, the ticket page, and the peek update in place without a refresh (verified ~3s end-to-end), opening a ticket always pulls FreshService truth (closes/reopens included), the fast 60-second refresh lane runs for every workspace and no longer starves assigned tickets, and stuck syncs recover in 10 minutes instead of 30. (QA 08-07 — the “Reza’s close took an hour” overhaul)' },
      { type: 'fixed', html: '<strong>🔑 Stay signed in for 7 days</strong> — sessions now slide (activity extends them) and last 7 days across all three auth layers, ending the 2-3×/day sign-outs. (QA 08-07)' },
      { type: 'fixed', html: '<strong>📡 No more eternal “Connecting”</strong> — the live connection refreshes its credentials before reconnecting, and after repeated failures it honestly shows “Offline — Reconnect” with a working retry. Navigating between pages no longer resets the connection. (QA 08-07)' },
      { type: 'fixed', html: '<strong>🛡️ Crash-proofing</strong> — the app now catches rendering errors with a friendly “Something went wrong” card instead of a white screen, and a board-drag edge case that could crash mid-refresh is fixed. (QA 08-07 — Adrian’s “page refreshes”)' },
    ],
  },
  {
    version: '3.2.04-preview',
    date: 'August 7, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔬 Workflows can’t silently do nothing anymore</strong> — Susan’s field-card mystery solved: her workflow was running in observe-only (mock) mode. Enabled mock workflows now wear a loud “Observe-only” chip, enabling one prompts “turn off mock mode too?”, mock runs are badged, and the Routing tab no longer sneaks a never-matching demo rule onto saved workflows (workflows also now record why they were last skipped). (QA 08-06)' },
      { type: 'fixed', html: '<strong>✉️ Workflow emails keep their styling & real variables</strong> — heading colors and table styles survive sending; new {{ ticket.displayRef }} “Ticket number” variable works for Ticket Pulse-born tickets (TP-1070), plus nativeNumber/origin/type/tags/due variables and per-workspace {{ ticket.customFields.… }} entries in the picker. (QA 08-06)' },
      { type: 'fixed', html: '<strong>📝 Plain-text descriptions keep their characters</strong> — “set the status to &lt;Processed&gt;” no longer loses &lt;Processed&gt;: plain text is detected and escaped instead of being treated as HTML. Custom-field edit pencils no longer overflow the panel. (QA 08-06)' },
      { type: 'new', html: '<strong>👥 Default group for new tickets</strong> — each workspace can star a default group (Settings → Groups); tickets created without a group land there automatically (UI, API, and email intake). The API also accepts group ids now. (QA 08-06)' },
      { type: 'new', html: '<strong>🗃️ Categories: modern add flow</strong> — the dated bottom form is gone: “+ New category” lives in the header and every category row has a “+” to add a subcategory right where it belongs, inline with keyboard support. (QA 08-06)' },
      { type: 'new', html: '<strong>🔗 One categories surface, with the power tools kept</strong> — the legacy migration draft editor is retired; Check drift, Sync to FreshService, and batch Reclassify (with rollback) now live in the tree’s toolbar for IT & Accounting. A safety guard blocks stale legacy-draft publishes from clobbering tree edits, editing nudges you to check FreshService drift, and any leftover migration draft shows a banner with an admin discard. (QA 08-06)' },
    ],
  },
  {
    version: '3.2.03-preview',
    date: 'August 6, 2026',
    entries: [
      { type: 'new', html: '<strong>🗃️ Categories page, rebuilt</strong> — the Competencies → Categories tab is now a proper two-level tree with full editing: rename inline, edit descriptions and order, retire/reactivate (with a Retired section), merge into a sibling, and delete with honest guardrails. Rows show ticket & technician counts, descriptions, and source chips. Search keeps parent context.' },
      { type: 'new', html: '<strong>👥 Same subcategory name under different categories</strong> — “Quebec” can now exist under both Project Setup and Proposal Setup: names are unique per parent instead of workspace-wide. Conflict errors name the parent, Detect Duplicates no longer flags legitimate same-named siblings, and merging remaps tickets safely instead of orphaning them. Renames keep ticket history consistent.' },
    ],
  },
  {
    version: '3.2.02-preview',
    date: 'August 6, 2026',
    entries: [
      { type: 'improved', html: '<strong>🗂️ Workflow list, easier to scan</strong> — each workflow in the sidebar is now a clearly bordered card with a larger name, distinct selection outline, tidier badges, and separated groups — no more rows blending together. (QA feedback, Susan)' },
      { type: 'fixed', html: '<strong>🔄 Friendlier “unsupported node” handling</strong> — if the app is an older version than a workflow’s features, the editor now explains it and suggests a hard-refresh instead of a cryptic “Unsupported node type” error; unrecognized steps render as neutral cards instead of odd placeholders.' },
    ],
  },
  {
    version: '3.2.01-preview',
    date: 'August 6, 2026',
    entries: [
      { type: 'new', html: '<strong>🔎 Custom fields power the queue</strong> — filter tickets by any custom field from the new “Custom fields” section in the filter rail (typed inputs: dropdowns, yes/no, contains, number & date ranges), save and share views with those filters, and star one field per workspace as “featured” to show as a chip on every queue row and in the peek. Field Cards’ “filter by this value” action jumps straight to the matching tickets. CSV exports include custom-field columns, and the API supports the same cf_ filters.' },
      { type: 'new', html: '<strong>🔔 New webhook: ticket.custom_fields_changed</strong> — external systems (e.g. Power Automate flows) get notified with the changed keys whenever custom fields are edited, completing the round-trip automation loop.' },
    ],
  },
  {
    version: '3.2.00-preview',
    date: 'August 6, 2026',
    entries: [
      { type: 'new', html: '<strong>📌 Workflows can now write notes & pin Field Cards</strong> — a new “Add note” workflow action posts to the ticket conversation: rich text (with Liquid variables) or an interactive <em>Field Card</em> that highlights chosen custom fields. Cards can pin above the conversation so intake details (client, project, SharePoint links) stay visible — with click-to-copy chips, clickable links, jump-to-edit, and a “updated since this note” marker when values change. Dismissible, re-pins on workflow re-run, never mirrored to FreshService.' },
      { type: 'new', html: '<strong>🧩 Builder & template upgrades</strong> — the workflow builder gains the Add note editor with live card preview; the “API intake router” template now drops a Field Card, and a new “Intake field card” template pins API-submitted details automatically. “Set custom fields” action values now support Liquid (e.g. {{ ticket.subject }}).' },
    ],
  },
  {
    version: '3.1.9-preview',
    date: 'August 6, 2026',
    entries: [
      { type: 'new', html: '<strong>🔌 API intake enrichment (part 3 of 3): portal & docs</strong> — Settings → Ticket Ops now badges custom fields by origin (Manual / API) with inline editing and retire/reactivate; the ticket page renders link values (SharePoint / Power App) as clickable links and keeps retired-field values visible; the New Ticket form gains an optional custom-fields section. The API docs page has a full “Ticket intake enrichment” reference — field tables, validation rules, worked examples with QA’s own payload — plus a step-by-step “Calling from Power Apps / Power Automate” guide (HTTP action config, idempotency, retries, secure key storage, custom-connector notes). This completes the intake feature. (QA 08-05)' },
    ],
  },
  {
    version: '3.1.8-preview',
    date: 'August 5, 2026',
    entries: [
      { type: 'new', html: '<strong>🔌 API intake enrichment (part 2 of 3): automation wiring</strong> — custom fields are now first-class in automations: workflow conditions understand their types (numbers compare numerically, dates get before/after, booleans true/false, selects offer their options), the update-ticket action can set <em>category by name</em>, and a new installable “API intake router” template maps incoming request types to categories automatically — QA’s Power App mapping is now self-service. Webhook payloads carry customFields + category/subcategory names.' },
    ],
  },
  {
    version: '3.1.7-preview',
    date: 'August 5, 2026',
    entries: [
      { type: 'new', html: '<strong>🔌 API intake enrichment (part 1 of 3)</strong> — the Create Ticket API now accepts <em>category</em> and <em>subcategory</em> by name (validated against your workspace’s taxonomy, with helpful errors listing allowed values) and a <em>customFields</em> object that captures any structured data the sender includes — client names, SharePoint links, record IDs, anything. Unknown fields are stored automatically and appear as manageable definitions in Settings → Ticket Ops. New API scopes (customfields:read/write), a definitions endpoint, and response metadata showing exactly what was stored, provisioned, or rejected. Works for every workspace. (QA 08-05 — Power App / Project Accounting integration)' },
      { type: 'fixed', html: '<strong>🔤 Name repair covers the real corruption</strong> — the accented-name fix now also detects and repairs the DOS-codepage variant actually found in production (“R├│genes” → “Rógenes”); stored names are being repaired.' },
    ],
  },
  {
    version: '3.1.6-preview',
    date: 'August 5, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔤 Accented names display correctly</strong> — names like “Rógenes” no longer turn into garbled characters. The root cause (a sync rule that preferred the corrupted variant) is fixed, email display-name encoding is now decoded properly, and existing corrupted names are being repaired. (QA 08-05)' },
      { type: 'new', html: '<strong>📧 See who’s on the email</strong> — the ticket page now shows To/Cc recipients under the description (with “+N more” expand), each reply shows its Cc line, and the peek preview shows them too. Replying pre-fills the Cc field with the original recipients, like FreshService. Cc is now also captured on tickets born from email. (QA 08-05)' },
    ],
  },
  {
    version: '3.1.5-preview',
    date: 'August 5, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🏢 Status changes no longer blocked by missing Department</strong> — when FreshService requires a Department the ticket doesn’t have (e.g. external Cambio requesters), Ticket Pulse now resolves one automatically — from the FS ticket, the requester, or their Entra office location — and retries. If truly unresolvable, the error now says exactly what’s missing instead of “Validation failed”. FreshService field-level errors surface properly everywhere. (QA 08-05)' },
      { type: 'fixed', html: '<strong>📐 Weekly day tiles line up</strong> — the dashboard’s per-day tiles now sit in perfect vertical columns on laptop screens in both Simple and Detailed views (they previously drifted when holiday/leave dots widened a day).' },
      { type: 'improved', html: '<strong>🟢 Calmer Today marker in Detailed view</strong> — today’s tile now carries a deep-green ring that fits the Detailed palette (Simple keeps its violet). Also fixed: dashboard rows were invisible for users with reduced-motion enabled.' },
    ],
  },
  {
    version: '3.1.4-preview',
    date: 'August 5, 2026',
    entries: [
      { type: 'new', html: '<strong>🏷️ Custom statuses: automations & sync</strong> — part 3 of 3: workflows can now trigger on your custom statuses (“when a ticket enters Needs Rework…”) or on any base state via the new <em>Status base</em> condition, with an installable “Notify on custom status” template. FreshService mirrors sync custom statuses as their base status, the public status pages understand them, and the API lists each workspace’s own statuses. This completes the custom-status feature. (QA 07-31)' },
    ],
  },
  {
    version: '3.1.3-preview',
    date: 'August 5, 2026',
    entries: [
      { type: 'new', html: '<strong>🏷️ Custom statuses everywhere</strong> — part 2 of 3: statuses you define now appear with their colors in the queue filters, status pickers, board (bucketed by their base column), dashboards, SLA clocks, analytics, and stat cards. A ticket in “Needs Rework” counts as open everywhere it should, keeps its SLA alive, and round-trips through shared filter links. FreshService-born tickets keep FreshService’s own statuses.' },
    ],
  },
  {
    version: '3.1.2-preview',
    date: 'August 5, 2026',
    entries: [
      { type: 'new', html: '<strong>🏷️ Custom ticket statuses (foundation)</strong> — Settings → Ticket Ops gains a “Ticket statuses” manager: define per-workspace statuses like <em>Needs Rework</em> or <em>Follow-Up Required</em>, each mapped to a base status (Open / Pending / Resolved / Closed) with its own color and order. Custom statuses can be set on Ticket Pulse-born tickets (status changes, macros, workflow actions) and behave correctly for SLA clocks and resolution tracking via their base. Queue filters, board columns, and workflow triggers light up in the next two updates. (QA 07-31 — major feature, part 1 of 3)' },
    ],
  },
  {
    version: '3.1.1-preview',
    date: 'August 5, 2026',
    entries: [
      { type: 'new', html: '<strong>🔍 Search everything with Ctrl-K</strong> — the command palette now searches across five entity types with FreshService-style pills: <em>Tickets · Tasks · Agents · Requesters · Departments</em>. Tasks jump straight to their ticket’s Tasks tab, agents open their page, requesters filter the queue. Ticket search also matches requester <em>email</em> now, everywhere. (QA 07-31)' },
    ],
  },
  {
    version: '3.1.0-preview',
    date: 'August 5, 2026',
    entries: [
      { type: 'new', html: '<strong>📆 Editable due dates on Ticket Pulse tickets</strong> — TP-born tickets now let you set or change the resolution (and first-response) due date right from the ticket page: quick presets (Today · Tomorrow · This week · Next week · This month, each 11:59 PM) or pick an exact date and time, with undo. Manual dates are never overwritten by SLA policies, every change is audited in the activity timeline, and SLA countdown chips update instantly. FreshService-born tickets keep their FS-owned dates (clearly labeled). (QA 07-31)' },
    ],
  },
  {
    version: '3.0.99-preview',
    date: 'August 4, 2026',
    entries: [
      { type: 'improved', html: '<strong>📊 Automation Ops, decluttered</strong> — the five metric cards sit in one tidy row, and every card has an ⓘ with a plain-language definition (including what a “rebound” is). Rebounds now count <em>unique tickets</em> — the same definition Assignment Review uses — so the two pages finally agree. (QA 07-31)' },
      { type: 'improved', html: '<strong>📅 Today stands out on the dashboard</strong> — today’s tile carries an obvious violet ring in every weekly view, and the agent captions (“Heaviest load on the team”, “Steady week”, leave notes) are now proper status pills under the names, matching the prototype. (QA 07-31)' },
    ],
  },
  {
    version: '3.0.98-preview',
    date: 'August 4, 2026',
    entries: [
      { type: 'new', html: '<strong>⏰ Task due times & reminders</strong> — ticket tasks now take a due <em>time</em> (15-minute steps, defaults 5:00 PM) alongside the date, and a “Notify before” reminder (15m–2h) that emails the assignee ahead of the deadline — matching FreshService. Overdue tasks tint red. (QA 07-31)' },
      { type: 'improved', html: '<strong>✏️ Tasks are fully editable</strong> — the pencil now opens an edit panel for title, description, assignee, status, due date/time, and reminder (previously only the title could be edited after creation). Task emails got a cleaner, branded layout.' },
    ],
  },
  {
    version: '3.0.97-preview',
    date: 'August 4, 2026',
    entries: [
      { type: 'new', html: '<strong>🤔 “Why the override?” is live</strong> — reassigning an AI-routed ticket away from its pick now shows the promised one-click prompt (Wrong skill / Load balancing / Availability / Other) on every surface: queue, ticket page, peek preview, mobile assign sheet — and bulk assign shows one aggregated prompt for all affected tickets. Reasons feed the assignment AI’s learning loop. (QA 07-31)' },
    ],
  },
  {
    version: '3.0.96-preview',
    date: 'August 4, 2026',
    entries: [
      { type: 'improved', html: '<strong>📱 iPad & tablet pass across the app</strong> — the ticket queue now has a dedicated tablet layout: longer subjects, agent first names only, compact status/due columns, and no more overlapping SR/INC pills or External badges. (QA 07-31)' },
      { type: 'fixed', html: '<strong>🖥️ Dashboard fits tablet portrait</strong> — the compact table no longer spills past the right edge: header and rows scroll together in one smooth region on narrow screens.' },
      { type: 'fixed', html: '<strong>✖️ New-ticket Cancel button unblocked on iPad</strong> — the bottom action bar now clears the home indicator and never clips the Cancel button in portrait.' },
    ],
  },
  {
    version: '3.0.95-preview',
    date: 'August 4, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🧾 “All tickets” means all tickets</strong> — the All-tickets stat card no longer silently applies Open+Pending; it now shows every status, matching its count and the filter rail. (QA 07-31)' },
      { type: 'fixed', html: '<strong>📋 Board view tells the truth</strong> — the board now respects your status filters exactly like the list (no more closed cards under “My open”, no more missing open tickets under “All”). When closed tickets are filtered out, the Closed column says so — with a one-click “Show closed”. Column counts are labeled “on page” when paginated, and the board gained the full pagination footer.' },
      { type: 'new', html: '<strong>↕️ Status & Due column sorting</strong> — click Status to sort Open → Pending → Resolved → Closed (FreshService-style, honest across pages), and Due to sort by due date (soonest first, no-due last). Both are in the sort menu too.' },
      { type: 'fixed', html: '<strong>📆 Years on old dates</strong> — dates outside the current year now show the year everywhere in the ticket surfaces (peek panel, activity, SLA rows, scheduled tickets), with full timestamps on hover.' },
      { type: 'improved', html: '<strong>🤝 cambioearth.com is now a trusted domain</strong> — their tickets no longer carry the External badge (IT, Accounting, Health & Safety).' },
    ],
  },
  {
    version: '3.0.94-preview',
    date: 'August 3, 2026',
    entries: [
      { type: 'changed', html: '<strong>⚡ Default OpenAI model is now GPT-5.6 Sol</strong> — the flagship successor to GPT-5.5 ($5/M in, $30/M out, 1M context), used wherever OpenAI is the primary or failover provider. Saved settings that still reference GPT-5.5 migrate automatically; the Settings dropdown and run records now show the new name. Live-tested through the tool-calling pipeline path. The OpenAI lineup is now GPT-5.6 Sol (flagship) + GPT-5.6 Luna (economy).' },
    ],
  },
  {
    version: '3.0.93-preview',
    date: 'August 3, 2026',
    entries: [
      { type: 'added', html: '<strong>💸 GPT-5.6 Luna (Economy) available as an AI model</strong> — OpenAI cut Luna\'s API price by 80% on July 30 ($0.20/M input, $1.20/M output — roughly a tenth of Sonnet-class pricing). It\'s now selectable in Settings → AI &amp; Routing for any operation. Live-tested against the real API through the full tool-calling pipeline path. Suited to high-volume triage workspaces (e.g. Accounting, where it would cut model spend ~90% on the current workload); keep Sonnet for the hardest reasoning.' },
    ],
  },
  {
    version: '3.0.92-preview',
    date: 'August 3, 2026',
    entries: [
      { type: 'improved', html: '<strong>🔗 Ticket Pulse links are now the primary ticket link everywhere</strong> — assignment run pages, Timeline rows, and previews now open the in-app ticket page first, with FreshService demoted to a small ↗ icon. Applies wherever a ticket is listed.' },
      { type: 'fixed', html: '<strong>⬅️ Back returns to where you came from</strong> — opening a ticket from Assignment history, Timeline, approvals, scheduled tickets, the command palette, or a filtered queue now carries the origin, so the ticket page’s Back button takes you back to that exact page and filters.' },
    ],
  },
  {
    version: '3.0.91-preview',
    date: 'August 3, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📏 Cards view: ticket list no longer cut off</strong> — the inline ticket drilldown inside dashboard cards now uses a stacked two-line row (ref + subject, then status · category · requester · time) that truncates gracefully instead of clipping past the card edge. The full-width layout in Compact view is unchanged.' },
    ],
  },
  {
    version: '3.0.90-preview',
    date: 'August 3, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📐 Tickets queue: assignee names align</strong> — the orange provenance badge (agent grabbed in FreshService before the AI ran) now sits after the assignee instead of pushing the avatar and name out of column.' },
    ],
  },
  {
    version: '3.0.89-preview',
    date: 'August 3, 2026',
    entries: [
      { type: 'fixed', html: '<strong>↩️ Back works from every entry point</strong> — the ticket page’s Back button now falls back to real browser history when you arrived from anywhere inside the app (satisfaction lists, search, future surfaces), so it can never dump you on the main queue again unless you opened the ticket directly.' },
    ],
  },
  {
    version: '3.0.88-preview',
    date: 'August 3, 2026',
    entries: [
      { type: 'fixed', html: '<strong>↩️ Back always returns where you came from</strong> — the agent page’s view, date, and selected stat now live <b>in the URL</b> (e.g. <code>/technician/6?view=daily&date=2026-07-29</code>), so opening a ticket and clicking Back restores the exact filtered moment you left — and agent-page views are now shareable links. Tickets opened from a <b>dashboard expanded row</b> also return to the dashboard instead of the main queue.' },
    ],
  },
  {
    version: '3.0.87-preview',
    date: 'August 3, 2026',
    entries: [
      { type: 'fixed', html: '<strong>👤 Agent page polish</strong> — the ticket list now matches the Tickets queue’s look (priority strip, bold subject with type pill, ref · requester meta line, leaf-first category, proper status pills); opening a ticket from the agent page and clicking Back returns you <b>to the agent page</b>, not the main queue.' },
      { type: 'changed', html: '<strong>🖱️ Dashboard rows expand on click</strong> — clicking an agent’s row now opens their inline ticket list; the <b>name or avatar</b> opens their full agent page (hover shows the affordance). The expanded list no longer shows closed tickets twice — it’s now “Active” + “Closed / Resolved” as separate, non-overlapping groups.' },
    ],
  },
  {
    version: '3.0.86-preview',
    date: 'August 1, 2026',
    entries: [
      { type: 'added', html: '<strong>👤 Agent page, completely rebuilt</strong> — the technician page is now one evidence-first screen instead of six tabs. A left rail of <b>clickable stats</b> (each one filters the ticket list — no more “Closed 33” leading nowhere), an <b>activity heatmap</b> that follows your Daily/Weekly/Monthly view (with manual Week / Month / Quarter / Year override), a daily <b>event strip</b> with batch-close clustering, and repeated sweeps collapse into one expandable batch row. Every count is scoped to the period you’re looking at — the number you clicked on the dashboard is the number you land on.' },
      { type: 'changed', html: '<strong>🧭 Coverage tab retired</strong> — it was a limited re-implementation of the Timeline; the agent page now deep-links straight into the full <b>Timeline Explorer</b> pre-filtered to that technician. CSAT and Feedback merged into one <b>Satisfaction</b> view (single /5 average, response count always shown, per-response source chip). The Daily/Weekly/Monthly toggle no longer shifts when icons appear.' },
    ],
  },
  {
    version: '3.0.85-preview',
    date: 'August 1, 2026',
    entries: [
      { type: 'added', html: '<strong>💾 Backup &amp; Restore</strong> — new Settings → Sync &amp; Data → <b>Backup &amp; Restore</b>. Take <b>configuration snapshots</b> (workflows, noise rules, SLA policies, macros, custom fields, ticket types, categories, business hours, trusted domains) per workspace or site-wide, on demand or on a <b>schedule</b> with keep-last-N retention. Restore through a guided wizard: pick the modules (down to a single one), review a <b>dry-run diff</b> of exactly what would be added, updated, or removed, then apply as <b>Merge</b> (never deletes) or <b>Replace</b> (typed confirmation). Restoring another workspace’s snapshot into the current one doubles as <b>cross-workspace config copy</b>. A "Configuration + data" tier also exports TP-born tickets and conversations for download.' },
      { type: 'added', html: '<strong>🛡️ Platform protection hardened</strong> — database point-in-time restore covers 35 days, a new <b>Azure Backup vault</b> keeps weekly long-term database backups, and attachment storage now has versioning + 30-day undelete. Recovery procedures are documented in the ops runbook.' },
    ],
  },
  {
    version: '3.0.84-preview',
    date: 'July 31, 2026',
    entries: [
      { type: 'added', html: '<strong>🎛️ Dashboard "Simple" style</strong> — a new <b>Detailed / Simple</b> toggle next to Cards/Compact. Simple strips the dashboard to plain numbers on white with <b>full-word column titles</b> (Picked up themselves · Sent by the app · Sent by a coordinator · Resolved · Rejected · CSAT score) and calm captions under each name — while keeping the availability colors (WFH, vacation, holidays) that matter. Works in both Compact and Cards; your choice is remembered.' },
      { type: 'changed', html: '<strong>📊 Dashboard cleanup</strong> — sorted by <b>highest load first</b> (ties alphabetical); the name column finally says <b>Agent Name</b>; the cryptic "assigned-by" people column is gone (that detail now lives inside the expanded row); and <b>CSAT shows the average score out of 5</b> (FreshService’s /4 converted ×1.25) instead of the response count that read like a score — hover for the raw scale and response count.' },
      { type: 'changed', html: '<strong>🧾 Tickets Roomy view fixed &amp; tightened</strong> — column titles (Assignee · Status · Due · Updated) now sit exactly over their columns instead of clumping in the corner, and the title block hugs its detail line so the view wastes less vertical space.' },
      { type: 'added', html: '<strong>🎯 Routing accuracy on Automation Ops</strong> — Analytics → Automation Ops now shows the % of auto-assignments that <b>stuck</b> (not reassigned within 7 days), with a weekly trend chart. Deterministic, computed from assignment episodes.' },
      { type: 'added', html: '<strong>🧠 Override reasons feed the AI</strong> — when a coordinator reassigns a ticket the AI had routed, a small one-click prompt asks why (<b>Wrong skill / Load balancing / Availability / Other</b>). The reason is recorded as a structured correction and fed into the assignment AI’s standing feedback.' },
      { type: 'fixed', html: '<strong>📐 Team-Safe Distribution alignment</strong> — every numeric column right-aligns under its title (no more numbers drifting away from their headers), with tabular numerals.' },
      { type: 'changed', html: '<strong>🌐 External flag is now live</strong> — trusted domains were seeded for every workspace (<code>bgcengineering.ca</code>), so outside-sender tickets (e.g. Bamboo HR notifications) now carry the amber External chip.' },
    ],
  },
  {
    version: '3.0.83-preview',
    date: 'July 30, 2026',
    entries: [
      { type: 'changed', html: '<strong>🗂️ Board columns are taller</strong> — the Tickets Board now guarantees room for <b>4–5 cards per column</b> before scrolling (columns previously collapsed to ~2 cards on shorter screens), and still grows to fill tall monitors. (QA follow-up 07-30.)' },
    ],
  },
  {
    version: '3.0.82-preview',
    date: 'July 29, 2026',
    entries: [
      { type: 'changed', html: '<strong>👥 Settings → Members, rebuilt</strong> — the two-column list that snaked alphabetically across the page is now <b>one sortable table</b> (Member / Type / Location / Status) with a <b>search box</b> and <b>count-labelled filters</b> (Active · Disabled · Local · FreshService · All). It opens on <b>Active members only</b> — the dozens of disabled synced accounts no longer crowd the page, and Disabled is a quiet grey pill instead of a red alarm on every other row. Editing, AI routing notes, and enable/disable all work inline as before.' },
    ],
  },
  {
    version: '3.0.81-preview',
    date: 'July 28, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🛟 AI triage failover actually fails over now</strong> — when the primary AI provider degraded, the pipeline correctly switched to the backup… which then rejected every request. Mid-run conversation history was replayed to the other provider in the wrong dialect (provider-internal IDs and reasoning fields the other API refuses), so any run that had already used a tool could not survive the switch — the safety net failed precisely under load. History is now cleaned per provider at the handover: foreign annotations are stripped, unverifiable reasoning is dropped (each provider keeps its own), and response-side fields are no longer echoed back as input. Verified against the exact request shapes from the six failed production runs.' },
    ],
  },
  {
    version: '3.0.80-preview',
    date: 'July 28, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🚑 Tickets page failed to load</strong> — v3.0.79 shipped a declaration-order bug in the new Board view wiring that crashed the Tickets page on load (blank screen, "Cannot access before initialization"). Fixed, and the page now has a mount smoke test so this class of bug can\'t ship again. Apologies for the break.' },
    ],
  },
  {
    version: '3.0.79-preview',
    date: 'July 28, 2026',
    entries: [
      { type: 'added', html: '<strong>🗂️ Tickets board view</strong> — the queue now has a third view next to Compact/Roomy: a <b>Board</b> with Open / Pending / Closed columns. <b>Drag a card between columns to change its status</b> — Ticket Pulse tickets save instantly (with undo), FreshService tickets open the usual confirm-first write-back, and read-only cards show a lock. The Closed column holds Resolved + Closed together (resolved cards keep a small tag), matching how every dashboard already counts them.' },
      { type: 'added', html: '<strong>🌐 External-requester flag</strong> — tickets whose requester email is outside your workspace’s <b>trusted domains</b> now carry an amber <b>External</b> badge in the queue, preview, and detail. Manage the domain list in Settings → Ticket Ops → Trusted domains (empty list = badge off); subdomains are trusted automatically.' },
      { type: 'fixed', html: '<strong>📊 Team Balance: Pending is no longer counted as Open</strong> — "Workload by Agent" showed open+pending as one "Open now" bar (an agent with 59 pending + 15 open read as 74 open). Open and Pending are now separate series, the distribution table gains a <b>Pending Now</b> column, and load badges/filters key off the true combined queue.' },
      { type: 'fixed', html: '<strong>🪞 Ticket mirroring works again</strong> — FreshService made <b>Department a required field</b> on ticket creation, so every new mirror (e.g. TP-1058) failed with an opaque "validation error". Mirrors now resolve the department from the ticket/requester automatically, and mirror errors surface FreshService’s field-level details instead of a generic message.' },
      { type: 'fixed', html: '<strong>🔕 Noise dismissal no longer reopens the status</strong> — dismissing an already-<b>Closed</b> ticket as noise used to flip it back to Resolved. An agent’s Closed status now stays put (the noise note still lands).' },
      { type: 'changed', html: '<strong>🧭 Command palette matches the pages</strong> — palette entries now use the pages’ real titles (<b>Analytics</b>, <b>Assignment</b>, <b>Agent Maps</b>) with a person-with-checkmark icon for Assignment; the side rail and Agent Maps page title now agree too.' },
      { type: 'changed', html: '<strong>✨ Assignment page: clearer "all caught up" panel</strong> — the cryptic "TODAY PT" label is gone. The panel now spells out the exact window ("Monday, July 28 · Pacific Time, since midnight"), leads with tickets analyzed <b>and the fully-automatic rate</b>, shows the outcome mix as a color-matched bar, and adds "last auto-assignment X min ago" plus an after-hours "resumes at…" chip.' },
    ],
  },
  {
    version: '3.0.78-preview',
    date: 'July 27, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔁 No more duplicate “closed without assignment” notes</strong> — when the AI auto-closed a courtesy/noise ticket, its own FreshService write could shift the ticket’s priority, which the next sync read as a priority change and re-ran the AI on the already-closed ticket — closing and noting it again (one ticket collected three identical notes in four minutes). Priority-change reassessment now skips tickets that are closed, resolved, noise, or already noise-dismissed; the priority event records why it was skipped for auditability.' },
    ],
  },
  {
    version: '3.0.77-preview',
    date: 'July 27, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🚑 Dashboard failed to load ("Database error: Failed to fetch active technicians")</strong> — the v3.0.76 dashboard speed-up used a query option our database client version only supports behind a feature flag, so every dashboard load errored after deploy. The flag is now enabled; verified against production data (the Accounting workload query returns in under a second). Apologies for the outage.' },
    ],
  },
  {
    version: '3.0.76-preview',
    date: 'July 23, 2026',
    entries: [
      { type: 'fixed', html: '<strong>⚡ Accounting dashboard loads fast</strong> — switching to a busy workspace (e.g. Accounting) no longer sits on a blank screen for a minute. The per-agent workload query was reading the entire open/pending backlog with every heavy text field attached; it now uses <b>workspace-scoped indexes</b> and skips the bulky description/rationale columns. Switching <b>back</b> to a workspace you already viewed is now <b>instant</b> (its data is cached and refreshed in the background), and the first cold load shows a <b>progress bar with a live percentage</b> instead of a bare spinner.' },
      { type: 'fixed', html: '<strong>📊 Analytics → Team Balance charts, clearer</strong> — <b>Workload by Agent</b> and <b>Assignment Source by Agent</b> now grow taller as the roster grows (bars no longer clump), always list <b>every agent name</b> on the axis, label blank names as “Unknown agent” instead of “Undefined”, and show <b>exact per-series counts on hover</b> (with a total for the stacked chart).' },
      { type: 'fixed', html: '<strong>🗓️ Shared Calendar no longer shows another workspace’s mailbox</strong> — a workspace with no shared-calendar source (e.g. IT, which uses the Vacation Tracker) showed the Accounting mailbox as a placeholder. It now shows a blank, clearly-<b>unconfigured</b> form with a short explainer, so one workspace’s calendar settings can never be mistaken for — or accidentally saved into — another’s.' },
      { type: 'fixed', html: '<strong>🔔 “Notifications” is reachable for workspace admins</strong> — Settings → <b>Notifications &amp; Public → Notifications</b> now appears for workspace admins, showing the <b>Email delivery health</b> card (status, last send, 24h counts). The global provider credentials (SendGrid / Twilio) inside stay global-admin-only.' },
      { type: 'fixed', html: '<strong>↔️ Public Status settings no longer cut off</strong> — the <b>Ticket Public Links</b> and <b>Historical ETA Model</b> sections were clipped on the right with no scrollbar on narrower screens; the ticket table now scrolls horizontally inside its own panel and both cards stay fully on screen.' },
    ],
  },
  {
    version: '3.0.75-preview',
    date: 'July 22, 2026',
    entries: [
      { type: 'changed', html: '<strong>🔔 Notifications is its own page</strong> — moved out of My Competencies into a dedicated <b>Notifications</b> page (no more "My Competencies" header or tab bar), and redesigned: delivery preferences up top, then <b>My alerts</b> with <b>one-click starter templates</b> (Urgent tickets · Escalations · a category) instead of a big empty area. The My Skills page also drops the old tab bar.' },
      { type: 'fixed', html: '<strong>⚡ Tech Schedules &amp; agent lists load fast</strong> — the agents endpoint was loading <b>every ticket for every technician</b> (with joins) just to render a name/timezone/hours list, which made Settings → Tech Schedules and the map take minutes on busy workspaces. It now runs a lightweight metadata-only query.' },
      { type: 'fixed', html: '<strong>🔗 API — lookup by ticket reference</strong> — <code>GET /api/v1/tickets/TP-1048</code> (and <code>#233976</code>) now resolve to the ticket instead of returning a 500; an unknown reference returns a clean 404. Applies to every <code>/tickets/:id</code> route.' },
      { type: 'fixed', html: '<strong>🔗 API — pagination cursor</strong> — the ticket list now returns a <code>next_cursor</code> (and <code>total</code>) by default, so clients can page forward with <code>?cursor=</code>; <code>?page=</code> still works for offset paging.' },
    ],
  },
  {
    version: '3.0.74-preview',
    date: 'July 21, 2026',
    entries: [
      { type: 'added', html: '<strong>📱 Mobile overhaul</strong> — the Dashboard, Technician page, ticket queue, and ticket detail were reworked for phones. Dashboard cards now expand a <b>ticket list inline</b> (no more leaving the page to see a tech’s tickets), the ticket detail gets a <b>one-tap assignee/status bar</b> and a touch-first assign sheet, and the live “assignee just changed” cue now fires on mobile too (with a static fallback when Reduce Motion is on).' },
      { type: 'fixed', html: '<strong>🔗 Technician page — links, cards & numbers</strong> — ticket references across all tabs now open the <b>in-app ticket</b> (FreshService demoted to a small external icon); the Overview stat cards are now <b>clickable</b> and drill into the filtered ticket list; and the “Assigned” metric + daily CSAT day-boundary are corrected so the numbers line up.' },
      { type: 'changed', html: '<strong>🔔 Notifications, promoted</strong> — <b>Notifications</b> is now a top-level item in the account menu (between My Skills and Skill Matrix) and the phone menu, and the page is a single view with <b>delivery preferences + My alerts stacked</b> (the sub-tabs are gone).' },
      { type: 'fixed', html: '<strong>⚡ In-app escalation alerts</strong> — raising a ticket’s priority <b>inside Ticket Pulse</b> now fires escalation notifications and per-agent “My alerts” (previously only changes made in FreshService did).' },
      { type: 'changed', html: '<strong>⚙️ Settings, reorganized</strong> — the long settings list is now <b>grouped</b> (Integrations · Tickets &amp; AI · Notifications &amp; Public · Team &amp; Scheduling · Sync &amp; Data · Workspace) and alphabetized within each group.' },
      { type: 'fixed', html: '<strong>🧹 Ticket detail & tasks polish</strong> — the active-tab accent no longer pokes past the rounded corners; Impact/Urgency removed from the sidebar; FreshService task descriptions render as clean plain text; and TP-born tasks added before a ticket mirrors are now <b>backfilled to FreshService</b> once the copy exists.' },
      { type: 'changed', html: '<strong>🔌 Public API base URL</strong> — Settings → API Keys now shows the correct, copyable <b>API base URL</b> (the API is served from the API host, not the web address) so integration calls return JSON.' },
    ],
  },
  {
    version: '3.0.73-preview',
    date: 'July 18, 2026',
    entries: [
      { type: 'improved', html: '<strong>🔎 API v1: tickets now carry review signals</strong> — ticket responses include <code>rejections</code> (bounce-back count), <code>categoryReviewNeeded</code> (AI flagged a weak category fit), <code>isNoise</code>, and <code>assignedBy</code>, so reporting and audit integrations can spot bounced or miscategorized tickets without extra queries. Read-only fields; OpenAPI docs updated.' },
    ],
  },
  {
    version: '3.0.72-preview',
    date: 'July 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🛡️ Hardening pass across the recent releases</strong> — a security &amp; reliability sweep over the last batch of features. Notable fixes: the public-API IP allowlist and rate limits now use the verified client IP (a spoofed <code>X-Forwarded-For</code> can no longer bypass them); <b>Idempotency-Key</b> now survives concurrent retries (a duplicate in-flight request gets <code>409</code> instead of creating a second record) and works for OAuth callers too; rotating a <b>revoked</b> API key/OAuth client is refused instead of silently re-enabling it; and login endpoints are now rate-limited.' },
      { type: 'fixed', html: '<strong>🔀 Merge &amp; ticket links, tightened</strong> — merging now always requires an open, Ticket-Pulse-born survivor (so a conversation can’t be stranded), and it moves the source’s open tasks and child tickets onto the survivor and cancels its pending approvals. Parent/child links can no longer bypass the single-parent / no-loop / coordinator-only rules through the generic links tool.' },
      { type: 'fixed', html: '<strong>🔔 Alerts that don’t miss (or spam)</strong> — a further escalation on the same ticket (e.g. High → Urgent) now alerts again instead of being permanently suppressed; a category alert fires once the ticket is categorized (AI or manual); an alert that fails to send is retried rather than silently dropped; and SMS/voice send failures now show up in delivery health too.' },
      { type: 'changed', html: '<strong>🔒 Safer credentials &amp; webhooks</strong> — <b>Test-mode API keys are now read-only</b> (build against the API with zero risk to live data); deleting or rotating a key/client asks for confirmation; webhooks support <b>signing-secret rotation</b> with a 24-hour dual-sign grace window, sign with standard base64 (so strict verifier libraries validate them), and refuse to deliver to private/internal addresses or follow redirects onto them.' },
    ],
  },
  {
    version: '3.0.71-preview',
    date: 'July 18, 2026',
    entries: [
      { type: 'added', html: '<strong>🔑 OAuth2 for the API</strong> — app-to-app integrations can now authenticate with built-in <b>OAuth2 client-credentials</b>: create a workspace-scoped client in <b>Settings → API Keys → OAuth clients</b>, exchange it at <code>POST /api/v1/oauth/token</code> for a short-lived bearer token. The API accepts these tokens anywhere an API key works; disabling a client revokes its tokens immediately. Every credential stays scoped to a single workspace.' },
      { type: 'changed', html: '<strong>📖 Friendlier API docs</strong> — <code>/api/v1/docs</code> now opens with a copy-paste quickstart for both auth methods (API key and OAuth2), and the OpenAPI spec documents the token endpoint and both security schemes.' },
    ],
  },
  {
    version: '3.0.70-preview',
    date: 'July 18, 2026',
    entries: [
      { type: 'added', html: '<strong>🔌 Public API, enterprise-grade</strong> — the <code>/api/v1</code> integration API is now a FreshService-replacement surface: <b>scoped, rotatable, expiring keys</b> (live/test mode), RFC 9457 <code>problem+json</code> errors, durable per-key &amp; per-IP <b>rate limiting</b> with standard headers, <b>Idempotency-Key</b> on writes, and a full <b>OpenAPI 3.1</b> spec + docs. New endpoints span ticket update/assign/merge/parent-child, conversations, tasks, contacts, agents, groups, categories, types, and search — plus <code>/me</code>, <code>/meta</code>, and cursor pagination.' },
      { type: 'added', html: '<strong>📡 Durable webhooks 2.0</strong> — outbound webhooks now follow the <b>Standard Webhooks</b> spec (<code>webhook-signature</code>) with a durable delivery queue that survives restarts, exponential-backoff retries, dead-lettering, and a per-subscription <b>delivery log</b> with one-click redeliver.' },
      { type: 'changed', html: '<strong>🔐 Richer API-key management</strong> — Settings → API Keys now offers live/test mode, expiry, one-click secret <b>rotation</b>, the expanded scope catalogue, and per-key usage.' },
    ],
  },
  {
    version: '3.0.69-preview',
    date: 'July 18, 2026',
    entries: [
      { type: 'fixed', html: '<strong>✉️ Email delivery restored</strong> — approval emails, task-assignment emails, merge “email each requester”, and My Alerts emails weren’t arriving because SendGrid was dropping our production server’s (rotating) outbound IP. That’s resolved, and the new <b>Email delivery health</b> card (Settings → Notifications) now catches it if it ever recurs.' },
      { type: 'added', html: '<strong>✅ Task status dropdown + editing</strong> — every task now has an <b>Open / In progress / Done</b> status dropdown and an inline edit for its description. Status changes are recorded on the ticket’s <b>Activity</b> tab and sync both ways with FreshService (mark done in either place and the other follows).' },
      { type: 'changed', html: '<strong>🏷️ Clearer tasks + consistent naming</strong> — the Tasks add-form fields now have labels (<b>Task Description</b>, <b>Assign To</b>, <b>Due Date</b>), and the ticket detail “History” tab is now called “<b>Activity</b>” to match the preview drawer.' },
      { type: 'changed', html: '<strong>🔔 Notifications, unified</strong> — in the agent portal, <b>Notifications</b> and <b>My Alerts</b> are now one “Notifications” tab with two sub-sections, instead of two separate tabs under My Competencies.' },
    ],
  },
  {
    version: '3.0.68-preview',
    date: 'July 18, 2026',
    entries: [
      { type: 'added', html: '<strong>📬 Email delivery health</strong> — Ticket Pulse now checks every outbound email and surfaces the result. A new <b>Email delivery health</b> card in Settings → Notifications shows whether email is sending, the last successful send, recent failures, and a plain-English fix hint. If delivery starts failing, global admins get an in-app banner instead of finding out from missing mail — built after a SendGrid IP-allowlist change silently blocked production sends.' },
    ],
  },
  {
    version: '3.0.67-preview',
    date: 'July 16, 2026',
    entries: [
      { type: 'added', html: '<strong>🔔 Custom alerts, per agent</strong> — a new <b>My Alerts</b> tab in the agent portal. Subscribe to any category/subcategory, tag, or priority threshold and get alerted when a matching ticket <b>arrives</b>, is <b>escalated</b> (priority raised), or is <b>re-categorized</b> into your scope — via email, SMS, WhatsApp, or phone call. Alerts cover any matching ticket in your workspace, not just your own.' },
      { type: 'added', html: '<strong>🛡️ Storm-safe + quiet hours</strong> — when a burst of tickets hits the same scope at once, they’re grouped into a single alert instead of ten. Optional quiet hours mute alerts overnight (they queue and deliver afterward), with an option to let Urgent through.' },
    ],
  },
  {
    version: '3.0.66-preview',
    date: 'July 16, 2026',
    entries: [
      { type: 'added', html: '<strong>✅ Tasks tab on tickets</strong> — break a ticket into discrete tasks, assign each to an agent, set a due date, and notify the assignee. On Ticket Pulse tickets the tasks are ours (and mirror to the FreshService copy when the agent has a FreshService seat); on FreshService tickets they proxy to FreshService’s own Tasks API, which sends the assignee’s email. Mark tasks Start / Finish, reassign, or delete inline.' },
      { type: 'added', html: '<strong>🌳 Parent / child tickets</strong> — link a ticket to a parent and give it children (each an independent ticket with its own assignee). A “Parent / child” card in the sidebar shows the parent and children with one-click navigation; the relationship is noted on the FreshService copies too. Loops and multiple parents are prevented.' },
    ],
  },
  {
    version: '3.0.65-preview',
    date: 'July 16, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔗 Merge a FreshService ticket into a Ticket Pulse ticket</strong> — the merge dialog now finds FS-born tickets (search by their FreshService number, e.g. 233398 or #233398) and folds them into a Ticket Pulse ticket: the conversation is copied in and the FreshService ticket is closed with a pointer note. The survivor still must be a Ticket Pulse ticket (FreshService owns FS-born conversations), and FS-born candidates carry a green “FreshService” badge.' },
      { type: 'fixed', html: '<strong>📊 Dashboard rows fit on laptops</strong> — on 1366–1536px screens the rightmost columns (Assigned-by, CSAT) no longer spill past the row card; the compact table now compresses its columns at laptop widths.' },
    ],
  },
  {
    version: '3.0.64-preview',
    date: 'July 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>✅ Approvals: reply to “needs info” right in the timeline</strong> — when an approver asks for clarification, a reply box now sits under the question. Your answer is kept on the request (the Q&A trail shows on the card), posted as a private note, and included in the approver’s re-request email.' },
      { type: 'improved', html: '<strong>📧 Approvals: “email the approver” toggle</strong> — the request dialog now has a checkbox (on by default) controlling the emailed decision link. The email pipeline itself was verified working end-to-end in production — if a link doesn’t arrive, check Junk: it’s sent via SendGrid as ticketpulse@bgcengineering.ca.' },
      { type: 'fixed', html: '<strong>🏷️ Custom ticket types now stick</strong> — the AI already picked custom types like “QA Test” but only recorded them as an assessment; the visible Type stayed “Incident”. On TP-born tickets the AI’s choice is now promoted to the ticket’s actual type. (FS-born tickets still respect FreshService ownership.)' },
      { type: 'fixed', html: '<strong>📅 Scheduling can no longer be silently lost</strong> — with the schedule panel open, the primary button IS “Schedule ticket” (Create is hidden), so picking Monthly and submitting can’t accidentally create the ticket immediately anymore. The panel also no longer overflows its card.' },
      { type: 'improved', html: '<strong>🔊 “Not noise — restore”</strong> — noise-flagged tickets show a banner with a one-click restore, on both the full ticket page and the peek panel (the action-bar button flips to “Unmark noise” too).' },
      { type: 'improved', html: '<strong>📡 Sources named</strong> — Source 14/15/1001/1002 are this FreshService instance’s custom channels: Alerts, MS Teams, API, and Company Portal. They now show their names in filters, ticket fields, and Analytics’ Source Mix (which previously guessed wrong names).' },
      { type: 'improved', html: '<strong>🔗 Analytics: recent tickets are links</strong> — the “Recent Tickets in Selected Category” list opens each ticket in a new tab.' },
      { type: 'fixed', html: '<strong>❌ Peek panel close button can’t vanish</strong> — long chip rows squeezed the X out of the header; the action cluster no longer shrinks.' },
    ],
  },
  {
    version: '3.0.63-preview',
    date: 'July 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>📆 Report windows are now complete days — and reproducible</strong> — “last 7 days” means the 7 full days ending yesterday (workspace timezone), so two people generating the same report on the same day get identical numbers. The old now-anchored rolling windows drifted by the minute. The header states the exact window (“Jul 7 – Jul 13 · 7 complete days”).' },
      { type: 'improved', html: '<strong>🏢 Reports say which workspace they cover</strong> — a workspace badge on every report header. The “different numbers” mystery was two people running the same template in different workspaces (IT vs Accounting) with nothing on the report saying so.' },
    ],
  },
  {
    version: '3.0.62-preview',
    date: 'July 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>👤 Reports show who and when, properly</strong> — the saved-reports list now shows the creation time, and creators appear by full name (“Vahid Haeri”, not “vhaeri”).' },
      { type: 'fixed', html: '<strong>🔋 No more phantom polling</strong> — a report whose AI narrative got orphaned by a deploy restart used to be re-polled for 2½ minutes every time you opened it (that creeping slowness when switching reports). Stale ones now show the retry note immediately, and polling pauses while the tab is in the background.' },
    ],
  },
  {
    version: '3.0.61-preview',
    date: 'July 14, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🎯 The phishing report template targets the right subcategory</strong> — in IT it was grabbing “Simulated Phishing / Training” (the awareness-testing bucket) instead of “Phishing / Spam Reports”, producing a near-empty, misleading report. It now resolves the real one.' },
      { type: 'improved', html: '<strong>⚡ Report generation is instant</strong> — the numbers appear immediately and the AI narrative writes itself in the background (a violet “being written…” card fills in within ~30s). Big IT-sized reports no longer risk gateway timeouts, and a timed-out generation can no longer be silently retried into duplicates.' },
      { type: 'improved', html: '<strong>🗂 One picker for both taxonomy styles</strong> — the report builder now shows a single hierarchical category picker: IT drills from a category into its subcategories (or takes the whole category), Accounting’s flat list just shows its top-level categories. Single-bucket “(no subcategory)” breakdowns are hidden for flat taxonomies.' },
    ],
  },
  {
    version: '3.0.60-preview',
    date: 'July 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>🔗 Analytics remembers where you are</strong> — the tab, date range, filters, and even which report you had open now live in the URL: F5 lands you exactly back, and the address bar is shareable with a colleague.' },
      { type: 'new', html: '<strong>✏️ Reports can be renamed</strong> — click the pencil next to a report’s title (or name it upfront in the New report dialog), so “Noise & spam — last 7 days” can become “Spam wave review — Jul 14 meeting”.' },
    ],
  },
  {
    version: '3.0.59-preview',
    date: 'July 14, 2026',
    entries: [
      { type: 'improved', html: '<strong>📊 Report ticket lists got richer</strong> — new reports capture <b>every</b> ticket in scope (not just the 30 most recent), the table paginates, and each row links straight to its Ticket Pulse ticket page in a new tab. Reports generated before this update keep their original 30-row sample.' },
    ],
  },
  {
    version: '3.0.58-preview',
    date: 'July 14, 2026',
    entries: [
      { type: 'new', html: '<strong>📊 Analytics gains a Reports tab</strong> — generate discussion-ready briefs for the weekly meeting: pick a template (“Phishing &amp; spam — weekly”) or any category/tag/noise scope and range, and get exact counts with prior-period deltas, a daily trend chart, breakdowns — plus a clearly-labeled <b>AI narrative</b> that clusters what the tickets actually were (“the ‘Oops! Here’s the correct link’ resend, roughly a third”), calls out the trend, and proposes discussion points. Reports save as snapshots; Print/PDF for the meeting. The AI writes only from the computed dataset — the six core analytics tabs stay fully deterministic.' },
      { type: 'improved', html: '<strong>🛡️ Phishing / Spam Reports moved to Security</strong> — it lived under Account &amp; Access; it now sits where you’d look for it, and all historical tickets (198) plus FreshService fields on live ones were updated to match.' },
    ],
  },
  {
    version: '3.0.57-preview',
    date: 'July 14, 2026',
    entries: [
      { type: 'new', html: '<strong>🧠 AI routing notes per team member</strong> — some people intentionally carry fewer tickets, and the AI kept picking them precisely because their open count was low. Settings → Members now has a brain icon on every member: write a standing instruction (“reduced capacity — only recommend for a significantly stronger skill match or their specialty categories”) and the AI sees it on every run, weighed above the workload numbers. Applied to Ben and Zoe in Accounting per Kirsten’s request.' },
    ],
  },
  {
    version: '3.0.56-preview',
    date: 'July 13, 2026',
    entries: [
      { type: 'improved', html: '<strong>🤝 Manual assignment beats the AI, instantly</strong> — assigning a ticket yourself while the AI was still choosing used to leave the row glowing “AI choosing…” until the run finished minutes later. Now the moment you pick someone, the analysis visuals vanish and the assign pop plays for <b>your</b> pick right away. The background run still completes quietly for the history books (it stands down without touching your assignment) — and its finish no longer replays any celebration.' },
    ],
  },
  {
    version: '3.0.55-preview',
    date: 'July 13, 2026',
    entries: [
      { type: 'new', html: '<strong>🔀 Merge tickets — properly this time</strong> — a Merge button now sits in the ticket toolbar (it was hiding inside the links card). Pick as many tickets as you like, choose which one survives, and merge with one confirmation: conversations are copied into the primary with original authors and timestamps, the others are closed with pointer notes, and likely duplicates (same subject, same requester) come pre-suggested and pre-checked. Optional email tells each merged ticket’s requester where their conversation went.' },
      { type: 'new', html: '<strong>🔁 Recurring scheduled tickets</strong> — the scheduler now repeats weekly, monthly, or yearly (the FreshService Scheduler’s monthly/annual jobs can move over). Pick the first date and time and a Repeat option — the pattern anchors to it, day-31 schedules clamp to shorter months, and times stay in local wall-clock across DST. The Scheduled view shows each repeat with its next run.' },
      { type: 'improved', html: '<strong>🧭 Tickets-page navigation is back to full icons</strong> — with a collapse control at the rail’s foot for those who want the thin edge back (your choice sticks). No more hunting for a 20px sliver.' },
      { type: 'new', html: '<strong>🏢 Department on the ticket sidebar</strong> — a read-only field showing the requester’s Entra ID department and office (e.g. “Engineering · Vancouver”).' },
      { type: 'improved', html: '<strong>✍️ System notes no longer say “Unknown”</strong> — automation-authored internal notes (FreshService workflows, the legacy Ticket Analyzer, our own pipeline) are now labeled “Ticket Pulse”.' },
      { type: 'improved', html: '<strong>🧹 New-ticket form declutter</strong> — Impact and Urgency are gone from the create form (still editable on the ticket itself).' },
    ],
  },
  {
    version: '3.0.54-preview',
    date: 'July 13, 2026',
    entries: [
      { type: 'new', html: '<strong>🛡️ Duplicate-burst guard</strong> — when the same requester files near-identical tickets within 15 minutes (like this morning’s MS Teams app storm: 12 copies of one request in 84 seconds), later copies are auto-linked as duplicates of the first and their AI runs are skipped. One visible request, one triage. Dismissals appear in the review queue’s Dismissed tab as “Duplicate”.' },
      { type: 'new', html: '<strong>🔄 Force-refresh button on the tickets page</strong> — next to the sort control: refetches the list and stat cards immediately, no waiting for the live stream or the update pill.' },
      { type: 'fixed', html: '<strong>🔍 Searching “#232558” now finds FreshService tickets</strong> — the leading # people copy from FreshService defeated the ticket-number matcher; bare numbers worked, hash-prefixed ones didn’t. Both work now, for FS ids and TP numbers alike.' },
    ],
  },
  {
    version: '3.0.53-preview',
    date: 'July 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>📸 New agents get their photo automatically</strong> — profile photos and office locations used to wait until an admin pressed “Sync Photos &amp; Locations” in Settings (new Accounting members showed initials for days). Every agent sync now fills in missing photos and locations from Entra on its own — the manual button remains for bulk refreshes and overwriting locations.' },
    ],
  },
  {
    version: '3.0.52-preview',
    date: 'July 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>⚠️ Auto-Categorize now warns about its after-hours blind spot</strong> — when Auto-Categorize is on but after-hours AI runs are off, the toggle shows exactly why overnight and weekend tickets stay uncategorized until the next business morning, and where to enable around-the-clock coverage (Settings → Urgent Escalation → Automatic urgent detection).' },
    ],
  },
  {
    version: '3.0.51-preview',
    date: 'July 12, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔢 The version badge tells the truth again</strong> — the in-app version and this changelog fell behind the last few releases (the badge said 3.0.47 while the app was at 3.0.50). Entries for those releases are below.' },
    ],
  },
  {
    version: '3.0.50-preview',
    date: 'July 12, 2026',
    entries: [
      { type: 'improved', html: '<strong>⏸️ Pending tickets pause the SLA clock</strong> — a ticket waiting on its requester no longer counts as overdue anywhere: no red chips on queue rows, the Due today / Overdue cards and filters count Open tickets only, SLA-breach workflow nags skip Pending tickets, and the Due column shows a calm “Paused” pill instead of a countdown.' },
      { type: 'improved', html: '<strong>🎯 SLAs are now defined per ticket type</strong> — Settings → Ticket Ops sets first-response/resolution clocks per type (a Major Incident can demand 30 minutes while a Case gets two days). The old one-size-fits-all scope is gone; existing clocks were carried over to every type unchanged.' },
    ],
  },
  {
    version: '3.0.49-preview',
    date: 'July 12, 2026',
    entries: [
      { type: 'new', html: '<strong>🏷️ Every workspace gets its own ticket types</strong> — Accounting tickets are finally a “Case”, IT gains “Major Incident”, and Settings → Ticket Ops → Ticket types lets admins describe each type (that description is exactly what the AI uses to classify), pick pill colors, set the default for new tickets, and map each type to FreshService — or keep a type Ticket Pulse–only. New FreshService types are detected automatically.' },
      { type: 'improved', html: '<strong>🤖 The AI classifies in your workspace’s language</strong> — type assessment now offers the AI only your workspace’s types with your descriptions; single-type workspaces skip the question entirely. FreshService type write-back is a per-workspace toggle under Settings → AI &amp; Routing.' },
      { type: 'new', html: '<strong>🔀 Workflows can route on ticket type</strong> — a new “Ticket type” condition in the workflow builder, with your workspace’s types as options.' },
    ],
  },
  {
    version: '3.0.48-preview',
    date: 'July 10, 2026',
    entries: [
      { type: 'new', html: '<strong>📞 Ticket source is now visible and editable</strong> — the new-ticket form and the ticket sidebar gained a Source field (Agent, Email, Phone, Walk-up, MS Teams, Portal) so walk-ups and phone calls are recorded as such.' },
      { type: 'improved', html: '<strong>🧹 QA 07-10 batch</strong> — “Delete all” pending reviews now shows a count and asks for confirmation in a proper dialog; the collapsed tickets-page rail is wider and clicking pins it open; wide tables pasted into notes no longer overlap the sidebar; the Analytics “Last 12 months” switch is pre-computed in the background instead of taking ~15 seconds; and a stray double space in “Reply to requester” is gone.' },
    ],
  },
  {
    version: '3.0.47-preview',
    date: 'July 10, 2026',
    entries: [
      { type: 'improved', html: '<strong>🎬 The ticket queue is properly live now</strong> — new tickets appear the moment they arrive (with their “AI choosing…” halo running), and changes to tickets you’re looking at apply in place. The refresh pill still collects changes on other pages, and got a cleaner compact look while we were at it.' },
      { type: 'fixed', html: '<strong>🎉 The assignee pop finally pops</strong> — when the AI’s pick lands, the assignee box now springs in with a lift and a green ring bloom. Two bugs hid it: the assignment’s arrival event fed the refresh pill instead of updating the row (so the flash never fired), and Windows’ “show animations” setting being off disables all app animations (it now shows a static green ring instead of nothing). The old row-wide flash and subject chip — which decorated the wrong thing — are gone.' },
    ],
  },
  {
    version: '3.0.46-preview',
    date: 'July 10, 2026',
    entries: [
      { type: 'new', html: '<strong>💰 AI Usage &amp; Cost dashboard</strong> — super admins get a new Settings section showing every AI call across all workspaces: estimated cost in CAD (configurable exchange rate), daily history, and breakdowns by workspace, operation, and model. Data goes back to late May.' },
      { type: 'improved', html: '<strong>⚡ AI costs cut with prompt caching</strong> — the assignment AI re-sends its instructions, tools, and conversation on every turn; those repeats are now served from Anthropic’s prompt cache at 90% off instead of full price. Expected to reduce input-token spend on the assignment pipeline — the biggest cost driver — by roughly 60–80%. Watch the “Served from cache” numbers climb on the new dashboard.' },
    ],
  },
  {
    version: '3.0.45-preview',
    date: 'July 10, 2026',
    entries: [
      { type: 'fixed', html: '<strong>✅ Closing FreshService tickets no longer fails with a cryptic error</strong> — FreshService requires a Department to close a ticket, and tickets without one failed with just “Validation failed”. Ticket Pulse now fills the Department in automatically from the requester’s profile and retries; when that’s impossible (shared-mailbox requesters with no department), the error now says exactly what’s missing and where to set it. All FreshService rejections now report the actual field instead of a generic message.' },
    ],
  },
  {
    version: '3.0.44-preview',
    date: 'July 10, 2026',
    entries: [
      { type: 'new', html: '<strong>🖼️ Directory photos for every conversation participant</strong> — everyone in a thread now gets their GAL photo, not just the ticket’s requester: cc’d colleagues, third-party repliers, and people on any of our domains (bgcengineering.ca / .com / .com.ca, cambioearth.com, …). Lookups fall back to a directory search for alias domains and external guests, and photos are cached so repeat visits are instant.' },
    ],
  },
  {
    version: '3.0.43-preview',
    date: 'July 10, 2026',
    entries: [
      { type: 'fixed', html: '<strong>👤 Known people no longer show as bare email addresses in conversations</strong> — when a colleague replied on someone else’s ticket (common with shared-mailbox tickets), the conversation showed their raw address like <i>jkugel@…</i> with a one-letter avatar, even though they exist in the system. The conversation now resolves every participant against the people directory — full name and proper initials — and a related fix stops the ticket requester’s name from ever being stamped onto a third party’s reply. Applies to all historical tickets immediately.' },
    ],
  },
  {
    version: '3.0.42-preview',
    date: 'July 10, 2026',
    entries: [
      { type: 'new', html: '<strong>👁️ Observe mode learns a middle setting: apply categories</strong> — a new carve-out toggle under Observe-Only Groups lets observed tickets receive the AI’s category (on the ticket and in FreshService via Auto-Categorize) while assignment, noise verdicts, and priority remain recorded-only suggestions. Turned on for Accounting’s AR observation: their tickets now get categorized from day one while a human still makes every assignment call.' },
    ],
  },
  {
    version: '3.0.41-preview',
    date: 'July 10, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📡 The queue now shows AI runs starting live</strong> — tickets picked up from the business-hours queue began their analysis silently (the “AI choosing…” treatment only appeared after a manual refresh, and you never saw the next ticket get picked up). Queue-claimed runs now announce themselves the moment they start, so the halo, the live chip, and the completion flash all play in real time again.' },
      { type: 'new', html: '<strong>📈 Live analysis progress on the chip</strong> — while the AI decides, the “AI choosing…” capsule now narrates where it is: <em>reading the ticket · step 2</em>, <em>matching skills · step 5</em>, <em>making the call</em>… updated in place with every analysis turn, no refresh needed.' },
      { type: 'improved', html: '<strong>⚡ Morning queue drains up to 10× faster</strong> — queued after-hours runs used to execute strictly one at a time (a 40-deep morning queue took the better part of an hour). The drain now runs up to 10 analyses in parallel per pass.' },
      { type: 'improved', html: 'The breathing violet halo on rows under AI analysis is a touch stronger so it actually reads as “in progress” (and respects reduced-motion preferences).' },
    ],
  },
  {
    version: '3.0.40-preview',
    date: 'July 10, 2026',
    entries: [
      { type: 'new', html: '<strong>🏷️ Auto-Categorize</strong> — a new toggle next to Auto-Assign: the AI’s category now flows to the ticket and FreshService even while the <em>assignment</em> decision waits for human approval. This also covers after-hours urgent-detection runs — since the AI classifies the ticket anyway while assessing priority, the category no longer waits for morning. Observe-only groups stay exempt, dry-run mode is respected, and each run shows exactly what was written (or would have been).' },
      { type: 'improved', html: '<strong>⚙️ AI &amp; Routing settings moved to Settings</strong> — the assignment pipeline configuration (auto-assign, auto-categorize, priority controls, excluded &amp; observe-only groups, sync mode, detection) now lives in <em>Settings → AI &amp; Routing</em>, next to AI Providers, instead of hiding as a tab inside Assignment Review.' },
    ],
  },
  {
    version: '3.0.39-preview',
    date: 'July 9, 2026',
    entries: [
      { type: 'new', html: '<strong>👁️ Observe-only mode for groups (mock mode)</strong> — in AI &amp; Routing settings you can now put specific FreshService groups under observation: the AI still analyzes every ticket and records what it <em>would</em> have done (suggested category, priority, assignee, even “this looks like noise”) in the review queue — but it changes nothing on the ticket. No assignment, no noise flag, no category stamps, no FreshService write-back. Built for onboarding new teams and mailboxes (hello, Accounts Receivable 👋): watch the AI for a couple of weeks, then let it act once you trust it. Manual actions are unaffected — approving a recorded suggestion still applies it.' },
    ],
  },
  {
    version: '3.0.38-preview',
    date: 'July 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🎯 Queue no longer shows a stale AI suggestion for tickets someone already grabbed</strong> — when an agent picked up a ticket in FreshService seconds around a sync write, Ticket Pulse could show “Suggested” with no assignee for up to 15 minutes (the AI itself correctly stood down — only the display lagged). The moment the AI discovers the ticket is already taken it now updates the assignee immediately, and opening any ticket pulls the live assignee from FreshService on the spot.' },
    ],
  },
  {
    version: '3.0.37-preview',
    date: 'July 9, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Hourly server crashes stopped (webhook failures)</strong> — the server was running out of memory and restarting every ~84 minutes, which dropped FreshService webhook deliveries and interrupted AI runs mid-flight. The memory ceiling is raised as an immediate stopgap, live leak instrumentation is in place to pin down the source, and every crash now logs its cause.' },
      { type: 'fixed', html: '<strong>Tickets that re-enter the queue get a fresh AI look</strong> — two IT tickets sat unassigned because the AI had dismissed them as noise weeks ago and the dismissal was later undone (reopened / un-flagged) — no trigger ever re-ran them. The safety-net sweep now detects that mismatch and re-runs the assignment, capped at two re-checks a day.' },
    ],
  },
  {
    version: '3.0.36-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'new', html: '<strong>👁️ Preview attachments without downloading</strong> — clicking any attachment now opens a preview window: PDFs in a full viewer, Word documents and Excel/CSV spreadsheets rendered inline, plus text files, images (with the existing zoom), audio and video. Files that can’t be previewed (PowerPoint, archives) get a clean download card, and a Download button is always in the corner. Attachment names and icons are also larger so files don’t get missed.' },
    ],
  },
  {
    version: '3.0.35-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'new', html: '<strong>📎 FreshService attachments now sync</strong> — files on FreshService tickets (invoices, screenshots, docs) never made it into Ticket Pulse; tickets showed “Attachments (0)” while FreshService had the file. Attachments now sync automatically: files on a conversation show <b>inline on that message</b>, files on the original email show under the description and in the sidebar (labeled “from FreshService”). Downloads fetch the file on first click and cache it, so nothing bloats storage for files nobody opens. Recent tickets were backfilled.' },
    ],
  },
  {
    version: '3.0.34-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🪞 “Mirror now” can no longer create duplicates</strong> — clicking it twice (or racing the background mirror worker) could create two FreshService copies of one Ticket Pulse ticket, and slow FreshService responses surfaced as a misleading “network error”. Mirroring is now fully idempotent (one mirror, guaranteed, no matter how many clicks), and when FreshService is slow the button reports “mirroring in the background” instead of erroring. The QA test duplicates were removed from FreshService.' },
      { type: 'fixed', html: '<strong>🔥 “Requester frustrated” now works on FreshService tickets</strong> — the sentiment classifier only ran for replies arriving through Ticket Pulse’s own mailbox, so tickets living in FreshService never got the red chip. New requester replies synced from FreshService now trigger the same classification.' },
      { type: 'fixed', html: '<strong>📱 Approvals page has its bottom navigation back on phones</strong> — it was the one page missing the mobile tab bar, leaving no way to navigate away.' },
      { type: 'improved', html: '<strong>🔄 “Sync now” from any page</strong> — the Live status popover now offers a Sync now button everywhere, not just on the Dashboard.' },
    ],
  },
  {
    version: '3.0.33-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>📧 Agents who reply by email no longer show as the requester</strong> — when an agent answered a ticket from their inbox (instead of FreshService), the synced message rendered on the requester side with a “From requester” tag. The conversation now checks <i>who</i> wrote the message against the team roster, not just which channel it arrived on — agent replies sit on the agent side with the right label. (And if a technician is genuinely the ticket’s requester, their messages correctly stay on the requester side.)' },
    ],
  },
  {
    version: '3.0.32-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>Write-back recovery no longer depends on sync-cycle luck</strong> — the retry for incomplete FreshService write-backs used to run only at the very end of a full sync cycle; a cycle that aborts (a deploy, a sync error) never reached it, which is why one assignment sat undelivered for 40 minutes today. Recovery now also runs on the assignment worker’s own 2-minute tick, which always completes.' },
    ],
  },
  {
    version: '3.0.31-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>🧹 No ticket left behind</strong> — the last gap in AI-run reliability: a ticket that never received a pipeline run at all (webhook lost and the poller’s cursor moved past it, e.g. during a deploy) used to wait until someone noticed. A safety-net sweep now catches recent unassigned tickets with zero runs every couple of minutes and queues them — with a 15-minute grace so the normal path always goes first, a 48-hour horizon so old backlog is never resurrected, and the usual dedupe guards so nothing runs twice.' },
    ],
  },
  {
    version: '3.0.30-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔁 FreshService write-backs retry themselves</strong> — when the AI picked a technician but FreshService’s API hiccuped on the hand-off (a 500/timeout), the decision stayed in Ticket Pulse and the ticket sat unassigned in FreshService. Transient write failures now retry automatically every sync cycle (for up to 24 hours) for assignments and classifications, not just noise dismissals.' },
    ],
  },
  {
    version: '3.0.29-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>♻️ Stuck AI runs now retry themselves</strong> — when a run is interrupted (server restart) or stalls out, the ticket used to wait until the poller happened to notice it again — sometimes hours, sometimes never. Recovery now re-queues the ticket immediately (picked up within ~2 minutes in business hours), with a 3-attempt cap so nothing can loop. Four invoice tickets stranded by this were re-queued as part of the fix.' },
    ],
  },
  {
    version: '3.0.28-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>👤 Agent replies now credited to the right person</strong> — replies synced from FreshService that were sent through a shared mailbox (like it@) sometimes showed a garbled name like <i>“Andrii Grynik” &lt;it@…&gt;</i> with a wrong avatar. The sync now reads the actual agent behind the reply, the conversation view resolves authors against the team roster (name <b>and</b> photo), and all ~1,400 affected messages from the last 90 days were repaired in place.' },
    ],
  },
  {
    version: '3.0.27-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>🎫 More room for tickets</strong> — on ticket pages the app navigation rail now tucks away into a slim tab at the screen edge (the tickets pages already have their own filter panel, so two side bars was one too many). Hover the tab — or tab to it with the keyboard — and the full navigation slides out; every other page keeps the rail exactly as before.' },
    ],
  },
  {
    version: '3.0.26-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🏷️ Auto-categorization back to full strength</strong> — some recent tickets were assigned but left uncategorized. Two causes, both fixed: the upgraded AI model sometimes skipped the category fields (they were technically optional — now the model <b>must</b> answer, and if it ever names a category without the ID, the server resolves it by name); and a FreshService group lookup inside the pipeline could hang behind the API rate limit, stalling entire runs until a watchdog killed them — that lookup is now time-boxed so runs always finish.' },
    ],
  },
  {
    version: '3.0.25-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>🧭 Settings page decluttered</strong> — the app-wide navigation rail no longer appears on the Settings page, whose own left section tree is all the navigation it needs. Everywhere else the expanding side rail stays exactly as it was.' },
    ],
  },
  {
    version: '3.0.24-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>🚀 Analytics is much faster — 90-day views included</strong> — three fixes under the hood: technician photos are no longer dragged through every ticket row (a 90-day load was hauling 150+&nbsp;MB per query because of embedded avatars), the seven analytics sections now share one ticket fetch instead of each re-reading the same rows, and results are cached briefly so revisits and range flips paint instantly (data refreshes in the background). A full 90-day load that used to time out now completes in a couple of seconds.' },
      { type: 'improved', html: '<strong>Analytics loads progressively</strong> — each tab appears as soon as its own data is ready instead of waiting for the slowest section, and if one section fails you get a small retry banner instead of a dead page.' },
      { type: 'improved', html: '<strong>🗂️ Cleaner category map for flat taxonomies</strong> — workspaces whose categories have no subcategories (like Accounting) no longer show a redundant full-size “No subcategory” tile inside every block; each category now renders as one clean tile.' },
      { type: 'improved', html: '<strong>Settings decluttered</strong> — the left settings tree is gone; sections now sit in one horizontal bar under the header, giving every panel the full width of the page.' },
    ],
  },
  {
    version: '3.0.23-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>⚡ Server slowdown fixed (memory leak)</strong> — two internal response caches kept every expired entry forever, so the server’s memory ballooned (over 1&nbsp;GB within minutes of starting under load) and everything got progressively slower — the sluggish loads and login timeouts some of you hit today. Caches now clean up after themselves and are hard-capped. If the app felt slow, it should feel dramatically snappier now.' },
    ],
  },
  {
    version: '3.0.22-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>⚡ FreshService write-backs no longer hang for minutes</strong> — changing status, assignee, priority, or category on a FreshService ticket (and sending replies/notes) used to wait at the <em>back</em> of the same queue our background sync uses, so during a busy sweep a single click could sit for 4+ minutes until the connection died with a generic “network error.” These user-facing calls now jump to the front of the FreshService queue and typically complete in a couple of seconds. If FreshService is genuinely saturated, you get a fast, honest “busy — nothing was changed, try again in a few seconds” instead of a dead spinner — and it really is safe to retry, because the request is guaranteed not to have been sent.' },
      { type: 'improved', html: 'Opening a FreshService-born ticket refreshes its conversation thread on the priority lane too, so new requester replies show up promptly instead of minutes later.' },
    ],
  },
  {
    version: '3.0.21-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'new', html: '<strong>🧠 New "AI &amp; Routing" tab on every ticket</strong> — the full story of how a ticket found its owner, in one place. An <strong>Assignment journey</strong> timeline shows who took it (self-picked, assigned, or automated), how long they held it, and who returned it to the queue — with a "returned N×" badge when a ticket bounced. Below it, <strong>every AI run</strong> on the ticket (not just the last few): expand any run to see who the AI considered with match scores and its reasoning, the pipeline stages it walked through, the model used, tokens and timing, write-back results, corrections, and why a re-run happened after a bounce. Deep links jump to the full run in Assignment Review.' },
      { type: 'improved', html: '<strong>Run details are reviewer-gated</strong> — agents and viewers see the journey timeline; the AI’s candidate reasoning is visible to workspace reviewers and admins.' },
    ],
  },
  {
    version: '3.0.20-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>🎯 Dashboard ticket links stay in Ticket Pulse</strong> — expanding a technician on the dashboard now opens tickets on <em>our</em> ticket page (number and subject both link there), instead of jumping straight to FreshService. FreshService is still one click away via the small ↗ icon next to each number — and on the ticket page itself — as we migrate off it over time.' },
    ],
  },
  {
    version: '3.0.19-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Dashboard stats band on smaller windows</strong> — the period numbers could overlap into an unreadable jumble on narrow desktop windows. The band now tightens itself below very wide screens (slimmer day bars, compact toggle, the goal label folds into the meter tick) and, when space truly runs out, wraps onto a clean second line instead of squashing the numbers.' },
    ],
  },
  {
    version: '3.0.18-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>➕ One clear way to create a workflow variant</strong> — “New variant” and “Duplicate” did nearly the same thing (blank draft vs. copied steps), so they’re now a single <strong>New variant</strong> button that opens a dialog: pick a <strong>name</strong> (a sensible one is pre-filled — edit it), choose <strong>Copy the selected workflow</strong> or <strong>Start blank</strong>, and confirm. Nothing is created until you say so — no more surprise “custom variant” drafts.' },
      { type: 'improved', html: '<strong>🗃️ Archived variants are findable now</strong> — the checkbox is now <strong>“Show only archived”</strong>: flip it and the list shows just your archived variants, each with an <strong>archived · date</strong> chip. Restoring one flips you back to the live list automatically.' },
      { type: 'fixed', html: '<strong>Collapse all actually collapses</strong> — the workflow list’s Collapse/Expand all now works against every trigger group (it used to silently do nothing while a search or filter was active, and its label flip-flopped). While you’re typing a search the button steps aside — search always shows matches.' },
    ],
  },
  {
    version: '3.0.17-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>🗂️ Accounting gets the full category editor</strong> — the Competencies → Categories tab in the Accounting workspace now uses the same hierarchical editor as IT: draft & publish, FreshService drift check & sync, and AI reclassification tools, replacing the old flat chip list. (The backend had supported this since the category reorg — the page just hadn’t caught up.) Which editor a workspace gets now follows the server’s capability flag instead of a hardcoded workspace check.' },
    ],
  },
  {
    version: '3.0.16-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>📐 Assignment queue, decluttered</strong> — the ticket title finally gets the room it deserves (roughly twice the width, wrapping to two lines when needed). Category is one clean line: the “Service Request” pill is gone (it said nothing — only incidents get a small <strong>INC</strong> chip), and the category-review flag shrank to an amber dot whose tooltip shows what the AI suggests instead. AI Suggestion and Assigned merged into a single <strong>Assignee</strong> column, just like the tickets queue: the current owner when there is one, otherwise the blue AI pick.' },
    ],
  },
  {
    version: '3.0.15-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>Version chip is back on the top bar</strong> — the little v-number next to the workspace switcher returned with the navigation redesign cleanup, and clicking it opens this changelog again. Phones get the same thing as a <strong>What&rsquo;s new</strong> entry in the More menu.' },
    ],
  },
  {
    version: '3.0.14-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>📊 Stats band, flattened</strong> — the dashboard&rsquo;s summary band is now one slim line: date controls, a mini bar-chart of the week (the bar shapes replace the old red/green trend arrows — hover any day for its count, holidays keep their dot), the period&rsquo;s numbers in clean type, the self-pick meter with a visible <strong>70% goal tick</strong>, and the view toggle. Half the height, same information, and clicking a day still jumps into it.' },
      { type: 'improved', html: '<strong>📱 Dashboard stats on phones: one glance, one tap</strong> — instead of a full screen of purple, phones get a compact summary strip (total, the week&rsquo;s shape, a self-pick ring) that opens a bottom sheet with the full breakdown: every stat, a tappable day grid, the self-pick meter with the team load mix, and the Daily/Weekly/Monthly switch. The team list now starts ~300px sooner.' },
    ],
  },
  {
    version: '3.0.13-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>🔁 Returned-ticket review loop</strong> — a ticket returned to the queue could re-appear in Assignment Review as a brand-new row every sync pass (one Accounting ticket collected nine duplicates overnight). Bounce detection is now deduplicated per actual return event: one review entry per return, ever.' },
      { type: 'fixed', html: '<strong>Honest bounce history</strong> — the review card no longer claims a ticket was “rejected by N successive auto-assigned technicians” when in reality one person picked it up and later returned it. Counts now come from real assignment history, and the story names who returned it, when, and whether they had picked it up themselves. Existing duplicate rows were collapsed and the surviving entries rewritten with the accurate history.' },
    ],
  },
  {
    version: '3.0.12-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'new', html: '<strong>🧭 Navigation, rebuilt</strong> — the crowded top banner is gone. Pages now live in a slim <strong>left rail</strong> that shows icons and expands with names when you hover it, so the top bar keeps only what changes: workspace, page name, live status and your account. There&rsquo;s room for every future feature without adding another mystery icon.' },
      { type: 'improved', html: '<strong>One status pill instead of five widgets</strong> — Live/Offline, last-updated time, background sync progress, the stop button and the sync actions all live in a single pill at the top right. Green means live; it turns blue with a progress ring while syncing and red when the connection drops. Click it for details, <em>Sync now</em> and <em>Full week</em>.' },
      { type: 'improved', html: '<strong>Real workspace switcher</strong> — the plain dropdown is now a proper menu showing each workspace with your role in it. The version chip moved into your account menu as “What&rsquo;s new”, which opens this changelog.' },
      { type: 'improved', html: '<strong>📱 More room on phones</strong> — the mobile top bar is gone entirely; the bottom tabs are the navigation, and the live/updated status moved into the <em>More</em> sheet. Pages start at the top of the screen now.' },
      { type: 'improved', html: '<strong>⌨️ Command palette grows</strong> — <code>Ctrl/Cmd + K</code> now also switches workspaces (“Switch to Accounting Team”), jumps to Approvals and Mail Workflows, and opens “What&rsquo;s new”.' },
    ],
  },
  {
    version: '3.0.11-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'new', html: '<strong>🎯 Pin a content source</strong> — Send email and Stage for approval steps can now choose exactly <em>which</em> step’s output they use (a specific LLM draft or a specific template), instead of “whatever ran last”. Build flows with multiple AI drafts and send the one you mean; a Template step can likewise pin which LLM draft feeds it. Pinned steps show a “from: …” caption on the canvas, and AI auto-send safety gates follow the pinned draft’s confidence.' },
      { type: 'improved', html: '<strong>Nothing changes unless you pin</strong> — existing workflows keep their exact behavior (latest output wins); the picker only appears when a flow actually has more than one content step to choose between. The editor and save both validate that a pinned step exists and runs earlier in the flow.' },
    ],
  },
  {
    version: '3.0.10-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'new', html: '<strong>➕ Create workflows from scratch</strong> — a real “New workflow” button: name it, pick a trigger from a plain-language picker (or start from the template gallery, now front and center), and get a draft to build on. Choose <strong>Sub-workflow</strong> to make a reusable flow that only runs when another workflow calls it. Triggers are also <strong>editable</strong> now — move a workflow to a different event without rebuilding it.' },
      { type: 'fixed', html: '<strong>🤖 AI first-reply draft template actually runs</strong> — a deep audit found the template was fully built but could never fire: after-hours routing silently suppressed it at night, and variant routing suppressed installed templates whenever a default workflow existed. Both fixed — email-free automation now runs around the clock and installed templates run alongside your default workflows. Tickets with a staged draft show a <strong>Draft</strong> chip right on the queue.' },
      { type: 'fixed', html: '<strong>“Stage for approval” publish error</strong> — staging a <em>templated</em> reply for human approval is now supported (not just LLM drafts), and failed saves finally tell you <em>which</em> rule broke instead of “definition is invalid”. The editor also flags the problem before you save.' },
      { type: 'new', html: '<strong>📨 Ticket source condition</strong> — workflows can route on how a ticket arrived: Email, Portal, Phone, API, Webhook or Agent-created — across both origins. Ticket Pulse–born tickets now record their channel (app, inbound email, API), ready for the portal and webhook intake we’re planning.' },
      { type: 'improved', html: '<strong>🗂️ Workflow list, redesigned</strong> — search-as-you-type, Enabled/Failing filters, an inline on/off toggle on every row, last-run health with relative times, and a pinned “needs attention” strip for failing workflows. The “Add step” palette is grouped with one-line explanations, and canvas nodes got a visual refresh.' },
      { type: 'fixed', html: '<strong>🔗 Link tickets by what you see</strong> — linking, duplicates and merges now accept TP-1042 / #231164 / plain numbers (workspace-scoped), with an error that names the ref when nothing matches. Suggestion chips fill the visible reference.' },
      { type: 'improved', html: '<strong>Internal notes: Quick notes only</strong> — the note composer no longer offers requester-facing reply templates; Quick notes are the internal canned layer.' },
      { type: 'improved', html: '<strong>Time tracking retired</strong> — the log-time card and API are gone (past entries stay readable in each ticket’s audit trail).' },
    ],
  },
  {
    version: '3.0.9-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>🧾 Accounting categories, rebuilt for AP</strong> — the Accounting workspace now runs on the team’s own 11 Accounts-Payable categories (Vendor Invoices, Payment Processing, Travel & Accommodation, Inbox Management, …) with no subcategories. All ~12,000 historical tickets were recategorized (deterministic mapping + AI for the ambiguous ones), technician skills were remapped, and FreshService’s lookup fields now offer exactly the new list.' },
      { type: 'improved', html: '<strong>Categories now visible in FreshService</strong> — every Accounting ticket’s Ticket Pulse category is written to the FreshService ticket itself (first full write-back), and the assignment pipeline keeps new tickets in sync automatically.' },
      { type: 'new', html: '<strong>Cleanup tooling</strong> — the FreshService integration can now delete custom-object records, so taxonomy changes can retire stale category records instead of leaving orphans behind.' },
    ],
  },
  {
    version: '3.0.8-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'new', html: '<strong>⌨️ Command palette</strong> — press <code>Ctrl/Cmd + K</code> anywhere: jump to a page, search tickets by subject/requester/number, and act on the ticket you’re viewing (assign to me, mark resolved, copy link — origin-aware). The queue also gets full keyboard driving: <code>j</code>/<code>k</code> move the peek, <code>Enter</code> opens, <code>x</code> selects for bulk actions.' },
      { type: 'new', html: '<strong>👀 Presence</strong> — see who else has a ticket open right now: an “also viewing” chip on the ticket header and a subtle dot on queue rows. Live and in-memory only — nothing is recorded and no durations are tracked.' },
      { type: 'new', html: '<strong>🔔 Outbound webhooks</strong> — integrations can subscribe to 8 ticket/approval events per workspace (created, status, assigned, replies, tags, approvals). Deliveries are HMAC-SHA256-signed JSON with retries and auto-disable after sustained failure; manage them (with a test ping) on Settings → API Keys, documented at <code>/api/v1/docs</code>.' },
      { type: 'new', html: '<strong>📎 Attachments on scheduled tickets</strong> — files added while scheduling are held in staging and attached to the ticket the moment it activates (mirroring to the FreshService copy as usual); cancelling the schedule cleans them up.' },
      { type: 'new', html: '<strong>🎭 Requester sentiment</strong> — a low-cost AI pass reads the requester’s own recent messages and flags the ticket <em>frustrated</em> or <em>positive</em> (neutral stays quiet), refreshing automatically when they reply. Usable as a Mail Workflows condition (<code>ticket.sentiment</code>) — e.g. escalate frustrated requesters. It describes the requester’s tone only, never agent performance.' },
      { type: 'new', html: '<strong>🧭 Similar tickets by content</strong> — the Related card gains an AI tier that finds tickets with similar wording (with a % match), and the duplicate/merge picker suggests likely targets as one-click chips. Suggestions are clearly labeled and never act on their own.' },
      { type: 'improved', html: '<strong>Peek & mobile parity</strong> — the peek preview shows tags, impact/urgency and merged-into state; mobile queue cards show tag chips; the create form takes tags and impact/urgency up front; the filter rail gains impact/urgency facets once the fields are in use.' },
      { type: 'improved', html: '<strong>Public approval page parity</strong> — the emailed approval page renders rich-text request notes and lets the approver write a formatted decision note.' },
      { type: 'improved', html: '<strong>Tag Demand analytics</strong> — a new Overview panel shows ticket volume by tag with tagged-coverage context.' },
      { type: 'improved', html: '<strong>Bulk edit grows tags & category</strong> — “everything matching this filter” actions now include add/remove tag and set category (TP-born).' },
      { type: 'database', html: '<strong>Database updates</strong> — new tables <code>scheduled_ticket_attachments</code>, <code>webhook_subscriptions</code>, <code>ticket_embeddings</code>; additive sentiment columns on tickets. All additive.' },
    ],
  },
  {
    version: '3.0.7-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Live rows now finish the story</strong> — when an AI assignment run completes, the assignee, category, and status on the queue row update in place the moment the write-back lands (a follow-up live event now fires after the sync, not just when the analysis ends).' },
      { type: 'improved', html: '<strong>Calmer change highlighting</strong> — the post-refresh flash no longer washes the whole row: a soft glow hugs just the subject line (blue for new tickets, sky for changed ones), and new rows slide in with a spring instead of popping.' },
      { type: 'improved', html: '<strong>Beefier update pill</strong> — the “N updates — refresh” pill is bigger and easier to hit, with a larger count badge.' },
      { type: 'improved', html: '<strong>Manual override, clarified</strong> — assigning someone while “AI matching…” is running takes precedence over the AI pick, and the run still finishes its category & priority detection (the chip’s tooltip now says so). Pipeline updates that land while the tab is in the background join the refresh pill instead of being lost.' },
    ],
  },
  {
    version: '3.0.6-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>🔔 Live updates you can actually see</strong> — the queue’s “N updates — refresh” pill grew up: it drops in with an animation, pulses so arrivals catch your eye, shows the count in a badge that pops as it climbs, sticks below the header while you scroll, and gives real click feedback (“Refreshing…” → “✓ Up to date”). Screen readers get announcements too.' },
      { type: 'improved', html: '<strong>✨ Smooth refresh with change highlighting</strong> — applying updates no longer snaps the list: new tickets arrive flagged <strong>NEW</strong> with a blue glow that fades over a few seconds, and tickets that changed (status, assignee, priority, activity) flash softly so you can see exactly what moved.' },
      { type: 'new', html: '<strong>🤖 AI assignment, visible live</strong> — while the auto-assignment pipeline is deciding a ticket (the 1–2 minutes after it arrives), its queue row glows with an animated indigo aura and an <strong>“AI matching…”</strong> chip. Click the chip to watch the run live or take over; assigning someone by hand still overrides the AI instantly. Rows update in place over the live connection — the aura appears when a run starts and resolves into a highlighted result when it lands, no refresh needed.' },
      { type: 'improved', html: '<strong>Quieter, cheaper live connection</strong> — AI pipeline chatter no longer inflates the update counter (it live-updates the affected row instead), background tabs skip refresh work entirely, and all the new motion respects your reduced-motion preference.' },
    ],
  },
  {
    version: '3.0.5-preview',
    date: 'July 8, 2026',
    entries: [
      { type: 'new', html: '<strong>🏷️ Tags</strong> — a full tag system for tickets of both origins (never written to FreshService): colored chips on the queue and ticket page, a tag facet in the filter rail (any/all + untagged), admin palette management with merge under Settings → Ticket Ops, tag conditions (<em>has any / all / none</em>) and add/remove-tag actions in Mail Workflows, and a Tags column in CSV export.' },
      { type: 'new', html: '<strong>🧬 Merge tickets</strong> — a true merge: the source conversation copies onto the target (original authors and timestamps), tags carry over, the source closes with a “merged into” banner and audit trail on both sides, with an optional requester notification. FreshService-born tickets can merge in as sources while FreshService keeps their record.' },
      { type: 'new', html: '<strong>☑️ Bulk edit everything matching a filter</strong> — “Select all N matching” extends bulk assign/status beyond the visible page (up to 500), with a server-verified count confirmation and a per-ticket failure report.' },
      { type: 'new', html: '<strong>🔑 API Keys settings page + fuller integration API</strong> — manage <code>/api/v1</code> keys with 8 individually-grantable scopes (notes, attachments, approvals and tags join read/write); machine-readable OpenAPI spec at <code>/api/v1/openapi.json</code> and a reference page at <code>/api/v1/docs</code>.' },
      { type: 'new', html: '<strong>Impact & urgency fields</strong> — optional Low/Medium/High pair on the ticket sidebar, usable in workflow conditions. Plus a <strong>Print</strong> button with a clean print layout.' },
      { type: 'improved', html: '<strong>Per-group categories</strong> — admins can map top categories to FreshService groups (Settings → Ticket Ops); category pickers then scope to the ticket’s group while unmapped categories stay visible everywhere.' },
      { type: 'improved', html: '<strong>Approval notes go rich-text</strong> — the request-approval composer supports formatting and the approver email renders it (placeholders still work).' },
      { type: 'improved', html: '<strong>First-response analytics unlocked</strong> — first-response times now populate from FreshService’s own stats on every sync; the Overview shows median/P90 with a coverage-gated reveal, plus a TP-born vs FS-born origin split. Run a backfill to fill history.' },
      { type: 'improved', html: '<strong>AI email hardening</strong> — internal notes can now inform AI-drafted emails but a new guard hard-blocks quoting them verbatim; per-tool usage indicators and a smoke script prepare the evidence-tools rollout.' },
      { type: 'fixed', html: '<strong>Sync resilience</strong> — a hung sync run can no longer silently stop ticket ingest (a 30-minute watchdog takes the lock over), and the recovery window can no longer be poisoned by unrelated background jobs — the cause of three backup-alert tickets sitting unassigned for 16 hours.' },
      { type: 'improved', html: '<strong>Attachments reach the FreshService copy</strong> — files uploaded to a TP-born ticket now mirror to its fallback copy as a private note (15 MB cap, best-effort).' },
      { type: 'database', html: '<strong>Database updates</strong> — new tables <code>ticket_tags</code> / <code>ticket_tag_links</code>; additive columns for approval rich notes and impact/urgency; a GIN index for activity lookups. All additive.' },
    ],
  },
  {
    version: '3.0.4-preview',
    date: 'July 7, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Requester replies from FreshService land here too</strong> — a background reconcile now imports incoming FreshService replies onto Ticket-Pulse-born tickets every few minutes (and on opening the ticket), and FreshService-born tickets refresh their thread on open. Imported replies fire the same workflow triggers as native ones.' },
      { type: 'fixed', html: '<strong>“Network error” on slow status changes</strong> — FreshService write-backs get a proper 90-second window (they were timing out at 30s while FreshService was still applying the change), repeating the same status is now a no-op instead of a second write, and if a write-back does fail the ticket refetches so you see the true state. (The duplicate “resolved” emails on #231648 came from FreshService reacting to the double transition — Ticket Pulse sent nothing.)' },
      { type: 'new', html: '<strong>Status dropdown on the queue</strong> — change status directly from the ticket list: Ticket-Pulse-born tickets confirm inline, FreshService-born ones go through the usual sync-confirm. Instant edits (status, priority, category) now show a toast with a <strong>5-second Undo</strong>.' },
      { type: 'new', html: '<strong>Quick notes</strong> — canned internal notes, managed under Settings → Ticket Ops and scoped to top-level categories, insertable from the composer’s Internal-note mode.' },
      { type: 'improved', html: '<strong>Approval managers beyond the member list</strong> — the manager picker now searches the whole directory, so admins and coordinators who aren’t technicians can approve too (decisions work via the emailed link for anyone).' },
      { type: 'fixed', html: '<strong>Category can be cleared again</strong> — setting a ticket back to Uncategorized sticks, even after an AI assessment (the legacy skill fields are cleared in lockstep).' },
      { type: 'improved', html: '<strong>Calmer reading</strong> — descriptions show in full by default (only genuinely long ones collapse), images attached to the description appear as a thumbnail strip right under it, broken <code>cid:</code> email images are dropped, and the queue’s type/category columns got even spacing.' },
      { type: 'improved', html: '<strong>Mobile</strong> — the bottom navigation bar now shows on all Tickets pages, the create-ticket bar stacks above it, and the composer toolbar wraps instead of overflowing the screen. Mail Workflows left Settings — its single home is the main-nav tab.' },
      { type: 'database', html: '<strong>Database updates</strong> — one new table (<code>quick_notes</code>); the approvals-v2 tables are now tracked migrations for deployment. All additive.' },
    ],
  },
  {
    version: '3.0.3-preview',
    date: 'July 7, 2026',
    entries: [
      { type: 'new', html: '<strong>⚙️ Workflow engine, grown up</strong> — Mail Workflows are now a real automation engine: a visual <strong>AND/OR condition builder</strong> (with nested groups, regex, and time-based operators), an <strong>N-way Branch</strong> node, a durable <strong>Wait/Delay</strong> node that survives restarts, <strong>webhooks</strong>, <strong>create child ticket</strong>, <strong>request approval</strong>, and <strong>run-workflow</strong> (reusable sub-workflows). Ticket updates can now assign (specific member, round-robin, or least-loaded), set category and group — origin-aware throughout.' },
      { type: 'new', html: '<strong>⏰ Time-based triggers</strong> — workflows can fire when a ticket sits unresolved for N hours, when an SLA is about to breach, or when it has breached. Plus a manual “run this workflow on this ticket” dispatch for admins.' },
      { type: 'new', html: '<strong>🤖 AI-drafted replies with human approval</strong> — workflows can stage an LLM-drafted reply on the ticket for an agent to <strong>approve &amp; send</strong>, edit in the composer, or dismiss. Auto-send emails carrying AI content respect a <strong>confidence bar</strong> and an <strong>always-human list</strong> (VIP/regulated requesters) — below the bar, the email becomes a staged draft instead of being sent or lost. Four <strong>installable workflow templates</strong> (first-reply draft, resolution summary, follow-up nudge, SLA-breach digest) install as disabled drafts.' },
      { type: 'new', html: '<strong>🧰 Ticket ops</strong> — <strong>SLA policies</strong> (per-priority clocks for Ticket-Pulse-born tickets), <strong>macros</strong> (one-click status/priority/note/reply bundles), <strong>custom fields</strong> (per-workspace, usable in workflow conditions), <strong>ticket links</strong> (duplicate/related/parent, with a mark-as-duplicate that resolves the source), and <strong>time tracking</strong> (log minutes, billable or not, from the ticket sidebar). New Settings → Ticket Ops section.' },
      { type: 'new', html: '<strong>📝 Summarize thread</strong> — one click on any ticket generates an AI summary for the handling agent: what happened, where it stands, suggested next steps, and open requester questions. Generated fresh each time, never stored — the conversation stays the source of truth.' },
      { type: 'improved', html: '<strong>Events that actually fire</strong> — status changes on FreshService-synced tickets, agent public replies, and internal notes now trigger workflows on both ticket origins; every registered event is regression-tested against the engine.' },
      { type: 'fixed', html: '<strong>LLM email never silently lost</strong> — if the AI times out or produces nothing, the workflow falls back to the configured template (or a minimal factual notice) instead of dropping the notification.' },
      { type: 'database', html: '<strong>Database updates</strong> — new tables for proposed replies, ticket links, SLA policies, macros and custom-field definitions; workflow runs gain durable-resume columns; tickets gain a custom-fields store. All additive.' },
    ],
  },
  {
    version: '3.0.2-preview',
    date: 'July 6, 2026',
    entries: [
      { type: 'improved', html: '<strong>The real assignee always shows in the queue</strong> — a ticket assigned in FreshService to someone who isn’t an active Ticket Pulse member (e.g. an external group we triage for) now shows that person by name and photo with a small <strong>read-only</strong> tag, instead of appearing unassigned or surfacing a stale “AI: …” pick.' },
      { type: 'improved', html: '<strong>“Handled in FreshService” flag</strong> — when a ticket is grabbed or reassigned in FreshService before (or over) the AI’s pick, the queue marks it with an amber badge; hovering shows who took it and who the AI would have chosen, and it links to the assignment history.' },
      { type: 'improved', html: '<strong>Quick-assign shows every AI candidate</strong> — the queue’s assignee dropdown now lists the 2nd and 3rd AI suggestions with match %, so you can approve a runner-up in one click. “Review…” still opens the full reasoning.' },
      { type: 'fixed', html: '<strong>Category sync to FreshService</strong> — Ticket Pulse Category / Subcategory now write to the FreshService lookup fields correctly instead of landing as “none”.' },
      { type: 'fixed', html: '<strong>Assignment write-back</strong> — unassigning a ticket now clears the assignee in FreshService too.' },
    ],
  },
  {
    version: '3.0.1-preview',
    date: 'July 5, 2026',
    entries: [
      { type: 'new', html: '<strong>🎫 Native ticketing — Ticket Pulse is now a ticketing system.</strong> Create, triage, reply to and resolve tickets right here. Tickets born in Ticket Pulse (<code>TP-####</code>) are fully editable and mirror to FreshService as a fallback copy; FreshService tickets keep syncing in and stay origin-aware (read-mostly, with a clear “FreshService owns this” banner). A full <strong>Tickets</strong> workspace — queue, filters, canned views, preview peek, bulk actions, inline edits and CSV export — sits alongside the analytics you already had.' },
      { type: 'new', html: '<strong>📥 Email channel</strong> — turn email into tickets and let replies update existing ones, per workspace, through Microsoft Graph mailboxes (multiple mailboxes supported). Agent replies and internal notes send from the real mailbox with proper threading.' },
      { type: 'new', html: '<strong>✅ Ticket approvals</strong> — route a ticket to an <strong>approval category</strong> and its managers decide (any one approves). A dedicated <strong>Approvals</strong> inbox with a live nav badge, approve / reject / request-clarification / resubmit, decision changes with justification, and a polished per-request timeline. Approvers decide in-app or via a personal magic link.' },
      { type: 'new', html: '<strong>📊 Analytics &amp; Insights</strong> — a new explorable analytics surface: Overview, Demand &amp; Flow, Team Balance, Quality, Automation Ops and Insights, plus an interactive <strong>Category / Subcategory map</strong> (treemap) with range-scoped pressure colouring. Deterministic and explainable — no black-box summaries.' },
      { type: 'new', html: '<strong>📎 Attachments &amp; images</strong> — drag-drop / paste files onto tickets, click inline <code>[Image: …]</code> references to open a zoomable preview lightbox, mark up screenshots with the built-in image editor, and have attachments mirror to FreshService too.' },
      { type: 'new', html: '<strong>🔌 Public integration API</strong> — a scoped <code>/api/v1</code> with per-workspace API keys for reading and creating tickets from other systems.' },
      { type: 'improved', html: '<strong>Tickets queue &amp; navigation</strong> — stat-card segments, a faceted filter rail with type-to-filter and <strong>saved views</strong> (personal &amp; shared), per-member counts (team-safe, non-ranked), density modes, a right-hand preview peek, and requester context with a clickable “N other tickets” jump to their history.' },
      { type: 'improved', html: '<strong>Conversation thread</strong> — a chat-style thread that separates replies, internal notes and forwards; approval events read as their own colour-coded cards; Ticket-Pulse-authored notes carry the app’s badge; admins can delete notes; and the whole thread got calmer spacing.' },
      { type: 'improved', html: '<strong>Local agents &amp; internal groups</strong> — create agents and groups that don’t live in FreshService, with membership, for native-only routing and approvals.' },
      { type: 'improved', html: '<strong>Mobile polish</strong> — the Tickets surfaces hold up on phones, with native bottom-sheet filters and safe-area-aware sticky bars.' },
      { type: 'fixed', html: '<strong>Conversation authors</strong> — notes and replies synced from FreshService now resolve to the matching Ticket Pulse agent (with photo), the requester, or “Ticket Pulse”, instead of showing “Unknown”.' },
      { type: 'database', html: '<strong>Database updates</strong> — new tables for native tickets and their threads, attachments, the FreshService mirror queue, mailbox connections, ticket approvals &amp; approval categories, saved filter views, internal groups, and the public API keys; tickets gain dual-origin fields. All additive — existing data and settings are preserved.' },
    ],
  },
  {
    version: '2.96',
    date: 'June 19, 2026',
    entries: [
      { type: 'new', html: '<strong>Incident vs Service Request assessment</strong> — assignment runs now save the LLM ticket-type decision and write the FreshService ticket type for the IT workspace alongside priority and category updates.' },
      { type: 'improved', html: '<strong>Assignment history</strong> shows the assessed ticket type, confidence/rationale, and FreshService type writeback status in run details, live results, and queue/history rows.' },
      { type: 'improved', html: '<strong>Workflow list scanning</strong> keeps trigger groups compact with clearer sub-headers, default/variant markers, and stronger selected-workflow highlighting.' },
      { type: 'fixed', html: '<strong>After-hours emails</strong> use the themed status text link, restore the redacted on-call phone number in previews, and keep narrow-client badge icons from clipping.' },
      { type: 'database', html: '<strong>Database updates</strong> add ticket type assessment fields on tickets and writeback audit fields on assignment pipeline runs.' },
    ],
  },
  {
    version: '2.95',
    date: 'June 13, 2026',
    entries: [
      { type: 'improved', html: '<strong>Refreshed top navigation</strong> — new line-art icons for Assignment, Mail Workflows, and Map, grouped into one frosted nav rail with the tools alongside. Hovering a destination lifts it with a soft glow and shows its name; the current page is marked with a “you are here” accent bar.' },
      { type: 'new', html: '<strong>Mobile bottom navigation</strong> — phones get a fixed, labeled tab bar for the main destinations (with a “More” sheet for the rest, workspace switch, and sign-out), replacing the cramped scrolling icon strip.' },
    ],
  },
  {
    version: '2.94',
    date: 'June 10, 2026',
    entries: [
      { type: 'new', html: '<strong>Agent notes for closure emails</strong> — the LLM generate step gains a <code>ticket.agentNotes</code> variable (recent private agent notes) so closure emails can summarize the fix. Gated by the “Private notes” toggle in LLM Context &rarr; Privacy &amp; redaction; the LLM summarizes, never quotes.' },
      { type: 'new', html: '<strong>Workflow editor quality-of-life</strong> — click the <strong>+</strong> on any connection line to insert a step between two nodes, use the new <strong>Undo</strong> button to restore accidentally deleted steps, and drag a node’s bottom dot to another node’s top dot to reconnect isolated blocks (with clearer, larger connection dots).' },
      { type: 'new', html: '<strong>Department filter in Workflow Audit</strong> — an “All departments” dropdown filters runs by the requester’s FreshService department/location (Brisbane, Calgary, Vancouver…).' },
      { type: 'fixed', html: '<strong>Duplicate closure emails suppressed</strong> — when a requester reply reopens a just-closed ticket and it is re-closed minutes later, the “Resolved or closed” workflow no longer runs twice (15-minute churn guard).' },
      { type: 'improved', html: '<strong>Urgent Escalation clarity</strong> — Add roster / Add self / Add supervisor now explain themselves on hover, provider readiness warnings are written in plain English, and unused channels (SMS / WhatsApp / Voice) can be paused per workspace to silence their warnings and skip them in sends.' },
      { type: 'improved', html: '<strong>Assignment nav icon</strong> uses the new person-and-ticket glyph and greys out like the other header icons when you are on the Assignment page.' },
    ],
  },
  {
    version: '2.93',
    date: 'June 9, 2026',
    entries: [
      { type: 'improved', html: '<strong>LLM Context page is now tabbed</strong> — the left-panel config opens under prominent <strong>Policy · Evidence · Privacy &amp; redaction · Tools</strong> tabs instead of one long scroll, while the preview panel stays on the right.' },
    ],
  },
  {
    version: '2.92',
    date: 'June 8, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Audit search by TP-NWF id</strong> now works — searching a run/audit id like <code>TP-NWF-1234</code> (or the bare number) finds the matching workflow run.' },
      { type: 'fixed', html: '<strong>Archived workflows</strong> no longer clutter the workflow filter dropdown in the audit bar (a currently-selected archived workflow stays visible, labelled “archived”).' },
      { type: 'improved', html: '<strong>LLM Context page</strong> left panel is reorganized into clearly separated sections — Policy, Evidence, Privacy &amp; redaction, and Read-only tools — instead of one dense stack.' },
      { type: 'improved', html: '<strong>Satisfaction metrics</strong> are clearer: “Satisfied (top-2-box)” is the happy-rating rate, while “Average score” is the mean (rarely 100%). Analytics now refresh immediately after feedback is added or removed.' },
    ],
  },
  {
    version: '2.91',
    date: 'June 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>Manage feedback submissions</strong> — Settings &rarr; Feedback now lists recent ratings with their ticket, score, and comment, and lets admins permanently delete any entry (handy for clearing test feedback).' },
    ],
  },
  {
    version: '2.9',
    date: 'June 8, 2026',
    entries: [
      { type: 'new', html: '<strong>Satisfaction analytics</strong> blend the new first-party feedback (1–5) with FreshService CSAT (1–4) on a unified 0–100% scale in Analytics &rarr; Quality — a top-2-box “satisfied” rate, first-party average, and a recent-feedback drilldown, always with response counts (N).' },
      { type: 'new', html: '<strong>Per-technician feedback</strong> adds a Feedback tab on the technician page showing first-party scores, top-2-box rate, and comments as a coaching / team-balance signal (never a leaderboard), always with N.' },
      { type: 'improved', html: '<strong>Resolved-ticket workflows</strong> now request feedback by default — newly created “Ticket resolved or closed” workflows include the “Give feedback” link automatically.' },
    ],
  },
  {
    version: '2.86',
    date: 'June 8, 2026',
    entries: [
      { type: 'improved', html: '<strong>Full feedback preview</strong> adds an “Open full preview” link in Settings &rarr; Feedback that opens the real page with your current (even unsaved) edits and theme — click the faces, type a comment, and submit to experience exactly what requesters see. Nothing is recorded.' },
    ],
  },
  {
    version: '2.85',
    date: 'June 8, 2026',
    entries: [
      { type: 'new', html: '<strong>Feedback page themes</strong> add six selectable looks for the satisfaction page — <strong>Earth Sciences</strong> (the new default), Clay 3D, Geometric, IT, Accounting, and Health &amp; Safety — each with custom rating artwork and a matching background, plus the original animated face as a Classic option.' },
      { type: 'improved', html: '<strong>Theme picker</strong> in Settings &rarr; Feedback lets each workspace choose its style with a live preview, and reserves a “Bring your own” slot for uploading your own background, logo, and rating images later.' },
    ],
  },
  {
    version: '2.8',
    date: 'June 7, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>First-party feedback page</strong> adds a branded, mobile-friendly satisfaction page where requesters rate their support on a playful 1–5 face that morphs from unhappy to happy and leave an optional comment — our own alternative to FreshService CSAT.' },
      { type: 'new', html: '<strong>Feedback page customization</strong> adds a Settings &rarr; Feedback tab to tailor the headline, intro, thank-you message, rating labels, comment prompt, logo, brand name, and accent colour per workspace, with a live preview.' },
      { type: 'improved', html: '<strong>“Give feedback” email link</strong> can be appended to any workflow email — ideal on resolved or closed notifications — and a new <code>{{ ticket.feedbackUrl }}</code> variable is available in templates.' },
      { type: 'database', html: '<strong>Database updates</strong> add per-workspace feedback page settings and a ticket feedback table capturing each 1–5 rating, a normalised 0–100 score, and an optional comment.' },
    ],
  },
  {
    version: '2.75',
    date: 'June 7, 2026',
    entries: [
      { type: 'improved', html: '<strong>Mail Workflow list redesign</strong> shows every workflow as an always-on card with run health, groups them by event with colour-coded icons, widens the list pane, and adds a prominent "now editing" header so the selected workflow is always clear.' },
      { type: 'improved', html: '<strong>Simpler workflow editing</strong> merges Save and Publish into one <strong>Save &amp; publish</strong> action, turns Enable and Mock into stable on/off switches, lets you rename a workflow inline, and always lists variants beneath their default.' },
      { type: 'improved', html: '<strong>Independent mock mode</strong> can now be armed on a disabled but published workflow, so it is already in safe test mode before you turn it live.' },
      { type: 'improved', html: '<strong>Toast notifications</strong> replace the inline status banners across every Mail Settings tab with modern, auto-dismissing toasts that no longer push the layout around.' },
      { type: 'improved', html: '<strong>Consolidated workflow health</strong> moves the warning bar and stat grid into a single status button with a popover, freeing editor space and keeping the full details one click away.' },
      { type: 'improved', html: '<strong>After-hours routing</strong> folds into the routing row instead of a separate banner, and after-hours workflows now carry a clear moon badge in the list for quick identification.' },
      { type: 'improved', html: '<strong>Email action buttons</strong> are refined into compact status, raise-urgency, and after-hours support links with a calmer palette and a navy emergency call-to-action.' },
    ],
  },
  {
    version: '2.66',
    date: 'June 1, 2026',
    entries: [
      { type: 'improved', html: '<strong>Mail Workflow workspace layout</strong> gives the editor more working room with a narrower inspector, collapsible workflow list, stronger selection state, smarter scrolling, and clearer after-hours labels.' },
      { type: 'new', html: '<strong>Email Branding blocks</strong> replace the single workspace signature editor with reusable headers and footers/sign-offs, including defaults, duplication, enablement, upload, preview, and per-workflow selection.' },
      { type: 'improved', html: '<strong>Send Email branding controls</strong> let each workflow include or skip the workspace footer, opt into a header, and fall back safely when a selected block is disabled or missing.' },
      { type: 'improved', html: '<strong>Mail Workflow action links</strong> now bundle selected status, raise-urgency, and after-hours support links into one helpful-links panel, with after-hours support controlled by the workflow toggle instead of current time.' },
      { type: 'improved', html: '<strong>Mock Audit review</strong> now shows context enrichment, read-only tool use, rendered email fields, recipients, and tool-call evidence in a more legible detail view.' },
      { type: 'improved', html: '<strong>Requester location context</strong> adds available Entra-backed requester profile fields to workflow variables and LLM evidence for location-aware generated mail.' },
      { type: 'fixed', html: '<strong>Send test to me</strong> lets admins email themselves the rendered mock result, including audit runs where live delivery was suppressed.' },
      { type: 'fixed', html: '<strong>Webhook-created ticket notifications</strong> now link requester details before workflow dispatch so after-hours sends do not skip because recipient context arrived late.' },
      { type: 'fixed', html: '<strong>Prompt editor typing</strong> no longer swallows spaces while composing normal text in the full-screen workflow editor.' },
      { type: 'database', html: '<strong>Database updates</strong> add requester profile/location fields for workflow variables and LLM context, plus reusable notification email branding blocks with legacy signature backfill.' },
      { type: 'security', html: '<strong>Mock replay remains requester-safe</strong>: test emails go only to the logged-in user, while internal tools, private notes, and provider details remain guarded from requester-facing output.' },
    ],
  },
  {
    version: '2.65',
    date: 'May 31, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>LLM evidence and read-only tools</strong> adds workspace policy modes for no extra evidence, a redacted evidence bundle, or that bundle plus approved Ticket Pulse evidence tools.' },
      { type: 'improved', html: '<strong>Mail Workflow LLM settings</strong> now separate workspace evidence, read-only tool use, source opt-outs, output-as-draft behavior, token limits, and failure handling with clearer labels.' },
      { type: 'improved', html: '<strong>Inline help</strong> adds clickable explanations for every LLM evidence mode, source, safety budget, claim guard, redaction/private-note control, tool, preview, and node-level setting.' },
      { type: 'security', html: '<strong>Requester-safe generation</strong> keeps tool names, provider/model details, audit wording, private-note references, and unsupported outage claims out of requester-facing email drafts.' },
      { type: 'database', html: '<strong>Database updates</strong> add notification LLM tool policy storage, workflow mock-mode audit fields, and ticket recipient email arrays needed by Mail Workflow previews and recipient context.' },
    ],
  },
  {
    version: '2.6',
    date: 'May 30, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>Mail Workflows</strong> adds workspace-scoped notification workflows for ticket arrived, assigned, reassigned, and resolved/closed events with drafts, publishing, preview, audit IDs, and SendGrid delivery.' },
      { type: 'new', html: '<mark>Major</mark> <strong>Public ticket status and urgency links</strong> give requesters branded pages for current status, assignee, timeline, ETA, business-hours urgency, and after-hours immediate support.' },
      { type: 'new', html: '<strong>Urgent Escalation settings</strong> moves after-hours escalation into main Settings with workspace rosters, selected users, active contact support, response-window copy, and auditable self-escalation events.' },
      { type: 'improved', html: '<strong>Workflow editor and preview</strong> now include a resizable inspector, richer variable picker, schema-aware LLM generation, live step audits, ticket filters, forced test action blocks, and test email diagnostics.' },
      { type: 'improved', html: '<strong>Settings refresh</strong> introduces the new polished settings shell, collapsible dock navigation, full editor entry points, and clearer workflow/action-link controls.' },
      { type: 'database', html: '<strong>Database updates</strong> add notification workflow storage, workflow run audit, email signatures, public ticket tokens, branding settings, urgent escalation policy, and public escalation event history.' },
      { type: 'security', html: '<strong>Safe rollout</strong> keeps workflow delivery disabled until a workspace admin publishes and enables a workflow; previews can be tested without emailing requesters.' },
    ],
  },
  {
    version: '2.55',
    date: 'May 29, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>Daily Review recommendation taxonomy</strong> now separates work into Prompt, Tools & Data, Categories, Agent Skills, and Dev / Policy so prompt-only edits do not hide missing tool or engineering requirements.' },
      { type: 'improved', html: '<strong>Tool-aware review guardrails</strong> give Daily Review and Opus consolidation the current assignment tool list, require prompt recommendations to declare required tool/data dependencies, and route missing capabilities into Tools & Data or Dev / Policy.' },
      { type: 'improved', html: '<strong>Review backlog and approval UI</strong> promotes the five recommendation categories with clearer tabs, compact status context, and legacy Process rows mapped into the new operational buckets.' },
      { type: 'database', html: '<strong>Production migration status</strong> is current. Migration 20260529000000_widen_assignment_pipeline_trigger_source is included in this branch, and Prisma reported no pending production migrations during release prep.' },
    ],
  },
  {
    version: '2.52.1',
    date: 'May 28, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Priority-change loop guard</strong> keeps external FreshService priority-change reassessments audit-only for native priority, preventing Ticket Pulse instances from fighting over Medium/High priority changes.' },
      { type: 'improved', html: '<strong>Webhook incident mitigation</strong> confirmed workspace webhooks can be disabled while scheduled polling continues as the reliability backstop.' },
      { type: 'improved', html: '<strong>Development sync safety</strong> keeps local backends from auto-starting scheduled FreshService sync unless ENABLE_SCHEDULED_SYNC=true is set.' },
      { type: 'database', html: '<strong>Database-safe hotfix</strong> contains no schema migration.' },
    ],
  },
  {
    version: '2.52',
    date: 'May 28, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>FreshService ticket webhooks</strong> add workspace-specific inbound endpoints so new and updated tickets can enter Ticket Pulse immediately instead of waiting for the next polling cycle.' },
      { type: 'improved', html: '<strong>Webhook setup in Settings and Assignment settings</strong> now shows the exact FreshService action URL, workspace slug, secret header, and JSON body needed for each workspace.' },
      { type: 'fixed', html: '<strong>Assignment polling remains the backstop</strong> while webhook-triggered tickets reuse the same sync, notification, noise, priority, and assignment pipeline checks as scheduled FreshService syncs.' },
      { type: 'database', html: '<strong>Database updates</strong> add workspace-scoped webhook configuration, hashed per-workspace secrets, and delivery audit counters. Migration 20260528070000_add_workspace_webhook_configs has been applied to production.' },
    ],
  },
  {
    version: '2.51.1',
    date: 'May 27, 2026',
    entries: [
      { type: 'fixed', html: '<strong>GPT-5.5 live pipeline streaming</strong> now shows visible transcript deltas and the processing KB counter during function-call turns, matching the Claude live analysis experience.' },
      { type: 'improved', html: '<strong>Live analysis status</strong> now names GPT or Claude based on the active provider attempt instead of always saying Claude.' },
    ],
  },
  {
    version: '2.51',
    date: 'May 27, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>Workspace AI provider failover</strong> lets assignment, review, competency, reclassification, calendar leave, and auto-response operations choose Anthropic or OpenAI with automatic retry on the alternate provider.' },
      { type: 'improved', html: '<strong>GPT-5.5 provider settings</strong> expose the approved OpenAI model, keep reasoning effort as the cost/quality control, and mark Claude Opus 4.8 as an expensive Anthropic option.' },
      { type: 'fixed', html: '<strong>OpenAI tool loops</strong> now preserve required Responses API reasoning items between function-call turns so GPT-5.5 assignment runs can continue after tool results.' },
      { type: 'fixed', html: '<strong>Legacy main Settings AI panels</strong> are greyed out with an in-development marker while the active provider controls live in Assignment settings.' },
      { type: 'database', html: '<strong>Database updates</strong> add workspace-scoped AI provider settings, health/attempt audit tables, provider metadata on AI run records, and migrate saved OpenAI model choices to GPT-5.5.' },
    ],
  },
  {
    version: '2.50',
    date: 'May 27, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>FreshService priority-change alerts</strong> detect external High/Urgent priority raises during sync and notify the assigned agent when their saved threshold and channels allow it.' },
      { type: 'improved', html: '<strong>Priority audit</strong> now includes FreshService priority-change events, delivery outcomes, skip reasons, and linked Ticket Pulse reassessment runs.' },
      { type: 'fixed', html: '<strong>FreshService handoff states</strong> show read-only/spam tickets as skipped and manually assigned tickets as handled in FreshService instead of false sync failures.' },
      { type: 'database', html: '<strong>Database updates</strong> add ticket priority event audit storage and connect notification deliveries to either pipeline runs or priority-change events.' },
    ],
  },
  {
    version: '2.49',
    date: 'May 26, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Incognito assignment runs</strong> keep API and SSE authentication after refresh by restoring the short-lived JWT from tab-scoped session storage.' },
      { type: 'fixed', html: '<strong>Dashboard and live pipeline streams</strong> no longer drop into 401 loops when App Service cookies are blocked by the browser.' },
      { type: 'database', html: '<strong>Database-safe release</strong> contains no schema migration.' },
    ],
  },
  {
    version: '2.48',
    date: 'May 26, 2026',
    entries: [
      { type: 'fixed', html: '<strong>Manual assignment re-runs</strong> now keep the live analysis stream open instead of falsely cancelling when the request body closes.' },
      { type: 'fixed', html: '<strong>Pipeline live view</strong> receives the final completion event reliably, preventing the empty “Claude is analyzing” state after a re-run starts.' },
      { type: 'database', html: '<strong>Database-safe release</strong> contains no schema migration.' },
    ],
  },
  {
    version: '2.47',
    date: 'May 26, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>Priority and alert audit</strong> adds a workspace review tab for priority decisions, FreshService priority writeback, after-hours assignment queueing, and notification delivery outcomes.' },
      { type: 'improved', html: '<strong>Run details</strong> now show priority writeback status and alert delivery evidence beside the assessed-priority rationale.' },
      { type: 'database', html: '<strong>Database-safe audit</strong> reuses pipeline run, step, ticket priority, and notification delivery records; no new schema migration is required.' },
    ],
  },
  {
    version: '2.46',
    date: 'May 26, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>After-hours urgent escalation</strong> lets each workspace decide whether Urgent priority-only after-hours tickets alert escalation recipients before assignment resumes.' },
      { type: 'improved', html: '<strong>After-hours priority processing</strong> now classifies and writes priority immediately, then queues full assignment for business-hours reassessment when the ticket is actionable.' },
      { type: 'improved', html: '<strong>Assignment queue visibility</strong> shows “Priority processed” badges so reviewed after-hours tickets are visible while still waiting for business-hours assignment.' },
      { type: 'fixed', html: '<strong>Noise dismissal</strong> now acts during after-hours priority checks and respects each workspace&apos;s existing auto-close setting instead of queueing non-actionable tickets.' },
      { type: 'database', html: '<strong>Database updates</strong> add workspace escalation policy fields and allow notification deliveries for workspace recipients without an assigned technician.' },
    ],
  },
  {
    version: '2.45',
    date: 'May 26, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>Priority Detection and Agent Alerts</strong> assess assigned-ticket priority, persist rationale/evidence, and queue agent notifications only when the saved threshold is met.' },
      { type: 'new', html: '<strong>Notification providers</strong> add global SendGrid, Twilio SMS, WhatsApp template, and voice setup with isolated live test actions for each channel.' },
      { type: 'new', html: '<strong>Agent notification preferences</strong> let agents opt into email, SMS, WhatsApp, or phone-call alerts after phone verification where needed.' },
      { type: 'improved', html: '<strong>Assignment prompts</strong> now include priority-specific handling guidance from the database-synced prompt source.' },
      { type: 'fixed', html: '<strong>Provider settings</strong> stay global instead of workspace-bound, Twilio tests no longer depend on SendGrid fields, and WhatsApp alerts use approved Twilio Content templates instead of free-form sends.' },
      { type: 'database', html: '<strong>Database updates</strong> add priority assessment fields, notification preference/delivery tables, and WhatsApp opt-in storage.' },
    ],
  },
  {
    version: '2.4',
    date: 'May 13, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>Category Map Explorer</strong> promotes the category/subcategory map into a dedicated expanded analytics route with preserved filters, new-tab access, timeline playback, and pressure/demand color modes.' },
      { type: 'new', html: '<mark>Major</mark> <strong>Agent Portfolio Heatmaps</strong> add a personal lens beside team-share mode so managers can see each agent&apos;s own category mix and hot spots.' },
      { type: 'improved', html: '<strong>Category map polish</strong> tightens treemap labels, borders, focus metrics, live effects, small-category handling, and agent lens readability.' },
      { type: 'improved', html: '<strong>Canonical analytics filters</strong> now keep fallback, unmapped, and duplicate parent rows out of the migrated IT treemap while preserving them for quality review.' },
      { type: 'fixed', html: '<strong>Assignment pickup reliability</strong> improves FreshService pickup handling, workspace-gated category writeback, and classification for assigned tickets missing category data.' },
      { type: 'security', html: '<strong>Daily Review and competency guardrails</strong> keep IT category suggestions, parent skill inference, and review rules scoped to the intended workspace and subcategory model.' },
      { type: 'database', html: '<strong>Database-safe release</strong> uses existing analytics and assignment tables; no new database migration is required for the expanded map experience.' },
    ],
  },
  {
    version: '2.3',
    date: 'May 10, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>IT Category/Subcategory Migration</strong> moves the IT workspace onto Ticket Pulse-owned category and subcategory fields while keeping FreshService synchronized through lookup fields.' },
      { type: 'new', html: '<mark>Major</mark> <strong>Category Intelligence Analytics</strong> adds a dedicated Categories tab with hierarchy maps, demand heatmaps, pressure bubbles, assignment-flow Sankey views, drilldowns, exports, and deterministic category insights.' },
      { type: 'new', html: '<mark>Major</mark> <strong>Category Reclassification Tools</strong> add preview/apply batches, cumulative review, unclassified-ticket targeting, larger batch support, rollback-ready audit records, and parent lookup sync.' },
      { type: 'improved', html: '<strong>Workspace-safe category filters</strong> now use the new category/subcategory model for migrated IT data while non-migrated workspaces stay on legacy category behavior.' },
      { type: 'improved', html: '<strong>Analytics visual polish</strong> improves the category map, chart labels, map borders, tooltip placement, assignment mix sizing, exports, and the Team Balance agent-focus controls.' },
      { type: 'improved', html: '<strong>Summit workshop follow-through</strong> adds the public summit report, feedback export and summary, logged-in category voting, better live feedback updates, reset handling, and cleaner facilitator controls.' },
      { type: 'fixed', html: '<strong>FreshService lookup writeback</strong> now handles Ticket Pulse category and subcategory lookup values using the correct lookup identifiers and reverse mapping.' },
      { type: 'fixed', html: '<strong>Category migration UX</strong> fixes cumulative preview batches, large apply requests, unclassified ticket targeting, toolbar clutter, and subcategory parent synchronization.' },
      { type: 'fixed', html: '<strong>Summit live sessions</strong> are more stable after resets, participant refreshes, header live-state updates, and activity clearing.' },
      { type: 'security', html: '<strong>Migration scope remains workspace-gated</strong>: IT uses the new hierarchy, future migrated workspaces can opt in, and legacy workspaces do not display subcategory intelligence prematurely.' },
      { type: 'security', html: '<strong>Competency self-service safeguards</strong> prevent agents from removing their own skills outside the intended approval and review paths.' },
      { type: 'database', html: '<strong>Database updates</strong> added Ticket Pulse skill/subskill fields, FreshService lookup-field defaults, skill hierarchy drafts, and ticket reclassification run audit storage.' },
    ],
  },
  {
    version: '2.2',
    date: 'May 4, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>BGC Engineering IT Summit Categories Workshop</strong> adds an IT-only facilitator app with live category editing, voting links, mobile voting, QR/fullscreen sharing, recent activity, rising ideas, and Excel/JSON export.' },
      { type: 'new', html: '<mark>Major</mark> <strong>Agent competency self-service</strong> lets SSO-matched agents review the full skill matrix, edit their own competency column, request increases or new skills, and undo pending requests.' },
      { type: 'new', html: '<mark>Major</mark> <strong>Competency Requests and AI Suggested Categories</strong> give admins approval queues for agent skill changes and AI-discovered category ideas with counters, search, filters, bulk actions, merge, reject, and approve workflows.' },
      { type: 'improved', html: '<strong>Assignment Review prompts</strong> now carry richer category and subcategory context, ticket notes, rejection signals, and five-level competency guidance so AI recommendations align with the current skills model.' },
      { type: 'improved', html: '<strong>Daily Review recommendation backlog</strong> now uses a staged workflow: pending review, approve or reject, consolidate grouped items, then mark recommendations ready to apply.' },
      { type: 'improved', html: '<strong>Workshop engagement</strong> adds smoother drag-and-drop feedback, collapsible sidebars, better toasts, live voter stats, countdown details, and extendable voting windows.' },
      { type: 'fixed', html: '<strong>Mobile voting and competency request UX</strong> fixes stuck priority sheets, clearer request feedback, top-level skill requests when no subcategory exists, and visible guidance when approval is required.' },
      { type: 'fixed', html: '<strong>Authentication payload size</strong> was reduced by keeping large agent photos out of auth tokens, preventing oversized SSO sessions and SSE failures.' },
      { type: 'security', html: '<strong>Agent self-service access</strong> is limited to users with a matched technician profile; non-admin agents can edit only their own competencies while viewing team context read-only.' },
      { type: 'security', html: '<strong>Approval controls</strong> keep competency increases, new skill requests, AI-suggested categories, and public summit voting behind scoped workflows instead of direct unrestricted changes.' },
      { type: 'database', html: '<strong>Database updates</strong> added summit workshop persistence, live voting state, competency change requests, request audit history, and AI-suggested category review support.' },
    ],
  },
  {
    version: '2.15',
    date: 'May 2, 2026',
    entries: [
      { type: 'new', html: '<mark>Major</mark> <strong>Shared Calendar Leave</strong> is now available for Accounting: connect the shared mailbox calendar, preview events, review uncertain names, and sync approved leave into availability.' },
      { type: 'new', html: '<mark>Major</mark> <strong>Preview + Haiku</strong> adds AI-assisted calendar classification with cached results, editable rules, aliases, ignore handling, and inline review actions before syncing.' },
      { type: 'new', html: '<mark>Major</mark> <strong>Per-workspace noise rules</strong> are live: IT keeps the existing defaults, while other workspaces can build their own focused rules without inheriting IT noise.' },
      { type: 'improved', html: '<strong>Noise rule testing</strong> now shows richer sample matches with requester/sender details, dates, ticket IDs, and status context.' },
      { type: 'improved', html: '<strong>Assignment Review and Daily Review</strong> received cleaner tabs, taxonomy review tables, compact recommendation rows, refreshed approvals, and clearer run details.' },
      { type: 'improved', html: '<strong>Analytics Team Balance</strong> now shows available weekdays and assignments per available day, using mailbox or Vacation Tracker leave as capacity context.' },
      { type: 'improved', html: '<strong>Mobile polish</strong> improves Dashboard, Timeline, Analytics, header actions, version badge spacing, and Daily Review layouts on smaller screens.' },
      { type: 'fixed', html: '<strong>Accounting assignment queue</strong> now loads from a fast database snapshot, avoiding long blank loads when FreshService reconciliation is slow.' },
      { type: 'fixed', html: '<strong>FreshService sync reliability</strong> improved for corrected assignments, finalization failures, stale queue entries, and noise-dismissal close payloads.' },
      { type: 'security', html: '<strong>Workspace isolation</strong> was tightened for noise rules and shared-calendar admin actions so workspace-specific settings stay scoped.' },
      { type: 'database', html: '<strong>Database updates</strong> added Graph shared-calendar leave source tables, rules, aliases, classification cache, and IT-only default noise scoping.' },
    ],
  },
  {
    version: '2.11',
    date: 'April 27, 2026',
    entries: [
      { type: 'new', text: 'Analytics and Insights adds Overview, Demand, Team Balance, Quality, Automation Ops, and Insights tabs.' },
      { type: 'new', text: 'Highcharts-powered visuals add clickable manager charts, agent timelines, quality distributions, pipeline health, sync failure trends, and insight severity.' },
      { type: 'new', text: 'Team Balance includes sortable columns, agent filters, technician selection, per-agent timelines, leave/WFH context, rejection rates, and top categories.' },
      { type: 'improved', text: 'Demand hotspots, Assignment Mix labels, chart spacing, and XLSX export were tightened for clearer operational review.' },
      { type: 'fixed', text: 'WFH no longer counts as leave days; WFH is tracked separately in Team Balance.' },
      { type: 'fixed', text: 'CSAT drilldown now shows recent survey responses when a range has CSAT data but no low-score tickets.' },
      { type: 'database', text: 'Analytics v1 is read-only and uses existing tables; no new analytics migrations were required.' },
      { type: 'security', text: 'Analytics endpoints are workspace-scoped, auth-protected, deterministic, and do not trigger FreshService writes or LLM summaries.' },
    ],
  },
  {
    version: '2.1',
    date: 'April 25, 2026',
    entries: [
      { type: 'new', text: 'Review now uses three focused tabs: Run Review, Recommendation Backlog, and Consolidation.' },
      { type: 'new', text: 'Run Review supports date ranges, compact paginated history, and the restored Opus review workflow.' },
      { type: 'new', text: 'Internal category and subcategory taxonomy is now independent from FreshService categories.' },
      { type: 'new', text: 'Assignment runs store internal category, subcategory, fit feedback, and taxonomy review signals on tickets.' },
      { type: 'improved', text: 'Backlog is split into Prompt, Tools & Data, Categories, Agent Skills, and Dev / Policy views with pending and approved lanes.' },
      { type: 'improved', text: 'Consolidation apply moved to the top action row and now shows applied-count confirmation.' },
      { type: 'improved', text: 'Skill and technician change reviews use compact matrix-style controls with dropdown selectors.' },
      { type: 'fixed', text: 'Consolidation refreshes immediately after apply and keeps the applied run visible.' },
      { type: 'fixed', text: 'FreshService closure sync handles missing required fields more defensively.' },
      { type: 'database', text: 'Added consolidation history, internal taxonomy hierarchy, ticket classification, and taxonomy-fit schema updates.' },
    ],
  },
  {
    version: '2.05',
    date: 'April 25, 2026',
    entries: [
      { type: 'new', text: 'Approved Recommendation Consolidation creates editable prompt, skill, technician, and process plans from approved Review findings.' },
      { type: 'new', text: 'Prompt comparison adds side-by-side diff review, editable draft text, block removal, restore, navigation, and undo.' },
      { type: 'improved', text: 'Recommendation Backlog uses compact pending and approved lanes with priority filters.' },
      { type: 'fixed', text: 'Opus consolidation streams now show live progress, KB counters, and stable heartbeat updates.' },
      { type: 'database', text: 'Added daily review consolidation runs, items, and event history tables.' },
    ],
  },
  {
    version: '2.04',
    date: 'April 24, 2026',
    entries: [
      { type: 'new', text: 'Dashboard, Assignment, and Timeline now share the same app header, background, and centered layout.' },
      { type: 'improved', text: 'Header navigation was simplified to Dashboard, Timeline, and Assignment.' },
      { type: 'improved', text: 'Workspace selection moved beside the logo; user identity moved to the avatar area.' },
      { type: 'fixed', text: 'Assignment queue tabs persist in the URL and no longer show duplicate in-page back buttons.' },
      { type: 'fixed', text: 'Stable scrollbar gutter prevents one-pixel layout shifts between queue tabs.' },
    ],
  },
  {
    version: '2.03',
    date: 'April 24, 2026',
    entries: [
      { type: 'new', text: 'Timeline shows handoffs, reassignments, returns, and ownership chains inline.' },
      { type: 'improved', text: 'Timeline picked logic includes historical handlers, not only the current assignee.' },
      { type: 'improved', text: 'Added a handoff visibility toggle for cleaner dense timelines.' },
      { type: 'security', text: 'Demo Mode now scrubs handoff actor names and avatar URLs.' },
    ],
  },
  {
    version: '2.02-preview',
    date: 'April 23, 2026',
    entries: [
      { type: 'new', text: 'Daily Review thread hydration now runs with bounded concurrency and optional cache preheat.' },
      { type: 'new', text: 'LLM review payloads include ticket description, requester, assignee, location, and timezone context.' },
      { type: 'fixed', text: 'Deployed missing Daily Review migrations that caused production review failures.' },
      { type: 'fixed', text: 'Decided status now prefers the live ticket assignee over stale run metadata.' },
      { type: 'database', text: 'Added Daily Review preheat configuration and deployed pending review progress migrations.' },
      { type: 'security', text: 'Daily Review supporting ticket IDs remain constrained to the workspace allow-list.' },
    ],
  },
  {
    version: '2.01-preview',
    date: 'April 23, 2026',
    entries: [
      { type: 'new', text: 'Assignment Review queue was rebuilt as a compact decision table with clearer status and decision columns.' },
      { type: 'new', text: 'Dashboard compact table gained sticky sortable headers and saved sort preferences.' },
      { type: 'new', text: 'Assignment Review supports configurable page sizes.' },
      { type: 'improved', text: 'Dashboard and Assignment controls were tightened for denser daily use.' },
      { type: 'fixed', text: 'Assignment Review pagination controls remain visible when page-size changes are available.' },
    ],
  },
  {
    version: '2.0-preview',
    date: 'April 23, 2026',
    entries: [
      { type: 'new', text: 'Ticket Pulse branding launched with logo, favicon set, background art, and themed icons.' },
      { type: 'new', text: 'Login and dashboard surfaces were redesigned around the new brand assets.' },
      { type: 'new', text: 'Brand mockup studio and asset generation scripts were added.' },
      { type: 'fixed', text: 'Assignment Review status filter now matches the visible “Status: any” selection.' },
    ],
  },
  {
    version: '1.9.89-preview',
    date: 'April 23, 2026',
    entries: [
      { type: 'new', text: 'Daily Review runs now execute in the background with DB-persisted polling progress.' },
      { type: 'new', text: 'Force Refresh Tickets can bypass cached FreshService thread data for fresh review context.' },
      { type: 'new', text: 'Review detail shows collection diagnostics and conversation coverage.' },
      { type: 'fixed', text: 'Removed the long-lived SSE path that failed under Azure App Service timeouts.' },
      { type: 'fixed', text: 'Manual reruns create separate review runs instead of overwriting the same day.' },
      { type: 'database', text: 'Added Daily Review run, recommendation, progress, and thread-entry schema support.' },
    ],
  },
  {
    version: '1.9.87-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'new', text: 'Daily Review can generate and persist meeting briefings for operations standups.' },
      { type: 'new', text: 'Briefing generation records model, token count, author, and timestamp metadata.' },
      { type: 'security', text: 'Briefing ticket references are filtered through the same workspace allow-list as recommendations.' },
      { type: 'database', text: 'Added meeting briefing fields to Daily Review runs.' },
    ],
  },
  {
    version: '1.9.86-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'new', text: 'Daily Review introduced prompt, process, and skill recommendations with approval workflow.' },
      { type: 'new', text: 'Recommendation Backlog added pending, approved, rejected, and applied lifecycle tracking.' },
      { type: 'new', text: 'Scheduled Daily Review can run automatically per workspace.' },
      { type: 'fixed', text: 'Cross-workspace ticket and technician references are filtered or redacted before LLM review.' },
      { type: 'fixed', text: 'Rebound metrics now count unique tickets instead of rebound events.' },
      { type: 'database', text: 'Added Daily Review settings, thread entries, review runs, and recommendation tables.' },
    ],
  },
  {
    version: '1.9.85-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'new', text: 'Added pipeline bypass visibility for tickets handled before analysis.' },
      { type: 'fixed', text: 'Picked up in FreshService counts now match their destination tab.' },
      { type: 'improved', text: 'Tile labels were clarified to separate AI, admin, and FreshService handling paths.' },
    ],
  },
  {
    version: '1.9.84-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'new', text: 'Profile photo on the "Most recent auto-assignment" card -- backend now returns techPhotoUrl alongside techName in the latestAutoAssignment payload, and the empty-state card renders the assignee\u2019s actual photo (with a small green check badge overlay). Falls back to a colored initials circle when photo is missing or fails to load. Matches the designer mockup' },
      { type: 'new', text: 'New TechAvatar component -- reusable avatar with optional badge overlay, three sizes (sm/md/lg), and Demo Mode-safe fallback (hides broken image so alt-text doesn\u2019t leak the real name). Used in the empty-state card today, can be reused elsewhere in the app later' },
      { type: 'fixed', text: 'Empty-state outcome cards now drill into PRECISE filters so the destination shows exactly the count the card promised. Auto-assigned by AI (21) lands on Decided > Via Pipeline > AI-only (21). Approved by you (4) lands on Decided > Via Pipeline > Approved-only (4). Picked up in FreshService (5) lands on Decided > Manually in FreshService (5). All four cards also nudge the time range to 24h so the rolling window matches today\u2019s bounds within ~95%' },
      { type: 'new', text: 'Decision sub-filter on Decided > Via Pipeline -- new "Decision" row appears below the Source row when viewing Via Pipeline, with All / Auto-assigned by AI / Approved by you pills. Set automatically when drilling in from the empty-state, but the user can toggle freely to switch between AI-only and admin-only views. Resets to All when switching primary tabs' },
      { type: 'improved', text: 'QueueTab gained an onTimeRangeChange callback prop so child components (the empty-state navigation in particular) can switch the parent-owned time range when drilling in. Previously the time range was a one-way prop with no upstream control' },
    ],
  },
  {
    version: '1.9.83-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'improved', text: 'Auto-Assign empty-state panel UI redesign -- modernized typography (serif headline for sophistication, big bold numbers for readability), glassmorphism dark-blue hero card for "Today" with gradient orbs and inner glow, white outcome cards with subtle drop shadows + colored left-border accents (replaced the pale green/yellow card backgrounds), refined small pills with icon chips, and cleaner activity item at the bottom. More negative space throughout. Visually distinct from the rest of the app while staying consistent with the existing tab/header styling' },
      { type: 'new', text: 'Outcome cards are now clickable -- Auto-assigned by AI / Approved by you both jump to Decided > Via Pipeline; Picked up in FreshService jumps to Decided > Manually in FreshService; Dismissed as noise jumps to Dismissed tab. The "Most recent auto-assignment" card already linked to the run detail page; now the entire card is the click target instead of just the small View link. Hover lifts the cards slightly so the interaction is obvious' },
      { type: 'improved', text: 'StatTile component refactored to support an optional onClick prop. When provided the tile renders as a button with focus styles, hover lift, and a subtle chevron that fades in on hover. When omitted (e.g. used as a static metric somewhere else in the app later) the tile stays a plain div. Backwards compatible' },
    ],
  },
  {
    version: '1.9.82-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'fixed', text: 'Auto-assigned tickets could get permanently stuck if the backend restarted at the wrong moment -- the pipeline updated the run record with decision=auto_assigned + decidedAt, then dispatched freshServiceActionService.execute() as a fire-and-forget promise. If the Node.js process restarted during the ~100ms window before that promise made its first DB write (e.g. backend deploy mid-pipeline), the FS sync never completed: our DB showed "auto-assigned to X" but the ticket sat unassigned in FreshService forever, with no error trail. Confirmed on prod: run #572 (Lucy MacKenzie / "Computer Mouse" -> Jo Chen) was created at 16:51:07 right after a v1.9.81 deploy and got stuck this way' },
      { type: 'new', text: 'New _recoverOrphanedSyncs() runs every sync cycle -- finds completed runs with decision=auto_assigned/noise_dismissed where decidedAt is set but syncStatus is still null or "pending" and decidedAt is older than 5 min (conservative threshold to avoid racing slow but in-flight syncs). For each orphan, re-invokes freshServiceActionService.execute() to push the assignment to FS and update syncStatus correctly. Self-healing -- no manual intervention needed for this class of failure going forward' },
      { type: 'improved', text: 'Stamp syncStatus=\'pending\' atomically with the decisionAt update -- gives the recovery sweep a clear "this run intends to sync" signal even before the fire-and-forget execute() call has its first chance to update the record. Successful syncs overwrite to \'synced\'/\'failed\'/\'skipped\'/\'dry_run\' as today; only crashed syncs leave it as \'pending\' for the sweep to pick up. Only set when a sync is actually expected (auto_assigned, or noise_dismissed when autoCloseNoise is on)' },
      { type: 'fixed', text: 'New findOrphanedSyncRuns() helper on assignmentRepository -- powers the recovery sweep. Conservative WHERE clause: status=\'completed\' AND decision IN (auto_assigned, noise_dismissed) AND syncStatus IN (null, \'pending\') AND decidedAt < (now - threshold). Returns just the IDs + decision + workspace context so the sweep can call execute() per orphan' },
    ],
  },
  {
    version: '1.9.81-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'fixed', text: '"Picked up in FreshService" tile severely undercounted -- it only counted pending_review pipeline runs whose ticket later got an assignedTechId, but the most common path (agent grabs the ticket in FS within the 30s window before our poll fires, so we never even create a pipeline run) was completely invisible. Verified on prod: 6 tickets today were assigned in FS without ever going through our pipeline. Reworked the metric to count tickets created today that ended up assigned, MINUS the ones we successfully assigned ourselves -- whatever\u2019s left was handled outside the pipeline. handledInFs went from 0 to 6 with no other changes' },
      { type: 'new', text: 'New "noise-filtered today" metric -- when a ticket matches a noise rule, our polling silently excludes it from analysis (correct default behaviour, but invisible until now). A user reported a ticket "Threat Intelligence" not getting auto-assigned; turned out to be over-matched by the security rule. Added today.noiseFiltered count to the queue-status response, surfaced as a small slate pill in the empty-state panel\u2019s process-state row with a tooltip pointing to the Noise Rules page if a ticket the admin expected to see auto-assigned is missing' },
      { type: 'improved', text: 'Updated the "Picked up in FreshService" tile sublabel from "agent grabbed it directly" to "assigned outside the pipeline" -- more accurate description now that the metric also covers tickets that were noise-filtered or assigned via FS automation routing rules' },
    ],
  },
  {
    version: '1.9.80-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'fixed', text: 'Auto-Assign empty-state stats are now honest -- the panel showed "1 auto-assigned out of 7 total tickets" but the visible tiles only added up to 3, because the approved/modified bucket (admin clicked approve in the app, which is a real outcome path) wasn\u2019t shown anywhere. Restructured the panel: the hero card now reports total tickets processed today as the headline, and a 4-tile outcome row breaks down the THREE distinct ways a ticket gets assigned -- "Auto-assigned by AI", "Approved by you", "Picked up in FreshService" (was "Handled in FS" sub-label) -- plus "Dismissed as noise" for the closure path. The math finally adds up' },
      { type: 'new', text: 'Rebounds-today metric -- the "In Progress" tile is a snapshot that easily misses brief rebound runs (LLM finishes in 30-60s), so a coordinator who happened to refresh between rebound start and finish would see 0 even when a rejection had just triggered re-routing. Added today.rebounds count (runs with triggerSource=rebound* OR reboundFrom set) to the queue-status response, surfaced as a small amber pill in the new "process state" row. Persists across refreshes so admins see what happened, not just what\u2019s happening this exact second' },
      { type: 'improved', text: 'Replaced the static 4-tile secondary row with a context-aware "process state" row that only renders pills for non-zero metrics (currently analyzing / rebounds today / needs your attention / queued for after-hours). When nothing\u2019s happening the panel stays focused on the outcome breakdown instead of drowning in greyed-out zeros' },
      { type: 'improved', text: 'Better terminology throughout the empty-state panel -- "Auto-assigned by AI" / "Approved by you" / "Picked up in FreshService" make the three distinct paths obvious at a glance. DRY-RUN badge moved into the "Auto-Assign is ON" pill in the header where it belongs, instead of buried in the hero sub-line. Excluded-group count moved into the explanatory text so the layout stays tight' },
      { type: 'improved', text: '1 new test (66 total) verifying the outcome buckets + handled-in-FS adjustment together account for every completed run \u2014 catches future drift where a new decision value gets added but isn\u2019t bucketed correctly' },
    ],
  },
  {
    version: '1.9.79-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'fixed', text: 'Auto-assigned and noise-dismissed runs silently vanished from the Decided / Dismissed tabs -- both tabs filter by sinceField=\'decidedAt\', but _executeRun never set decidedAt on pipeline-finalized decisions (only admin actions via /decide + /dismiss did). So runs with decidedAt=NULL never satisfied the 24h/7d/30d/All time-range filter, making them invisible to anyone trusting those tabs to be a complete picture. History tab still showed them because it queries createdAt, masking the issue. Root cause verified on prod: 1 of 2 auto_assigned runs and 26 of 28 noise_dismissed runs had decidedAt=NULL. Fix: _executeRun now stamps decidedAt=now() when decision is auto_assigned or noise_dismissed. Admin-triggered decisions unchanged (they already set decidedAt). pending_review stays NULL until an admin actually decides' },
      { type: 'fixed', text: 'freshServiceActionService.execute now clears decidedAt when downgrading an auto_assigned run to pending_review on preflight failure -- previously decidedAt stayed stamped from the original auto-assign, which would falsely surface the downgraded run in the Decided tab even though nobody had actually approved it' },
      { type: 'database', text: 'Migration 20260422200000_backfill_decided_at_auto_decisions backfills decidedAt=updatedAt for all historical auto_assigned + noise_dismissed runs that currently have decidedAt=NULL. Deliberately excludes pending_review (which should stay NULL). Already applied to prod before this release; run `prisma migrate deploy` on any other environments before deploying' },
      { type: 'improved', text: 'Extracted isPipelineFinalDecision() pure helper to assignmentDecisionRules.js with 5 unit tests covering auto_assigned, noise_dismissed, pending_review, admin-only outcomes (approved/modified/rejected), and defensive null/undefined/unknown handling. Suite total: 64 tests (was 59). Module coverage stays at 100%' },
    ],
  },
  {
    version: '1.9.78-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'new', text: 'Rich empty-state panel on the Review Queue when Auto-Assign is on -- the page used to render a sad "No tickets awaiting decision" placeholder when the queue was empty, which made it look like nothing was happening even though the pipeline was busy auto-assigning tickets in the background. Replaced with a hero stats panel showing today\u2019s auto-assigned count, plus a 4-tile breakdown (Handled in FS, Noise dismissed, Needed review, In progress), and a "most recent auto-assignment" preview strip with a quick link to the run detail. Includes a contextual mention of how many groups are excluded so the admin remembers why some tickets WILL still appear here. Old empty-state shows when Auto-Assign is off (no behavior change there)' },
      { type: 'new', text: 'GET /assignment/queue-status now returns autoAssign / autoCloseNoise / pipelineEnabled / dryRunMode / excludedGroupCount / today stats, all in one shot. Today stats are workspace-timezone scoped (so "today" matches what the coordinator considers the current shift) and cover totalRuns, autoAssigned, approved, handledInFs, noiseDismissed, manualReviewRequired, inProgress, queuedForLater, plus the most-recent auto-assignment preview' },
      { type: 'improved', text: 'Pure stats aggregation logic extracted to assignmentStatsAggregation.js (tallyGroupedRuns + adjustForHandledInFs) so the Prisma groupBy -> bucket mapping is unit-tested. 18 new tests covering empty/null inputs, all bucket assignments, mixed realistic days, and the handled-in-FS subtraction edge cases. Module at 100% line coverage' },
    ],
  },
  {
    version: '1.9.77-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'improved', text: 'Renamed the amber decision pill from "FS Manual" to "Handled in FS" -- the old label read like a field name from a form rather than a user-facing status, and the word "Manual" felt like the admin still had to do something. "Handled in FS" makes it clear that the work is already in motion outside the pipeline and no in-app decision is needed. Tooltip is unchanged ("Assigned in FreshService outside the pipeline \u2014 <tech>. AI suggestion left unresolved."). Applies to both the list view pill in Decided > Manually in FreshService and the header pill on the run detail page' },
    ],
  },
  {
    version: '1.9.76-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'fixed', text: 'Decided tab showed "Pending" instead of "FS Manual" for externally-assigned tickets once they closed -- the decision-label logic (getDisplayDecision in AssignmentReview + externallyAssigned check in PipelineRunDetail) had a status guard excluding Closed/Resolved/Deleted/Spam tickets, but the backend "outside_assigned" filter (that powers the "Manually in FreshService" sub-tab) had no such guard. So Closed tickets that had been manually assigned in FreshService appeared in the sub-tab but displayed the wrong label. Removed the status guard in both UI sites -- if a pending_review run has an assignedTechId, it\u2019s always "FS Manual" regardless of current ticket status. Keeps list view and detail view consistent' },
    ],
  },
  {
    version: '1.9.75-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'fixed', text: 'Excluded Groups picker showed "0 agents" for every group -- the backend was reading `g.agent_ids` from the FreshService /groups response, but FS actually returns group members under `members` (with separate `observers` and `leaders` arrays). The agent_ids field the code expected is a Freshdesk-ism that the Freshservice API has never populated on /groups responses. Picker now reads `members` with an `agent_ids` fallback for defensiveness, so counts render correctly (e.g. "Everyone IT" now shows 15 agents instead of 0)' },
      { type: 'fixed', text: 'Pre-existing FreshService preflight "incompatible_group" check was silently always-true -- same root cause: `if (group.agent_ids && !group.agent_ids.includes(agentId))` short-circuited to false on every call because agent_ids was always undefined, meaning the check never actually caught agents being assigned to groups they didn\u2019t belong to. Fixed to read `members` (with agent_ids fallback) so the preflight finally does its job. Low impact in practice because the LLM rarely recommended cross-group assignments, but closes a silent-failure hole for future cases' },
    ],
  },
  {
    version: '1.9.74-preview',
    date: 'April 22, 2026',
    entries: [
      { type: 'new', text: 'Per-group exclusion from auto-assignment -- Configuration > Excluded Groups (Manual Approval) lets admins pick FreshService groups (e.g. catch-all groups like "Everyone IT") that should always require manual approval, even when Auto-Assign is on. The LLM still produces a recommendation for each ticket; the admin just has to click approve in the Review Queue before it gets written back to FreshService' },
      { type: 'new', text: 'Live group picker in Configuration -- new section live-fetches the FreshService group list each time the config tab opens (GET /assignment/groups), shows agent count per group, and supports filtering when there are more than 8. Selections survive across sessions; if FreshService is unreachable the picker falls back to showing the currently-saved group IDs as opaque chips so the admin doesn\u2019t lose their choices' },
      { type: 'new', text: 'Manual approval banner on excluded-group runs -- when _executeRun downgrades an auto-assigned run to pending_review because the ticket\u2019s group is on the excluded list, PipelineRunDetail surfaces a blue "Manual approval required" strip near the top with the group context. Joins the existing amber rebound strip and red auto-fallback-exhausted strip introduced in v1.9.73' },
      { type: 'database', text: 'New migration 20260422000000_add_excluded_group_ids -- adds excluded_group_ids INTEGER[] NOT NULL DEFAULT \'{}\' column to assignment_configs. Already applied on prod before this release; run `prisma migrate deploy` on any other environments before deploying' },
    ],
  },
  {
    version: '1.9.73-preview',
    date: 'April 21, 2026',
    entries: [
      { type: 'new', text: 'Auto-fallback for rejected auto-assignments -- when an agent rejects an auto-assigned ticket (removes themselves in FreshService), the existing rebound flow now wires through end-to-end: the LLM gets explicit Rebound Context in its prompt, knows which agent rejected via the previouslyRejectedThisTicket flag from find_matching_agents, picks the next-best candidate while actively avoiding the rejecter, and the new assignee\u2019s agentBriefingHtml acknowledges the re-routing with a neutral "this ticket was returned to the queue" line (no naming the previous assignee, no mention of the algorithm). Up to 3 successive auto-fallbacks per ticket; after that a pending_review run is materialized for manual handling' },
      { type: 'new', text: 'Rebound Context block in the LLM\u2019s first user message -- _executeRun now loads reboundFrom from the run record (already persisted by syncService for v1.9.5+) and injects a "## Rebound Context" section telling the LLM which attempt this is, when the previous return happened, and how to handle the briefing. Previously this metadata sat on the run record but never reached the LLM, so it had to discover the rebound implicitly by noticing rejection flags on candidates' },
      { type: 'new', text: 'DEFAULT_SYSTEM_PROMPT learns about rebounds -- Step 4 (Find Matching Agents) instructs the LLM to exclude prior rejecters unless they\u2019re the only qualified option, and never make a rejecter the rank-1 pick if any alternative exists. Step 8 (agentBriefingHtml) instructs the briefing to start with a brief neutral acknowledgement when this is a rebound run, without naming the previous assignee or using the words "rebound", "bounced", or "rejected". A new needsPromptUpgrade detector + replaceAgentBriefingStep path auto-upgrades older published prompts on next run (preserves any custom Steps 1-7)' },
      { type: 'improved', text: 'Loop-guard exhaustion no longer goes silent -- when MAX_AUTO_REBOUNDS_PER_TICKET (3) is hit, _handleTicketRebound used to logger.warn and return, leaving the ticket invisible. Now it materializes a decision=pending_review run with triggerSource=rebound_exhausted, a synthesized "no candidates left to try" recommendation, and the latest reboundFrom snapshot, so the ticket appears in Awaiting Decision with a clear "needs manual handling" red strip' },
      { type: 'fixed', text: 'No more stuck "auto_assigned + syncStatus=failed" runs -- two failure paths previously left runs in a confusing dead state where the dashboard showed the ticket as assigned but FreshService was unchanged. (1) If the LLM ignores the rebound prompt and re-suggests the prior rejecter, _executeRun now downgrades to pending_review before the FS round-trip with an explanatory errorMessage. (2) If the FreshService preflight blocks the assign with already_rejected_by_this_agent / superseded_assignee / incompatible_group, freshServiceActionService now downgrades the auto-assigned run to pending_review (clearing assignedTechId) so it surfaces in Awaiting Decision instead of looking falsely successful. Manually-approved runs keep their original decision so the audit trail of admin intent stays intact' },
      { type: 'improved', text: 'Rebound context is finally visible in PipelineRunDetail -- amber strip near the top of the run detail page reads "Rebound #N \u2014 returned from <tech> at <time>" with a one-line explanation that the pipeline was re-run with explicit instructions to avoid the rejecter. Red strip variant for rebound_exhausted runs reads "Auto-fallback exhausted after N rebounds \u2014 needs manual review". Reuses the RotateCcw icon from the existing rejection metric on TechCard' },
    ],
  },
  {
    version: '1.9.72-preview',
    date: 'April 21, 2026',
    entries: [
      { type: 'fixed', text: 'Run Now on a queued ticket no longer disappears into a 5-second toast -- clicking Run Now in the "Queued for Business Hours" section now opens a slide-over with the live LLM analysis streaming in real time (text, tool calls, recommendation cards), the same view you get from the Manual Trigger panel. Closing the overlay doesn\u2019t cancel the run -- it continues server-side -- and the queue refreshes automatically so the row moves to Awaiting Decision (or Decided / Dismissed) without a manual reload' },
      { type: 'new', text: 'POST /assignment/runs/:id/run-now?stream=true -- new SSE streaming variant of the existing run-now endpoint that mirrors the /trigger?stream=true contract, so LivePipelineView could be reused unchanged. Falls back to the original fire-and-forget 202 response when stream=true is omitted (preserves the previous API contract for any other callers)' },
      { type: 'improved', text: 'When a queued run is auto-rejected at validation (e.g. ticket got assigned externally between queueing and Run Now), the SSE stream now emits an "error" event with code=skipped_stale and the reason text, so the live overlay can show "Skipped: Ticket already assigned to a technician" instead of dying on a 409 the EventSource can\u2019t read' },
      { type: 'improved', text: 'LivePipelineView gains three optional props (streamPath, skipExistingCheck, initialRunId) so it can be embedded in flows where the run has already been claimed server-side (run-now) without racing the "is there a recent run?" probe that exists for the manual-trigger flow' },
    ],
  },
  {
    version: '1.9.71-preview',
    date: 'April 21, 2026',
    entries: [
      { type: 'new', text: 'Sanitized agent-facing assignment notes -- the FreshService private note posted on auto-assign / approval no longer leaks our internal scoring (rank, score, confidence, "fairness", competing candidates, workload counts, proficiency levels, on-shift status, rebound history). The submit_recommendation tool now produces a separate agentBriefingHtml -- a short HTML message written directly to the assignee in plain language ("you\u2019ve handled similar VPN tickets recently") with allowed tags only (b, i, br, p, ul, li, a, h3) -- which is what gets posted to the ticket. The internal overallReasoning is preserved in the DB / admin UI for audit but never shipped to FS' },
      { type: 'new', text: 'Closure-notice rewriting for noise tickets -- when the pipeline auto-closes a ticket as non-actionable, the closing FS note is now an LLM-written closureNoticeHtml ("This appears to be an automated notification with no action required") instead of the raw classification + algorithmic reasoning that previously got posted' },
      { type: 'new', text: 'Public-note preview card on Assignment Review -- the run detail page (both pending-review and history tabs) now shows a green "What the agent will see" card with the rendered HTML, so admins can spot leaks before approving; falls back to an amber warning card on legacy runs without the new field, telling the admin a sync would use the old fallback so they can re-run' },
      { type: 'new', text: 'Half-day vacation leaves handled end-to-end -- VT marks partial-day leaves with isFullDayLeave=false and a startHour/endHour window, but we were collapsing them into a full-day row, which made the LLM assigner skip agents who were only out for the morning or afternoon. Sync now bucketises partial leaves into AM/PM by window-midpoint vs noon (09:00-13:00 = AM, 12:30-16:30 = PM); get_agent_availability emits HALF-DAY-OFF / HALF-DAY-WFH buckets with derived availabilityNote ("off this morning, available from 12:00 onward"); default prompt updated so half-day agents are treated as available for the other half' },
      { type: 'improved', text: 'Half-day cells in the dashboard mini-calendar render as split day-cells (top half = AM, bottom half = PM) with the ticket count overlaid; daily badge reads "OFF AM" / "WFH PM"; MonthlyCalendar leave counts are weighted (1 for full, 0.5 for half) and rendered as 1/2, 1 1/2, 2; cells use a vertical gradient that fades from the leave colour at the AM/PM edge through the midline so they no longer look unfinished' },
      { type: 'improved', text: '"FS Manual" badge for externally-assigned runs -- when a ticket is assigned in FreshService outside the pipeline, the run still has decision=pending_review technically, but no human action is needed in our app. List rows and the run detail header now render an amber "FS Manual" pill instead of yellow "Pending"; tooltip explains "Assigned in FreshService outside the pipeline -- <tech name>. AI suggestion left unresolved." Render-layer change only; the underlying decision data is unchanged so coordinators can still record their own decision later if they want to capture their assessment of the AI suggestion vs the actual external pick' },
      { type: 'fixed', text: 'Rebound dedup gap that produced two pending_review runs for the same ticket -- _handleTicketRebound\u2019s dedup check used getOpenPipelineRun, which only matches status IN (queued, running), so a pending_review run wasn\u2019t "open" by that definition and the rebound proceeded to create a second pending row (seen on prod ticket #219505, shown twice in Awaiting Decision). Fix: in the rebound path, after the in-flight dedup check and before creating the new run, mark any existing pending_review runs for the ticket as "superseded" with reason "Superseded by a newer rebound run after ticket was returned to the queue". Superseded runs still exist in the History tab for audit' },
      { type: 'database', text: 'New migration: add is_full_day, half_day_part, start_minute, end_minute columns to technician_leaves (additive, defaults preserve existing behaviour); run `prisma migrate deploy` before deploying this release' },
    ],
  },
  {
    version: '1.9.7-preview',
    date: 'April 21, 2026',
    entries: [
      { type: 'fixed', text: 'Demo Mode broken avatars -- getDemoAvatar() was using `(hashString(key) ^ seed) % files.length` where the XOR returns a SIGNED 32-bit int, so JS\u2019s sign-preserving modulo could produce a negative index and the URL became /demo-avatars/undefined; the broken <img> then rendered the alt text which leaked the (real or fake) name. Fixed by forcing unsigned with `>>> 0` before the modulo; added a 1000-key probe in the smoke test so this never regresses' },
      { type: 'fixed', text: 'Demo Mode name leaks in Assignment Review and Timeline Explorer -- the AI Suggestion column was rendering `recommendation.recommendations[].techName` and the timeline rows were rendering `ticket.assignedTechName`, neither of which were in the scrubber\u2019s NAME_KEYS set, so real technician names were displayed even with Demo Mode on; added techName, technicianName, assignedTechName, _techName, currentHolderName, holderName, pickerName, fromTechName, toTechName, rejectedByName, lastHolderName, previousHolderName' },
      { type: 'improved', text: 'Defensive image fallback in Demo Mode -- TechCard, TechCardCompact, and TimelineTicketRow now hide the <img> on load error instead of letting the browser show its broken-image placeholder + alt text; ensures any future bad avatar URL fails to initials gracefully without leaking the technician name' },
    ],
  },
  {
    version: '1.9.6-preview',
    date: 'April 21, 2026',
    entries: [
      { type: 'new', text: 'Demo Mode for screen recordings -- one-click toggle in the Dashboard header anonymizes every sensitive string on screen (technician names, requester names, emails, office locations, ticket subjects, computer names, internal domains) so you can record training videos without manual editing; persists in localStorage so it survives page refreshes' },
      { type: 'new', text: 'Stock face avatar pool -- 50 photo-realistic corporate headshots generated with Gemini 3 Pro Image (Nano Banana Pro) bundled under /demo-avatars/; technician profile photos are deterministically replaced from the pool when Demo Mode is on, with a Reshuffle option in the toggle dropdown to mid-session re-randomize the roster' },
      { type: 'new', text: 'Per-session deterministic identity mapping -- the same real person always maps to the same fake person within a recording (no flicker between pages or live updates), but a brand new browser tab/recording starts with a fresh roster; uses a sessionStorage seed + Mulberry32 PRNG so identities are reproducible without any persistent storage of the mapping itself' },
      { type: 'new', text: 'DEMO MODE banner -- amber pill fixed to the bottom-right of every page when Demo Mode is on, so you never accidentally record real data thinking the toggle was active' },
      { type: 'improved', text: 'Single-chokepoint anonymization -- axios response interceptor and SSE event handler both route data through a recursive scrubber when Demo Mode is on, so all pages (Dashboard, Technician Detail, Timeline Explorer, Assignment Review, Visuals, Settings) pick up the scrub automatically with zero per-page changes' },
      { type: 'improved', text: 'Smart subject scrubbing -- ticket subjects are processed through an ordered regex pipeline (emails -> computer names -> internal domains -> known locations -> known people -> trigger-based generic name catcher) that preserves tech jargon like "Significant Anomaly" or "Application or Service Principal" while still catching unfamiliar names from "New Hire: <X>" / "involving <X>" / "for <X>" patterns' },
      { type: 'improved', text: 'Map view location remap -- when Demo Mode is on, agent.location values are swapped to other valid Canadian cities (Halifax, Winnipeg, Hamilton...) that already exist in the Visuals page office lookup, so map pins move to plausible-but-different cities automatically without any map code changes' },
      { type: 'improved', text: 'Timezone city scrubbing -- IANA timezones like America/Toronto are remapped to other valid IANA names (America/Halifax, America/Phoenix...) so the city portion of the timezone string no longer leaks the technician\u2019s real office while date math continues to work normally' },
    ],
  },
  {
    version: '1.9.5-preview',
    date: 'April 17, 2026',
    entries: [
      { type: 'new', text: 'Assignment bounce tracking -- new ticket_assignment_episodes table captures every ownership period per ticket (who held it, how it started, how it ended); "self-picked" semantics now reflect the current owner, so if a tech picks then drops a ticket the next holder gets correct attribution' },
      { type: 'new', text: 'Rejected (Rej) metric on technician cards -- red badge with RotateCcw icon appears when a tech has rejected tickets in the last 7 days; tooltip shows 7d / 30d / lifetime counts; click the badge to drill into the list' },
      { type: 'new', text: 'Bounced tickets tab on technician detail -- new tab shows every ticket this tech picked up and put back in the queue, filterable by 7 days / 30 days / lifetime, with the current holder and hold duration for each' },
      { type: 'new', text: 'Handoff history strip on run-detail page -- horizontal timeline above the recommendation cards shows every pickup/rejection/reassignment chain for the ticket, so coordinators see at a glance who held it and why it came back' },
      { type: 'new', text: 'Live freshness check for pending runs -- the review page now re-queries FreshService when you open it and surfaces warnings: "assignee changed", "recommended tech already rejected this ticket", "tech is not a member of the ticket group"; admins get a "Refresh & re-rank" button to supersede stale runs with a fresh pipeline' },
      { type: 'new', text: 'Preflight validation on FreshService write-back -- before approving a recommendation, the backend checks live FS state and blocks with clear reasons (superseded_assignee, incompatible_group, already_rejected_by_this_agent); force flag available to override when needed' },
      { type: 'new', text: 'Historical episode backfill endpoint -- new POST /api/sync/backfill-episodes for admins to populate the episodes table with up to 180 days of FreshService activity history; existing admin Backfill panel now also writes episodes automatically' },
      { type: 'improved', text: 'Shared FreshService rate limiter -- single token-bucket queue on FreshServiceClient caps at 110 req/min, adapts to x-ratelimit-remaining header, and honors Retry-After on 429s; replaced per-callsite throttling that was causing overlapping retries and bursts across workspaces (dev testing: rate-limit hits dropped 99.8%, from 1,843 to 3)' },
      { type: 'improved', text: 'Full FreshService error body captured -- failed syncs now persist the complete FS validation error (errors[] array) in syncPayload.freshserviceError instead of discarding it, making it obvious why a sync failed' },
      { type: 'improved', text: 'LLM rejection awareness -- find_matching_agents tool now annotates each candidate with previouslyRejectedThisTicket and rejectedAt, giving the recommendation prompt a soft signal to avoid re-suggesting an agent who already bounced the ticket' },
      { type: 'improved', text: 'New ticket_activities event types -- sync now writes real FreshService events (self_picked, coordinator_assigned, rejected, reassigned, group_changed) with the actor name, replacing the previous "System" placeholder; foundation for future per-ticket activity timeline views' },
      { type: 'improved', text: 'Diagnostics endpoint -- GET /api/sync/rate-limit-stats returns current FreshService budget, queue depth, current min-delay, and slowdown status for real-time observation of the limiter' },
      { type: 'fixed', text: 'Vacation Tracker in-place modification bug -- when a user edited an existing VT leave in place (same leave ID, different dates -- e.g. moved WFH from Thursday to Friday), the old date rows were orphaned and the user appeared on leave for both days; deleteStaleLeaves now keys on (vtLeaveId, leaveDate) tuples so modifications properly clear stale days' },
      { type: 'fixed', text: 'Assignment approval race condition -- run #340 style failures (approving a recommendation after the ticket was self-picked then rejected outside the pipeline) now caught at preflight with a specific error code instead of silently failing with "Validation failed" from FreshService' },
      { type: 'fixed', text: 'Sync missed intermediate assignment changes -- previous sync filter only fetched FS activities when the ticket was currently assigned, so a brief pick-and-drop window between polls would never be recorded; filter broadened to also refetch when FS updated_at > our local timestamp or the ticket has an active pipeline run' },
      { type: 'database', text: 'New migration: ticket_assignment_episodes table (PK id, FK ticket_id/technician_id/workspace_id, started_at, ended_at, start_method, end_method, unique (ticket_id, started_at)); new columns on tickets (rejection_count, group_id); new index on ticket_activities(activityType); run `prisma migrate deploy` before deploying this release' },
    ],
  },
  {
    version: '1.9.4-preview',
    date: 'April 12, 2026',
    entries: [
      { type: 'new', text: 'App-assigned ticket tracking -- dashboard now distinguishes tickets assigned by Ticket Pulse (via FreshService API) from self-picked and coordinator-assigned tickets; new "App" stat with Bot icon appears on TechCard, TechCardCompact, and dashboard header when app assignments exist' },
      { type: 'new', text: 'Service Account Names setting -- configurable comma-separated list of FreshService agent names used by the app (Settings > FreshService Configuration); assignments by these agents are counted as "App Assigned" across daily, weekly, and monthly views' },
      { type: 'new', text: 'Stacked bar visualization updated -- Self-Picked vs Assigned bar in technician detail now includes a sky-blue "App" segment between Self (blue) and Assigned (gray) when app assignments are present' },
      { type: 'improved', text: 'Dashboard stat cards -- new "App" card with Bot icon in the header stat bar (sky-blue theme), shown conditionally when there are app-made assignments; legend updated to distinguish "App = App Assigned" from "Asgn = Coordinator Assigned"' },
      { type: 'improved', text: 'Stats calculator refactored -- all stat functions (daily, weekly, monthly, technician detail, dashboard aggregate) accept a serviceAccountNames parameter and produce separate appAssigned counts; case-insensitive matching for service account names' },
      { type: 'improved', text: 'Frontend filter recalculation -- search and category filters correctly recalculate app-assigned counts using the serviceAccountNames from the API response; daily breakdown grids include appAssigned per day' },
      { type: 'improved', text: 'Dashboard header clickable day overview tiles for technician navigation' },
      { type: 'improved', text: 'Assignment queue UX -- Status and AI Suggestion split into separate columns; row opacity no longer dims the quick-approve popover' },
      { type: 'improved', text: 'Calibration UX polish -- prompt-only mode for quick runs, cancel button for stuck runs, smart auto-scroll, SSE heartbeat to prevent Azure timeouts, KB progress streaming, and draft prompt delete support' },
      { type: 'fixed', text: 'Deleted/spam ticket reconciliation -- tickets that vanish from FreshService list API due to soft-delete or spam flagging are now detected and marked correctly during sync' },
    ],
  },
  {
    version: '1.9.3-preview',
    date: 'April 9, 2026',
    entries: [
      { type: 'new', text: 'Calibration Run system -- kick off an automated self-improvement process over a selectable date range that classifies every assignment outcome (top recommendation, in pool, or outside pool), analyzes patterns in mismatches and admin feedback to generate a draft prompt update, and runs targeted competency re-evaluation for technicians with discrepancies' },
      { type: 'new', text: 'Calibration tab in Ticket Assignment (admin-only) -- date-range picker with presets (last 2 weeks, last month, last 3 months), live streaming progress through data collection, prompt analysis, and per-tech competency phases, and a history list of past calibration runs' },
      { type: 'new', text: 'Outcome classification engine -- auto-compares ticket.assignedTechId (from FreshService sync) against pipeline recommendation pool to determine if the actual assignee was the top recommendation, in the pool, or outside the pool entirely' },
      { type: 'new', text: 'Prompt self-improvement -- calibration LLM analyzes outcome-3 cases and admin decision notes to find routing patterns, then generates a complete updated assignment prompt saved as a draft version for admin review in Prompt Manager' },
      { type: 'new', text: 'Calibration-driven competency updates -- technicians who were assigned tickets outside recommendations or whose top-recommendation was repeatedly overridden are flagged and run through the existing competency analysis pipeline with enriched calibration context' },
      { type: 'new', text: 'get_calibration_signals competency tool -- new tool available during calibration-triggered competency analysis that surfaces the specific assignment signals (tickets handled outside recs, tickets where tech was recommended but passed over) for the technician being analyzed' },
      { type: 'improved', text: 'Shared SSE streaming infrastructure -- extracted readSSEStream utility and useStreamingFetch hook from duplicated fetch/reader/buffer code; LivePipelineView, CompetencyManager, and CalibrationManager all share the same SSE plumbing' },
      { type: 'database', text: 'New migration: calibration_runs table for tracking calibration run state, outcome classifications, prompt findings, and competency update progress; run `prisma migrate deploy` before deploying this release' },
    ],
  },
  {
    version: '1.9.2-preview',
    date: 'April 8, 2026',
    entries: [
      { type: 'improved', text: 'Assignment pipeline audit hardening -- end-to-end review of queue, decision, sync, and polling flows closed multiple state gaps so the pipeline behaves deterministically instead of relying on operator workarounds' },
      { type: 'fixed', text: 'Open-run concurrency guard -- queued/running assignment runs are now protected by a database partial unique index on ticket_id, and pipeline start/queue paths gracefully recover when a concurrent request already claimed the ticket' },
      { type: 'fixed', text: 'Long-running pipeline heartbeat -- active LLM runs now refresh the parent run heartbeat during streaming and tool execution so stale-run cleanup no longer marks healthy runs as failed mid-analysis' },
      { type: 'fixed', text: 'Decision transition enforcement -- approve/modify/reject/dismiss actions now require a completed run that is still pending review, preventing double-decides and late mutations on already-resolved runs' },
      { type: 'fixed', text: 'Manual FreshService sync safety -- sync and sync-preview now require a syncable completed decision, and already-synced runs reject repeat real writes unless an explicit force flag is used' },
      { type: 'fixed', text: 'Email polling dedupe repaired -- mailbox-triggered assignment checks now use the same active-run guard as the rest of the pipeline instead of calling a missing repository method' },
      { type: 'fixed', text: 'Retry polling for failed assignment runs -- post-sync unassigned ticket polling now retries only when the latest pipeline run failed, was cancelled, was superseded, or was marked stale; pending/completed runs no longer block or duplicate reprocessing incorrectly' },
      { type: 'fixed', text: 'Deleted-ticket reconciliation -- when a FreshService ticket disappears, pending-review assignment runs are now superseded automatically so reviewers cannot keep acting on dead tickets' },
      { type: 'improved', text: 'Queued business-hours drain resiliency -- queued assignment runs are now drained during business hours even if the preceding sync cycle failed, reducing unnecessary queue stalls' },
      { type: 'security', text: 'Assignment review UI now matches reviewer RBAC -- non-admin reviewers no longer see invalid dismiss/delete/run-now/manual-trigger/sync controls that the backend would reject' },
      { type: 'improved', text: 'Queue copy and status messaging aligned with real behavior -- "Delete all" now accurately describes the bulk action, FreshService sync controls honor admin access, and Pending ticket status is treated consistently across queue/detail views' },
      { type: 'improved', text: 'Live pipeline empty-state wording clarified -- runs with no technician recommendations now explain the outcome without implying every such run was auto-dismissed' },
      { type: 'database', text: 'New migration: partial unique index on assignment_pipeline_runs(ticket_id) for rows with status IN (queued, running); run `prisma migrate deploy` before deploying this release' },
    ],
  },
  {
    version: '1.9.1-preview',
    date: 'April 6, 2026',
    entries: [
      { type: 'new', text: 'Reviewer RBAC role -- new workspace role between viewer and admin; reviewers can view the assignment queue, approve/reject recommendations, and add triage notes but cannot access admin settings, trigger pipelines, or manage competencies/prompts' },
      { type: 'new', text: 'Enhanced Review Queue -- Pending/Assigned/All sub-view tabs with counts, time-range filters (24h/7d/30d/All), and ticket status filters (Open/Assigned/Closed with live counts) to focus on actionable tickets' },
      { type: 'new', text: 'Decision page redesign -- ticket subject is now the prominent heading with requester, department, priority badge, category tag, and clickable FreshService link; run metadata demoted to secondary line' },
      { type: 'new', text: 'Staleness detection banner -- amber warning appears on pending tickets that were assigned outside the pipeline or changed status since analysis, with the assigned tech name shown' },
      { type: 'new', text: 'Recommendation cards with avatars -- technician photos, location with MapPin icon, visual separator before reasoning text; data loaded from technician API on mount' },
      { type: 'new', text: 'Shift-aware agent availability -- LLM now sees each agent timezone, local time, on-shift status, and hours remaining; system prompt updated with on-shift preference as decision rule' },
      { type: 'new', text: 'Queue business hours countdown -- amber pill shows "Starts Tomorrow at 5 AM PT" with pulsing dot; green pill when business hours are active; human-friendly time format with timezone abbreviations' },
      { type: 'new', text: 'Pending queue shows suggested agent and analysis timestamp for each ticket awaiting review' },
      { type: 'improved', text: 'Mobile-friendly dashboard header -- compact layout with prominent Assignment button, icons-only navigation, stats bar stacked vertically with Daily/Weekly/Monthly toggle and ticket count' },
      { type: 'improved', text: 'Queue table tightened -- text-xs font, compact padding, Status column showing Open/Assigned/Closed badges inline with assigned tech name for pre-triaged tickets' },
      { type: 'improved', text: 'Post-decision redirect -- approving or rejecting now returns to the queue list instead of staying on the run detail page' },
      { type: 'improved', text: 'Queue styling softened -- heavy orange replaced with amber tones, inline status pill on the right, cleaner table backgrounds' },
      { type: 'fixed', text: 'Stats bar overlap on mobile -- no longer sticky on small screens, date navigation buttons enlarged for touch' },
      { type: 'security', text: 'Reviewer role restricted from destructive operations -- run-now, delete, bulk-delete, dismiss, sync, and sync-preview routes require admin; reviewers limited to read + decide' },
      { type: 'security', text: 'Viewer access guard on Assignment page -- viewers see a clean "Access Restricted" page instead of an empty confusing state' },
      { type: 'security', text: 'History detail view now read-only -- decision panel properly hidden (onDecide=null instead of no-op handler)' },
      { type: 'database', text: 'Pending queue query expanded to include ticket.status, ticket.assignedTechId, and ticket.assignedTech for inline staleness detection' },
      { type: 'database', text: 'Production prompt upgraded to v10 with shift-aware availability step injected into custom prompt' },
    ],
  },
  {
    version: '1.9.0-preview',
    date: 'April 6, 2026',
    entries: [
      { type: 'new', text: 'Mobile-responsive assignment pages -- Review Queue, Pipeline Analysis, and Decision Panel are fully usable on phones; icons-only tab bar, card layout for queue, viewport-relative heights, 44px touch targets, and touch-manipulation on all buttons' },
      { type: 'new', text: 'Split-view decision panel -- recommendations on the left (60%), decision actions on the right (40%) with sticky positioning; replaces the old stacked layout' },
      { type: 'new', text: 'Triage notes on every decision -- optional note field on approve, reject, and override decisions; saved to database and injected into LLM feedback context for continuous improvement' },
      { type: 'new', text: 'LLM decision history search -- new search_decision_notes tool lets Claude search past admin triage notes to learn routing preferences and patterns; system prompt updated with Step 5b for decision history' },
      { type: 'new', text: 'AI Assignment button on dashboard header -- purple pill-shaped button with Sparkles icon next to Timeline Explorer for quick access to the assignment pipeline' },
      { type: 'new', text: 'Shared streaming components -- CopyBadge, ToolCallCard, StreamContent, and processStreamEvent extracted into StreamingComponents.jsx; both Pipeline Analysis and Competency Analysis use the same rendering module' },
      { type: 'new', text: 'Inline thinking indicator during pipeline streaming -- shows "processing X.X KB..." with spinner during silent gaps when Claude is building tool inputs' },
      { type: 'improved', text: 'Pipeline streaming events persist after completion -- tool cards and text no longer vanish when the stream ends; formatted events take priority over raw transcript on revisit' },
      { type: 'improved', text: 'Clean transcript formatting on revisit -- raw [Tool: name] JSON dumps replaced with readable blockquote summaries; old *(KB)* markers stripped' },
      { type: 'improved', text: 'Tech override picker moved to right decision panel -- searchable list with avatars, locations, and "recommended" badges opens at the top of the panel, not at the bottom' },
      { type: 'improved', text: 'Competency matrix shows technicians even with zero categories -- empty-state message guides users to add categories or run LLM analysis' },
      { type: 'improved', text: 'Prompt auto-upgrade preserves custom prompts -- injects new tool steps into existing customized prompts instead of replacing them with the default' },
      { type: 'fixed', text: 'Pipeline streaming blank page after completion -- events gated behind streaming boolean disappeared when fetch ended; changed to events.length check' },
      { type: 'fixed', text: 'FreshService sync crash on deleted tickets -- 404/405 errors from notes and close API calls now handled gracefully; sync marked as successful with informational note' },
      { type: 'fixed', text: 'Sync retry 405 crash -- axios interceptor wrapped errors in ExternalAPIError before catch blocks could inspect status; now 404/405 pass through unwrapped' },
      { type: 'fixed', text: 'Email test crash when Graph API returns non-JSON error -- testConnection wrapped JSON.parse in try/catch like getUserProfile already does' },
      { type: 'fixed', text: 'SSE Connecting status for non-admin users on production -- JWT query parameter promoted to Authorization header before requireAuth runs' },
      { type: 'fixed', text: 'Competency Prompt tab blank screen -- missing Wrench icon import after modularization refactor' },
      { type: 'security', text: 'Anthropic API key and Azure Graph credentials deployed to production App Service environment variables -- no longer missing from server configuration' },
      { type: 'security', text: 'Decision notes stored server-side only -- triage context saved to assignment_pipeline_runs.decision_note column, never exposed beyond the admin who wrote it' },
      { type: 'database', text: 'New column: assignment_pipeline_runs.decision_note (TEXT) -- stores admin triage context for any pipeline decision; migration applied to production' },
      { type: 'database', text: 'Production competency data synced -- 25 categories and 182 technician competency mappings copied from dev to prod by FreshService ID matching' },
      { type: 'database', text: 'Production prompt upgraded to v9 -- search_decision_notes step injected into custom prompt, preserving all admin customizations from v8' },
    ],
  },
  {
    version: '1.7.0-preview',
    date: 'April 5, 2026',
    entries: [
      { type: 'new', text: 'AI-powered ticket assignment pipeline -- Claude analyzes incoming tickets, classifies them, evaluates technician competency/workload/location, and recommends the best assignee with full reasoning; supports manual review, auto-assign, and dry-run modes' },
      { type: 'new', text: 'Assignment Review page -- dedicated UI to view pipeline recommendations, approve/modify/reject assignments, see step-by-step LLM reasoning with token usage, and sync approved assignments back to FreshService' },
      { type: 'new', text: 'Live Pipeline View -- real-time streaming view of pipeline runs as they execute, showing each step (classification, categorization, availability, competency matching, recommendation) with live transcript' },
      { type: 'new', text: 'Competency analysis pipeline -- LLM analyzes each technician\'s 180-day ticket history to automatically build competency profiles with proficiency levels (basic/intermediate/advanced/expert); results can be rolled back' },
      { type: 'new', text: 'Competency Manager UI -- view and edit technician competencies per workspace, trigger LLM analysis runs, review analysis history with before/after snapshots, and roll back changes' },
      { type: 'new', text: 'Prompt Manager -- versioned prompt editor for both assignment and competency pipelines; draft/publish/archive workflow with restore capability; auto-seeds default prompts on first use' },
      { type: 'new', text: 'Assignment pipeline configuration -- per-workspace settings for LLM model, scoring weights (competency/workload/location/recency), polling for unassigned tickets, max recommendations, and dry-run mode' },
      { type: 'new', text: 'Email monitoring for assignment pipeline -- optional Microsoft Graph mailbox polling to detect new tickets via email and trigger assignment pipeline runs automatically' },
      { type: 'new', text: 'Pipeline queue with business-hours gating -- tickets arriving outside business hours are queued with reason and automatically processed when business hours resume' },
      { type: 'new', text: 'FreshService assignment sync -- approved pipeline recommendations can be synced to FreshService to actually assign the ticket; tracks sync status (pending/synced/failed/dry_run)' },
      { type: 'new', text: 'Feedback learning from admin overrides -- when an admin modifies a pipeline recommendation, the override reason is accumulated in feedbackContext and injected into future LLM prompts for continuous improvement' },
      { type: 'new', text: 'Dashboard calendar shows database-stored holidays -- workspace-specific and shared holidays displayed on the calendar with proper styling' },
      { type: 'new', text: 'Agent location sync from Azure AD -- technician locations (city, state, country) are synced from Azure AD alongside photos, with 35+ Canadian cities mapped correctly' },
      { type: 'new', text: 'Detailed sync report -- photo/location sync now shows a comprehensive report with force-overwrite option for locations' },
      { type: 'improved', text: 'SSE connectivity for non-admin users -- JWT query parameter is now promoted to Authorization header before requireAuth runs, fixing persistent "Connecting..." status for viewers' },
      { type: 'improved', text: 'Middleware chain corrected -- requireAuth now runs before requireWorkspaceAccess, ensuring session user is populated from JWT before workspace access checks' },
      { type: 'improved', text: 'Workspace access check uses live DB lookup instead of stale session cache, preventing stale role data after access changes' },
      { type: 'improved', text: 'Business hours and LLM settings panels fixed -- components now use authenticated API client with workspace headers instead of raw axios' },
      { type: 'improved', text: 'Map visualization shows 35+ Canadian cities correctly instead of only 5 hardcoded ones' },
      { type: 'fixed', text: 'Changelog modal crash when opening on certain versions' },
      { type: 'fixed', text: 'Workspace access panel improvements for edge cases' },
      { type: 'fixed', text: 'Workspace switch causing unnecessary logout -- default compact view preserved across workspace changes' },
      { type: 'fixed', text: 'Azure AD user search uses Graph API search with ConsistencyLevel header and fallback for reliable results' },
      { type: 'fixed', text: 'Express 4 async middleware compatibility -- converted async middleware to promise chains to prevent unhandled rejections' },
      { type: 'fixed', text: 'Holiday seeding in database with comprehensive Canadian holiday list' },
      { type: 'security', text: 'Anthropic API key configuration added for Claude-powered pipelines -- stored server-side only, never exposed to frontend' },
      { type: 'security', text: 'Azure Graph API credentials (tenant ID, client ID, client secret) added for backend email monitoring -- used for Microsoft Graph mailbox polling' },
      { type: 'database', text: 'New tables: assignment_configs, competency_categories, technician_competencies, assignment_pipeline_runs, assignment_pipeline_steps, assignment_prompt_versions, competency_prompt_versions, competency_analysis_runs, competency_analysis_steps -- full assignment and competency pipeline infrastructure' },
      { type: 'database', text: 'New columns on assignment_pipeline_runs: full_transcript, prompt_version_id, sync_status, synced_at, sync_error, sync_payload, feedback_applied, queued_at, queued_reason, claimed_at' },
      { type: 'database', text: 'New columns on assignment_configs: monitored_mailbox, email_polling_enabled, email_polling_interval_sec, last_email_check_at, auto_close_noise, dry_run_mode' },
      { type: 'database', text: 'New column on ticket_assignments: pipeline_run_id (FK to assignment_pipeline_runs)' },
      { type: 'database', text: 'Run `prisma migrate deploy` on production before deploying. Prompts are auto-seeded on first pipeline use.' },
    ],
  },
  {
    version: '1.6.0-preview',
    date: 'April 3, 2026',
    entries: [
      { type: 'new', text: 'Workspace access control -- new requireWorkspaceAccess middleware enforces that users can only access workspaces they have been granted access to; global admins bypass the check' },
      { type: 'new', text: 'Per-workspace admin roles -- requireAdmin now checks workspace_access.role in addition to the global admin list; workspace admins can manage settings for their workspace without global admin privileges' },
      { type: 'new', text: 'Workspace Access panel in Settings -- admin UI to grant/revoke user access per workspace with viewer or admin roles; visible only to workspace admins' },
      { type: 'new', text: 'Role-based Settings navigation -- viewers see only Dashboard config; workspace admins see Sync, Noise Rules, LLM, Vacation Tracker, etc.; global admins see FreshService credentials, Workspace Management, and Admin Management' },
      { type: 'new', text: 'Role badges in workspace picker -- dropdown shows "[admin]" or "[viewer]" next to each workspace name so users can see their access level' },
      { type: 'new', text: 'Shared technician workspace indicator -- new API endpoint GET /api/settings/technicians/:id/workspaces shows which workspaces a technician appears in' },
      { type: 'new', text: 'Ticket assignment scaffolding -- TicketAssignment model added to database (not yet active in UI); FreshService assignTicket() API wrapper prepared; PERMISSIONS constants defined for future use' },
      { type: 'security', text: 'All sensitive mutation routes now require admin -- sync trigger/reset/backfill, noise rule CRUD, LLM config mutations, visuals edits, photo sync, and settings updates are all gated behind requireAdmin' },
      { type: 'security', text: 'Workspace selection enforced -- POST /api/workspaces/select now verifies the user has access before allowing workspace switch; previously any authenticated user could switch to any workspace by ID' },
      { type: 'security', text: 'Default workspace fallback removed -- requests without explicit workspace context now return 400 instead of silently defaulting to workspace 1' },
      { type: 'improved', text: 'LLM config workspace scoping -- autoResponseService, llmService, and availabilityService.calculateETA now pass the correct workspace ID to getPublishedConfig() instead of defaulting to workspace 1' },
      { type: 'improved', text: 'Auto-response records now include workspaceId on creation, ensuring proper workspace isolation' },
      { type: 'improved', text: 'Technician getById hardened -- ticket includes now filter by the technician workspace, preventing potential cross-workspace data leakage from DB inconsistencies' },
      { type: 'database', text: 'New table: ticket_assignments -- stores assignment history with ticket, technician, assigner email, workspace, source (manual/auto/freshservice), and optional notes; migration applied' },
    ],
  },
  {
    version: '1.5.2-preview',
    date: 'March 31, 2026',
    entries: [
      { type: 'fixed', text: 'Tech Visibility panel now loads reliably -- replaced heavy query (loaded all tickets + requesters for every technician) with a lightweight query that fetches only the fields needed; eliminates timeouts on large workspaces' },
      { type: 'fixed', text: 'Database connection stability -- removed prisma.$disconnect() calls from photo sync route handlers that were severing the shared DB connection for the entire application; visiting Profile Photos no longer causes other pages to lose data on refresh' },
      { type: 'fixed', text: 'Noise filter toggle reliability -- sync service now re-evaluates isNoise/noiseRuleMatched for every ticket during upsert using workspace-scoped rules; backfilled IT workspace (2,809 noise tickets updated); Open/Pending counts now visible in weekly view header for clearer filter feedback' },
      { type: 'fixed', text: 'Backend crash prevention -- 404 routes now use operational NotFoundError instead of generic errors that triggered restart warnings; added placeholder /api/notifications endpoint to prevent recurring 404s' },
      { type: 'improved', text: 'Tech Visibility panel shows clear error messages with Retry button when loading fails (auth errors, network issues) instead of silently showing an empty list' },
      { type: 'improved', text: 'Frontend code cleanup -- removed 20+ debug console.log statements from Dashboard, DashboardContext, SSE hooks, Visuals, and LLM panels; all sync progress is now communicated through the UI sync log panel' },
      { type: 'improved', text: 'Resolved all 81 ESLint errors across frontend -- fixed unused imports, unescaped JSX entities, indentation issues, and constant conditions in BackfillPanel, SyncOperationsPanel, VacationTrackerPanel, Dashboard, TimelineExplorer, and WorkspacePicker' },
      { type: 'database', text: 'No schema changes -- all fixes are code-level. No migration or prisma db push required for this release.' },
    ],
  },
  {
    version: '1.5.1-preview',
    date: 'March 27, 2026',
    entries: [
      { type: 'new', text: 'Hourly Vacation Tracker sync -- leave data is now automatically refreshed every hour via a scheduled cron job; sync results are logged and visible in Settings > Sync Operations alongside FreshService sync logs' },
      { type: 'improved', text: 'Dashboard row alignment fixed -- technician name and badges (SELF, OFF, WFH, OTH) are now in separate fixed-width columns so weekly day cells always align vertically regardless of badge count' },
      { type: 'improved', text: 'Dashboard total count display -- removed misleading "+" prefix, vertically centered with indigo color, consistent across Cards and Compact views' },
      { type: 'improved', text: 'Workspace auto-retry on login -- if the workspace list fails to load during authentication (e.g., slow DB startup), the app automatically retries fetching workspaces instead of showing an empty list' },
      { type: 'improved', text: 'Database connection pooling -- session store capped at 5 connections, Prisma pool limited to 10 connections; prevents connection exhaustion during development restarts and ensures stable production operation' },
      { type: 'fixed', text: 'Technician visibility persists across syncs -- FreshService sync no longer overwrites admin-set isActive status; disabled technicians stay hidden permanently until re-enabled in Settings' },
      { type: 'fixed', text: 'Production data migration -- existing tickets, technicians, and sync logs correctly assigned to workspace 1 (IT); non-IT FreshService agents cleaned up from IT workspace view' },
      { type: 'database', text: 'Connection pool limits added to prevent pg_use_reserved_connections errors under load' },
    ],
  },
  {
    version: '1.5.0-preview',
    date: 'March 27, 2026',
    entries: [
      { type: 'new', text: 'Multi-workspace support -- discover, activate, and switch between FreshService workspaces from a workspace picker in the dashboard header; each workspace has independent technicians, tickets, sync schedules, and settings; workspace selection persists across sessions' },
      { type: 'new', text: 'Workspace Management panel in Settings -- discover all FreshService workspaces, activate/deactivate with one click, auto-provisions default business hours, LLM config, and noise rules for new workspaces' },
      { type: 'new', text: 'Vacation Tracker integration -- sync leave data from vacationtracker.io to show who is OFF, WFH, or on training directly on the dashboard; per-workspace API key, leave type categorization (OFF/WFH/OTHER), and automatic user matching by email' },
      { type: 'new', text: 'Leave indicators on dashboard -- amber badges for OFF (Vacation/PTO/Sick), teal for WFH, purple for OTHER; visible in daily view (name badge), weekly view (colored day cells with dots), and monthly calendar (leave count pills per day)' },
      { type: 'new', text: 'Technician Visibility panel in Settings -- permanently enable/disable technicians per workspace with toggle switches; disabled technicians are hidden from all dashboard views; survives FreshService sync cycles' },
      { type: 'new', text: 'Admin Management panel in Settings -- manage admin email addresses via UI; admins can add/remove other admins (cannot remove themselves)' },
      { type: 'new', text: 'Backfill panel in Settings -- import historical ticket data with timeframe presets, real-time progress tracking, and skip-existing option' },
      { type: 'new', text: 'Per-workspace configurable category custom field -- each workspace can use a different FreshService custom field for ticket categorization (e.g., IT uses "security", Accounting uses "case_type")' },
      { type: 'improved', text: 'Dashboard ticket total display redesigned -- removed misleading "+" prefix, centered layout with indigo color, label changed from "WEEK" to "total"' },
      { type: 'improved', text: 'All dashboard queries are now workspace-scoped -- technicians, tickets, sync logs, noise rules, and settings are filtered by the active workspace' },
      { type: 'improved', text: 'Technician sync no longer overwrites manual isActive changes -- the FreshService sync preserves admin-set visibility, only setting isActive on first creation' },
      { type: 'improved', text: 'Dashboard read cache is cleared when technician visibility is toggled, ensuring immediate UI updates' },
      { type: 'security', text: 'Workspace isolation -- all API routes enforce workspace boundaries via middleware; workspace ID passed via X-Workspace-Id header and validated server-side' },
      { type: 'database', text: 'New tables: workspaces, workspace_access, vacation_tracker_configs, vt_leave_types, vt_user_mappings, technician_leaves -- workspace_id foreign key added to all tenant-scoped tables with automatic backfill to workspace 1 (IT)' },
      { type: 'database', text: 'Technician unique constraint changed from freshservice_id to composite (freshservice_id, workspace_id) to support same agent across multiple workspaces' },
    ],
  },
  {
    version: '1.4.2-preview',
    date: 'March 10, 2026',
    entries: [
      { type: 'new', text: 'Sync Operations panel in Settings — new dedicated section with a full Sync Health dashboard (4 stat cards: total syncs, success rate, last sync, longest gap) and a 48-hour visual timeline strip showing sync coverage vs gaps; uptime indicator shows how long the backend process has been running' },
      { type: 'new', text: 'Feature-rich Sync Log viewer — filterable table with status pills (All/Completed/Failed/Running), date range selector (24h/7d/30d/All), free-text error search, pagination with "Load More", gap highlighting between rows (amber ≥ 30min, red ≥ 1h), click-to-expand detail modal with full error text, and CSV export of the current filtered view' },
      { type: 'new', text: 'Auto-refresh in Sync Operations panel — logs and stats reload every 30 seconds while the section is open so you can watch a live sync progress without manually refreshing' },
      { type: 'new', text: 'CSAT pending count on Sync Health — displays the number of closed/resolved tickets that have no CSAT response yet, giving visibility into the CSAT backlog' },
      { type: 'new', text: 'Startup gap detection and catch-up sync — on every app start (including deployments and restarts), the scheduled sync service now checks how long ago the last successful sync completed; if the gap is over 1 hour it runs a full sync covering gap + 7 days (capped at 90) instead of a normal incremental sync, ensuring no data is missed after idle periods or crashes' },
      { type: 'new', text: 'Azure Always On and health check enabled — App Service is now configured with alwaysOn=true (prevents the process from being killed after 20 minutes of idle) and healthCheckPath="/health" (Azure auto-restarts the instance if the health endpoint stops responding), ensuring cron jobs run continuously 24/7' },
      { type: 'new', text: 'App uptime exposed on health endpoint — GET /health now returns appStartedAt timestamp, shown in the Sync Health panel and useful for diagnosing unexpected restarts' },
      { type: 'improved', text: 'CSAT sync window widened from 30 to 90 days and made configurable — the csat_sync_days app_settings key (default 90) controls how far back each sync checks for new CSAT responses; customers who submit survey feedback weeks after ticket closure will no longer be missed by the 30-day cutoff' },
      { type: 'improved', text: 'Settings sidebar modernized — emoji icons replaced with Lucide icons consistent with the rest of the app; active item uses a white card with blue icon accent instead of a heavy blue fill; inactive items are lighter and subtler; sidebar is slightly narrower for a cleaner layout' },
      { type: 'improved', text: 'Settings tab persists across page refresh — the active section is stored in the URL hash (e.g., /settings#sync-ops); pressing F5 or sharing the URL restores the correct tab; invalid or empty hashes default to FreshService' },
      { type: 'improved', text: 'GET /api/sync/logs API enhanced with pagination, filtering, and total count — supports offset, status, startDate, endDate, and search query params with a pagination envelope ({ total, limit, offset, hasMore }) alongside the data array; max 200 results per page' },
      { type: 'improved', text: 'GET /api/sync/stats API enhanced — now includes longestGap analysis (gapMinutes, gapStart, gapEnd over last 7 days) and csatPendingCount alongside the existing total/completed/failed/successRate fields' },
      { type: 'security', text: 'JWT bearer token fallback for all protected routes — requireAuth middleware now accepts a valid HS256 JWT in the Authorization header when no session cookie is present; this fixes authentication for cross-origin deployments where third-party cookies are blocked (Chrome incognito, Firefox strict mode)' },
      { type: 'security', text: 'SSO login now issues a short-lived JWT alongside the session cookie — the 8-hour JWT is stored in memory (never localStorage) and sent via Authorization header on every API request; cleared on logout' },
      { type: 'security', text: 'SSE EventSource JWT support — since EventSource does not support custom headers, the JWT is passed as a ?token= query parameter; the SSE route middleware promotes it to an Authorization header before requireAuth runs' },
      { type: 'security', text: 'GET /api/auth/session validates JWT bearer token — the session check endpoint now also accepts and validates the JWT so that cookie-less sessions can verify their auth state on page load' },
      { type: 'database', text: 'No schema changes — all improvements are code-level. No migration or prisma db push required for this release.' },
    ],
  },
  {
    version: '1.4.1-preview',
    date: 'March 10, 2026',
    entries: [
      { type: 'fixed', text: 'Infinite 401 loop after SSO login in incognito mode — the auth recovery handler and the token-exchange useEffect could both fire exchangeTokenForSession() concurrently, each creating a new backend session while dashboard API calls raced ahead without the cookie; dozens of SSO logins and 401 errors per second flooded the server, leaving the dashboard stuck on "Loading dashboard..." indefinitely' },
      { type: 'fixed', text: 'Auth recovery now capped at 3 attempts with 2-second cooldown — after exhausting retries the user is redirected to the login page instead of looping; a global exchange lock (isExchangingRef) prevents concurrent token exchanges from any code path' },
      { type: 'fixed', text: 'Session cookie verification after SSO login — exchangeTokenForSession() now calls checkSession() after ssoLogin() to confirm the cookie is actually usable before setting isAuthenticated=true, closing the window where the browser had not yet applied the Set-Cookie header' },
      { type: 'fixed', text: 'Auth callback 5-second fallback redirected unauthenticated users to /dashboard — changed to redirect to /login instead, preventing an unauthenticated render of the dashboard that triggers more 401 cascades' },
      { type: 'fixed', text: 'Background sync never starting on production — server initialization crashed at noiseRuleService.seedDefaults() due to PostgreSQL connection exhaustion ("remaining connection slots are reserved"), and the error was caught at the top level, silently skipping scheduledSyncService.start(); the app served HTTP requests with stale data but ran zero syncs' },
      { type: 'fixed', text: 'noiseRuleService.seedDefaults() failure now non-fatal — wrapped in its own try/catch so a database connection error during noise rule seeding no longer prevents the sync service from starting; a last-resort fallback in the outer catch block also attempts to start the sync service even if other initialization steps fail' },
      { type: 'fixed', text: 'Timeline Explorer crash for technicians with FreshService-format timezones — selecting a tech with timezone "Mountain Time (US & Canada)" threw RangeError: Invalid time zone specified because Intl.DateTimeFormat requires IANA identifiers; affected techs whose records were created before the FRESHSERVICE_TZ_TO_IANA mapping was added, or whose timezone was set via the Visuals schedule API without normalization' },
      { type: 'improved', text: 'Comprehensive timezone normalization with toIANA() — new shared helper in timelineUtils.js maps 27 FreshService/common timezone names to IANA identifiers with Intl.DateTimeFormat validation and safe fallback to America/Los_Angeles; applied in localTimeToUTC(), techConfigsFromTechnician(), and TimelineExplorer techConfigs builder' },
      { type: 'security', text: 'Visuals schedule API now normalizes timezone before persisting — PATCH /api/visuals/agents/:id/schedule maps incoming timezone through FRESHSERVICE_TZ_TO_IANA before writing to the database, preventing non-IANA values from being stored in the future' },
      { type: 'security', text: 'Auth recovery rate limiting prevents server abuse — the 401 handler now enforces a 2-second cooldown between recovery attempts and a hard cap of 3 retries per session, stopping the runaway SSO login flood that previously generated hundreds of backend requests per second' },
      { type: 'database', text: 'No schema changes — all fixes are code-level. No migration or prisma db push required for this release.' },
    ],
  },
  {
    version: '1.2.7-preview',
    date: 'February 27, 2026',
    entries: [
      { type: 'new', text: 'Noise ticket detection system — regex-based rule engine identifies automated/non-actionable tickets (Synology NAS alerts, Hyper-V backup errors, Teams Rooms incidents, vendor spam, monitoring flaps, etc.) and flags them with isNoise; 23 default rules ship out of the box, covering ~20% of all historical tickets' },
      { type: 'new', text: 'Smart dedup window on noise rules — optional dedupWindowDays field lets a rule keep the first occurrence of a recurring alert actionable while suppressing repeats within the window (e.g., Veeam errors use a 7-day window: first alert visible, duplicates hidden)' },
      { type: 'new', text: 'Hide Noise toggle on Dashboard — amber button in the toolbar hides all noise-flagged tickets from stats, counts, and ticket lists; persists in localStorage across sessions; all views (daily, weekly, monthly) and technician detail pages respect the filter' },
      { type: 'new', text: 'Hide Noise toggle on Timeline Explorer — same noise filter available next to the exclude/include filter bar; toggles noise tickets in/out of the avoidance analysis timeline' },
      { type: 'new', text: 'Hide Non-Picked toggle on Timeline Explorer — emerald button filters the timeline to show only tickets picked by the selected agent(s), hiding all not-picked tickets' },
      { type: 'new', text: 'Noise Rules management UI in Settings — new "Noise Rules" section with full CRUD: view all rules with match counts, enable/disable toggles, inline editing of name/pattern/category/description/dedup window, test patterns against the full ticket database with sample matches, add custom rules, delete rules' },
      { type: 'new', text: 'Noise rules backfill — "Re-run Backfill" button in Settings re-evaluates all tickets against current rules; processes chronologically for correct dedup window behavior; updates match counts per rule' },
      { type: 'new', text: 'Noise rules REST API — GET/POST/PUT/DELETE /api/noise-rules for rule management, POST /test to preview pattern matches, POST /backfill to re-tag tickets, POST /seed for initial setup, GET /stats for noise analytics' },
      { type: 'new', text: 'Noise stats dashboard in Settings — 4-card overview showing total tickets, actionable count, noise count, and noise percentage' },
      { type: 'new', text: 'Auto-seeding on startup — noiseRuleService.seedDefaults() runs on server boot, populating the 23 default rules if the noise_rules table is empty; no manual setup required' },
      { type: 'new', text: 'Noise evaluation during sync — every ticket is evaluated against enabled noise rules during FreshService sync, so new tickets are automatically flagged as they arrive' },
      { type: 'improved', text: 'Exclude filters now apply to picked tickets too — previously, excluding a category (e.g., Licensing) only hid not-picked tickets; now picked tickets are also filtered, consistent with user expectation across Timeline Explorer, Coverage tab, and Merged Timeline modal' },
      { type: 'improved', text: 'Debounced text inputs in filter bars — exclude/include keyword inputs now wait 400ms after the last keystroke before triggering a re-filter, eliminating jittery re-renders on every keypress' },
      { type: 'fixed', text: 'Timeline Explorer crash (RangeError: Invalid time value) when noise filter removes all tickets for a day — buildTimeline now returns early for empty day arrays, and localTimeToUTC guards against undefined/invalid date strings' },
      { type: 'fixed', text: 'Timeline Explorer noise toggle had no effect — /api/dashboard/timeline endpoint was not reading the excludeNoise query parameter; avoidance analysis functions (loadTicketsFull) were querying all tickets directly without noise filtering; both now thread excludeNoise through the full call chain' },
      { type: 'security', text: 'All noise rule API endpoints require authentication (requireAuth middleware) — no public access to rule management or ticket data' },
      { type: 'security', text: 'Regex pattern validation on create/update — invalid patterns are rejected with a descriptive error before being stored, preventing ReDoS or runtime crashes from malformed expressions' },
      { type: 'database', text: 'New table: noise_rules (id, name, pattern, description, category, is_enabled, match_count, dedup_window_days, created_at, updated_at) with index on is_enabled' },
      { type: 'database', text: 'New columns on tickets: is_noise (BOOLEAN DEFAULT false, indexed) and noise_rule_matched (VARCHAR 100, nullable)' },
      { type: 'database', text: 'Run `prisma db push` or `prisma migrate deploy` on production before deploying. After deploy, call POST /api/noise-rules/seed to populate rules, then POST /api/noise-rules/backfill to tag existing tickets (~12k tickets takes ~15 seconds).' },
    ],
  },
  {
    version: '1.2.6-preview',
    date: 'February 27, 2026',
    entries: [
      { type: 'new', text: 'Redesigned dashboard stats bar — two-zone flex layout replaces the old 3-column grid; date navigation anchored on the left, all stats + self-pick progress + view toggle on the right; cleaner separation between controls and data' },
      { type: 'new', text: 'View toggle (Daily / Weekly / Monthly) moved to far right of the stats bar — treated as a mode selector alongside the data, not mixed into the navigation zone; consistent with standard UI patterns' },
      { type: 'new', text: 'Compact view toggle moved into the Technicians section — Cards / Compact segmented control now lives above the tech list where it contextually belongs, removed from the top header' },
      { type: 'new', text: 'Timeline Explorer redesigned to match the Dashboard header — white top bar (Back, title, tech count, picked/not-picked totals, refresh) + gradient nav bar (date nav on left, Day by Day/Combined + Daily/Weekly/Monthly on right)' },
      { type: 'new', text: 'Scoped ticket loading (getAllActiveScoped) — backend now fetches only tickets relevant to the requested date range plus open/pending and CSAT records, instead of loading every ticket for every technician on every request' },
      { type: 'new', text: 'Speculative cache warmup on page load — DashboardContext prefetches current week, today, and weekly stats immediately on mount using a _speculative flag that suppresses 401 auth redirects, so data is ready before the first render' },
      { type: 'new', text: 'Shared Prisma singleton (prisma.js) — all services and routes now share one PrismaClient instance instead of creating one per module, eliminating connection pool exhaustion under load' },
      { type: 'improved', text: 'Dashboard white header is now sticky (z-40) — stays visible at the top while scrolling through the technician list' },
      { type: 'improved', text: 'Gradient stats bar is now sticky (z-30, top-[52px]) — docks directly below the sticky white header; keeps date context, stats, and view controls visible when scrolling' },
      { type: 'improved', text: 'Default view on first load changed from Daily to Weekly — weekly overview gives a better immediate picture of team workload for coordinators arriving each morning' },
      { type: 'improved', text: 'Stats and avoidance analysis run in parallel (Promise.all) — daily and weekly dashboard endpoints no longer wait for avoidance analysis to finish before returning stats; reduces response latency' },
      { type: 'improved', text: 'Background sync status polling deferred until primary data arrives — prevents unnecessary /sync/status requests during the cold load phase, reducing startup network chatter' },
      { type: 'improved', text: 'Adjacent-period prefetch gated on primaryDataReady — usePrefetch no longer fires before the active view has rendered, preventing redundant fetches that compete with the primary request' },
      { type: 'improved', text: 'Sync buttons simplified — removed dropdown wrapper; Sync All and Sync Week are now plain paired icon buttons with cleaner disabled state (opacity-40 instead of opacity-50)' },
      { type: 'improved', text: 'Speculative 401 errors silenced — requests fired during the auth-check window carry a _speculative flag; if they get a 401, the auth:unauthorized event is suppressed so the login redirect is not triggered incorrectly' },
      { type: 'fixed', text: 'Multiple PrismaClient instances created on each request — avoidanceAnalysisService, technicianRepository, and weekly/monthly route handlers each instantiated their own PrismaClient; now all share the singleton, fixing potential connection limit errors on Azure' },
      { type: 'fixed', text: 'Weekly/monthly dashboard routes manually constructing and disconnecting PrismaClient inline — removed all ad-hoc instantiation and $disconnect() calls; shared client manages its own lifecycle' },
      { type: 'database', text: 'New index: tickets_first_assigned_at_idx on first_assigned_at — required by the scoped ticket query (OR condition on firstAssignedAt range). Migration file included (20260227000000_add_first_assigned_at_index). Run `prisma migrate deploy` on production before deploying this version.' },
    ],
  },
  {
    version: '1.2.5-preview',
    date: 'February 27, 2026',
    entries: [
      { type: 'new', text: 'Monthly view on technician detail page — Daily/Weekly/Monthly toggle in header, with month picker, calendar-grid daily breakdown (7-column Mon–Sun), monthly summary stats, averages, assigners, and CSAT; works across Overview, Tickets, Coverage, and Timeline' },
      { type: 'new', text: 'Monthly coverage analysis — new backend endpoint and service (computeTechnicianAvoidanceMonthlyDetail) returns all weekday coverage windows for the full month in a single query; Coverage tab shows a 5-column multi-row weekday grid for monthly breakdown' },
      { type: 'new', text: 'Timeline Explorer — standalone page (/timeline) with multi-technician selection, daily/weekly/monthly period controls, Day by Day / Combined view toggles, full filter bar (exclude + include), and per-agent color-coded ticket rows' },
      { type: 'new', text: 'Multi-technician timeline — select 1 or more techs from a sidebar panel; each tech gets a distinct accent color; picked tickets show which agent picked them; markers show per-agent online/offline times sorted chronologically' },
      { type: 'new', text: 'Timeline Explorer sidebar — collapsible tech selector with smooth animation; search, select all/none, per-tech picked/not-picked stats inline; selected techs sort to top alphabetically; collapsed mode shows avatars with stats' },
      { type: 'new', text: 'Hide agents — eye button on each tech in Timeline Explorer to hide inactive agents; hidden techs collapse to a bottom section; show/hide persisted in sessionStorage' },
      { type: 'new', text: 'Empty day collapsing — consecutive days with no matching tickets in Day by Day rolling view are collapsed into a single compact dashed separator line (e.g., "6 days · Feb 6 – Feb 13 · no matching tickets")' },
      { type: 'new', text: 'Batch timeline API endpoint — GET /api/dashboard/timeline accepts multiple techIds and a period (date/weekStart/month); runs avoidance analysis in parallel for all selected techs; 30-second read cache' },
      { type: 'new', text: 'Timeline button on main Dashboard header — blue outlined button with Layers icon navigates directly to /timeline' },
      { type: 'new', text: 'Full-date ticket timestamps in multi-day views — ticket rows show "1-16 Fri. 3:03 AM" format in weekly/monthly instead of ambiguous "Fri 3:03 AM"' },
      { type: 'improved', text: 'Timeline markers are compact — "REZA ONLINE — 08:00 VANCOUVER" shortened to "Reza on · 8am Van"; city names abbreviated (Vancouver→Van, Toronto→Tor, etc.); marker colors (green/blue/red) carry the meaning' },
      { type: 'improved', text: 'Timeline markers sorted by time — when no tickets trigger markers (empty days), remaining agent on/HQ on/agent off markers now sort chronologically instead of code-insertion order' },
      { type: 'improved', text: 'Header toggle layout stabilized — Daily/Weekly/Monthly buttons, date picker, Next button, and Today/This Week/This Month button all use fixed-width slots and invisible placeholders instead of conditional rendering, eliminating layout shifts when switching views' },
      { type: 'improved', text: 'Coverage filter bar moved to full width — filter bar now spans above both Picked and Not Picked columns so it is clearly a shared filter, not just for the right column' },
      { type: 'improved', text: 'Coverage Timeline button relocated — moved from the Picked column header to a tall button alongside the summary cards for better visibility' },
      { type: 'improved', text: 'MergedTimelineModal fully refactored — ~490 lines reduced to ~120 by extracting all rendering and logic into shared timeline/* modules (TimelineCore, TimelineTicketRow, TimelineSeparators, timelineUtils); identical visual behavior' },
      { type: 'improved', text: 'Loading overlay on Timeline Explorer — same fancy multi-ring spinner with backdrop blur as the main Dashboard, shown during initial tech list load and all data fetches' },
      { type: 'fixed', text: 'Monthly coverage timeline cut off at 14 days — getWeekdaysInRange had a hardcoded loop limit of 14 iterations; now dynamically computed from the actual date range to cover any month' },
      { type: 'fixed', text: 'Per-tech picked count mismatch — stats used _techFirstName string matching which missed extended tickets; fixed to use assignedTechId for accurate counting' },
    ],
  },
  {
    version: '1.2.1-preview',
    date: 'February 26, 2026',
    entries: [
      { type: 'new', text: 'Technician detail page fully redesigned — 2,500-line monolith refactored into 9 focused sub-components (TechDetailHeader, MetricsRibbon, OverviewTab, TicketBoardTab, CoverageTab, CSATTab, MergedTimelineModal, FilterBar, and shared constants/utils)' },
      { type: 'new', text: '4-tab structure replaces 7 flat tabs — Overview, Tickets, Coverage, and CSAT; the Tickets tab has its own sub-navigation pills (All Open, Self-Picked, Assigned, Closed)' },
      { type: 'new', text: 'Compact single-row sticky header — tech identity (photo, name, location, timezone, schedule) on the left; Daily/Weekly toggle, date navigation, and export all grouped on the right' },
      { type: 'new', text: 'Slim metrics ribbon — replaces the 5 large clickable stat cards with a single unclickable horizontal row of key figures; ribbon lives inside the Tickets tab where it is contextually relevant' },
      { type: 'new', text: 'Ticket list redesigned as a strict CSS-grid table — columns for Priority, Ticket #, Subject/Requester, Status, Category, and Time Metric; alternating row backgrounds for scanability; "badge diet" reduces visual noise' },
      { type: 'new', text: 'Include filter added to Coverage and Merged Timeline — one-line filter bar with [Exclude ▼] [exclude text] | [include text] [Include ▼]; include filter shows only tickets matching the specified keywords or categories' },
      { type: 'new', text: 'OR syntax in both filter inputs — use `|` to combine multiple terms (e.g. "cpu | printer | vpn" matches any ticket containing any of those words)' },
      { type: 'new', text: 'Category filter dropdowns replace pill walls — compact popovers with checkbox lists for both Exclude and Include; no more horizontal scrolling wall of pills in the Coverage and Timeline filter bars' },
      { type: 'new', text: 'Day by Day / Combined toggle in Merged Timeline weekly view — "Day by Day" shows tickets grouped and separated by date with per-day headers; "Combined" collapses all days to time-of-day order across the whole week' },
      { type: 'new', text: 'Weekend day separators in combined Merged Timeline — automatic divider lines mark date boundaries, labelled with weekday name and holiday info if applicable' },
      { type: 'new', text: 'Coverage analysis now available for all technicians — removed Eastern/Atlantic-only restriction; Pacific, Mountain, Central, and other timezones now show full coverage data' },
      { type: 'new', text: 'Future days blocked from navigation — Next Day / Next Week buttons hidden when already on today or the current week; date picker max is set to today; Coverage timeline filters out any future days automatically' },
      { type: 'improved', text: 'Overview tab visually distinct from other tabs — subtle background tint on active Overview, making it clear it is an analytics view rather than a data list' },
      { type: 'improved', text: 'Overview stat rows are compact — replaced tall metric boxes with a tight horizontal StatRow; large numbers with small labels replaced by balanced size hierarchy' },
      { type: 'improved', text: 'Weekly Overview order corrected — Weekly Summary and Self-Picked vs Assigned bar now appear above the Daily Breakdown grid instead of below it' },
      { type: 'improved', text: 'Merged Timeline stays open during date navigation — clicking Previous, Next, or Today inside the timeline modal no longer closes and reopens the modal; data refreshes in place' },
      { type: 'improved', text: 'Semantic color palette applied throughout — decorative purple/orange/yellow replaced with a strict system: red for Open/Urgent, amber for Pending, emerald for Resolved/Closed/picked, slate for neutral' },
      { type: 'improved', text: 'Coverage filter shared between the Coverage tab and Merged Timeline — any exclude/include change made in one view is immediately reflected in the other without resetting' },
      { type: 'fixed', text: 'Agent online/offline markers in Merged Timeline showing incorrect times for non-Eastern timezones — rewritten to use Intl.DateTimeFormat for DST-accurate UTC offset calculation (fixes Mountain Time / Edmonton and similar)' },
      { type: 'fixed', text: 'Merged Timeline closing on prev/next navigation — removed the erroneous onClose() calls from the navigation button handlers inside the modal' },
      { type: 'fixed', text: 'Coverage Daily Breakdown and timeline including tomorrow and future days when viewing the current week — future dates are now filtered before rendering' },
    ],
  },
  {
    version: '1.2.0-preview',
    date: 'February 25, 2026',
    entries: [
      { type: 'new', text: 'Coverage Analysis tab on technician detail — shows overnight eligible tickets (previous business day 5 PM PT → 9 AM PT) split into "Picked by tech" vs "Not Picked" with full ticket lists' },
      { type: 'new', text: 'Merged Timeline modal — chronological view of all overnight + daytime tickets with picked (green) vs not-picked (grey/dimmed) visual coding, filterable in real time' },
      { type: 'new', text: 'Timeline markers — "Agent Start", "Vancouver Online (9 AM PT)", and "Agent End" separator lines inserted at correct chronological positions in the merged timeline' },
      { type: 'new', text: 'Extended timeline to 5 PM PT — merged view now shows tickets arriving after 9 AM through end of business day, separated by the HQ-online marker' },
      { type: 'new', text: 'Overnight vs early-morning ticket indicators — moon icon for tickets arriving before 5 AM ET, sunrise icon for 5 AM ET and later, with subtle background tinting' },
      { type: 'new', text: 'Exclude filters on "Not Picked" — keyword search and clickable category pills to hide irrelevant overnight tickets; click any category badge on a ticket row to instantly exclude that category' },
      { type: 'new', text: 'Prev/Next navigation inside merged timeline modal — arrow buttons to step through days or weeks without closing the modal' },
      { type: 'new', text: 'Wait-time metric on coverage tickets — purple badge showing how long each ticket sat before first assignment (e.g., "⏱ 2h15m")' },
      { type: 'new', text: 'Per-technician work schedules — new Settings page section to configure each tech\'s start time, end time, and timezone with one-click segmented controls' },
      { type: 'new', text: 'PATCH /api/visuals/agents/:id/schedule endpoint — save per-tech work hours and timezone independently of FreshService sync' },
      { type: 'new', text: 'FreshService timezone normalization — human-readable timezone strings (e.g., "Pacific Time (US & Canada)") automatically mapped to IANA identifiers on sync and in the UI' },
      { type: 'new', text: 'Coverage analysis backend service — avoidanceAnalysisService.js computes overnight eligible/picked/not-picked ticket lists per tech with extended-day ticket loading' },
      { type: 'improved', text: 'Coverage analysis scoped to Eastern/Atlantic technicians only — HQ (Pacific) techs see a clear "not applicable" message instead of empty data' },
      { type: 'improved', text: 'Tech sync no longer overwrites manually-set timezones — upsert preserves timezone, location, showOnMap, and isMapManager fields' },
      { type: 'improved', text: 'Two-column side-by-side layout for picked vs not-picked tickets with both columns flush at the top' },
      { type: 'improved', text: 'Ticket rows are single-line compact — ticket number removed (link icon retained), subject truncates, all metadata on one row' },
      { type: 'improved', text: 'Agents endpoint now supports includeInactive query parameter for the schedules settings page' },
      { type: 'fixed', text: 'Removed old avoidance badge/scoring system (Flagged/Watch/Good) from dashboard cards and settings — replaced by transparent ticket-list approach' },
      { type: 'database', text: 'New columns: technicians.work_start_time (VARCHAR 5) and technicians.work_end_time (VARCHAR 5) — nullable, migration included, uses IF NOT EXISTS for safe re-run' },
    ],
  },
  {
    version: '1.1.2-preview',
    date: 'February 23, 2026',
    entries: [
      { type: 'new', text: 'Expandable ticket drilldown in compact view — click the chevron on any technician row to see all tickets for the period, with self-picked tickets highlighted and closed tickets shown in a muted style' },
      { type: 'new', text: 'Ticket drilldown works in daily, weekly, and monthly compact views — sections automatically label as "Today\'s tickets", "This week\'s tickets", or "This month\'s tickets"' },
      { type: 'new', text: 'Closed/Resolved section in drilldown — tickets that were closed appear in both the main list and a dedicated greyed-out section below a divider' },
      { type: 'new', text: 'Expand All / Collapse All button — appears in compact view header to toggle all technician drilldowns at once' },
      { type: 'new', text: 'Centralized ExpandableTicketList component — single source of truth for ticket row rendering, grouping, and styling across all views' },
      { type: 'new', text: 'Automatic session recovery on 401 — expired sessions silently re-authenticate via Azure AD token exchange instead of showing a dead "Authentication required" screen' },
      { type: 'improved', text: 'SSE reconnection with exponential backoff — connection status stays "Connecting..." during retries instead of falsely showing "Offline" on first load' },
      { type: 'improved', text: 'Ticket drilldown rows show full requester name and email in brackets (previously only showed first name)' },
      { type: 'improved', text: 'Ticket drilldown sorted by arrival time (newest first) with date shown in weekly/monthly views (e.g., "Mon, 2/23 11:42 AM")' },
      { type: 'improved', text: 'Error retry button on dashboard now retries loading the current view instead of triggering a full FreshService sync' },
      { type: 'fixed', text: 'Weekly ticket counts showing 0 on current week — weeklyTickets filter now uses timezone-aware boundaries (America/Los_Angeles) consistent with daily breakdown calculations' },
      { type: 'fixed', text: 'SSE connection getting stuck on "Offline" after auth/network hiccup — EventSource now auto-recreates with backoff instead of staying closed' },
      { type: 'fixed', text: '"Authentication required" screen with broken Retry button — 401 errors now trigger silent token re-exchange or redirect to login' },
    ],
  },
  {
    version: '1.1.0-preview',
    date: 'February 22, 2026',
    entries: [
      { type: 'new', text: 'Technician detail Overview tab — period performance summary with metrics, daily breakdown, self-pick rate, assigners, and category breakdown' },
      { type: 'new', text: 'Daily/Weekly toggle on technician detail page — switch views without navigating back to the dashboard' },
      { type: 'new', text: 'Clickable day boxes in weekly view — click a day on any technician\'s weekly breakdown to jump directly to that tech\'s daily detail' },
      { type: 'new', text: 'Clickable mini-calendar in weekly mode — click any day in the top calendar bar to switch to that day\'s daily view' },
      { type: 'new', text: 'Day-of-month numbers shown on weekly calendars — both the dashboard mini-calendar and per-technician weekly breakdown now display date numbers (e.g., Mon 19, Tue 20)' },
      { type: 'new', text: 'Backend read cache middleware — server-side response caching (10-15s TTL) on all dashboard endpoints, cleared automatically on sync' },
      { type: 'new', text: 'Frontend data cache with stale-while-revalidate, request deduplication, and LRU eviction' },
      { type: 'new', text: 'Hover prefetch on technician cards — data is preloaded when hovering over a technician card for faster navigation' },
      { type: 'improved', text: 'Loading overlay now appears when switching dates in daily mode (previously only showed for weekly/monthly switches)' },
      { type: 'improved', text: 'Weekly summary metrics redesigned — Total and Closed counts are now visually highlighted with bold filled cards; other metrics use a simplified neutral palette' },
      { type: 'improved', text: 'Day box hover animation — individual day boxes in weekly breakdown scale up with a blue ring on hover for clear click affordance' },
      { type: 'improved', text: 'Back navigation preserves origin view — clicking a day in weekly view and pressing Back correctly returns to weekly dashboard, not daily' },
      { type: 'fixed', text: 'SSE connection shows "Connecting..." instead of false "Offline" during initial page load — added three-state connection status (connecting/connected/disconnected)' },
      { type: 'fixed', text: 'Technician detail crash on navigation — added null guard in getInitials() and race-safe fetch with sequence tracking' },
      { type: 'fixed', text: 'Weekly technician detail showing 0s on first load — bypassed frontend cache for weekly detail fetch to avoid stale data from cache dedup race condition' },
      { type: 'fixed', text: 'Week range display stuck on "Loading..." — falls back to local selectedWeek state when API weekStart field is missing' },
    ],
  },
  {
    version: '1.0.0',
    date: 'February 18, 2026',
    entries: [
      { type: 'new', text: 'Real-time IT helpdesk dashboard with SSE live updates' },
      { type: 'new', text: 'Daily, weekly, and monthly ticket views with calendar navigation' },
      { type: 'new', text: 'Self-picked vs assigned ticket detection algorithm' },
      { type: 'new', text: 'Smart search with OR/AND operators and category filtering' },
      { type: 'new', text: 'Azure AD SSO authentication replacing password login' },
      { type: 'new', text: 'Azure deployment with App Service, Static Web Apps, and PostgreSQL' },
      { type: 'new', text: 'GitHub Actions CI/CD for automated backend and frontend deployments' },
      { type: 'new', text: 'Profile photo sync from Azure AD (Entra ID)' },
      { type: 'new', text: 'CSAT score tracking with feedback display' },
      { type: 'new', text: 'Technician map visualization page' },
      { type: 'new', text: 'Excel/XLSX ticket export with formatting' },
      { type: 'new', text: 'LLM-powered auto-response configuration panel' },
      { type: 'improved', text: 'Activity analysis progress logging every 50 tickets during sync' },
      { type: 'improved', text: 'Compact and grid view modes for technician cards' },
      { type: 'fixed', text: 'Timezone bug causing tomorrow\'s tickets to appear in Pacific evening' },
      { type: 'fixed', text: 'SPA routing 404 on page refresh with staticwebapp.config.json' },
      { type: 'fixed', text: 'Cross-origin session cookies for Static Web App to App Service' },
      { type: 'fixed', text: 'Database schema drift resolved with catch-all migration' },
      { type: 'fixed', text: 'Photo sync using incorrect API base URL on production' },
    ],
  },
];
