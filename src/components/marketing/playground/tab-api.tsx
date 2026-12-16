"use client";

import { useState } from "react";
import { Loader2, Play, Webhook } from "lucide-react";
import { cn } from "@/lib/utils";
import { usePlayground } from "./store";
import { TEMPLATES } from "./data";

/**
 * The real public REST API (src/lib/api-reference.ts), with an X-API-Key
 * header: reads, plus reminders. Sending happens in the portal; webhooks tell
 * your systems what changed. Responses below follow the documented shapes.
 */
type EndpointKey = "list" | "get" | "remind" | "pack" | "verify" | "templates";

const ENDPOINTS: { key: EndpointKey; path: string; label: string; auth: boolean; method?: "POST" }[] = [
  { key: "list", path: "/v1/envelopes?status=SENT", label: "List envelopes", auth: true },
  { key: "get", path: "/v1/envelopes/{code}", label: "Envelope detail", auth: true },
  { key: "remind", path: "/v1/envelopes/{code}/remind", label: "Send reminder", auth: true, method: "POST" },
  { key: "pack", path: "/v1/envelopes/{code}/evidence-pack", label: "Evidence pack", auth: true },
  { key: "verify", path: "/v1/verify/{code}", label: "Public verify", auth: false },
  { key: "templates", path: "/v1/templates", label: "Templates", auth: true },
];

