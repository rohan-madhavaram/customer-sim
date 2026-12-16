import { createSession, runAgentTurn, type Session } from "@/lib/agent";

// In-memory sessions (dev simulator only). Stored on globalThis so dev hot-reload keeps them.
const g = globalThis as unknown as { __sessions?: Map<string, Session> };
const sessions = (g.__sessions ??= new Map<string, Session>());

export async function POST(request: Request) {
  // The live simulator calls a model, so the deployed site (demo mode) keeps it off unless ENABLE_LIVE_CHAT=1.
  if (process.env.ENABLE_LIVE_CHAT !== "1") return new Response(null, { status: 404 });
  const body = (await request.json()) as { sessionId?: string; message?: string; reset?: boolean };
  const sessionId = body.sessionId?.trim();
  if (!sessionId) return Response.json({ error: "sessionId is required" }, { status: 400 });

  if (body.reset) sessions.delete(sessionId);
  if (!body.message?.trim()) return Response.json({ events: [] });

  let session = sessions.get(sessionId);
  if (!session) sessions.set(sessionId, (session = createSession()));

  try {
    const events = await runAgentTurn(session, body.message);
    return Response.json({ events });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
