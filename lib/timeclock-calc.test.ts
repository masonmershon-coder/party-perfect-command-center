import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addDays,
  allocateSliceOvertime,
  buildPayrollCsv,
  shopDate,
  shopDateTimeToUtc,
  slicesForShift,
  weekStartMonday,
  weekStartOfDate,
  type SliceShift,
} from "./timeclock-calc";

function at(date: string, hm: string): string {
  const instant = shopDateTimeToUtc(date, hm);
  assert.ok(instant, `${date} ${hm} should exist in Tulsa`);
  return instant.toISOString();
}

function closedShift(
  id: string,
  employeeId: string,
  date: string,
  start: string,
  end: string,
  breaks: { start: string; end?: string }[] = [],
): SliceShift {
  const clockIn = at(date, start);
  let endInstant = shopDateTimeToUtc(date, end);
  assert.ok(endInstant);
  if (endInstant.getTime() <= Date.parse(clockIn)) {
    endInstant = shopDateTimeToUtc(addDays(date, 1), end);
    assert.ok(endInstant);
  }
  return {
    id,
    employeeId,
    clockIn,
    clockOut: endInstant.toISOString(),
    breaks,
  };
}

describe("Tulsa shop time", () => {
  it("maps winter and summer wall times to UTC", () => {
    assert.equal(
      shopDateTimeToUtc("2026-12-07", "08:30")?.toISOString(),
      "2026-12-07T14:30:00.000Z",
    );
    assert.equal(
      shopDateTimeToUtc("2026-07-15", "15:45")?.toISOString(),
      "2026-07-15T20:45:00.000Z",
    );
  });

  it("rejects the hour daylight saving skips and keeps the repeated hour", () => {
    assert.equal(shopDateTimeToUtc("2026-03-08", "02:30"), null);
    const folded = shopDateTimeToUtc("2026-11-01", "01:30");
    assert.ok(folded);
    assert.equal(shopDate(folded), "2026-11-01");
  });

  it("starts the week on Monday in Tulsa", () => {
    assert.equal(weekStartOfDate("2026-12-07"), "2026-12-07");
    assert.equal(weekStartOfDate("2026-12-06"), "2026-11-30");
    const sundayNight = shopDateTimeToUtc("2026-12-06", "23:00");
    assert.ok(sundayNight);
    assert.equal(weekStartMonday(sundayNight), "2026-11-30");
  });
});

describe("paid hours", () => {
  it("subtracts an unpaid break", () => {
    const shift = closedShift("s1", "mason", "2026-12-07", "08:00", "16:30", [
      { start: at("2026-12-07", "12:00"), end: at("2026-12-07", "12:30") },
    ]);
    const slices = slicesForShift(shift, new Date("2026-12-08T00:00:00.000Z"));
    assert.equal(slices.length, 1);
    assert.equal(slices[0]?.minutes, 480);
    assert.equal(slices[0]?.breaksLabel, "12:00-12:30");
  });

  it("splits a shift at Tulsa midnight", () => {
    const shift = closedShift("s2", "jorge", "2026-12-06", "22:00", "06:00");
    const slices = slicesForShift(shift, new Date("2026-12-08T00:00:00.000Z"));
    assert.deepEqual(
      slices.map((slice) => [slice.date, slice.minutes]),
      [
        ["2026-12-06", 120],
        ["2026-12-07", 360],
      ],
    );
    assert.equal(slices[0]?.endsAtMidnight, true);
  });
});

describe("weekly overtime", () => {
  it("flags only the minutes past 40 in the Monday–Sunday week", () => {
    const shifts = [
      closedShift("mon", "mason", "2026-12-07", "07:00", "17:00"),
      closedShift("tue", "mason", "2026-12-08", "07:00", "17:00"),
      closedShift("wed", "mason", "2026-12-09", "07:00", "17:00"),
      closedShift("thu", "mason", "2026-12-10", "07:00", "17:00"),
      closedShift("fri", "mason", "2026-12-11", "07:00", "15:00"),
    ];
    const slices = shifts.flatMap((shift) =>
      slicesForShift(shift, new Date("2026-12-12T18:00:00.000Z")),
    );
    const overtime = allocateSliceOvertime(slices);
    const friday = slices.find((slice) => slice.shiftId === "fri");
    assert.ok(friday);
    assert.equal(friday.minutes, 480);
    assert.equal(overtime.get(friday.id), 480);
    for (const id of ["mon", "tue", "wed", "thu"]) {
      const slice = slices.find((entry) => entry.shiftId === id);
      assert.equal(overtime.get(slice!.id), 0);
    }
  });

  it("counts earlier days in the week even when the file starts mid-week", () => {
    const shifts = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"].map(
      (date, index) => closedShift(`d${index}`, "mason", date, "08:00", "16:00"),
    );
    const file = buildPayrollCsv({
      closedShifts: shifts,
      names: new Map([["mason", "Mason, M"]]),
      start: "2026-12-09",
      days: 3,
      now: new Date("2026-12-12T18:00:00.000Z"),
    });
    assert.equal(file.rowCount, 3);
    assert.equal(file.totalMinutes, 1440);
    assert.equal(file.overtimeMinutes, 0);
    assert.match(file.csv, /employee,date,in,out,breaks,total,overtime/);
    assert.match(file.csv, /"Mason, M",2026-12-09,08:00,16:00,,8\.00,0\.00/);
  });

  it("puts a Friday that is entirely past 40 hours in the overtime column", () => {
    const days = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"];
    const shifts = days.map((date, index) =>
      closedShift(`t${index}`, "jorge", date, "07:00", "17:00"),
    );
    shifts.push(closedShift("fri", "jorge", "2026-12-11", "07:00", "15:00"));
    const file = buildPayrollCsv({
      closedShifts: shifts,
      names: new Map([["jorge", "Jorge A"]]),
      start: "2026-12-11",
      days: 1,
      now: new Date("2026-12-12T18:00:00.000Z"),
    });
    assert.equal(file.rowCount, 1);
    assert.equal(file.totalMinutes, 480);
    assert.equal(file.overtimeMinutes, 480);
    assert.match(file.csv, /Jorge A,2026-12-11,07:00,15:00,,8\.00,8\.00/);
  });
});
