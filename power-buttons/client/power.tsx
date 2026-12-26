import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, Text } from "react-native";
import { powerRpc, statusRpc } from "../shared/power";

type Action = "sleep" | "hibernate" | "shutdown" | "lock" | "notify" | "cancel";
type When = "now" | "after" | "timer";

const NAMES = {
  sleep: "Сон",
  hibernate: "Гибернация",
  shutdown: "Выключить",
  lock: "Блокировка",
  notify: "Уведомить",
};
const TIMERS = [30, 60, 120];
const ACTIONS = ["sleep", "hibernate", "shutdown"] as const;

export function PowerScreen({ theme, layout }: PluginScreenProps) {
  const sendPower = useRpc(powerRpc);
  const readStatus = useRpc(statusRpc);
  const status = useQuery({
    queryKey: ["power-status"],
    queryFn: () => readStatus({}),
    refetchInterval: 5000,
  });
  const power = useMutation({ mutationFn: sendPower, onSuccess: () => status.refetch() });
  // Кнопка, которую нажали первый раз: второе нажатие подтверждает.
  const [armed, setArmed] = useState("");

  const text = { color: theme.colors.foreground };
  const button = (action: Action, when: When, label: string, minutes?: number) => {
    const key = action + when + (minutes ?? "");
    return (
      <Pressable
        key={key}
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={power.isPending}
        style={{ padding: 16, borderRadius: 10, backgroundColor: theme.colors.accent }}
        onPress={() => {
          if (action !== "cancel" && action !== "lock" && action !== "notify" && armed !== key) return setArmed(key);
          setArmed("");
          power.mutate({ action, when, minutes });
        }}
      >
        <Text style={{ color: theme.colors.accentForeground, textAlign: "center", fontSize: 17 }}>
          {armed === key ? "Нажми ещё раз: " + label : label}
        </Text>
      </Pressable>
    );
  };

  const waiting = status.data?.armed;
  const busy = status.data?.busy ?? [];

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ gap: 12, padding: layout.compact ? 16 : 24 }}
    >
      <Text style={text}>Прямо сейчас</Text>
      {ACTIONS.map((action) => button(action, "now", NAMES[action]))}
      <Text style={text}>Когда все сессии закончат</Text>
      {ACTIONS.map((action) => button(action, "after", NAMES[action] + " после всех"))}
      {button("notify", "after", "Только уведомить, когда закончат")}
      <Text style={text}>Выключить по таймеру</Text>
      {TIMERS.map((minutes) => button("shutdown", "timer", `Через ${minutes} мин`, minutes))}
      <Text style={text}>Другое</Text>
      {button("lock", "now", "Заблокировать экран")}
      {button("cancel", "now", "Отмена")}
      <Text style={text}>{power.error ? "Не получилось: " + power.error.message : (power.data?.message ?? "")}</Text>
      {waiting ? (
        <Text style={text}>
          Включено: {NAMES[waiting]}
          {status.data?.minutesLeft != null ? `, осталось ${status.data.minutesLeft} мин` : ", после всех сессий"}
          {status.data?.warning ? ". Меньше минуты, ещё можно отменить!" : ""}
        </Text>
      ) : null}
      <Text style={text}>
        {busy.length ? "Сейчас работают:\n" + busy.join("\n") : "Сейчас никто не работает."}
      </Text>
      <Text style={text}>{status.data?.machine ?? ""}</Text>
      <Text style={text}>
        {status.data?.telegram ? "Уведомления в Telegram включены." : "Telegram пока не настроен."}
      </Text>
      {status.data?.problem ? <Text style={text}>Ошибка: {status.data.problem}</Text> : null}
    </ScrollView>
  );
}
