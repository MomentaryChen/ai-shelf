import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { writeClipboardText } from "../terminal/xterm-clipboard";
import { useLocale } from "../i18n/LocaleProvider";
import type { MessageKey } from "../i18n/messages/en";

export function CopyTextButton({
  value,
  labelKey = "wsl.copy",
  title,
  iconOnly = false,
}: {
  value: string;
  labelKey?: MessageKey;
  title?: string;
  iconOnly?: boolean;
}) {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const label = copied ? t("wsl.copied") : t(labelKey);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={!value}
      title={copied ? label : (title ?? label)}
      aria-label={label}
      className="h-8 shrink-0 px-2 text-[12px]"
      onClick={() => {
        void writeClipboardText(value).then((ok) => {
          if (!ok) return;
          setCopied(true);
          if (timerRef.current != null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => {
            setCopied(false);
            timerRef.current = null;
          }, 1600);
        });
      }}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
      {!iconOnly && <span className="hidden @sm:inline">{label}</span>}
    </Button>
  );
}
