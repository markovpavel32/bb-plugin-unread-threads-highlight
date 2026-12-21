// Unread Threads Highlight — marks unread threads in the sidebar.
//
// bb has no slot for decorating a thread row: `experimental_threadRowMetadata`
// only draws into the metadata line (and only when the user turns Metadata
// rows on), and `experimental_setThreadRowStatus` replaces the row's own status
// glyph. So the row markup stays bb's and this plugin only adds two data
// attributes to it — `data-sidebar-thread-id` is bb's documented row contract
// (its own thread shortcuts find rows through it), which makes the rows
// addressable without touching their React tree.
//
// Split of work:
//   * a content script owns the stylesheet (app-shell CSS, removed on unload),
//   * an app-wide overlay reads `experimental_useSidebarThreads()` — the same
//     live data bb's sidebar paints from — and keeps the attributes in sync.
import { useEffect, useMemo, useRef } from "react";
import {
  definePluginApp,
  experimental_useSidebarThreads,
} from "@get-bb/plugin-sdk/app";

const STYLE_ELEMENT_ID = "bb-unread-threads-highlight-styles";

/** A thread row, in bb's list and in a replacement list (both keep this contract). */
const THREAD_ROW = "a[data-sidebar-thread-id]";
/** Our flag on an unread row. */
const ROW_FLAG = "data-bb-unread";
/** Our flag on a project header that holds unread threads; the value is the count. */
const GROUP_FLAG = "data-bb-unread-group";
/** Anything the marker decorates or hangs off: the only DOM worth reacting to. */
const DECORATED_SELECTOR =
  "[data-sidebar-thread-id], [data-sidebar-project-id], [data-reorder-unit]";
/** A project's group node, in bb's own list and in a replacement list. */
const GROUP_SELECTOR =
  '[data-sidebar-project-id], [data-reorder-unit^="project:"]';
/**
 * The host's sidebar column. Every row, group and header this plugin flags lives
 * inside it; the chat transcript, panels and dialogs do not. Gating observer
 * records on it is what keeps a streaming message from paying a subtree scan for
 * every node it inserts.
 */
const SIDEBAR_ROOT_SELECTOR = '[data-sidebar="sidebar"]';

const UNREAD_STYLES = `
/* A flat tint, painted once. The row's own background stays visible because the
   tint is a background image, so bb's hover and selected colours still show
   through underneath it. Nothing on the row itself is animated: an animated
   custom property feeding a gradient repaints every unread row every frame. */
a[data-sidebar-thread-id][data-bb-unread] {
  background-image: linear-gradient(
    color-mix(in oklab, var(--attention) 12%, transparent),
    color-mix(in oklab, var(--attention) 12%, transparent)
  );
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--attention) 22%, transparent);
}

/* Accent bar in the row gutter, next to the title. Only its opacity moves, and
   opacity lives on the compositor, so the pulse costs no repaint. */
a[data-sidebar-thread-id][data-bb-unread]::before {
  content: "";
  position: absolute;
  left: -5px;
  top: 4px;
  bottom: 4px;
  width: 3px;
  border-radius: 999px;
  background: var(--attention);
  will-change: opacity;
  animation: bb-unread-bar-pulse 3.8s ease-in-out infinite;
}

@keyframes bb-unread-bar-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.45;
  }
}

/* Project header holding unread threads, so a collapsed project still shows it. */
[data-bb-unread-group] {
  position: relative;
}

[data-bb-unread-group]::before {
  content: "";
  position: absolute;
  left: 2px;
  top: 50%;
  width: 3px;
  height: 14px;
  transform: translateY(-50%);
  border-radius: 999px;
  background: var(--attention);
}

@media (prefers-reduced-motion: reduce) {
  a[data-sidebar-thread-id][data-bb-unread]::before {
    animation: none;
  }
}
`;

interface ProjectHeader {
  element: HTMLElement;
  projectId: string;
}

