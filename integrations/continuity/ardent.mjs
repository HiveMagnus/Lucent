import { handle, selfTest } from './session.mjs';
import { sha256 } from './emberfold/index.js';
// Ardent observer only. A closed, bounded cache is private to this gateway.
export default function () {
  const sessions = new Map();
  const counts = { observed: 0, commands: 0, review: 0, ignored: 0 };
  function prune() {
    for (const [id, s] of sessions) if (Date.now() - s.at > 3600000) sessions.delete(id);
  }
  const status = () => ({
    name: 'lucent-continuity',
    version: 2,
    mode: 'observe',
    replyChanges: false,
    projection: false,
    ...counts,
  });
  return {
    name: 'lucent-continuity',
    completedDirectTask(_, task) {
      if (task.context !== 'direct' || task.state !== 'completed' || !task.session_id || !task.caller || !task.id)
        return;
      counts.observed++;
      const text = task.prompt?.trim();
      if (!text || text.length > 512 || !/^decision /i.test(text)) return;
      prune();
      const id = sha256(JSON.stringify([task.caller, task.session_id]));
      try {
        const prev = sessions.get(id) ?? { events: [], paused: false };
        const next = handle({ events: prev.events, paused: prev.paused, turn: { id: sha256(task.id), text } });
        if (next.result.reviewRequired) counts.review++;
        counts.commands++;
        sessions.delete(id);
        if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
        sessions.set(id, { events: next.events, paused: next.paused, at: Date.now() });
      } catch {
        counts.ignored++;
      }
    },
    routes(app) {
      app.get('/status', (c) => c.json(status()));
      app.get('/self-test', (c) => c.json({ ...status(), selfTest: selfTest() }));
    },
    cliCommands: {
      'lucent-continuity': {
        description: 'Test the isolated continuity observer',
        async run(ctx) {
          ctx.print({ ...status(), selfTest: selfTest() });
        },
      },
    },
  };
}
