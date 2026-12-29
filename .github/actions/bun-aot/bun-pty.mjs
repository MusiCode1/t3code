import * as NodeOS from "node:os";

function subscribe(listeners, listener) {
  listeners.add(listener);
  return { dispose: () => listeners.delete(listener) };
}

// Linux subset consumed by T3's NodePtyProcess.
export function spawn(shell, args, { cwd, env, name, cols, rows }) {
  const data = new Set();
  const exit = new Set();
  const decoder = new TextDecoder();
  const emit = (text) => {
    if (text) for (const listener of data) listener(text);
  };
  const child = Bun.spawn([shell, ...args], {
    cwd,
    env: { ...env, TERM: name },
    terminal: {
      cols,
      rows,
      data(_terminal, bytes) {
        emit(decoder.decode(bytes, { stream: true }));
      },
    },
  });
  const terminal = child.terminal;
  child.exited.then((exitCode) => {
    emit(decoder.decode());
    terminal.close();
    const signal = NodeOS.constants.signals[child.signalCode];
    for (const listener of exit) listener({ exitCode, signal });
    data.clear();
    exit.clear();
  });
  return {
    pid: child.pid,
    onData: (listener) => subscribe(data, listener),
    onExit: (listener) => subscribe(exit, listener),
    write: (input) => terminal.write(input),
    resize: (width, height) => terminal.resize(width, height),
    kill: (signal) => child.kill(signal ?? "SIGHUP"),
  };
}
