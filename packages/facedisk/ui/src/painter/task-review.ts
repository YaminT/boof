export interface TaskReviewCoalescer {
  activate(taskId: string): void;
  schedule(taskId: string): void;
  cancel(): void;
}

/** Coalesce task events and reconnect catch-ups into one review of the still-active task. */
export function createTaskReviewCoalescer(
  run: (taskId: string) => void,
  delayMs = 450,
): TaskReviewCoalescer {
  let activeTask = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    activate(taskId) {
      if (activeTask !== taskId) cancel();
      activeTask = taskId;
    },
    schedule(taskId) {
      if (!taskId || taskId !== activeTask) return;
      cancel();
      timer = setTimeout(() => {
        timer = undefined;
        if (activeTask === taskId) run(taskId);
      }, delayMs);
    },
    cancel() {
      activeTask = "";
      cancel();
    },
  };
}
