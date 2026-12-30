import { useEffect, useRef, useState } from "react";
import {
  Archive,
  Bell,
  Keyboard,
  Palette,
  Settings,
  Smartphone,
  Terminal,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  ChatSettingsPanel,
  SETTINGS_CATEGORIES,
  type SettingsCategoryId,
} from "./components/ChatSettingsPanel";
import { ViewErrorBoundary } from "./components/ErrorBoundaries";
import { useLocale } from "./i18n/LocaleProvider";
import { registerSettingsCategorySelector, takePendingSettingsCategory } from "./open-settings";

const SETTINGS_PANEL_ID = "settings-category-panel";

const CATEGORY_ICONS = {
  appearance: Palette,
  terminal: Terminal,
  shortcuts: Keyboard,
  alerts: Bell,
  backup: Archive,
  remote: Smartphone,
} as const;

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable || Boolean(target.closest("[contenteditable='true']"));
}

interface SettingsWindowProps {
  embedded?: boolean;
  onClose?: () => void;
}

/**
 * Terminal settings. Embedded, it replaces the terminal column and `onClose`
 * puts that column back. Standalone, it is the `#settings` page.
 */
export function SettingsWindowApp(props: SettingsWindowProps) {
  const { t } = useLocale();
  // Embedded, an error here would otherwise take the terminals down with it.
  return (
    <ViewErrorBoundary
      scope="settings"
      name={t("settings.title")}
      close={
        props.onClose && { label: t("settings.backToTerminal"), onClose: props.onClose }
      }
    >
      <SettingsWindowContent {...props} />
    </ViewErrorBoundary>
  );
}

function SettingsWindowContent({ embedded = false, onClose }: SettingsWindowProps) {
  const { t } = useLocale();
  const [category, setCategory] = useState<SettingsCategoryId>("appearance");
  const panelRef = useRef<HTMLElement>(null);

  // Opened on a category from outside (the title bar's remote indicator).
  useEffect(() => {
    const asked = takePendingSettingsCategory();
    if (asked) setCategory(asked);
    registerSettingsCategorySelector(setCategory);
    return () => registerSettingsCategorySelector(null);
  }, []);

  useEffect(() => {
    panelRef.current?.scrollTo({ top: 0 });
  }, [category]);

  useEffect(() => {
    if (!onClose) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || ev.defaultPrevented) return;
      // Shortcut recording listens in the capture phase and stops the event.
      // Text fields keep Escape for themselves.
      if (isTextEntryTarget(ev.target)) return;
      ev.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      data-terminal-settings-panel
      className={`flex flex-col overflow-hidden bg-bg-primary text-text-primary ${
        embedded ? "h-full min-h-0" : "h-screen"
      }`}
    >
      <header className="flex items-start justify-between gap-4 border-b border-sand bg-bg-secondary px-5 py-5">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-[17px] font-semibold">
            <Settings aria-hidden className="h-[18px] w-[18px] text-accent" />
            {t("settings.title")}
          </h1>
          <p className="mt-1 text-[13px] text-text-secondary">{t("settings.subtitle")}</p>
        </div>
        {onClose ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            autoFocus
            onClick={onClose}
            className="shrink-0 focus-visible:shadow-[0_0_0_2px_rgba(201,123,90,0.35),0_4px_16px_-6px_rgba(201,123,90,0.25)]"
          >
            <X aria-hidden />
            {t("settings.backToTerminal")}
          </Button>
        ) : null}
      </header>
      <div className="flex min-h-0 flex-1">
        <nav
          className="flex w-[148px] shrink-0 flex-col gap-1 border-r border-sand bg-bg-secondary px-2 py-3"
          role="tablist"
          aria-label={t("settings.categories")}
        >
          {SETTINGS_CATEGORIES.map((item) => {
            const Icon = CATEGORY_ICONS[item.id];
            const active = category === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`settings-tab-${item.id}`}
                aria-controls={SETTINGS_PANEL_ID}
                aria-selected={active}
                onClick={() => {
                  setCategory(item.id);
                }}
                className={`flex min-h-9 items-center gap-2 rounded-[22px] px-3 text-left text-[13px] font-medium whitespace-nowrap transition-colors duration-200 ${
                  active
                    ? "bg-accent/10 text-accent"
                    : "text-text-secondary hover:bg-sand hover:text-text-primary"
                }`}
              >
                <Icon aria-hidden className="h-4 w-4 shrink-0" />
                {t(item.labelKey)}
              </button>
            );
          })}
        </nav>
        <main
          ref={panelRef}
          id={SETTINGS_PANEL_ID}
          role="tabpanel"
          aria-labelledby={`settings-tab-${category}`}
          className="flex-1 overflow-y-auto px-5 py-6"
        >
          <ChatSettingsPanel category={category} />
        </main>
      </div>
    </div>
  );
}
