import { requireThat } from "./plans.mjs";
import { serializeTaskEvent, taskEventSelect } from "./taskActivity.mjs";

const pageSize = 100;

function frame(row) {
  const { unread, ...event } = serializeTaskEvent(row);
  return `id: ${event.id}\nevent: activity\ndata: ${JSON.stringify(event)}\n\n`;
}

function pause(res, delay, draining) {
  return new Promise(resolve => {
    function done() {
      clearTimeout(timer);
      res.off("close", done);
      res.off("drain", done);
      resolve();
    }
    const timer = draining ? setTimeout(() => res.destroy(), 5000) : setTimeout(done, delay);
    res.once("close", done);
    if (draining) res.once("drain", done);
  });
}

export function apiEvents(store) {
  const clients = new Set();
  let closing = false;

  async function serve(client, cursor, authorize) {
    const { res } = client;
    let lastEvent = Date.now(), lastWrite = lastEvent;
    const deadline = setTimeout(() => res.destroy(), 15 * 60_000);
    res.once("error", () => res.destroy());
    try {
      while (!closing && !res.destroyed) {
        const rows = await store.atomic(async () => {
          const { workspace, user, machine } = await authorize();
          if (!client.user) {
            requireThat([...clients].filter(c => c.user === user).length < 8, "Too many activity streams.", 429);
            client.user = user;
          }
          return store.all(taskEventSelect + ` AND e.machine=? AND e.id>? ORDER BY e.id LIMIT ${pageSize}`,
            workspace, user, machine, cursor);
        });
        if (closing || res.destroyed) break;
        if (!res.headersSent) {
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store, no-transform",
            "X-Accel-Buffering": "no",
          });
          res.flushHeaders();
        }
        const now = Date.now();
        if (rows.length) {
          cursor = rows.at(-1).id;
          lastEvent = now;
        } else if (now - lastEvent >= 120_000) break;
        let draining = false;
        if (rows.length || now - lastWrite >= 15_000) {
          lastWrite = now;
          draining = !res.write(rows.length ? rows.map(frame).join("") : ": keep-alive\n\n");
        }
        await pause(res, rows.length === pageSize ? 0 : 1000, draining);
      }
    } catch (error) {
      if (!res.headersSent && !res.destroyed) throw error;
    } finally {
      clearTimeout(deadline);
      clients.delete(client);
      if (res.headersSent && !res.destroyed && !res.writableEnded) res.end();
    }
  }

  async function stream(req, res, authorize) {
    const cursor = req.headers["last-event-id"] ?? "0";
    requireThat(/^(0|[1-9]\d{0,9})$/.test(cursor) && Number(cursor) <= 2147483647, "Check Last-Event-ID.");
    requireThat(!closing, "Cloud is shutting down.", 503);
    requireThat(clients.size < 64, "Too many activity streams.", 429);
    const client = { res };
    clients.add(client);
    client.done = serve(client, Number(cursor), authorize);
    return client.done;
  }

  async function close() {
    closing = true;
    for (const { res } of clients) {
      if (!res.headersSent || res.writableNeedDrain) res.destroy();
      else res.end();
    }
    await Promise.allSettled([...clients].map(c => c.done));
  }

  return { stream, close };
}
