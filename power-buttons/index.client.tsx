import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { PowerScreen } from "./client/power";

function PowerItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Power"
      active={currentScreen?.screenId === "power"}
      onPress={() => openScreen({ screenId: "power" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "power", title: "Питание", Component: PowerScreen });
  client.addSidebarHeaderItem({ id: "power", title: "Питание", Component: PowerItem });
  return () => {};
}