/**
 * Headers that own a project's rows. bb's list marks the group with
 * `data-sidebar-project-id`; the bb-sidebar replacement list groups rows in
 * reorder units keyed "project:<id>". A list that uses neither is simply not
 * decorated — nothing else is assumed about its markup.
 */
function projectHeaders(): ProjectHeader[] {
  const headers: ProjectHeader[] = [];
  for (const group of document.querySelectorAll<HTMLElement>(
    "[data-sidebar-project-id]",
  )) {
    const projectId = group.dataset.sidebarProjectId;
    if (projectId === undefined) continue;
    headers.push({
      element:
        group.firstElementChild instanceof HTMLElement
          ? group.firstElementChild
          : group,
      projectId,
    });
  }
  for (const group of document.querySelectorAll<HTMLElement>(
    '[data-reorder-unit^="project:"]',
  )) {
    const key = group.dataset.reorderUnit ?? "";
    const header = group.querySelector<HTMLElement>("button[aria-expanded]");
    if (header === null) continue;
    headers.push({ element: header, projectId: key.slice("project:".length) });
  }
  return headers;
}

function setFlag(element: HTMLElement, flag: string, value: string | null): void {
  if (value === null) {
    if (element.hasAttribute(flag)) element.removeAttribute(flag);
  } else if (element.getAttribute(flag) !== value) {
    element.setAttribute(flag, value);
  }
}

/** Brings one row in line with the unread set. Idempotent. */
function applyRowFlag(row: HTMLElement, unread: ReadonlySet<string>): void {
  const id = row.dataset.sidebarThreadId;
  setFlag(row, ROW_FLAG, id !== undefined && unread.has(id) ? "1" : null);
}

/** A row the observer just saw appear or change identity. */
function refreshRow(row: HTMLElement, unread: ReadonlySet<string>): void {
  if (!row.isConnected || !row.matches(THREAD_ROW)) return;
  applyRowFlag(row, unread);
}

/** Whole-list pass, for when the unread set itself changed. */
function applyRowFlags(unread: ReadonlySet<string>): void {
  for (const row of document.querySelectorAll<HTMLElement>(THREAD_ROW)) {
    applyRowFlag(row, unread);
  }
}

function applyGroupFlags(unreadByProject: ReadonlyMap<string, number>): void {
  for (const { element, projectId } of projectHeaders()) {
    const count = unreadByProject.get(projectId) ?? 0;
    setFlag(element, GROUP_FLAG, count > 0 ? String(count) : null);
  }
}

function clearFlags(): void {
  for (const element of document.querySelectorAll<HTMLElement>(
    `[${ROW_FLAG}], [${GROUP_FLAG}]`,
  )) {
    element.removeAttribute(ROW_FLAG);
    element.removeAttribute(GROUP_FLAG);
  }
}

/**
 * Sidebar columns, resolved once and re-resolved when the shell replaces them or
 * mounts another one.
 */
let sidebarRoots: readonly Element[] = [];

function currentSidebarRoots(): readonly Element[] {
  if (
    sidebarRoots.length > 0 &&
    sidebarRoots.every((root) => root.isConnected)
  ) {
    return sidebarRoots;
  }
  sidebarRoots = [...document.querySelectorAll(SIDEBAR_ROOT_SELECTOR)];
  return sidebarRoots;
}

/** True when the mutation happened inside a sidebar column. */
function inSidebar(roots: readonly Element[], node: Node): boolean {
  for (const root of roots) {
    if (root.contains(node)) return true;
  }
  return false;
}