export function ApiTab() {
  const { state, remind } = usePlayground();
  const [body, setBody] = useState('{\n  "message": "Hello, a friendly nudge from our CRM: the deadline is Friday."\n}');
  const [endpoint, setEndpoint] = useState<EndpointKey>("get");
  const [busy, setBusy] = useState(false);
  const [response, setResponse] = useState<{ status: number; json?: unknown; text?: string } | null>(null);
  const target = state.envelopes.find((e) => e.id === state.selectedId) ?? state.envelopes[0];
  const sealed = target.status === "COMPLETED";
  const ep = ENDPOINTS.find((e) => e.key === endpoint)!;
  const path = ep.path.replace("{code}", target.code);

  const send = () => {
    setBusy(true);
    setResponse(null);
    window.setTimeout(() => {
      if (endpoint === "list") {
        const rows = state.envelopes.filter((e) => e.status === "SENT");
        setResponse({ status: 200, json: { total: rows.length, page: 1, perPage: 20, rows: rows.map((e) => ({ publicCode: e.code, title: e.title, status: e.status })) } });
      } else if (endpoint === "get") {
        setResponse({ status: 200, json: {
          envelope: { publicCode: target.code, title: target.title, status: target.status, sealed },
          recipients: target.signers.map((s) => ({ name: s.name, email: s.email, status: s.status })),
          events: target.thread.map((t) => ({ action: t.action, at: t.at })),
        } });
      } else if (endpoint === "remind") {
        let message = "";
        try { message = String((JSON.parse(body || "{}") as { message?: unknown }).message ?? ""); } catch {
          setResponse({ status: 400, json: { error: "Invalid JSON body" } });
          setBusy(false);
          return;
        }
        const refused = remind(target.id, message);
        const turn = target.signers.find((s) => s.status !== "SIGNED");
        setResponse(refused
          ? { status: refused.includes("recently") ? 429 : 409, json: { error: refused } }
          : { status: 202, json: { ok: true, code: target.code, reminded: turn ? [turn.email] : [] } });
      } else if (endpoint === "pack") {
        setResponse(sealed
          ? { status: 200, text: `content-type: application/zip\ncontent-disposition: attachment; filename="evidence-${target.code}.zip"\n\nevidence/event-ledger.csv   CERTIFICATE-OF-COMPLETION.html\ndocument/contract.pdf       verify.html\nmanifest.json               README.txt\ncertificate/evidence-key.pem` }
          : { status: 409, json: { error: "The evidence pack is ready once the envelope is completed and sealed" } });
      } else if (endpoint === "verify") {
        setResponse({ status: 200, json: sealed
          ? { result: "VERIFIED", envelope: { title: target.title, status: "COMPLETED", seal: { format: "docurama-seal/3", integrity: "INTACT", scope: ["document", "signers", "signing-order", "audit-trail", "field-values"], timestamp: { tsa: "timestamp.digicert.com", hash: "SHA-256" } }, signers: target.signers.map((s) => ({ name: s.name })) } }
          : { result: "NOT_SEALED" } });
      } else {
        setResponse({ status: 200, json: { rows: [...TEMPLATES].sort((a, b) => b.uses - a.uses).slice(0, 4).map((t) => ({ name: t.name, category: t.category, usageCount: t.uses })) } });
      }
      setBusy(false);
    }, 450);
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Endpoint">
          {ENDPOINTS.map((e) => (
            <button key={e.key} type="button" role="radio" aria-checked={endpoint === e.key} onClick={() => { setEndpoint(e.key); setResponse(null); }}
              className={cn("rounded-md px-2 py-1 text-[11px] font-medium transition-colors", endpoint === e.key ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}>
              {e.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 font-mono text-[11px]">
          <span className={cn("font-semibold", ep.method === "POST" ? "text-primary" : "text-sky-600 dark:text-sky-400")}>{ep.method ?? "GET"}</span>
          <span className="min-w-0 truncate">https://api.docurama.eu{path}</span>
          <button type="button" onClick={send} disabled={busy}
            className="ml-auto inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-primary px-2.5 font-sans text-[11px] font-medium text-primary-foreground active:scale-[0.98] disabled:opacity-60">
            {busy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Play className="h-3 w-3" aria-hidden />} Send
          </button>
        </div>
        <p className="text-[11px] text-muted-foreground">
          {ep.auth
            ? <>Sent with an <span className="font-mono">X-API-Key</span> header (Settings → API){ep.method === "POST" ? ", ENVELOPES scope" : ""}. Envelope: {target.title}; pick another in Documents.</>
            : "Public: anyone with the code can call it, no key needed."}
        </p>
        {endpoint === "remind" && (
          <label className="block">
            <span className="text-[11px] font-medium text-muted-foreground">Request body (editable): the message is optional, up to 500 characters</span>
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} spellCheck={false}
              className="mt-1 w-full resize-none rounded-lg border bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-100 outline-none focus-visible:ring-2 focus-visible:ring-ring" />
          </label>
        )}
        <div aria-live="polite">
          <p className="text-[11px] font-medium text-muted-foreground">Response</p>
          <pre className="mt-1 min-h-24 overflow-x-auto rounded-lg border bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-100">
            {busy ? "…" : response
              ? <><span className={response.status < 300 ? "text-emerald-400" : "text-rose-400"}>HTTP {response.status}</span>{"\n"}{response.text ?? JSON.stringify(response.json, null, 2)}</>
              : <span className="text-zinc-500">Press Send to call the sandbox.</span>}
          </pre>
        </div>
        <p className="text-[11px] text-muted-foreground">
          The API reads envelopes, templates and evidence, and sends reminders; envelopes are sent from the portal. AI assistants read the same data through the MCP server at <span className="font-mono">/api/mcp</span>.
        </p>
      </div>
      <aside className="min-h-0 overflow-y-auto border-t p-4 lg:border-l lg:border-t-0" aria-label="Webhook deliveries">
        <p className="flex items-center gap-1.5 text-xs font-semibold"><Webhook className="h-3.5 w-3.5 text-primary" aria-hidden /> Webhook deliveries</p>
        <p className="mt-1 text-[11px] text-muted-foreground">Signed with HMAC-SHA256, retried with backoff.</p>
        <ul className="mt-3 space-y-1.5">
          {state.deliveries.map((d) => (
            <li key={d.id} className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-[11px] motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1">
              <span className="font-mono">{d.event}</span>
              <span className="ml-auto font-mono text-primary">{d.status}</span>
              <span className="text-muted-foreground">{d.at}</span>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
