// Section 7: check-in opens 15 minutes before the start and closes check_in_window_minutes after it.
export const CHECK_IN_OPENS_BEFORE_MIN = 15;
export function checkInWindow(startMs, windowMinutes) {
  return { opens: startMs - CHECK_IN_OPENS_BEFORE_MIN * 60000, closes: startMs + windowMinutes * 60000 };
}
/** A booking not checked in is released at start + window (the time recorded, whenever the job runs). */
export function releaseDeadline(startMs, windowMinutes) { return startMs + windowMinutes * 60000; }