function UnreadMarker() {
  const { status, threads } = experimental_useSidebarThreads();
  const { unread, unreadByProject } = useMemo(() => {
    const unread = new Set<string>();
    const unreadByProject = new Map<string, number>();
    for (const thread of threads) {
      if (!thread.isUnread) continue;
      unread.add(thread.id);
      unreadByProject.set(
        thread.projectId,
        (unreadByProject.get(thread.projectId) ?? 0) + 1,
      );
    }
    return { unread, unreadByProject };
  }, [threads]);

  // The observer below is installed once; it reads the newest state through this ref.
  const latest = useRef({ unread, unreadByProject });
  latest.current = { unread, unreadByProject };

  useEffect(() => {
    if (status !== "ready") return;
    applyRowFlags(unread);
    applyGroupFlags(unreadByProject);
  }, [status, unread, unreadByProject]);

  useEffect(() => {
    // Work gathered from mutations. Rows are collected as elements, so a
    // mutation that does reach the sidebar still costs no document-wide query.
    const dirtyRows = new Set<HTMLElement>();
    let dirtyGroups = false;
    let fullPass = false;
    let frame = 0;

    const flush = () => {
      frame = 0;
      const { unread, unreadByProject } = latest.current;
      // A sidebar column appeared or was replaced: rows inside it may already be
      // drawn, so this pass covers the whole list instead of the dirtied rows.
      if (fullPass) {
        fullPass = false;
        dirtyRows.clear();
        dirtyGroups = false;
        applyRowFlags(unread);
        applyGroupFlags(unreadByProject);
        return;
      }
      for (const row of dirtyRows) refreshRow(row, unread);
      dirtyRows.clear();
      if (dirtyGroups) {
        dirtyGroups = false;
        applyGroupFlags(unreadByProject);
      }
    };

    const schedule = () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(flush);
    };

    /**
     * Records this mutation's work and answers whether it was about anything we
     * decorate. A record outside a sidebar column is none of our business — the
     * chat inserting a message pays one native `contains` and nothing else.
     */
    const collect = (
      record: MutationRecord,
      roots: readonly Element[],
    ): boolean => {
      if (!inSidebar(roots, record.target)) return false;
      if (record.type === "attributes") {
        const target = record.target;
        if (!(target instanceof HTMLElement)) return false;
        if (record.attributeName === "data-sidebar-thread-id") {
          // A recycled row got a different thread: refresh that row alone.
          dirtyRows.add(target);
        } else {
          // Group identity moved, so the header set has to be re-read.
          dirtyGroups = true;
        }
        return true;
      }
      // A windowed list recycles rows by inserting fresh nodes. A removal leaves
      // nothing to decorate, so only insertions matter.
      let touched = false;
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (
          !node.matches(DECORATED_SELECTOR) &&
          node.querySelector(DECORATED_SELECTOR) === null
        ) {
          continue;
        }
        touched = true;
        if (node.matches(THREAD_ROW)) dirtyRows.add(node as HTMLElement);
        for (const row of node.querySelectorAll<HTMLElement>(THREAD_ROW)) {
          dirtyRows.add(row);
        }
        if (
          node.matches(GROUP_SELECTOR) ||
          node.querySelector(GROUP_SELECTOR) !== null
        ) {
          dirtyGroups = true;
        }
      }
      return touched;
    };

    // A windowed list recycles rows and re-collapses projects, so rows appear
    // and change identity without this component re-rendering.
    let observedRoots: readonly Element[] = [];
    const observer = new MutationObserver((records) => {
      const roots = currentSidebarRoots();
      if (roots !== observedRoots) {
        observedRoots = roots;
        fullPass = true;
      }
      let touched = false;
      for (const record of records) {
        if (collect(record, roots)) touched = true;
      }
      if (touched || fullPass) schedule();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: [
        "data-sidebar-thread-id",
        "data-sidebar-project-id",
        "data-reorder-unit",
      ],
    });
    // First sync is a full pass: nothing is flagged yet.
    applyRowFlags(latest.current.unread);
    applyGroupFlags(latest.current.unreadByProject);
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
      clearFlags();
    };
  }, []);

  return null;
}

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "unread-styles",
    mount() {
      const style = document.createElement("style");
      style.id = STYLE_ELEMENT_ID;
      style.textContent = UNREAD_STYLES;
      document.head.append(style);
      return () => style.remove();
    },
  });

  app.slots.experimental_appOverlay({
    id: "unread-marker",
    component: UnreadMarker,
  });
});
