export interface AppPromptOptions {
  title: string;
  subtitle?: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
  monospace?: boolean;
  allowEmpty?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface AppConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
}

export interface AppAlertOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  tone?: "error" | "warning" | "info";
}

export type AppDialogRequest =
  | {
      kind: "prompt";
      options: AppPromptOptions;
      resolve: (value: string | null) => void;
    }
  | {
      kind: "confirm";
      options: AppConfirmOptions;
      resolve: (value: boolean) => void;
    }
  | {
      kind: "alert";
      options: AppAlertOptions;
      resolve: () => void;
    };

type DialogListener = (current: AppDialogRequest | null) => void;

const queue: AppDialogRequest[] = [];
const listeners = new Set<DialogListener>();

function notifyListeners() {
  const current = queue[0] ?? null;
  for (const listener of listeners) {
    listener(current);
  }
}

function enqueueRequest(req: AppDialogRequest) {
  if (listeners.size === 0) {
    // Safety fallback only if no AppDialogHost is mounted in the active window
    if (req.kind === "prompt") req.resolve(null);
    else if (req.kind === "confirm") req.resolve(false);
    else req.resolve();
    return;
  }
  queue.push(req);
  if (queue.length === 1) {
    notifyListeners();
  }
}

export function subscribeAppDialogs(listener: DialogListener): () => void {
  listeners.add(listener);
  listener(queue[0] ?? null);
  return () => {
    listeners.delete(listener);
  };
}

export function finishCurrentAppDialog(result: string | null | boolean | undefined): void {
  const current = queue.shift();
  if (!current) {
    notifyListeners();
    return;
  }
  if (current.kind === "prompt") {
    current.resolve(typeof result === "string" ? result : null);
  } else if (current.kind === "confirm") {
    current.resolve(result === true);
  } else {
    current.resolve();
  }
  notifyListeners();
}

export const appDialog = {
  prompt(options: AppPromptOptions): Promise<string | null> {
    return new Promise((resolve) => {
      enqueueRequest({ kind: "prompt", options, resolve });
    });
  },
  confirm(options: AppConfirmOptions): Promise<boolean> {
    return new Promise((resolve) => {
      enqueueRequest({ kind: "confirm", options, resolve });
    });
  },
  alert(options: AppAlertOptions): Promise<void> {
    return new Promise((resolve) => {
      enqueueRequest({ kind: "alert", options, resolve });
    });
  },
};
