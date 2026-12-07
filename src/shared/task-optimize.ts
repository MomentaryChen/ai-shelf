/**
 * Builds the first message for "optimize this prompt".
 *
 * The task prompt is what a normal run sends. The optimize prompt is a separate note the
 * person writes: how the agent should revise that prompt. This message asks for that
 * revision in rounds. It does not ask the agent to run the task or to save the result.
 */

export type OptimizeLocale = "en" | "zh";

const FRAME: Record<
  OptimizeLocale,
  { intro: string; rounds: string; ending: string; notes: string; current: string }
> = {
  en: {
    intro:
      "Iteratively revise the task prompt below. Follow the optimization notes exactly, and do not turn this into a different task.",
    rounds:
      "Each round, name what is still weak, then write the full revised prompt. Stop when another round would not materially change it. Keep every {{placeholder}} exactly as written: do not fill one in and do not rename one.",
    ending:
      "End with the final prompt in a single fenced code block and write nothing after that block. Do not edit any files, and do not carry out the task prompt.",
    notes: "Optimization notes:",
    current: "Current task prompt:",
  },
  zh: {
    intro: "請疊代改寫下面這段任務提示詞。優化方式寫什麼就照什麼做，不要改成另一個任務。",
    rounds:
      "每一輪先指出還不夠好的地方，再寫出完整的新版提示詞。若再改一輪也不會有實質差別，就停下來。提示詞裡的 {{佔位符}} 保持原樣，不要填值，也不要改名。",
    ending:
      "最後只用一個程式碼區塊貼上最終提示詞，區塊後面不要再寫別的。不要修改任何檔案，也不要真的去執行這段任務提示詞。",
    notes: "優化方式：",
    current: "目前的提示詞：",
  },
};

/**
 * The message typed into the agent. Returns null when either side is blank, so a click
 * with nothing to revise does not open a terminal.
 */
export function buildPromptOptimizationMessage(input: {
  prompt: string;
  optimizePrompt: string;
  locale: OptimizeLocale;
}): string | null {
  const prompt = input.prompt.trim();
  const notes = input.optimizePrompt.trim();
  if (!prompt || !notes) return null;
  const frame = FRAME[input.locale];
  return [
    frame.intro,
    "",
    frame.rounds,
    "",
    frame.ending,
    "",
    frame.notes,
    notes,
    "",
    "---",
    "",
    frame.current,
    prompt,
  ].join("\n");
}
