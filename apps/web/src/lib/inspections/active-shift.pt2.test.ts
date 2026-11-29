import { describe, expect, it } from "vitest";
import { findActiveShift, isShiftActiveAt, localMinuteOfDay } from "./rules";
import { toTime } from "../catalogs/schema";

const shift = (id: string, start: string, end: string) => ({ id, startTime: toTime(start), endTime: toTime(end) });
const shifts = [shift("morning", "06:00", "14:00"), shift("afternoon", "14:00", "22:00"), shift("night", "22:00", "06:00")];
describe("PT2 · turno activo", () => {
  it.each([
    ["2026-11-16T10:59:59.999Z", "night"],
    ["2026-11-16T11:00:00.000Z", "morning"],
    ["2026-11-16T18:59:59.999Z", "morning"],
    ["2026-11-16T19:00:00.000Z", "afternoon"],
    ["2026-11-17T02:59:59.999Z", "afternoon"],
    ["2026-11-17T03:00:00.000Z", "night"],
    ["2026-11-17T04:59:59.999Z", "night"],
    ["2026-11-17T05:00:00.000Z", "night"],
  ])("Lima %s pertenece exclusivamente a %s", (instant, id) => {
    expect(findActiveShift(shifts, new Date(instant), "America/Lima")?.id).toBe(id);
    const minute = localMinuteOfDay(new Date(instant), "America/Lima");
    expect(shifts.filter(s => isShiftActiveAt(s, minute)).map(s => s.id)).toEqual([id]);
  });
  it("cubre cada minuto del día una sola vez y no depende del orden", () => {
    for (let minute = 0; minute < 1440; minute++) {
      const expected = minute < 360 || minute >= 1320 ? "night" : minute < 840 ? "morning" : "afternoon";
      expect(shifts.filter(s => isShiftActiveAt(s, minute)).map(s => s.id)).toEqual([expected]);
      const at = new Date(Date.UTC(2026, 10, 16, 0, minute));
      expect(findActiveShift([...shifts].reverse(), at, "UTC")?.id).toBe(expected);
    }
  });
  it("la misma fecha UTC produce turnos distintos según la zona de la empresa", () => {
    const at = new Date("2026-11-16T18:30:00Z");
    expect(findActiveShift(shifts, at, "America/Lima")?.id).toBe("morning");
    expect(findActiveShift(shifts, at, "UTC")?.id).toBe("afternoon");
    expect(findActiveShift(shifts, at, "Asia/Tokyo")?.id).toBe("night");
  });
  it.each(["2026-12-01T04:59:59Z", "2027-01-01T05:00:00Z", "2028-03-01T05:00:00Z"])("cruza límites de mes/año/bisiesto: %s", value => {
    expect(findActiveShift(shifts, new Date(value), "America/Lima")?.id).toBe("night");
  });
  it("admite turnos que terminan en medianoche y huecos sin turno", () => {
    const untilMidnight = shift("late", "16:00", "00:00");
    expect(isShiftActiveAt(untilMidnight, 1439)).toBe(true);
    expect(isShiftActiveAt(untilMidnight, 0)).toBe(false);
    expect(findActiveShift([], new Date(), "UTC")).toBeNull();
    expect(findActiveShift([shifts[0]], new Date("2026-11-16T02:00:00Z"), "UTC")).toBeNull();
    expect(isShiftActiveAt(shift("empty", "00:00", "00:00"), 0)).toBe(false);
  });
});
