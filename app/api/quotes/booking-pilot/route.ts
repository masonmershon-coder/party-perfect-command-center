import { bookingPilotEnabled } from "@/lib/booking-pilot";
import { changePilotReservation, hasLocalLedgerName, isFixtureQuote, pilotAvailability, pilotSnapshot } from "@/lib/booking-pilot-store";
import { isAuthError, requireSession } from "@/lib/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function reply(body: unknown, status=200) {
  return Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
}
function localOrigin(request: Request) {
  const host=request.headers.get("host") || "";
  return /^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?$/i.test(host) ? "http://"+host.toLowerCase() : null;
}
async function authorize(request: Request) {
  const env={ NODE_ENV:process.env.NODE_ENV, PP_LOCAL_BOOKING_PILOT:process.env.PP_LOCAL_BOOKING_PILOT,
    VERCEL:process.env.VERCEL };
  if (!bookingPilotEnabled(env)||!hasLocalLedgerName()||!localOrigin(request))
    return reply({error:"Not found."},404);
  const session=await requireSession();
  return isAuthError(session)?session:null;
}
export async function GET(request: Request) {
  const guard=await authorize(request);
  if (guard) return guard;
  try {
    const view=new URL(request.url).searchParams.get("view");
    return reply(view==="availability"?await pilotAvailability():await pilotSnapshot());
  } catch { return reply({error:"Local fictional ledger unavailable."},503); }
}
export async function POST(request: Request) {
  const guard=await authorize(request);
  if (guard) return guard;
  if (new URL(request.url).searchParams.has("view"))
    return reply({error:"Availability view is read-only."},405);
  if (request.headers.get("origin")!==localOrigin(request)||
      request.headers.get("content-type")?.split(";")[0].trim()!=="application/json")
    return reply({error:"Same-origin JSON required."},403);
  let input:unknown;
  try { input=await request.json(); } catch { return reply({error:"Invalid JSON."},400); }
  if (!input||typeof input!=="object"||!("id" in input)||!("action" in input)||
    typeof input.id!=="string"||!isFixtureQuote(input.id)||(input.action!=="reserve"&&input.action!=="cancel"))
    return reply({error:"Unknown fictional quote or action."},400);
  try {
    const result=await changePilotReservation(input.id,input.action);
    return reply({...await pilotSnapshot(),error:result.error},result.status);
  } catch { return reply({error:"Local fictional ledger unavailable."},503); }
}
