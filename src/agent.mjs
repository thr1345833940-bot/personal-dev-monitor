const eventNames = new Set([
  'session_start', 'session_end', 'turn_start', 'model_start', 'model_end',
  'tool_start', 'tool_end', 'approval_request', 'turn_stop', 'interrupt',
]);
const categories = new Set(['shell', 'edit', 'read', 'external', 'other']);
const hash = /^[a-f0-9]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const allowed = new Set(['eventId', 'observedAt', 'agent', 'session', 'project', 'event', 'turn', 'tool', 'category']);

export function validateAgent(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !allowed.has(key))) {
    throw new Error('Invalid agent event fields');
  }
  if (!['codex', 'antigravity'].includes(item.agent) || !eventNames.has(item.event) || typeof item.session !== 'string' || !hash.test(item.session) || typeof item.eventId !== 'string' || !uuid.test(item.eventId)) {
    throw new Error('Invalid agent event identity');
  }
  if (typeof item.project !== 'string' || !/^[\p{L}\p{N}\p{M}_ ./@()+-]{1,160}$/u.test(item.project) || item.project.startsWith('/') || item.project.includes('..')) {
    throw new Error('Invalid project label');
  }
  if (typeof item.observedAt !== 'string' || !Number.isFinite(Date.parse(item.observedAt)) || Date.parse(item.observedAt) > Date.now() + 60000) {
    throw new Error('Invalid observation time');
  }
  for (const key of ['turn', 'tool']) {
    if (item[key] !== undefined && (typeof item[key] !== 'string' || !hash.test(item[key]))) throw new Error('Invalid correlation ID');
  }
  if (item.category !== undefined && !categories.has(item.category)) throw new Error('Invalid tool category');
  return item;
}

// These states are observations, not OS process liveness. The panel ages any
// running/approval observation into "unconfirmed" when no new hook arrives.
export function snapshotFromEvent(previous, event) {
  const { agent, session, project, turn, event: name, category } = event;
  const terminal = ['session_end', 'turn_stop', 'interrupt'].includes(name);
  const previousActive = previous && ['running', 'approval'].includes(previous.state);
  // Late completion from a different Codex turn must not end the current turn.
  if ((terminal || name === 'tool_end' || name === 'model_end') && name !== 'session_end' && previousActive && turn && previous.turn && turn !== previous.turn) {
    return null;
  }
  let state = 'running';
  if (name === 'session_start' || name === 'turn_stop') state = 'idle';
  else if (name === 'session_end') state = 'ended';
  else if (name === 'interrupt') state = 'interrupted';
  else if (name === 'approval_request') state = 'approval';
  const newTurn = name === 'turn_start' || (previousActive && turn && previous.turn && turn !== previous.turn);
  const startedAt = previousActive && !newTurn ? previous.startedAt : event.observedAt;
  const snapshot = { agent, session, project, state, lastEvent: name, startedAt };
  // AGY can report a turn only at Stop; do not carry that ID into the next execution.
  if (turn) snapshot.turn = turn;
  else if (previousActive && previous.turn) snapshot.turn = previous.turn;
  if (category) snapshot.category = category;
  return snapshot;
}

export async function writeAgentEvent(client, item) {
  const { eventId, observedAt, ...payload } = validateAgent(item);
  const entity = `${payload.agent}:${payload.session}`;
  await client.query('BEGIN');
  try {
    await client.query(`INSERT INTO entities(id,label,kind) VALUES($1,$2,'agent') ON CONFLICT(id) DO NOTHING`, [entity, payload.project]);
    // Serialize the state transition for this session, including concurrent late events.
    await client.query('SELECT id FROM entities WHERE id=$1 FOR UPDATE', [entity]);
    const inserted = await client.query(`INSERT INTO events(id,entity_id,observed_at,payload)
      VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING RETURNING id`, [eventId, entity, observedAt, payload]);
    if (inserted.rowCount) {
      const { rows: [old] } = await client.query('SELECT payload, observed_at <= $2::timestamptz AS is_newer FROM current_snapshots WHERE entity_id=$1', [entity, observedAt]);
      if (!old || old.is_newer) {
        const snapshot = snapshotFromEvent(old?.payload, item);
        if (snapshot) {
          await client.query(`INSERT INTO current_snapshots(entity_id,observed_at,payload) VALUES($1,$2,$3)
            ON CONFLICT(entity_id) DO UPDATE SET observed_at=EXCLUDED.observed_at,received_at=now(),payload=EXCLUDED.payload`,
          [entity, observedAt, snapshot]);
        }
      }
      await client.query("SELECT pg_notify('monitor_changed','')");
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}
