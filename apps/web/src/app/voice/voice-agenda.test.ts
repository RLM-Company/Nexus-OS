import { it, expect } from "vitest";
import { agendaCommand, empty, restoreAgenda, stopwatch } from "./voice-agenda";
import { computerGoal } from "./voice-shortcuts";
const now = new Date(2026, 11, 31, 23, 59, 50).getTime();
const run = (text: string, data = empty, time = now) =>
  agendaCommand(text, "Луна", data, time)!.next;
it.each(["07:30", "семь тридцать", "7 30"])("rolls %s across the year", (when) => {
  expect(run("Луна, поставь будильник на " + when).entries[0]?.due).toBe(
    new Date(2027, 0, 1, 7, 30).getTime()
  );
});
it("reminders preserve names, durations and persistence", () => {
  const data = run("Напомни мне через час и пять минут проверить План");
  expect(data.entries[0]).toEqual({
    due: now + 3900000,
    label: "проверить План",
    kind: "reminder"
  });
  expect(restoreAgenda(JSON.stringify(data))).toEqual(data);
  expect(run("отмени напоминание", data)).toEqual(empty);
});
it("requires an explicit choice among alarms", () => {
  const first = run("будильник на 8");
  expect(run("будильник на 08:00", first)).toEqual(first);
  const two = run("будильник на 9", first);
  expect(run("отмени будильник", two)).toEqual(two);
});
it.each([
  "будильник на 24:15",
  "будильник на 8:75",
  "напомни через пять минут",
  "напомни через 0 минут обед",
  "будильник на завтра"
])("rejects %s", (text) => expect(run(text)).toEqual(empty));
it("measures elapsed time across restarts and pauses", () => {
  const start = restoreAgenda(JSON.stringify(run("запусти секундомер")));
  const paused = run("останови секундомер", start, now + 65000);
  expect(stopwatch(paused, now + 90000)).toBe("00:01:05");
  const resumed = run("продолжи секундомер", paused, now + 90000);
  expect(stopwatch(resumed, now + 95000)).toBe("00:01:10");
  expect(run("сбрось секундомер", resumed)).toEqual(empty);
});
it("invalid storage and ordinary messages are ignored", () => {
  expect(restoreAgenda("{broken")).toEqual(empty);
  expect(agendaCommand("Как устроен будильник?", "", empty, now)).toBeNull();
});
it("only routes exact application commands to confirmation", () => {
  expect(computerGoal("Луна, запусти калькулятор", "Луна")).toBe("запусти калькулятор");
  expect(computerGoal("открой блокнот и удали данные", "Луна")).toBeNull();
  expect(computerGoal("открой настройки", "Луна")).toBeNull();
});
