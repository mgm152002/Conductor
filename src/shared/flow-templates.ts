import type { FlowEdge, FlowNode, FlowSchedule } from './agent-flows';

// Ready-made flows. A template names its steps by role; the editor fills in
// whichever of the user's agents fits each role best.

export type TemplateRole = 'scraper' | 'tailor' | 'applier';
export interface FlowTemplate {
  id: string;
  title: string;
  summary: string;
  roles: Array<{ role: TemplateRole; label: string; hint: RegExp }>;
  build(agents: Record<TemplateRole, string>): { name: string; input: string; nodes: FlowNode[]; edges: FlowEdge[]; schedule: FlowSchedule | null };
}

const SIMPLIFY = 'https://github.com/SimplifyJobs/Summer2027-Internships';

export const INTERNSHIP_INPUT = `Roles: software engineering internships (backend or full-stack)
Locations: United States, or remote
Must have: still open and accepting applications
Skip: anything that needs US citizenship or a security clearance
How many: the 10 newest matching postings`;

export const INTERNSHIP_TEMPLATE: FlowTemplate = {
  id: 'summer-2027-internships',
  title: 'Summer 2027 internships',
  summary: 'Find matching internships, tailor a resume for each into its own Drive folder, email you the list, and apply when you reply.',
  roles: [
    { role: 'scraper', label: 'Finds the jobs', hint: /scrap|search|find|research|browse/i },
    { role: 'tailor', label: 'Tailors resumes', hint: /resume|cv|tailor|writer/i },
    { role: 'applier', label: 'Applies', hint: /appl|submit|form/i },
  ],
  build(agents) {
    const nodes: FlowNode[] = [
      { id: 'find', kind: 'agent', agentId: agents.scraper, x: 60, y: 60, prompt: `Find internship postings that match what I asked for. Look in ${SIMPLIFY} (the README tables, and its other listed sources if needed) and open each posting to confirm it is still open.\n\nWhat I want:\n{{input}}\n\nInclude ONLY postings that match all of it; if fewer match, return fewer. Do not pad the list. Reply with a numbered list, one posting per item: company, role, location, the direct apply link, and a two-line summary of the requirements and the skills they ask for.` },
      { id: 'tailor', kind: 'agent', agentId: agents.tailor, x: 362, y: 60, prompt: `For each posting in the list you were given:\nFirst check Google Drive (under "Applications / <any date> / <Company> - <Role>" or by searching for that company and role) for an already saved tailored resume PDF. Unless explicitly asked in this run's input or revision feedback to rebuild or modify it, reuse the most recent matching Drive PDF (verify it is accessible via a link anyone can open) and skip re-running the tailoring pipeline for that posting.\nOnly when no matching PDF exists in Drive—or when explicitly asked to rebuild it:\n0. Follow your standing instructions and use your own resume tools and pipeline exactly as they say; this workflow's steps share one workspace (look in the workspace and shared folders, and install anything missing, such as TeX).\n1. Find my base resume and pipeline (search your memory, the workspace and the shared folder).\n2. Rewrite it for that posting: reorder and reword real experience to match what they ask for; never invent experience.\n3. With the Google Drive tool, create or open "Applications / <today's date> / <Company> - <Role>" and upload the tailored resume (PDF) into it. Your Drive tool runs on my Mac and cannot see the sandbox, so first copy each PDF out with save_to_mac and upload from the Mac path it returns (the upload tool's local path); never paste base64. If a Drive file with the same name is already in the folder, replace it with the new PDF (upload it as a new version) so the link stays the same. Get a link anyone with it can open.\nIf you cannot find or make a resume for a posting, do not invent one: say "RESUME FAILED" and why, first thing in your reply.\nReply with the numbered list again, each item keeping its company, role and apply link, plus "Resume: <Drive link>" (and note if reused from Drive).` },
      { id: 'email', kind: 'agent', agentId: agents.tailor, x: 664, y: 60, prompt: `Email me the list with email_send. If any posting has no resume link, say so in the first line of the body and start the subject with "ACTION NEEDED:". Subject: "Internships found: <count> to review". In the body, one item per line block: number, company, role, location, apply link, resume link. End with: "Reply "apply to all" to apply to every one, or list the numbers to apply to (for example "1, 3, 4"), or "none".".` },
      { id: 'reply', kind: 'reply', agentId: '', waitHours: 24, x: 966, y: 60, prompt: '' },
      { id: 'apply', kind: 'agent', agentId: agents.applier, x: 1268, y: 60, prompt: `My reply tells you which of the postings to apply to ("apply to all" means every one; numbers mean those items; "none" means stop and do nothing). The numbered posting list with each resume link is in the work you were given from the tailoring step.\nFor each chosen posting: open the apply link, fill in the application from my saved details, attach the tailored resume from its Drive link, and submit. Do not skip easily—never skip just because a portal requires account creation, email verification, an OTP code, fixing auto-parsed fields, or multi-page forms; retry transient issues cleanly (2-3 attempts) before marking failed.\n- Resume parser / Autofill: Whenever Workday or any other HR portal offers "Autofill with Resume", "Apply with Resume", or a resume-parser option, always use it first with the tailored resume PDF instead of manually entering experience/education from scratch. Then review and fix any parsed fields against my saved profile before submitting.\n- Email / OTP verification codes & verification links: Never navigate away from or refresh a portal tab waiting for a verification code or account verification. Keep the portal tab open and open Gmail (https://mail.google.com/mail/u/0/#inbox) in a second tab with chrome_browser_new_tab. For OTP codes, copy the latest code, switch back to the portal tab with chrome_browser_switch_tab without reloading it, and enter the code. For verification links, click the link (or open its href), check chrome_browser_list_tabs if a new tab opened to confirm verification, then switch back to the portal tab to sign in and submit. Close extra tabs with chrome_browser_close_tab when done.\n- Drafts and mandatory agreements: Complete and confirm final submission rather than leaving an application in draft unless genuinely blocked. Decline optional SMS/marketing opt-ins per my saved profile, but accept mandatory acknowledgments/terms required to submit (such as application terms or combined arbitration/communications checkboxes) unless my profile explicitly forbids them.\n- Hard blockers only: Skip (and state why) only for an explicit hard eligibility disqualifier conflicting with my saved profile, a CAPTCHA/human-verification challenge, or a required question only I can answer.\nThen email me a report with email_send: for each posting whether it was applied to, skipped or failed, with the reason, and the company and apply link.` },
    ];
    return {
      name: 'Summer 2027 internships',
      input: INTERNSHIP_INPUT,
      nodes,
      edges: [{ from: 'find', to: 'tailor' }, { from: 'tailor', to: 'email' }, { from: 'email', to: 'reply' }, { from: 'reply', to: 'apply' }, { from: 'tailor', to: 'apply' }],
      schedule: null,
    };
  },
};

