import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Запросы «телефон -> компьютер». Принимаются только перечисленные слова,
// свою команду с телефона подсунуть нельзя.
export const powerRpc = defineRpc({
  name: "power.run",
  input: z.object({
    action: z.enum(["sleep", "hibernate", "shutdown", "lock", "notify", "cancel"]),
    when: z.enum(["now", "after", "timer"]),
    minutes: z.number().int().min(1).max(720).optional(),
  }),
  output: z.object({ message: z.string() }),
});

export const statusRpc = defineRpc({
  name: "power.status",
  input: z.object({}),
  output: z.object({
    armed: z.enum(["sleep", "hibernate", "shutdown", "lock", "notify"]).nullable(),
    minutesLeft: z.number().nullable(),
    warning: z.boolean(),
    machine: z.string(),
    telegram: z.boolean(),
    busy: z.array(z.string()),
    problem: z.string(),
  }),
});
