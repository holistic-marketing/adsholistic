import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createHecomAdminClient } from "@/lib/hecom/supabase.server";
import { cleanEmail, cleanText, outcomeForStatus, requestEvidence, type SecurityEvent } from "./events";

const context=new AsyncLocalStorage<Partial<SecurityEvent>>();
export function securityIdentity(email: unknown, actorUserId?: string) {
  const current=context.getStore();
  if(!current)return;
  current.attempted_email=cleanEmail(email);
  if(actorUserId){current.actor_user_id=cleanText(actorUserId,100);current.identity_verified=true;}
}
export function securityOutcome(outcome: SecurityEvent["outcome"]) {
  const current=context.getStore();if(current)current.outcome=outcome;
}
export function securityKind(kind: string) {
  const current=context.getStore();if(current)current.event_kind=kind;
}
export async function persistSecurityEvents(events: SecurityEvent[]): Promise<boolean> {
  if(!events.length)return true;
  try {
    const rows=events.map(event => ({ ...event, project_id: event.project_id ?? "prj_mSOC56UoGRPDFTvvpBb8AgWjYe6v" }));
    const {error}=await createHecomAdminClient().from("security_events")
      .upsert(rows,{onConflict:"external_id",ignoreDuplicates:true}).abortSignal(AbortSignal.timeout(5000));
    if(error)throw error;
    return true;
  } catch {
    // Sanitized fallback for platform logs, never an exception/body dump.
    console.error("[security-audit] persistence_failed",JSON.stringify(events));
    return false;
  }
}
export function withSecurityAudit<R extends Request,A extends unknown[]>(
  eventKind:string,handler:(request:R,...args:A)=>Promise<Response>,
){
  return async (request:R,...args:A):Promise<Response> => {
    const identity:Partial<SecurityEvent>={};
    const started=Date.now();
    let status=500;
    return context.run(identity,async()=>{
      try {const response=await handler(request,...args);status=response.status;return response;}
      finally {
        await persistSecurityEvents([{
          external_id:randomUUID(),source:"application",event_kind:eventKind,
          ...requestEvidence(request,process.env.VERCEL==="1"),
          ...identity,outcome:identity.outcome ?? outcomeForStatus(status),status_code:status,
          duration_ms:Date.now()-started,environment:process.env.VERCEL_ENV ?? "development",
        }]);
      }
    });
  };
}
