import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  countTasks,
  createTask,
  deleteTask,
  getTask,
  listTasks,
  MAX_TASK_NAME_LENGTH,
  MAX_TASK_PROMPT_LENGTH,
  MAX_TASKS_PER_KEY,
  MAX_WEBHOOK_URL_LENGTH,
  TaskInputError,
  updateTask,
  type ChatTask,
} from '../services/chat-tasks.js';
import { isTaskRunning, launchTask } from '../services/chat-task-runner.js';
import { buildPayload, deliverWebhook, webhookUrlProblem } from '../services/chat-webhook.js';
import { canonicalTimeZone, isValidDate, isValidTimeZone, TIME_PATTERN } from '../services/chat-schedule.js';
import { hashClientProfileKey } from '../lib/system-prompt.js';
import { MAX_MODEL_LENGTH } from '../services/chat-store.js';
import { badRequest, callerOf, conflict, idParam, modelAllowed, notFound } from './chat-http.js';

// Scheduled tasks of the /chat app, mounted under /chat/api/tasks after the
// chat auth middleware:
//   GET    /                    — the caller's tasks
//   POST   /                    — { name, prompt, model?, schedule, timezone, webhookUrl?, enabled? }
//   GET    /:id
//   PATCH  /:id                 — any of the above, plus rotateSecret: true
//   DELETE /:id
//   POST   /:id/run             — runs it now, in the background (202)
//   POST   /:id/test-webhook    — POSTs a signed test delivery, once
//
// schedule: { kind: 'once', date: 'YYYY-MM-DD', time: 'HH:MM' } or
// { kind: 'weekly', days: [0-6] (0 = Sunday), time: 'HH:MM' }, read in
// `timezone` (IANA). A task carries `running` while a run is in flight.
// Saving a task (POST or PATCH) binds it to the caller's key: it runs only
// while the owner's key is still that one.

export const chatTasksRouter = Router();

const scheduleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('once'),
    date: z.string().refine(isValidDate, 'invalid date'),
    time: z.string().regex(TIME_PATTERN, 'invalid time'),
  }).strict(),
  z.object({
    kind: z.literal('weekly'),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    time: z.string().regex(TIME_PATTERN, 'invalid time'),
  }).strict(),
]);

const nonBlank = (s: string): boolean => s.trim().length > 0;

const taskSchema = z.object({
  name: z.string().max(MAX_TASK_NAME_LENGTH).refine(nonBlank, 'name is empty'),
  prompt: z.string().max(MAX_TASK_PROMPT_LENGTH).refine(nonBlank, 'prompt is empty'),
  model: z.string().max(MAX_MODEL_LENGTH).nullable().optional(),
  schedule: scheduleSchema,
  // Stored canonical ("america/bogota" → "America/Bogota").
  timezone: z.string().refine(isValidTimeZone, 'invalid time zone').transform(tz => canonicalTimeZone(tz)!),
  webhookUrl: z.string().max(MAX_WEBHOOK_URL_LENGTH).nullable().optional(),
  enabled: z.boolean().optional(),
}).strict();

const patchSchema = taskSchema.partial().extend({ rotateSecret: z.boolean().optional() }).strict();

const issues = (error: z.ZodError): string => error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join(', ');

/** The caller's key, as the task stores it: saving binds the task to this key. */
const keyHashOf = (res: Response): string => hashClientProfileKey(callerOf(res).token);

/**
 * A task as the caller sees it: whether it runs now, and whether it was saved
 * by another key than the caller's (one since regenerated). Such a task's
 * webhook may be someone else's: the form then asks for it again.
 */
function present(res: Response) {
  const caller = keyHashOf(res);
  return ({ keyHash, ...task }: ChatTask) => ({ ...task, running: isTaskRunning(task.id), keyChanged: keyHash !== caller });
}

function loadTask(req: Request, res: Response): ChatTask | null {
  const id = idParam(req);
  const task = id === null ? null : getTask(callerOf(res).owner, id);
  if (!task) notFound(res, 'Task');
  return task;
}

/** The checks zod cannot make; true when the request was answered with a 400. */
function refused(res: Response, input: { model?: string | null; webhookUrl?: string | null }): boolean {
  if (!modelAllowed(callerOf(res).caller, input.model)) {
    badRequest(res, `Model '${input.model}' is not available to this key.`);
    return true;
  }
  const problem = input.webhookUrl?.trim() ? webhookUrlProblem(input.webhookUrl) : null;
  if (problem) {
    badRequest(res, problem);
    return true;
  }
  return false;
}

chatTasksRouter.get('/', (_req: Request, res: Response) => {
  res.json({ tasks: listTasks(callerOf(res).owner).map(present(res)) });
});

chatTasksRouter.post('/', (req: Request, res: Response) => {
  const parsed = taskSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, issues(parsed.error));
  if (refused(res, parsed.data)) return;
  const { owner } = callerOf(res);
  if (countTasks(owner) >= MAX_TASKS_PER_KEY) {
    return conflict(res, `Límite de ${MAX_TASKS_PER_KEY} tareas alcanzado: borra alguna para crear otra.`);
  }
  try {
    res.status(201).json(present(res)(createTask(owner, parsed.data, keyHashOf(res))));
  } catch (err) {
    if (err instanceof TaskInputError) return badRequest(res, err.message);
    throw err;
  }
});

chatTasksRouter.get('/:id', (req: Request, res: Response) => {
  const task = loadTask(req, res);
  if (task) res.json(present(res)(task));
});

chatTasksRouter.patch('/:id', (req: Request, res: Response) => {
  const parsed = patchSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, issues(parsed.error));
  if (refused(res, parsed.data)) return;
  const task = loadTask(req, res);
  if (!task) return;
  try {
    const updated = updateTask(callerOf(res).owner, task.id, parsed.data, keyHashOf(res));
    if (!updated) return notFound(res, 'Task');
    res.json(present(res)(updated));
  } catch (err) {
    if (err instanceof TaskInputError) return badRequest(res, err.message);
    throw err;
  }
});

chatTasksRouter.delete('/:id', (req: Request, res: Response) => {
  const id = idParam(req);
  if (id === null || !deleteTask(callerOf(res).owner, id)) return notFound(res, 'Task');
  res.status(204).end();
});

chatTasksRouter.post('/:id/run', (req: Request, res: Response) => {
  const task = loadTask(req, res);
  if (!task) return;
  const started = launchTask(task.id, callerOf(res).owner, req.socket.localPort ?? 0);
  if (started === 'running') return conflict(res, 'Esta tarea ya se está ejecutando.');
  if (started === 'owner-busy') return conflict(res, 'Ya tienes otra tarea en curso: espera a que termine.');
  if (started === 'busy') return conflict(res, 'Hay otras tareas en curso: inténtalo en un minuto.');
  res.status(202).json(present(res)(task));
});

chatTasksRouter.post('/:id/test-webhook', async (req: Request, res: Response) => {
  const task = loadTask(req, res);
  if (!task) return;
  if (!task.webhookUrl || !task.webhookSecret) return badRequest(res, 'Esta tarea no tiene webhook.');
  const payload = buildPayload({
    type: 'task.test',
    task: { id: task.id, name: task.name },
    run: null,
    answer: 'Prueba del webhook: si verificas la firma, esta entrega es auténtica.',
    error: null,
    sources: [],
  });
  const delivery = await deliverWebhook(task.webhookUrl, task.webhookSecret, payload, { retries: 0 });
  res.json(delivery);
});
