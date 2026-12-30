/** Parse, group and match host processes. Used by the System tool (main process, renderer, tests). */

export type HostProcess = {
  pid: number;
  name: string;
  /** Share of the whole machine (all cores = 100); null when the OS does not tell. */
  cpuPercent: number | null;
  memoryBytes: number;
  /** Opaque start stamp. With pid + name it identifies a process even if the pid is reused. */
  startedAt: string | null;
};

export type HostProcessRow = HostProcess & { canKill: boolean };

export type HostProcessGroup = {
  name: string;
  cpuPercent: number | null;
  memoryBytes: number;
  processes: HostProcessRow[];
};

export type ProcessSort = "memory" | "cpu";

export type ProcessKillRequest = { pid: number; name: string; startedAt: string };

/**
 * Two `Get-Process` samples 700 ms apart. The perf-counter CIM classes give cpu
 * directly but take over 10 s on a cold start.
 */
export const WINDOWS_PROCESS_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
  "$a=@{}",
  "foreach($p in Get-Process){$a[$p.Id]=$p.CPU}",
  "$w=[Diagnostics.Stopwatch]::StartNew()",
  "Start-Sleep -Milliseconds 700",
  "$q=Get-Process",
  "$t=$w.Elapsed.TotalSeconds*[Environment]::ProcessorCount",
  "$r=foreach($p in $q){$c=$null;if($p.CPU -ne $null -and $a[$p.Id] -ne $null){$c=[math]::Round(($p.CPU-$a[$p.Id])/$t*100,1)};$s=$null;try{$s=[string]$p.StartTime.ToFileTimeUtc()}catch{};[pscustomobject]@{i=$p.Id;n=$p.ProcessName;m=$p.WorkingSet64;c=$c;s=$s}}",
  "ConvertTo-Json -Compress -InputObject @($r)",
].join(";");

export function parseWindowsProcesses(stdout: string): HostProcess[] {
  let data: unknown;
  try {
    data = JSON.parse(stdout.replace(/^\uFEFF/u, ""));
  } catch {
    return [];
  }
  const items: unknown[] = Array.isArray(data) ? data : [data];
  const out: HostProcess[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const { i, n, m, c, s } = item as Record<string, unknown>;
    // pid 0 is the idle process: its "cpu" is unused time.
    if (typeof i !== "number" || i <= 0 || typeof n !== "string" || !n) continue;
    out.push({
      pid: i,
      name: n,
      cpuPercent: typeof c === "number" ? Math.min(100, Math.max(0, c)) : null,
      memoryBytes: typeof m === "number" ? m : 0,
      startedAt: typeof s === "string" && s ? s : null,
    });
  }
  return out;
}

/** Parse `LC_ALL=C ps -axo pid=,pcpu=,rss=,lstart=,comm=` (rss in KiB, pcpu per core). */
export function parsePsProcesses(stdout: string, cores: number): HostProcess[] {
  const out: HostProcess[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const m = line.match(
      /^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+?)\s*$/u,
    );
    if (!m) continue;
    const command = m[5] ?? "";
    out.push({
      pid: Number(m[1]),
      name: command.startsWith("/") ? command.slice(command.lastIndexOf("/") + 1) : command,
      cpuPercent: Math.round((Number(m[2]) / Math.max(1, cores)) * 10) / 10,
      memoryBytes: Number(m[3]) * 1024,
      startedAt: (m[4] ?? "").replace(/\s+/gu, " "),
    });
  }
  return out;
}

function compareBy(sort: ProcessSort) {
  return (
    a: { cpuPercent: number | null; memoryBytes: number },
    b: { cpuPercent: number | null; memoryBytes: number },
  ): number => {
    const cpu = (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1);
    const mem = b.memoryBytes - a.memoryBytes;
    return sort === "cpu" ? cpu || mem : mem || cpu;
  };
}

/** One row per process name, heaviest first. */
export function groupProcesses(rows: HostProcessRow[], sort: ProcessSort): HostProcessGroup[] {
  const groups = new Map<string, HostProcessGroup>();
  for (const row of rows) {
    const group = groups.get(row.name) ?? {
      name: row.name,
      cpuPercent: null,
      memoryBytes: 0,
      processes: [],
    };
    group.memoryBytes += row.memoryBytes;
    if (row.cpuPercent != null) {
      group.cpuPercent = Math.round(((group.cpuPercent ?? 0) + row.cpuPercent) * 10) / 10;
    }
    group.processes.push(row);
    groups.set(row.name, group);
  }
  const compare = compareBy(sort);
  for (const group of groups.values()) group.processes.sort(compare);
  return [...groups.values()].sort(compare);
}

export function parseProcessKillRequest(value: unknown): ProcessKillRequest | null {
  if (!value || typeof value !== "object") return null;
  const { pid, name, startedAt } = value as Record<string, unknown>;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 1) return null;
  if (typeof name !== "string" || !name) return null;
  if (typeof startedAt !== "string" || !startedAt) return null;
  return { pid, name, startedAt };
}

export function findProcess(
  rows: HostProcess[],
  target: ProcessKillRequest,
): HostProcess | undefined {
  return rows.find(
    (row) =>
      row.pid === target.pid && row.name === target.name && row.startedAt === target.startedAt,
  );
}
