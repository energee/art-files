// Attribution never follows PPIDs or infers ownership from a complete set of roles.
// Native identities include a kernel process unique ID and exec generation, or
// microsecond birth time plus executable when the unique-ID flavor is unavailable.
export function parseSoakProcesses(output, hostPid) {
  const processes = [];
  for (const line of output.split('\n')) {
    const fields = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.{24})\s+(.+)$/);
    if (!fields) continue;
    const [, pidText, ppid, rssKiB, cpu, launchedAt, executable] = fields;
    const pid = Number(pidText);
    if (pid !== hostPid && !executable.includes('/WebKit.framework/')) continue;
    let role = 'other-webkit';
    if (pid === hostPid) role = 'host';
    else if (executable.includes('WebContent')) role = 'webcontent';
    else if (executable.includes('.GPU')) role = 'gpu';
    else if (executable.includes('.Networking')) role = 'networking';
    processes.push({ pid, role, ppid: Number(ppid), rssMiB: Number(rssKiB) / 1024, cpu: Number(cpu), launchedAt, executable });
  }
  return processes;
}

// Bracket ps's RSS observation with native identities. Birth seconds alone do
// not distinguish a PID replaced in the same second, even for the same binary.
export function verifySoakProcessSnapshot(before, after) {
  const beforeByPid = new Map(before.map(record => [record.pid, record]));
  return after.map(record => {
    const prior = beforeByPid.get(record.pid);
    if (prior?.identity && prior.identity === record.identity &&
        prior.executable === record.executable && prior.startSeconds === record.startSeconds) return record;
    return { ...record, identity: undefined, coalitionId: undefined,
      errors: [...(record.errors ?? []), 'Process identity changed or became unavailable across the ps memory snapshot'] };
  });
}

export function createSoakAttributor() {
  const confirmed = new Map();
  return async function attribute(processes, nativeRecords, coalition, lookup, nativeFailure, refreshIdentity) {
    const nativeByPid = new Map(nativeRecords.map(record => [record.pid, record]));
    const attributed = [], excluded = [], unavailable = [], identities = new Set();
    const methods = {};
    for (const process of processes) {
      const native = nativeByPid.get(process.pid);
      // A ps row and native observation must refer to the same executable and
      // birth second. Cache reuse additionally requires the stronger native ID.
      const matches = native?.identity && native.executable === (process.canonicalExecutable ?? process.executable) &&
        native.startSeconds === Date.parse(`${process.launchedAt} GMT`) / 1000;
      const identity = matches ? `${process.pid}:${native.identity}:${native.executable}` : undefined;
      if (identity) identities.add(identity);
      const errors = [...(native?.errors ?? [])];
      if (process.executableResolutionError) errors.push(process.executableResolutionError);
      if (nativeFailure) errors.push(nativeFailure);
      const unresolved = { pid: process.pid, role: process.role, rssMiB: process.rssMiB, identity,
        launchedAt: process.launchedAt, executable: process.executable };
      if (!matches) {
        unavailable.push({ ...unresolved, errors: [...errors, 'Native identity did not match the ps process snapshot'] });
        continue;
      }
      let attribution, method;
      if (native.coalitionId) {
        attribution = { id: native.coalitionId };
        method = 'native-proc-pidinfo';
      } else if (confirmed.has(identity)) {
        attribution = confirmed.get(identity);
        method = 'prior-process-identity';
      } else {
        try {
          attribution = await lookup(process.pid);
          // launchctl accepts only a PID, so verify it still names the same
          // process after the lookup before recording or caching membership.
          const after = await refreshIdentity(process.pid);
          if (after?.identity !== native.identity || after?.executable !== native.executable ||
              after?.startSeconds !== native.startSeconds) {
            throw new Error('Process identity changed or became unavailable during launchctl attribution');
          }
          if (after.coalitionId && after.coalitionId !== attribution.id) {
            throw new Error('Native coalition disagreed with launchctl attribution');
          }
          errors.push(...(after.errors ?? []));
          method = 'launchctl';
        } catch (error) {
          unavailable.push({ ...unresolved, errors: [...errors, error.message] });
          continue;
        }
      }
      confirmed.set(identity, attribution);
      methods[method] = (methods[method] ?? 0) + 1;
      const evidence = { method, identity, birthSource: native.birthSource, ...(errors.length ? { errors: [...new Set(errors)] } : {}) };
      if (attribution.id === coalition.id) attributed.push({ ...process, coalition: attribution, attribution: evidence });
      else excluded.push({ pid: process.pid, rssMiB: process.rssMiB, coalitionId: attribution.id, attribution: evidence });
    }
    for (const identity of confirmed.keys()) if (!identities.has(identity)) confirmed.delete(identity);
    const coverage = {
      candidateProcesses: processes.length, attributedProcesses: attributed.length,
      excludedProcesses: excluded.length, unavailableProcesses: unavailable.length,
      unavailableRssMiB: unavailable.reduce((sum, process) => sum + process.rssMiB, 0),
      resolvedCandidatePercent: processes.length ? 100 * (processes.length - unavailable.length) / processes.length : null,
      complete: unavailable.length === 0 && attributed.length > 0,
    };
    return { attributed, excluded, unavailable, methods, nativeFailure, coverage };
  };
}