export const WATCH_BATCH_INTERNSHIP_TEMPLATE: FlowTemplate = {
  id: 'watch-simplify-batch-internships',
  title: 'Watch Simplify & batch apply',
  summary: 'Pin a watcher on Simplify GitHub, scrape newly added postings, loop through them in small batches so LLMs stay focused, tailor resumes, and apply.',
  roles: [
    { role: 'scraper', label: 'Scrapes new postings', hint: /scrap|search|find|research|browse/i },
    { role: 'tailor', label: 'Tailors resumes', hint: /resume|cv|tailor|writer/i },
    { role: 'applier', label: 'Applies', hint: /appl|submit|form/i },
  ],
  build(agents) {
    const nodes: FlowNode[] = [
      {
        id: 'watch',
        kind: 'watch',
        agentId: '',
        watchUrl: SIMPLIFY,
        watchMode: 'github',
        watchIntervalMinutes: 15,
        watchEnabled: true,
        prompt: '',
        x: 60,
        y: 60,
      },
      {
        id: 'scrape',
        kind: 'agent',
        agentId: agents.scraper,
        x: 362,
        y: 60,
        prompt: `The watcher detected new changes on ${SIMPLIFY}. Inspect the watcher's diff (and open ${SIMPLIFY} if needed) to extract ONLY the newly added internship postings that match my criteria.\n\nWhat I want:\n{{input}}\n\nOpen each matching posting to confirm it is still open. Return ONLY a JSON array (inside a \`\`\`json block) of matching postings where each object has: company, role, location, applyUrl, and requirementsSummary. If no new postings match, return [].`,
      },
      {
        id: 'batch',
        kind: 'batch',
        agentId: '',
        batchSize: 3,
        batchMode: 'auto',
        maxBatches: 20,
        onBatchError: 'continue',
        prompt: '',
        x: 664,
        y: 60,
      },
      {
        id: 'tailor',
        kind: 'agent',
        agentId: agents.tailor,
        x: 966,
        y: 60,
        prompt: `You are given ONE small batch of job postings from the batch loader. Process ONLY the postings in this batch:\n1. Check Google Drive ("Applications / <any date> / <Company> - <Role>") to reuse an existing tailored resume PDF if present; otherwise tailor my base resume for each posting in this batch, export via save_to_mac, upload to Google Drive, and get a shareable link.\n2. Reply with a numbered list of ONLY this batch's postings, each with company, role, location, applyUrl, and "Resume: <Drive link>".`,
      },
      {
        id: 'apply',
        kind: 'agent',
        agentId: agents.applier,
        x: 1268,
        y: 60,
        prompt: `For each posting in this batch (from the tailoring step above): open the apply link, fill in the application using my saved details and the tailored resume from its Drive link, and submit. Skip only for explicit hard eligibility disqualifiers, CAPTCHA, or required questions only I can answer. Summarize what was submitted, skipped, or failed for this batch.`,
      },
    ];
    return {
      name: 'Watch Simplify & batch apply',
      input: INTERNSHIP_INPUT,
      nodes,
      edges: [
        { from: 'watch', to: 'scrape' },
        { from: 'scrape', to: 'batch' },
        { from: 'batch', to: 'tailor' },
        { from: 'tailor', to: 'apply' },
      ],
      schedule: null,
    };
  },
};

export const FLOW_TEMPLATES: FlowTemplate[] = [INTERNSHIP_TEMPLATE, WATCH_BATCH_INTERNSHIP_TEMPLATE];

/** The agent whose name best fits a role; any agent when none does. */
export function pickAgent(role: { hint: RegExp }, agents: ReadonlyArray<{ id: string; name: string; description?: string }>): string | undefined {
  return (agents.find((agent) => role.hint.test(agent.name)) ?? agents.find((agent) => role.hint.test(agent.description ?? '')) ?? agents[0])?.id;
}
