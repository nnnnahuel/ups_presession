// Independent of the dispatcher. A read-only monitor can still spot stalled
// studios during playback, authentication or polling failures.
export async function readQueueAlerts(db) {
  const { rows } = await db.query(`SELECT id, studio, status, observed_in_queue,
      extract(epoch FROM now() - created_at)::float AS age,
      extract(epoch FROM now() - dispatched_at)::float AS sent_age,
      to_char((CASE WHEN status = 'expired' THEN expires_at
                    ELSE coalesce(dispatched_at, created_at) END)
              AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD HH24:MI') AS local_time
    FROM athlete_music_requests
    WHERE status IN ('waiting', 'sending', 'sent')
       OR (status = 'played' AND dispatched_at > now() - interval '10 minutes')
       OR (status = 'expired' AND starts_with(error, 'spotify_delivery_unconfirmed')
           AND expires_at >= now() - interval '48 hours')
    ORDER BY id`);
  return queueAlerts(rows);
}

export function queueAlerts(rows) {
  const alerts = [];
  for (const studio of ['studio-a', 'studio-b']) {
    const requests = rows.filter(r => r.studio === studio);
    const waiting = requests.filter(r => r.status === 'waiting');
    const sent = requests.find(r => ['sending', 'sent'].includes(r.status));
    const emit = (r, reason) => alerts.push({
      key: reason + '-' + r.id, studio, reason, local_time: r.local_time, waiting: waiting.length,
    });
    for (const request of requests) {
      if (request.status === 'expired') emit(request, 'unconfirmed');
    }
    if (sent) {
      // Avoid alerting during a normal long track or the automatic recovery window.
      const limit = sent.observed_in_queue ? 15 * 60 : 5 * 60;
      if ((sent.sent_age ?? sent.age) >= limit) emit(sent, 'stalled');
    } else if (waiting.length && waiting[0].age >= 10 * 60 &&
        !requests.some(r => r.sent_age != null && r.sent_age < 10 * 60)) {
      emit(waiting[0], 'idle');
    }
  }
  return alerts;
}
