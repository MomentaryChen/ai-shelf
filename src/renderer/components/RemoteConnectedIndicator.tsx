import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLocale } from "../i18n/LocaleProvider";
import { remoteIndicatorView } from "../remote-connected-indicator";

/**
 * Title bar pill shown while a paired device is connected to this desktop's
 * terminals, and only then. Its menu ends a device's connection.
 */
export function RemoteConnectedIndicator({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useLocale();
  const [state, setState] = useState<unknown>(null);

  useEffect(() => {
    let pushed = false;
    let cancelled = false;
    const off = window.api.onRemoteAccessState((next) => {
      pushed = true;
      setState(next);
    });
    void window.api
      .remoteAccessGetState()
      .then((next) => {
        // A pushed state is newer than the answer to a question asked before it.
        if (!pushed && !cancelled) setState(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  const view = remoteIndicatorView(state);
  if (!view) return null;

  const label =
    view.count === 1
      ? t("remoteIndicator.one")
      : t("remoteIndicator.many", { count: view.count });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={t("remoteIndicator.hint")}
          className="flex cursor-pointer items-center gap-1.5 rounded-[22px] border border-warn/40 bg-warn/10 px-2 py-1 text-[11px] text-warn transition-colors duration-150 hover:border-warn/70 hover:bg-warn/15"
        >
          <Smartphone aria-hidden className="h-3.5 w-3.5" />
          <span role="status">{label}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[260px] max-w-[340px]">
        <DropdownMenuLabel>{t("remoteIndicator.hint")}</DropdownMenuLabel>
        {view.devices.map((device) => {
          const name = device.name || t("remoteIndicator.unnamed");
          return (
            <DropdownMenuItem
              key={device.id}
              aria-label={t("remoteIndicator.disconnectNamed", { name })}
              onSelect={(event) => {
                // Stay open: other devices may be listed, and the row leaves when its device does.
                event.preventDefault();
                void window.api
                  .remoteAccessDisconnectDevice(device.id)
                  .then(setState)
                  .catch(() => {});
              }}
            >
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <span className="shrink-0 text-[11px] font-medium text-destructive">
                {t("remoteIndicator.disconnect")}
              </span>
            </DropdownMenuItem>
          );
        })}
        <p className="px-2 py-1.5 text-[11px] leading-snug text-muted-foreground">
          {t("remoteIndicator.disconnectHint")}
        </p>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onOpenSettings}>
          {t("remoteIndicator.openSettings")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
