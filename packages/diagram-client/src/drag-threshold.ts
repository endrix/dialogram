/**
 * Pointer travel, in screen pixels, below which a press-drag-release is a
 * click rather than a drag: of a node (`change-bounds-drag-threshold.ts`), and
 * of what a diagram surface takes (`diagram-surface-host.ts`). In a file of its
 * own, which loads nothing: the surface host is loaded where GLSP's tools are
 * not.
 *
 * Four pixels absorbs the tremor of a double-click without swallowing a
 * deliberate nudge — a user who means to move a node moves it further than
 * this, and anything below it would be lost in the diagram's own grid anyway.
 */
export const DRAG_THRESHOLD_PX = 4;
