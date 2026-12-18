import { definePlugin, type PluginSettingsProps } from "@tau/plugins";
import "./styles.css";
import { messages } from "./i18n";
import { createQuarkAudioInstance, createQuarkVideoInstance } from "./provider";
import { QuarkStore } from "./store";
import { QuarkPluginIcon } from "./ui/icons";
import { createQuarkAudioPicker, createQuarkVideoPicker } from "./ui/QuarkPicker";
import { SettingsView } from "./ui/SettingsView";

declare const __PLUGIN_META__: { id: string; name: string; version: string };

export default definePlugin({
  id: __PLUGIN_META__.id,
  name: __PLUGIN_META__.name,
  version: __PLUGIN_META__.version,
  i18n: messages,
  create: () => ({
    activate(context) {
      const store = new QuarkStore(context);
      void store.ensureHydrated();

      const providerName = context.i18n.t("provider.name");
      const VideoPicker = createQuarkVideoPicker(store);
      const AudioPicker = createQuarkAudioPicker(store);
      function QuarkSettings({ context: settingsContext }: PluginSettingsProps) {
        return <SettingsView context={settingsContext} store={store} />;
      }

      context.register(
        context.settings.register({
          id: "account",
          title: context.i18n.t("settings.title"),
          description: context.i18n.t("settings.description"),
          component: QuarkSettings,
        })
      );

      const isMobile =
        context.environment.platform === "ios" || context.environment.platform === "android";

      if (context.video) {
        context.register(
          context.video.register({
            id: context.pluginId,
            name: providerName,
            icon: QuarkPluginIcon,
            picker: VideoPicker,
            pickerSize: "lg",
            create: () => createQuarkVideoInstance(store, context.fetch, { allowHls: !isMobile }),
          })
        );
      }

      if (context.audio) {
        context.register(
          context.audio.register({
            id: context.pluginId,
            name: providerName,
            icon: QuarkPluginIcon,
            picker: AudioPicker,
            pickerSize: "lg",
            create: () => createQuarkAudioInstance(store, context.fetch),
          })
        );
      }
    },
  }),
});
