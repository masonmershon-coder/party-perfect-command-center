import test from "node:test";
import assert from "node:assert/strict";
import { bookingPilotEnabled } from "../lib/booking-pilot.ts";
test("pilot requires non-hosted development and explicit opt-in", () => {
  assert.equal(bookingPilotEnabled({NODE_ENV:"production",PP_LOCAL_BOOKING_PILOT:"1"}), false);
  assert.equal(bookingPilotEnabled({NODE_ENV:"development"}), false);
  assert.equal(bookingPilotEnabled({NODE_ENV:"development",PP_LOCAL_BOOKING_PILOT:"1",VERCEL:"1"}), false);
  assert.equal(bookingPilotEnabled({NODE_ENV:"development",PP_LOCAL_BOOKING_PILOT:"1"}), true);
});
