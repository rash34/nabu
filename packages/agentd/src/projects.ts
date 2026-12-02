import type { ProjectView, ProposedAction, TaskAttachment } from '@nabu/shared';
import { audit, newId, now, type Db } from './db.js';
import { checkPath } from './workspace.js';

// Projects: the folders and repos the user works on, each with a few words on what it is
// ("Acme CRM: reservations, flight codes, pricing"). They let Nabu see that a request in a
// conversation is really a change in a project, and do it there: change, commit, push for approval, reply.

interface ProjectRow {
  id: string;
  name: string;
  path: string;
  is_repo: number;
  description: string;
  created_at: number;
}

const toView = (r: ProjectRow): ProjectView => ({
  id: r.id,
  name: r.name,
  path: r.path,
  isRepo: !!r.is_repo,
  description: r.description,
  createdAt: r.created_at,
});

export function listProjects(db: Db): ProjectView[] {
  return (db.prepare('SELECT * FROM projects ORDER BY name').all() as unknown as ProjectRow[]).map(toView);
}

export function getProject(db: Db, id: string): ProjectView {
  const r = db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as unknown as ProjectRow | undefined;
  if (!r) throw new Error('Project not found');
  return toView(r);
}

export async function createProject(db: Db, p: { name: string; path: string; description: string }): Promise<ProjectView> {
  if (!p.name.trim()) throw new Error('Name is required');
  const c = await checkPath(p.path.trim());
  if (!c.ok) throw new Error(c.error === 'not_absolute' ? 'Klasörün tam yolunu girin' : 'Klasör bulunamadı');
  const id = newId();
  db.prepare('INSERT INTO projects (id, name, path, is_repo, description, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    p.name.trim().slice(0, 80),
    p.path.trim(),
    c.isRepo ? 1 : 0,
    p.description.trim().slice(0, 600),
    now(),
  );
  audit(db, 'user', 'project.create', { id, name: p.name, isRepo: c.isRepo });
  return getProject(db, id);
}

export function deleteProject(db: Db, id: string): void {
  db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  audit(db, 'user', 'project.delete', { id });
}

/** The projects as the reflection model reads them; empty when there are none. */
export function projectsForPrompt(db: Db): string {
  const ps = listProjects(db);
  if (!ps.length) return '';
  return ps.map((p) => `- ${p.name}: ${p.description || '(no description)'}`).join('\n');
}

/** Find a project by the name a model wrote (loose match). */
export function projectByName(db: Db, name: string | null | undefined): ProjectView | null {
  const n = (name ?? '').trim().toLocaleLowerCase();
  if (!n) return null;
  const ps = listProjects(db);
  return ps.find((p) => p.name.toLocaleLowerCase() === n) ?? ps.find((p) => n.includes(p.name.toLocaleLowerCase()) || p.name.toLocaleLowerCase().includes(n)) ?? null;
}

/** The conversation an observation belongs to, as a task attachment (read-only). */
export function chatAttachmentFor(db: Db, observationId: string | undefined): Extract<TaskAttachment, { kind: 'chat' }> | null {
  if (!observationId) return null;
  const o = db
    .prepare(
      `SELECT o.source_id, COALESCE(o.thread_key, o.id) AS thread_key, o.subject, s.kind FROM observations o JOIN sources s ON s.id = o.source_id WHERE o.id = ?`,
    )
    .get(observationId) as { source_id: string; thread_key: string; subject: string | null; kind: string } | undefined;
  if (!o) return null;
  return { kind: 'chat', sourceId: o.source_id, threadKey: o.thread_key, name: (o.subject ?? '').replace(/^WhatsApp · /, ''), sourceKind: o.kind };
}

/**
 * The job of doing a request in a project. Code changes stay local until the user approves the push;
 * the reply to the person who asked is prepared last, as a draft the user sends.
 */
export function projectAction(
  p: ProjectView,
  req: { request: string; why: string; chat: Extract<TaskAttachment, { kind: 'chat' }> | null; label?: string },
): ProposedAction {
  const where = req.chat ? ` in the conversation "${req.chat.name}"` : '';
  const instruction =
    `Request${where}: ${req.request}\nWhy it matters: ${req.why}\n\n` +
    `Do this in the project "${p.name}" (${p.description || 'no description'}), attached as a ${p.isRepo ? 'git repository' : 'folder'}.\n` +
    `1. ${req.chat ? 'Read the conversation (read_conversation) to understand exactly what is asked. ' : ''}Find where this lives in the project: list and search the files, then read the relevant ones before changing anything.\n` +
    '2. Make the smallest correct change. Never invent business values (prices, codes, names, dates) that are not in the conversation; if one is missing, do not guess: stop and say exactly what is missing.\n' +
    (p.isRepo
      ? '3. Check git_diff, then git_commit with a clear message, then request_push. The push happens only after the user approves it.\n'
      : '3. List the files you changed.\n') +
    (req.chat
      ? '4. Finally save_draft a short reply for that conversation, in the language of its messages, telling them what was changed. ' +
        (p.isRepo ? 'Say it will be live once the change is published; do not claim it is live already. ' : '') +
        'Write it as a chat message: no subject, no headings, no markdown. Do not send anything.\n'
      : '') +
    'Report briefly what you changed and where.';
  return {
    kind: 'project',
    label: req.label ?? `${p.name}: ${req.request}`.slice(0, 90),
    instruction,
    projectId: p.id,
    attachments: [{ kind: p.isRepo ? 'repo' : 'folder', path: p.path }, ...(req.chat ? [req.chat] : [])],
  };
}
