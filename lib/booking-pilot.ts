// Fictional inventory only. This module must not import any production adapter.
type Mode = { NODE_ENV?: string; PP_LOCAL_BOOKING_PILOT?: string; VERCEL?: string };
export const PILOT_SKU="DEMO-CHAIR";
export const PILOT_CAPACITY=10;
export const PILOT_DATES={start:"2030-05-10",end:"2030-05-12"};
export function bookingPilotEnabled(env:Mode) {
  return env.NODE_ENV==="development" && env.PP_LOCAL_BOOKING_PILOT==="1" && !env.VERCEL;
}
