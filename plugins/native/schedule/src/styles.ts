export const SCHEDULE_STYLES = `
  .schedule-stage-chrome { pointer-events: auto; }
  /* 「显示更多」 ends the list, under the last page it read. */
  .schedule-more { align-self: center; margin: 8px auto 16px; display: flex; }
  [data-schedule-operation-input], [data-operation-review-input] {
    white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow: auto;
    font: 12px/1.6 var(--font-mono, monospace); color: var(--muted);
  }
  .schedule-task-detail {
    display: flex; flex-direction: column; min-height: 0; overflow: hidden;
  }
  .schedule-task-detail > .mw-detail-header { flex: none; padding: 0 24px 12px; }
  .schedule-task-detail > .mw-detail-header h1 { margin: 0; font-size: 15px; font-weight: var(--weight-title, 600); }
  .schedule-task-detail > .mw-detail-header p { margin: 8px 0 0; color: var(--muted); font-size: 12px; }
  .schedule-thread {
    flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain;
    display: flex; flex-direction: column; gap: 16px;
    padding: 4px 24px 32px; max-width: 720px;
  }
  .schedule-turn { display: flex; flex-direction: column; gap: 8px; }
  .schedule-turn header {
    display: flex; align-items: baseline; gap: 8px; color: var(--muted); font-size: 11px;
  }
  .schedule-turn header time { margin-left: auto; font-variant-numeric: tabular-nums; color: var(--faint); }
  .schedule-turn p {
    margin: 0; color: var(--ink); font-size: 13px; line-height: 1.6; white-space: pre-wrap;
  }
  .schedule-turn--system p { color: var(--muted); }
  .schedule-task-detail > .mw-action-status { margin: 0 24px 16px; }
  /* A skipped reminder's new time: the note that explains it, then the page's calendar and a time box, then its 重新定时 button. */
  .schedule-reschedule-note { margin: 0 0 8px; }
  .schedule-reschedule { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 12px 24px; margin: 0 0 12px; }
  .schedule-reschedule__time { display: flex; flex-direction: column; gap: 6px; }
  /* A day out of bounds (gone by, or more than a year away) is shown but cannot be picked. */
  .schedule-calendar .mw-calendar__day:disabled { color: var(--faint); background: transparent; cursor: default; }
  /* A time of day the page asks for itself (not the system's field): the box, then three times a press away. */
  .schedule-clock { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .schedule-clock__box { flex: none; width: 88px; font-variant-numeric: tabular-nums; }
  /* A one-off task's day and time, said in the form where the daily time would be. */
  .schedule-once-at { margin: 0; font-size: 13px; line-height: 1.55; color: var(--ink); }
  /* New and edit, in the detail pane where the task will be (no dialog). */
  .schedule-task-form { display: flex; flex-direction: column; min-height: 0; overflow: auto; }
  .schedule-task-form .mw-form { height: auto; max-width: 640px; }
  .schedule-task-form .mw-form__header, .schedule-task-form .mw-form__body { padding-top: 8px; }
  body.immersive-workbench .plugin-stage-workspace > .schedule-task-form { flex: 1; min-height: 0; }
  body.immersive-workbench .plugin-stage-workspace > .schedule-task-detail {
    flex: 1; min-height: 0; overflow: hidden;
  }
`;
